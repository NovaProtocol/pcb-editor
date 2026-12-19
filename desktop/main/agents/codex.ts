import type { AgentAccess, AgentAnswer, AgentAsk, AgentInfo, AgentModel } from "../../../src/ai/agents"
import { BRIDGE_SERVER } from "./bridge"
import { RpcError, rpcPeer, within, type Id, type RpcPeer } from "./jsonRpc"
import { ask, endCommand, startCommand } from "./process"
import { firstLine, lastLines, missing, namedEfforts, oneLine, said, type AgentDriver, type AgentRun } from "./types"

// Codex, the user's own `codex`, on their ChatGPT plan or API key, through its app server
// (`codex app-server`, JSON-RPC over stdio, what OpenAI's own apps and T3 Code drive). One server
// a request, carrying the chat's thread on with `thread/resume`. The thread runs as the user set
// Codex up (their MCP servers, skills and plugins), with Sakura's tools added as an MCP server
// whose calls need no approval, and Codex's web search on, for datasheets. The access the user
// picked is one of Codex's own presets of sandbox and approval policy (`ACCESS`). What Codex asks
// approval for, the app asks the user in the panel.

const CLIENT = { name: "cherry_blossom", title: "Cherry Blossom" }
const START_MS = 30_000

interface ThreadItem {
  type: string
  id: string
  text?: string
  phase?: string | null
  server?: string
  tool?: string
  status?: string
  query?: string
  command?: string
  error?: { message?: string } | null
}

interface TurnError {
  message: string
  additionalDetails?: string | null
}

/** A model as Codex's `model/list` gives it. */
interface Model {
  id: string
  displayName?: string
  description?: string
  hidden?: boolean
  isDefault?: boolean
  defaultReasoningEffort?: string
  supportedReasoningEfforts?: { reasoningEffort: string; description?: string }[]
  serviceTiers?: { id: string; name?: string; description?: string }[]
}

/** The service tier that is Codex's fast mode, and the one that is its standard speed. */
const FAST_TIER = "fast"
const STANDARD_TIER = "default"

/** Start a Codex app server and say hello: its peer, ready for requests. */
async function openServer(command: string, env: NodeJS.ProcessEnv, cwd: string, version: string) {
  const child = startCommand(command, ["app-server"], { cwd, env })
  let stderr = ""
  child.stderr.on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-4000)))
  const peer = rpcPeer(child, { jsonrpc: false })
  const exited = new Promise<never>((_, reject) => {
    child.on("error", (error) => reject(error))
    child.on("close", (code) => reject(new Error(lastLines(stderr) || `Codex's app server stopped (exit ${code}).`)))
  })
  exited.catch(() => {})
  await within(Promise.race([peer.request("initialize", { clientInfo: { ...CLIENT, version }, capabilities: { experimentalApi: true } }), exited]), START_MS, "Starting Codex")
  peer.notify("initialized")
  return { child, peer, stderr: () => stderr, exited }
}

/** Codex's models for this account: the default first, hidden ones left out, with their efforts and fast tier. */
async function listModels(peer: RpcPeer): Promise<AgentModel[]> {
  const models: Model[] = []
  let cursor: string | null = null
  for (let page = 0; page < 5; page++) {
    const answer: { data: Model[]; nextCursor: string | null } = await peer.request("model/list", cursor ? { cursor } : {})
    models.push(...answer.data)
    cursor = answer.nextCursor
    if (!cursor) break
  }
  return models
    .filter((m) => typeof m.id === "string" && m.id && !m.hidden)
    .sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault))
    .map(codexModel)
}

export function codexModel(m: Model): AgentModel {
  const efforts = (m.supportedReasoningEfforts ?? []).filter((e) => typeof e?.reasoningEffort === "string" && e.reasoningEffort)
  const fast = (m.serviceTiers ?? []).find((t) => t?.id === FAST_TIER)
  return {
    id: m.id,
    name: m.displayName || m.id,
    ...(m.description && { description: m.description }),
    ...(/legacy/i.test(m.description ?? "") && { legacy: true }),
    ...(efforts.length && { efforts: namedEfforts(efforts.map((e) => ({ id: e.reasoningEffort, description: e.description }))) }),
    ...(efforts.length && m.defaultReasoningEffort && { defaultEffort: m.defaultReasoningEffort }),
    ...(fast && { fast: fast.description?.trim() || "Faster answers from the same model, using more of your plan." }),
  }
}

/**
 * Each access as Codex's own presets set it (Read Only, Full Access): asking first, its commands
 * sandboxed read-only; and with neither sandbox nor approvals. Every thread is given one, as one
 * carried on keeps its last otherwise.
 */
export const ACCESS: Record<AgentAccess, { sandbox: string; approvalPolicy: string }> = {
  ask: { sandbox: "read-only", approvalPolicy: "on-request" },
  full: { sandbox: "danger-full-access", approvalPolicy: "never" },
}

/** The thread's settings, the same on a new thread and one carried on: the user's own, with Sakura's tools and the web added, and the access picked. */
export function threadSettings(run: AgentRun) {
  const config: Record<string, unknown> = { [`mcp_servers.${BRIDGE_SERVER}`]: { url: run.mcpUrl, default_tools_approval_mode: "approve", tool_timeout_sec: 3_900, startup_timeout_sec: 30 }, web_search: "live" }
  return {
    cwd: run.cwd,
    ...ACCESS[run.request.access ?? "ask"],
    config,
    developerInstructions: run.request.instructions,
    ...(run.request.model && { model: run.request.model }),
  }
}

/** What a turn's error says, for the user. */
function turnMessage(error: TurnError | null | undefined): string {
  const said = [error?.message, error?.additionalDetails].filter(Boolean).join(" ")
  if (/log ?in|sign ?in|unauthori[sz]ed|401/i.test(said)) return `Codex isn't signed in: ${said} Open a terminal, run \`codex login\`, then try again.`
  return said ? `Codex: ${said}` : "Codex stopped with an error."
}

/** What one of Codex's own items is doing, for the transcript; null for what isn't shown. */
function itemLabel(item: ThreadItem): [running: string, done: string] | null {
  if (item.type === "webSearch") return item.query ? [`Searching the web for "${item.query}"`, `Searched the web for "${item.query}"`] : ["Searching the web", "Searched the web"]
  if (item.type === "mcpToolCall" && item.server !== BRIDGE_SERVER) return [`Using ${item.server}: ${item.tool}`, `Used ${item.server}: ${item.tool}`]
  if (item.type === "commandExecution") {
    const command = shownCommand(item.command)
    return command ? [`Running ${oneLine(command)}`, `Ran ${oneLine(command)}`] : ["Running a command", "Ran a command"]
  }
  if (item.type === "fileChange") return ["Changing files", "Changed files"]
  return null
}

/** A command as the user would type it, out of the shell Codex runs it in (`/bin/zsh -lc 'make flash'`). */
export function shownCommand(command: unknown): string | undefined {
  const line = said(command)
  const wrapped = line ? /^\S*\b(?:ba|z)?sh -l?c '(.*)'$/s.exec(line) : null
  return wrapped ? wrapped[1].replaceAll(`'\\''`, "'") : line
}

const DECLINE_FORM = { action: "decline", content: null, _meta: null }

/**
 * Codex's requests to the app while a turn runs, answered: its approvals asked of the user (`ask`), as Codex would ask
 * in a terminal, "always" kept for the rest of the thread. An MCP server's form the panel can't show is declined.
 */
export async function codexAnswer(method: string, params: any, ask: (question: AgentAsk) => Promise<AgentAnswer>): Promise<unknown> {
  const p = params ?? {}
  const detail = (...parts: unknown[]) => parts.map(said).filter(Boolean).join("\n\n") || undefined
  switch (method) {
    case "mcpServer/elicitation/request": {
      // Sakura's tools need no approval (`default_tools_approval_mode`); one that asks anyway is ours to allow.
      if (p.serverName === BRIDGE_SERVER) return { action: "accept", content: {}, _meta: null }
      const fields = p.requestedSchema && typeof p.requestedSchema === "object" && Array.isArray(p.requestedSchema.required) ? p.requestedSchema.required.length : 0
      if (p.mode === "url" || fields) return DECLINE_FORM
      const answer = await ask({ title: `Use ${said(p.serverName) ?? "an MCP server"}`, ...(said(p.message) && { detail: said(p.message) }) })
      return answer === "deny" ? DECLINE_FORM : { action: "accept", content: {}, _meta: null }
    }
    case "item/commandExecution/requestApproval": {
      // "Always allow" where Codex takes it for this command (it lists what it takes, where it says).
      const always = !Array.isArray(p.availableDecisions) || p.availableDecisions.includes("acceptForSession")
      const answer = await ask({ title: "Run a command", detail: detail(shownCommand(p.command), p.reason), always })
      return { decision: answer === "always" ? "acceptForSession" : answer === "allow" ? "accept" : "decline" }
    }
    case "item/fileChange/requestApproval": {
      const answer = await ask({ title: "Change files", detail: detail(p.reason, p.grantRoot), always: true })
      return { decision: answer === "always" ? "acceptForSession" : answer === "allow" ? "accept" : "decline" }
    }
    case "item/permissions/requestApproval": {
      const answer = await ask({ title: "Give it more access", detail: detail(p.reason, p.permissions ? JSON.stringify(p.permissions, null, 2) : undefined), always: true })
      return answer === "deny" ? { permissions: {}, scope: "turn" } : { permissions: p.permissions ?? {}, scope: answer === "always" ? "session" : "turn" }
    }
    // The older API's approvals, for a Codex that still sends them.
    case "execCommandApproval": {
      const answer = await ask({ title: "Run a command", detail: detail(Array.isArray(p.command) ? p.command.join(" ") : p.command, p.reason), always: true })
      return { decision: answer === "always" ? "approved_for_session" : answer === "allow" ? "approved" : "denied" }
    }
    case "applyPatchApproval": {
      const answer = await ask({ title: "Change files", detail: detail(Object.keys(p.fileChanges ?? {}).join("\n"), p.reason), always: true })
      return { decision: answer === "always" ? "approved_for_session" : answer === "allow" ? "approved" : "denied" }
    }
    case "item/tool/requestUserInput":
      return { answers: {} }
  }
  throw new RpcError(`Cherry Blossom doesn't answer ${method}.`, -32601)
}

export const codex: AgentDriver = {
  id: "codex",
  name: "Codex",
  command: "codex",
  installUrl: "https://developers.openai.com/codex/cli",
  installCommand: "npm install -g @openai/codex",

  async detect(command, env, cwd): Promise<AgentInfo> {
    if (!command) return missing(this)
    const version = await ask(command, ["--version"], env, cwd)
    if (!version || version.code !== 0) return { id: this.id, name: this.name, status: "error", detail: `\`${command} --version\` failed. Reinstall Codex.`, models: [] }
    const detail = `Version ${firstLine(version.out).replace(/^codex-cli\s*/i, "")}`
    let server: Awaited<ReturnType<typeof openServer>> | null = null
    try {
      server = await openServer(command, env, cwd, "detect")
      const account: { account: unknown; requiresOpenaiAuth: boolean } = await within(server.peer.request("account/read", {}), 15_000, "Reading Codex's account")
      if (!account.account && account.requiresOpenaiAuth) return { id: this.id, name: this.name, status: "signed_out", detail: "Open a terminal, run `codex login` and sign in with your ChatGPT account, then look again.", models: [] }
      const models = await within(listModels(server.peer), 15_000, "Listing Codex's models").catch(() => [])
      return { id: this.id, name: this.name, status: "ready", detail, models, customModels: "A model's id, such as gpt-5.5" }
    } catch (error) {
      return { id: this.id, name: this.name, status: "error", detail: `Codex's app server didn't start: ${(error as Error).message}`, models: [] }
    } finally {
      if (server) endCommand(server.child, 500)
    }
  },

  async run(run: AgentRun) {
    const { signal } = run
    if (signal.aborted) return
    let server: Awaited<ReturnType<typeof openServer>>
    try {
      server = await openServer(run.command, run.env, run.cwd, run.appVersion)
    } catch (error) {
      run.emit({ type: "error", message: `Codex didn't start: ${(error as Error).message}` })
      return
    }
    const { child, peer } = server
    let threadId: string | null = null
    let turnId: string | null = null
    let reported = false
    /** The request is over: the server ending now is the app's doing. */
    let over = false
    /** Agent messages of the turn so far: the next starts a new paragraph. */
    let messages = 0
    const shown = new Map<string, string>()
    let finish!: () => void
    const finished = new Promise<void>((resolve) => (finish = resolve))

    const report = (message: string) => {
      if (reported || signal.aborted) return
      reported = true
      run.emit({ type: "error", message })
    }

    /** Codex's approvals still waiting for the user, by Codex's request id. */
    const waiting = new Map<string, AbortController>()
    const asked = async (id: Id, question: AgentAsk): Promise<AgentAnswer> => {
      const controller = new AbortController()
      waiting.set(String(id), controller)
      try {
        return await run.ask(question, controller.signal)
      } finally {
        waiting.delete(String(id))
      }
    }
    peer.onRequest((method, params: any, id) => codexAnswer(method, params, (question) => asked(id, question)))

    peer.onNotification((method, params: any) => {
      if (params?.threadId && threadId && params.threadId !== threadId) return
      switch (method) {
        // An approval Codex no longer waits for (the turn moved on, or was stopped).
        case "serverRequest/resolved":
          waiting.get(String(params.requestId))?.abort()
          break
        case "item/agentMessage/delta":
          if (params.delta) run.emit({ type: "text", delta: params.delta })
          break
        case "item/started": {
          const item = params.item as ThreadItem
          if (item.type === "agentMessage") {
            if (messages++ > 0) run.emit({ type: "text", delta: "\n\n" })
            break
          }
          const label = itemLabel(item)
          if (!label) break
          shown.set(item.id, label[1])
          run.emit({ type: "tool_start", id: item.id, name: item.type === "mcpToolCall" ? `${item.server}.${item.tool}` : item.type, label: label[0] })
          break
        }
        case "item/completed": {
          const item = params.item as ThreadItem
          const done = shown.get(item.id)
          if (!done) break
          shown.delete(item.id)
          const failed = item.status === "failed" || item.status === "declined" || !!item.error
          run.emit({ type: "tool_end", id: item.id, summary: failed ? `${done}: failed` : done, isError: failed })
          break
        }
        case "error":
          if (!params.willRetry) report(turnMessage(params.error))
          break
        case "turn/completed": {
          if (turnId && params.turn?.id !== turnId) break
          if (params.turn?.status === "failed") report(turnMessage(params.turn.error))
          finish()
          break
        }
      }
    })

    const stop = () => {
      if (threadId && turnId) peer.request("turn/interrupt", { threadId, turnId }).catch(() => {})
      // A turn that doesn't end when asked is ended with its server.
      setTimeout(() => {
        finish()
        endCommand(child)
      }, 3_000).unref()
    }
    signal.addEventListener("abort", stop, { once: true })
    server.exited.catch((error: Error) => {
      if (!over) report(`Codex stopped: ${error.message}`)
      finish()
    })

    try {
      const settings = threadSettings(run)
      let fresh = true
      if (run.session) {
        try {
          const resumed: { thread: { id: string } } = await within(peer.request("thread/resume", { threadId: run.session, ...settings }), START_MS, "Opening the chat's thread")
          threadId = resumed.thread.id
          fresh = false
        } catch {
          // A thread Codex no longer has: the chat starts a new one.
          run.setSession(null)
        }
      }
      if (!threadId) {
        const started: { thread: { id: string } } = await within(peer.request("thread/start", settings), START_MS, "Starting a thread")
        threadId = started.thread.id
        run.setSession(threadId)
      }
      if (signal.aborted) return
      const input = run.prompt(fresh).map((c) => (c.type === "text" ? { type: "text", text: c.text, text_elements: [] } : { type: "image", url: `data:${c.mediaType};base64,${c.base64}` }))
      const { model, effort, fast } = run.request
      const turn: { turn: { id: string } } = await peer.request("turn/start", {
        threadId,
        input,
        ...(model && { model }),
        ...(effort && { effort }),
        // For this turn alone, so a thread carried on keeps the speed the picker says now.
        ...(fast !== undefined && { serviceTierForTurn: fast ? FAST_TIER : STANDARD_TIER }),
      })
      turnId = turn.turn.id
      if (signal.aborted) stop()
      await finished
    } catch (error) {
      if (!signal.aborted) report(`Codex: ${(error as Error).message}`)
    } finally {
      over = true
      signal.removeEventListener("abort", stop)
      for (const controller of waiting.values()) controller.abort()
      for (const [id, done] of shown) run.emit({ type: "tool_end", id, summary: `${done}: stopped`, isError: true })
      endCommand(child, 1_000)
    }
  },
}
