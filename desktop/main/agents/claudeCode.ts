import { randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import type { AgentAsk, AgentContent, AgentInfo, AgentModel } from "../../../src/ai/agents"
import { BRIDGE_SERVER } from "./bridge"
import { ask, endCommand, onLines, startCommand } from "./process"
import { firstLine, lastLines, missing, namedEfforts, oneLine, said, type AgentDriver, type AgentRun } from "./types"

// Claude Code, the user's own `claude`, on their Claude plan or API key. One process a request
// (`claude -p` with stream-json in and out, which is what Anthropic's Agent SDK runs too), carrying
// the chat's session on with `--resume`. It runs as the user set it up: their MCP servers, skills,
// plugins, hooks, tools and permission settings. Sakura's tools are added through the app's MCP
// server and run without asking, as does the web, for datasheets. The access the user picked is
// one of Claude Code's own permission modes: its default (ask first) or bypassing permissions
// (full access). What it would still ask about in a terminal it asks the app
// instead (`--permission-prompt-tool stdio`, the Agent SDK's `canUseTool`), and the app asks the
// user in the panel.

const OUR_TOOLS = `mcp__${BRIDGE_SERVER}__`
/** Claude Code's own tools that run without asking: the web, for datasheets and pinouts. */
const WEB_TOOLS = ["WebSearch", "WebFetch"]
/** Claude Code's tools that need a terminal's form to answer them: a question with choices is asked in the reply instead. */
const FORM_TOOLS = ["AskUserQuestion"]
/** Claude Code's own bookkeeping, not shown in the transcript. */
const UNSHOWN = new Set(["TodoWrite", "ToolSearch"])

/** The models an older Claude Code, which doesn't list its own, takes by alias. */
const ALIASES: AgentModel[] = [
  { id: "default", name: "Default" },
  { id: "opus", name: "Opus" },
  { id: "sonnet", name: "Sonnet" },
  { id: "haiku", name: "Haiku" },
]

const FAST = "Faster answers from the same model, at a higher price on your Claude plan."

/** A model as Claude Code lists it in its `initialize` answer. */
interface ListedModel {
  value?: string
  displayName?: string
  description?: string
  supportsEffort?: boolean
  supportedEffortLevels?: string[]
  supportsFastMode?: boolean
}

interface Initialized {
  models?: ListedModel[]
  account?: { subscriptionType?: string }
}

/** Claude Code with stream-json in and out, as Anthropic's Agent SDK starts it. */
const STREAM = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]

/**
 * What Claude Code says about itself when a client starts it (its models for this account, with
 * their efforts and fast mode, and the plan), as Anthropic's Agent SDK asks it; null from a Claude
 * Code too old to say. Nothing is sent to a model and no session is kept.
 */
function initialize(command: string, env: NodeJS.ProcessEnv, cwd: string): Promise<Initialized | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof startCommand>
    try {
      // Nothing of the user's setup (MCP servers, hooks, tools) starts just to read this.
      child = startCommand(command, [...STREAM, "--strict-mcp-config", "--tools", "", "--settings", JSON.stringify({ disableAllHooks: true }), "--no-session-persistence"], { cwd, env })
    } catch {
      return resolve(null)
    }
    let settled = false
    const done = (value: Initialized | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      endCommand(child, 500)
      resolve(value)
    }
    const timer = setTimeout(() => done(null), 15_000)
    onLines(child.stdout, (raw) => {
      try {
        const line = JSON.parse(raw) as { type?: string; response?: { subtype?: string; request_id?: string; response?: Initialized } }
        if (line.type === "control_response" && line.response?.request_id === "models") done(line.response.subtype === "success" ? (line.response.response ?? null) : null)
      } catch {
        // Not a line of stream-json.
      }
    })
    child.on("error", () => done(null))
    child.on("close", () => done(null))
    child.stdin.on("error", () => {})
    child.stdin.write(`${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`)
  })
}

/** Claude Code's models for the picker: its aliases for the current ones (Default first), then the older ones it names in full. */
export function listedModels(listed: ListedModel[] | undefined): AgentModel[] {
  const seen = new Set<string>()
  return (listed ?? []).flatMap((m): AgentModel[] => {
    if (typeof m.value !== "string" || !m.value || seen.has(m.value)) return []
    seen.add(m.value)
    const levels = m.supportsEffort && Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((l): l is string => typeof l === "string") : []
    return [
      {
        id: m.value,
        name: m.value === "default" ? "Default" : m.displayName || m.value,
        ...(typeof m.description === "string" && m.description && { description: m.description }),
        ...(m.value.startsWith("claude-") && { legacy: true }),
        ...(levels.length && { efforts: namedEfforts(levels.map((id) => ({ id }))) }),
        ...(m.supportsFastMode && { fast: FAST }),
      },
    ]
  })
}

interface Block {
  type: string
  text?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  is_error?: boolean
  content?: unknown
}

type Line =
  | { type: "system"; subtype: string; session_id?: string; mcp_servers?: { name: string; status: string }[] }
  | { type: "stream_event"; parent_tool_use_id: string | null; event: { type: string; message?: { id: string }; content_block?: Block; delta?: { type: string; text?: string } } }
  | { type: "assistant"; parent_tool_use_id: string | null; message: { id: string; content: Block[] }; error?: string }
  | { type: "user"; parent_tool_use_id: string | null; message: { content: Block[] | string } }
  | { type: "result"; subtype: string; is_error: boolean; result?: string; session_id?: string; errors?: string[] }
  | { type: "control_request"; request_id: string; request: ControlRequest }
  | { type: "control_cancel_request"; request_id: string }

/** What Claude Code asks of the app while it works: mostly whether a tool may run (`can_use_tool`). */
interface ControlRequest {
  subtype: string
  tool_name?: string
  input?: Record<string, unknown>
  /** The rules a yes could keep, as Claude Code's own prompt offers ("don't ask again for ..."). */
  permission_suggestions?: unknown[]
  /** How Claude Code would title the prompt, for a tool it knows how to describe. */
  title?: string
  description?: string
  tool_use_id?: string
}

const hostOf = (url: unknown) => {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, "")
  } catch {
    return "a page"
  }
}

/** A file's name, without its folders. */
const fileName = (v: unknown) => said(v)?.split(/[\\/]/).pop() || "a file"
/** A tool's input as text, for a tool there is no better way to describe. */
const inputText = (input: Record<string, unknown>, max = 800) => {
  const text = Object.keys(input).length ? JSON.stringify(input, null, 2) : ""
  return text.length > max ? `${text.slice(0, max - 1)}…` : text || undefined
}
const mcpName = (name: string) => name.split("__").slice(1).join(": ")

/** What one of Claude Code's own tools is doing, for the transcript. */
function ownToolLabel(name: string, input: Record<string, unknown> = {}): [running: string, done: string] {
  if (name === "WebSearch") return [`Searching the web for "${String(input.query ?? "")}"`, `Searched the web for "${String(input.query ?? "")}"`]
  if (name === "WebFetch") return [`Reading ${hostOf(input.url)}`, `Read ${hostOf(input.url)}`]
  if (name === "Bash") return [`Running ${oneLine(input.command)}`, `Ran ${oneLine(input.command)}`]
  if (name === "Read") return [`Reading ${fileName(input.file_path)}`, `Read ${fileName(input.file_path)}`]
  if (name === "Write") return [`Writing ${fileName(input.file_path)}`, `Wrote ${fileName(input.file_path)}`]
  if (name === "Edit" || name === "MultiEdit" || name === "NotebookEdit") return [`Editing ${fileName(input.file_path ?? input.notebook_path)}`, `Edited ${fileName(input.file_path ?? input.notebook_path)}`]
  if (name === "Glob" || name === "Grep") return ["Searching files", "Searched files"]
  if (name === "Skill") return [`Using the ${said(input.skill) ?? said(input.command) ?? "a"} skill`, `Used the ${said(input.skill) ?? said(input.command) ?? "a"} skill`]
  if (name === "Task" || name === "Agent") return [`Running a sub-agent${said(input.description) ? `: ${oneLine(input.description)}` : ""}`, `Ran a sub-agent${said(input.description) ? `: ${oneLine(input.description)}` : ""}`]
  if (name.startsWith("mcp__")) return [`Using ${mcpName(name)}`, `Used ${mcpName(name)}`]
  return [`Using ${name}`, `Used ${name}`]
}

/** What one of Claude Code's own tools asks to do, for the user to allow or not in the panel, as Claude Code would ask in a terminal. */
export function claudeAsk(name: string, input: Record<string, unknown>, request: Pick<ControlRequest, "title" | "description" | "permission_suggestions"> = {}): AgentAsk {
  const always = Array.isArray(request.permission_suggestions) && request.permission_suggestions.length > 0
  const ask = (title: string, detail?: string): AgentAsk => ({ title, ...(detail && { detail }), ...(always && { always }) })
  const file = said(input.file_path) ?? said(input.notebook_path)
  switch (name) {
    case "Bash":
      return ask(said(input.description) ? `Run a command: ${said(input.description)}` : "Run a command", said(input.command))
    case "Write":
      return ask(`Write ${fileName(file)}`, file)
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return ask(`Edit ${fileName(file)}`, file)
    case "Read":
      return ask(`Read ${fileName(file)}`, file)
    case "WebFetch":
      return ask(`Read ${hostOf(input.url)}`, said(input.url))
    case "Skill":
      return ask(`Use the ${said(input.skill) ?? said(input.command) ?? "a"} skill`)
    case "ExitPlanMode":
      return ask("Carry out its plan", said(input.plan))
    // A sandboxed command going online.
    case "SandboxNetworkAccess":
      return ask(`Connect to ${said(input.host) ?? "the internet"}`, "A command it runs wants to go online.")
  }
  if (name.startsWith("mcp__")) return ask(`Use ${mcpName(name)}`, inputText(input))
  return ask(said(request.title) ?? `Use ${name}`, said(request.description) ?? inputText(input))
}

/** The user's message as Claude Code's stream-json takes it. */
function userMessage(content: AgentContent[]): string {
  const blocks = content.map((c) => (c.type === "text" ? { type: "text", text: c.text } : { type: "image", source: { type: "base64", media_type: c.mediaType, data: c.base64 } }))
  return `${JSON.stringify({ type: "user", message: { role: "user", content: blocks }, parent_tool_use_id: null })}\n`
}

/** Why a request ended without an answer, as Claude Code said it. */
function resultError(line: Extract<Line, { type: "result" }>): string | null {
  if (!line.is_error && line.subtype === "success") return null
  if (line.subtype === "error_max_turns") return "Claude Code stopped after its maximum number of turns. Send a message to carry on."
  const said = [line.result, ...(line.errors ?? [])].filter((s): s is string => typeof s === "string" && !!s.trim()).join(" ")
  if (/log ?in|authenticat|api key/i.test(said)) return `Claude Code isn't signed in: ${said} Open a terminal, run \`claude\` and sign in, then try again.`
  return said ? `Claude Code: ${said}` : "Claude Code stopped with an error."
}

export const claudeCode: AgentDriver = {
  id: "claude-code",
  name: "Claude Code",
  command: "claude",
  installUrl: "https://docs.anthropic.com/en/docs/claude-code/setup",
  installCommand: process.platform === "win32" ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash",

  async detect(command, env, cwd): Promise<AgentInfo> {
    if (!command) return missing(this)
    const version = await ask(command, ["--version"], env, cwd)
    if (!version || version.code !== 0) return { id: this.id, name: this.name, status: "error", detail: `\`${command} --version\` failed. Reinstall Claude Code.`, models: [] }
    const [auth, init] = await Promise.all([ask(command, ["auth", "status", "--json"], env, cwd), initialize(command, env, cwd)])
    const listed = listedModels(init?.models)
    const base = { id: this.id, name: this.name, models: listed.length ? listed : ALIASES, customModels: "A model's alias or full name, such as claude-opus-4-6" }
    const plan = init?.account?.subscriptionType
    const detail = firstLine(version.out).replace(/\s*\(Claude Code\)\s*$/, "") + (typeof plan === "string" && plan ? ` · ${plan}` : "")
    try {
      const status = JSON.parse(auth?.out ?? "") as { loggedIn?: unknown }
      if (status.loggedIn === false) return { ...base, status: "signed_out", detail: "Open a terminal, run `claude` and sign in with your Claude account, then look again." }
    } catch {
      // An older Claude Code with no `auth status`: a request will say if it isn't signed in.
    }
    return { ...base, status: "ready", detail: `Version ${detail}` }
  },

  async run(run: AgentRun) {
    const first = await runOnce(run)
    // A session Claude Code no longer has (its history cleared): start the chat's session again.
    if (first === "lost") {
      run.setSession(null)
      await runOnce({ ...run, session: null })
    }
  },
}

async function runOnce(run: AgentRun): Promise<"ok" | "lost"> {
  const { request, signal } = run
  const instructions = path.join(run.files, "instructions.md")
  const mcp = path.join(run.files, "mcp.json")
  await writeFile(instructions, request.instructions)
  await writeFile(mcp, JSON.stringify({ mcpServers: { [BRIDGE_SERVER]: { type: "http", url: run.mcpUrl } } }))
  const session = run.session ?? randomUUID()
  // Fast mode is the picker's, on or off, whatever the user's own settings say.
  const settings = request.fast !== undefined ? { fastMode: request.fast } : {}
  const args = [
    ...STREAM,
    "--include-partial-messages",
    // Sakura's tools, beside the user's own MCP servers.
    "--mcp-config",
    mcp,
    // Sakura's tools and the web run without asking; the rest as the user's own permission settings say.
    "--allowedTools",
    [`${OUR_TOOLS}*`, ...WEB_TOOLS].join(","),
    "--disallowedTools",
    FORM_TOOLS.join(","),
    // What Claude Code would ask in a terminal comes as a control request, answered from the panel.
    "--permission-prompt-tool",
    "stdio",
    // Asking first is the user's own default mode; full access: nothing asked.
    ...(request.access === "full" ? ["--permission-mode", "bypassPermissions"] : []),
    ...(Object.keys(settings).length ? ["--settings", JSON.stringify(settings)] : []),
    "--append-system-prompt-file",
    instructions,
    ...(run.session ? ["--resume", session] : ["--session-id", session]),
    ...(request.model && request.model !== "default" ? ["--model", request.model] : []),
    ...(request.effort ? ["--effort", request.effort] : []),
  ]
  if (signal.aborted) return "ok"
  const child = startCommand(run.command, args, { cwd: run.cwd, env: run.env })
  let stderr = ""
  let ended = false
  let lost = false
  /** Messages whose text came as it was written; a message that didn't stream says it whole. */
  const streamed = new Set<string>()
  let current: string | null = null
  /** A block ended after some text: the next text starts a new paragraph. */
  let paragraph = false
  let wrote = false
  const own = new Map<string, string>()
  /** Its questions to the user still waiting, by Claude Code's request id. */
  const waiting = new Map<string, AbortController>()

  const stop = () => endCommand(child)
  signal.addEventListener("abort", stop, { once: true })
  child.stderr.on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-4000)))

  const text = (delta: string) => {
    if (!delta) return
    if (paragraph && wrote) run.emit({ type: "text", delta: "\n\n" })
    paragraph = false
    wrote = true
    run.emit({ type: "text", delta })
  }

  const respond = (id: string, response: Record<string, unknown>) => {
    if (child.stdin.writable) child.stdin.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: id, response } })}\n`)
  }
  const control = async (id: string, request: ControlRequest) => {
    if (request.subtype === "can_use_tool" && request.tool_name) {
      const input = request.input ?? {}
      const toolUseID = request.tool_use_id
      if (request.tool_name.startsWith(OUR_TOOLS)) return respond(id, { behavior: "allow", updatedInput: input, toolUseID })
      const asked = new AbortController()
      waiting.set(id, asked)
      const answer = await run.ask(claudeAsk(request.tool_name, input, request), asked.signal)
      waiting.delete(id)
      // Withdrawn by Claude Code, or the request was stopped: nobody waits for the answer.
      if (asked.signal.aborted || signal.aborted) return
      if (answer === "deny") return respond(id, { behavior: "deny", message: "The user didn't allow this.", toolUseID })
      const keep = answer === "always" && request.permission_suggestions?.length ? { updatedPermissions: request.permission_suggestions } : {}
      return respond(id, { behavior: "allow", updatedInput: input, ...keep, toolUseID })
    }
    // Another MCP server's form, or a dialog of Claude Code's own: the panel has none to show, so it is declined.
    if (request.subtype === "elicitation") return respond(id, { action: "decline" })
    if (request.subtype === "request_user_dialog") return respond(id, { behavior: "cancelled" })
    if (child.stdin.writable) child.stdin.write(`${JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: id, error: `Cherry Blossom doesn't answer ${request.subtype}.` } })}\n`)
  }

  onLines(child.stdout, (raw) => {
    let line: Line
    try {
      line = JSON.parse(raw) as Line
    } catch {
      return
    }
    switch (line.type) {
      case "control_request":
        if (line.request_id && line.request) void control(line.request_id, line.request)
        break
      case "control_cancel_request":
        waiting.get(line.request_id)?.abort()
        break
      case "system":
        if (line.subtype === "init") {
          if (line.session_id) run.setSession(line.session_id)
          const ours = line.mcp_servers?.find((s) => s.name === BRIDGE_SERVER)
          if (ours && ours.status !== "connected") run.emit({ type: "error", message: `Claude Code couldn't reach the editor's tools (${ours.status}). Try again.` })
        }
        break
      case "stream_event": {
        // A sub-agent's work is its own; only the main conversation is shown.
        if (line.parent_tool_use_id) break
        const e = line.event
        if (e.type === "message_start" && e.message) current = e.message.id
        else if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) {
          if (current) streamed.add(current)
          text(e.delta.text)
        } else if (e.type === "content_block_stop") paragraph = true
        break
      }
      case "assistant": {
        if (line.parent_tool_use_id) break
        for (const block of line.message.content) {
          if (block.type === "text" && block.text && !streamed.has(line.message.id)) {
            text(block.text)
            paragraph = true
          } else if (block.type === "tool_use" && block.id && block.name && !block.name.startsWith(OUR_TOOLS) && !UNSHOWN.has(block.name)) {
            const [running, done] = ownToolLabel(block.name, block.input)
            own.set(block.id, done)
            run.emit({ type: "tool_start", id: block.id, name: block.name, label: running })
          }
        }
        break
      }
      case "user": {
        const content = Array.isArray(line.message.content) ? line.message.content : []
        for (const block of content) {
          const done = block.type === "tool_result" && block.tool_use_id ? own.get(block.tool_use_id) : undefined
          if (!done || !block.tool_use_id) continue
          own.delete(block.tool_use_id)
          run.emit({ type: "tool_end", id: block.tool_use_id, summary: block.is_error ? `${done}: failed` : done, isError: !!block.is_error })
        }
        break
      }
      case "result": {
        ended = true
        const error = resultError(line)
        if (error && /no conversation found/i.test(error) && run.session) lost = true
        else if (error && !signal.aborted) run.emit({ type: "error", message: error })
        // Claude Code waits for more input once a request is answered: nothing more is coming.
        child.stdin.end()
        break
      }
    }
  })

  child.stdin.on("error", () => {})
  // A session it carries on has the chat up to its last answer; a new one is told the chat so far.
  child.stdin.write(userMessage(run.prompt(!run.session)))

  const code = await new Promise<number | null>((resolve) => {
    child.on("error", (error) => {
      stderr += `\n${error.message}`
      resolve(-1)
    })
    child.on("close", (c) => resolve(c))
  })
  signal.removeEventListener("abort", stop)
  for (const asked of waiting.values()) asked.abort()
  for (const [id, done] of own) run.emit({ type: "tool_end", id, summary: `${done}: stopped`, isError: true })
  if (lost || (!ended && /no conversation found/i.test(stderr) && run.session)) return "lost"
  if (!ended && !signal.aborted) {
    const said = lastLines(stderr)
    run.emit({ type: "error", message: said ? `Claude Code stopped (exit ${code}): ${said}` : `Claude Code stopped before answering (exit ${code}).` })
  }
  return "ok"
}
