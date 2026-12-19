import type { AgentAsk, AgentInfo, AgentModel } from "../../../src/ai/agents"
import { BRIDGE_SERVER } from "./bridge"
import { RpcError, rpcPeer, within } from "./jsonRpc"
import { ask, endCommand, startCommand } from "./process"
import { firstLine, lastLines, missing, namedEfforts, said, type AgentDriver, type AgentRun } from "./types"

// Every other agent, through the Agent Client Protocol (agentclientprotocol.com), the open protocol
// Zed made for editors to run agents: JSON-RPC over the agent's stdio. One process a request,
// carrying the chat's session on with `session/load` where the agent can. The agent runs with its
// own setup (its MCP servers, extensions and tools) and is given Sakura's tools as one more MCP
// server. The app lends it no files and no terminal of its own: the agent uses its own tools, and
// what it asks permission for, the app answers as the access the user picked says (the protocol
// has no common modes for it): Sakura's tools and the web always run; on full access, everything.
// The rest it asks the user in the panel.

interface AcpAgent {
  id: string
  name: string
  command: string
  args: string[]
  installUrl: string
  installCommand?: string
  /** Its models without opening a session, where it has a command for that; else they are learnt from the first session. */
  listModels?(command: string, env: NodeJS.ProcessEnv, cwd: string): Promise<AgentModel[]>
}

/** The model the agent's own settings pick: nothing is set on the session. */
export const AGENT_DEFAULT = "default"

type SelectOption = { value?: unknown; name?: unknown; description?: unknown }
/** A session setting the agent offers (`configOptions`): a list to pick from, its options alone or in groups. */
type ConfigOption = { id?: unknown; name?: unknown; category?: unknown; type?: unknown; currentValue?: unknown; options?: (SelectOption & { group?: unknown; options?: SelectOption[] })[] }
/** What `session/new` and `session/load` answer about the session's settings: config options, or the older unstable `models`. */
export type SessionSettings = { configOptions?: ConfigOption[] | null; models?: { availableModels?: { modelId?: unknown; name?: unknown; description?: unknown }[]; currentModelId?: unknown } | null }

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined)

/** A select option's choices, out of their groups. */
function choices(option: ConfigOption): { value: string; name: string; description?: string; group?: string }[] {
  return (option.options ?? []).flatMap((o) => {
    const inGroup = Array.isArray(o.options) ? o.options.map((c) => ({ ...c, group: text(o.name) ?? text(o.group) })) : [o]
    return inGroup.flatMap((c) => {
      const value = text(c.value)
      if (!value) return []
      const description = text(c.description)
      const group = "group" in c ? (c.group as string | undefined) : undefined
      return [{ value, name: text(c.name) ?? value, ...(description && { description }), ...(group && { group }) }]
    })
  })
}

const optionOf = (settings: SessionSettings, category: string) =>
  (settings.configOptions ?? []).find((o) => o && (o.category === category || o.id === category) && (o.type === undefined || o.type === "select") && typeof o.id === "string")

/**
 * The models a session offers, for the picker: the agent's own pick first, as Default, then every
 * model, grouped by maker where its name says ("OpenRouter/Aion 3.5"), each with the session's
 * reasoning levels (`thought_level`) where it has them. Empty when the session offers none.
 */
export function sessionModels(settings: SessionSettings, agentName: string): AgentModel[] {
  const option = optionOf(settings, "model")
  const thought = optionOf(settings, "thought_level")
  const levels = thought ? choices(thought) : []
  const efforts = levels.length ? namedEfforts(levels.map((l) => ({ id: l.value, description: l.description }))) : undefined
  const defaultEffort = thought ? text(thought.currentValue) : undefined
  const traits = { ...(efforts && { efforts }), ...(efforts && defaultEffort && { defaultEffort }) }
  const listed: ReturnType<typeof choices> = option
    ? choices(option)
    : (settings.models?.availableModels ?? []).flatMap((m) => {
        const value = text(m.modelId)
        const description = text(m.description)
        return value ? [{ value, name: text(m.name) ?? value, ...(description && { description }) }] : []
      })
  if (!listed.length) return []
  const current = text(option ? option.currentValue : settings.models?.currentModelId)
  const models = listed.map((c): AgentModel => {
    const cut = !c.group && c.name.indexOf("/")
    const group = c.group ?? (cut && cut > 0 ? c.name.slice(0, cut) : undefined)
    const name = cut && cut > 0 ? c.name.slice(cut + 1) : c.name
    return { id: c.value, name, ...(c.description && { description: c.description }), ...(group && { group }), ...traits }
  })
  const own = models.find((m) => m.id === current)
  return [{ id: AGENT_DEFAULT, name: "Default", description: own ? `${own.group ? `${own.group}/` : ""}${own.name}, as set in ${agentName}` : `As set in ${agentName}`, ...traits }, ...models]
}

/** OpenCode's own names for the providers it serves models from, as its picker shows them. */
const PROVIDERS: Record<string, string> = {
  opencode: "OpenCode",
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  "google-vertex": "Google Vertex",
  "github-copilot": "GitHub Copilot",
  xai: "xAI",
  deepseek: "DeepSeek",
  groq: "Groq",
  mistral: "Mistral",
  "amazon-bedrock": "Amazon Bedrock",
  azure: "Azure",
  vercel: "Vercel",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  togetherai: "Together AI",
  fireworks: "Fireworks",
  cerebras: "Cerebras",
  huggingface: "Hugging Face",
}

const providerName = (id: string) => PROVIDERS[id] ?? id.split(/[-_]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ")

/**
 * OpenCode's models from `opencode models --verbose`: each a `provider/model` line, then the model
 * as indented JSON. A block that doesn't read keeps its id.
 */
export function openCodeModels(out: string): AgentModel[] {
  const models: AgentModel[] = []
  let id: string | null = null
  let body: string[] = []
  const flush = () => {
    if (!id) return
    const provider = id.slice(0, id.indexOf("/"))
    let info: { name?: unknown; status?: unknown } = {}
    try {
      info = JSON.parse(body.join("\n")) as typeof info
    } catch {
      // The id alone.
    }
    models.push({ id, name: text(info.name) ?? id.slice(provider.length + 1), group: providerName(provider), ...(info.status === "deprecated" && { legacy: true }) })
  }
  for (const line of out.split(/\r?\n/)) {
    if (/^[^\s{}[\]"]+\/\S+$/.test(line)) {
      flush()
      id = line
      body = []
    } else if (id) body.push(line)
  }
  flush()
  return models.length ? [{ id: AGENT_DEFAULT, name: "Default", description: "As set in OpenCode" }, ...models] : []
}

const PROTOCOL = 1
const START_MS = 30_000

/** A tool call of Sakura's, by the title the agent gives it (`cherry-blossom_get_design`, `mcp__cherry-blossom__look`). */
const OURS = /cherry[-_ ]?blossom/i
/** The kinds agents give an MCP tool's call. A shell command or an edit is never ours, whatever its title names. */
const MCP_KINDS = new Set([undefined, "", "other"])
/** The agent's own tools that run without asking: the web, and thinking. */
const ALLOWED_KINDS = new Set(["fetch", "search", "think"])

type Option = { optionId: string; kind: string }
type ToolCall = { toolCallId: string; title?: string; kind?: string; status?: string; rawInput?: unknown; locations?: { path?: unknown }[] }

/** What an agent's own tool asks to do, for the user to allow or not in the panel. */
export function acpAsk(call: ToolCall | undefined, options: Option[]): AgentAsk {
  const input = call?.rawInput && typeof call.rawInput === "object" ? (call.rawInput as Record<string, unknown>) : {}
  const command = said(input.command) ?? (Array.isArray(input.command) ? input.command.filter((c) => typeof c === "string").join(" ") : undefined)
  const title = said(call?.title)
  const paths = [...new Set((call?.locations ?? []).flatMap((l) => (said(l?.path) ? [said(l.path)!] : [])))].filter((p) => p !== title)
  const detail = command || paths.join("\n") || undefined
  const always = options.some((o) => o.kind === "allow_always")
  // A folder for a title (OpenCode's, asking to reach outside its own): what it wants is to reach it.
  const shown = title && /^(?:[/~]|[A-Za-z]:[\\/])\S*$/.test(title) ? `Access ${title}` : title
  return { title: shown ?? "Use a tool", ...(detail && detail !== title && { detail }), ...(always && { always }) }
}

const isOurs = (call: ToolCall | undefined) => !!call && MCP_KINDS.has(call.kind) && OURS.test(call.title ?? "")

/** Why the agent stopped short, for the user; null for an answer or a stop. */
function stopMessage(name: string, reason: string): string | null {
  if (reason === "max_tokens") return `${name} ran out of room for its answer. Send a message to carry on.`
  if (reason === "max_turn_requests") return `${name} stopped after its maximum number of steps. Send a message to carry on.`
  if (reason === "refusal") return `${name} declined to answer.`
  return null
}

function errorMessage(agent: AcpAgent, error: unknown): string {
  const message = (error as Error)?.message ?? String(error)
  if (error instanceof RpcError && (error.code === -32000 || /auth/i.test(message))) return `${agent.name} isn't signed in. Open a terminal, run \`${agent.command}\` and sign in, then try again.`
  return `${agent.name}: ${message}`
}

function acpDriver(agent: AcpAgent): AgentDriver {
  return {
    id: agent.id,
    name: agent.name,
    command: agent.command,
    installUrl: agent.installUrl,
    installCommand: agent.installCommand,
    optional: true,

    async detect(command, env, cwd): Promise<AgentInfo> {
      if (!command) return missing(this)
      const [version, models] = await Promise.all([ask(command, ["--version"], env, cwd), agent.listModels?.(command, env, cwd).catch(() => []) ?? []])
      if (!version || version.code !== 0) return { id: agent.id, name: agent.name, status: "error", detail: `\`${command} --version\` failed. Reinstall ${agent.name}.`, models: [] }
      return { id: agent.id, name: agent.name, status: "ready", detail: `Version ${firstLine(version.out || version.err)}`, models, customModels: "A model's id, as the agent names it" }
    },

    async run(run: AgentRun) {
      const { signal } = run
      if (signal.aborted) return
      const child = startCommand(run.command, agent.args, { cwd: run.cwd, env: run.env })
      let stderr = ""
      child.stderr.on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-4000)))
      const peer = rpcPeer(child, { jsonrpc: true })
      let sessionId: string | null = null
      /** Updates while a session loads are its history again: not shown. */
      let loading = false
      let over = false
      let reported = false
      const shown = new Map<string, string>()
      let lastMessage: string | undefined
      let wrote = false
      let paragraph = false

      const report = (message: string) => {
        if (reported || signal.aborted) return
        reported = true
        run.emit({ type: "error", message })
      }
      const exited = new Promise<never>((_, reject) => {
        child.on("error", (error) => reject(error))
        child.on("close", (code) => reject(new Error(lastLines(stderr) || `${agent.name} stopped (exit ${code}).`)))
      })
      exited.catch((error: Error) => {
        if (!over) report(`${agent.name} stopped: ${error.message}`)
      })

      peer.onRequest(async (method, params: { toolCall?: ToolCall; options?: Option[] }) => {
        if (method === "session/request_permission") {
          if (signal.aborted) return { outcome: { outcome: "cancelled" } }
          const call = params.toolCall
          const options = params.options ?? []
          const find = (...kinds: string[]) => kinds.map((kind) => options.find((o) => o.kind === kind)).find(Boolean)
          // On full access, `ask` allows at once.
          const answer = isOurs(call) || ALLOWED_KINDS.has(call?.kind ?? "") ? "allow" : await run.ask(acpAsk(call, options), signal)
          if (signal.aborted) return { outcome: { outcome: "cancelled" } }
          const pick = answer === "always" ? find("allow_always", "allow_once") : answer === "allow" ? find("allow_once", "allow_always") : find("reject_once", "reject_always")
          return pick ? { outcome: { outcome: "selected", optionId: pick.optionId } } : { outcome: { outcome: "cancelled" } }
        }
        throw new RpcError(`Cherry Blossom doesn't offer ${method}.`, -32601)
      })

      peer.onNotification((method, params: { sessionId?: string; update?: any }) => {
        if (method !== "session/update" || loading || (sessionId && params.sessionId !== sessionId)) return
        const update = params.update
        switch (update?.sessionUpdate) {
          case "agent_message_chunk": {
            const text = update.content?.type === "text" ? (update.content.text as string) : ""
            if (!text) break
            if (wrote && (paragraph || (update.messageId && lastMessage && update.messageId !== lastMessage))) run.emit({ type: "text", delta: "\n\n" })
            lastMessage = update.messageId ?? lastMessage
            paragraph = false
            wrote = true
            run.emit({ type: "text", delta: text })
            break
          }
          case "tool_call": {
            paragraph = true
            const call = update as ToolCall
            if (isOurs(call) || shown.has(call.toolCallId)) break
            const title = call.title || "a tool"
            shown.set(call.toolCallId, `Used ${title}`)
            run.emit({ type: "tool_start", id: call.toolCallId, name: call.kind ?? "other", label: `Using ${title}` })
            break
          }
          case "tool_call_update": {
            const call = update as ToolCall
            const done = shown.get(call.toolCallId)
            if (!done || (call.status !== "completed" && call.status !== "failed")) break
            shown.delete(call.toolCallId)
            run.emit({ type: "tool_end", id: call.toolCallId, summary: call.status === "failed" ? `${done}: failed` : done, isError: call.status === "failed" })
            break
          }
        }
      })

      const stop = () => {
        if (sessionId) peer.notify("session/cancel", { sessionId })
        setTimeout(() => endCommand(child), 3_000).unref()
      }
      signal.addEventListener("abort", stop, { once: true })

      try {
        type Init = { protocolVersion?: number; agentCapabilities?: { loadSession?: boolean; promptCapabilities?: { image?: boolean }; mcpCapabilities?: { http?: boolean } } }
        const init = await within(
          Promise.race([peer.request<Init>("initialize", { protocolVersion: PROTOCOL, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "cherry-blossom", title: "Cherry Blossom", version: run.appVersion } }), exited]),
          START_MS,
          `Starting ${agent.name}`,
        )
        const caps = init.agentCapabilities ?? {}
        const mcpServers = caps.mcpCapabilities?.http
          ? [{ type: "http", name: BRIDGE_SERVER, url: run.mcpUrl, headers: [] }]
          : [{ name: BRIDGE_SERVER, command: run.mcpStdio.command, args: run.mcpStdio.args, env: Object.entries(run.mcpStdio.env).map(([name, value]) => ({ name, value })) }]
        let fresh = false
        let settings: SessionSettings = {}
        if (run.session && caps.loadSession) {
          loading = true
          try {
            settings = (await within(peer.request<SessionSettings | null>("session/load", { sessionId: run.session, cwd: run.cwd, mcpServers }), START_MS, "Opening the chat's session")) ?? {}
            sessionId = run.session
          } catch {
            run.setSession(null)
          } finally {
            loading = false
          }
        }
        if (!sessionId) {
          const created: SessionSettings & { sessionId: string } = await within(peer.request("session/new", { cwd: run.cwd, mcpServers }), START_MS, "Starting a session")
          sessionId = created.sessionId
          settings = created
          run.setSession(caps.loadSession ? sessionId : null)
          fresh = true
        }
        const offered = sessionModels(settings, agent.name)
        if (offered.length) run.setModels?.(offered)
        if (signal.aborted) return
        const problem = await applyPicks(peer, sessionId, settings, run.request)
        if (problem) return report(`${agent.name}: ${problem}`)
        if (signal.aborted) return
        // The protocol has no system prompt: a session's first message carries the instructions.
        const prompt: unknown[] = fresh ? [{ type: "text", text: `[Cherry Blossom's instructions for this chat, not the user's words]\n\n${run.request.instructions}\n\n[The user's message follows.]` }] : []
        let droppedImages = 0
        for (const c of run.prompt(fresh)) {
          if (c.type === "text") prompt.push({ type: "text", text: c.text })
          else if (caps.promptCapabilities?.image) prompt.push({ type: "image", mimeType: c.mediaType, data: c.base64 })
          else droppedImages++
        }
        if (droppedImages) prompt.push({ type: "text", text: `[${droppedImages} picture${droppedImages === 1 ? "" : "s"} left out: ${agent.name} doesn't take pictures.]` })
        const result = await Promise.race([peer.request<{ stopReason: string }>("session/prompt", { sessionId, prompt }), exited])
        const stopped = stopMessage(agent.name, result.stopReason)
        if (stopped) report(stopped)
      } catch (error) {
        if (!signal.aborted && !over) report(errorMessage(agent, error))
      } finally {
        over = true
        signal.removeEventListener("abort", stop)
        for (const [id, done] of shown) run.emit({ type: "tool_end", id, summary: `${done}: stopped`, isError: true })
        endCommand(child, 1_000)
      }
    },
  }
}

/** Put the model and effort the user picked on the session; why not, when the agent refuses. */
async function applyPicks(peer: ReturnType<typeof rpcPeer>, sessionId: string, settings: SessionSettings, request: AgentRun["request"]): Promise<string | null> {
  let current = settings
  const set = async (configId: string, value: string) => {
    const answer = await peer.request<SessionSettings | null>("session/set_config_option", { sessionId, configId, value })
    if (answer?.configOptions) current = answer
  }
  const model = request.model && request.model !== AGENT_DEFAULT ? request.model : null
  if (model) {
    const option = optionOf(current, "model")
    try {
      if (option) await set(option.id as string, model)
      else if (settings.models) await peer.request("session/set_model", { sessionId, modelId: model })
      else return `it doesn't let another app pick its model, so it can't run ${model}.`
    } catch (error) {
      return `it didn't take the model ${model}: ${(error as Error).message}`
    }
  }
  const thought = optionOf(current, "thought_level")
  if (request.effort && thought && choices(thought).some((c) => c.value === request.effort)) {
    // An effort it no longer takes leaves its own.
    await set(thought.id as string, request.effort).catch(() => {})
  }
  return null
}

export const acpAgents: AgentDriver[] = [
  acpDriver({ id: "gemini", name: "Gemini CLI", command: "gemini", args: ["--experimental-acp"], installUrl: "https://github.com/google-gemini/gemini-cli", installCommand: "npm install -g @google/gemini-cli" }),
  acpDriver({
    id: "opencode",
    name: "OpenCode",
    command: "opencode",
    args: ["acp"],
    installUrl: "https://opencode.ai",
    installCommand: "curl -fsSL https://opencode.ai/install | bash",
    async listModels(command, env, cwd) {
      const listed = await ask(command, ["models", "--verbose"], env, cwd, 20_000)
      return listed?.code === 0 ? openCodeModels(listed.out) : []
    },
  }),
  acpDriver({ id: "qwen", name: "Qwen Code", command: "qwen", args: ["--experimental-acp"], installUrl: "https://github.com/QwenLM/qwen-code", installCommand: "npm install -g @qwen-code/qwen-code" }),
  acpDriver({ id: "goose", name: "Goose", command: "goose", args: ["acp"], installUrl: "https://block.github.io/goose/" }),
]
