import { create } from "zustand"
import { AGENT_UI, type AgentBridgeCapability } from "../src/store/agentBridge"
export { AGENT_UI }
import type { ComponentType } from "react"
import { mcpToolNames, READ_ONLY_TOOLS } from "../desktop/mcp/tools"
import { callTool, type CallHost, type McpToolResult } from "../desktop/mcp/calls"
import { useScopeStorage, type Scope } from "../src/model/scope"
import type { ProjectRecord, ProjectStorage, PushOutcome, SaveOutcome, StoredProject } from "../src/store/storage"
import { useProjectStore } from "../src/store/projectStore"
import { useUi } from "../src/store/uiStore"
import { serverProjectStorage } from "./storage"
import { usePartsRepository } from "../src/store/partsRepository"

// The web host's temporary agent bridge, client side. While the Agents panel is open on a project,
// this creates a short-lived server session, polls for the agent's tool calls, runs each through
// the editor's own project-scoped tools in this browser (so look draws the live schematic/PCB/3D
// board), and posts the result back. The session token lives in memory only and is revoked when
// the panel closes, the user stops sharing, the project changes or the page goes away.

export interface AgentBridgeImage {
  mediaType: string
  base64: string
  width?: number
  height?: number
}

export interface AgentBridgeToolResult {
  result: string
  isError?: boolean
  images?: AgentBridgeImage[]
}

export interface AgentBridgeRequest {
  id: string
  seq: number
  name: string
  args: Record<string, unknown>
  createdAt: number
}

export interface AgentBridgeSessionResponse {
  id: string
  token: string
  path: string
  project: { id: string; name: string; description: string }
  readOnly?: boolean
  expiresAt: number
  ttlMs: number
}

export interface AgentBridgeActivity {
  agentCalls: number
  lastAgentCallAt: number | null
  lastClientPollAt: number | null
  lastHeartbeatAt: number | null
  lastToolAt: number | null
  pendingRequests: number
}

export type AgentBridgePhase = "idle" | "starting" | "active" | "ended" | "error"
export type AgentBridgeEndReason = "stopped" | "expired" | "revoked" | "replaced" | "restarted" | "project-changed" | "pagehide" | "error" | null

export interface AgentBridgeSession {
  id: string
  token: string
  link: string
  projectId: string
  readOnly: boolean
  expiresAt: number
  ttlMs: number
  startedAt: number
}

export interface AgentBridgeState {
  phase: AgentBridgePhase
  projectId: string | null
  projectName: string
  projectDescription: string
  session: AgentBridgeSession | null
  error: string | null
  errorDetail: string | null
  endReason: AgentBridgeEndReason
  activity: AgentBridgeActivity
  requestsHandled: number
  lastSeenAt: number | null
}

const EMPTY_ACTIVITY: AgentBridgeActivity = {
  agentCalls: 0,
  lastAgentCallAt: null,
  lastClientPollAt: null,
  lastHeartbeatAt: null,
  lastToolAt: null,
  pendingRequests: 0,
}

export const initialAgentBridgeState = (): AgentBridgeState => ({
  phase: "idle",
  projectId: null,
  projectName: "",
  projectDescription: "",
  session: null,
  error: null,
  errorDetail: null,
  endReason: null,
  activity: { ...EMPTY_ACTIVITY },
  requestsHandled: 0,
  lastSeenAt: null,
})

const projectFields = (project: { id: string; name: string; description?: string } | null | undefined) => ({
  projectId: project?.id ?? null,
  projectName: project?.name ?? "",
  projectDescription: project?.description ?? "",
})

export function bridgeStateOnStart(project: { id: string; name: string; description?: string }): AgentBridgeState {
  return {
    ...initialAgentBridgeState(),
    phase: "starting",
    ...projectFields(project),
    activity: { ...EMPTY_ACTIVITY },
  }
}

export function bridgeStateOnCreated(
  state: AgentBridgeState,
  response: AgentBridgeSessionResponse,
  origin: string,
  now = Date.now(),
): AgentBridgeState {
  const token = response.token
  const link = agentLink(origin, token)
  return {
    ...state,
    phase: "active",
    projectId: response.project.id,
    projectName: response.project.name,
    projectDescription: response.project.description ?? "",
    session: {
      id: response.id,
      token,
      link,
      projectId: response.project.id,
      readOnly: response.readOnly === true,
      expiresAt: response.expiresAt,
      ttlMs: response.ttlMs,
      startedAt: now,
    },
    error: null,
    errorDetail: null,
    endReason: null,
    activity: { ...EMPTY_ACTIVITY },
    requestsHandled: 0,
    lastSeenAt: now,
  }
}

export function bridgeStateOnActivity(
  state: AgentBridgeState,
  activity: Partial<AgentBridgeActivity> | undefined,
  expiresAt?: number,
  now = Date.now(),
  readOnly?: boolean,
): AgentBridgeState {
  const session =
    state.session && (expiresAt !== undefined || readOnly !== undefined)
      ? { ...state.session, ...(expiresAt !== undefined && { expiresAt }), ...(readOnly !== undefined && { readOnly }) }
      : state.session
  return {
    ...state,
    session,
    lastSeenAt: now,
    activity: {
      ...state.activity,
      ...(activity ?? {}),
      pendingRequests: activity?.pendingRequests ?? state.activity.pendingRequests,
    },
  }
}

export function bridgeStateOnEnded(
  state: AgentBridgeState,
  reason: Exclude<AgentBridgeEndReason, null>,
  message: string | null = null,
  detail: string | null = null,
): AgentBridgeState {
  return {
    ...state,
    phase: reason === "error" ? "error" : "ended",
    // Drop the token and link the moment sharing ends.
    session: null,
    error: message,
    errorDetail: detail,
    endReason: reason,
    activity: { ...state.activity, pendingRequests: 0 },
  }
}

export function bridgeStateOnProjectChanged(
  state: AgentBridgeState,
  project: { id: string; name: string; description?: string } | null,
): AgentBridgeState {
  if ((state.projectId ?? null) === (project?.id ?? null) && state.phase !== "ended" && state.phase !== "error") return state
  return {
    ...initialAgentBridgeState(),
    phase: "idle",
    ...projectFields(project),
    activity: { ...EMPTY_ACTIVITY },
  }
}

export function bridgeStatusLabel(state: AgentBridgeState): string {
  if (state.phase === "starting") return "Starting…"
  if (state.phase === "error") return "Couldn't start"
  if (state.phase === "ended") return "Ended"
  if (state.phase === "idle") return "Not sharing"
  if (state.activity.pendingRequests > 0) return "Agent working…"
  if (state.activity.agentCalls > 0) return "Connected"
  return "Waiting for an agent"
}

export const agentLink = (origin: string, token: string) => `${origin.replace(/\/+$/, "")}/agent/${token}`

export const agentPrompt = (projectName: string, link: string) =>
  `Read the instructions at ${link} and work only on the Cherry Blossom project "${projectName}" that is currently open. The link is temporary and only reaches that one project.`

/** Turn a browser fetch failure into a sentence someone can act on, keeping the raw text only as a detail. */
export function networkFailure(error: unknown): { message: string; detail: string | null } {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : ""
  const network =
    error instanceof TypeError ||
    /failed to fetch|networkerror|network error|load failed|fetch failed|unable to connect/i.test(raw)
  if (network) return { message: "Couldn't reach the server. Check that it is running and try again.", detail: raw || null }
  return { message: raw || "Couldn't reach the server. Check that it is running and try again.", detail: null }
}

/** Tools a temporary agent link may run. Admin/export tools are not part of a one-project capability; the safe projectless lookups read_guide and search_parts are. */
const AGENT_BRIDGE_EXCLUDED_TOOLS = new Set(["list_projects", "create_project", "delete_project", "export_files"])
/** Tools a read-only temporary link may run (the guide plus project read tools). */
const AGENT_BRIDGE_READ_ONLY_TOOLS = new Set<string>([...READ_ONLY_TOOLS, "read_guide"])

export function agentBridgeToolAllowed(name: string): boolean {
  return typeof name === "string" && mcpToolNames.has(name) && !AGENT_BRIDGE_EXCLUDED_TOOLS.has(name)
}

export function agentBridgeToolReadOnly(name: string): boolean {
  return AGENT_BRIDGE_READ_ONLY_TOOLS.has(name)
}

export type ScopedAgentToolArgs =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; status: 400 | 403 | 404; error: string }

export function scopeAgentToolArgs(name: string, rawArgs: unknown, boundProjectId: string, readOnly = false): ScopedAgentToolArgs {
  if (!agentBridgeToolAllowed(name)) {
    return {
      ok: false,
      status: mcpToolNames.has(name) ? 403 : 404,
      error: mcpToolNames.has(name) ? `Tool ${name} is not available on this link.` : `Unknown tool ${name}.`,
    }
  }
  if (readOnly && !AGENT_BRIDGE_READ_ONLY_TOOLS.has(name)) {
    return { ok: false, status: 403, error: `Tool ${name} is not available on a read-only link.` }
  }
  const raw = rawArgs === undefined || rawArgs === null ? {} : rawArgs
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, status: 400, error: "Tool arguments must be a JSON object." }
  const args = raw as Record<string, unknown>
  if (args.project_id !== undefined && args.project_id !== boundProjectId) {
    return { ok: false, status: 403, error: `This link is bound to project ${boundProjectId} and cannot access another project.` }
  }
  return { ok: true, args: { ...args, project_id: boundProjectId } }
}

/**
 * A CallHost limited to one project. The editor's own tools still run unmodified, but every read
 * and write is checked against the bound id; there is no project creation and no export sink.
 */
export function scopedCallHost(boundProjectId: string, storage: ProjectStorage, origin = currentOrigin(), readOnly = false, repository = true): CallHost {
  const wrong = (): never => {
    throw new Error("This temporary link is limited to the open project.")
  }
  const projects = {
    list: async () => {
      const stored = await storage.load(boundProjectId)
      if (!stored) return []
      // The list is not a tool this link may call; return only the bound project if anything asks.
      return [
        {
          id: boundProjectId,
          name: parsedProjectName(stored) ?? boundProjectId,
          description: "",
          componentCount: 0,
          createdAt: stored.createdAt,
          updatedAt: stored.updatedAt,
          role: stored.role ?? "owner",
        },
      ]
    },
    load: async (id: string) => (id === boundProjectId ? storage.load(boundProjectId) : null),
    create: async (_record: ProjectRecord): Promise<{ id: string }> => wrong(),
    push: async (id: string, batch: Parameters<ProjectStorage["push"]>[1]): Promise<PushOutcome> =>
      id === boundProjectId && !readOnly ? storage.push(boundProjectId, batch) : { ok: false, reason: "forbidden" },
    replace: async (id: string, baseRevision: number, record: ProjectRecord): Promise<SaveOutcome> =>
      id === boundProjectId && !readOnly ? storage.replace(boundProjectId, baseRevision, record) : { ok: false, reason: "forbidden" },
  }
  return {
    projects,
    projectUrl: (id: string) => `${origin.replace(/\/+$/, "")}/p/${encodeURIComponent(id)}`,
    ...(repository && !readOnly
      ? {
          repository: {
            save: (entry) => usePartsRepository.getState().save(entry),
          },
        }
      : {}),
  }
}

function parsedProjectName(stored: StoredProject): string | null {
  try {
    const parsed = JSON.parse(stored.content) as { project?: { name?: unknown }; name?: unknown }
    const name = parsed.project?.name ?? parsed.name
    return typeof name === "string" ? name : null
  } catch {
    return null
  }
}

export function normalizeCallToolResult(result: McpToolResult): AgentBridgeToolResult {
  const texts: string[] = []
  const images: AgentBridgeImage[] = []
  for (const content of result.content) {
    if (content.type === "text") texts.push(content.text)
    else if (content.type === "image") images.push({ mediaType: content.mimeType, base64: content.data })
  }
  return {
    result: texts.join("\n"),
    ...(result.isError && { isError: true }),
    ...(images.length && { images }),
  }
}

let scopeInstalled = false
let currentScope: Scope | undefined
function installScope() {
  if (scopeInstalled) return
  scopeInstalled = true
  useScopeStorage({
    getStore: () => currentScope,
    run<R>(store: Scope, fn: () => R): R {
      const previous = currentScope
      currentScope = store
      try {
        const result = fn()
        if (result instanceof Promise) {
          return result.finally(() => {
            if (currentScope === store) currentScope = previous
          }) as R
        }
        currentScope = previous
        return result
      } catch (error) {
        currentScope = previous
        throw error
      }
    },
  })
}

export interface ExecuteAgentToolOptions {
  projectId: string
  name: string
  args: unknown
  readOnly?: boolean
  storage?: ProjectStorage
  signal?: AbortSignal
  origin?: string
}

/** Validate, scope and run one tool through the editor's existing project tool bridge. */
export async function executeAgentTool({
  projectId,
  name,
  args,
  readOnly = false,
  storage = serverProjectStorage(),
  signal,
  origin = currentOrigin(),
}: ExecuteAgentToolOptions): Promise<AgentBridgeToolResult> {
  installScope()
  const scoped = scopeAgentToolArgs(name, args, projectId, readOnly)
  if (!scoped.ok) return { result: `Error: ${scoped.error}`, isError: true }
  const host = scopedCallHost(projectId, storage, origin, readOnly)
  try {
    const result = await callTool(host, name, scoped.args, signal)
    return normalizeCallToolResult(result)
  } catch (error) {
    if (signal?.aborted) return { result: "Error: Stopped before the tool finished.", isError: true }
    return { result: `Error: ${error instanceof Error ? error.message : String(error)}`, isError: true }
  }
}

// ---------- Live session controller ----------

interface ActiveRun {
  projectId: string
  generation: number
  controller: AbortController
  sessionId: string | null
  start: number
  after: number
  expiresAt: number
  ttlMs: number
  readOnly: boolean
  stopped: boolean
  pollTimer: ReturnType<typeof setTimeout> | null
  heartbeatTimer: ReturnType<typeof setTimeout> | null
}

interface BridgeStore extends AgentBridgeState {
  setState: (next: AgentBridgeState | ((state: AgentBridgeState) => AgentBridgeState)) => void
}

export const useAgentBridge = create<BridgeStore>((set) => ({
  ...initialAgentBridgeState(),
  setState: (next) =>
    set((state) => {
      const current: AgentBridgeState = {
        phase: state.phase,
        projectId: state.projectId,
        projectName: state.projectName,
        projectDescription: state.projectDescription,
        session: state.session,
        error: state.error,
        errorDetail: state.errorDetail,
        endReason: state.endReason,
        activity: state.activity,
        requestsHandled: state.requestsHandled,
        lastSeenAt: state.lastSeenAt,
      }
      return typeof next === "function" ? next(current) : next
    }),
}))

const stateOf = () => {
  const s = useAgentBridge.getState()
  return {
    phase: s.phase,
    projectId: s.projectId,
    projectName: s.projectName,
    projectDescription: s.projectDescription,
    session: s.session,
    error: s.error,
    errorDetail: s.errorDetail,
    endReason: s.endReason,
    activity: s.activity,
    requestsHandled: s.requestsHandled,
    lastSeenAt: s.lastSeenAt,
  } satisfies AgentBridgeState
}
const setState = (next: AgentBridgeState | ((state: AgentBridgeState) => AgentBridgeState)) => useAgentBridge.getState().setState(next)

let active: ActiveRun | null = null
let generation = 0
let panelMounts = 0
let pagehideInstalled = false
let visibilityInstalled = false

function currentOrigin(): string {
  return typeof window !== "undefined" && window.location ? window.location.origin : "http://localhost"
}

function currentProject() {
  const project = useProjectStore.getState().project
  return project ? { id: project.id, name: project.name, description: project.description ?? "" } : null
}

function clearRunTimers(run: ActiveRun) {
  if (run.pollTimer) clearTimeout(run.pollTimer)
  if (run.heartbeatTimer) clearTimeout(run.heartbeatTimer)
  run.pollTimer = null
  run.heartbeatTimer = null
}

function resetStateForProject(project = currentProject()) {
  setState({
    ...initialAgentBridgeState(),
    phase: "idle",
    ...projectFields(project),
    activity: { ...EMPTY_ACTIVITY },
  })
}

interface FailureBody {
  error: string | null
  reason: string | null
}

async function readFailure(response: Response): Promise<FailureBody> {
  try {
    const text = await response.text()
    if (text) {
      const body = JSON.parse(text) as { error?: unknown; reason?: unknown }
      return {
        error: typeof body.error === "string" ? body.error : null,
        reason: typeof body.reason === "string" ? body.reason : null,
      }
    }
  } catch {
    // use the status line
  }
  return { error: `Request failed (${response.status})`, reason: null }
}

type SessionEndReason = "expired" | "revoked" | "replaced" | "restarted"

function sessionEndReason(status: number, bodyReason: string | null): SessionEndReason {
  if (bodyReason === "expired" || bodyReason === "revoked" || bodyReason === "replaced" || bodyReason === "restarted") return bodyReason
  return status === 410 ? "expired" : "restarted"
}

function sessionEndedMessage(reason: SessionEndReason): string {
  switch (reason) {
    case "expired":
      return "The temporary link expired."
    case "revoked":
      return "The temporary link was revoked."
    case "replaced":
      return "Sharing was replaced by a newer link."
    case "restarted":
      return "The server restarted, so the temporary link ended."
  }
}

async function revokeRemote(sessionId: string, keepalive = false) {
  try {
    await fetch(`/api/agent/sessions/${encodeURIComponent(sessionId)}/revoke`, {
      method: "POST",
      keepalive,
      cache: "no-store",
    })
  } catch {
    // The server expires the session when its client stops checking in.
  }
}

function revokeBeacon(sessionId: string) {
  const url = `/api/agent/sessions/${encodeURIComponent(sessionId)}/revoke`
  try {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon(url)
      return
    }
  } catch {
    // fall through to keepalive fetch
  }
  void fetch(url, { method: "POST", keepalive: true, cache: "no-store" }).catch(() => {})
}

function stopActiveRun(reason: Exclude<AgentBridgeEndReason, null>, mode: "ended" | "idle" | "pagehide" = "ended", beacon = false): ActiveRun | null {
  const run = active
  active = null
  if (run) {
    run.stopped = true
    clearRunTimers(run)
    run.controller.abort()
    if (run.sessionId) {
      if (beacon) revokeBeacon(run.sessionId)
      else void revokeRemote(run.sessionId, reason === "pagehide")
    }
  }
  if (mode === "idle") {
    resetStateForProject()
  } else if (mode === "pagehide") {
    if (run) {
      const state = stateOf()
      setState({ ...bridgeStateOnEnded(state, "pagehide"), session: null })
    }
  } else if (run) {
    setState((state) => bridgeStateOnEnded(state, reason, reason === "expired" ? "The temporary link expired." : reason === "project-changed" ? "The project changed, so the old link ended." : "Sharing was stopped."))
  }
  return run
}

function finishRunEnded(run: ActiveRun, reason: SessionEndReason | "error", message?: string) {
  if (active !== run) return
  active = null
  run.stopped = true
  clearRunTimers(run)
  run.controller.abort()
  if (run.sessionId && reason === "error") void revokeRemote(run.sessionId)
  setState((state) => bridgeStateOnEnded(state, reason, message ?? (reason === "error" ? "Sharing ended." : sessionEndedMessage(reason))))
}

async function createSessionFor(project: { id: string; name: string; description?: string }) {
  const existing = active
  if (existing) {
    if (existing.projectId === project.id && existing.sessionId === null) return
    stopActiveRun("project-changed", "idle")
  }
  const readOnly = useProjectStore.getState().role === "viewer"
  const run: ActiveRun = {
    projectId: project.id,
    generation: ++generation,
    controller: new AbortController(),
    sessionId: null,
    start: Date.now(),
    after: 0,
    expiresAt: 0,
    ttlMs: 40_000,
    readOnly,
    stopped: false,
    pollTimer: null,
    heartbeatTimer: null,
  }
  active = run
  setState(bridgeStateOnStart(project))
  let response: Response
  try {
    response = await fetch("/api/agent/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: project.id, readOnly }),
      signal: run.controller.signal,
      cache: "no-store",
    })
  } catch (error) {
    if (run.stopped || run.generation !== generation) return
    active = null
    const failure = networkFailure(error)
    setState((state) => bridgeStateOnEnded(state, "error", failure.message, failure.detail))
    return
  }
  if (run.stopped || run.generation !== generation || active !== run) {
    if (response.ok) {
      try {
        const created = (await response.json()) as AgentBridgeSessionResponse
        if (created?.id) void revokeRemote(created.id)
      } catch {
        // ignore stale answer
      }
    }
    return
  }
  if (!response.ok) {
    const failure = await readFailure(response)
    if (run.stopped || run.generation !== generation) return
    active = null
    setState((state) => bridgeStateOnEnded(state, "error", failure.error ?? `Request failed (${response.status})`))
    return
  }
  let created: AgentBridgeSessionResponse
  try {
    created = (await response.json()) as AgentBridgeSessionResponse
  } catch {
    active = null
    setState((state) => bridgeStateOnEnded(state, "error", "The server returned an invalid session."))
    return
  }
  if (run.stopped || run.generation !== generation || active !== run) {
    if (created?.id) void revokeRemote(created.id)
    return
  }
  if (useProjectStore.getState().project?.id !== project.id) {
    active = null
    if (created.id) void revokeRemote(created.id)
    resetStateForProject()
    return
  }
  run.sessionId = created.id
  run.expiresAt = created.expiresAt
  run.ttlMs = created.ttlMs
  run.readOnly = created.readOnly === true || readOnly
  const origin = currentOrigin()
  setState((state) => bridgeStateOnCreated(state, created, origin))
  installLifecycleListeners()
  schedulePoll(run, 0)
  scheduleHeartbeat(run, heartbeatDelay(run))
}

function heartbeatDelay(run: ActiveRun): number {
  return Math.max(2000, Math.min(8000, Math.floor((run.ttlMs || 40_000) / 4)))
}

function schedulePoll(run: ActiveRun, delay = 600) {
  if (run.stopped) return
  if (run.pollTimer) clearTimeout(run.pollTimer)
  run.pollTimer = setTimeout(() => {
    run.pollTimer = null
    void pollOnce(run)
  }, delay)
}

function scheduleHeartbeat(run: ActiveRun, delay = heartbeatDelay(run)) {
  if (run.stopped) return
  if (run.heartbeatTimer) clearTimeout(run.heartbeatTimer)
  run.heartbeatTimer = setTimeout(() => {
    run.heartbeatTimer = null
    void heartbeatOnce(run)
  }, delay)
}

async function pollOnce(run: ActiveRun) {
  if (run.stopped || active !== run || !run.sessionId) return
  if (useProjectStore.getState().project?.id !== run.projectId) {
    stopActiveRun("project-changed", "ended")
    return
  }
  try {
    const response = await fetch(`/api/agent/sessions/${encodeURIComponent(run.sessionId)}/requests?after=${run.after}`, {
      signal: run.controller.signal,
      cache: "no-store",
    })
    if (run.stopped || active !== run) return
    if (response.status === 404 || response.status === 410) {
      const failure = await readFailure(response)
      if (run.stopped || active !== run) return
      finishRunEnded(run, sessionEndReason(response.status, failure.reason))
      return
    }
    if (!response.ok) {
      if (Date.now() > run.expiresAt + 5_000) finishRunEnded(run, "expired")
      else schedulePoll(run, 1_000)
      return
    }
    const body = (await response.json()) as {
      requests?: AgentBridgeRequest[]
      expiresAt?: number
      readOnly?: boolean
      activity?: Partial<AgentBridgeActivity>
    }
    if (run.stopped || active !== run) return
    if (typeof body.expiresAt === "number") run.expiresAt = body.expiresAt
    if (typeof body.readOnly === "boolean") run.readOnly = body.readOnly
    const requests = Array.isArray(body.requests) ? body.requests : []
    const pending = Math.max(requests.length, typeof body.activity?.pendingRequests === "number" ? body.activity.pendingRequests : 0)
    const activity: Partial<AgentBridgeActivity> = { ...(body.activity ?? {}), pendingRequests: pending }
    setState((state) => bridgeStateOnActivity(state, activity, run.expiresAt, Date.now(), run.readOnly))
    for (const request of requests) {
      if (run.stopped || active !== run) return
      run.after = Math.max(run.after, request.seq)
      if (useProjectStore.getState().project?.id !== run.projectId) {
        stopActiveRun("project-changed", "ended")
        return
      }
      setState((state) => ({
        ...state,
        activity: { ...state.activity, pendingRequests: Math.max(1, state.activity.pendingRequests) },
      }))
      const result = await executeAgentTool({
        projectId: run.projectId,
        name: request.name,
        args: request.args,
        readOnly: run.readOnly || useProjectStore.getState().role === "viewer",
        signal: run.controller.signal,
      })
      if (run.stopped || active !== run) return
      if (useProjectStore.getState().project?.id !== run.projectId) {
        stopActiveRun("project-changed", "ended")
        return
      }
      const posted = await fetch(`/api/agent/sessions/${encodeURIComponent(run.sessionId)}/results/${encodeURIComponent(request.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(result),
        signal: run.controller.signal,
        cache: "no-store",
      })
      if (run.stopped || active !== run) return
      if (posted.status === 404 || posted.status === 410) {
        const failure = await readFailure(posted)
        if (run.stopped || active !== run) return
        finishRunEnded(run, sessionEndReason(posted.status, failure.reason))
        return
      }
      if (!posted.ok) {
        // The request may have timed out before the editor answered; keep the session alive and continue.
      }
      const now = Date.now()
      setState((state) => ({
        ...state,
        requestsHandled: state.requestsHandled + 1,
        lastSeenAt: now,
        activity: {
          ...state.activity,
          lastToolAt: now,
          pendingRequests: Math.max(0, state.activity.pendingRequests - 1),
        },
      }))
    }
    if (!run.stopped) schedulePoll(run, 600)
  } catch {
    if (run.stopped || active !== run) return
    if (Date.now() > run.expiresAt + 5_000) finishRunEnded(run, "expired")
    else schedulePoll(run, 1_000)
  }
}

async function heartbeatOnce(run: ActiveRun) {
  if (run.stopped || active !== run || !run.sessionId) return
  try {
    const response = await fetch(`/api/agent/sessions/${encodeURIComponent(run.sessionId)}/heartbeat`, {
      method: "POST",
      signal: run.controller.signal,
      cache: "no-store",
    })
    if (run.stopped || active !== run) return
    if (response.status === 404 || response.status === 410) {
      const failure = await readFailure(response)
      if (run.stopped || active !== run) return
      finishRunEnded(run, sessionEndReason(response.status, failure.reason))
      return
    }
    if (response.ok) {
      const body = (await response.json()) as { expiresAt?: number; readOnly?: boolean; activity?: Partial<AgentBridgeActivity> }
      if (typeof body.expiresAt === "number") run.expiresAt = body.expiresAt
      if (typeof body.readOnly === "boolean") run.readOnly = body.readOnly
      setState((state) => bridgeStateOnActivity(state, body.activity, run.expiresAt, Date.now(), run.readOnly))
    }
  } catch {
    // pollOnce decides when the session is past its expiry
  }
  if (!run.stopped) scheduleHeartbeat(run, heartbeatDelay(run))
}

function installLifecycleListeners() {
  if (typeof window === "undefined") return
  if (!pagehideInstalled) {
    pagehideInstalled = true
    window.addEventListener("pagehide", () => {
      const run = active
      if (!run) return
      const sessionId = run.sessionId
      active = null
      run.stopped = true
      clearRunTimers(run)
      run.controller.abort()
      if (sessionId) revokeBeacon(sessionId)
      const state = stateOf()
      setState(bridgeStateOnEnded(state, "pagehide", "The page was left, so the temporary link ended."))
    })
  }
  if (!visibilityInstalled) {
    visibilityInstalled = true
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return
      const run = active
      if (!run) return
      void heartbeatOnce(run)
      schedulePoll(run, 0)
    })
  }
}

/** Open the Agents panel and start a temporary link for the open project, if one isn't running. */
export function openAgents() {
  useUi.getState().setCopilotOpen(true)
  const project = currentProject()
  if (!project) {
    if (active) stopActiveRun("project-changed", "idle")
    resetStateForProject(null)
    return
  }
  const run = active
  if (run && run.projectId === project.id) {
    // Already live for this project; show the current link.
    return
  }
  if (run) stopActiveRun("project-changed", "idle")
  void createSessionFor(project)
}

/** Close the panel when open (ending its link), otherwise open it and start a link. */
export function toggleAgents() {
  if (useUi.getState().copilotOpen) {
    useUi.getState().setCopilotOpen(false)
    panelClosedNow()
  } else openAgents()
}

/** Start (or restart) sharing for the open project from the panel's Enable agents button. */
export function enableAgents() {
  const project = currentProject()
  if (!project) {
    resetStateForProject(null)
    return
  }
  if (active?.projectId === project.id && active.sessionId) return
  if (active) stopActiveRun("project-changed", "idle")
  void createSessionFor(project)
}

/** Stop sharing from the panel's Stop sharing button; the panel stays open with Enable agents. */
export function disableAgents() {
  const run = active
  if (run) {
    stopActiveRun("stopped", "ended")
    return
  }
  setState((state) => ({ ...bridgeStateOnEnded(state, "stopped"), session: null }))
}

/** Called when the project under an open panel changes: revoke the old link and require Enable agents again. */
export function agentBridgeProjectChanged(_projectId?: string | null) {
  const project = currentProject()
  const actualId = project?.id ?? null
  if (active && active.projectId !== actualId) stopActiveRun("project-changed", "idle")
  const state = stateOf()
  if (state.projectId !== actualId) resetStateForProject(project)
}

function closePanelRun() {
  if (active) stopActiveRun("stopped", "idle")
  else resetStateForProject()
}

/** Panel mount lifecycle: closing/unmounting the panel revokes its link. Delayed a tick so StrictMode's double effect doesn't. */
export function panelMounted(): () => void {
  panelMounts++
  return () => {
    panelMounts--
    setTimeout(() => {
      if (panelMounts === 0) closePanelRun()
    }, 0)
  }
}

/** Explicit immediate close (⌃L / rail toggle while the panel is open). */
export function panelClosedNow() {
  closePanelRun()
}

/** Test hook: clears controller state, timers and listeners between isolated tests. */
export function resetAgentBridgeForTests() {
  if (active) {
    const run = active
    active = null
    run.stopped = true
    clearRunTimers(run)
    run.controller.abort()
  }
  generation++
  panelMounts = 0
  useAgentBridge.getState().setState(initialAgentBridgeState())
}

/** Build the App capability object for the web host. */
export function createWebAgentBridge(ui: { Panel: ComponentType; Pill: ComponentType }): AgentBridgeCapability {
  installLifecycleListeners()
  return {
    Panel: ui.Panel,
    Pill: ui.Pill,
    open: openAgents,
    toggle: toggleAgents,
  }
}
