import { createHash } from "node:crypto"
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  DIGIKEY_PART_NUMBER_PATTERN,
  DIGIKEY_SHA256_PATTERN,
  normalizeDigiKeyQuery,
  type CachedDigiKeyProduct,
  type CachedDigiKeySearch,
  type DigiKeyDatasheetRef,
  type DigiKeyLinkErrorBody,
  type DigiKeyProductResponse,
  type DigiKeySearchResponse,
  type DigiKeyStatus,
} from "../../src/model/digikey"
import type { RepositoryPartEntry } from "../../src/model/partsRepository"
import type { PartsRepository } from "./repository"
import { normalizeDigiKeyProduct, normalizeDigiKeySearch } from "./digikeyNormalize"

export type DigiKeyErrorCode =
  | "not_configured"
  | "upstream_error"
  | "auth_error"
  | "rate_limited"
  | "invalid"
  | "not_found"
  | "ambiguous"
  | "unlinked"
  | "too_large"

export class DigiKeyError extends Error {
  readonly status: number
  readonly code: DigiKeyErrorCode
  readonly extra: { candidates?: DigiKeyLinkErrorBody["candidates"] }

  constructor(status: number, code: DigiKeyErrorCode, message: string, extra: { candidates?: DigiKeyLinkErrorBody["candidates"] } = {}) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

export type DigiKeyFetch = (input: string, init?: RequestInit) => Promise<Response>

export interface DigiKeyServiceOptions {
  dataDir: string
  clientId?: string
  clientSecret?: string
  fetch?: DigiKeyFetch
  now?: () => number
  apiBase?: string
  timeoutMs?: number
  datasheetTimeoutMs?: number
  repository?: PartsRepository
  log?: (message: string) => void
}

interface TokenEntry {
  accessToken: string
  tokenType: string
  expiresAt: number
}

interface TokenFile {
  version: 1
  accessToken: string
  tokenType: string
  expiresAt: number
}

interface AliasFile {
  version: 1
  aliases: Record<string, string>
}

export interface DigiKeyBatchRecheckItem {
  repositoryPartId?: string
  partNumber?: string
  status: "refreshed" | "failed" | "unlinked"
  product?: CachedDigiKeyProduct
  error?: string
  stale?: boolean
  warning?: string | null
}

export interface DigiKeyBatchRecheckResult {
  results: DigiKeyBatchRecheckItem[]
  refreshed: number
  failed: number
  unlinked: number
}

export interface DigiKeyDatasheetToolResult {
  partNumber: string
  mpn: string
  datasheet: {
    cachePath: string | null
    storagePath: string | null
    sha256: string | null
    bytes: number | null
    contentType: string | null
    sourceUrl: string | null
    apiUrl: string | null
    agentUrl: string | null
    status: DigiKeyDatasheetRef["status"]
  }
  page: number
  pageCount: number
  text: string
  truncated: boolean
}

export interface DigiKeyToolProduct {
  partNumber: string
  mpn: string
  manufacturer: string
  description: string
  package: string | null
  supplierDevicePackage: string | null
  footprint: string | null
  pinCount: number | null
  mountingType: string | null
  dimensions: CachedDigiKeyProduct["dimensions"]
  parameters: { name: string; value: string }[]
  stock: number | null
  priceBreaks: CachedDigiKeyProduct["priceBreaks"]
  currency: "USD"
  datasheet: {
    cachePath: string | null
    storagePath: string | null
    sha256: string | null
    bytes: number | null
    contentType: string | null
    sourceUrl: string | null
    apiUrl: string | null
    agentUrl: string | null
    status: DigiKeyDatasheetRef["status"]
  }
  fetchedAt: number
  checkedAt: number
  cached: boolean
  stale: boolean
  warning: string | null
}

const sha256Hex = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex")
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const MAX_DATASHEET_BYTES = 50 * 1024 * 1024

let tempCounter = 0

async function atomicWrite(file: string, data: Uint8Array | string, mode?: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.${++tempCounter}.tmp`
  try {
    await writeFile(temp, data, mode !== undefined ? { mode } : undefined)
    await rename(temp, file)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

function isDigiKeyHost(url: URL): boolean {
  const host = url.hostname.toLowerCase()
  return host === "digikey.com" || host.endsWith(".digikey.com")
}

function isPdfBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 5 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-"
}

const WRAPPER_QUERY_PARAMS = ["gotoUrl", "url", "redirect", "redirect_uri"]
const MAX_DATASHEET_WRAPPER_HOPS = 2

function decodeWrapperHint(value: string): string {
  return value
    .replace(/\\u0026/gi, "&")
    .replace(/\\u003d/gi, "=")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .trim()
}

function resolveWrapperUrl(candidate: string, baseUrl: string): URL | null {
  const trimmed = decodeWrapperHint(candidate).replace(/^['"]|['"]$/g, "")
  if (!trimmed || /^(?:javascript|mailto|data):/i.test(trimmed)) return null
  try {
    const resolved = new URL(trimmed, baseUrl)
    return resolved.protocol === "http:" || resolved.protocol === "https:" ? resolved : null
  } catch {
    return null
  }
}

function queryWrapperUrl(rawUrl: string): URL | null {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  for (const key of WRAPPER_QUERY_PARAMS) {
    const value = parsed.searchParams.get(key)?.trim()
    if (!value || !/^https?:\/\//i.test(value)) continue
    try {
      return new URL(value)
    } catch {
      // Try the next parameter or the HTML hints.
    }
  }
  return null
}

/** Resolve one wrapper hint from a non-PDF datasheet response, if it has one. */
function datasheetWrapperHint(rawUrl: string, html: string): URL | null {
  const fromQuery = queryWrapperUrl(rawUrl)
  if (fromQuery) return fromQuery
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0]
    if (!/http-equiv\s*=\s*["']?refresh/i.test(tag)) continue
    const contentMatch = /content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const content = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? ""
    const urlMatch = /url\s*=\s*["']?([^"';\s>]+)/i.exec(content)
    if (urlMatch) {
      const resolved = resolveWrapperUrl(urlMatch[1], rawUrl)
      if (resolved) return resolved
    }
  }
  const jsPatterns = [
    /\b(?:reqUrl|redirectUrl|targetUrl|nextUrl)\s*=\s*(['"`])([^'"`]+)\1/i,
    /\b(?:(?:window|document|top|self)\.)?location(?:\.href)?\s*=\s*(['"`])([^'"`]+)\1/i,
    /\b(?:(?:window|document|top|self)\.)?location\s*\.\s*(?:assign|replace)\s*\(\s*(['"`])([^'"`]+)\1/i,
  ]
  for (const pattern of jsPatterns) {
    const match = pattern.exec(html)
    if (!match) continue
    const resolved = resolveWrapperUrl(match[2], rawUrl)
    if (resolved) return resolved
  }
  for (const match of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>/gi)) {
    const href = decodeWrapperHint(match[1] ?? match[2] ?? match[3] ?? "")
    if (!/\.pdf(?:[?#]|$)/i.test(href) && !/application\/pdf/i.test(href)) continue
    const resolved = resolveWrapperUrl(href, rawUrl)
    if (resolved) return resolved
  }
  return null
}

export class DigiKeyService {
  readonly dataDir: string
  readonly cacheDir: string
  private readonly clientId: string
  private readonly clientSecret: string
  private readonly fetchImpl: DigiKeyFetch
  private readonly now: () => number
  private readonly apiBase: string
  private readonly timeoutMs: number
  private readonly datasheetTimeoutMs: number
  private readonly repository: PartsRepository | undefined
  private readonly log: (message: string) => void
  private token: TokenEntry | null = null
  private tokenLoaded = false
  private tokenPromise: Promise<TokenEntry> | null = null
  private readonly productPending = new Map<string, Promise<DigiKeyProductResponse>>()
  private readonly searchPending = new Map<string, Promise<DigiKeySearchResponse>>()
  private readonly corruptLogged = new Set<string>()
  private aliasQueue: Promise<unknown> = Promise.resolve()
  private lastError: string | null = null

  constructor(options: DigiKeyServiceOptions) {
    this.dataDir = options.dataDir
    this.cacheDir = path.join(options.dataDir, "digikey")
    // Credentials come from the process environment unless a caller injects them (tests).
    this.clientId = (options.clientId ?? process.env.DIGIKEY_CLIENT_ID ?? "").trim()
    this.clientSecret = (options.clientSecret ?? process.env.DIGIKEY_CLIENT_SECRET ?? "").trim()
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init))
    this.now = options.now ?? (() => Date.now())
    this.apiBase = (options.apiBase ?? "https://api.digikey.com").replace(/\/+$/, "")
    this.timeoutMs = options.timeoutMs ?? 15_000
    this.datasheetTimeoutMs = options.datasheetTimeoutMs ?? 30_000
    this.repository = options.repository
    this.log = options.log ?? ((message) => console.log(message))
  }

  get isConfigured(): boolean {
    return this.clientId !== "" && this.clientSecret !== ""
  }

  private get configured(): boolean {
    return this.isConfigured
  }

  private tokenFile(): string {
    return path.join(this.cacheDir, "token.json")
  }

  private aliasesFile(): string {
    return path.join(this.cacheDir, "aliases.json")
  }

  private partFile(partNumber: string): string {
    return path.join(this.cacheDir, "parts", `${sha256Hex(partNumber)}.json`)
  }

  private rawFile(partNumber: string): string {
    return path.join(this.cacheDir, "raw", `${sha256Hex(partNumber)}.json`)
  }

  private searchFile(normalizedQuery: string, limit: number): string {
    return path.join(this.cacheDir, "searches", `${sha256Hex(`${normalizedQuery}|${limit}`)}.json`)
  }

  private datasheetFile(sha256: string): string {
    return path.join(this.cacheDir, "datasheets", `${sha256}.pdf`)
  }

  private async readJson<T>(file: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(file, "utf8")) as T
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "ENOENT" && !this.corruptLogged.has(file)) {
        this.corruptLogged.add(file)
        this.log(`DigiKey cache file could not be read; treating it as a miss: ${path.basename(file)}`)
      }
      return null
    }
  }

  private async readCachedProduct(partNumber: string): Promise<CachedDigiKeyProduct | null> {
    const raw = await this.readJson<CachedDigiKeyProduct>(this.partFile(partNumber))
    if (!raw || raw.version !== 1 || raw.source !== "digikey" || typeof raw.partNumber !== "string") return null
    return raw
  }

  private async writeCachedProduct(product: CachedDigiKeyProduct): Promise<void> {
    await atomicWrite(this.partFile(product.partNumber), `${JSON.stringify(product, null, 2)}\n`)
  }

  private async readCachedSearch(normalizedQuery: string, limit: number): Promise<CachedDigiKeySearch | null> {
    const raw = await this.readJson<CachedDigiKeySearch>(this.searchFile(normalizedQuery, limit))
    if (!raw || raw.version !== 1 || !Array.isArray(raw.results)) return null
    return raw
  }

  private async writeCachedSearch(entry: CachedDigiKeySearch): Promise<void> {
    await atomicWrite(this.searchFile(entry.normalizedQuery, entry.limit), `${JSON.stringify(entry, null, 2)}\n`)
  }

  private async readAliases(): Promise<AliasFile> {
    const raw = await this.readJson<AliasFile>(this.aliasesFile())
    if (!raw || raw.version !== 1 || !isObject(raw.aliases)) return { version: 1, aliases: {} }
    const aliases: Record<string, string> = {}
    for (const [key, value] of Object.entries(raw.aliases)) {
      if (typeof value === "string" && value.trim()) aliases[key] = value
    }
    return { version: 1, aliases }
  }

  private setAlias(key: string, canonicalPartNumber: string): Promise<void> {
    const normalized = normalizeDigiKeyQuery(key)
    if (!normalized) return Promise.resolve()
    const run = this.aliasQueue.then(async () => {
      const file = await this.readAliases()
      if (file.aliases[normalized] === canonicalPartNumber) return
      file.aliases[normalized] = canonicalPartNumber
      await atomicWrite(this.aliasesFile(), `${JSON.stringify(file, null, 2)}\n`)
    })
    this.aliasQueue = run.catch(() => {})
    return run
  }

  private async readTokenDisk(): Promise<TokenEntry | null> {
    const raw = await this.readJson<TokenFile>(this.tokenFile())
    if (!raw || raw.version !== 1) return null
    if (typeof raw.accessToken !== "string" || !raw.accessToken) return null
    if (typeof raw.expiresAt !== "number" || !Number.isFinite(raw.expiresAt)) return null
    if (raw.expiresAt <= this.now() + 60_000) return null
    return { accessToken: raw.accessToken, tokenType: typeof raw.tokenType === "string" ? raw.tokenType : "Bearer", expiresAt: raw.expiresAt }
  }

  private async writeTokenDisk(entry: TokenEntry): Promise<void> {
    const body: TokenFile = { version: 1, accessToken: entry.accessToken, tokenType: entry.tokenType, expiresAt: entry.expiresAt }
    await atomicWrite(this.tokenFile(), `${JSON.stringify(body, null, 2)}\n`, 0o600)
  }

  private async invalidateToken(): Promise<void> {
    this.token = null
    this.tokenLoaded = false
    await unlink(this.tokenFile()).catch(() => {})
  }

  private async loadToken(): Promise<TokenEntry | null> {
    if (this.token && this.token.expiresAt > this.now()) return this.token
    if (!this.tokenLoaded) {
      this.tokenLoaded = true
      const disk = await this.readTokenDisk()
      if (disk && disk.expiresAt > this.now()) {
        this.token = disk
        return disk
      }
    }
    return null
  }

  private async ensureToken(): Promise<TokenEntry> {
    if (!this.configured) throw new DigiKeyError(503, "not_configured", "DigiKey isn't configured on this server.")
    const cached = await this.loadToken()
    if (cached) return cached
    if (this.tokenPromise) return this.tokenPromise
    const promise = this.fetchToken().finally(() => {
      if (this.tokenPromise === promise) this.tokenPromise = null
    })
    this.tokenPromise = promise
    return promise
  }

  private async fetchToken(): Promise<TokenEntry> {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.clientId,
      client_secret: this.clientSecret,
    }).toString()
    let response: Response
    try {
      response = await this.fetchImpl(`${this.apiBase}/v1/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      const message = "DigiKey's token request didn't answer."
      this.lastError = message
      throw new DigiKeyError(502, "upstream_error", message)
    }
    if (!response.ok) {
      const message =
        response.status === 429
          ? "DigiKey is rate limiting requests."
          : response.status === 400 || response.status === 401 || response.status === 403
            ? "DigiKey authentication failed."
            : `DigiKey's token request failed (HTTP ${response.status}).`
      this.lastError = message
      throw new DigiKeyError(response.status === 429 ? 429 : 502, response.status === 429 ? "rate_limited" : response.status === 400 || response.status === 401 || response.status === 403 ? "auth_error" : "upstream_error", message)
    }
    let bodyJson: unknown
    try {
      bodyJson = await response.json()
    } catch {
      const message = "DigiKey returned an invalid token response."
      this.lastError = message
      throw new DigiKeyError(502, "upstream_error", message)
    }
    const record = isObject(bodyJson) ? bodyJson : {}
    const accessToken = typeof record.access_token === "string" ? record.access_token : ""
    if (!accessToken) {
      const message = "DigiKey returned no access token."
      this.lastError = message
      throw new DigiKeyError(502, "upstream_error", message)
    }
    const expiresIn = typeof record.expires_in === "number" && Number.isFinite(record.expires_in) ? record.expires_in : 0
    const entry: TokenEntry = {
      accessToken,
      tokenType: typeof record.token_type === "string" && record.token_type ? record.token_type : "Bearer",
      expiresAt: this.now() + Math.max(0, expiresIn - 60) * 1000,
    }
    this.token = entry
    this.tokenLoaded = true
    try {
      await this.writeTokenDisk(entry)
    } catch (error) {
      this.log(`DigiKey token cache write failed: ${messageOf(error)}`)
    }
    return entry
  }

  private async apiRequest<T>(endpoint: string, init: RequestInit, retry = true): Promise<T> {
    const token = await this.ensureToken()
    let response: Response
    try {
      response = await this.fetchImpl(`${this.apiBase}${endpoint}`, {
        ...init,
        headers: {
          authorization: `${token.tokenType} ${token.accessToken}`,
          "x-digikey-client-id": this.clientId,
          "content-type": "application/json",
          accept: "application/json",
          "x-digikey-locale-site": "US",
          "x-digikey-locale-language": "en",
          "x-digikey-locale-currency": "USD",
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch {
      const message = "DigiKey didn't answer."
      this.lastError = message
      throw new DigiKeyError(502, "upstream_error", message)
    }
    if (response.status === 401) {
      if (retry) {
        await this.invalidateToken()
        return this.apiRequest<T>(endpoint, init, false)
      }
      const message = "DigiKey authentication failed."
      this.lastError = message
      throw new DigiKeyError(502, "auth_error", message)
    }
    if (response.status === 429) {
      const retryAfter = response.headers.get("retry-after")
      const message = retryAfter ? `DigiKey is rate limiting requests (retry after ${retryAfter}).` : "DigiKey is rate limiting requests."
      this.lastError = message
      throw new DigiKeyError(429, "rate_limited", message)
    }
    if (!response.ok) {
      const message = `DigiKey request failed (HTTP ${response.status}).`
      this.lastError = message
      throw new DigiKeyError(502, "upstream_error", message)
    }
    try {
      return (await response.json()) as T
    } catch {
      const message = "DigiKey returned an invalid response."
      this.lastError = message
      throw new DigiKeyError(502, "upstream_error", message)
    }
  }

  /** Read-only service status; never returns a token or a credential. */
  async status(): Promise<DigiKeyStatus> {
    const counts = await this.cacheCounts()
    let tokenCached = false
    let tokenExpiresAt: number | null = null
    if (this.token && this.token.expiresAt > this.now()) {
      tokenCached = true
      tokenExpiresAt = this.token.expiresAt
    } else if (!this.tokenLoaded) {
      const disk = await this.readTokenDisk()
      if (disk) {
        tokenCached = true
        tokenExpiresAt = disk.expiresAt
      }
    }
    return {
      configured: this.configured,
      tokenCached,
      tokenExpiresAt,
      partCacheCount: counts.parts,
      searchCacheCount: counts.searches,
      datasheetCacheCount: counts.datasheets,
      lastError: this.lastError,
    }
  }

  private async cacheCounts(): Promise<{ parts: number; searches: number; datasheets: number }> {
    const count = async (dir: string, pattern: RegExp) => {
      try {
        const names = await readdir(path.join(this.cacheDir, dir))
        return names.filter((name) => pattern.test(name)).length
      } catch {
        return 0
      }
    }
    const [parts, searches, datasheets] = await Promise.all([
      count("parts", /^[a-f0-9]{64}\.json$/),
      count("searches", /^[a-f0-9]{64}\.json$/),
      count("datasheets", /^[a-f0-9]{64}\.pdf$/),
    ])
    return { parts, searches, datasheets }
  }

  search(query: string, options: { limit?: number; recheck?: boolean } = {}): Promise<DigiKeySearchResponse> {
    if (typeof query !== "string") throw new DigiKeyError(400, "invalid", "q must be a string.")
    const trimmed = query.trim()
    if (!trimmed || trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
      throw new DigiKeyError(400, "invalid", "q must be 1 to 200 characters with no control characters.")
    }
    const limitInput = options.limit ?? 10
    if (typeof limitInput !== "number" || !Number.isInteger(limitInput) || limitInput < 1 || limitInput > 25) {
      throw new DigiKeyError(400, "invalid", "limit must be an integer from 1 to 25.")
    }
    const normalizedQuery = normalizeDigiKeyQuery(trimmed)
    const key = `${normalizedQuery}|${limitInput}`
    const existing = this.searchPending.get(key)
    if (existing) return existing
    const promise = this.runSearch(trimmed, normalizedQuery, limitInput, !!options.recheck).finally(() => {
      if (this.searchPending.get(key) === promise) this.searchPending.delete(key)
    })
    this.searchPending.set(key, promise)
    return promise
  }

  private async runSearch(query: string, normalizedQuery: string, limit: number, recheck: boolean): Promise<DigiKeySearchResponse> {
    const cache = await this.readCachedSearch(normalizedQuery, limit)
    if (!recheck && cache) {
      return {
        query,
        normalizedQuery,
        results: cache.results,
        cached: true,
        fetchedAt: cache.fetchedAt,
        stale: !!cache.lastError,
        warning: cache.lastError,
      }
    }
    if (!this.configured) {
      const message = "DigiKey isn't configured on this server."
      if (cache) {
        const stale: CachedDigiKeySearch = { ...cache, checkedAt: this.now(), lastError: message }
        await this.writeCachedSearch(stale)
        return { query, normalizedQuery, results: cache.results, cached: true, fetchedAt: cache.fetchedAt, stale: true, warning: message }
      }
      this.lastError = message
      throw new DigiKeyError(503, "not_configured", message)
    }
    try {
      const raw = await this.apiRequest<unknown>("/products/v4/search/keyword", {
        method: "POST",
        body: JSON.stringify({ Keywords: query, RecordCount: limit, RecordStartPosition: 1 }),
      })
      const now = this.now()
      const results = normalizeDigiKeySearch(raw, query, normalizedQuery, limit, now)
      const entry: CachedDigiKeySearch = {
        version: 1,
        query,
        normalizedQuery,
        limit,
        fetchedAt: now,
        checkedAt: now,
        lastError: null,
        results,
      }
      await this.writeCachedSearch(entry)
      this.lastError = null
      return { query, normalizedQuery, results, cached: false, fetchedAt: now, stale: false, warning: null }
    } catch (error) {
      if (error instanceof DigiKeyError && error.code === "not_configured") throw error
      const message = error instanceof DigiKeyError ? error.message : messageOf(error)
      if (cache) {
        const stale: CachedDigiKeySearch = { ...cache, checkedAt: this.now(), lastError: message }
        await this.writeCachedSearch(stale)
        return { query, normalizedQuery, results: cache.results, cached: true, fetchedAt: cache.fetchedAt, stale: true, warning: message }
      }
      throw error instanceof DigiKeyError ? error : new DigiKeyError(502, "upstream_error", message)
    }
  }

  getProduct(partNumber: string, options: { recheck?: boolean } = {}): Promise<DigiKeyProductResponse> {
    if (typeof partNumber !== "string" || !DIGIKEY_PART_NUMBER_PATTERN.test(partNumber.trim())) {
      throw new DigiKeyError(400, "invalid", "That isn't a valid DigiKey part number.")
    }
    const canonical = partNumber.trim()
    const existing = this.productPending.get(canonical)
    if (existing) return existing
    const promise = this.runProduct(canonical, !!options.recheck).finally(() => {
      if (this.productPending.get(canonical) === promise) this.productPending.delete(canonical)
    })
    this.productPending.set(canonical, promise)
    return promise
  }

  private async runProduct(partNumber: string, recheck: boolean): Promise<DigiKeyProductResponse> {
    const cache = await this.readCachedProduct(partNumber)
    if (!recheck && cache) {
      return { product: cache, cached: true, stale: !!cache.lastError, warning: cache.lastError }
    }
    if (!this.configured) {
      const message = "DigiKey isn't configured on this server."
      if (cache) {
        const stale: CachedDigiKeyProduct = { ...cache, checkedAt: this.now(), lastError: message }
        await this.writeCachedProduct(stale)
        return { product: stale, cached: true, stale: true, warning: message }
      }
      this.lastError = message
      throw new DigiKeyError(503, "not_configured", message)
    }
    try {
      const raw = await this.apiRequest<unknown>(`/products/v4/search/${encodeURIComponent(partNumber)}/productdetails`, { method: "GET" })
      const now = this.now()
      const product = normalizeDigiKeyProduct(raw, { requestedPartNumber: partNumber, fallbackPartNumber: partNumber, now })
      if (!product.partNumber) product.partNumber = partNumber
      product.datasheet = await this.fetchDatasheet(product, cache?.datasheet ?? null, recheck || !cache, now)
      product.checkedAt = now
      product.lastError = null
      await atomicWrite(this.rawFile(product.partNumber), `${JSON.stringify(raw, null, 2)}\n`)
      await this.writeCachedProduct(product)
      await this.setAlias(product.partNumber, product.partNumber)
      if (product.mpn) await this.setAlias(product.mpn, product.partNumber)
      this.lastError = null
      return { product, cached: false, stale: false, warning: null }
    } catch (error) {
      if (error instanceof DigiKeyError && error.code === "not_configured") throw error
      const message = error instanceof DigiKeyError ? error.message : messageOf(error)
      const previous = cache ?? (await this.readCachedProduct(partNumber))
      if (previous) {
        const stale: CachedDigiKeyProduct = { ...previous, checkedAt: this.now(), lastError: message }
        await this.writeCachedProduct(stale)
        return { product: stale, cached: true, stale: true, warning: message }
      }
      throw error instanceof DigiKeyError ? error : new DigiKeyError(502, "upstream_error", message)
    }
  }

  private async datasheetFileValid(sha256: string): Promise<boolean> {
    if (!DIGIKEY_SHA256_PATTERN.test(sha256)) return false
    try {
      const bytes = await readFile(this.datasheetFile(sha256))
      return sha256Hex(bytes) === sha256
    } catch {
      return false
    }
  }

  private async fetchDatasheet(product: CachedDigiKeyProduct, previous: DigiKeyDatasheetRef | null, explicit: boolean, now: number): Promise<DigiKeyDatasheetRef> {
    const url = product.media?.datasheetUrl ?? null
    if (!url) {
      return { sourceUrl: null, sha256: null, bytes: null, contentType: null, fileName: null, cachePath: null, fetchedAt: null, status: "missing" }
    }
    const previousValid = !!previous && !!previous.sha256 && previous.sourceUrl === url && (await this.datasheetFileValid(previous.sha256))
    if (!explicit && previousValid && previous) {
      const valid = await this.datasheetFileValid(previous.sha256!)
      if (valid) return { ...previous, status: "cached" }
    }
    const conditionalHeaders: Record<string, string> = {}
    if (previous && previous.sourceUrl === url && previousValid) {
      if (previous.etag) conditionalHeaders["if-none-match"] = previous.etag
      if (previous.lastModified) conditionalHeaders["if-modified-since"] = previous.lastModified
    }
    try {
      const target = new URL(url)
      let currentUrl = url
      let finalResponse: Response | null = null
      let buffer: Buffer | null = null
      let contentType: string | null = null
      for (let hop = 0; hop <= MAX_DATASHEET_WRAPPER_HOPS; hop++) {
        const headers: Record<string, string> = { accept: "application/pdf,*/*", ...(hop === 0 ? conditionalHeaders : {}) }
        const targetUrl = new URL(currentUrl)
        if (isDigiKeyHost(targetUrl) && this.configured) {
          try {
            const token = await this.ensureToken()
            headers.authorization = `${token.tokenType} ${token.accessToken}`
          } catch {
            // A missing token leaves the public datasheet request unauthenticated.
          }
        }
        const response = await this.fetchImpl(currentUrl, { method: "GET", headers, signal: AbortSignal.timeout(this.datasheetTimeoutMs) })
        if (response.status === 304 && previous && previousValid) {
          const contentType = response.headers.get("content-type") ?? previous.contentType ?? "application/pdf"
          return {
            ...previous,
            contentType,
            etag: response.headers.get("etag") ?? previous.etag ?? null,
            lastModified: response.headers.get("last-modified") ?? previous.lastModified ?? null,
            fetchedAt: now,
            status: "cached",
            error: undefined,
          }
        }
        if (response.status !== 200) throw new Error(`Datasheet download failed (HTTP ${response.status}).`)
        const length = Number(response.headers.get("content-length"))
        if (Number.isFinite(length) && length > MAX_DATASHEET_BYTES) throw new Error("Datasheet is larger than 50 MB.")
        const bytes = Buffer.from(await response.arrayBuffer())
        if (bytes.byteLength > MAX_DATASHEET_BYTES) throw new Error("Datasheet is larger than 50 MB.")
        const type = response.headers.get("content-type")
        if (isPdfBytes(bytes) || (type ?? "").toLowerCase().includes("application/pdf")) {
          finalResponse = response
          buffer = bytes
          contentType = type
          break
        }
        if (hop === MAX_DATASHEET_WRAPPER_HOPS) throw new Error("Datasheet download wasn't a PDF.")
        const hint = datasheetWrapperHint(response.url || currentUrl, bytes.toString("utf8"))
        if (!hint) throw new Error("Datasheet download wasn't a PDF.")
        currentUrl = hint.toString()
      }
      if (!finalResponse || !buffer) throw new Error("Datasheet download wasn't a PDF.")
      const sha256 = sha256Hex(buffer)
      if (!(await this.datasheetFileValid(sha256))) await atomicWrite(this.datasheetFile(sha256), buffer)
      const urlName = decodeURIComponent(target.pathname.split("/").filter(Boolean).pop() ?? "").trim()
      const fileName = urlName && /\.pdf$/i.test(urlName) ? urlName.slice(0, 120) : `${product.partNumber.replace(/[^A-Za-z0-9._+-]/g, "_")}-datasheet.pdf`
      return {
        sourceUrl: url,
        sha256,
        bytes: buffer.byteLength,
        contentType: contentType ?? "application/pdf",
        fileName,
        cachePath: `digikey/datasheets/${sha256}.pdf`,
        fetchedAt: now,
        etag: finalResponse.headers.get("etag"),
        lastModified: finalResponse.headers.get("last-modified"),
        status: "cached",
      }
    } catch (error) {
      const message = messageOf(error)
      if (previous && previousValid && previous.sha256) {
        return { ...previous, status: "failed", error: message, sourceUrl: previous.sourceUrl ?? url }
      }
      return {
        sourceUrl: url,
        sha256: null,
        bytes: null,
        contentType: null,
        fileName: null,
        cachePath: null,
        fetchedAt: null,
        status: "failed",
        error: message,
      }
    }
  }

  async recheckProduct(partNumber: string): Promise<DigiKeyProductResponse> {
    return this.getProduct(partNumber, { recheck: true })
  }

  async recheckBatch(input: { repositoryPartIds?: unknown; partNumbers?: unknown }): Promise<DigiKeyBatchRecheckResult> {
    const idsRaw = input.repositoryPartIds === undefined ? [] : input.repositoryPartIds
    const numbersRaw = input.partNumbers === undefined ? [] : input.partNumbers
    if (!Array.isArray(idsRaw) || !Array.isArray(numbersRaw)) throw new DigiKeyError(400, "invalid", "repositoryPartIds and partNumbers must be lists.")
    if (idsRaw.length > 100 || numbersRaw.length > 100) throw new DigiKeyError(400, "invalid", "At most 100 parts can be rechecked per request.")
    const ids: string[] = []
    for (const raw of idsRaw) {
      if (typeof raw !== "string" || !raw.trim()) throw new DigiKeyError(400, "invalid", "repositoryPartIds must be a list of part ids.")
      ids.push(raw.trim())
    }
    const numbers: string[] = []
    for (const raw of numbersRaw) {
      if (typeof raw !== "string" || !DIGIKEY_PART_NUMBER_PATTERN.test(raw.trim())) throw new DigiKeyError(400, "invalid", "partNumbers must be a list of DigiKey part numbers.")
      numbers.push(raw.trim())
    }
    const repoLinks = new Map<string, string>()
    const uniquePartNumbers = new Set<string>()
    for (const id of ids) {
      const entry = this.repository?.get(id)
      const partNumber = entry?.digikey?.partNumber
      if (!partNumber) continue
      repoLinks.set(id, partNumber)
      uniquePartNumbers.add(partNumber)
    }
    for (const pn of numbers) uniquePartNumbers.add(pn)
    if (uniquePartNumbers.size > 100) throw new DigiKeyError(400, "invalid", "At most 100 parts can be rechecked per request.")

    const outcomes = new Map<string, { ok: true; product: CachedDigiKeyProduct; stale: boolean; warning: string | null } | { ok: false; error: string; stale: boolean }>()
    const list = [...uniquePartNumbers]
    let cursor = 0
    const worker = async () => {
      for (;;) {
        const index = cursor++
        if (index >= list.length) return
        const pn = list[index]
        try {
          const response = await this.getProduct(pn, { recheck: true })
          outcomes.set(pn, { ok: true, product: response.product, stale: response.stale, warning: response.warning })
        } catch (error) {
          outcomes.set(pn, {
            ok: false,
            error: error instanceof DigiKeyError ? error.message : messageOf(error),
            stale: (await this.readCachedProduct(pn)) !== null,
          })
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(2, list.length) }, () => worker()))

    const now = this.now()
    const results: DigiKeyBatchRecheckItem[] = []
    for (const id of ids) {
      const pn = repoLinks.get(id)
      if (!pn) {
        results.push({ repositoryPartId: id, status: "unlinked" })
        continue
      }
      const entry = this.repository?.get(id)
      const itemOutcome = outcomes.get(pn)
      if (entry && entry.digikey && this.repository) {
        const link = entry.digikey
        const nextLink =
          itemOutcome?.ok
            ? {
                ...link,
                mpn: itemOutcome.product.mpn || link.mpn,
                ...(itemOutcome.product.manufacturer ? { manufacturer: itemOutcome.product.manufacturer } : {}),
                recheckedAt: now,
                ...(itemOutcome.product.datasheet.sha256 ? { datasheetSha256: itemOutcome.product.datasheet.sha256 } : { datasheetSha256: undefined }),
                lastError: itemOutcome.stale ? itemOutcome.warning : null,
              }
            : { ...link, recheckedAt: now, lastError: itemOutcome?.error ?? "DigiKey recheck failed." }
        if (nextLink.datasheetSha256 === undefined) delete nextLink.datasheetSha256
        try {
          await this.repository.save({ ...entry, digikey: nextLink }, entry.id)
        } catch (error) {
          this.log(`Couldn't update DigiKey link on repository part ${id}: ${messageOf(error)}`)
        }
      }
      if (!itemOutcome) {
        results.push({ repositoryPartId: id, partNumber: pn, status: "failed", error: "DigiKey recheck failed.", stale: false })
      } else if (itemOutcome.ok) {
        results.push({ repositoryPartId: id, partNumber: itemOutcome.product.partNumber, status: "refreshed", product: itemOutcome.product, stale: itemOutcome.stale, warning: itemOutcome.warning })
      } else {
        results.push({ repositoryPartId: id, partNumber: pn, status: "failed", error: itemOutcome.error, stale: itemOutcome.stale })
      }
    }
    const coveredByRepository = new Set(repoLinks.values())
    for (const pn of numbers) {
      if (coveredByRepository.has(pn)) continue
      const outcome = outcomes.get(pn)
      if (!outcome) {
        results.push({ partNumber: pn, status: "failed", error: "DigiKey recheck failed.", stale: false })
      } else if (outcome.ok) {
        results.push({ partNumber: outcome.product.partNumber, status: "refreshed", product: outcome.product, stale: outcome.stale, warning: outcome.warning })
      } else {
        results.push({ partNumber: pn, status: "failed", error: outcome.error, stale: outcome.stale })
      }
    }
    const refreshed = results.filter((r) => r.status === "refreshed").length
    const failed = results.filter((r) => r.status === "failed").length
    const unlinked = results.filter((r) => r.status === "unlinked").length
    return { results, refreshed, failed, unlinked }
  }

  async resolveByQuery(query: string, options: { recheck?: boolean } = {}): Promise<{ product: CachedDigiKeyProduct; cached: boolean; canonical: string }> {
    const trimmed = query.trim()
    if (!trimmed || trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
      throw new DigiKeyError(400, "invalid", "query or partNumber is required.")
    }
    const aliases = await this.readAliases()
    const normalized = normalizeDigiKeyQuery(trimmed)
    const aliased = aliases.aliases[normalized]
    if (aliased) {
      const response = await this.getProduct(aliased, { recheck: options.recheck === true })
      return { product: response.product, cached: response.cached, canonical: response.product.partNumber }
    }
    if (DIGIKEY_PART_NUMBER_PATTERN.test(trimmed)) {
      const cached = await this.readCachedProduct(trimmed)
      if (cached) {
        if (!options.recheck) return { product: cached, cached: true, canonical: cached.partNumber }
        const response = await this.getProduct(trimmed, { recheck: true })
        return { product: response.product, cached: response.cached, canonical: response.product.partNumber }
      }
    }
    const search = await this.search(trimmed, { limit: 25 })
    let match = search.results.find((r) => r.partNumber.toLowerCase() === trimmed.toLowerCase())
    if (!match) {
      const mpnMatches = search.results.filter((r) => r.mpn.toLowerCase() === trimmed.toLowerCase())
      if (mpnMatches.length > 1) {
        throw new DigiKeyError(409, "ambiguous", "Multiple DigiKey parts match this query.", {
          candidates: mpnMatches.map((r) => ({ partNumber: r.partNumber, mpn: r.mpn, package: r.package, stock: r.stock })),
        })
      }
      match = mpnMatches[0]
    }
    if (!match) {
      if (DIGIKEY_PART_NUMBER_PATTERN.test(trimmed)) {
        try {
          const response = await this.getProduct(trimmed, { recheck: options.recheck })
          return { product: response.product, cached: response.cached, canonical: response.product.partNumber }
        } catch (error) {
          if (!(error instanceof DigiKeyError) || error.code === "upstream_error" || error.code === "not_configured") throw error
        }
      }
      throw new DigiKeyError(404, "not_found", "No DigiKey part matched that query.")
    }
    const response = await this.getProduct(match.partNumber, { recheck: options.recheck })
    return { product: response.product, cached: response.cached, canonical: response.product.partNumber }
  }

  async linkRepositoryPart(
    id: string,
    body: { query?: unknown; partNumber?: unknown; recheck?: unknown },
  ): Promise<{ entry: RepositoryPartEntry; product: CachedDigiKeyProduct; created: boolean; cached: boolean }> {
    const repository = this.repository
    if (!repository) throw new DigiKeyError(503, "upstream_error", "The parts repository is not available on this server.")
    const entry = repository.get(id)
    if (!entry) throw new DigiKeyError(404, "not_found", "Repository part not found.")
    const partNumber = typeof body.partNumber === "string" && body.partNumber.trim() ? body.partNumber.trim() : null
    const query = typeof body.query === "string" ? body.query.trim() : ""
    if (!partNumber && !query) throw new DigiKeyError(400, "invalid", "query or partNumber is required.")
    if (body.partNumber !== undefined && body.partNumber !== null && typeof body.partNumber !== "string") throw new DigiKeyError(400, "invalid", "partNumber must be a string.")
    if (partNumber && !DIGIKEY_PART_NUMBER_PATTERN.test(partNumber)) throw new DigiKeyError(400, "invalid", "That isn't a valid DigiKey part number.")
    if (body.recheck !== undefined && typeof body.recheck !== "boolean") throw new DigiKeyError(400, "invalid", "recheck must be a boolean.")
    const recheck = body.recheck === true
    let resolved: { product: CachedDigiKeyProduct; cached: boolean; canonical: string }
    if (partNumber) {
      const response = await this.getProduct(partNumber, { recheck })
      resolved = { product: response.product, cached: response.cached, canonical: response.product.partNumber }
    } else {
      resolved = await this.resolveByQuery(query, { recheck })
    }
    const product = resolved.product
    const canonical = product.partNumber
    if (!canonical) throw new DigiKeyError(502, "upstream_error", "DigiKey returned no part number.")
    if (query) await this.setAlias(query, canonical)
    if (product.mpn) await this.setAlias(product.mpn, canonical)
    const created = !entry.digikey
    const now = this.now()
    const link = {
      partNumber: canonical,
      mpn: product.mpn,
      ...(product.manufacturer ? { manufacturer: product.manufacturer } : {}),
      query: partNumber ?? query,
      linkedAt: entry.digikey?.linkedAt ?? now,
      recheckedAt: now,
      ...(product.datasheet.sha256 ? { datasheetSha256: product.datasheet.sha256 } : {}),
      lastError: null,
    }
    const saved = await repository.save({ ...entry, digikey: link }, entry.id)
    return { entry: saved, product, created, cached: resolved.cached }
  }

  async recheckRepositoryPart(id: string): Promise<{ entry: RepositoryPartEntry; product: CachedDigiKeyProduct; stale: boolean; warning: string | null }> {
    const repository = this.repository
    if (!repository) throw new DigiKeyError(503, "upstream_error", "The parts repository is not available on this server.")
    const entry = repository.get(id)
    if (!entry) throw new DigiKeyError(404, "not_found", "Repository part not found.")
    if (!entry.digikey) throw new DigiKeyError(409, "unlinked", "Part has no DigiKey link.")
    const link = entry.digikey
    const now = this.now()
    try {
      const response = await this.getProduct(link.partNumber, { recheck: true })
      const product = response.product
      const nextLink = {
        ...link,
        partNumber: product.partNumber || link.partNumber,
        mpn: product.mpn || link.mpn,
        ...(product.manufacturer ? { manufacturer: product.manufacturer } : {}),
        recheckedAt: now,
        ...(product.datasheet.sha256 ? { datasheetSha256: product.datasheet.sha256 } : {}),
        lastError: response.stale ? response.warning : null,
      }
      if (!product.datasheet.sha256) delete nextLink.datasheetSha256
      const saved = await repository.save({ ...entry, digikey: nextLink }, entry.id)
      return { entry: saved, product, stale: response.stale, warning: response.warning }
    } catch (error) {
      const message = error instanceof DigiKeyError ? error.message : messageOf(error)
      const nextLink = { ...link, recheckedAt: now, lastError: message }
      await repository.save({ ...entry, digikey: nextLink }, entry.id).catch(() => {})
      throw error
    }
  }

  async unlinkRepositoryPart(id: string): Promise<{ entry: RepositoryPartEntry }> {
    const repository = this.repository
    if (!repository) throw new DigiKeyError(503, "upstream_error", "The parts repository is not available on this server.")
    const entry = repository.get(id)
    if (!entry) throw new DigiKeyError(404, "not_found", "Repository part not found.")
    if (!entry.digikey) return { entry }
    const { digikey: _digikey, ...rest } = entry
    const saved = await repository.save(rest, entry.id)
    return { entry: saved }
  }

  async getDatasheetBytes(sha256: string): Promise<Buffer | null> {
    if (!DIGIKEY_SHA256_PATTERN.test(sha256)) throw new DigiKeyError(400, "invalid", "A datasheet id is the lowercase hex SHA-256 of its bytes.")
    try {
      const bytes = await readFile(this.datasheetFile(sha256))
      if (sha256Hex(bytes) !== sha256) return null
      return bytes
    } catch {
      return null
    }
  }

  async datasheetFileName(sha256: string): Promise<string> {
    let name = "datasheet"
    try {
      const dir = path.join(this.cacheDir, "parts")
      const files = await readdir(dir)
      for (const file of files) {
        if (!/^[a-f0-9]{64}\.json$/.test(file)) continue
        const raw = await this.readJson<CachedDigiKeyProduct>(path.join(dir, file))
        if (raw?.datasheet?.sha256 === sha256) {
          name = raw.mpn || raw.partNumber || name
          break
        }
      }
    } catch {
      // Fall back to a generic filename.
    }
    const safe = name.replace(/[^A-Za-z0-9._+-]/g, "_").slice(0, 80) || "datasheet"
    return `${safe}-datasheet.pdf`
  }

  datasheetUrls(sha256: string | null, agentBasePath?: string): { apiUrl: string | null; agentUrl: string | null; storagePath: string | null } {
    if (!sha256) return { apiUrl: null, agentUrl: null, storagePath: null }
    const apiUrl = `/api/digikey/datasheets/${sha256}.pdf`
    return {
      apiUrl,
      agentUrl: agentBasePath ? `${agentBasePath}/digikey/datasheets/${sha256}.pdf` : apiUrl,
      storagePath: path.join(this.dataDir, "digikey", "datasheets", `${sha256}.pdf`),
    }
  }

  productToolResult(response: DigiKeyProductResponse, agentBasePath?: string): DigiKeyToolProduct {
    const product = response.product
    const ref = product.datasheet
    const urls = this.datasheetUrls(ref.sha256, agentBasePath)
    return {
      partNumber: product.partNumber,
      mpn: product.mpn,
      manufacturer: product.manufacturer,
      description: product.description,
      package: product.package,
      supplierDevicePackage: product.supplierDevicePackage,
      footprint: product.footprint,
      pinCount: product.pinCount,
      mountingType: product.mountingType,
      dimensions: product.dimensions,
      parameters: product.parameters,
      stock: product.stock,
      priceBreaks: product.priceBreaks,
      currency: product.currency,
      datasheet: {
        cachePath: ref.cachePath,
        storagePath: ref.cachePath ? path.join(this.dataDir, ref.cachePath) : urls.storagePath,
        sha256: ref.sha256,
        bytes: ref.bytes,
        contentType: ref.contentType,
        sourceUrl: ref.sourceUrl,
        apiUrl: urls.apiUrl,
        agentUrl: urls.agentUrl,
        status: ref.status,
      },
      fetchedAt: product.fetchedAt,
      checkedAt: product.checkedAt,
      cached: response.cached,
      stale: response.stale,
      warning: response.warning,
    }
  }

  async resolveForTool(input: {
    partNumber?: unknown
    mpn?: unknown
    repositoryPartId?: unknown
    recheck?: unknown
  }): Promise<{ response: DigiKeyProductResponse; entry?: RepositoryPartEntry }> {
    const recheck = input.recheck === true
    const partNumber = typeof input.partNumber === "string" && input.partNumber.trim() ? input.partNumber.trim() : null
    const mpn = typeof input.mpn === "string" && input.mpn.trim() ? input.mpn.trim() : null
    const repositoryPartId = typeof input.repositoryPartId === "string" && input.repositoryPartId.trim() ? input.repositoryPartId.trim() : null
    if (!partNumber && !mpn && !repositoryPartId) throw new DigiKeyError(400, "invalid", "Give partNumber, mpn or repositoryPartId.")
    if (repositoryPartId) {
      const entry = this.repository?.get(repositoryPartId)
      if (!entry) throw new DigiKeyError(404, "not_found", "Repository part not found.")
      if (!entry.digikey) throw new DigiKeyError(409, "unlinked", `Repository part ${repositoryPartId} has no DigiKey link.`)
      const response = await this.getProduct(entry.digikey.partNumber, { recheck })
      return { response, entry }
    }
    if (partNumber) return { response: await this.getProduct(partNumber, { recheck }) }
    if (!mpn) throw new DigiKeyError(400, "invalid", "Give partNumber, mpn or repositoryPartId.")
    const aliases = await this.readAliases()
    const aliased = aliases.aliases[normalizeDigiKeyQuery(mpn)]
    if (aliased) return { response: await this.getProduct(aliased, { recheck }) }
    const search = await this.search(mpn, { limit: 25 })
    const matches = search.results.filter((r) => r.mpn.toLowerCase() === mpn.toLowerCase())
    if (matches.length > 1) {
      throw new DigiKeyError(409, "ambiguous", "Multiple DigiKey parts match this MPN.", {
        candidates: matches.map((r) => ({ partNumber: r.partNumber, mpn: r.mpn, package: r.package, stock: r.stock })),
      })
    }
    if (!matches.length) throw new DigiKeyError(404, "not_found", "No DigiKey part matched that MPN.")
    return { response: await this.getProduct(matches[0].partNumber, { recheck }) }
  }

  async readDatasheet(
    input: { partNumber?: unknown; mpn?: unknown; repositoryPartId?: unknown; page?: unknown; maxChars?: unknown },
    options: { agentBasePath?: string } = {},
  ): Promise<DigiKeyDatasheetToolResult> {
    const pageInput = input.page === undefined ? 1 : input.page
    if (typeof pageInput !== "number" || !Number.isInteger(pageInput) || pageInput < 1) throw new DigiKeyError(400, "invalid", "page must be a positive integer.")
    const maxInput = input.maxChars === undefined ? 8000 : input.maxChars
    if (typeof maxInput !== "number" || !Number.isInteger(maxInput) || maxInput < 500 || maxInput > 20000) {
      throw new DigiKeyError(400, "invalid", "maxChars must be an integer from 500 to 20000.")
    }
    const { response } = await this.resolveForTool({ partNumber: input.partNumber, mpn: input.mpn, repositoryPartId: input.repositoryPartId, recheck: false })
    const product = response.product
    const ref = product.datasheet
    const urls = this.datasheetUrls(ref.sha256, options.agentBasePath)
    const base = {
      partNumber: product.partNumber,
      mpn: product.mpn,
      datasheet: {
        cachePath: ref.cachePath,
        storagePath: ref.cachePath ? path.join(this.dataDir, ref.cachePath) : null,
        sha256: ref.sha256,
        bytes: ref.bytes,
        contentType: ref.contentType,
        sourceUrl: ref.sourceUrl,
        apiUrl: urls.apiUrl,
        agentUrl: urls.agentUrl,
        status: ref.status,
      },
    }
    if (!ref.sourceUrl && ref.status === "missing") {
      throw new DigiKeyError(404, "not_found", `DigiKey has no datasheet link for ${product.partNumber}.`)
    }
    const sha = ref.sha256
    const bytes = sha ? await this.getDatasheetBytes(sha) : null
    if (!sha || !bytes) {
      throw new DigiKeyError(404, "not_found", `No cached datasheet PDF for ${product.partNumber}; call get_digikey_part or recheck first.`)
    }
    const { extractText } = await import("unpdf")
    let totalPages = 0
    let pages: string[] = []
    try {
      const extracted = await extractText(new Uint8Array(bytes), { mergePages: false })
      totalPages = extracted.totalPages
      pages = extracted.text
    } catch (error) {
      throw new DigiKeyError(502, "upstream_error", `Couldn't read the cached datasheet PDF (${messageOf(error)}).`)
    }
    if (pageInput > totalPages && totalPages > 0) {
      throw new DigiKeyError(400, "invalid", `Page ${pageInput} is past the end of the datasheet (${totalPages} pages).`)
    }
    const pageText = pages[pageInput - 1] ?? ""
    const text = pageText.slice(0, maxInput)
    return {
      ...base,
      page: pageInput,
      pageCount: totalPages,
      text,
      truncated: pageText.length > maxInput,
    }
  }
}
