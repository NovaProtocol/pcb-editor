import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { normalizeDigiKeyQuery, type CachedDigiKeyProduct, type CachedDigiKeySearch } from "../../src/model/digikey"

export interface DigiKeyTokenEntry {
  accessToken: string
  tokenType: string
  expiresAt: number
}

export interface DigiKeyDatasheetInput {
  sha256: string
  bytes: Buffer
  contentType: string
  fileName: string | null
  sourceUrl: string | null
  etag: string | null
  lastModified: string | null
  fetchedAt: number
}

const sha256Hex = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex")
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const HEX64 = /^[a-f0-9]{64}\.json$/
const PDF64 = /^([a-f0-9]{64})\.pdf$/

export const DIGIKEY_DB_RELATIVE_PATH = "digikey/cache.sqlite"
export const datasheetCachePath = (sha256: string): string => `${DIGIKEY_DB_RELATIVE_PATH}#datasheets/${sha256}.pdf`

function isCorruption(error: unknown): boolean {
  const text = `${error instanceof Error ? error.message : String(error)} ${(error as { code?: unknown })?.code ?? ""}`
  return /SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|file is not a database|not a database/i.test(text)
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products (
  part_number TEXT PRIMARY KEY,
  product_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS raw_products (
  part_number TEXT PRIMARY KEY,
  raw_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS searches (
  query_key TEXT PRIMARY KEY,
  query TEXT NOT NULL,
  normalized_query TEXT NOT NULL,
  limit_value INTEGER NOT NULL,
  results_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS aliases (alias_key TEXT PRIMARY KEY, part_number TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS datasheets (
  sha256 TEXT PRIMARY KEY,
  bytes BLOB NOT NULL,
  content_type TEXT NOT NULL,
  file_name TEXT,
  source_url TEXT,
  etag TEXT,
  last_modified TEXT,
  fetched_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS token (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  access_token TEXT NOT NULL,
  token_type TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
`

/**
 * SQLite cache store for the DigiKey service (`DATA_DIR/digikey/cache.sqlite`).
 * One connection per service, WAL mode, PDF bytes stored as BLOBs, legacy JSON+PDF files
 * imported once and left untouched.
 */
export class DigiKeyStore {
  readonly cacheDir: string
  readonly dbFile: string
  private readonly log: (message: string) => void
  private db!: DatabaseSync
  private transactionDepth = 0
  private readonly loggedFiles = new Set<string>()
  private corruptionLogged = false

  constructor(options: { dataDir: string; log?: (message: string) => void }) {
    this.cacheDir = path.join(options.dataDir, "digikey")
    this.dbFile = path.join(this.cacheDir, "cache.sqlite")
    this.log = options.log ?? ((message) => console.log(message))
    this.db = this.openWithRecovery()
  }

  private openWithRecovery(): DatabaseSync {
    try {
      return this.openAndInit()
    } catch (error) {
      if (!isCorruption(error)) throw error
      this.corruptionLogged = false
      return this.recover(error)
    }
  }

  private openAndInit(): DatabaseSync {
    mkdirSync(this.cacheDir, { recursive: true })
    if (!existsSync(this.dbFile)) writeFileSync(this.dbFile, "", { mode: 0o600 })
    const db = new DatabaseSync(this.dbFile)
    try {
      db.exec("PRAGMA journal_mode = WAL")
      db.exec("PRAGMA busy_timeout = 5000")
      db.exec("PRAGMA synchronous = NORMAL")
      db.exec(SCHEMA)
      db.exec("INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '1')")
      chmodSync(this.dbFile, 0o600)
    } catch (error) {
      try {
        db.close()
      } catch {
        // ignore close failure on a broken handle
      }
      throw error
    }
    this.db = db
    try {
      this.migrateLegacyIfNeeded()
    } catch (error) {
      if (isCorruption(error)) throw error
      this.log(`DigiKey cache migration failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return db
  }

  private recover(error: unknown): DatabaseSync {
    try {
      this.db?.close()
    } catch {
      // ignore
    }
    const stamp = Date.now()
    const target = `${this.dbFile}.corrupt-${stamp}`
    try {
      if (existsSync(this.dbFile)) renameSync(this.dbFile, target)
    } catch {
      // ignore rename failure; a fresh open below still reports if the file is still broken
    }
    for (const sidecar of [`${this.dbFile}-wal`, `${this.dbFile}-shm`]) {
      try {
        if (existsSync(sidecar)) unlinkSync(sidecar)
      } catch {
        // ignore
      }
    }
    if (!this.corruptionLogged) {
      this.corruptionLogged = true
      this.log(`DigiKey cache database was corrupt; moved it to ${path.basename(target)} and started a fresh cache. (${error instanceof Error ? error.message : String(error)})`)
    }
    return this.openAndInit()
  }

  private attempt<T>(work: (db: DatabaseSync) => T): T {
    try {
      return work(this.db)
    } catch (error) {
      if (!isCorruption(error)) throw error
      const db = this.recover(error)
      return work(db)
    }
  }

  withTransaction<T>(work: () => T): T {
    if (this.transactionDepth > 0) return work()
    return this.attempt((db) => {
      db.exec("BEGIN IMMEDIATE")
      this.transactionDepth = 1
      try {
        const result = work()
        db.exec("COMMIT")
        return result
      } catch (error) {
        try {
          db.exec("ROLLBACK")
        } catch {
          // ignore rollback failure
        }
        throw error
      } finally {
        this.transactionDepth = 0
      }
    })
  }

  private logOnceOnce(key: string, message: string): void {
    if (this.loggedFiles.has(key)) return
    this.loggedFiles.add(key)
    this.log(message)
  }

  private readLegacyJson(file: string): unknown | null {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as unknown
    } catch {
      this.logOnceOnce(file, `DigiKey cache file could not be read; skipping it: ${path.basename(file)}`)
      return null
    }
  }

  private listLegacyDir(dir: string): string[] {
    try {
      return readdirSync(path.join(this.cacheDir, dir))
    } catch {
      return []
    }
  }

  private migrateLegacyIfNeeded(): void {
    const migrated = this.db.prepare("SELECT value FROM meta WHERE key = 'migrated_json'").get() as { value?: string } | undefined
    if (migrated?.value) return
    const products = new Map<string, CachedDigiKeyProduct>()
    const rawPayloads: { partNumber: string; rawJson: string; fetchedAt: number }[] = []
    const searches: CachedDigiKeySearch[] = []
    const aliases: Record<string, string> = {}
    const datasheets: DigiKeyDatasheetInput[] = []
    let token: DigiKeyTokenEntry | null = null

    for (const name of this.listLegacyDir("parts")) {
      if (!HEX64.test(name)) continue
      const raw = this.readLegacyJson(path.join(this.cacheDir, "parts", name))
      if (!isObject(raw) || raw.version !== 1 || raw.source !== "digikey" || typeof raw.partNumber !== "string") continue
      const product = raw as unknown as CachedDigiKeyProduct
      products.set(product.partNumber, product)
    }

    const productByHash = new Map<string, string>()
    for (const partNumber of products.keys()) productByHash.set(sha256Hex(partNumber), partNumber)
    for (const name of this.listLegacyDir("raw")) {
      if (!HEX64.test(name)) continue
      const raw = this.readLegacyJson(path.join(this.cacheDir, "raw", name))
      if (raw === null) continue
      const base = name.slice(0, -5)
      let partNumber = productByHash.get(base) ?? null
      if (!partNumber && isObject(raw) && isObject(raw.Product)) {
        const product = raw.Product
        const variations = product.ProductVariations
        if (Array.isArray(variations) && isObject(variations[0]) && typeof variations[0].DigiKeyProductNumber === "string") partNumber = variations[0].DigiKeyProductNumber
      }
      if (!partNumber) continue
      const product = products.get(partNumber)
      rawPayloads.push({ partNumber, rawJson: JSON.stringify(raw), fetchedAt: product?.fetchedAt ?? Date.now() })
    }

    for (const name of this.listLegacyDir("searches")) {
      if (!HEX64.test(name)) continue
      const raw = this.readLegacyJson(path.join(this.cacheDir, "searches", name))
      if (!isObject(raw) || raw.version !== 1 || !Array.isArray(raw.results)) continue
      searches.push(raw as unknown as CachedDigiKeySearch)
    }

    const aliasFile = path.join(this.cacheDir, "aliases.json")
    if (existsSync(aliasFile)) {
      const raw = this.readLegacyJson(aliasFile)
      if (isObject(raw) && raw.version === 1 && isObject(raw.aliases)) {
        for (const [key, value] of Object.entries(raw.aliases)) {
          if (typeof value === "string" && value.trim()) aliases[key] = value
        }
      }
    }

    const tokenFile = path.join(this.cacheDir, "token.json")
    if (existsSync(tokenFile)) {
      const raw = this.readLegacyJson(tokenFile)
      if (isObject(raw) && raw.version === 1 && typeof raw.accessToken === "string" && raw.accessToken && typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt)) {
        token = {
          accessToken: raw.accessToken,
          tokenType: typeof raw.tokenType === "string" && raw.tokenType ? raw.tokenType : "Bearer",
          expiresAt: raw.expiresAt,
        }
      }
    }

    const productBySha = new Map<string, CachedDigiKeyProduct>()
    for (const product of products.values()) {
      const sha = product.datasheet?.sha256
      if (typeof sha === "string" && !productBySha.has(sha)) productBySha.set(sha, product)
    }
    for (const name of this.listLegacyDir("datasheets")) {
      const match = PDF64.exec(name)
      if (!match) continue
      const sha = match[1]
      let bytes: Buffer
      try {
        bytes = readFileSync(path.join(this.cacheDir, "datasheets", name))
      } catch {
        this.logOnceOnce(name, `DigiKey datasheet cache file could not be read; skipping it: ${name}`)
        continue
      }
      if (sha256Hex(bytes) !== sha) {
        this.logOnceOnce(name, `DigiKey datasheet cache file did not match its SHA-256; skipping it: ${name}`)
        continue
      }
      const ref = productBySha.get(sha)?.datasheet
      datasheets.push({
        sha256: sha,
        bytes,
        contentType: ref?.contentType ?? "application/pdf",
        fileName: ref?.fileName ?? null,
        sourceUrl: ref?.sourceUrl ?? null,
        etag: ref?.etag ?? null,
        lastModified: ref?.lastModified ?? null,
        fetchedAt: ref?.fetchedAt ?? Date.now(),
      })
    }

    this.withTransaction(() => {
      for (const product of products.values()) this.writeProductRow(product)
      for (const raw of rawPayloads) {
        this.db.prepare("INSERT OR REPLACE INTO raw_products(part_number, raw_json, fetched_at) VALUES (?, ?, ?)").run(raw.partNumber, raw.rawJson, raw.fetchedAt)
      }
      for (const entry of searches) this.writeSearchRow(entry)
      for (const [key, value] of Object.entries(aliases)) {
        this.db.prepare("INSERT OR REPLACE INTO aliases(alias_key, part_number) VALUES (?, ?)").run(key, value)
      }
      if (token) {
        this.db.prepare("INSERT OR REPLACE INTO token(id, access_token, token_type, expires_at) VALUES (1, ?, ?, ?)").run(token.accessToken, token.tokenType, token.expiresAt)
      }
      for (const datasheet of datasheets) this.writeDatasheetRow(datasheet)
      this.db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('migrated_json', '1')").run()
    })
  }

  private writeProductRow(product: CachedDigiKeyProduct): void {
    this.db
      .prepare(
        `INSERT INTO products(part_number, product_json, fetched_at, checked_at, last_error) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(part_number) DO UPDATE SET product_json = excluded.product_json, fetched_at = excluded.fetched_at, checked_at = excluded.checked_at, last_error = excluded.last_error`,
      )
      .run(product.partNumber, JSON.stringify(product), Number(product.fetchedAt) || 0, Number(product.checkedAt) || 0, product.lastError ?? null)
  }

  private writeSearchRow(entry: CachedDigiKeySearch): void {
    const key = `${entry.normalizedQuery}|${entry.limit}`
    this.db
      .prepare(
        `INSERT INTO searches(query_key, query, normalized_query, limit_value, results_json, fetched_at, checked_at, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(query_key) DO UPDATE SET query = excluded.query, normalized_query = excluded.normalized_query, limit_value = excluded.limit_value, results_json = excluded.results_json, fetched_at = excluded.fetched_at, checked_at = excluded.checked_at, last_error = excluded.last_error`,
      )
      .run(key, entry.query, entry.normalizedQuery, entry.limit, JSON.stringify(entry.results), Number(entry.fetchedAt) || 0, Number(entry.checkedAt) || 0, entry.lastError ?? null)
  }

  private writeDatasheetRow(input: DigiKeyDatasheetInput): void {
    if (sha256Hex(input.bytes) !== input.sha256) throw new Error("Datasheet bytes do not match their SHA-256.")
    this.db
      .prepare(
        `INSERT INTO datasheets(sha256, bytes, content_type, file_name, source_url, etag, last_modified, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(sha256) DO NOTHING`,
      )
      .run(input.sha256, input.bytes, input.contentType, input.fileName, input.sourceUrl, input.etag, input.lastModified, Number(input.fetchedAt) || 0)
  }

  // ---------- products / raw / searches ----------

  readProduct(partNumber: string): CachedDigiKeyProduct | null {
    return this.attempt((db) => {
      const row = db.prepare("SELECT product_json FROM products WHERE part_number = ?").get(partNumber) as { product_json?: string } | undefined
      if (!row?.product_json) return null
      let raw: unknown
      try {
        raw = JSON.parse(row.product_json) as unknown
      } catch {
        return null
      }
      if (!isObject(raw) || raw.version !== 1 || raw.source !== "digikey" || typeof raw.partNumber !== "string") return null
      const product = raw as unknown as CachedDigiKeyProduct
      if (product.datasheet && typeof product.datasheet.sha256 === "string" && product.datasheet.sha256) {
        product.datasheet.cachePath = datasheetCachePath(product.datasheet.sha256)
      }
      return product
    })
  }

  writeProduct(product: CachedDigiKeyProduct): void {
    this.withTransaction(() => this.writeProductRow(product))
  }

  writeRawProduct(partNumber: string, raw: unknown, fetchedAt: number): void {
    this.withTransaction(() => {
      this.db.prepare("INSERT OR REPLACE INTO raw_products(part_number, raw_json, fetched_at) VALUES (?, ?, ?)").run(partNumber, JSON.stringify(raw), fetchedAt)
    })
  }

  readRawProduct(partNumber: string): unknown | null {
    return this.attempt((db) => {
      const row = db.prepare("SELECT raw_json FROM raw_products WHERE part_number = ?").get(partNumber) as { raw_json?: string } | undefined
      if (!row?.raw_json) return null
      try {
        return JSON.parse(row.raw_json) as unknown
      } catch {
        return null
      }
    })
  }

  readSearch(normalizedQuery: string, limit: number): CachedDigiKeySearch | null {
    return this.attempt((db) => {
      const row = db
        .prepare("SELECT query, normalized_query, limit_value, results_json, fetched_at, checked_at, last_error FROM searches WHERE query_key = ?")
        .get(`${normalizedQuery}|${limit}`) as
        | { query?: string; normalized_query?: string; limit_value?: number; results_json?: string; fetched_at?: number; checked_at?: number; last_error?: string | null }
        | undefined
      if (!row?.results_json) return null
      let results: unknown
      try {
        results = JSON.parse(row.results_json) as unknown
      } catch {
        return null
      }
      if (!Array.isArray(results)) return null
      return {
        version: 1,
        query: row.query ?? "",
        normalizedQuery: row.normalized_query ?? normalizedQuery,
        limit: row.limit_value ?? limit,
        fetchedAt: row.fetched_at ?? 0,
        checkedAt: row.checked_at ?? 0,
        lastError: row.last_error ?? null,
        results: results as CachedDigiKeySearch["results"],
      }
    })
  }

  writeSearch(entry: CachedDigiKeySearch): void {
    this.withTransaction(() => this.writeSearchRow(entry))
  }

  // ---------- aliases / token ----------

  readAliases(): Record<string, string> {
    return this.attempt((db) => {
      const rows = db.prepare("SELECT alias_key, part_number FROM aliases").all() as { alias_key?: string; part_number?: string }[]
      const aliases: Record<string, string> = {}
      for (const row of rows) {
        if (typeof row.alias_key === "string" && typeof row.part_number === "string" && row.part_number.trim()) aliases[row.alias_key] = row.part_number
      }
      return aliases
    })
  }

  setAlias(key: string, canonicalPartNumber: string): void {
    const normalized = normalizeDigiKeyQuery(key)
    if (!normalized) return
    this.withTransaction(() => {
      const existing = this.db.prepare("SELECT part_number FROM aliases WHERE alias_key = ?").get(normalized) as { part_number?: string } | undefined
      if (existing?.part_number === canonicalPartNumber) return
      this.db.prepare("INSERT OR REPLACE INTO aliases(alias_key, part_number) VALUES (?, ?)").run(normalized, canonicalPartNumber)
    })
  }

  readToken(): DigiKeyTokenEntry | null {
    return this.attempt((db) => {
      const row = db.prepare("SELECT access_token, token_type, expires_at FROM token WHERE id = 1").get() as
        | { access_token?: string; token_type?: string; expires_at?: number }
        | undefined
      if (!row || typeof row.access_token !== "string" || !row.access_token) return null
      if (typeof row.expires_at !== "number" || !Number.isFinite(row.expires_at)) return null
      return { accessToken: row.access_token, tokenType: typeof row.token_type === "string" && row.token_type ? row.token_type : "Bearer", expiresAt: row.expires_at }
    })
  }

  writeToken(entry: DigiKeyTokenEntry): void {
    this.withTransaction(() => {
      this.db.prepare("INSERT OR REPLACE INTO token(id, access_token, token_type, expires_at) VALUES (1, ?, ?, ?)").run(entry.accessToken, entry.tokenType, entry.expiresAt)
    })
  }

  deleteToken(): void {
    this.withTransaction(() => {
      this.db.prepare("DELETE FROM token WHERE id = 1").run()
    })
  }

  // ---------- datasheets ----------

  writeDatasheet(input: DigiKeyDatasheetInput): void {
    this.withTransaction(() => this.writeDatasheetRow(input))
  }

  readDatasheet(sha256: string): Buffer | null {
    return this.attempt((db) => {
      const row = db.prepare("SELECT bytes FROM datasheets WHERE sha256 = ?").get(sha256) as { bytes?: Uint8Array } | undefined
      if (!row?.bytes) return null
      const bytes = Buffer.from(row.bytes)
      return sha256Hex(bytes) === sha256 ? bytes : null
    })
  }

  hasDatasheet(sha256: string): boolean {
    if (!/^[a-f0-9]{64}$/.test(sha256)) return false
    return this.readDatasheet(sha256) !== null
  }

  datasheetProductName(sha256: string): string | null {
    return this.attempt((db) => {
      const rows = db.prepare("SELECT product_json FROM products").all() as { product_json?: string }[]
      for (const row of rows) {
        if (!row.product_json) continue
        try {
          const raw = JSON.parse(row.product_json) as CachedDigiKeyProduct
          if (raw?.datasheet?.sha256 === sha256) return raw.mpn || raw.partNumber || null
        } catch {
          // skip unreadable cached product
        }
      }
      return null
    })
  }

  countProducts(): number {
    return this.attempt((db) => Number((db.prepare("SELECT COUNT(*) AS count FROM products").get() as { count?: number })?.count ?? 0))
  }

  countSearches(): number {
    return this.attempt((db) => Number((db.prepare("SELECT COUNT(*) AS count FROM searches").get() as { count?: number })?.count ?? 0))
  }

  countDatasheets(): number {
    return this.attempt((db) => Number((db.prepare("SELECT COUNT(*) AS count FROM datasheets").get() as { count?: number })?.count ?? 0))
  }

  close(): void {
    try {
      this.db.close()
    } catch {
      // ignore double close
    }
  }
}
