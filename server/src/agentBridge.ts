import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import type http from "node:http"
import { fileVersion, summaryOf, type ProjectFolder } from "../../desktop/main/projects"
import { MCP_TOOLS, READ_ONLY_TOOLS, type McpTool } from "../../desktop/mcp/tools"
import { parseProjectFile, summarizeProject } from "../../src/model/projectFile"
import type { ProjectRecord, SaveOutcome } from "../../src/store/storage"
import { isJsonContentType } from "./requestGuard"
import type { PartsRepository } from "./repository"

// The ephemeral agent bridge: a temporary capability link to the one project open in the web
// editor. Everything here lives in memory beside the running server. A browser panel creates a
// session, polls for tool calls and posts back what the editor's own tools answered; an outside
// agent reads the link's instructions and calls its endpoints with curl or fetch. Access ends
// when the panel closes, the user revokes it, the page goes away or the client's heartbeat stops.

const DEFAULT_TTL_MS = 40_000
const MIN_TTL_MS = 250
const MAX_TTL_MS = 300_000
const DEFAULT_TOOL_TIMEOUT_MS = 60_000
const MAX_TOOL_TIMEOUT_MS = 300_000
const MAX_JSON = 64 * 1024 * 1024
const MAX_ENDED = 2_000
const MAX_LIVE_SESSIONS = 64
const ENDED_KEEP_MS = 60 * 60 * 1_000
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/
const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,128}$/
const TOOL_NAME_RE = /^[a-z0-9_]+$/

// Project administration and export tools are not part of a one-project capability link. Every
// other MCP tool works on the bound project; update_project only renames or describes the bound
// project, with project_id forced. The safe projectless lookups read_guide and search_parts are
// allowed too (search_parts includes the bound project's own parts).
const EXCLUDED_TOOLS = new Set(["list_projects", "create_project", "delete_project", "export_files"])
const PROJECTLESS_ALLOWED = new Set(["search_parts", "read_guide"])
const ALLOWED_TOOLS = new Map<string, McpTool>()
for (const t of MCP_TOOLS) {
  if (EXCLUDED_TOOLS.has(t.name)) continue
  if (!PROJECTLESS_ALLOWED.has(t.name) && t.inputSchema.properties?.project_id === undefined) continue
  ALLOWED_TOOLS.set(t.name, t)
}
// A read-only session lists and runs only the project's read tools plus the design/topic guide.
const READ_ONLY_BRIDGE_TOOLS = new Set<string>([...READ_ONLY_TOOLS, "read_guide"])
const KNOWN_TOOLS = new Set([...MCP_TOOLS.map((t) => t.name), "delete_project", "get_project", "replace_project"])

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

interface PendingRequest {
  id: string
  seq: number
  name: string
  args: Record<string, unknown>
  createdAt: number
  settled: boolean
  deliveredAt: number | null
  resolve: (result: AgentToolResult) => void
  reject: (error: AgentError) => void
  timer: ReturnType<typeof setTimeout>
}

interface Session {
  id: string
  tokenHash: Buffer
  projectId: string
  project: { id: string; name: string; description: string }
  readOnly: boolean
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

interface AgentInstructions {
  name: string
  instructions: string
  project: { id: string; name: string; description: string }
  readOnly: boolean
  scope: { projectId: string; onlyProject: boolean; readOnly: boolean; summary: string }
  expiresAt: string
  expiresInSeconds: number
  ttlMs: number
  basePath: string
  origin: string
  endpoints: { method: string; path: string; description: string }[]
  examples: string[]
  guides: Record<string, string>
  notes: string[]
}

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
  if (raw === undefined || raw === null) raw = {}
  if (!isObject(raw)) throw new AgentError(400, "Tool arguments must be a JSON object.")
  const given = raw.project_id
  if (given !== undefined && given !== projectId) {
    throw new AgentError(403, `This link is bound to project ${projectId} and cannot access another project.`)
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
  private readonly ttlMs = envMs("AGENT_SESSION_TTL_MS", DEFAULT_TTL_MS, MIN_TTL_MS, MAX_TTL_MS)
  private readonly toolTimeoutMs = envMs("AGENT_TOOL_TIMEOUT_MS", DEFAULT_TOOL_TIMEOUT_MS, 50, MAX_TOOL_TIMEOUT_MS)
  private readonly sweepTimer: ReturnType<typeof setInterval>
  private closed = false

  constructor(
    private readonly folder: ProjectFolder,
    private readonly repository?: PartsRepository,
  ) {
    const sweepMs = Math.max(25, Math.min(Math.floor(this.ttlMs / 4), 1000))
    this.sweepTimer = setInterval(() => this.sweep(), sweepMs)
    this.sweepTimer.unref?.()
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.sweepTimer)
    for (const session of [...this.sessions.values()]) this.endSession(session, "Server stopped")
  }

  /** Handle the bridge's session API and agent endpoints; false for every other route. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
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
    session.expiresAt = now + session.ttlMs
  }

  private sweep() {
    if (this.closed) return
    const now = Date.now()
    for (const session of [...this.sessions.values()]) {
      if (now > session.expiresAt) this.endSession(session, "expired")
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
    this.tokens.delete(session.tokenHash.toString("hex"))
    const code = endReasonOf(reason)
    const ended = { reason: code, at: Date.now() }
    this.endedTokens.set(session.tokenHash.toString("hex"), ended)
    this.endedSessions.set(session.id, ended)
    this.cap(this.endedTokens)
    this.cap(this.endedSessions)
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
    if (Date.now() > session.expiresAt) {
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
      const ended = this.endedTokens.get(hex)
      if (ended) throw new AgentError(410, endedMessage(ended.reason), ended.reason)
      throw new AgentError(401, "This agent link is not valid.")
    }
    if (!timingSafeEqual(hash, session.tokenHash)) throw new AgentError(401, "This agent link is not valid.")
    if (Date.now() > session.expiresAt) {
      this.endSession(session, "expired")
      throw new AgentError(410, "This agent link has expired.", "expired")
    }
    session.activity.agentCalls++
    session.activity.lastAgentCallAt = Date.now()
    return session
  }

  private async projectSummary(id: string): Promise<{ id: string; name: string; description: string } | null> {
    const stored = await this.folder.load(id)
    if (!stored) return null
    const summary = summaryOf(stored.content, id) ?? { name: id, description: "", componentCount: 0 }
    return { id, name: summary.name, description: summary.description }
  }

  private async handleSessionApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, pathname: string) {
    try {
      if (pathname === "/api/agent/sessions") {
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." })
        const body = await readJson(req)
        if (!isObject(body) || typeof body.projectId !== "string" || !body.projectId.trim()) throw new AgentError(400, "projectId is required.")
        const projectId = body.projectId.trim()
        if (!/^[A-Za-z0-9_-]+$/.test(projectId)) throw new AgentError(400, "Invalid project id.")
        if (body.readOnly !== undefined && typeof body.readOnly !== "boolean") throw new AgentError(400, "readOnly must be a boolean.")
        const readOnly = body.readOnly === true
        const project = await this.projectSummary(projectId)
        if (!project) throw new AgentError(404, "Project not found.")
        // Each open tab keeps its own live session; only the total count is capped.
        if (this.sessions.size >= MAX_LIVE_SESSIONS) {
          const oldest = [...this.sessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0]
          if (oldest) this.endSession(oldest, "replaced")
        }
        const now = Date.now()
        const id = randomBytes(16).toString("base64url")
        const token = randomBytes(24).toString("base64url")
        const tokenHash = sha256(token)
        const session: Session = {
          id,
          tokenHash,
          projectId,
          project,
          readOnly,
          createdAt: now,
          expiresAt: now + this.ttlMs,
          ttlMs: this.ttlMs,
          lastClientSeen: now,
          activity: { agentCalls: 0, lastAgentCallAt: null, lastClientPollAt: null, lastHeartbeatAt: null, lastToolAt: null },
          requests: new Map(),
          seq: 0,
        }
        this.sessions.set(id, session)
        this.tokens.set(tokenHash.toString("hex"), session)
        sendJson(res, 200, {
          id,
          token,
          path: `/agent/${token}`,
          project,
          readOnly: session.readOnly,
          expiresAt: session.expiresAt,
          ttlMs: this.ttlMs,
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
        if (session) this.endSession(session, "revoked")
        sendJson(res, 200, { ok: true })
        return
      }

      if (action === "heartbeat" && !tail) {
        if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." })
        const session = this.activeSessionById(id)
        const now = Date.now()
        this.touch(session, now)
        session.activity.lastHeartbeatAt = now
        sendJson(res, 200, {
          status: "active",
          project: session.project,
          readOnly: session.readOnly,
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
        const now = Date.now()
        this.touch(session, now)
        session.activity.lastClientPollAt = now
        const requests = [...session.requests.values()]
          .filter((r) => !r.settled && r.seq > after)
          .sort((a, b) => a.seq - b.seq)
          .map((r) => {
            r.deliveredAt ??= now
            return { id: r.id, seq: r.seq, name: r.name, args: r.args, createdAt: r.createdAt }
          })
        sendJson(res, 200, {
          status: "active",
          requests,
          readOnly: session.readOnly,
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
        const result = parseToolResult(body)
        const request = session.requests.get(tail)
        if (!request || request.settled) throw new AgentError(404, "No pending tool call with that id.")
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

      if (rest === "" || rest === "/") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." })
        const body = this.instructions(req, session, token)
        const accept = String(req.headers.accept ?? "")
        if (url.searchParams.get("format") === "markdown" || url.searchParams.get("format") === "md" || (accept.includes("text/markdown") && !accept.includes("application/json"))) {
          sendText(res, 200, this.instructionsMarkdown(body as AgentInstructions), "text/markdown; charset=utf-8")
        } else sendJson(res, 200, body)
        return
      }

      if (rest === "parts") {
        if (req.method === "GET") {
          sendJson(res, 200, this.repository?.list() ?? [])
          return
        }
        if (req.method === "POST") {
          if (session.readOnly) throw new AgentError(403, "This link is read-only and cannot change the parts repository.")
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
          if (session.readOnly) throw new AgentError(403, "This link is read-only and cannot change the parts repository.")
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
          if (session.readOnly) throw new AgentError(403, "This link is read-only and cannot change the parts repository.")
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
          if (session.readOnly) throw new AgentError(403, "This link is read-only and cannot upload models.")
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
          const stored = await this.folder.load(session.projectId)
          if (!stored) throw new AgentError(404, "The project is no longer available.")
          sendJson(res, 200, { ...stored, url: `/p/${session.projectId}` })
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
        const event = await this.folder.since(session.projectId, after)
        sendJson(res, 200, event)
        return
      }

      if (rest === "tools") {
        if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." })
        sendJson(res, 200, {
          project: session.project,
          boundProjectId: session.projectId,
          readOnly: session.readOnly,
          tools: toolList(session.readOnly),
          call: {
            method: "POST",
            path: `/agent/${token}/tools/<name>`,
            body: "Tool arguments as a JSON object. project_id is bound and filled in for you.",
            response: "{ result: string, isError?: boolean, images?: [{ mediaType, base64, width?, height? }] }",
          },
        })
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
        if (session.readOnly && !READ_ONLY_BRIDGE_TOOLS.has(name)) throw new AgentError(403, `Tool ${name} is not available on a read-only link.`)
        const body = await readJson(req, true)
        const args = toolArgsFor(body, session.projectId)
        await this.callTool(res, session, name, args)
        return
      }

      throw new AgentError(404, "Not found.")
    } catch (error) {
      this.sendError(res, error)
    }
  }

  private sendError(res: http.ServerResponse, error: unknown) {
    if (error instanceof AgentError) {
      if (!res.headersSent && !res.writableEnded) sendJson(res, error.status, { error: error.message, ...(error.reason && { reason: error.reason }) })
      return
    }
    console.error("Agent bridge request failed", error)
    if (!res.headersSent && !res.writableEnded) sendJson(res, 500, { error: "Internal error." })
  }

  private checkProjectId(body: Record<string, unknown>, session: Session) {
    for (const key of ["projectId", "project_id", "id"]) {
      const value = body[key]
      if (typeof value === "string" && value !== session.projectId) {
        throw new AgentError(403, `This link is bound to project ${session.projectId} and cannot access another project.`)
      }
    }
  }

  private async replaceProject(req: http.IncomingMessage, res: http.ServerResponse, session: Session) {
    if (session.readOnly) throw new AgentError(403, "This link is read-only and cannot change the project.")
    const body = await readJson(req)
    if (!isObject(body)) throw new AgentError(400, "The request body must be an object.")
    this.checkProjectId(body, session)
    const existing = await this.folder.load(session.projectId)
    if (!existing) throw new AgentError(404, "The project is no longer available.")
    let record: ProjectRecord
    let baseRevision: number
    if (isObject(body.record)) {
      this.checkProjectId(body.record, session)
      if (body.baseRevision !== undefined && typeof body.baseRevision !== "number") throw new AgentError(400, "baseRevision must be a number.")
      baseRevision = typeof body.baseRevision === "number" ? body.baseRevision : existing.revision
      record = parseRecord(body.record)
    } else if (typeof body.content === "string") {
      if (body.baseRevision !== undefined && typeof body.baseRevision !== "number") throw new AgentError(400, "baseRevision must be a number.")
      baseRevision = typeof body.baseRevision === "number" ? body.baseRevision : existing.revision
      let project
      try {
        project = parseProjectFile(body.content, { id: session.projectId })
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
    const outcome: SaveOutcome = await this.folder.replace(session.projectId, baseRevision, record)
    if (!outcome.ok) {
      const status = outcome.reason === "conflict" ? 409 : outcome.reason === "not_found" ? 404 : outcome.reason === "too_large" ? 413 : outcome.reason === "forbidden" ? 403 : 400
      sendJson(res, status, outcome)
      return
    }
    // Keep the session's project label current when a rename was saved.
    const current = await this.projectSummary(session.projectId)
    if (current) session.project = current
    sendJson(res, 200, { ...outcome, url: `/p/${session.projectId}` })
  }

  private async callTool(res: http.ServerResponse, session: Session, name: string, args: Record<string, unknown>) {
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
      `Project: ${body.project.name} (${body.project.id})${body.project.description ? ` - ${body.project.description}` : ""}`,
      "",
      `Scope: ${body.scope.summary}`,
      "",
      `Link expires: ${body.expiresAt} (about ${body.expiresInSeconds}s after the last editor check-in)`,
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
    const expiresInSeconds = Math.max(0, Math.ceil((session.expiresAt - now) / 1000))
    const field = "project_id"
    const readOnly = session.readOnly
    const endpoints = [
      { method: "GET", path: `/agent/${linkToken}`, description: "These instructions and the current project metadata." },
      { method: "GET", path: `/agent/${linkToken}/project`, description: "The bound project's full stored file and metadata." },
      ...(readOnly ? [] : [{ method: "PUT", path: `/agent/${linkToken}/project`, description: "Replace the bound project's file (record or content plus optional baseRevision)." }]),
      { method: "GET", path: `/agent/${linkToken}/changes?after=N`, description: "Changes applied to the bound project after revision N." },
      { method: "GET", path: `/agent/${linkToken}/parts`, description: "List the shared parts repository (parts available to every project on this server)." },
      ...(readOnly ? [{ method: "GET", path: `/agent/${linkToken}/parts/<id>`, description: "Read one repository part and its 3D model reference." }] : [
        { method: "POST", path: `/agent/${linkToken}/parts`, description: "Add or replace a repository part entry with JSON (spec, footprints, symbols, model, mountModels). The part becomes available to every project." },
        { method: "GET", path: `/agent/${linkToken}/parts/<id>`, description: "Read one repository part and its 3D model reference." },
        { method: "PUT", path: `/agent/${linkToken}/parts/<id>`, description: "Replace a repository part entry by id with JSON." },
        { method: "DELETE", path: `/agent/${linkToken}/parts/<id>`, description: "Remove a repository part by id. Existing projects keep their own copy." },
      ]),
      { method: "GET", path: `/agent/${linkToken}/models/<sha256>`, description: "Download a model file from the server's model store by the SHA-256 of its bytes." },
      ...(readOnly ? [] : [{ method: "PUT", path: `/agent/${linkToken}/models/<sha256>`, description: "Upload raw model file bytes (GLB/STEP/STL/OBJ/WRL) named by their lowercase hex SHA-256, before saving a repository part that references the file." }]),
      { method: "GET", path: `/agent/${linkToken}/tools`, description: "The project tools available through this link, with input schemas." },
      { method: "POST", path: `/agent/${linkToken}/tools/<name>`, description: `Run one project tool with JSON arguments. ${field} is filled in and bound to this project.` },
    ]
    const examples = [
      `# Read instructions and project metadata`,
      `curl -s ${base}`,
      ``,
      `# Read the bound project's file`,
      `curl -s ${base}/project`,
      ``,
      `# List the available project tools and their arguments`,
      `curl -s ${base}/tools`,
      ``,
      `# Read the design guide, or a topic guide`,
      `curl -s -X POST ${base}/tools/read_guide -H 'content-type: application/json' --data-binary '{"topic":"design"}'`,
      ``,
      `# Look at the schematic (returns text plus a base64 PNG/JPEG in images[])`,
      `curl -s -X POST ${base}/tools/look -H 'content-type: application/json' --data-binary '{"target":"schematic"}'`,
      ``,
      `# Look at the PCB or the 3D board`,
      `curl -s -X POST ${base}/tools/look -H 'content-type: application/json' --data-binary '{"target":"pcb","side":"top"}'`,
      `curl -s -X POST ${base}/tools/look -H 'content-type: application/json' --data-binary '{"target":"3d"}'`,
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
      ...(readOnly
        ? []
        : [
            ``,
            `# Edit: add a part, connect pins, or rename the project`,
            `curl -s -X POST ${base}/tools/add_component -H 'content-type: application/json' --data-binary '{"part_id":"resistor","ref":"R1","props":{"value":"10k"}}'`,
            `curl -s -X POST ${base}/tools/connect -H 'content-type: application/json' --data-binary '{"pins":["R1.1","#PWR1.1"],"net_name":"VCC"}'`,
            `curl -s -X POST ${base}/tools/update_project -H 'content-type: application/json' --data-binary '{"name":"New name"}'`,
          ]),
    ]
    const guideExample = 'POST /tools/read_guide with {"topic":"design"} (or a topic name) for the design guide and topic guides: the same rules the editor tools follow.'
    const access = readOnly ? "temporary read-only access" : "temporary access"
    const instructions = readOnly
      ? `You have ${access} to one Cherry Blossom project: "${session.project.name}" (${session.projectId}). Work only on this project. Use GET /tools to learn the available read-only tools and their arguments, then POST arguments as JSON to /tools/<name>. Call get_design before reviewing a design; use look for pictures of the schematic, PCB or 3D board, get_wiring for coordinates, search_parts for available parts, run_checks for checks, simulate for simulation. Read the design guide or a topic guide with POST /tools/read_guide {"topic":"design"} (or another topic name). GET /parts reads the shared parts repository. This link is read-only: it can read the project, its changes and the repository, but edits, renames, project replacement and repository changes are refused. Do not try to read, create, list or delete other projects; this link cannot reach them. The link is temporary: it works only while the user's editor panel stays open on this project. It ends on panel close, project switch, page unload, revoke, or when the editor stops checking in.`
      : `You have ${access} to one Cherry Blossom project: "${session.project.name}" (${session.projectId}). Work only on this project. Use GET /tools to learn the available project-scoped tools and their arguments, then POST arguments as JSON to /tools/<name>. Call get_design before editing an existing design; use look for pictures of the schematic, PCB or 3D board, get_wiring for coordinates, search_parts for available parts, run_checks for checks, simulate for simulation. Read the design guide or a topic guide with POST /tools/read_guide {"topic":"design"} (or another topic name). Use the edit tools to change the project. The open editor applies edits live. A shared parts repository is available at /parts (GET list, POST/PUT add or update, DELETE remove); upload a part's model file bytes to PUT /models/<sha256> first when it is not on the server yet. Repository parts are visible to every project on this server. Do not try to read, create, list or delete other projects; this link cannot reach them. The link is temporary: it works only while the user's editor panel stays open on this project. It ends on panel close, project switch, page unload, revoke, or when the editor stops checking in.`
    return {
      name: "Cherry Blossom temporary agent access",
      instructions,
      project: session.project,
      readOnly,
      scope: {
        projectId: session.projectId,
        onlyProject: true,
        readOnly,
        summary: readOnly
          ? `This read-only link can read project ${session.projectId} ("${session.project.name}"), read its changes and guides, and run only read-only project tools (read_guide, get_design, get_wiring, search_parts, run_checks, simulate, look) on it. Edits, renames, project replacement, other projects, project list/create/delete, exports and server files are not reachable.`
          : `This link can read, edit and run project tools ONLY on project ${session.projectId} ("${session.project.name}"). Other projects, project list/create/delete, exports and server files are not reachable.`,
      },
      expiresAt: new Date(session.expiresAt).toISOString(),
      expiresInSeconds,
      ttlMs: session.ttlMs,
      basePath: `/agent/${linkToken}`,
      origin,
      endpoints,
      examples,
      guides: {
        guide: guideExample,
        look: "POST /tools/look with {\"target\":\"schematic\"|\"pcb\"|\"3d\", \"side\"?: \"top\"|\"bottom\"|\"both\", \"refs\"?: [\"U1\"], \"detail\"?: \"normal\"|\"high\"}. The response JSON has result (text numbers) and images (mediaType/base64/width/height).",
        data: "POST /tools/get_design (design, parts, nets, board, checks) and /tools/get_wiring (pin ends, wires, labels, ports by coordinates).",
        parts: "POST /tools/search_parts with {\"query\": \"10k 0603\"} lists library and project parts with ids and pin lists.",
        checks: "POST /tools/run_checks for ERC/DRC; POST /tools/simulate for SPICE simulation.",
        ...(readOnly
          ? {}
          : {
              edit: "POST /tools/add_component, /tools/update_component, /tools/remove_component, /tools/connect, /tools/edit_net, /tools/layout_pcb, /tools/route_pcb and the rest of GET /tools. Edits show in the open editor immediately. POST /tools/update_project renames or describes only this bound project.",
            }),
      },
      notes: [
        ...(readOnly ? ["This is a read-only link: edit, rename and project replacement calls return 403."] : []),
        "Access is ephemeral and kept in memory only; it is not saved to disk and does not survive a server restart.",
        "Each tool call waits for the open editor to answer (up to about a minute). If the editor is closed or the link expires, the call fails.",
        "The link contains a secret token: share it only with the agent you intend to use it with.",
      ],
    }
  }
}
