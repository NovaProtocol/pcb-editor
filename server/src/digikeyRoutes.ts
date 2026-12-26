import type http from "node:http"
import { DIGIKEY_PART_NUMBER_PATTERN, DIGIKEY_SHA256_PATTERN } from "../../src/model/digikey"
import { DigiKeyError, type DigiKeyService } from "./digikey"
import { isJsonContentType } from "./requestGuard"

class RouteError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export function digikeySendJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  })
  res.end(payload)
}

export function digikeySendError(res: http.ServerResponse, error: unknown): void {
  if (res.headersSent) return
  if (error instanceof DigiKeyError) {
    digikeySendJson(res, error.status, { error: error.message, code: error.code, ...(error.extra.candidates ? { candidates: error.extra.candidates } : {}) })
    return
  }
  if (error instanceof RouteError) {
    digikeySendJson(res, error.status, { error: error.message })
    return
  }
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof Error && error.name === "RepositoryError") {
    digikeySendJson(res, 400, { error: message })
    return
  }
  const status = /must|invalid|required|isn't a valid/i.test(message) ? 400 : 500
  digikeySendJson(res, status, { error: status === 500 ? "Internal error." : message })
}

async function readBody(req: http.IncomingMessage, limit = 1024 * 1024): Promise<Buffer> {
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
      } else resolve(Buffer.concat(chunks))
    }
    const onData = (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) return finish(new RouteError(413, "Request body is too large."))
      chunks.push(chunk)
    }
    const onEnd = () => finish()
    const onError = (error: Error) => finish(error)
    req.on("data", onData)
    req.on("end", onEnd)
    req.on("error", onError)
  })
}

const MAX_JSON_BODY = 64 * 1024 * 1024

async function readJson(req: http.IncomingMessage, allowEmpty = false, limit = 1024 * 1024): Promise<unknown> {
  if (!isJsonContentType(req)) throw new RouteError(415, "Content-Type must be application/json.")
  const body = await readBody(req, limit)
  if (!body.length) {
    if (allowEmpty) return {}
    throw new RouteError(400, "Request body is required.")
  }
  try {
    return JSON.parse(body.toString("utf8")) as unknown
  } catch {
    throw new RouteError(400, "Request body is not valid JSON.")
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function boolParam(url: URL, name: string): boolean {
  const value = url.searchParams.get(name)
  return value === "true" || value === "1"
}

function validPartNumberParam(raw: string): string {
  let value: string
  try {
    value = decodeURIComponent(raw)
  } catch {
    throw new RouteError(400, "That isn't a valid DigiKey part number.")
  }
  if (!DIGIKEY_PART_NUMBER_PATTERN.test(value)) throw new RouteError(400, "That isn't a valid DigiKey part number.")
  return value
}

function validPartId(raw: string): string {
  let id: string
  try {
    id = decodeURIComponent(raw)
  } catch {
    throw new RouteError(400, "Invalid repository part id.")
  }
  if (!/^[A-Za-z0-9@_.-]+$/.test(id)) throw new RouteError(400, "Invalid repository part id.")
  return id
}

export async function sendDigiKeyDatasheet(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  rawSha: string,
  service: DigiKeyService,
): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    digikeySendJson(res, 405, { error: "Method not allowed." })
    return
  }
  const sha = rawSha.endsWith(".pdf") ? rawSha.slice(0, -4) : rawSha
  if (!DIGIKEY_SHA256_PATTERN.test(sha)) {
    digikeySendJson(res, 400, { error: "A datasheet id is the lowercase hex SHA-256 of its bytes." })
    return
  }
  const bytes = await service.getDatasheetBytes(sha)
  if (!bytes) {
    digikeySendJson(res, 404, { error: "Datasheet not cached." })
    return
  }
  const fileName = await service.datasheetFileName(sha)
  res.writeHead(200, {
    "content-type": "application/pdf",
    "content-length": bytes.length,
    "cache-control": "public, max-age=31536000, immutable",
    "content-disposition": `inline; filename="${fileName}"`,
  })
  if (req.method === "HEAD") res.end()
  else res.end(bytes)
}

/** Handle `/api/digikey/*` and `/api/parts/:id/digikey*`; false for every other route. */
export async function handleDigiKeyRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  service: DigiKeyService,
): Promise<boolean> {
  const pathname = url.pathname
  const isDigiKey = pathname === "/api/digikey" || pathname.startsWith("/api/digikey/")
  const relinkPath = pathname === "/api/parts/relink"
  const relinkBoardPath = pathname === "/api/parts/relink-board"
  const repoMatch = pathname.match(/^\/api\/parts\/([^/]+)\/digikey(?:\/(recheck))?$/)
  if (!isDigiKey && !repoMatch && !relinkPath && !relinkBoardPath) return false
  try {
    if (relinkPath || relinkBoardPath) {
      if (req.method !== "POST") {
        digikeySendJson(res, 405, { error: "Method not allowed." })
        return true
      }
      const body = await readJson(req, relinkPath)
      if (!isObject(body)) throw new RouteError(400, "The request body must be an object.")
      if (relinkPath) {
        const result = await service.relinkRepositoryParts({ ...(body.ids !== undefined ? { ids: body.ids } : {}) })
        digikeySendJson(res, 200, result)
      } else {
        const result = await service.relinkBoardParts({ projectId: body.projectId })
        digikeySendJson(res, 200, result)
      }
      return true
    }
    if (repoMatch) {
      const id = validPartId(repoMatch[1])
      const action = repoMatch[2]
      if (action === "recheck") {
        if (req.method !== "POST") {
          digikeySendJson(res, 405, { error: "Method not allowed." })
          return true
        }
        await readJson(req, true)
        const result = await service.recheckRepositoryPart(id)
        digikeySendJson(res, 200, result)
        return true
      }
      if (req.method === "POST") {
        const body = await readJson(req, false, MAX_JSON_BODY)
        if (!isObject(body)) throw new RouteError(400, "The request body must be an object.")
        const result = await service.linkRepositoryPart(id, body)
        digikeySendJson(res, 200, result)
        return true
      }
      if (req.method === "DELETE") {
        digikeySendJson(res, 200, await service.unlinkRepositoryPart(id))
        return true
      }
      digikeySendJson(res, 405, { error: "Method not allowed." })
      return true
    }

    if (pathname === "/api/digikey/status") {
      if (req.method !== "GET") {
        digikeySendJson(res, 405, { error: "Method not allowed." })
        return true
      }
      digikeySendJson(res, 200, await service.status())
      return true
    }

    if (pathname === "/api/digikey/search") {
      if (req.method !== "GET") {
        digikeySendJson(res, 405, { error: "Method not allowed." })
        return true
      }
      const q = url.searchParams.get("q") ?? ""
      const rawLimit = url.searchParams.get("limit")
      const limit = rawLimit === null || rawLimit === "" ? undefined : Number(rawLimit)
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 25)) throw new RouteError(400, "limit must be an integer from 1 to 25.")
      const result = await service.search(q, { ...(limit !== undefined ? { limit } : {}), ...(boolParam(url, "recheck") ? { recheck: true } : {}) })
      digikeySendJson(res, 200, result)
      return true
    }

    const partMatch = pathname.match(/^\/api\/digikey\/parts\/([^/]+)$/)
    const recheckMatch = pathname.match(/^\/api\/digikey\/parts\/([^/]+)\/recheck$/)
    if (recheckMatch) {
      if (req.method !== "POST") {
        digikeySendJson(res, 405, { error: "Method not allowed." })
        return true
      }
      const partNumber = validPartNumberParam(recheckMatch[1])
      await readJson(req, true)
      const result = await service.recheckProduct(partNumber)
      digikeySendJson(res, 200, result)
      return true
    }
    if (partMatch) {
      if (req.method !== "GET") {
        digikeySendJson(res, 405, { error: "Method not allowed." })
        return true
      }
      const partNumber = validPartNumberParam(partMatch[1])
      digikeySendJson(res, 200, await service.getProduct(partNumber, { recheck: boolParam(url, "recheck") }))
      return true
    }

    if (pathname === "/api/digikey/recheck") {
      if (req.method !== "POST") {
        digikeySendJson(res, 405, { error: "Method not allowed." })
        return true
      }
      const body = await readJson(req)
      if (!isObject(body)) throw new RouteError(400, "The request body must be an object.")
      const result = await service.recheckBatch({
        ...(body.repositoryPartIds !== undefined ? { repositoryPartIds: body.repositoryPartIds } : {}),
        ...(body.partNumbers !== undefined ? { partNumbers: body.partNumbers } : {}),
      })
      digikeySendJson(res, 200, result)
      return true
    }

    const datasheetMatch = pathname.match(/^\/api\/digikey\/datasheets\/([^/]+)$/)
    if (datasheetMatch) {
      await sendDigiKeyDatasheet(req, res, datasheetMatch[1], service)
      return true
    }

    digikeySendJson(res, 404, { error: "Not found." })
    return true
  } catch (error) {
    digikeySendError(res, error)
    return true
  }
}
