import { createHash } from "node:crypto"
import path from "node:path"
import {
  DIGIKEY_PART_NUMBER_PATTERN,
  DIGIKEY_SHA256_PATTERN,
  isDigiKeyMpnMatch,
  normalizeDigiKeyMpn,
  normalizeDigiKeyQuery,
  type CachedDigiKeyProduct,
  type CachedDigiKeySearch,
  type CachedDigiKeySearchResult,
  type DigiKeyDatasheetRef,
  type DigiKeyLinkErrorBody,
  type DigiKeyProductResponse,
  type DigiKeySearchResponse,
  type DigiKeyStatus,
} from "../../src/model/digikey"
import { parseRepositoryEntry, type RepositoryPartEntry } from "../../src/model/partsRepository"
import type { Project } from "../../src/model/types"
import type { PartsRepository } from "./repository"
import {
  normalizeDigiKeyProduct,
  normalizeDigiKeySearch,
  pickPreferredPackagingVariant,
  pickPreferredProductDetailsVariation,
} from "./digikeyNormalize"
import { DigiKeyStore, datasheetCachePath } from "./digikeyStore"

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
  projectReader?: (projectId: string) => Promise<Project | null>
  log?: (message: string) => void
}

interface TokenEntry {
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

export interface DigiKeyRelinkItem {
  id: string
  name: string
  mpn: string
  status: "linked" | "already" | "ambiguous" | "not_found" | "no_mpn" | "failed"
  partNumber?: string
  /** True when batch relink chose one of several same-MPN packaging variants by policy. */
  autoChosen?: boolean
  candidates?: DigiKeyLinkErrorBody["candidates"]
  error?: string
}

export interface DigiKeyRelinkResult {
  results: DigiKeyRelinkItem[]
  linked: number
  already: number
  ambiguous: number
  notFound: number
  noMpn: number
  failed: number
}

export interface DigiKeyRelinkBoardResult {
  saved: number
  savedIds: string[]
  results: DigiKeyRelinkItem[]
  linked: number
  ambiguous: number
  notFound: number
  noMpn: number
  failed: number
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
  packaging?: string | null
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

export function pickBatchRelinkVariant(matches: CachedDigiKeySearchResult[]): CachedDigiKeySearchResult | null {
  return pickPreferredPackagingVariant(matches)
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
  private readonly projectReader: ((projectId: string) => Promise<Project | null>) | undefined
  private readonly log: (message: string) => void
  private readonly store: DigiKeyStore
  private token: TokenEntry | null = null
  private tokenLoaded = false
  private tokenPromise: Promise<TokenEntry> | null = null
  private readonly productPending = new Map<string, Promise<DigiKeyProductResponse>>()
  private readonly rawPending = new Map<string, Promise<unknown>>()
  private readonly searchPending = new Map<string, Promise<DigiKeySearchResponse>>()
  private aliasQueue: Promise<unknown> = Promise.resolve()
  private lastError: string | null = null

  constructor(options: DigiKeyServiceOptions) {
    this.dataDir = options.dataDir
    this.cacheDir = path.join(options.dataDir, "digikey")
    this.log = options.log ?? ((message) => console.log(message))
    this.store = new DigiKeyStore({ dataDir: options.dataDir, log: this.log })
    // Credentials come from the process environment unless a caller injects them (tests).
    this.clientId = (options.clientId ?? process.env.DIGIKEY_CLIENT_ID ?? "").trim()
    this.clientSecret = (options.clientSecret ?? process.env.DIGIKEY_CLIENT_SECRET ?? "").trim()
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init))
    this.now = options.now ?? (() => Date.now())
    this.apiBase = (options.apiBase ?? "https://api.digikey.com").replace(/\/+$/, "")
    this.timeoutMs = options.timeoutMs ?? 15_000
    this.datasheetTimeoutMs = options.datasheetTimeoutMs ?? 30_000
    this.repository = options.repository
    this.projectReader = options.projectReader
  }

  get isConfigured(): boolean {
    return this.clientId !== "" && this.clientSecret !== ""
  }

  private get configured(): boolean {
    return this.isConfigured
  }

  private async readCachedProduct(partNumber: string): Promise<CachedDigiKeyProduct | null> {
    return this.store.readProduct(partNumber)
  }

  private async readRawProductDetails(partNumber: string): Promise<{ raw: unknown; cached: boolean }> {
    const cached = this.store.readRawProduct(partNumber)
    if (cached !== null) return { raw: cached, cached: true }
    if (!this.configured) throw new DigiKeyError(503, "not_configured", "DigiKey isn't configured on this server.")
    const existing = this.rawPending.get(partNumber)
    if (existing) return { raw: await existing, cached: false }
    const promise = this.apiRequest<unknown>(`/products/v4/search/${encodeURIComponent(partNumber)}/productdetails`, { method: "GET" }).finally(() => {
      if (this.rawPending.get(partNumber) === promise) this.rawPending.delete(partNumber)
    })
    this.rawPending.set(partNumber, promise)
    return { raw: await promise, cached: false }
  }

  private async writeCachedProduct(product: CachedDigiKeyProduct): Promise<void> {
    this.store.withTransaction(() => this.store.writeProduct(product))
  }

  private async readCachedSearch(normalizedQuery: string, limit: number): Promise<CachedDigiKeySearch | null> {
    return this.store.readSearch(normalizedQuery, limit)
  }

  private async writeCachedSearch(entry: CachedDigiKeySearch): Promise<void> {
    this.store.withTransaction(() => this.store.writeSearch(entry))
  }

  private async readAliases(): Promise<AliasFile> {
    return { version: 1, aliases: this.store.readAliases() }
  }

  private setAlias(key: string, canonicalPartNumber: string): Promise<void> {
    const normalized = normalizeDigiKeyQuery(key)
    if (!normalized) return Promise.resolve()
    const run = this.aliasQueue.then(async () => {
      this.store.setAlias(normalized, canonicalPartNumber)
    })
    this.aliasQueue = run.catch(() => {})
    return run
  }

  private async readTokenDisk(): Promise<TokenEntry | null> {
    const raw = this.store.readToken()
    if (!raw) return null
    if (raw.expiresAt <= this.now() + 60_000) return null
    return { accessToken: raw.accessToken, tokenType: raw.tokenType, expiresAt: raw.expiresAt }
  }

  private async writeTokenDisk(entry: TokenEntry): Promise<void> {
    this.store.withTransaction(() => this.store.writeToken(entry))
  }

  private async invalidateToken(): Promise<void> {
    this.token = null
    this.tokenLoaded = false
    this.store.withTransaction(() => this.store.deleteToken())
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
      if (response.status === 404) throw new DigiKeyError(404, "not_found", "DigiKey part not found.")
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
    return { parts: this.store.countProducts(), searches: this.store.countSearches(), datasheets: this.store.countDatasheets() }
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
      this.store.withTransaction(() => {
        this.store.writeRawProduct(product.partNumber, raw, now)
        this.store.writeProduct(product)
        this.store.setAlias(product.partNumber, product.partNumber)
        if (product.mpn) this.store.setAlias(product.mpn, product.partNumber)
      })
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
    return this.store.hasDatasheet(sha256)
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
      const urlName = decodeURIComponent(target.pathname.split("/").filter(Boolean).pop() ?? "").trim()
      const fileName = urlName && /\.pdf$/i.test(urlName) ? urlName.slice(0, 120) : `${product.partNumber.replace(/[^A-Za-z0-9._+-]/g, "_")}-datasheet.pdf`
      if (!this.store.hasDatasheet(sha256)) {
        this.store.writeDatasheet({
          sha256,
          bytes: buffer,
          contentType: contentType ?? "application/pdf",
          fileName,
          sourceUrl: url,
          etag: finalResponse.headers.get("etag"),
          lastModified: finalResponse.headers.get("last-modified"),
          fetchedAt: now,
        })
      }
      return {
        sourceUrl: url,
        sha256,
        bytes: buffer.byteLength,
        contentType: contentType ?? "application/pdf",
        fileName,
        cachePath: datasheetCachePath(sha256),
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

  async resolveByQuery(
    query: string,
    options: { recheck?: boolean; batchVariant?: boolean } = {},
  ): Promise<{ product: CachedDigiKeyProduct; cached: boolean; canonical: string; autoChosen?: boolean }> {
    const trimmed = query.trim()
    if (!trimmed || trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
      throw new DigiKeyError(400, "invalid", "query or partNumber is required.")
    }
    const aliases = await this.readAliases()
    const normalized = normalizeDigiKeyQuery(trimmed)
    const aliased = aliases.aliases[normalized] ?? aliases.aliases[normalizeDigiKeyQuery(normalizeDigiKeyMpn(trimmed))]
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
    let autoChosen = false
    let match = search.results.find((r) => r.partNumber.toLowerCase() === trimmed.toLowerCase())
    if (!match) {
      const mpnMatches = search.results.filter((r) => isDigiKeyMpnMatch(r.mpn, trimmed))
      if (mpnMatches.length > 1) {
        if (!options.batchVariant) {
          throw new DigiKeyError(409, "ambiguous", "Multiple DigiKey parts match this query.", {
            candidates: mpnMatches.map((r) => ({ partNumber: r.partNumber, mpn: r.mpn, package: r.package, stock: r.stock })),
          })
        }
        match = pickBatchRelinkVariant(mpnMatches) ?? undefined
        if (!match) {
          throw new DigiKeyError(409, "ambiguous", "Multiple DigiKey parts match this query.", {
            candidates: mpnMatches.map((r) => ({ partNumber: r.partNumber, mpn: r.mpn, package: r.package, stock: r.stock })),
          })
        }
        autoChosen = true
      } else {
        match = mpnMatches[0]
      }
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
    return { product: response.product, cached: response.cached, canonical: response.product.partNumber, ...(autoChosen ? { autoChosen: true } : {}) }
  }

  /**
   * Batch-relink resolution: like resolveByQuery, but once raw productdetails JSON is available
   * (cache-first, one productdetails fetch at most) it picks the preferred packaging variation and
   * normalizes/caches/links that preferred part number. Manual link and getProduct keep using
   * resolveByQuery/getProduct and honour the requested part number.
   */
  async resolveRelinkProduct(query: string): Promise<{ product: CachedDigiKeyProduct; cached: boolean; canonical: string; autoChosen?: boolean }> {
    const trimmed = query.trim()
    if (!trimmed || trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
      throw new DigiKeyError(400, "invalid", "query or partNumber is required.")
    }
    const normalized = normalizeDigiKeyQuery(trimmed)
    const aliases = await this.readAliases()
    let requestedPartNumber: string | null = null
    let cachedFallback: CachedDigiKeyProduct | null = null
    let autoChosen = false
    const aliased = aliases.aliases[normalized] ?? aliases.aliases[normalizeDigiKeyQuery(normalizeDigiKeyMpn(trimmed))]
    if (aliased) {
      requestedPartNumber = aliased
      cachedFallback = await this.readCachedProduct(aliased)
    }
    if (!requestedPartNumber && DIGIKEY_PART_NUMBER_PATTERN.test(trimmed)) {
      const cached = await this.readCachedProduct(trimmed)
      if (cached) {
        requestedPartNumber = cached.partNumber || trimmed
        cachedFallback = cached
      }
    }
    if (!requestedPartNumber) {
      const search = await this.search(trimmed, { limit: 25 })
      let match = search.results.find((r) => r.partNumber.toLowerCase() === trimmed.toLowerCase())
      if (!match) {
        const mpnMatches = search.results.filter((r) => isDigiKeyMpnMatch(r.mpn, trimmed))
        if (mpnMatches.length > 1) {
          match = pickBatchRelinkVariant(mpnMatches) ?? undefined
          if (!match) {
            throw new DigiKeyError(409, "ambiguous", "Multiple DigiKey parts match this query.", {
              candidates: mpnMatches.map((r) => ({ partNumber: r.partNumber, mpn: r.mpn, package: r.package, stock: r.stock })),
            })
          }
          autoChosen = true
        } else {
          match = mpnMatches[0]
        }
      }
      if (match) requestedPartNumber = match.partNumber
      else if (DIGIKEY_PART_NUMBER_PATTERN.test(trimmed)) requestedPartNumber = trimmed
      else throw new DigiKeyError(404, "not_found", "No DigiKey part matched that query.")
    }
    let rawDetails: { raw: unknown; cached: boolean }
    try {
      rawDetails = await this.readRawProductDetails(requestedPartNumber)
    } catch (error) {
      if (cachedFallback) {
        return {
          product: cachedFallback,
          cached: true,
          canonical: cachedFallback.partNumber,
          ...(autoChosen ? { autoChosen: true } : {}),
        }
      }
      throw error
    }
    const preferred = pickPreferredProductDetailsVariation(rawDetails.raw)
    const preferredPartNumber =
      preferred?.partNumber && DIGIKEY_PART_NUMBER_PATTERN.test(preferred.partNumber) ? preferred.partNumber : requestedPartNumber
    if (preferredPartNumber !== requestedPartNumber) autoChosen = true
    const now = this.now()
    const cachedTarget = await this.readCachedProduct(preferredPartNumber)
    const cachedRequested = requestedPartNumber === preferredPartNumber ? cachedTarget : await this.readCachedProduct(requestedPartNumber)
    const product = normalizeDigiKeyProduct(rawDetails.raw, {
      requestedPartNumber: preferredPartNumber,
      fallbackPartNumber: preferredPartNumber,
      now,
    })
    if (!product.partNumber) product.partNumber = preferredPartNumber
    const previousDatasheet = cachedTarget?.datasheet ?? cachedRequested?.datasheet ?? cachedFallback?.datasheet ?? null
    product.datasheet = await this.fetchDatasheet(product, previousDatasheet, !rawDetails.cached, now)
    product.checkedAt = now
    product.lastError = null
    this.store.withTransaction(() => {
      this.store.writeRawProduct(product.partNumber, rawDetails.raw, now)
      this.store.writeProduct(product)
      this.store.setAlias(requestedPartNumber, product.partNumber)
      this.store.setAlias(product.partNumber, product.partNumber)
      if (product.mpn) this.store.setAlias(product.mpn, product.partNumber)
    })
    this.lastError = null
    const cached = rawDetails.cached || !!cachedTarget || !!cachedRequested || !!cachedFallback
    return {
      product,
      cached,
      canonical: product.partNumber,
      ...(autoChosen ? { autoChosen: true } : {}),
    }
  }

  private linkFromProduct(
    product: CachedDigiKeyProduct,
    query: string,
    previous: RepositoryPartEntry["digikey"],
    now: number,
  ): NonNullable<RepositoryPartEntry["digikey"]> {
    if (typeof product.partNumber !== "string" || !DIGIKEY_PART_NUMBER_PATTERN.test(product.partNumber)) {
      throw new DigiKeyError(400, "invalid", "DigiKey returned an invalid part number.")
    }
    const datasheetUrl = product.datasheet.sourceUrl ?? product.media?.datasheetUrl ?? undefined
    return {
      partNumber: product.partNumber,
      mpn: product.mpn,
      ...(product.manufacturer ? { manufacturer: product.manufacturer } : {}),
      query: query.trim() || product.partNumber,
      linkedAt: previous?.linkedAt ?? now,
      recheckedAt: now,
      ...(product.datasheet.sha256 ? { datasheetSha256: product.datasheet.sha256 } : {}),
      ...(product.productUrl ? { productUrl: product.productUrl } : {}),
      ...(datasheetUrl ? { datasheetUrl } : {}),
      lastError: null,
    }
  }

  private async ensureDatasheetForSave(product: CachedDigiKeyProduct, cached: boolean): Promise<CachedDigiKeyProduct> {
    if (!cached) return product
    const url = product.media?.datasheetUrl ?? product.datasheet.sourceUrl ?? null
    if (product.datasheet.status === "cached" && product.datasheet.sha256 && this.store.hasDatasheet(product.datasheet.sha256)) return product
    if (!url) return product
    const previous = product.datasheet
    if (previous.sha256 && this.store.hasDatasheet(previous.sha256)) {
      const kept: CachedDigiKeyProduct = {
        ...product,
        datasheet: { ...previous, sourceUrl: previous.sourceUrl ?? url, cachePath: datasheetCachePath(previous.sha256), status: "cached" },
      }
      await this.writeCachedProduct(kept)
      return kept
    }
    const now = this.now()
    const target: CachedDigiKeyProduct = product.media?.datasheetUrl === url ? product : { ...product, media: { ...product.media, datasheetUrl: url } }
    const ref = await this.fetchDatasheet(target, previous, false, now)
    const next: CachedDigiKeyProduct = { ...product, datasheet: ref }
    await this.writeCachedProduct(next)
    return next
  }

  private productFromLink(link: NonNullable<RepositoryPartEntry["digikey"]>, description: string, packageName?: string): CachedDigiKeyProduct {
    const sha = link.datasheetSha256 ?? null
    const datasheetUrl = link.datasheetUrl ?? null
    const status: DigiKeyDatasheetRef["status"] = sha ? "cached" : "missing"
    return {
      version: 1,
      source: "digikey",
      partNumber: link.partNumber,
      mpn: link.mpn,
      manufacturer: link.manufacturer ?? "",
      description,
      package: packageName ?? null,
      supplierDevicePackage: null,
      footprint: null,
      pinCount: null,
      mountingType: null,
      dimensions: { lengthMm: null, widthMm: null, heightMm: null, raw: null },
      parameters: [],
      priceBreaks: [],
      currency: "USD",
      stock: null,
      ...(link.productUrl ? { productUrl: link.productUrl } : {}),
      ...(datasheetUrl ? { media: { datasheetUrl } } : {}),
      datasheet: {
        sourceUrl: datasheetUrl,
        sha256: sha,
        bytes: null,
        contentType: null,
        fileName: null,
        cachePath: sha ? datasheetCachePath(sha) : null,
        fetchedAt: null,
        status,
      },
      fetchedAt: link.linkedAt,
      checkedAt: link.recheckedAt ?? link.linkedAt,
      lastError: link.lastError ?? null,
    }
  }

  async linkRepositoryPart(
    id: string,
    body: { query?: unknown; partNumber?: unknown; recheck?: unknown; entry?: unknown },
  ): Promise<{ entry: RepositoryPartEntry; product: CachedDigiKeyProduct; created: boolean; cached: boolean }> {
    const repository = this.repository
    if (!repository) throw new DigiKeyError(503, "upstream_error", "The parts repository is not available on this server.")
    const existing = repository.get(id)
    let submitted: Record<string, unknown> | null = null
    if (body.entry !== undefined) {
      if (!isObject(body.entry)) throw new DigiKeyError(400, "invalid", "entry must be an object.")
      submitted = body.entry
      const entryId = submitted.id
      if (entryId !== undefined && (typeof entryId !== "string" || entryId.trim() !== id)) throw new DigiKeyError(400, "invalid", "The entry id must match the part id.")
      if (!isObject(submitted.spec)) throw new DigiKeyError(400, "invalid", "entry.spec must be an object.")
      if (typeof submitted.spec.id !== "string" || submitted.spec.id.trim() !== id) throw new DigiKeyError(400, "invalid", "The entry id must match the part id.")
    }
    if (!existing && !submitted) throw new DigiKeyError(404, "not_found", "Repository part not found.")
    const partNumber = typeof body.partNumber === "string" && body.partNumber.trim() ? body.partNumber.trim() : null
    const query = typeof body.query === "string" ? body.query.trim() : ""
    if (body.partNumber !== undefined && body.partNumber !== null && typeof body.partNumber !== "string") throw new DigiKeyError(400, "invalid", "partNumber must be a string.")
    if (partNumber && !DIGIKEY_PART_NUMBER_PATTERN.test(partNumber)) throw new DigiKeyError(400, "invalid", "That isn't a valid DigiKey part number.")
    if (body.recheck !== undefined && typeof body.recheck !== "boolean") throw new DigiKeyError(400, "invalid", "recheck must be a boolean.")
    const recheck = body.recheck === true

    if (!partNumber && !query) {
      const carried = existing?.digikey
      if (!carried) throw new DigiKeyError(400, "invalid", "query or partNumber is required.")
      const base = submitted ?? existing!
      const mergedRaw = { ...base, id, digikey: carried }
      let mergedEntry: RepositoryPartEntry
      try {
        mergedEntry = parseRepositoryEntry(mergedRaw, id)
      } catch (error) {
        throw new DigiKeyError(400, "invalid", messageOf(error))
      }
      const saved = await repository.save(mergedEntry, id)
      let product = await this.readCachedProduct(carried.partNumber)
      const cached = !!product
      if (!product) product = this.productFromLink(carried, saved.spec.description, saved.spec.props?.package)
      return { entry: saved, product, created: false, cached }
    }

    let resolved: { product: CachedDigiKeyProduct; cached: boolean; canonical: string }
    if (partNumber) {
      const response = await this.getProduct(partNumber, { recheck })
      resolved = { product: response.product, cached: response.cached, canonical: response.product.partNumber }
    } else {
      resolved = await this.resolveByQuery(query, { recheck })
    }
    const product = await this.ensureDatasheetForSave(resolved.product, resolved.cached)
    const canonical = product.partNumber
    if (!canonical) throw new DigiKeyError(502, "upstream_error", "DigiKey returned no part number.")
    if (query) await this.setAlias(query, canonical)
    if (product.mpn) await this.setAlias(product.mpn, canonical)
    const created = !existing?.digikey
    const now = this.now()
    const link = this.linkFromProduct(product, query, existing?.digikey, now)
    const mergedRaw = submitted ? { ...submitted, id, digikey: link } : { ...existing!, digikey: link }
    let mergedEntry: RepositoryPartEntry
    try {
      mergedEntry = parseRepositoryEntry(mergedRaw, id)
    } catch (error) {
      throw new DigiKeyError(400, "invalid", messageOf(error))
    }
    const saved = await repository.save(mergedEntry, id)
    return { entry: saved, product, created, cached: resolved.cached }
  }

  async relinkRepositoryParts(input: { ids?: unknown } = {}): Promise<DigiKeyRelinkResult> {
    const repository = this.repository
    if (!repository) throw new DigiKeyError(503, "upstream_error", "The parts repository is not available on this server.")
    let wanted: string[] | null = null
    if (input.ids !== undefined) {
      if (!Array.isArray(input.ids)) throw new DigiKeyError(400, "invalid", "ids must be a list of repository part ids.")
      if (input.ids.length > 100) throw new DigiKeyError(400, "invalid", "At most 100 parts can be relinked per request.")
      wanted = []
      for (const raw of input.ids) {
        if (typeof raw !== "string" || !raw.trim()) throw new DigiKeyError(400, "invalid", "ids must be a list of repository part ids.")
        wanted.push(raw.trim())
      }
    }
    const targets: { id: string; entry: RepositoryPartEntry | null }[] = wanted
      ? wanted.map((id) => ({ id, entry: repository.get(id) }))
      : repository
          .list()
          .filter((entry) => !entry.digikey && typeof entry.spec.props?.mpn === "string" && entry.spec.props.mpn.trim())
          .map((entry) => ({ id: entry.id, entry }))
    const results = new Array<DigiKeyRelinkItem>(targets.length)
    let cursor = 0
    const worker = async () => {
      for (;;) {
        const index = cursor++
        if (index >= targets.length) return
        const { id, entry } = targets[index]
        if (!entry) {
          results[index] = { id, name: "", mpn: "", status: "failed", error: "Repository part not found." }
          continue
        }
        const mpn = typeof entry.spec.props?.mpn === "string" ? entry.spec.props.mpn.trim() : ""
        const base = { id: entry.id, name: entry.spec.name, mpn }
        if (entry.digikey) {
          results[index] = { ...base, status: "already" }
          continue
        }
        if (!mpn) {
          results[index] = { ...base, status: "no_mpn" }
          continue
        }
        try {
          const resolved = await this.resolveRelinkProduct(mpn)
          const product = await this.ensureDatasheetForSave(resolved.product, resolved.cached)
          const canonical = product.partNumber
          if (!canonical) throw new DigiKeyError(502, "upstream_error", "DigiKey returned no part number.")
          await this.setAlias(mpn, canonical)
          if (product.mpn) await this.setAlias(product.mpn, canonical)
          const now = this.now()
          const link = this.linkFromProduct(product, mpn, entry.digikey, now)
          const props: Record<string, string> = { ...(entry.spec.props ?? {}) }
          const fill = (key: string, value: string | null | undefined) => {
            if (value && !(props[key] ?? "").trim()) props[key] = value
          }
          fill("manufacturer", product.manufacturer)
          fill("package", product.package ? product.supplierDevicePackage || product.package : null)
          fill("datasheet", product.datasheet.sourceUrl ?? product.media?.datasheetUrl)
          const description = entry.spec.description.trim() ? entry.spec.description : product.description
          let merged: RepositoryPartEntry
          try {
            merged = parseRepositoryEntry({ ...entry, spec: { ...entry.spec, description, props }, digikey: link }, entry.id)
          } catch (error) {
            results[index] = { ...base, status: "failed", error: messageOf(error) }
            continue
          }
          await repository.save(merged, entry.id)
          results[index] = { ...base, status: "linked", partNumber: canonical, ...(resolved.autoChosen ? { autoChosen: true } : {}) }
        } catch (error) {
          if (error instanceof DigiKeyError && error.code === "ambiguous") {
            results[index] = { ...base, status: "ambiguous", ...(error.extra.candidates ? { candidates: error.extra.candidates } : {}) }
          } else if (error instanceof DigiKeyError && error.code === "not_found") {
            results[index] = { ...base, status: "not_found" }
          } else {
            results[index] = { ...base, status: "failed", error: error instanceof DigiKeyError ? error.message : messageOf(error) }
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(2, targets.length) }, () => worker()))
    return {
      results,
      linked: results.filter((r) => r.status === "linked").length,
      already: results.filter((r) => r.status === "already").length,
      ambiguous: results.filter((r) => r.status === "ambiguous").length,
      notFound: results.filter((r) => r.status === "not_found").length,
      noMpn: results.filter((r) => r.status === "no_mpn").length,
      failed: results.filter((r) => r.status === "failed").length,
    }
  }

  async relinkBoardParts(input: { projectId?: unknown } = {}): Promise<DigiKeyRelinkBoardResult> {
    const repository = this.repository
    if (!repository) throw new DigiKeyError(503, "upstream_error", "The parts repository is not available on this server.")
    if (typeof input.projectId !== "string" || !input.projectId.trim()) throw new DigiKeyError(400, "invalid", "projectId is required.")
    if (!this.projectReader) throw new DigiKeyError(503, "upstream_error", "Projects are not available on this server.")
    const project = await this.projectReader(input.projectId.trim())
    if (!project) throw new DigiKeyError(404, "not_found", "Project not found.")
    const { savedIds } = await repository.saveMissingFromProject(project)
    const affected = new Set<string>(savedIds)
    const entries = repository.list()
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    const byMpn = new Map<string, string[]>()
    for (const entry of entries) {
      const normalized = typeof entry.spec.props?.mpn === "string" ? normalizeDigiKeyMpn(entry.spec.props.mpn) : ""
      if (!normalized) continue
      byMpn.set(normalized, [...(byMpn.get(normalized) ?? []), entry.id])
    }
    for (const spec of project.parts ?? []) {
      const normalized = typeof spec.props?.mpn === "string" ? normalizeDigiKeyMpn(spec.props.mpn) : ""
      if (!normalized) continue
      if (byId.has(spec.id)) {
        affected.add(spec.id)
      } else {
        const matches = byMpn.get(normalized) ?? []
        if (matches.length === 1) affected.add(matches[0])
      }
    }
    const ids = [...affected].filter((id) => {
      const entry = repository.get(id)
      return !!entry && !entry.digikey && typeof entry.spec.props?.mpn === "string" && !!entry.spec.props.mpn.trim()
    })
    const results: DigiKeyRelinkItem[] = []
    let linked = 0
    let ambiguous = 0
    let notFound = 0
    let noMpn = 0
    let failed = 0
    for (let i = 0; i < ids.length; i += 100) {
      const batch = await this.relinkRepositoryParts({ ids: ids.slice(i, i + 100) })
      results.push(...batch.results)
      linked += batch.linked
      ambiguous += batch.ambiguous
      notFound += batch.notFound
      noMpn += batch.noMpn
      failed += batch.failed
    }
    return { saved: savedIds.length, savedIds, results, linked, ambiguous, notFound, noMpn, failed }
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
    return this.store.readDatasheet(sha256)
  }

  async datasheetFileName(sha256: string): Promise<string> {
    const name = this.store.datasheetProductName(sha256) ?? "datasheet"
    const safe = name.replace(/[^A-Za-z0-9._+-]/g, "_").slice(0, 80) || "datasheet"
    return `${safe}-datasheet.pdf`
  }

  datasheetUrls(sha256: string | null, agentBasePath?: string): { apiUrl: string | null; agentUrl: string | null; storagePath: string | null } {
    if (!sha256) return { apiUrl: null, agentUrl: null, storagePath: null }
    const apiUrl = `/api/digikey/datasheets/${sha256}.pdf`
    return {
      apiUrl,
      agentUrl: agentBasePath ? `${agentBasePath}/digikey/datasheets/${sha256}.pdf` : apiUrl,
      storagePath: this.store.dbFile,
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
      packaging: product.packaging ?? null,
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
        storagePath: urls.storagePath,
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
    const aliased = aliases.aliases[normalizeDigiKeyQuery(mpn)] ?? aliases.aliases[normalizeDigiKeyQuery(normalizeDigiKeyMpn(mpn))]
    if (aliased) return { response: await this.getProduct(aliased, { recheck }) }
    const search = await this.search(mpn, { limit: 25 })
    const matches = search.results.filter((r) => isDigiKeyMpnMatch(r.mpn, mpn))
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
        storagePath: ref.sha256 ? this.store.dbFile : null,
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
