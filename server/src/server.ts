import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import pkg from "../../package.json"
import { ProjectFolder, fileVersion } from "../../desktop/main/projects"
import { parseProjectFile } from "../../src/model/projectFile"
import type { ChangesEvent, OutgoingBatch, ProjectRecord, PushOutcome, SaveOutcome } from "../../src/store/storage"
import { createMcpServer } from "./mcp"
import { AgentBridge } from "./agentBridge"
import { KicadModelCache } from "./kicadModels"
import { DigiKeyService } from "./digikey"
import { handleDigiKeyRequest } from "./digikeyRoutes"
import { PartsRepository, RepositoryError, MODEL_ID } from "./repository"
import { checkRequest, isJsonContentType, requestGuardFromEnv } from "./requestGuard"
import { isKicadModelId, KICAD_MODEL_INVALID_ID_ERROR } from "../../src/model/supplier/kicadModelFetch"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WEB_DIR = path.resolve(process.env.WEB_DIR ?? path.join(HERE, "../../web/dist"))
const DATA_DIR = path.resolve(process.env.DATA_DIR ?? "/data")
const PROJECTS_DIR = path.join(DATA_DIR, "projects")
const INDEX_FILE = path.join(DATA_DIR, "projects-index.json")
const MODELS_DIR = path.join(DATA_DIR, "models")
const PORT = Number(process.env.PORT ?? 7096)
const BIND = process.env.BIND ?? "0.0.0.0"
const MCP_ENABLED = ["true", "1"].includes((process.env.MCP_ENABLED ?? "").trim().toLowerCase())
const MAX_JSON = 64 * 1024 * 1024
const MAX_MODEL = 45 * 1024 * 1024
const PROJECT_ID = /^[A-Za-z0-9_-]+$/
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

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

async function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      req.off("data", onData)
      req.off("end", onEnd)
      req.off("error", onError)
      if (error) {
        req.resume()
        reject(error)
      } else {
        resolve(Buffer.concat(chunks))
      }
    }
    const onData = (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        finish(new HttpError(413, "Request body is too large."))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => finish()
    const onError = (error: Error) => finish(error)
    req.on("data", onData)
    req.on("end", onEnd)
    req.on("error", onError)
  })
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  if (!isJsonContentType(req)) throw new HttpError(415, "Content-Type must be application/json.")
  const body = await readBody(req, MAX_JSON)
  if (!body.length) throw new HttpError(400, "Request body is required.")
  try {
    return JSON.parse(body.toString("utf8")) as unknown
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.")
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function parseRecord(value: unknown): ProjectRecord {
  if (!isObject(value)) throw new HttpError(400, "record must be an object.")
  if (typeof value.content !== "string") throw new HttpError(400, "record.content must be a string.")
  if (typeof value.name !== "string") throw new HttpError(400, "record.name must be a string.")
  if (typeof value.componentCount !== "number" || !Number.isFinite(value.componentCount)) {
    throw new HttpError(400, "record.componentCount must be a number.")
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(value.content)
  } catch {
    throw new HttpError(400, "record.content is not valid JSON.")
  }
  if (!isObject(parsed)) throw new HttpError(400, "record.content is not a project file.")
  return {
    name: value.name,
    description: typeof value.description === "string" ? value.description : "",
    componentCount: value.componentCount,
    content: value.content,
    formatVersion: typeof value.formatVersion === "number" ? value.formatVersion : fileVersion(parsed),
  }
}

function parseBatch(value: unknown): OutgoingBatch {
  if (!isObject(value)) throw new HttpError(400, "The request body must be an OutgoingBatch.")
  if (typeof value.clientId !== "string" || typeof value.batch !== "number" || !Array.isArray(value.changes) || typeof value.formatVersion !== "number" || typeof value.componentCount !== "number") {
    throw new HttpError(400, "The request body must be an OutgoingBatch with clientId, batch, changes, formatVersion and componentCount.")
  }
  return value as unknown as OutgoingBatch
}

function sendOutcome<T extends { ok: boolean }>(res: http.ServerResponse, outcome: T) {
  if (outcome.ok) return sendJson(res, 200, outcome)
  const reason = (outcome as { reason?: string }).reason
  const status = reason === "not_found" ? 404 : reason === "forbidden" ? 403 : reason === "too_large" ? 413 : reason === "invalid" ? 400 : 409
  return sendJson(res, status, outcome)
}

function validId(raw: string, pattern: RegExp): string | null {
  let id: string
  try {
    id = decodeURIComponent(raw)
  } catch {
    return null
  }
  return pattern.test(id) ? id : null
}

async function handleProjects(req: http.IncomingMessage, res: http.ServerResponse, folder: ProjectFolder, url: URL, digikey: DigiKeyService): Promise<boolean> {
  const pathname = url.pathname
  if (pathname === "/api/health" && req.method === "GET") {
    sendJson(res, 200, { status: "ok", mcpEnabled: MCP_ENABLED, digikeyConfigured: digikey.isConfigured })
    return true
  }
  if (pathname === "/api/projects") {
    if (req.method === "GET") {
      sendJson(res, 200, await folder.list())
      return true
    }
    if (req.method === "POST") {
      const body = await readJson(req)
      if (!isObject(body)) throw new HttpError(400, "The request body must contain a record.")
      const record = parseRecord(body.record)
      const dates = isObject(body.dates)
        ? {
            createdAt: typeof body.dates.createdAt === "number" ? body.dates.createdAt : undefined,
            updatedAt: typeof body.dates.updatedAt === "number" ? body.dates.updatedAt : undefined,
          }
        : undefined
      const created = await folder.create(record, dates)
      sendJson(res, 201, created)
      return true
    }
    sendText(res, 405, "Method not allowed", "text/plain; charset=utf-8")
    return true
  }
  const match = pathname.match(/^\/api\/projects\/([^/]+)(?:\/(push|changes))?$/)
  if (match) {
    const id = validId(match[1], PROJECT_ID)
    if (!id) {
      sendJson(res, 400, { error: "Invalid project id." })
      return true
    }
    const action = match[2]
    if (action === "changes") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Method not allowed." })
        return true
      }
      const rawAfter = url.searchParams.get("after") ?? "0"
      const after = Number(rawAfter)
      if (!Number.isInteger(after) || after < 0) throw new HttpError(400, "after must be a non-negative integer.")
      const event: ChangesEvent | null = await folder.since(id, after)
      sendJson(res, 200, event)
      return true
    }
    if (action === "push") {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "Method not allowed." })
        return true
      }
      const batch = parseBatch(await readJson(req))
      const outcome: PushOutcome = await folder.push(id, batch)
      sendOutcome(res, outcome)
      return true
    }
    if (req.method === "GET") {
      const stored = await folder.load(id)
      if (!stored) {
        sendJson(res, 404, { error: "Project not found." })
        return true
      }
      sendJson(res, 200, stored)
      return true
    }
    if (req.method === "PUT") {
      const body = await readJson(req)
      if (!isObject(body)) throw new HttpError(400, "The request body must contain baseRevision and record.")
      if (typeof body.baseRevision !== "number") throw new HttpError(400, "baseRevision must be a number.")
      const record = parseRecord(body.record)
      const outcome: SaveOutcome = await folder.replace(id, body.baseRevision, record)
      sendOutcome(res, outcome)
      return true
    }
    if (req.method === "DELETE") {
      await folder.remove(id)
      sendJson(res, 200, { ok: true })
      return true
    }
    sendJson(res, 405, { error: "Method not allowed." })
    return true
  }
  return false
}

async function handleKicadModels(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  cache: KicadModelCache,
): Promise<boolean> {
  if (url.pathname === "/api/kicad-models/status") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed." })
      return true
    }
    sendJson(res, 200, await cache.status())
    return true
  }
  if (!url.pathname.startsWith("/api/kicad-models/")) return false
  if (req.method !== "GET") {
    sendJson(res, 405, { error: "Method not allowed." })
    return true
  }
  const rawSegments = url.pathname.slice("/api/kicad-models/".length).split("/")
  if (rawSegments.length !== 3) {
    sendJson(res, 400, { error: KICAD_MODEL_INVALID_ID_ERROR })
    return true
  }
  let id: string
  try {
    id = rawSegments.map(decodeURIComponent).join("/")
  } catch {
    sendJson(res, 400, { error: KICAD_MODEL_INVALID_ID_ERROR })
    return true
  }
  if (!isKicadModelId(id)) {
    sendJson(res, 400, { error: KICAD_MODEL_INVALID_ID_ERROR })
    return true
  }
  const outcome = await cache.get(id)
  if ("bytes" in outcome) {
    res.writeHead(200, {
      "content-type": "application/step",
      "content-length": outcome.bytes.byteLength,
      "cache-control": "no-cache",
    })
    res.end(outcome.bytes)
    return true
  }
  const status =
    outcome.reason === "invalid"
      ? 400
      : outcome.reason === "not_found"
        ? 404
        : outcome.reason === "timeout" || outcome.upstreamStatus === 504
          ? 504
          : 502
  sendJson(res, status, { error: outcome.error })
  return true
}

async function handleModels(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  const match = url.pathname.match(/^\/api\/models\/([^/]+)$/)
  if (!match) return false
  const id = validId(match[1], MODEL_ID)
  if (!id) {
    sendJson(res, 400, { error: "A model file id is the lowercase hex SHA-256 of its bytes." })
    return true
  }
  if (req.method === "PUT") {
    const body = await readBody(req, MAX_MODEL)
    const actual = createHash("sha256").update(body).digest("hex")
    if (actual !== id) {
      sendJson(res, 400, { error: "The model file's bytes do not match the SHA-256 id." })
      return true
    }
    await mkdir(MODELS_DIR, { recursive: true })
    const file = path.join(MODELS_DIR, id)
    const exists = await stat(file).then(
      (info) => info.isFile(),
      () => false,
    )
    if (!exists) {
      const temp = path.join(MODELS_DIR, `.${id}.${process.pid}.tmp`)
      await writeFile(temp, body)
      await rename(temp, file)
    }
    sendJson(res, 200, { id })
    return true
  }
  if (req.method === "GET") {
    let body: Buffer | null = null
    try {
      body = await readFile(path.join(MODELS_DIR, id))
    } catch {
      body = null
    }
    if (!body) {
      sendJson(res, 404, { error: "Model file not found." })
      return true
    }
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": body.length,
      "cache-control": "public, max-age=31536000, immutable",
    })
    res.end(body)
    return true
  }
  sendJson(res, 405, { error: "Method not allowed." })
  return true
}

async function handleRepositoryParts(req: http.IncomingMessage, res: http.ServerResponse, url: URL, repository: PartsRepository): Promise<boolean> {
  if (url.pathname === "/api/parts") {
    if (req.method === "GET") {
      sendJson(res, 200, repository.list())
      return true
    }
    if (req.method === "POST") {
      const body = await readJson(req)
      const entry = await repository.save(body)
      sendJson(res, 201, entry)
      return true
    }
    sendJson(res, 405, { error: "Method not allowed." })
    return true
  }
  const match = url.pathname.match(/^\/api\/parts\/([^/]+)$/)
  if (!match) return false
  const id = validId(match[1], /^[A-Za-z0-9@_.-]+$/)
  if (!id) {
    sendJson(res, 400, { error: "Invalid repository part id." })
    return true
  }
  if (req.method === "GET") {
    const entry = repository.get(id)
    if (!entry) {
      sendJson(res, 404, { error: "Repository part not found." })
      return true
    }
    sendJson(res, 200, entry)
    return true
  }
  if (req.method === "PUT") {
    const body = await readJson(req)
    const entry = await repository.save(body, id)
    sendJson(res, 200, entry)
    return true
  }
  if (req.method === "DELETE") {
    const removed = await repository.remove(id)
    if (!removed) {
      sendJson(res, 404, { error: "Repository part not found." })
      return true
    }
    sendJson(res, 200, { ok: true })
    return true
  }
  sendJson(res, 405, { error: "Method not allowed." })
  return true
}

function safeJoin(root: string, relative: string): string | null {
  const full = path.resolve(root, relative)
  if (full === root || full.startsWith(root + path.sep)) return full
  return null
}

async function sendStatic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "Method not allowed." })
    return
  }
  let pathname: string
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    sendText(res, 400, "Bad request")
    return
  }
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "")
  let file = safeJoin(WEB_DIR, relative)
  let info = file ? await stat(file).catch(() => null) : null
  if (!info?.isFile()) {
    if (relative.startsWith("assets/") || path.extname(relative)) {
      sendText(res, 404, "Not found")
      return
    }
    file = path.join(WEB_DIR, "index.html")
    info = await stat(file).catch(() => null)
  }
  if (!file || !info?.isFile()) {
    sendText(res, 503, "The web editor has not been built.")
    return
  }
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream"
  const cache = relative.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache"
  res.writeHead(200, {
    "content-type": type,
    "content-length": info.size,
    "cache-control": cache,
  })
  if (req.method === "HEAD") {
    res.end()
    return
  }
  const target = file
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(target)
    stream.on("error", reject)
    stream.on("end", resolve)
    stream.pipe(res)
    res.on("close", resolve)
  })
}

async function handleMcp(req: http.IncomingMessage, res: http.ServerResponse, folder: ProjectFolder, digikey: DigiKeyService): Promise<void> {
  if (!MCP_ENABLED) {
    sendJson(res, 404, { error: "The MCP endpoint is disabled." })
    return
  }
  if (req.method !== "POST") {
    res.setHeader("allow", "POST")
    sendJson(res, 405, { error: "Use POST for MCP requests." })
    return
  }
  if (!isJsonContentType(req)) {
    sendJson(res, 415, { error: "Content-Type must be application/json." })
    return
  }
  const server = createMcpServer(folder, pkg.version, digikey)
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  res.on("close", () => {
    void transport.close()
    void server.close()
  })
  try {
    await server.connect(transport)
    await transport.handleRequest(req, res)
  } catch (error) {
    console.error("MCP request failed", error)
    if (!res.headersSent) sendJson(res, 500, { error: "Internal error." })
  }
}

async function main() {
  await mkdir(PROJECTS_DIR, { recursive: true })
  await mkdir(MODELS_DIR, { recursive: true })
  const repository = new PartsRepository(DATA_DIR, MODELS_DIR, path.resolve(process.env.PARTS_SEED_DIR ?? path.join(HERE, "../seed")))
  await repository.open()
  const folder = await ProjectFolder.open(PROJECTS_DIR, { indexFile: INDEX_FILE })
  const digikey = new DigiKeyService({
    dataDir: DATA_DIR,
    repository,
    projectReader: async (id) => {
      const stored = await folder.load(id)
      if (!stored) return null
      try {
        return parseProjectFile(stored.content, { id, createdAt: stored.createdAt, updatedAt: stored.updatedAt })
      } catch {
        return null
      }
    },
  })
  const agents = new AgentBridge(folder, repository, DATA_DIR, digikey)
  const syncInterval = Number(process.env.KICAD_MODELS_SYNC_INTERVAL_MS)
  const kicadModels = new KicadModelCache({
    dataDir: DATA_DIR,
    ...(Number.isFinite(syncInterval) && syncInterval > 0 ? { intervalMs: syncInterval } : {}),
  })
  let server: http.Server
  const guard = requestGuardFromEnv(process.env)
  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    const refused = checkRequest(req, url, guard)
    if (refused) {
      sendJson(res, refused.status, { error: refused.error })
      return
    }
    if (url.pathname === "/mcp") {
      await handleMcp(req, res, folder, digikey)
      return
    }
    if (await agents.handle(req, res, url)) return
    if (await handleProjects(req, res, folder, url, digikey)) return
    if (await handleDigiKeyRequest(req, res, url, digikey)) return
    if (await handleRepositoryParts(req, res, url, repository)) return
    if (await handleKicadModels(req, res, url, kicadModels)) return
    if (await handleModels(req, res, url)) return
    if (url.pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "Not found." })
      return
    }
    await sendStatic(req, res, url)
  }
  server = http.createServer((req, res) => {
    void handler(req, res).catch((error: unknown) => {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message })
        return
      }
      if (error instanceof RepositoryError) {
        sendJson(res, 400, { error: error.message })
        return
      }
      console.error("Request failed", error)
      if (!res.headersSent) sendJson(res, 500, { error: "Internal error." })
      else res.end()
    })
  })
  server.requestTimeout = 0
  // Long enough for a reverse proxy's idle connections and a waiting agent tool call, without dropping a keep-alive socket mid-reuse.
  server.keepAliveTimeout = 65_000
  server.headersTimeout = 66_000
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(PORT, BIND, () => {
      server.off("error", reject)
      resolve()
    })
  })
  const address = server.address()
  const actualPort = address && typeof address === "object" ? address.port : PORT
  console.log(`Cherry Blossom server listening on http://${BIND}:${actualPort}`)
  console.log(`DATA_DIR=${DATA_DIR} WEB_DIR=${WEB_DIR}`)
  console.log(MCP_ENABLED ? "MCP endpoint enabled at /mcp" : `MCP endpoint disabled (MCP_ENABLED=${process.env.MCP_ENABLED?.trim() || "false"}); /mcp returns 404`)
  kicadModels.schedule()
  let closing = false
  const shutdown = async (signal: string) => {
    if (closing) return
    closing = true
    console.log(`Received ${signal}, shutting down`)
    kicadModels.stop()
    agents.close()
    folder.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    process.exit(0)
  }
  process.on("SIGTERM", () => void shutdown("SIGTERM"))
  process.on("SIGINT", () => void shutdown("SIGINT"))
}

main().catch((error: unknown) => {
  console.error("Server failed to start", error)
  process.exit(1)
})
