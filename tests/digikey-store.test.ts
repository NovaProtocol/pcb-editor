import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import type { CachedDigiKeyProduct, CachedDigiKeySearch } from "../src/model/digikey"
import { DigiKeyStore, datasheetCachePath } from "../server/src/digikeyStore"

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex")
const PN = "296-34936-1-ND"

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "cb-digikey-store-"))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function product(partNumber = PN): CachedDigiKeyProduct {
  const sha = "a".repeat(64)
  return {
    version: 1,
    source: "digikey",
    partNumber,
    mpn: "ADS1115IDGSR",
    manufacturer: "Texas Instruments",
    description: "IC ADC 16BIT",
    productUrl: "https://www.digikey.com/en/products/detail/x/1",
    package: "10-TFSOP",
    supplierDevicePackage: "10-VSSOP",
    footprint: "10-VSSOP",
    pinCount: 10,
    mountingType: "Surface Mount",
    dimensions: { lengthMm: 4.9, widthMm: 4.9, heightMm: null, raw: null },
    parameters: [],
    priceBreaks: [{ quantity: 1, unitPriceUsd: 2.31, currency: "USD" }],
    currency: "USD",
    stock: 100,
    datasheet: {
      sourceUrl: "https://www.ti.com/lit/ds/symlink/ads1115.pdf",
      sha256: sha,
      bytes: 100,
      contentType: "application/pdf",
      fileName: "ads1115.pdf",
      cachePath: `digikey/cache.sqlite#datasheets/${sha}.pdf`,
      fetchedAt: 1,
      status: "cached",
    },
    fetchedAt: 1000,
    checkedAt: 2000,
    lastError: null,
  }
}

function search(): CachedDigiKeySearch {
  return {
    version: 1,
    query: "ADS1115",
    normalizedQuery: "ADS1115",
    limit: 10,
    fetchedAt: 1000,
    checkedAt: 2000,
    lastError: null,
    results: [
      {
        partNumber: PN,
        mpn: "ADS1115IDGSR",
        manufacturer: "Texas Instruments",
        description: "IC ADC 16BIT",
        package: "10-TFSOP",
        pinCount: 10,
        stock: 100,
        unitPriceUsd: 2.31,
        priceBreaks: [],
        datasheetAvailable: true,
      },
    ],
  }
}

describe("DigiKey SQLite cache store", () => {
  test("creates the schema, file with mode 0600 and pragmas", async () => {
    const logs: string[] = []
    const store = new DigiKeyStore({ dataDir: root, log: (m) => logs.push(m) })
    const dbFile = path.join(root, "digikey", "cache.sqlite")
    expect((await stat(dbFile)).mode & 0o777).toBe(0o600)
    const db = new DatabaseSync(dbFile)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name)
    for (const name of ["meta", "products", "raw_products", "searches", "aliases", "datasheets", "token"]) expect(tables).toContain(name)
    expect((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode.toLowerCase()).toBe("wal")
    const meta = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }
    expect(meta.value).toBe("1")
    db.close()
    store.close()
    expect(logs).toEqual([])
  })

  test("round-trips products, searches, aliases and the token", () => {
    const store = new DigiKeyStore({ dataDir: root, log: () => {} })
    const p = product()
    store.writeProduct(p)
    expect(store.readProduct(PN)).toEqual(p)
    expect(store.readProduct("missing")).toBeNull()
    store.writeRawProduct(PN, { Product: { ok: true } }, 123)
    const s = search()
    store.writeSearch(s)
    expect(store.readSearch("ADS1115", 10)).toEqual(s)
    expect(store.readSearch("ADS1115", 25)).toBeNull()
    store.setAlias("ADS1115IDGSR", PN)
    store.setAlias("ads1115idgsr", PN)
    expect(store.readAliases()).toEqual({ ADS1115IDGSR: PN })
    store.writeToken({ accessToken: "tok", tokenType: "Bearer", expiresAt: 9999 })
    expect(store.readToken()).toEqual({ accessToken: "tok", tokenType: "Bearer", expiresAt: 9999 })
    store.deleteToken()
    expect(store.readToken()).toBeNull()
    expect([store.countProducts(), store.countSearches(), store.countDatasheets()]).toEqual([1, 1, 0])
    store.close()
  })

  test("writes and reads datasheet BLOBs with a SHA-256 check", () => {
    const store = new DigiKeyStore({ dataDir: root, log: () => {} })
    const bytes = Buffer.from("%PDF-1.4 hello")
    const sha = sha256(bytes)
    store.writeDatasheet({
      sha256: sha,
      bytes,
      contentType: "application/pdf",
      fileName: "ds.pdf",
      sourceUrl: "https://example.test/ds.pdf",
      etag: '"e1"',
      lastModified: null,
      fetchedAt: 100,
    })
    expect(store.readDatasheet(sha)).toEqual(bytes)
    expect(store.hasDatasheet(sha)).toBe(true)
    expect(store.countDatasheets()).toBe(1)
    expect(store.datasheetProductName(sha)).toBeNull()
    store.writeProduct({ ...product(), datasheet: { ...product().datasheet, sha256: sha } })
    expect(store.datasheetProductName(sha)).toBe("ADS1115IDGSR")
    expect(() => store.writeDatasheet({ sha256: "b".repeat(64), bytes, contentType: "application/pdf", fileName: null, sourceUrl: null, etag: null, lastModified: null, fetchedAt: 1 })).toThrow(/SHA-256/)
    const db = new DatabaseSync(path.join(root, "digikey", "cache.sqlite"))
    db.prepare("UPDATE datasheets SET bytes = ? WHERE sha256 = ?").run(Buffer.from("%PDF-1.4 tampered"), sha)
    db.close()
    expect(store.readDatasheet(sha)).toBeNull()
    store.close()
  })

  test("rolls back a failed transaction", () => {
    const store = new DigiKeyStore({ dataDir: root, log: () => {} })
    expect(() =>
      store.withTransaction(() => {
        store.writeProduct(product())
        throw new Error("rollback")
      }),
    ).toThrow("rollback")
    expect(store.readProduct(PN)).toBeNull()
    store.withTransaction(() => {
      store.writeProduct(product())
    })
    expect(store.readProduct(PN)).not.toBeNull()
    store.close()
  })

  test("commits a multi-step product write and rolls it back when a write inside fails", () => {
    const store = new DigiKeyStore({ dataDir: root, log: () => {} })
    const bytes = Buffer.from("%PDF-1.4 multi-step")
    const sha = sha256(bytes)
    store.withTransaction(() => {
      store.writeRawProduct(PN, { ok: true }, 123)
      store.writeProduct(product())
      store.setAlias("ADS1115IDGSR", PN)
      store.writeDatasheet({ sha256: sha, bytes, contentType: "application/pdf", fileName: "ds.pdf", sourceUrl: null, etag: null, lastModified: null, fetchedAt: 10 })
    })
    expect(store.readProduct(PN)?.mpn).toBe("ADS1115IDGSR")
    expect(store.readAliases()).toEqual({ ADS1115IDGSR: PN })
    expect(store.hasDatasheet(sha)).toBe(true)
    const db = new DatabaseSync(path.join(root, "digikey", "cache.sqlite"))
    expect(db.prepare("SELECT COUNT(*) AS count FROM raw_products WHERE part_number = ?").get(PN)).toEqual({ count: 1 })
    db.close()

    const missedPn = "296-ROLLBACK-ND"
    expect(() =>
      store.withTransaction(() => {
        store.writeRawProduct(missedPn, { ok: false }, 456)
        store.writeProduct(product(missedPn))
        store.setAlias("ROLLBACKMPN", missedPn)
        store.writeDatasheet({ sha256: "b".repeat(64), bytes, contentType: "application/pdf", fileName: "bad.pdf", sourceUrl: null, etag: null, lastModified: null, fetchedAt: 20 })
      }),
    ).toThrow(/SHA-256/)
    expect(store.readProduct(missedPn)).toBeNull()
    expect(store.readAliases()).toEqual({ ADS1115IDGSR: PN })
    const dbAfter = new DatabaseSync(path.join(root, "digikey", "cache.sqlite"))
    expect(dbAfter.prepare("SELECT COUNT(*) AS count FROM raw_products WHERE part_number = ?").get(missedPn)).toEqual({ count: 0 })
    expect(dbAfter.prepare("SELECT COUNT(*) AS count FROM datasheets").get()).toEqual({ count: 1 })
    dbAfter.close()
    store.close()
  })

  test("imports legacy JSON and PDF files once, normalizes cachePath and leaves legacy files untouched", async () => {
    const legacy = path.join(root, "digikey")
    await mkdir(path.join(legacy, "parts"), { recursive: true })
    await mkdir(path.join(legacy, "raw"), { recursive: true })
    await mkdir(path.join(legacy, "searches"), { recursive: true })
    await mkdir(path.join(legacy, "datasheets"), { recursive: true })
    const old = product()
    const oldSha = "a".repeat(64)
    const pdf = Buffer.from("%PDF-1.7 legacy bytes")
    const realSha = sha256(pdf)
    old.datasheet.cachePath = `digikey/datasheets/${oldSha}.pdf`
    old.datasheet.sha256 = realSha
    const partFile = path.join(legacy, "parts", `${sha256(PN)}.json`)
    await writeFile(partFile, JSON.stringify(old))
    await writeFile(path.join(legacy, "raw", `${sha256(PN)}.json`), JSON.stringify({ Product: { ManufacturerProductNumber: "ADS1115IDGSR" } }))
    const s = search()
    await writeFile(path.join(legacy, "searches", `${sha256("ADS1115|10")}.json`), JSON.stringify(s))
    await writeFile(path.join(legacy, "aliases.json"), JSON.stringify({ version: 1, aliases: { ADS1115IDGSR: PN } }))
    await writeFile(path.join(legacy, "token.json"), JSON.stringify({ version: 1, accessToken: "legacy-token", tokenType: "Bearer", expiresAt: 9_999_999 }))
    await writeFile(path.join(legacy, "datasheets", `${realSha}.pdf`), pdf)
    await writeFile(path.join(legacy, "datasheets", `${"c".repeat(64)}.pdf`), Buffer.from("not matching"))
    await writeFile(path.join(legacy, "parts", `${"d".repeat(64)}.json`), "{broken")
    const beforeFiles = (await readdir(legacy)).sort()

    const logs: string[] = []
    const store = new DigiKeyStore({ dataDir: root, log: (m) => logs.push(m) })
    const migrated = store.readProduct(PN)!
    expect(migrated.datasheet.cachePath).toBe(datasheetCachePath(realSha))
    expect(migrated.mpn).toBe("ADS1115IDGSR")
    expect(store.readSearch("ADS1115", 10)?.results[0].partNumber).toBe(PN)
    expect(store.readAliases()).toEqual({ ADS1115IDGSR: PN })
    expect(store.readToken()).toEqual({ accessToken: "legacy-token", tokenType: "Bearer", expiresAt: 9_999_999 })
    expect(store.readDatasheet(realSha)).toEqual(pdf)
    expect(store.countDatasheets()).toBe(1)
    expect(logs.length).toBeGreaterThan(0)
    expect(await readFile(partFile, "utf8")).toBe(JSON.stringify(old))
    expect((await readdir(legacy)).filter((name) => !name.startsWith("cache.sqlite")).sort()).toEqual(beforeFiles)
    store.close()

    // A second open does not re-import files added or changed after the migration.
    await writeFile(path.join(legacy, "parts", `${sha256("OTHER-ND")}.json`), JSON.stringify(product("OTHER-ND")))
    const again = new DigiKeyStore({ dataDir: root, log: () => {} })
    expect(again.readProduct("OTHER-ND")).toBeNull()
    expect(again.readProduct(PN)).not.toBeNull()
    again.close()
  })

  test("recovers from a corrupt database file by renaming it and starting fresh", async () => {
    const cacheDir = path.join(root, "digikey")
    await mkdir(cacheDir, { recursive: true })
    const dbFile = path.join(cacheDir, "cache.sqlite")
    await writeFile(dbFile, "definitely not a sqlite database file")
    const logs: string[] = []
    const store = new DigiKeyStore({ dataDir: root, log: (m) => logs.push(m) })
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/corrupt/i)
    const files = await readdir(cacheDir)
    expect(files.some((name) => /^cache\.sqlite\.corrupt-\d+$/.test(name))).toBe(true)
    store.writeProduct(product())
    expect(store.readProduct(PN)?.mpn).toBe("ADS1115IDGSR")
    store.close()
  })
})
