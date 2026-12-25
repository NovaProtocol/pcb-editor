import { create } from "zustand"
import { AGENT_UI, openProjectInTab, type AgentBridgeCapability } from "../src/store/agentBridge"
export { AGENT_UI }
import type { ComponentType } from "react"
import { MCP_TOOLS, agentBridgeToolNames, READ_ONLY_TOOLS } from "../desktop/mcp/tools"
import { callTool, type CallHost, type CallProjects, type McpToolResult } from "../desktop/mcp/calls"
import { useScopeStorage, type Scope } from "../src/model/scope"
import type { ChangesEvent, ProjectRecord, ProjectStorage, PushOutcome, SaveOutcome, StoredProjectSummary } from "../src/store/storage"
import { useProjectStore } from "../src/store/projectStore"
import { useUi } from "../src/store/uiStore"
import { serverProjectStorage } from "./storage"
import { usePartsRepository } from "../src/store/partsRepository"

// The web host's temporary agent bridge, client side. The link belongs to the open editor tab, not
// to one project. While the Agents popover is open, the tab creates a short-lived server session,
// polls for relayed calls, runs project tools on the project currently open in this tab (so look
// draws the live schematic/PCB/3D board), relays project file reads/writes and reports the active
// project and role. The session token lives in memory only and is revoked when sharing stops, the
// panel closes, the page goes away, or the tab stops checking in.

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

export interface AgentBridgeProjectInfo {
  id: string
  name: string
  description?: string
  readOnly?: boolean
}

export interface AgentBridgeRequest {
  id: string
  seq: number
  kind?: "tool" | "get_project" | "replace_project" | "changes"
  name: string
  args: Record<string, unknown>
  createdAt: number
}

export interface AgentBridgeSessionResponse {
  id: string
  token: string
  path: string
  project: AgentBridgeProjectInfo | null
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
  readOnly: boolean
  expiresAt: number
  ttlMs: number
  startedAt: number
}

export interface AgentBridgeState {
  phase: AgentBridgePhase
  /** The project currently open in the editor tab; the link itself is not bound to it. */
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

export function bridgeStateOnStart(project: { id: string; name: string; description?: string } | null): AgentBridgeState {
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
  const project = response.project ?? (state.projectId ? { id: state.projectId, name: state.projectName, description: state.projectDescription } : null)
  return {
    ...state,
    phase: "active",
    ...projectFields(project),
    session: {
      id: response.id,
      token,
      link,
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

/** The tab moved to another project; a live link stays active and now lists the new open project. */
export function bridgeStateOnProjectChanged(
  state: AgentBridgeState,
  project: { id: string; name: string; description?: string } | null,
): AgentBridgeState {
  const next = projectFields(project)
  if (
    state.projectId === next.projectId &&
    state.projectName === next.projectName &&
    state.projectDescription === next.projectDescription
  ) {
    return state
  }
  return { ...state, ...next }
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
  `Read the instructions at ${link} and work in the Cherry Blossom editor tab that is open in the browser. The project "${projectName}" is open there now. You can list projects, open an existing project or create a blank one, and the tools act on whichever project is open in the tab. The link is temporary and works while sharing stays on.`

/** Turn a browser fetch failure into a sentence someone can act on, keeping the raw text only as a detail. */
export function networkFailure(error: unknown): { message: string; detail: string | null } {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : ""
  const network =
    error instanceof TypeError ||
    /failed to fetch|networkerror|network error|load failed|fetch failed|unable to connect/i.test(raw)
  if (network) return { message: "Couldn't reach the server. Check that it is running and try again.", detail: raw || null }
  return { message: raw || "Couldn't reach the server. Check that it is running and try again.", detail: null }
}

/** Tools a temporary agent link may run. Admin/export tools are not part of this capability. */
export function agentBridgeToolAllowed(name: string): boolean {
  return typeof name === "string" && agentBridgeToolNames.has(name)
}

/** Tools a read-only temporary link may run: the guide, listing/opening projects, and project read tools. */
const AGENT_BRIDGE_READ_ONLY_TOOLS = new Set<string>([...READ_ONLY_TOOLS, "read_guide", "list_projects", "open_project"])

export function agentBridgeToolReadOnly(name: string): boolean {
  return AGENT_BRIDGE_READ_ONLY_TOOLS.has(name)
}

const KNOWN_ADMIN_TOOLS = new Set(["delete_project", "get_project", "replace_project"])
const META_TOOL_NAMES = new Set(["list_projects", "create_project", "open_project"])
const PROJECT_TOOLS_WITH_ID = new Set(MCP_TOOLS.filter((t) => !META_TOOL_NAMES.has(t.name)).map((t) => t.name))
const REQUIRED_PROJECT_TOOLS = new Set(
  MCP_TOOLS.filter((t) => (t.inputSchema.required ?? []).includes("project_id")).map((t) => t.name),
)

export type ScopedAgentToolArgs =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string }

/**
 * Validate a tool call for the project currently open in the tab. Existing project tools take the
 * active project's id filled in at call time; a different project_id is refused and a tool that
 * needs a project fails while none is open. list/open/create manage the active project itself.
 */
export function scopeAgentToolArgs(name: string, rawArgs: unknown, activeProjectId: string | null, readOnly = false): ScopedAgentToolArgs {
  if (!agentBridgeToolAllowed(name)) {
    const known = MCP_TOOLS.some((t) => t.name === name) || KNOWN_ADMIN_TOOLS.has(name)
    return {
      ok: false,
      status: known ? 403 : 404,
      error: known ? `Tool ${name} is not available on this link.` : `Unknown tool ${name}.`,
    }
  }
  if (readOnly && !AGENT_BRIDGE_READ_ONLY_TOOLS.has(name)) {
    return { ok: false, status: 403, error: `Tool ${name} is not available on a read-only link.` }
  }
  const raw = rawArgs === undefined || rawArgs === null ? {} : rawArgs
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, status: 400, error: "Tool arguments must be a JSON object." }
  const args = raw as Record<string, unknown>
  if (args.project_id !== undefined) {
    if (typeof args.project_id !== "string" || !activeProjectId || args.project_id !== activeProjectId) {
      return { ok: false, status: 403, error: "This link works on the project open in the editor tab and cannot access another project." }
    }
  }
  if (REQUIRED_PROJECT_TOOLS.has(name) && !activeProjectId) {
    return { ok: false, status: 409, error: "No project is open in the editor tab. Open one with open_project or create_project." }
  }
  const argsOut = { ...args }
  delete argsOut.project_id
  if (activeProjectId && PROJECT_TOOLS_WITH_ID.has(name)) argsOut.project_id = activeProjectId
  return { ok: true, args: argsOut }
}

async function listAllProjects(storage: ProjectStorage, origin: string): Promise<StoredProjectSummary[]> {
  if (typeof storage.list === "function") return storage.list()
  if (storage.location === "server") {
    const response = await fetch(`${origin.replace(/\/+$/, "")}/api/projects`, { cache: "no-store" })
    if (!response.ok) throw new Error(`Request failed (${response.status})`)
    return (await response.json()) as StoredProjectSummary[]
  }
  return new Promise((resolve) => {
    let settled = false
    let stop: (() => void) | undefined
    const finish = (projects: StoredProjectSummary[]) => {
      if (settled) return
      settled = true
      stop?.()
      resolve(projects)
    }
    stop = storage.watchList(
      (projects) => {
        if (projects) finish(projects)
      },
      () => finish([]),
    )
    const timer = setTimeout(() => finish([]), 500)
    // SAFETY: Node's setTimeout returns a Timeout with unref; DOM timers do not, so the call is optional.
    const nodeTimer = timer as ReturnType<typeof setTimeout> & { unref?: () => void }
    nodeTimer.unref?.()
  })
}

async function waitForProjectOpen(id: string, signal?: AbortSignal, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (signal?.aborted) return false
    if (useProjectStore.getState().project?.id === id) return true
    await new Promise<void>((resolve) => setTimeout(resolve, 25))
  }
  return useProjectStore.getState().project?.id === id
}

async function openProjectInEditor(id: string, signal?: AbortSignal, opener?: (id: string) => boolean): Promise<boolean> {
  if (useProjectStore.getState().project?.id === id) return true
  const started = opener ? opener(id) : openProjectInTab(id)
  if (!started) return false
  return waitForProjectOpen(id, signal)
}

export interface AgentSessionCallHostOptions {
  projectId: string | null
  storage: ProjectStorage
  origin?: string
  readOnly?: boolean
  repository?: boolean
  openProject?: (id: string) => Promise<boolean>
  listProjects?: () => Promise<StoredProjectSummary[]>
}

/**
 * A CallHost for the temporary link. It acts only on the project open in the editor tab when the
 * call runs; it can list project metadata, open a newly created project in the tab, and refuses
 * content reads or writes for any other project.
 */
export function agentSessionCallHost({
  projectId,
  storage,
  origin = currentOrigin(),
  readOnly = false,
  repository = true,
  openProject,
  listProjects,
}: AgentSessionCallHostOptions): CallHost {
  const activeId = projectId
  const isActive = (id: string) => !!activeId && id === activeId
  const active = () => {
    if (!activeId) throw new Error("This temporary link has no project open in the editor tab.")
    return activeId
  }
  const projects: CallProjects = {
    list: async () => (listProjects ? listProjects() : await listAllProjects(storage, origin)),
    load: async (id: string) => (isActive(id) ? storage.load(active()) : null),
    create: async (record: ProjectRecord): Promise<{ id: string }> => {
      if (readOnly) throw new Error("This link is read-only and cannot create projects.")
      const created = await storage.create(record)
      if (openProject) {
        const opened = await openProject(created.id)
        if (!opened) throw new Error(`Created project ${created.id}, but the editor tab couldn't open it.`)
      }
      return created
    },
    push: async (id: string, batch: Parameters<ProjectStorage["push"]>[1]): Promise<PushOutcome> =>
      isActive(id) && !readOnly ? storage.push(active(), batch) : { ok: false, reason: "forbidden" },
    replace: async (id: string, baseRevision: number, record: ProjectRecord): Promise<SaveOutcome> =>
      isActive(id) && !readOnly ? storage.replace(active(), baseRevision, record) : { ok: false, reason: "forbidden" },
  }
  return {
    projects,
    opensProjects: true,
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

/** Older name kept for callers that build a host for one open project. */
export function scopedCallHost(boundProjectId: string, storage: ProjectStorage, origin = currentOrigin(), readOnly = false, repository = true): CallHost {
  return agentSessionCallHost({ projectId: boundProjectId, storage, origin, readOnly, repository })
}

export function normalizeCallToolResult(result: McpToolResult): AgentBridgeToolResult {
  const texts: string[] = []
  const images: AgentBridgeImage[] = []
  for (const content of result.content) {
    if (content.type === "text") texts.push(content.text)
    else if (content.type === "image") images.push({ mediaType: content.mimeType, base64: content.data })
  }
  const normalized: AgentBridgeToolResult = { result: texts.join("\n") }
  if (result.isError) normalized.isError = true
  if (images.length > 0) normalized.images = images
  return normalized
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
  /** Defaults to the project currently open in the editor tab. */
  projectId?: string | null
  name: string
  args: unknown
  readOnly?: boolean
  storage?: ProjectStorage
  signal?: AbortSignal
  origin?: string
  openProject?: (id: string) => boolean
}

/** Validate, scope and run one tool against the project open in the editor tab. */
export async function executeAgentTool({
  projectId,
  name,
  args,
  readOnly = false,
  storage = serverProjectStorage(),
  signal,
  origin = currentOrigin(),
  openProject,
}: ExecuteAgentToolOptions): Promise<AgentBridgeToolResult> {
  installScope()
  const activeId = projectId === undefined ? (useProjectStore.getState().project?.id ?? null) : projectId
  if (!agentBridgeToolAllowed(name)) {
    const known = MCP_TOOLS.some((t) => t.name === name) || KNOWN_ADMIN_TOOLS.has(name)
    return { result: `Error: ${known ? `Tool ${name} is not available on this link.` : `Unknown tool ${name}.`}`, isError: true }
  }
  if (readOnly && !AGENT_BRIDGE_READ_ONLY_TOOLS.has(name)) {
    return { result: `Error: Tool ${name} is not available on a read-only link.`, isError: true }
  }
  if (name === "open_project") {
    const raw = args === undefined || args === null ? {} : args
    if (typeof raw !== "object" || Array.isArray(raw)) return { result: "Error: Tool arguments must be a JSON object.", isError: true }
    const input = raw as Record<string, unknown>
    const selector = input.project ?? input.project_id ?? input.id ?? input.name
    if (typeof selector !== "string" || !selector.trim()) {
      return { result: "Error: project is required: give a project id or exact name from list_projects.", isError: true }
    }
    const wanted = selector.trim()
    let projects: StoredProjectSummary[]
    try {
      projects = await listAllProjects(storage, origin)
    } catch (error) {
      return { result: `Error: Couldn't list projects: ${error instanceof Error ? error.message : String(error)}`, isError: true }
    }
    const found =
      projects.find((p) => p.id === wanted) ??
      projects.find((p) => p.name === wanted) ??
      projects.find((p) => p.name.toLowerCase() === wanted.toLowerCase())
    if (!found) return { result: `Error: There is no project "${wanted}". Use list_projects to see projects and their ids.`, isError: true }
    const opened = await openProjectInEditor(found.id, signal, openProject)
    if (!opened) return { result: `Error: Couldn't open "${found.name}" (project_id ${found.id}) in the editor tab.`, isError: true }
    return { result: `Opened "${found.name}" (project_id ${found.id}) in the editor tab. Later tools act on this project. The link stays active.` }
  }
  const scoped = scopeAgentToolArgs(name, args, activeId, readOnly)
  if (!scoped.ok) return { result: `Error: ${scoped.error}`, isError: true }
  const host = agentSessionCallHost({
    projectId: activeId,
    storage,
    origin,
    readOnly,
    openProject: (id) => openProjectInEditor(id, signal, openProject),
    listProjects: () => listAllProjects(storage, origin),
  })
  try {
    const result = await callTool(host, name, scoped.args, signal)
    return normalizeCallToolResult(result)
  } catch (error) {
    if (signal?.aborted) return { result: "Error: Stopped before the tool finished.", isError: true }
    return { result: `Error: ${error instanceof Error ? error.message : String(error)}`, isError: true }
  }
}

export interface ExecuteRelayOptions {
  storage?: ProjectStorage
  readOnly?: boolean
  origin?: string
}

function relayError(status: number, message: string): AgentBridgeToolResult {
  return { result: JSON.stringify({ error: message, status }), isError: true }
}

/** Answer a server-relayed project content request from the editor tab that has the project open. */
export async function executeRelayRequest(
  request: Pick<AgentBridgeRequest, "kind" | "name" | "args">,
  { storage = serverProjectStorage(), readOnly = false, origin = currentOrigin() }: ExecuteRelayOptions = {},
): Promise<AgentBridgeToolResult> {
  const project = activeProjectInfo()
  const expected = typeof request.args.expectedProjectId === "string" ? request.args.expectedProjectId : null
  const kind = request.kind ?? (request.name === "get_project" || request.name === "replace_project" || request.name === "changes" ? request.name : "tool")
  if (kind === "tool") return { result: "Error: No relay handler for that request.", isError: true }
  if (!project) return relayError(409, "No project is open in the editor tab.")
  if (expected && project.id !== expected) return relayError(409, "The project open in the editor tab changed before this ran.")
  if (kind === "get_project") {
    try {
      const stored = await storage.load(project.id)
      if (!stored) return relayError(404, "The project is no longer available.")
      return { result: JSON.stringify({ ...stored, url: `/p/${project.id}` }) }
    } catch (error) {
      return relayError(500, error instanceof Error ? error.message : String(error))
    }
  }
  if (kind === "replace_project") {
    if (readOnly || project.readOnly) return relayError(403, "This link is read-only and cannot change the project.")
    const record = request.args.record as ProjectRecord | undefined
    if (!record || typeof record !== "object" || typeof record.content !== "string") return relayError(400, "record with content is required.")
    try {
      const existing = await storage.load(project.id)
      if (!existing) return relayError(404, "The project is no longer available.")
      const baseRevision = typeof request.args.baseRevision === "number" ? request.args.baseRevision : existing.revision
      const outcome = await storage.replace(project.id, baseRevision, record)
      return { result: JSON.stringify(outcome) }
    } catch (error) {
      return relayError(500, error instanceof Error ? error.message : String(error))
    }
  }
  if (kind === "changes") {
    const after = typeof request.args.after === "number" ? request.args.after : 0
    try {
      let event: ChangesEvent | null = null
      if (typeof storage.changes === "function") event = await storage.changes(project.id, after)
      else if (storage.location === "server") {
        const response = await fetch(`${origin.replace(/\/+$/, "")}/api/projects/${encodeURIComponent(project.id)}/changes?after=${after}`, { cache: "no-store" })
        if (!response.ok) return relayError(response.status, `Request failed (${response.status})`)
        event = (await response.json()) as ChangesEvent | null
      }
      return { result: JSON.stringify(event) }
    } catch (error) {
      return relayError(500, error instanceof Error ? error.message : String(error))
    }
  }
  return relayError(400, "Unknown relay request.")
}

// ---------- Live session controller ----------

interface ActiveRun {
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
let projectWatchInstalled = false

function currentOrigin(): string {
  return typeof window !== "undefined" && window.location ? window.location.origin : "http://localhost"
}

function currentProject() {
  const project = useProjectStore.getState().project
  return project ? { id: project.id, name: project.name, description: project.description ?? "" } : null
}

function activeProjectInfo(): AgentBridgeProjectInfo | null {
  const project = useProjectStore.getState().project
  if (!project) return null
  return {
    id: project.id,
    name: project.name,
    description: project.description ?? "",
    readOnly: useProjectStore.getState().role === "viewer",
  }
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
    setState((state) => bridgeStateOnEnded(state, reason, reason === "expired" ? "The temporary link expired." : "Sharing was stopped."))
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

async function createSessionFor() {
  if (active) return
  const project = currentProject()
  const roleViewer = useProjectStore.getState().role === "viewer"
  const readOnly = roleViewer
  const run: ActiveRun = {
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
      body: JSON.stringify({ readOnly, project: activeProjectInfo() }),
      signal: run.controller.signal,
      cache: "no-store",
    })
  } catch (error) {
    if (run.stopped || run.generation !== generation || active !== run) return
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
    if (run.stopped || run.generation !== generation || active !== run) return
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
  run.sessionId = created.id
  run.expiresAt = created.expiresAt
  run.ttlMs = created.ttlMs
  run.readOnly = created.readOnly === true || readOnly
  const origin = currentOrigin()
  setState((state) => bridgeStateOnCreated(state, created, origin))
  installLifecycleListeners()
  // The link belongs to the tab: show whatever project is open now, even if it switched during creation.
  agentBridgeProjectChanged(currentProject()?.id ?? null)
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

async function reportCurrentProject(run: ActiveRun) {
  if (run.stopped || active !== run || !run.sessionId) return
  try {
    await fetch(`/api/agent/sessions/${encodeURIComponent(run.sessionId)}/heartbeat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: activeProjectInfo() }),
      signal: run.controller.signal,
      cache: "no-store",
    })
  } catch {
    // The next poll or heartbeat decides whether the session is still alive.
  }
}

async function pollOnce(run: ActiveRun) {
  if (run.stopped || active !== run || !run.sessionId) return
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
      setState((state) => ({
        ...state,
        activity: { ...state.activity, pendingRequests: Math.max(1, state.activity.pendingRequests) },
      }))
      const effectiveReadOnly = run.readOnly || useProjectStore.getState().role === "viewer"
      const kind = request.kind ?? (request.name === "get_project" || request.name === "replace_project" || request.name === "changes" ? request.name : "tool")
      const result =
        kind === "tool"
          ? await executeAgentTool({
              name: request.name,
              args: request.args,
              readOnly: effectiveReadOnly,
              signal: run.controller.signal,
            })
          : await executeRelayRequest(request, {
              storage: serverProjectStorage(),
              readOnly: effectiveReadOnly,
            })
      if (run.stopped || active !== run) return
      const posted = await fetch(`/api/agent/sessions/${encodeURIComponent(run.sessionId)}/results/${encodeURIComponent(request.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...result, project: activeProjectInfo() }),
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
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: activeProjectInfo() }),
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
  if (!projectWatchInstalled) {
    projectWatchInstalled = true
    useProjectStore.subscribe((state, prev) => {
      if (
        state.project?.id !== prev.project?.id ||
        state.project?.name !== prev.project?.name ||
        state.project?.description !== prev.project?.description ||
        state.role !== prev.role
      ) {
        agentBridgeProjectChanged(state.project?.id ?? null)
      }
    })
  }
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
  if (!visibilityInstalled && typeof document !== "undefined") {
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

/** Open the Agents top-bar popover and start a temporary link for this editor tab, if one isn't running. */
export function openAgents() {
  useUi.getState().setAgentsOpen(true)
  const run = active
  if (run) {
    agentBridgeProjectChanged()
    return
  }
  const project = currentProject()
  if (!project) {
    resetStateForProject(null)
    return
  }
  void createSessionFor()
}

/** Close the top-bar popover when open (ending its link), otherwise open it and start a link. */
export function toggleAgents() {
  if (useUi.getState().agentsOpen) closeAgents()
  else openAgents()
}

/** Explicitly close the top-bar popover and end its temporary link. */
export function closeAgents() {
  useUi.getState().setAgentsOpen(false)
  panelClosedNow()
}

/** Start (or restart) sharing for this editor tab from the panel's Enable agents button. */
export function enableAgents() {
  const run = active
  if (run) {
    agentBridgeProjectChanged()
    return
  }
  const project = currentProject()
  if (!project) {
    resetStateForProject(null)
    return
  }
  void createSessionFor()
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

/**
 * Called as the project under the open tab changes: a live link survives the switch, showing the
 * new project and reporting it to the server. Read-only links stay read-only.
 */
export function agentBridgeProjectChanged(_projectId?: string | null) {
  const project = currentProject()
  setState((state) => bridgeStateOnProjectChanged(state, project))
  const run = active
  if (run) void reportCurrentProject(run)
}

function closePanelRun() {
  if (active) stopActiveRun("stopped", "idle")
  else resetStateForProject()
}

/**
 * Panel mount lifecycle: closing/unmounting the panel while it is closed revokes its link. The
 * link survives the panel unmounting briefly during a project switch because the panel stays open.
 */
export function panelMounted(): () => void {
  panelMounts++
  return () => {
    panelMounts--
    setTimeout(() => {
      if (panelMounts === 0 && !useUi.getState().agentsOpen) closePanelRun()
    }, 0)
  }
}

/** Explicit immediate close (close button, top-bar toggle or Ctrl+L while the panel is open). */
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
  useUi.getState().setAgentsOpen(false)
}

/** Build the App capability object for the web host. */
export function createWebAgentBridge(ui: { Panel: ComponentType; TopBar: ComponentType }): AgentBridgeCapability {
  installLifecycleListeners()
  return {
    Panel: ui.Panel,
    TopBar: ui.TopBar,
    open: openAgents,
    toggle: toggleAgents,
  }
}
