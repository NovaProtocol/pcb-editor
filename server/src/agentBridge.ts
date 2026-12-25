import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import type http from "node:http"
import path from "node:path"
import { fileVersion, type ProjectFolder } from "../../desktop/main/projects"
import { AGENT_BRIDGE_TOOLS, READ_ONLY_TOOLS, type McpTool } from "../../desktop/mcp/tools"
import { parseProjectFile, summarizeProject } from "../../src/model/projectFile"
import type { ProjectRecord, SaveOutcome } from "../../src/store/storage"
import { isJsonContentType } from "./requestGuard"
import type { PartsRepository } from "./repository"
import { DigiKeyError, type DigiKeyService } from "./digikey"
import { digikeySendError, sendDigiKeyDatasheet } from "./digikeyRoutes"
import { callDigiKeyTool, DIGIKEY_TOOL_NAME_SET, DIGIKEY_TOOLS } from "./digikeyTools"
import { CAMERA_VIEW_NAMES } from "../../src/editor/three/home"

// The agent bridge: a capability link to the browser editor tab. A browser panel creates a session,
// polls for relayed calls and posts back what the tab answered; an outside agent reads the link's
// instructions and calls its endpoints. One project is open in the tab at a time: the browser is
// authoritative for which project that is, and every project content operation is relayed to it.
// Legacy temporary sessions live in memory and end when the tab stops checking in; persistent links
// are saved to DATA_DIR/agent-links.json and stay valid across tab close, reload and server restart
// until the owner regenerates or revokes them. Project tools still run in an open editor tab.

const DEFAULT_TTL_MS = 40_000
const MIN_TTL_MS = 250
const MAX_TTL_MS = 300_000
const DEFAULT_TOOL_TIMEOUT_MS = 60_000
const MAX_TOOL_TIMEOUT_MS = 300_000
const MAX_JSON = 64 * 1024 * 1024
const MAX_ENDED = 2_000
const MAX_LIVE_SESSIONS = 64
const PRESENCE_MS = 15_000
const PERSISTENT_FILE = "agent-links.json"
const ENDED_KEEP_MS = 60 * 60 * 1_000
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/
const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,128}$/
const TOOL_NAME_RE = /^[a-z0-9_]+$/
const PROJECT_ID_RE = /^[A-Za-z0-9_-]+$/

// The link reaches the projects folder for listing metadata only. Project content is never read or
// written here; GET/PUT /project, /changes and every project tool are relayed to the live editor.
const CONTROL_TOOLS = new Set(["list_projects", "open_project", "create_project"])
const READ_ONLY_BRIDGE_TOOLS = new Set<string>([...READ_ONLY_TOOLS, ...DIGIKEY_TOOL_NAME_SET, "read_guide", "list_projects"])
const ALLOWED_TOOLS = new Map<string, McpTool>([...AGENT_BRIDGE_TOOLS, ...DIGIKEY_TOOLS].map((t) => [t.name, t]))
const KNOWN_TOOLS = new Set([...ALLOWED_TOOLS.keys(), "delete_project", "export_files", "get_project", "replace_project"])

class AgentError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly reason?: string,
  ) {
    super(message)
  }
}

type EndReason = "expired" | "revoked" | "replaced" | "restarted"

function endReasonOf(reason: string): EndReason | string {
  if (reason === "Server stopped") return "restarted"
  return reason
}

function endedMessage(reason: string): string {
  switch (endReasonOf(reason)) {
    case "expired":
      return "This agent link has expired."
    case "revoked":
      return "This agent link was revoked."
    case "replaced":
      return "This agent link was replaced by a newer link."
    case "restarted":
      return "The server restarted, so this agent link ended."
    default:
      return "This agent link has ended."
  }
}

function envMs(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === "") return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const sha256 = (text: string) => createHash("sha256").update(text).digest()

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  if (res.headersSent) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  })
  res.end(payload)
}

function sendText(res: http.ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8") {
  if (res.headersSent) return
  res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body), "cache-control": "no-store" })
  res.end(body)
}

function applyAgentCors(res: http.ServerResponse) {
  res.setHeader("access-control-allow-origin", "*")
  res.setHeader("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS")
  res.setHeader("access-control-allow-headers", "content-type, accept, authorization")
  res.setHeader("access-control-max-age", "600")
}

async function readBody(req: http.IncomingMessage, limit = MAX_JSON): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const finish = (error?: Error) => {
      if (done) return
      done = true
      req.off("data", onData)
      req.off("end", onEnd)
      req.off("error", onError)
      if (error) {
        req.resume()
        reject(error)
      } else resolve(Buffer.concat(chunks))
    }
    const onData = (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) return finish(new AgentError(413, "Request body is too large."))
      chunks.push(chunk)
    }
    const onEnd = () => finish()
    const onError = (e: Error) => finish(e)
    req.on("data", onData)
    req.on("end", onEnd)
    req.on("error", onError)
  })
}

async function readJson(req: http.IncomingMessage, allowEmpty = false): Promise<unknown> {
  if (!isJsonContentType(req)) throw new AgentError(415, "Content-Type must be application/json.")
  const body = await readBody(req)
  if (!body.length) {
    if (allowEmpty) return {}
    throw new AgentError(400, "Request body is required.")
  }
  try {
    return JSON.parse(body.toString("utf8")) as unknown
  } catch {
    throw new AgentError(400, "Request body is not valid JSON.")
  }
}

function hasBody(req: http.IncomingMessage): boolean {
  const length = req.headers["content-length"]
  return (length !== undefined && length !== "0") || req.headers["transfer-encoding"] !== undefined
}

async function readOptionalJson(req: http.IncomingMessage): Promise<unknown> {
  if (!hasBody(req)) return undefined
  return readJson(req)
}

function parseRecord(value: unknown): ProjectRecord {
  if (!isObject(value)) throw new AgentError(400, "record must be an object.")
  if (typeof value.content !== "string") throw new AgentError(400, "record.content must be a string.")
  if (typeof value.name !== "string") throw new AgentError(400, "record.name must be a string.")
  if (typeof value.componentCount !== "number" || !Number.isFinite(value.componentCount)) {
    throw new AgentError(400, "record.componentCount must be a number.")
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(value.content)
  } catch {
    throw new AgentError(400, "record.content is not valid JSON.")
  }
  if (!isObject(parsed)) throw new AgentError(400, "record.content is not a project file.")
  return {
    name: value.name,
    description: typeof value.description === "string" ? value.description : "",
    componentCount: value.componentCount,
    content: value.content,
    formatVersion: typeof value.formatVersion === "number" ? value.formatVersion : fileVersion(parsed),
  }
}

export interface AgentToolImage {
  mediaType: string
  base64: string
  width?: number
  height?: number
}

export interface AgentToolResult {
  result: string
  isError?: boolean
  images?: AgentToolImage[]
}

type RelayKind = "tool" | "get_project" | "replace_project" | "changes"

interface PendingRequest {
  id: string
  seq: number
  kind: RelayKind
  name: string
  args: Record<string, unknown>
  createdAt: number
  settled: boolean
  deliveredAt: number | null
  resolve: (result: AgentToolResult) => void
  reject: (error: AgentError) => void
  timer: ReturnType<typeof setTimeout>
}

interface ActiveProject {
  id: string
  name: string
  description: string
  readOnly: boolean
}

interface Session {
  id: string
  tokenHash: Buffer
  /** Persistent links are saved on disk and never expire until regenerated or revoked. */
  persistent: boolean
  /** Link-level permission fixed when the session starts: a read-only link stays read-only. */
  readOnly: boolean
  /** The browser-reported project currently open in the editor tab, or null. */
  activeProject: ActiveProject | null
  createdAt: number
  expiresAt: number
  ttlMs: number
  lastClientSeen: number
  activity: {
    agentCalls: number
    lastAgentCallAt: number | null
    lastClientPollAt: number | null
    lastHeartbeatAt: number | null
    lastToolAt: number | null
  }
  requests: Map<string, PendingRequest>
  seq: number
}

interface EndedToken {
  reason: string
  at: number
}

interface StoredPersistentLink {
  id: string
  tokenHash: string
  readOnly: boolean
  activeProject: ActiveProject | null
  createdAt: number
  lastClientSeen: number
  activity: Session["activity"]
}

interface PersistentFile {
  version: 1
  links: StoredPersistentLink[]
  ended: Array<{ hash: string; reason: string; at: number }>
}

interface AgentInstructions {
  name: string
  instructions: string
  project: { id: string; name: string; description: string } | null
  readOnly: boolean
  scope: { activeProjectId: string | null; projectId: string | null; readOnly: boolean; summary: string }
  expiresAt: string | null
  expiresInSeconds: number | null
  persistent: boolean
  editorConnected: boolean
  ttlMs: number
  basePath: string
  origin: string
  endpoints: { method: string; path: string; description: string }[]
  examples: string[]
  guides: Record<string, string>
  notes: string[]
}

function parseActiveProject(value: unknown): ActiveProject | null {
  if (value === null || value === undefined) return null
  if (!isObject(value)) throw new AgentError(400, "project must be an object or null.")
  const id = typeof value.id === "string" ? value.id.trim() : ""
  if (!id || !PROJECT_ID_RE.test(id)) throw new AgentError(400, "Invalid project id.")
  return {
    id,
    name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : id,
    description: typeof value.description === "string" ? value.description : "",
    readOnly: value.readOnly === true,
  }
}

const effectiveReadOnly = (session: Session): boolean => session.readOnly || session.activeProject?.readOnly === true
const projectSummaryOf = (p: ActiveProject | null) => (p ? { id: p.id, name: p.name, description: p.description } : null)

const toolList = (readOnly = false): Array<{ name: string; title: string; description: string; inputSchema: unknown; annotations: McpTool["annotations"] }> =>
  [...ALLOWED_TOOLS.values()]
    .filter((t) => !readOnly || READ_ONLY_BRIDGE_TOOLS.has(t.name))
    .map((t) => {
      const properties = { ...(t.inputSchema.properties ?? {}) }
      delete properties.project_id
      const required = (t.inputSchema.required ?? []).filter((key) => key !== "project_id")
      return {
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: { type: "object" as const, properties, ...(required.length ? { required } : {}) },
        annotations: t.annotations,
      }
    })

function toolArgsFor(raw: unknown, projectId: string): Record<string, unknown> {
  if (!isObject(raw)) throw new AgentError(400, "Tool arguments must be a JSON object.")
  const given = raw.project_id
  if (given !== undefined && (typeof given !== "string" || given !== projectId)) {
    throw new AgentError(403, "This link works on the project open in the editor tab and cannot access another project.")
  }
  return { ...raw, project_id: projectId }
}

function parseToolResult(value: unknown): AgentToolResult {
  if (!isObject(value)) throw new AgentError(400, "The result must be an object.")
  let result = typeof value.result === "string" ? value.result : null
  let isError = value.isError === true
  let images: AgentToolImage[] = []
  const readImages = (rawImages: unknown) => {
    if (rawImages === undefined) return
    if (!Array.isArray(rawImages)) throw new AgentError(400, "images must be a list.")
    for (const image of rawImages) {
      if (!isObject(image)) throw new AgentError(400, "Each image must be an object.")
      const mediaType = typeof image.mediaType === "string" ? image.mediaType : typeof image.mimeType === "string" ? image.mimeType : null
      const base64 = typeof image.base64 === "string" ? image.base64 : typeof image.data === "string" ? image.data : null
      if (!mediaType || !base64) throw new AgentError(400, "Each image needs mediaType and base64.")
      images.push({
        mediaType,
        base64,
        ...(typeof image.width === "number" && Number.isFinite(image.width) && { width: image.width }),
        ...(typeof image.height === "number" && Number.isFinite(image.height) && { height: image.height }),
      })
    }
  }
  if (result === null && Array.isArray(value.content)) {
    const texts: string[] = []
    images = []
    for (const part of value.content) {
      if (!isObject(part)) continue
      if (part.type === "text" && typeof part.text === "string") texts.push(part.text)
      if (part.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
        images.push({ mediaType: part.mimeType, base64: part.data })
      }
    }
    result = texts.join("\n")
    isError = value.isError === true
  } else {
    readImages(value.images)
  }
  if (result === null) throw new AgentError(400, "The result must include a text result.")
  return { result, ...(isError && { isError: true }), ...(images.length && { images }) }
}

export class AgentBridge {
  private readonly sessions = new Map<string, Session>()
  private readonly tokens = new Map<string, Session>()
  private readonly endedTokens = new Map<string, EndedToken>()
  private readonly endedSessions = new Map<string, EndedToken>()
  private readonly persistentEnded = new Map<string, EndedToken>()
  private readonly persistentPath: string | null
  private readonly ready: Promise<void>
  private persistChain: Promise<void> = Promise.resolve()
  private readonly ttlMs = envMs("AGENT_SESSION_TTL_MS", DEFAULT_TTL_MS, MIN_TTL_MS, MAX_TTL_MS)
  private readonly toolTimeoutMs = envMs("AGENT_TOOL_TIMEOUT_MS", DEFAULT_TOOL_TIMEOUT_MS, 50, MAX_TOOL_TIMEOUT_MS)
  private readonly sweepTimer: ReturnType<typeof setInterval>
  private closed = false

  constructor(
    private readonly folder: ProjectFolder,
    private readonly repository?: PartsRepository,
    dataDir?: string,
    private readonly digikey?: DigiKeyService,
  ) {
    this.persistentPath = dataDir ? path.join(dataDir, PERSISTENT_FILE) : null
    this.ready = this.loadPersistent()
    const sweepMs = Math.max(25, Math.min(Math.floor(this.ttlMs / 4), 1000))
    this.sweepTimer = setInterval(() => this.sweep(), sweepMs)
    this.sweepTimer.unref?.()
  }

  private async loadPersistent(): Promise<void> {
    if (!this.persistentPath) return
    let raw: string
    try {
      raw = await readFile(this.persistentPath, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Could not read persistent agent links", error)
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      console.error("Persistent agent links file is not valid JSON; ignoring it")
      return
    }
    if (!isObject(parsed)) return
    const ended = Array.isArray(parsed.ended) ? parsed.ended : []
    for (const item of ended) {
      if (!isObject(item) || typeof item.hash !== "string" || !/^[a-f0-9]{64}$/.test(item.hash)) continue
      this.persistentEnded.set(item.hash, { reason: typeof item.reason === "string" ? item.reason : "revoked", at: typeof item.at === "number" ? item.at : Date.now() })
    }
    const links = Array.isArray(parsed.links) ? parsed.links : []
    for (const item of links) {
      if (!isObject(item)) continue
      const id = typeof item.id === "string" ? item.id : ""
      const tokenHash = typeof item.tokenHash === "string" ? item.tokenHash : ""
      if (!SESSION_ID_RE.test(id) || !/^[a-f0-9]{64}$/.test(tokenHash)) continue
      if (this.persistentEnded.has(tokenHash)) continue
      let activeProject: ActiveProject | null = null
      try {
        activeProject = parseActiveProject(item.activeProject)
      } catch {
        activeProject = null
      }
      const activity = isObject(item.activity)
        ? {
            agentCalls: typeof item.activity.agentCalls === "number" ? item.activity.agentCalls : 0,
            lastAgentCallAt: typeof item.activity.lastAgentCallAt === "number" ? item.activity.lastAgentCallAt : null,
            lastClientPollAt: typeof item.activity.lastClientPollAt === "number" ? item.activity.lastClientPollAt : null,
            lastHeartbeatAt: typeof item.activity.lastHeartbeatAt === "number" ? item.activity.lastHeartbeatAt : null,
            lastToolAt: typeof item.activity.lastToolAt === "number" ? item.activity.lastToolAt : null,
          }
        : { agentCalls: 0, lastAgentCallAt: null, lastClientPollAt: null, lastHeartbeatAt: null, lastToolAt: null }
      const session: Session = {
        id,
        tokenHash: Buffer.from(tokenHash, "hex"),
        persistent: true,
        readOnly: item.readOnly === true,
        activeProject,
        createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
        expiresAt: Number.MAX_SAFE_INTEGER,
        ttlMs: 0,
        lastClientSeen: typeof item.lastClientSeen === "number" ? item.lastClientSeen : 0,
        activity,
        requests: new Map(),
        seq: 0,
      }
      this.sessions.set(id, session)
      this.tokens.set(tokenHash, session)
    }
  }

  /** Save the current persistent links atomically, one write at a time. */
  private persist(): Promise<void> {
    if (!this.persistentPath) return Promise.resolve()
    const target = this.persistentPath
    const data: PersistentFile = {
      version: 1,
      links: [...this.sessions.values()]
        .filter((s) => s.persistent)
        .map((s) => ({
          id: s.id,
          tokenHash: s.tokenHash.toString("hex"),
          readOnly: s.readOnly,
          activeProject: s.activeProject,
          createdAt: s.createdAt,
          lastClientSeen: s.lastClientSeen,
          activity: { ...s.activity },
        })),
      ended: [...this.persistentEnded.entries()].map(([hash, ended]) => ({ hash, reason: ended.reason, at: ended.at })),
    }
    const write = async () => {
      try {
        await mkdir(path.dirname(target), { recursive: true })
        const temp = `${target}.${process.pid}.tmp`
        await writeFile(temp, JSON.stringify(data), { mode: 0o600 })
        await rename(temp, target)
      } catch (error) {
        console.error("Could not save persistent agent links", error)
      }
    }
    this.persistChain = this.persistChain.then(write, write)
    return this.persistChain
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.sweepTimer)
    for (const session of [...this.sessions.values()]) {
      if (session.persistent) {
        // Keep the link valid for the next server start; only in-flight calls end now.
        for (const request of session.requests.values()) {
          if (request.settled) continue
          request.settled = true
          clearTimeout(request.timer)
          request.reject(new AgentError(503, "The server stopped before the editor answered. The link is still valid; retry after it restarts.", "restarted"))
        }
        session.requests.clear()
      } else {
        this.endSession(session, "Server stopped")
      }
    }
  }

  /** Handle the bridge's session API and agent endpoints; false for every other route. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
    await this.ready
    const pathname = url.pathname
    if (pathname === "/agent" || pathname.startsWith("/agent/")) {
      await this.handleAgent(req, res, url, pathname)
      return true
    }
    if (pathname === "/api/agent" || pathname.startsWith("/api/agent/")) {
      await this.handleSessionApi(req, res, url, pathname)
      return true
    }
    return false
  }

  private touch(session: Session, now = Date.now()) {
    session.lastClientSeen = now
    if (!session.persistent) session.expiresAt = now + session.ttlMs
  }

  private sweep() {
    if (this.closed) return
    const now = Date.now()
    for (const session of [...this.sessions.values()]) {
      if (!session.persistent && now > session.expiresAt) this.endSession(session, "expired")
    }
    for (const [key, ended] of this.endedTokens) if (now - ended.at > ENDED_KEEP_MS) this.endedTokens.delete(key)
    for (const [key, ended] of this.endedSessions) if (now - ended.at > ENDED_KEEP_MS) this.endedSessions.delete(key)
    this.cap(this.endedTokens)
    this.cap(this.endedSessions)
  }

  private cap(map: Map<string, EndedToken>) {
    while (map.size > MAX_ENDED) {
      const first = map.keys().next().value
      if (first === undefined) break
      map.delete(first)
    }
  }

  private endSession(session: Session, reason: string, status = 410) {
    if (!this.sessions.has(session.id)) return
    this.sessions.delete(session.id)
    const hex = session.tokenHash.toString("hex")
    this.tokens.delete(hex)
    const code = endReasonOf(reason)
    const ended = { reason: code, at: Date.now() }
    this.endedTokens.set(hex, ended)
    this.endedSessions.set(session.id, ended)
    this.cap(this.endedTokens)
    this.cap(this.endedSessions)
    if (session.persistent) {
      this.persistentEnded.set(hex, ended)
      void this.persist()
    }
    for (const request of session.requests.values()) {
      if (request.settled) continue
      request.settled = true
      clearTimeout(request.timer)
      request.reject(new AgentError(status, endedMessage(code), code))
    }
    session.requests.clear()
  }

  private activeSessionById(id: string): Session {
    const session = this.sessions.get(id)
    if (!session) {
      const ended = this.endedSessions.get(id)
      if (ended) throw new AgentError(410, endedMessage(ended.reason), ended.reason)
      throw new AgentError(404, "Session not found.", "restarted")
    }
    if (!session.persistent && Date.now() > session.expiresAt) {
      this.endSession(session, "expired")
      throw new AgentError(410, "This session has expired.", "expired")
    }
    return session
  }

  private activeSessionByToken(token: string): Session {
    if (!TOKEN_RE.test(token)) throw new AgentError(401, "Invalid or missing agent link.")
    const hash = sha256(token)
    const hex = hash.toString("hex")
    const session = this.tokens.get(hex)
    if (!session) {
      const ended = this.endedTokens.get(hex) ?? this.persistentEnded.get(hex)
      if (ended) throw new AgentError(410, endedMessage(ended.reason), ended.reason)
      throw new AgentError(401, "This agent link is not valid.")
    }
    if (!timingSafeEqual(hash, session.tokenHash)) throw new AgentError(401, "This agent link is not valid.")
    if (!session.persistent && Date.now() > session.expiresAt) {
      this.endSession(session, "expired")
      throw new AgentError(410, "This agent link has expired.", "expired")
    }
    session.activity.agentCalls++
    session.activity.lastAgentCallAt = Date.now()
    return session
  }

  private async applyClientState(session: Session, state: Record<string, unknown>): Promise<void> {
    let explicitReadOnly: boolean | undefined
    if ("project" in state || "activeProject" in state) {
      const raw = "project" in state ? state.project : state.activeProject
      session.activeProject = parseActiveProject(raw)
      if (isObject(raw) && typeof raw.readOnly === "boolean") explicitReadOnly = raw.readOnly
    }
    if ("projectId" in state) {
      const raw = state.projectId
      let next: string | null
      if (raw === null || raw === undefined || raw === "") next = null
      else if (typeof raw === "string") {
        const trimmed = raw.trim()
        if (!trimmed) next = null
        else {
          if (!PROJECT_ID_RE.test(trimmed)) throw new AgentError(400, "Invalid project id.")
          next = trimmed
        }
      } else throw new AgentError(400, "projectId must be a string or null.")
      if (next === null) session.activeProject = null
      else if (session.activeProject?.id !== next) {
        const projects = await this.folder.list()
        const found = projects.find((p) => p.id === next)
        session.activeProject = {
          id: next,
          name: found?.name ?? next,
          description: found?.description ?? "",
          readOnly: false,
        }
      }
    }
    if ("readOnly" in state) {
      if (typeof state.readOnly !== "boolean") throw new AgentError(400, "readOnly must be a boolean.")
      if (!session.persistent) session.readOnly = state.readOnly
    } else if (explicitReadOnly !== undefined) {
      if (!session.persistent) session.readOnly = explicitReadOnly
    }
    if (session.persistent) void this.persist()
  }

  private queryState(url: URL): Record<string, unknown> {
    const state: Record<string, unknown> = {}
    if (url.searchParams.has("projectId")) state.projectId = url.searchParams.get("projectId")
    if (url.searchParams.has("readOnly")) {
      const raw = url.searchParams.get("readOnly")
      if (raw === "true") state.readOnly = true
      else if (raw === "false") state.readOnly = false
      else throw new AgentError(400, "readOnly must be true or false.")
    }
    return state
  }

  private async summaryForId(id: string): Promise<ActiveProject | null> {
    if (!PROJECT_ID_RE.test(id)) throw new AgentError(400, "Invalid project id.")
    const projects = await this.folder.list()
    const found = projects.find((p) => p.id === id)
    if (!found) return null
    return { id: found.id, name: found.name, description: found.description ?? "", readOnly: false }
  }

  private async handleSessionApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, pathname: string) {
    try {
      if (pathname === "/api/agent/links/current") {
        if (req.method === "GET") {
          const now = Date.now()
          const link = [...this.sessions.values()]
            .filter((s) => s.persistent)
            .sort((a, b) => b.createdAt - a.createdAt)[0]
          sendJson(res, 200, {
            link: link
              ? {
                  id: link.id,
                  readOnly: effectiveReadOnly(link),
                  project: projectSummaryOf(link.activeProject),
                  createdAt: link.createdAt,
                  lastClientSeen: link.lastClientSeen,
                  editorConnected: now - link.lastClientSeen < PRESENCE_MS,
                  activity: { ...link.activity, pendingRequests: link.requests.size },
                }
              : null,
          })
          return
        }
        if (req.method === "DELETE") {
          for (const session of [...this.sessions.values()]) {
            if (session.persistent) this.endSession(session, "revoked")
          }
          await this.persist()
          sendJson(res, 200, { ok: true })
          return
        }
        return sendJson(res, 405, { error: "Method not allowed." })
      }
      if (pathname === "/api/agent/sessions") {
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." })
        const body = await readJson(req, true)
        if (!isObject(body)) throw new AgentError(400, "The request body must be an object.")
        if (body.readOnly !== undefined && typeof body.readOnly !== "boolean") throw new AgentError(400, "readOnly must be a boolean.")
        if (body.persistent !== undefined && typeof body.persistent !== "boolean") throw new AgentError(400, "persistent must be a boolean.")
        if (body.replace !== undefined && typeof body.replace !== "boolean") throw new AgentError(400, "replace must be a boolean.")
        const persistent = body.persistent === true
        if (persistent) {
          const existing = [...this.sessions.values()].filter((s) => s.persistent)
          if (existing.length && body.replace !== true) {
            throw new AgentError(409, "A persistent link already exists. Open the Agents panel in the browser that created it, or POST again with replace true to regenerate it.")
          }
          for (const old of existing) this.endSession(old, "replaced")
        }
        let activeProject: ActiveProject | null = null
        if (body.project !== undefined) activeProject = parseActiveProject(body.project)
        else if (body.activeProject !== undefined) activeProject = parseActiveProject(body.activeProject)
        else if (typeof body.projectId === "string" && body.projectId.trim()) {
          activeProject = await this.summaryForId(body.projectId.trim())
          if (!activeProject) throw new AgentError(404, "Project not found.")
        } else if (body.projectId !== undefined && body.projectId !== null && body.projectId !== "") {
          throw new AgentError(400, "projectId must be a non-empty string.")
        }
        const readOnly = body.readOnly === true || activeProject?.readOnly === true
        // Each open tab keeps its own live session; only the total count is capped.
        if (this.sessions.size >= MAX_LIVE_SESSIONS) {
          const oldest = [...this.sessions.values()]
            .filter((s) => s.persistent === persistent)
            .sort((a, b) => a.createdAt - b.createdAt)[0]
          if (oldest) this.endSession(oldest, "replaced")
        }
        const now = Date.now()
        const id = randomBytes(16).toString("base64url")
        const token = randomBytes(24).toString("base64url")
        const tokenHash = sha256(token)
        const session: Session = {
          id,
          tokenHash,
          persistent,
          readOnly: persistent ? body.readOnly === true || activeProject?.readOnly === true : readOnly,
          activeProject,
          createdAt: now,
          expiresAt: persistent ? Number.MAX_SAFE_INTEGER : now + this.ttlMs,
          ttlMs: persistent ? 0 : this.ttlMs,
          lastClientSeen: now,
          activity: { agentCalls: 0, lastAgentCallAt: null, lastClientPollAt: null, lastHeartbeatAt: null, lastToolAt: null },
          requests: new Map(),
          seq: 0,
        }
        this.sessions.set(id, session)
        this.tokens.set(tokenHash.toString("hex"), session)
        if (persistent) await this.persist()
        sendJson(res, 200, {
          id,
          token,
          path: `/agent/${token}`,
          project: projectSummaryOf(session.activeProject),
          projectId: session.activeProject?.id ?? null,
          readOnly: effectiveReadOnly(session),
          persistent,
          expiresAt: session.persistent ? Number.MAX_SAFE_INTEGER : session.expiresAt,
          ttlMs: session.ttlMs,
        })
        return
      }

      const match = pathname.match(/^\/api\/agent\/sessions\/([^/]+)(?:\/(heartbeat|revoke|requests|results))?(?:\/([^/]+))?$/)
      if (!match) return sendJson(res, 404, { error: "Not found." })
      const id = match[1]
      if (!SESSION_ID_RE.test(id)) return sendJson(res, 404, { error: "Session not found." })
      const action = match[2] ?? ""
      const tail = match[3] ?? ""

      if (action === "revoke" && !tail) {
        if (req.method !== "POST" && req.method !== "DELETE") return sendJson(res, 405, { error: "Method not allowed." })
        const session = this.sessions.get(id)
        if (session) {
          const persistent = session.persistent
          this.endSession(session, "revoked")
          if (persistent) await this.persist()
        }
        sendJson(res, 200, { ok: true })
        return
      }

      if (action === "heartbeat" && !tail) {
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." })
        const session = this.activeSessionById(id)
        const body = await readOptionalJson(req)
        if (body !== undefined) {
          if (!isObject(body)) throw new AgentError(400, "The request body must be an object.")
          await this.applyClientState(session, body)
        }
        const now = Date.now()
        this.touch(session, now)
        session.activity.lastHeartbeatAt = now
        sendJson(res, 200, {
          status: "active",
          project: projectSummaryOf(session.activeProject),
          projectId: session.activeProject?.id ?? null,
          readOnly: effectiveReadOnly(session),
          projectReadOnly: session.activeProject?.readOnly === true,
          expiresAt: session.expiresAt,
          ttlMs: session.ttlMs,
          activity: { ...session.activity, pendingRequests: session.requests.size, lastClientSeen: session.lastClientSeen },
        })
        return
      }

      if (action === "requests" && !tail) {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." })
        const session = this.activeSessionById(id)
        const rawAfter = url.searchParams.get("after") ?? "0"
        const after = Number(rawAfter)
        if (!Number.isInteger(after) || after < 0) throw new AgentError(400, "after must be a non-negative integer.")
        await this.applyClientState(session, this.queryState(url))
        const now = Date.now()
        this.touch(session, now)
        session.activity.lastClientPollAt = now
        const requests = [...session.requests.values()]
          .filter((r) => !r.settled && r.seq > after)
          .sort((a, b) => a.seq - b.seq)
          .map((r) => {
            r.deliveredAt ??= now
            return { id: r.id, seq: r.seq, kind: r.kind, name: r.name, args: r.args, createdAt: r.createdAt }
          })
        sendJson(res, 200, {
          status: "active",
          project: projectSummaryOf(session.activeProject),
          projectId: session.activeProject?.id ?? null,
          requests,
          readOnly: effectiveReadOnly(session),
          projectReadOnly: session.activeProject?.readOnly === true,
          expiresAt: session.expiresAt,
          ttlMs: session.ttlMs,
          activity: { ...session.activity, pendingRequests: session.requests.size, lastClientSeen: session.lastClientSeen },
        })
        return
      }

      if (action === "results" && tail) {
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." })
        const session = this.activeSessionById(id)
        const body = await readJson(req)
        if (!isObject(body)) throw new AgentError(400, "The result must be an object.")
        const result = parseToolResult(body)
        const request = session.requests.get(tail)
        if (!request || request.settled) throw new AgentError(404, "No pending tool call with that id.")
        await this.applyClientState(session, body)
        request.settled = true
        clearTimeout(request.timer)
        session.requests.delete(tail)
        session.activity.lastToolAt = Date.now()
        request.resolve(result)
        sendJson(res, 200, { ok: true })
        return
      }

      sendJson(res, 404, { error: "Not found." })
    } catch (error) {
      this.sendError(res, error)
    }
  }

  private async handleAgent(req: http.IncomingMessage, res: http.ServerResponse, url: URL, pathname: string) {
    applyAgentCors(res)
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "cache-control": "no-store", "content-length": "0" })
      res.end()
      return
    }
    try {
      const match = pathname.match(/^\/agent\/([^/]+)(?:\/(.*))?$/)
      if (!match) throw new AgentError(401, "Invalid or missing agent link.")
      const token = match[1]
      const rest = match[2] ?? ""
      const session = this.activeSessionByToken(token)

      if (rest === "digikey/search") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." })
        if (!this.digikey) throw new AgentError(503, "DigiKey isn't available on this server.")
        const q = url.searchParams.get("q") ?? ""
        const rawLimit = url.searchParams.get("limit")
        const limit = rawLimit === null || rawLimit === "" ? undefined : Number(rawLimit)
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 25)) throw new AgentError(400, "limit must be an integer from 1 to 25.")
        const recheck = url.searchParams.get("recheck")
        sendJson(res, 200, await this.digikey.search(q, { ...(limit !== undefined ? { limit } : {}), ...(recheck === "true" || recheck === "1" ? { recheck: true } : {}) }))
        return
      }

      const agentPartMatch = rest.match(/^digikey\/parts\/([^/]+)$/)
      if (agentPartMatch) {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." })
        if (!this.digikey) throw new AgentError(503, "DigiKey isn't available on this server.")
        let partNumber: string
        try {
          partNumber = decodeURIComponent(agentPartMatch[1])
        } catch {
          throw new AgentError(400, "That isn't a valid DigiKey part number.")
        }
        if (!/^[A-Za-z0-9][A-Za-z0-9._+\-#/ ]{0,99}$/.test(partNumber)) throw new AgentError(400, "That isn't a valid DigiKey part number.")
        const recheck = url.searchParams.get("recheck")
        sendJson(res, 200, await this.digikey.getProduct(partNumber, { ...(recheck === "true" || recheck === "1" ? { recheck: true } : {}) }))
        return
      }

      const agentDatasheetMatch = rest.match(/^digikey\/datasheets\/([^/]+)$/)
      if (agentDatasheetMatch) {
        if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "Method not allowed." })
        if (!this.digikey) throw new AgentError(503, "DigiKey isn't available on this server.")
        let datasheetId: string
        try {
          datasheetId = decodeURIComponent(agentDatasheetMatch[1])
        } catch {
          throw new AgentError(400, "Invalid datasheet id.")
        }
        await sendDigiKeyDatasheet(req, res, datasheetId, this.digikey)
        return
      }

      if (rest === "" || rest === "/") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." })
        const body = this.instructions(req, session, token)
        const accept = String(req.headers.accept ?? "")
        if (url.searchParams.get("format") === "markdown" || url.searchParams.get("format") === "md" || (accept.includes("text/markdown") && !accept.includes("application/json"))) {
          sendText(res, 200, this.instructionsMarkdown(body as AgentInstructions), "text/markdown; charset=utf-8")
        } else sendJson(res, 200, body)
        return
      }

      if (rest === "projects/open" || rest === "open") {
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." })
        if (effectiveReadOnly(session)) throw new AgentError(403, "This link is read-only and cannot open another project.")
        const body = await readJson(req)
        if (!isObject(body)) throw new AgentError(400, "The request body must be an object.")
        const raw = body.id ?? body.projectId
        if (typeof raw !== "string" || !raw.trim()) throw new AgentError(400, "id or projectId is required.")
        const projectId = raw.trim()
        if (!PROJECT_ID_RE.test(projectId)) throw new AgentError(400, "Invalid project id.")
        const result = await this.control(session, "open_project", { id: projectId }, res)
        const parsed = this.controlResult(result, "open")
        if (!isObject(parsed) || !isObject(parsed.project) || typeof parsed.project.id !== "string") {
          throw new AgentError(502, "The editor tab did not return the opened project.")
        }
        this.applyOpenedProject(session, parsed.project)
        sendJson(res, 200, { ok: true, project: projectSummaryOf(session.activeProject), url: typeof parsed.url === "string" ? parsed.url : `/p/${session.activeProject?.id}` })
        return
      }

      if (rest === "projects" || rest === "projects/create" || rest === "projects/new" || rest === "new") {
        if (rest === "projects" && req.method === "GET") {
          const result = await this.control(session, "list_projects", {}, res)
          const parsed = this.controlResult(result, "list")
          if (!Array.isArray(parsed)) throw new AgentError(502, "The editor tab did not return a project list.")
          sendJson(res, 200, parsed)
          return
        }
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." })
        if (effectiveReadOnly(session)) throw new AgentError(403, "This link is read-only and cannot create a project.")
        const raw = await readOptionalJson(req)
        const body = raw === undefined ? {} : raw
        if (!isObject(body)) throw new AgentError(400, "The request body must be an object.")
        if (body.copy_of !== undefined) throw new AgentError(400, "copy_of is not available on this link.")
        if (body.name !== undefined && typeof body.name !== "string") throw new AgentError(400, "name must be a string.")
        if (body.description !== undefined && typeof body.description !== "string") throw new AgentError(400, "description must be a string.")
        const args: Record<string, unknown> = {}
        if (typeof body.name === "string") args.name = body.name
        if (typeof body.description === "string") args.description = body.description
        const result = await this.control(session, "create_project", args, res)
        const parsed = this.controlResult(result, "create")
        if (!isObject(parsed) || !isObject(parsed.project) || typeof parsed.project.id !== "string") {
          throw new AgentError(502, "The editor tab did not return the created project.")
        }
        this.applyOpenedProject(session, parsed.project)
        sendJson(res, 201, { ok: true, project: projectSummaryOf(session.activeProject), url: typeof parsed.url === "string" ? parsed.url : `/p/${session.activeProject?.id}` })
        return
      }

      if (rest === "parts") {
        if (req.method === "GET") {
          sendJson(res, 200, this.repository?.list() ?? [])
          return
        }
        if (req.method === "POST") {
          if (effectiveReadOnly(session)) throw new AgentError(403, "This link is read-only and cannot change the parts repository.")
          if (!this.repository) throw new AgentError(503, "The parts repository is not available on this server.")
          const body = await readJson(req)
          try {
            sendJson(res, 201, await this.repository.save(body))
          } catch (error) {
            throw new AgentError(400, error instanceof Error ? error.message : String(error))
          }
          return
        }
        return sendJson(res, 405, { error: "Method not allowed." })
      }

      if (rest.startsWith("parts/")) {
        let id: string
        try {
          id = decodeURIComponent(rest.slice("parts/".length))
        } catch {
          throw new AgentError(400, "Invalid repository part id.")
        }
        if (!/^[A-Za-z0-9@_.-]+$/.test(id)) throw new AgentError(400, "Invalid repository part id.")
        if (req.method === "GET") {
          if (!this.repository) throw new AgentError(503, "The parts repository is not available on this server.")
          const entry = this.repository.get(id)
          if (!entry) throw new AgentError(404, "Repository part not found.")
          sendJson(res, 200, entry)
          return
        }
        if (req.method === "PUT") {
          if (effectiveReadOnly(session)) throw new AgentError(403, "This link is read-only and cannot change the parts repository.")
          if (!this.repository) throw new AgentError(503, "The parts repository is not available on this server.")
          const body = await readJson(req)
          try {
            sendJson(res, 200, await this.repository.save(body, id))
          } catch (error) {
            throw new AgentError(400, error instanceof Error ? error.message : String(error))
          }
          return
        }
        if (req.method === "DELETE") {
          if (effectiveReadOnly(session)) throw new AgentError(403, "This link is read-only and cannot change the parts repository.")
          if (!this.repository) throw new AgentError(503, "The parts repository is not available on this server.")
          const removed = await this.repository.remove(id)
          if (!removed) throw new AgentError(404, "Repository part not found.")
          sendJson(res, 200, { ok: true })
          return
        }
        return sendJson(res, 405, { error: "Method not allowed." })
      }

      if (rest.startsWith("models/")) {
        let id: string
        try {
          id = decodeURIComponent(rest.slice("models/".length))
        } catch {
          throw new AgentError(400, "A model file id is the lowercase hex SHA-256 of its bytes.")
        }
        if (!/^[a-f0-9]{64}$/.test(id)) throw new AgentError(400, "A model file id is the lowercase hex SHA-256 of its bytes.")
        if (!this.repository) throw new AgentError(503, "The model repository is not available on this server.")
        if (req.method === "GET") {
          const bytes = await this.repository.getModel(id)
          if (!bytes) throw new AgentError(404, "Model file not found.")
          res.writeHead(200, {
            "content-type": "application/octet-stream",
            "content-length": bytes.length,
            "cache-control": "public, max-age=31536000, immutable",
          })
          res.end(bytes)
          return
        }
        if (req.method === "PUT") {
          if (effectiveReadOnly(session)) throw new AgentError(403, "This link is read-only and cannot upload models.")
          const bytes = await readBody(req, 45 * 1024 * 1024)
          try {
            await this.repository.putModel(id, bytes)
          } catch (error) {
            throw new AgentError(400, error instanceof Error ? error.message : String(error))
          }
          sendJson(res, 200, { id })
          return
        }
        return sendJson(res, 405, { error: "Method not allowed." })
      }

      if (rest === "project") {
        if (req.method === "GET") {
          if (!session.activeProject) throw new AgentError(409, "No project is open in the editor tab.")
          const relay = await this.awaitRequest(res, session, "get_project", "get_project", { expectedProjectId: session.activeProject.id })
          sendJson(res, 200, this.parseRelay(relay))
          return
        }
        if (req.method === "PUT" || req.method === "POST") {
          await this.replaceProject(req, res, session)
          return
        }
        return sendJson(res, 405, { error: "Method not allowed." })
      }

      if (rest === "changes") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." })
        const rawAfter = url.searchParams.get("after") ?? "0"
        const after = Number(rawAfter)
        if (!Number.isInteger(after) || after < 0) throw new AgentError(400, "after must be a non-negative integer.")
        if (!session.activeProject) throw new AgentError(409, "No project is open in the editor tab.")
        const relay = await this.awaitRequest(res, session, "changes", "changes", { expectedProjectId: session.activeProject.id, after })
        sendJson(res, 200, this.parseRelay(relay))
        return
      }

      if (rest === "tools") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." })
        const readOnly = effectiveReadOnly(session)
        sendJson(res, 200, {
          project: projectSummaryOf(session.activeProject),
          readOnly,
          linkReadOnly: session.readOnly,
          projectReadOnly: session.activeProject?.readOnly === true,
          tools: toolList(readOnly),
          call: {
            method: "POST",
            path: `/agent/${token}/tools/<name>`,
            body: "Tool arguments as a JSON object. Project tools act on the project open in the editor tab; list_projects, create_project and open_project are relayed to the editor tab's storage.",
            response: "{ result: string, isError?: boolean, images?: [{ mediaType, base64, width?, height? }] }",
          },
        })
        return
      }

      if (rest === "views") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." })
        sendJson(res, 200, {
          views: [...CAMERA_VIEW_NAMES],
          endpoint: `/agent/${token}/look`,
          examples: [
            { method: "GET", path: `/agent/${token}/look?target=3d&view=top&detail=high`, description: "3D board from directly above" },
            { method: "GET", path: `/agent/${token}/look?target=3d&view=front-left`, description: "3D board from the front-left corner" },
            { method: "POST", path: `/agent/${token}/look`, body: { target: "3d", view: "three-quarter", detail: "high" }, description: "Any named 3D view, PCB side or schematic sheet" },
          ],
        })
        return
      }

      if (rest === "look") {
        if (req.method !== "GET" && req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." })
        if (!session.activeProject) throw new AgentError(409, "No project is open in the editor tab. Open one with open_project or create_project.")
        let raw: Record<string, unknown> = {}
        if (req.method === "POST") {
          const body = await readJson(req)
          if (!isObject(body)) throw new AgentError(400, "The request body must be an object.")
          raw = { ...body }
        } else {
          for (const key of ["target", "view", "side", "detail", "sheet", "selection"]) {
            const value = url.searchParams.get(key)
            if (value !== null) raw[key] = key === "selection" ? value === "true" || value === "1" : value
          }
          const refs = url.searchParams.get("refs")
          if (refs) raw.refs = refs.split(",").map((s) => s.trim()).filter(Boolean)
          const layers = url.searchParams.get("layers")
          if (layers) raw.layers = layers.split(",").map((s) => s.trim()).filter(Boolean)
        }
        if (typeof raw.target !== "string" || !raw.target) throw new AgentError(400, "look requires target: schematic, pcb or 3d.")
        if (raw.view !== undefined && (typeof raw.view !== "string" || !(CAMERA_VIEW_NAMES as string[]).includes(raw.view))) {
          throw new AgentError(400, `Unknown 3D view "${String(raw.view)}". Use one of: ${CAMERA_VIEW_NAMES.join(", ")}.`)
        }
        const args = toolArgsFor(raw, session.activeProject.id)
        await this.callTool(res, session, "look", args)
        return
      }

      if (rest.startsWith("tools/")) {
        let name: string
        try {
          name = decodeURIComponent(rest.slice("tools/".length))
        } catch {
          throw new AgentError(404, "Unknown tool.")
        }
        if (!TOOL_NAME_RE.test(name)) throw new AgentError(404, "Unknown tool.")
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." })
        if (!KNOWN_TOOLS.has(name)) throw new AgentError(404, `Unknown tool ${name}.`)
        if (!ALLOWED_TOOLS.has(name)) throw new AgentError(403, `Tool ${name} is not available on this link.`)
        const readOnly = effectiveReadOnly(session)
        if (readOnly && !READ_ONLY_BRIDGE_TOOLS.has(name)) throw new AgentError(403, `Tool ${name} is not available on a read-only link.`)
        const raw = await readJson(req, true)
        if (!isObject(raw)) throw new AgentError(400, "Tool arguments must be a JSON object.")
        if (DIGIKEY_TOOL_NAME_SET.has(name)) {
          const outcome = await callDigiKeyTool(this.digikey, name, raw, { agentBasePath: `/agent/${token}` })
          sendJson(res, 200, { result: outcome.text, ...(outcome.isError ? { isError: true } : {}) })
          return
        }
        if (CONTROL_TOOLS.has(name)) {
          const args = this.controlArgsFor(name, raw)
          await this.callControlTool(res, session, name, args)
          return
        }
        if (!session.activeProject) throw new AgentError(409, "No project is open in the editor tab. Open one with open_project or create_project.")
        const args = toolArgsFor(raw, session.activeProject.id)
        await this.callTool(res, session, name, args)
        return
      }

      throw new AgentError(404, "Not found.")
    } catch (error) {
      this.sendError(res, error)
    }
  }

  private sendError(res: http.ServerResponse, error: unknown) {
    if (error instanceof DigiKeyError) {
      digikeySendError(res, error)
      return
    }
    if (error instanceof AgentError) {
      if (!res.headersSent && !res.writableEnded) sendJson(res, error.status, { error: error.message, ...(error.reason && { reason: error.reason }) })
      return
    }
    console.error("Agent bridge request failed", error)
    if (!res.headersSent && !res.writableEnded) sendJson(res, 500, { error: "Internal error." })
  }

  private checkProjectId(body: Record<string, unknown>, projectId: string) {
    for (const key of ["projectId", "project_id", "id"]) {
      const value = body[key]
      if (typeof value === "string" && value !== projectId) {
        throw new AgentError(403, "This link works on the project open in the editor tab and cannot access another project.")
      }
    }
  }

  private parseRelay(result: AgentToolResult): unknown {
    if (result.isError) {
      try {
        const parsed = JSON.parse(result.result) as unknown
        if (isObject(parsed) && typeof parsed.error === "string") {
          const status = typeof parsed.status === "number" && Number.isInteger(parsed.status) ? parsed.status : 400
          throw new AgentError(status, parsed.error)
        }
      } catch (error) {
        if (error instanceof AgentError) throw error
      }
      throw new AgentError(400, result.result.replace(/^Error:\s*/i, "") || "The editor could not answer.")
    }
    try {
      return JSON.parse(result.result) as unknown
    } catch {
      throw new AgentError(400, "The editor returned an invalid project response.")
    }
  }

  private async replaceProject(req: http.IncomingMessage, res: http.ServerResponse, session: Session) {
    const active = session.activeProject
    if (!active) throw new AgentError(409, "No project is open in the editor tab.")
    if (effectiveReadOnly(session)) throw new AgentError(403, "This link is read-only and cannot change the project.")
    const body = await readJson(req)
    if (!isObject(body)) throw new AgentError(400, "The request body must be an object.")
    this.checkProjectId(body, active.id)
    let record: ProjectRecord
    let baseRevision: number | undefined
    if (body.baseRevision !== undefined && typeof body.baseRevision !== "number") throw new AgentError(400, "baseRevision must be a number.")
    if (isObject(body.record)) {
      this.checkProjectId(body.record, active.id)
      baseRevision = typeof body.baseRevision === "number" ? body.baseRevision : undefined
      record = parseRecord(body.record)
    } else if (typeof body.content === "string") {
      baseRevision = typeof body.baseRevision === "number" ? body.baseRevision : undefined
      let project
      try {
        project = parseProjectFile(body.content, { id: active.id })
      } catch (error) {
        throw new AgentError(400, `content is not a project file: ${error instanceof Error ? error.message : String(error)}`)
      }
      const summary = summarizeProject(project)
      let version = 0
      try {
        version = fileVersion(JSON.parse(body.content))
      } catch {
        // parseProjectFile already read it; a bare project has version 0.
      }
      record = {
        name: typeof body.name === "string" ? body.name : summary.name,
        description: typeof body.description === "string" ? body.description : summary.description,
        componentCount: typeof body.componentCount === "number" ? body.componentCount : summary.componentCount,
        content: body.content,
        formatVersion: typeof body.formatVersion === "number" ? body.formatVersion : version,
      }
    } else {
      throw new AgentError(400, "Give record (name, componentCount, content) or content (the full project file JSON).")
    }
    const relay = await this.awaitRequest(res, session, "replace_project", "replace_project", {
      expectedProjectId: active.id,
      record,
      ...(baseRevision !== undefined && { baseRevision }),
    })
    const outcome = this.parseRelay(relay) as SaveOutcome
    if (outcome && typeof outcome === "object" && outcome.ok === true) {
      if (session.activeProject?.id === active.id) {
        session.activeProject = { ...session.activeProject, name: record.name, description: record.description ?? "" }
      }
      sendJson(res, 200, { ...outcome, url: `/p/${active.id}` })
      return
    }
    const reason = outcome && typeof outcome === "object" && "reason" in outcome ? outcome.reason : "invalid"
    const status = reason === "conflict" ? 409 : reason === "not_found" ? 404 : reason === "too_large" ? 413 : reason === "forbidden" ? 403 : 400
    sendJson(res, status, outcome)
  }

  private controlArgsFor(name: string, raw: unknown): Record<string, unknown> {
    const body = isObject(raw) ? raw : {}
    if (name === "list_projects") return {}
    if (name === "create_project") {
      if (body.copy_of !== undefined) throw new AgentError(400, "copy_of is not available on this link.")
      const args: Record<string, unknown> = {}
      if (body.name !== undefined) {
        if (typeof body.name !== "string") throw new AgentError(400, "name must be a string.")
        args.name = body.name
      }
      if (body.description !== undefined) {
        if (typeof body.description !== "string") throw new AgentError(400, "description must be a string.")
        args.description = body.description
      }
      return args
    }
    if (name === "open_project") {
      const rawId = body.id ?? body.projectId
      if (typeof rawId !== "string" || !rawId.trim()) throw new AgentError(400, "open_project requires an id.")
      const id = rawId.trim()
      if (!PROJECT_ID_RE.test(id)) throw new AgentError(400, "Invalid project id.")
      return { id }
    }
    throw new AgentError(404, `Unknown tool ${name}.`)
  }

  private async control(session: Session, name: string, args: Record<string, unknown>, res?: http.ServerResponse): Promise<AgentToolResult> {
    if (!res) return this.enqueue(session, "tool", name, args).promise
    return this.awaitRequest(res, session, "tool", name, args)
  }

  private controlResult(result: AgentToolResult, action: string): unknown {
    if (result.isError) {
      const message = result.result.replace(/^Error:\s*/i, "")
      throw new AgentError(/not found/i.test(message) ? 404 : 400, message)
    }
    try {
      return JSON.parse(result.result) as unknown
    } catch {
      throw new AgentError(502, `The editor tab did not return a valid ${action} response.`)
    }
  }

  private applyOpenedProject(session: Session, project: Record<string, unknown>): void {
    const id = typeof project.id === "string" ? project.id : ""
    if (!id || !PROJECT_ID_RE.test(id)) throw new AgentError(502, "The editor tab did not return the opened project.")
    const previous = session.activeProject?.id === id ? session.activeProject : null
    const readOnly = typeof project.readOnly === "boolean" ? project.readOnly : previous?.readOnly ?? session.readOnly
    session.activeProject = {
      id,
      name: typeof project.name === "string" && project.name ? project.name : id,
      description: typeof project.description === "string" ? project.description : "",
      readOnly,
    }
  }

  private async callControlTool(res: http.ServerResponse, session: Session, name: string, args: Record<string, unknown>) {
    try {
      const result = await this.awaitRequest(res, session, "tool", name, args)
      if (name === "open_project" || name === "create_project") {
        if (!result.isError) {
          try {
            const parsed = JSON.parse(result.result) as unknown
            if (isObject(parsed) && isObject(parsed.project)) this.applyOpenedProject(session, parsed.project)
          } catch {
            // Endpoints report a malformed editor answer; a plain tool call just relays the text.
          }
        }
      }
      if (res.writableEnded || res.destroyed) return
      sendJson(res, 200, result)
    } catch (error) {
      if (res.writableEnded || res.destroyed) return
      throw error
    }
  }

  private enqueue(session: Session, kind: RelayKind, name: string, args: Record<string, unknown>): { id: string; promise: Promise<AgentToolResult> } {
    const now = Date.now()
    const seq = ++session.seq
    const id = randomBytes(12).toString("base64url")
    const promise = new Promise<AgentToolResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.settleRequest(session, id)
        reject(new AgentError(504, "The editor did not answer the tool call in time."))
      }, this.toolTimeoutMs)
      timer.unref?.()
      const request: PendingRequest = {
        id,
        seq,
        kind,
        name,
        args,
        createdAt: now,
        settled: false,
        deliveredAt: null,
        resolve,
        reject,
        timer,
      }
      session.requests.set(id, request)
    })
    return { id, promise }
  }

  private async awaitRequest(res: http.ServerResponse, session: Session, kind: RelayKind, name: string, args: Record<string, unknown>): Promise<AgentToolResult> {
    const { id, promise } = this.enqueue(session, kind, name, args)
    let cancelled = false
    const onClose = () => {
      if (res.writableEnded || cancelled) return
      cancelled = true
      this.settleRequest(session, id, new AgentError(499, "The agent disconnected."))
    }
    res.on("close", onClose)
    try {
      const result = await promise
      res.off("close", onClose)
      if (cancelled || res.writableEnded || res.destroyed) throw new AgentError(499, "The agent disconnected.")
      return result
    } catch (error) {
      res.off("close", onClose)
      throw error
    }
  }

  private async callTool(res: http.ServerResponse, session: Session, name: string, args: Record<string, unknown>) {
    const { id, promise } = this.enqueue(session, "tool", name, args)
    let cancelled = false
    const onClose = () => {
      if (res.writableEnded || cancelled) return
      cancelled = true
      this.settleRequest(session, id, new AgentError(499, "The agent disconnected."))
    }
    res.on("close", onClose)
    try {
      const result = await promise
      res.off("close", onClose)
      if (cancelled || res.writableEnded || res.destroyed) return
      sendJson(res, 200, result)
    } catch (error) {
      res.off("close", onClose)
      if (cancelled || res.writableEnded || res.destroyed) return
      throw error
    }
  }

  private settleRequest(session: Session, id: string, error?: AgentError) {
    const request = session.requests.get(id)
    if (!request || request.settled) return
    request.settled = true
    clearTimeout(request.timer)
    session.requests.delete(id)
    if (error) request.reject(error)
  }

  private instructionsMarkdown(body: AgentInstructions): string {
    return [
      `# ${body.name}`,
      "",
      body.instructions,
      "",
      body.project ? `Project open now: ${body.project.name} (${body.project.id})${body.project.description ? ` - ${body.project.description}` : ""}` : "Project open now: none",
      "",
      `Scope: ${body.scope.summary}`,
      "",
      body.persistent
        ? `Link: persistent, does not expire until regenerated or revoked. Editor tab connected: ${body.editorConnected ? "yes" : "no"}.`
        : `Link expires: ${body.expiresAt} (about ${body.expiresInSeconds}s after the last editor check-in)`,
      "",
      "## Endpoints",
      "",
      ...body.endpoints.map((e) => `- \`${e.method} ${e.path}\`: ${e.description}`),
      "",
      "## Examples",
      "",
      "```sh",
      ...body.examples,
      "```",
      "",
      "## How to work on the project",
      "",
      ...Object.entries(body.guides).map(([k, v]) => `- **${k}**: ${v}`),
      "",
      "## Notes",
      "",
      ...body.notes.map((n) => `- ${n}`),
      "",
    ].join("\n")
  }

  private instructions(req: http.IncomingMessage, session: Session, linkToken: string): AgentInstructions {
    // The token for the instructions' paths comes from the request; raw tokens are never stored.
    const proto = (() => {
      const forwarded = req.headers["x-forwarded-proto"]
      if (typeof forwarded === "string" && forwarded) return forwarded.split(",")[0].trim()
      return "http"
    })()
    const host = typeof req.headers.host === "string" ? req.headers.host : "localhost"
    const origin = `${proto}://${host}`
    const base = `${origin}/agent/${linkToken}`
    const now = Date.now()
    const expiresInSeconds = session.persistent ? null : Math.max(0, Math.ceil((session.expiresAt - now) / 1000))
    const readOnly = effectiveReadOnly(session)
    const project = session.activeProject
    const editorConnected = now - session.lastClientSeen < PRESENCE_MS
    const persistent = session.persistent
    const endpoints = [
      { method: "GET", path: `/agent/${linkToken}`, description: "These instructions and the current editor tab metadata." },
      { method: "GET", path: `/agent/${linkToken}/projects`, description: "List the projects from the open editor tab (id, name, description, part count and dates)." },
      ...(readOnly
        ? []
        : [
            { method: "POST", path: `/agent/${linkToken}/projects`, description: "Create a new blank project in the editor tab's storage and open it live; optional {name, description}. Aliases: /projects/create, /projects/new, /new." },
            { method: "POST", path: `/agent/${linkToken}/projects/open`, description: "Open an existing project live in the editor tab and make it current: {id} or {projectId}. Alias: /open." },
          ]),
      { method: "GET", path: `/agent/${linkToken}/project`, description: "Read the active project's full stored file and metadata (the project open in the editor tab)." },
      ...(readOnly ? [] : [{ method: "PUT", path: `/agent/${linkToken}/project`, description: "Replace the active project's file (record or content plus optional baseRevision)." }]),
      { method: "GET", path: `/agent/${linkToken}/changes?after=N`, description: "Changes applied to the active project after revision N." },
      { method: "GET", path: `/agent/${linkToken}/parts`, description: "List the shared parts repository (parts available to every project on this server)." },
      ...(readOnly ? [{ method: "GET", path: `/agent/${linkToken}/parts/<id>`, description: "Read one repository part and its 3D model reference." }] : [
        { method: "POST", path: `/agent/${linkToken}/parts`, description: "Add or replace a repository part entry with JSON (spec, footprints, symbols, model, mountModels). The part becomes available to every project." },
        { method: "GET", path: `/agent/${linkToken}/parts/<id>`, description: "Read one repository part and its 3D model reference." },
        { method: "PUT", path: `/agent/${linkToken}/parts/<id>`, description: "Replace a repository part entry by id with JSON." },
        { method: "DELETE", path: `/agent/${linkToken}/parts/<id>`, description: "Remove a repository part by id. Existing projects keep their own copy." },
      ]),
      { method: "GET", path: `/agent/${linkToken}/models/<sha256>`, description: "Download a model file from the server's model store by the SHA-256 of its bytes." },
      { method: "GET", path: `/agent/${linkToken}/digikey/search?q=<query>&limit=<n>&recheck=<bool>`, description: "Search the server's cached DigiKey catalogue; cache hits make no upstream request." },
      { method: "GET", path: `/agent/${linkToken}/digikey/parts/<partNumber>?recheck=<bool>`, description: "Read one cached DigiKey product with package, footprint hint, dimensions, price breaks and datasheet path." },
      { method: "GET", path: `/agent/${linkToken}/digikey/datasheets/<sha256>.pdf`, description: "Download a cached DigiKey datasheet PDF by its SHA-256." },
      ...(readOnly ? [] : [{ method: "PUT", path: `/agent/${linkToken}/models/<sha256>`, description: "Upload raw model file bytes (GLB/STEP/STL/OBJ/WRL) named by their lowercase hex SHA-256, before saving a repository part that references the file." }]),
      { method: "GET", path: `/agent/${linkToken}/tools`, description: "The tools available through this link and their input schemas." },
      { method: "GET", path: `/agent/${linkToken}/views`, description: `The named 3D camera views: ${CAMERA_VIEW_NAMES.join(", ")}.` },
      { method: "GET|POST", path: `/agent/${linkToken}/look`, description: "See the design: target schematic, pcb or 3d; optional view (named 3D camera), side, refs, region, sheet, detail. Returns the same result and base64 images as the look tool. Example: GET /look?target=3d&view=front-right&detail=high." },
      { method: "POST", path: `/agent/${linkToken}/tools/<name>`, description: "Run one tool on the project open in the editor tab, or relay list_projects, create_project and open_project to the open editor tab. Waits for the open editor's answer." },
    ]
    const examples = [
      `# Read instructions, the current project and project list`,
      `curl -s ${base}`,
      `curl -s ${base}/projects`,
      ...(readOnly
        ? []
        : [
            ``,
            `# Open an existing project live in the editor tab`,
            `curl -s -X POST ${base}/projects/open -H 'content-type: application/json' --data-binary '{"id":"<project id>"}'`,
            ``,
            `# Create a new blank project and open it live`,
            `curl -s -X POST ${base}/projects -H 'content-type: application/json' --data-binary '{"name":"New board"}'`,
          ]),
      ``,
      `# Read the active project's file and available tools`,
      `curl -s ${base}/project`,
      `curl -s ${base}/tools`,
      ``,
      `# List projects and open one in the live editor tab with tools`,
      `curl -s -X POST ${base}/tools/list_projects -H 'content-type: application/json' --data-binary '{}'`,
      ...(readOnly
        ? []
        : [
            `curl -s -X POST ${base}/tools/open_project -H 'content-type: application/json' --data-binary '{"id":"<project id>"}'`,
            `curl -s -X POST ${base}/tools/create_project -H 'content-type: application/json' --data-binary '{"name":"New board"}'`,
          ]),
      ``,
      `# Read the design guide, or a topic guide`,
      `curl -s -X POST ${base}/tools/read_guide -H 'content-type: application/json' --data-binary '{"topic":"design"}'`,
      ``,
      `# Look at the schematic (returns text plus a base64 PNG/JPEG in images[])`,
      `curl -s -X POST ${base}/tools/look -H 'content-type: application/json' --data-binary '{"target":"schematic"}'`,
      ``,
      `# Look at the PCB or the 3D board from a named view`,
      `curl -s -X POST ${base}/tools/look -H 'content-type: application/json' --data-binary '{"target":"pcb","side":"top"}'`,
      `curl -s -X POST ${base}/look -H 'content-type: application/json' --data-binary '{"target":"3d","view":"three-quarter","detail":"high"}'`,
      `curl -s '${base}/look?target=3d&view=front-left&detail=high'`,
      `curl -s ${base}/views`,
      ``,
      `# Read the design and its wiring coordinates`,
      `curl -s -X POST ${base}/tools/get_design -H 'content-type: application/json' --data-binary '{}'`,
      `curl -s -X POST ${base}/tools/get_wiring -H 'content-type: application/json' --data-binary '{}'`,
      ``,
      `# Search available parts (including this project's own parts)`,
      `curl -s -X POST ${base}/tools/search_parts -H 'content-type: application/json' --data-binary '{"query":"10k 0603"}'`,
      ``,
      `# Run rule checks`,
      `curl -s -X POST ${base}/tools/run_checks -H 'content-type: application/json' --data-binary '{}'`,
      ``,
      `# Look up a DigiKey part and read its cached part data`,
      `curl -s '${base}/digikey/search?q=ADS1115'`,
      `curl -s -X POST ${base}/tools/get_digikey_part -H 'content-type: application/json' --data-binary '{"partNumber":"296-34936-1-ND"}'`,
      ...(readOnly
        ? []
        : [
            ``,
            `# Edit the project open in the editor tab: add a part, connect pins, or rename it`,
            `curl -s -X POST ${base}/tools/add_component -H 'content-type: application/json' --data-binary '{"part_id":"resistor","ref":"R1","props":{"value":"10k"}}'`,
            `curl -s -X POST ${base}/tools/connect -H 'content-type: application/json' --data-binary '{"pins":["R1.1","#PWR1.1"],"net_name":"VCC"}'`,
            `curl -s -X POST ${base}/tools/update_project -H 'content-type: application/json' --data-binary '{"name":"New name"}'`,
          ]),
    ]
    const guideExample = 'POST /tools/read_guide with {"topic":"design"} (or a topic name) for the design guide and topic guides: the same rules the editor tools follow.'
    const current = project ? `currently "${project.name}" (${project.id})` : "none (no project is open in the editor tab)"
    const onlyCurrent = "Only the project currently open in the editor tab is reachable: project-scoped endpoints return 409 when no project is open, and no endpoint reads or writes a project that is not open there (there is no hidden background access)."
    const ends = persistent
      ? "The link is persistent: it is saved on the server and survives closing or reloading the editor tab and server restarts until the owner regenerates or revokes it in the Agents panel. Project tools still run in the open editor tab; if the tab is closed, a tool call waits about a minute for it to reconnect."
      : "The link is temporary: it works while the user's Agents panel stays open and ends on Stop sharing, panel close, page unload, revoke, a missed check-in, or server restart; switching projects does not end it."
    const editorState = editorConnected ? "An editor tab is connected now." : "No editor tab has checked in recently; open the Cherry Blossom editor tab to let project tools run."
    const common = readOnly
      ? `The link belongs to the Cherry Blossom editor tab open in the browser; the active project is ${current}. Use GET /projects or POST /tools/list_projects to list projects. This read-only link cannot open or create projects; the active project is whichever one is open in the tab. ${onlyCurrent} ${ends}`
      : `The link belongs to the Cherry Blossom editor tab open in the browser, where one project is open at a time; the active project is ${current}. Use GET /projects or POST /tools/list_projects to list projects in the tab. Use POST /projects with {"name":"..."} (aliases /projects/create, /projects/new, /new; or POST /tools/create_project) to create a new blank project and open it live, and POST /projects/open with {"id":"<project id>"} (alias /open; or POST /tools/open_project) to open an existing project visibly in the live tab. The editor switches to the opened project without refreshing and this link stays active. All project tools act on the project currently open in the tab, not a fixed project_id. ${onlyCurrent} ${ends}`
    const kind = readOnly
      ? persistent ? "persistent read-only access" : "temporary read-only access"
      : persistent ? "persistent access" : "temporary access"
    const access = readOnly
      ? `You have ${kind} to this Cherry Blossom editor tab. Use GET /tools to learn the available read-only tools and their arguments, then POST arguments as JSON to /tools/<name>. Call get_design before reviewing a design; use look for pictures of the schematic, PCB or 3D board, get_wiring for coordinates, search_parts for available parts, run_checks for checks, simulate for simulation. Read the design guide or a topic guide with POST /tools/read_guide {"topic":"design"} (or another topic name). GET /parts reads the shared parts repository. This link is read-only: it can list projects, read the active project, its changes and the repository, and run read-only tools, but opening or creating projects, edits, renames, project replacement, repository changes and project deletion are refused.`
      : `You have ${kind} to this Cherry Blossom editor tab. Use GET /tools to learn the available tools and their arguments, then POST arguments as JSON to /tools/<name>. Call get_design before editing an existing design; use look for pictures of the schematic, PCB or 3D board, get_wiring for coordinates, search_parts for available parts, run_checks for checks, simulate for simulation. Read the design guide or a topic guide with POST /tools/read_guide {"topic":"design"} (or another topic name). Use the edit tools to change the project open in the tab. A shared parts repository is available at /parts (GET list, POST/PUT add or update, DELETE remove); upload a part's model file bytes to PUT /models/<sha256> first when it is not on the server yet. Repository parts are visible to every project on this server.`
    return {
      name: persistent ? "Cherry Blossom agent access" : "Cherry Blossom temporary agent access",
      instructions: `${access} ${common} ${editorState}`,
      project: projectSummaryOf(project),
      readOnly,
      scope: {
        activeProjectId: project?.id ?? null,
        projectId: project?.id ?? null,
        readOnly,
        summary: readOnly
          ? `This read-only link belongs to the editor tab and can list projects, read the active project and its changes, and run only read-only project tools (read_guide, list_projects, get_design, get_wiring, search_parts, run_checks, simulate, look) on whichever project is open in the tab. Opening or creating projects, edits, renames, project replacement, repository changes, project deletion, exports and server files are not reachable.`
          : `This link belongs to the editor tab and acts on the project currently open in it. It can list projects, open an existing project, create and open a new blank project, and read, edit and run project tools on the active project. Other projects are not reachable unless opened visibly in the tab first; project deletion, exports and server files are not reachable.`,
      },
      expiresAt: persistent ? null : new Date(session.expiresAt).toISOString(),
      expiresInSeconds,
      persistent,
      editorConnected,
      ttlMs: session.ttlMs,
      basePath: `/agent/${linkToken}`,
      origin,
      endpoints,
      examples,
      guides: {
        guide: guideExample,
        projects: "GET /projects lists projects in the open editor tab; POST /projects creates a blank project live; POST /projects/open opens an existing project live (writable links only). Tools list_projects, create_project and open_project relay the same requests.",
        look: `POST /tools/look or GET|POST /look with {"target":"schematic"|"pcb"|"3d", "view"?: one of ${CAMERA_VIEW_NAMES.join("|")}, "side"?: "top"|"bottom"|"both", "refs"?: ["U1"], "detail"?: "normal"|"high"}. GET /views lists the named 3D views. The response JSON has result (text numbers) and images (mediaType/base64/width/height).`,
        data: "POST /tools/get_design (design, parts, nets, board, checks) and /tools/get_wiring (pin ends, wires, labels, ports by coordinates). Both act on the project open in the editor tab.",
        parts: "POST /tools/search_parts with {\"query\": \"10k 0603\"} lists library and project parts with ids and pin lists.",
        digikey: "GET /digikey/search?q=..., GET /digikey/parts/<partNumber>, GET /digikey/datasheets/<sha256>.pdf; POST /tools/search_digikey_parts, /tools/get_digikey_part and /tools/read_digikey_datasheet read the server's cached DigiKey data without needing a project open. Only an explicit recheck or recheck=true calls DigiKey upstream.",
        checks: "POST /tools/run_checks for ERC/DRC; POST /tools/simulate for SPICE simulation.",
        ...(readOnly
          ? {}
          : {
              edit: "POST /tools/add_component, /tools/update_component, /tools/remove_component, /tools/connect, /tools/edit_net, /tools/layout_pcb, /tools/route_pcb and the rest of GET /tools. Edits show in the open editor immediately. POST /tools/update_project renames or describes the project open in the editor tab.",
            }),
      },
      notes: [
        ...(readOnly ? ["This is a read-only link: opening or creating projects, edit, rename, repository write and project replacement calls return 403; list_projects stays available."] : []),
        "The link follows the one project open in the editor tab; switching projects manually or with open_project/create_project retargets every tool.",
        "GET/POST /projects, /projects/open and the list_projects, create_project and open_project tools are relayed to the open editor tab, which lists, opens or creates projects in its own storage.",
        "No project content is read or written outside the open editor tab; an agent cannot access a project that is not open there.",
        "Project-scoped endpoints return 409 when no project is open; no endpoint reads or writes a project that is not open in the tab.",
        ...(persistent
          ? [
              "This is a persistent link saved on the server; it survives closing or reloading the editor tab and server restarts until regenerated or revoked.",
              "Each tool call waits for an open editor tab to answer (up to about a minute). If the editor tab is closed, open it and retry; the link itself stays valid.",
            ]
          : [
              "Access is ephemeral and kept in memory only; it is not saved to disk and does not survive a server restart.",
              "Each tool call waits for the open editor to answer (up to about a minute). If the editor is closed or the link expires, the call fails.",
            ]),
        "The link contains a secret token: share it only with the agent you intend to use it with.",
      ],
    }
  }
}
