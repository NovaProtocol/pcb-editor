import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest"
import { DigiKeyService, type DigiKeyFetch } from "../server/src/digikey"
import { handleDigiKeyRequest } from "../server/src/digikeyRoutes"
import { normalizeDimensions, normalizeDigiKeyProduct, normalizeDigiKeySearch } from "../server/src/digikeyNormalize"
import { PartsRepository } from "../server/src/repository"
import { DigiKeyStore } from "../server/src/digikeyStore"
import { addComponent, createProject } from "../src/model/ops"
import type { Project } from "../src/model/types"

const NOW = 1_700_000_000_000
const PN = "296-34936-1-ND"
const MPN = "ADS1115IDGSR"
const PDF_URL = "https://www.ti.com/lit/ds/symlink/ads1115.pdf"

let pdfBytes: Buffer

beforeAll(async () => {
  const { jsPDF } = await import("jspdf")
  const doc = new jsPDF()
  doc.text("HELLO DIGIKEY DATASHEET", 10, 10)
  pdfBytes = Buffer.from(doc.output("arraybuffer"))
})

let root: string
let now: number

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "cb-digikey-"))
  now = NOW
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })

const productRaw = (options: { unitPrice?: number; datasheetUrl?: string | null; partNumber?: string; mpn?: string; variations?: unknown[] } = {}) => {
  const partNumber = options.partNumber ?? PN
  const variation = {
    DigiKeyProductNumber: partNumber,
    PackageType: { Name: "Cut Tape" },
    QuantityAvailable: 4821,
    MountingType: "Surface Mount",
    StandardPricing: [
      { BreakQuantity: 1, UnitPrice: options.unitPrice ?? 2.31 },
      { BreakQuantity: 10, UnitPrice: 2.05 },
    ],
  }
  return {
    Product: {
      ManufacturerProductNumber: options.mpn ?? MPN,
      Manufacturer: { Name: "Texas Instruments" },
      Description: { ProductDescription: "IC ADC 16BIT SIGMA-DELTA 10VSSOP" },
      ProductStatus: { Status: "Active" },
      ProductUrl: "https://www.digikey.com/en/products/detail/texas-instruments/ADS1115IDGSR/296-34936-1-ND",
      ...(options.datasheetUrl === undefined ? { DatasheetUrl: PDF_URL } : options.datasheetUrl ? { DatasheetUrl: options.datasheetUrl } : {}),
      Parameters: [
        { ParameterText: "Package / Case", ValueText: "10-TFSOP, 10-MSOP (0.118\", 3.00mm Width)" },
        { ParameterText: "Supplier Device Package", ValueText: "10-VSSOP" },
        { ParameterText: "Number of Pins", ValueText: "10" },
        { ParameterText: "Size / Dimension", ValueText: "0.193 x 0.193 in (4.90mm x 4.90mm)" },
        { ParameterText: "Mounting Type", ValueText: "Surface Mount" },
      ],
      ProductVariations: options.variations ?? [variation],
    },
  }
}

const packagingRaw = (
  mpn: string,
  variants: { partNumber: string; breaks: { quantity: number; unitPrice: number }[]; stock?: number }[],
) => ({
  Product: {
    ManufacturerProductNumber: mpn,
    Manufacturer: { Name: "TE Connectivity" },
    Description: { ProductDescription: "Electromechanical relay" },
    ProductUrl: `https://www.digikey.com/en/products/detail/x/${variants[0]?.partNumber ?? ""}`,
    ProductVariations: variants.map((variant) => ({
      DigiKeyProductNumber: variant.partNumber,
      QuantityAvailable: variant.stock ?? 100,
      MountingType: "Surface Mount",
      PackageType: { Name: "Tape & Reel" },
      StandardPricing: variant.breaks.map((b) => ({ BreakQuantity: b.quantity, UnitPrice: b.unitPrice })),
    })),
  },
})

const searchRaw = (products: unknown[]) => ({ Products: products.map((p) => (p as { Product?: unknown }).Product ?? p) })

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

function makeFetch(handler?: (url: string, init: RequestInit, call: Call) => Response | Promise<Response> | undefined) {
  const calls: Call[] = []
  let tokens = 0
  const fetchImpl: DigiKeyFetch = async (url, init = {}) => {
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries((init.headers ?? {}) as Record<string, string>)) headers[key.toLowerCase()] = value
    const call: Call = { url, method: init.method ?? "GET", headers, body: typeof init.body === "string" ? init.body : "" }
    calls.push(call)
    const custom = handler?.(url, init, call)
    if (custom) return custom
    if (url.endsWith("/v1/oauth2/token")) {
      tokens += 1
      return jsonResponse({ access_token: `token-${tokens}`, token_type: "Bearer", expires_in: 3600 })
    }
    if (url.includes("/products/v4/search/keyword")) {
      const parsed = JSON.parse(String(init.body ?? "{}")) as { Keywords?: string }
      if (parsed.Keywords?.toUpperCase() === "AMBIG") {
        return jsonResponse(
          searchRaw([
            productRaw({ partNumber: "296-1-ND", mpn: "AMBIG" }),
            productRaw({ partNumber: "296-2-ND", mpn: "AMBIG" }),
          ]),
        )
      }
      if (parsed.Keywords?.toUpperCase() === "NONE") return jsonResponse({ Products: [] })
      return jsonResponse(searchRaw([productRaw()]))
    }
    if (url.includes("/productdetails")) {
      const decoded = decodeURIComponent(url.split("/search/")[1].split("/productdetails")[0])
      if (decoded === "296-FAIL-ND") return jsonResponse({ error: "boom" }, 500)
      if (decoded === "296-NONE-ND") return jsonResponse(productRaw({ partNumber: decoded, datasheetUrl: null }))
      return jsonResponse(productRaw({ partNumber: decoded }))
    }
    if (url === PDF_URL) {
      return new Response(new Uint8Array(pdfBytes), { status: 200, headers: { "content-type": "application/pdf", etag: '"pdf-1"' } })
    }
    throw new Error(`unexpected URL ${url}`)
  }
  return { fetch: fetchImpl, calls }
}

const service = (options: { fetch?: DigiKeyFetch; configured?: boolean; dataDir?: string; repository?: PartsRepository; projectReader?: (id: string) => Promise<Project | null> } = {}) =>
  new DigiKeyService({
    dataDir: options.dataDir ?? root,
    clientId: options.configured === false ? "" : "test-client",
    clientSecret: options.configured === false ? "" : "test-secret",
    now: () => now,
    log: () => {},
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.repository ? { repository: options.repository } : {}),
    ...(options.projectReader ? { projectReader: options.projectReader } : {}),
  })

const seedRepository = async (dataDir: string): Promise<PartsRepository> => {
  const seedDir = path.join(dataDir, "seed")
  await mkdir(seedDir, { recursive: true })
  const spec = {
    id: "test_repo_part-abc123",
    name: "Test Repo Part",
    description: "A repository test part",
    category: "ICs",
    refPrefix: "U",
    footprint: "soic8",
    pins: Array.from({ length: 8 }, (_, i) => ({ number: String(i + 1), name: `P${i + 1}`, kind: "passive" })),
    props: { mpn: "TEST-REPO" },
  }
  await writeFile(path.join(seedDir, "parts-repository.json"), JSON.stringify({ version: 1, entries: [{ id: spec.id, spec }] }))
  const repository = new PartsRepository(dataDir, path.join(dataDir, "models"), seedDir)
  await repository.open()
  return repository
}

const partSpec = (id: string, name: string, props: Record<string, string> = {}) => ({
  id,
  name,
  description: "",
  category: "ICs" as const,
  refPrefix: "U",
  footprint: "soic8",
  pins: Array.from({ length: 8 }, (_, i) => ({ number: String(i + 1), name: `P${i + 1}`, kind: "passive" as const })),
  props,
})

const seedRepositoryEntries = async (dataDir: string, entries: unknown[]): Promise<PartsRepository> => {
  const seedDir = path.join(dataDir, "seed")
  await mkdir(seedDir, { recursive: true })
  await writeFile(path.join(seedDir, "parts-repository.json"), JSON.stringify({ version: 1, entries }))
  const repository = new PartsRepository(dataDir, path.join(dataDir, "models"), seedDir)
  await repository.open()
  return repository
}

describe("DigiKey service", () => {
  test("token caching and single-flight: concurrent identical searches share one token and one search call; token file is 0600 and has no secret", async () => {
    const { fetch, calls } = makeFetch()
    const svc = service({ fetch })
    const [a, b] = await Promise.all([svc.search("ADS1115"), svc.search("ads1115")])
    expect(a.results[0].partNumber).toBe(PN)
    expect(b.cached).toBe(a.cached)
    expect(calls.filter((c) => c.url.endsWith("/v1/oauth2/token"))).toHaveLength(1)
    expect(calls.filter((c) => c.url.includes("/keyword"))).toHaveLength(1)
    const tokenCall = calls.find((c) => c.url.endsWith("/v1/oauth2/token"))!
    expect(tokenCall.method).toBe("POST")
    expect(tokenCall.headers["content-type"]).toBe("application/x-www-form-urlencoded")
    expect(tokenCall.body).toContain("grant_type=client_credentials")
    const dbFile = path.join(root, "digikey", "cache.sqlite")
    const { DatabaseSync } = await import("node:sqlite")
    const db = new DatabaseSync(dbFile)
    const tokenRow = db.prepare("SELECT access_token, token_type, expires_at FROM token WHERE id = 1").get() as Record<string, unknown>
    db.close()
    expect(tokenRow).toMatchObject({ access_token: "token-1", token_type: "Bearer" })
    expect(JSON.stringify(tokenRow)).not.toContain("test-secret")
    expect((await stat(dbFile)).mode & 0o777).toBe(0o600)
    const status = await svc.status()
    expect(status).toMatchObject({ configured: true, tokenCached: true, partCacheCount: 0, searchCacheCount: 1, datasheetCacheCount: 0 })
    expect(JSON.stringify(status)).not.toContain("token-1")
    expect(JSON.stringify(status)).not.toContain("test-secret")
    // A second service on the same data directory reuses the cached token.
    const { fetch: fetch2, calls: calls2 } = makeFetch()
    const svc2 = service({ fetch: fetch2 })
    await svc2.search("OTHER")
    expect(calls2.filter((c) => c.url.endsWith("/v1/oauth2/token"))).toHaveLength(0)
  })

  test("401 refreshes the token once and retries; a second 401 maps to auth_error", async () => {
    let productAttempts = 0
    const { fetch, calls } = makeFetch((url) => {
      if (!url.includes("/productdetails")) return undefined
      productAttempts += 1
      if (productAttempts === 1) return jsonResponse({ error: "expired" }, 401)
      return jsonResponse(productRaw())
    })
    const svc = service({ fetch })
    const response = await svc.getProduct(PN)
    expect(response.product.partNumber).toBe(PN)
    expect(calls.filter((c) => c.url.endsWith("/v1/oauth2/token"))).toHaveLength(2)
    expect(calls.filter((c) => c.url.includes("/productdetails"))).toHaveLength(2)
    const apiCalls = calls.filter((c) => c.url.includes("/productdetails"))
    expect(apiCalls[0].headers.authorization).toBe("Bearer token-1")
    expect(apiCalls[1].headers.authorization).toBe("Bearer token-2")
    expect(apiCalls[0].headers["x-digikey-client-id"]).toBe("test-client")
    expect(apiCalls[0].headers["x-digikey-locale-currency"]).toBe("USD")

    let alwaysFails = 0
    const second = makeFetch((url) => {
      if (!url.includes("/productdetails")) return undefined
      alwaysFails += 1
      return jsonResponse({ error: "nope" }, 401)
    })
    const svc2 = service({ fetch: second.fetch, dataDir: path.join(root, "second") })
    await expect(svc2.getProduct("296-ALWAYS-ND")).rejects.toMatchObject({ status: 502, code: "auth_error" })
    expect(alwaysFails).toBe(2)
  })

  test("a cache hit makes zero upstream calls, even offline, and serves the cached datasheet bytes", async () => {
    const first = makeFetch()
    const svc = service({ fetch: first.fetch })
    const product = await svc.getProduct(PN)
    expect(product.product.datasheet.status).toBe("cached")
    expect(product.product.datasheet.sha256).toMatch(/^[a-f0-9]{64}$/)
    await svc.search("ADS1115")
    const before = first.calls.length
    expect(before).toBeGreaterThan(0)

    const offlineCalls: string[] = []
    const offline: DigiKeyFetch = async (url) => {
      offlineCalls.push(url)
      throw new TypeError("offline")
    }
    const svcOffline = service({ fetch: offline })
    const readProduct = await svcOffline.getProduct(PN)
    expect(readProduct.cached).toBe(true)
    expect(readProduct.product.partNumber).toBe(PN)
    const readSearch = await svcOffline.search("ADS1115")
    expect(readSearch.cached).toBe(true)
    expect(readSearch.results[0].partNumber).toBe(PN)
    const sha = readProduct.product.datasheet.sha256!
    const bytes = await svcOffline.getDatasheetBytes(sha)
    expect(bytes?.subarray(0, 5).toString("latin1")).toBe("%PDF-")
    expect(offlineCalls).toEqual([])
  })

  test("normalization maps package, footprint hint, pin count, dimensions, parameters and price breaks", async () => {
    const { fetch } = makeFetch()
    const svc = service({ fetch })
    const { product } = await svc.getProduct(PN)
    expect(product.mpn).toBe(MPN)
    expect(product.manufacturer).toBe("Texas Instruments")
    expect(product.package).toContain("10-TFSOP")
    expect(product.supplierDevicePackage).toBe("10-VSSOP")
    expect(product.footprint).toBe("10-VSSOP")
    expect(product.pinCount).toBe(10)
    expect(product.mountingType).toBe("Surface Mount")
    expect(product.dimensions).toMatchObject({ lengthMm: 4.9, widthMm: 4.9, heightMm: null })
    expect(product.priceBreaks).toEqual([
      { quantity: 1, unitPriceUsd: 2.31, currency: "USD" },
      { quantity: 10, unitPriceUsd: 2.05, currency: "USD" },
    ])
    expect(product.stock).toBe(4821)
    expect(product.parameters.some((p) => p.name === "Number of Pins" && p.value === "10")).toBe(true)
    const { DatabaseSync } = await import("node:sqlite")
    const db = new DatabaseSync(path.join(root, "digikey", "cache.sqlite"))
    const rawRow = db.prepare("SELECT raw_json FROM raw_products WHERE part_number = ?").get(PN) as { raw_json: string }
    db.close()
    expect(JSON.parse(rawRow.raw_json).Product.ManufacturerProductNumber).toBe(MPN)
  })

  test("an explicit recheck replaces the cache and uses a conditional datasheet request; a failed recheck keeps the old cache", async () => {
    let price = 2.31
    let failProduct = false
    let datasheetConditional = false
    const { fetch, calls } = makeFetch((url, init) => {
      if (url.includes("/productdetails")) {
        if (failProduct) return jsonResponse({ error: "down" }, 500)
        return jsonResponse(productRaw({ unitPrice: price }))
      }
      if (url === PDF_URL) {
        const headers = (init.headers ?? {}) as Record<string, string>
        if (headers["if-none-match"] === '"pdf-1"') {
          datasheetConditional = true
          return new Response(null, { status: 304, headers: { etag: '"pdf-1"' } })
        }
        return new Response(new Uint8Array(pdfBytes), { status: 200, headers: { "content-type": "application/pdf", etag: '"pdf-1"' } })
      }
      return undefined
    })
    const svc = service({ fetch })
    const first = await svc.getProduct(PN)
    expect(first.cached).toBe(false)
    expect(calls.filter((c) => c.url === PDF_URL)).toHaveLength(1)
    const oldFetchedAt = first.product.fetchedAt

    now += 1000
    price = 3.0
    const rechecked = await svc.recheckProduct(PN)
    expect(rechecked.cached).toBe(false)
    expect(rechecked.stale).toBe(false)
    expect(rechecked.product.priceBreaks[0].unitPriceUsd).toBe(3)
    expect(rechecked.product.fetchedAt).toBe(now)
    expect(rechecked.product.datasheet.status).toBe("cached")
    expect(datasheetConditional).toBe(true)
    expect(calls.filter((c) => c.url === PDF_URL)).toHaveLength(2)

    now += 1000
    failProduct = true
    const failed = await svc.recheckProduct(PN)
    expect(failed.cached).toBe(true)
    expect(failed.stale).toBe(true)
    expect(failed.warning).toMatch(/HTTP 500/)
    expect(failed.product.priceBreaks[0].unitPriceUsd).toBe(3)
    expect(failed.product.fetchedAt).toBe(now - 1000)
    expect(failed.product.fetchedAt).not.toBe(oldFetchedAt)
    expect(failed.product.datasheet.status).toBe("cached")
    expect(await svc.getDatasheetBytes(failed.product.datasheet.sha256!)).not.toBeNull()
  })

  test("datasheet download follows a wrapper URL query hint to the final PDF bytes", async () => {
    const wrapper = "https://www.ti.com/general/docs/suppproductinfo.tsp?distId=10&gotoUrl=https%3A%2F%2Fwww.ti.com%2Flit%2Fgpn%2Fads1113"
    const finalUrl = "https://www.ti.com/lit/gpn/ads1113"
    const { fetch, calls } = makeFetch((url) => {
      if (url.includes("/productdetails")) return jsonResponse(productRaw({ datasheetUrl: wrapper }))
      if (url === wrapper) return new Response("<html><body>cookie wrapper</body></html>", { status: 200, headers: { "content-type": "text/html" } })
      if (url === finalUrl) return new Response(new Uint8Array(pdfBytes), { status: 200, headers: { "content-type": "application/pdf" } })
      return undefined
    })
    const svc = service({ fetch })
    const result = await svc.getProduct(PN)
    const datasheet = result.product.datasheet
    expect(datasheet.status).toBe("cached")
    expect(datasheet.sourceUrl).toBe(wrapper)
    expect(datasheet.sha256).toBe(createHash("sha256").update(pdfBytes).digest("hex"))
    expect(datasheet.bytes).toBe(pdfBytes.byteLength)
    expect(datasheet.contentType).toBe("application/pdf")
    expect(datasheet.cachePath).toBe(`digikey/cache.sqlite#datasheets/${datasheet.sha256}.pdf`)
    expect(await svc.getDatasheetBytes(datasheet.sha256!)).toEqual(pdfBytes)
    expect(calls.filter((c) => c.url === wrapper)).toHaveLength(1)
    expect(calls.filter((c) => c.url === finalUrl)).toHaveLength(1)
    expect(calls.find((c) => c.url === wrapper)!.headers.authorization).toBeUndefined()
    expect(calls.find((c) => c.url === finalUrl)!.headers.authorization).toBeUndefined()
  })

  test("datasheet download follows an HTML redirect hint and fails cleanly for non-PDF with no hint", async () => {
    const page = "https://www.ti.com/general/docs/suppproductinfo.tsp?distId=10"
    const target = "https://www.ti.com/lit/gpn/ads1113"
    const noHint = "https://www.ti.com/general/docs/nohint.tsp"
    const { fetch, calls } = makeFetch((url) => {
      if (url.includes("/productdetails")) {
        const decoded = decodeURIComponent(url.split("/search/")[1].split("/productdetails")[0])
        return jsonResponse(productRaw({ partNumber: decoded, datasheetUrl: decoded === "296-NOHINT-ND" ? noHint : page }))
      }
      if (url === page) return new Response(`<html><script>var reqUrl='${target}'; window.location = reqUrl;</script></html>`, { status: 200, headers: { "content-type": "text/html" } })
      if (url === target) return new Response(new Uint8Array(pdfBytes), { status: 200, headers: { "content-type": "application/pdf" } })
      if (url === noHint) return new Response("<html><body>not a pdf</body></html>", { status: 200, headers: { "content-type": "text/html" } })
      return undefined
    })
    const svc = service({ fetch })
    const ok = await svc.getProduct(PN)
    expect(ok.product.datasheet.status).toBe("cached")
    expect(ok.product.datasheet.sourceUrl).toBe(page)
    expect(ok.product.datasheet.sha256).toBe(createHash("sha256").update(pdfBytes).digest("hex"))
    expect(calls.filter((c) => c.url === page)).toHaveLength(1)
    expect(calls.filter((c) => c.url === target)).toHaveLength(1)
    const failed = await svc.getProduct("296-NOHINT-ND")
    expect(failed.product.datasheet.status).toBe("failed")
    expect(failed.product.datasheet.error).toBe("Datasheet download wasn't a PDF.")
    expect(failed.product.datasheet.sha256).toBeNull()
    expect(failed.product.datasheet.cachePath).toBeNull()
  })

  test("dimensions parse package width, dual units and single-height text", () => {
    expect(normalizeDimensions([], '10-TFSOP, 10-MSOP (0.118", 3.00mm Width)')).toEqual({
      lengthMm: null,
      widthMm: 3,
      heightMm: null,
      raw: '10-TFSOP, 10-MSOP (0.118", 3.00mm Width)',
    })
    expect(normalizeDimensions([{ name: "Size / Dimension", value: "0.193 x 0.193 in (4.90mm x 4.90mm)" }], null)).toEqual({
      lengthMm: 4.9,
      widthMm: 4.9,
      heightMm: null,
      raw: "0.193 x 0.193 in (4.90mm x 4.90mm)",
    })
    expect(normalizeDimensions([], "1.6mm Height")).toEqual({ lengthMm: null, widthMm: null, heightMm: 1.6, raw: "1.6mm Height" })
    expect(normalizeDimensions([], '0.039" Thick')).toEqual({ lengthMm: null, widthMm: null, heightMm: 0.9906, raw: '0.039" Thick' })
    expect(normalizeDimensions([], "No dimensions")).toEqual({ lengthMm: null, widthMm: null, heightMm: null, raw: "No dimensions" })
  })

  test("search prefers Package / Case, derives pin count and product reads Description.DetailedDescription", () => {
    const product = {
      ManufacturerProductNumber: MPN,
      Manufacturer: { Name: "Texas Instruments" },
      Description: { ProductDescription: "IC ADC 16BIT SIGMA-DELTA 10VSSOP", DetailedDescription: "16-bit delta-sigma ADC, 10-VSSOP" },
      ProductUrl: "https://www.digikey.com/en/products/detail/texas-instruments/ADS1115IDGSR/296-34936-1-ND",
      DatasheetUrl: PDF_URL,
      Parameters: [
        { ParameterText: "Package / Case", ValueText: '10-TFSOP, 10-MSOP (0.118", 3.00mm Width)' },
        { ParameterText: "Supplier Device Package", ValueText: "10-VSSOP" },
      ],
      ProductVariations: [{ DigiKeyProductNumber: PN, PackageType: { Name: "Tape & Reel (TR)" }, QuantityAvailable: 4821, StandardPricing: [{ BreakQuantity: 1, UnitPrice: 2.31 }] }],
    }
    const results = normalizeDigiKeySearch({ ProductSearch: { Products: [product] } }, "ADS1115", "ADS1115", 10)
    expect(results).toHaveLength(1)
    expect(results[0].package).toContain("10-TFSOP")
    expect(results[0].pinCount).toBe(10)
    expect(results[0].description).toBe("IC ADC 16BIT SIGMA-DELTA 10VSSOP")
    const normalized = normalizeDigiKeyProduct(product)
    expect(normalized.package).toContain("10-TFSOP")
    expect(normalized.pinCount).toBe(10)
    expect(normalized.description).toBe("IC ADC 16BIT SIGMA-DELTA 10VSSOP")
    expect(normalized.detailedDescription).toBe("16-bit delta-sigma ADC, 10-VSSOP")
    expect(normalized.dimensions).toMatchObject({ lengthMm: null, widthMm: 3, heightMm: null })

    const fallbackPackage = normalizeDigiKeyProduct({
      ManufacturerProductNumber: "X",
      Parameters: [{ ParameterText: "Package / Case", ValueText: "8-SOIC (0.154\", 3.90mm Width)" }],
      ProductVariations: [{ DigiKeyProductNumber: "X-ND", PackageType: { Name: "Tube" } }],
    })
    expect(fallbackPackage.pinCount).toBe(8)
    const noDigits = normalizeDigiKeySearch(
      { Products: [{ ManufacturerProductNumber: "Y", Parameters: [], ProductVariations: [{ DigiKeyProductNumber: "Y-ND", PackageType: { Name: "Tape & Reel (TR)" } }] }] },
      "Y",
      "Y",
      10,
    )
    expect(noDigits[0].package).toBeNull()
    expect(noDigits[0].packaging).toBe("Tape & Reel (TR)")
    expect(noDigits[0].pinCount).toBeNull()
    const parameterWins = normalizeDigiKeyProduct({
      ManufacturerProductNumber: "Z",
      Parameters: [
        { ParameterText: "Package / Case", ValueText: "10-MSOP" },
        { ParameterText: "Supplier Device Package", ValueText: "10-VSSOP" },
        { ParameterText: "Number of Pins", ValueText: "14" },
      ],
      ProductVariations: [{ DigiKeyProductNumber: "Z-ND", PackageType: { Name: "Cut Tape" } }],
    })
    expect(parameterWins.pinCount).toBe(14)
  })

  test("a failed datasheet download keeps the old cached PDF and marks the datasheet failed", async () => {
    let failDatasheet = false
    const { fetch } = makeFetch((url) => {
      if (url === PDF_URL) {
        if (failDatasheet) return jsonResponse({ error: "no pdf" }, 503)
        return new Response(new Uint8Array(pdfBytes), { status: 200, headers: { "content-type": "application/pdf", etag: '"pdf-1"' } })
      }
      return undefined
    })
    const svc = service({ fetch })
    const first = await svc.getProduct(PN)
    const sha = first.product.datasheet.sha256!
    failDatasheet = true
    const rechecked = await svc.recheckProduct(PN)
    expect(rechecked.product.datasheet.status).toBe("failed")
    expect(rechecked.product.datasheet.sha256).toBe(sha)
    expect(rechecked.product.datasheet.cachePath).toBe(`digikey/cache.sqlite#datasheets/${sha}.pdf`)
    expect(rechecked.product.datasheet.error).toMatch(/503/)
    expect(await svc.getDatasheetBytes(sha)).not.toBeNull()
  })

  test("unconfigured returns 503 on a cache miss, serves cached data, and records errors on stale recheck", async () => {
    const configured = service({ fetch: makeFetch().fetch })
    await configured.getProduct(PN)
    await configured.search("ADS1115")
    const calls: string[] = []
    const offline: DigiKeyFetch = async (url) => {
      calls.push(url)
      throw new Error("no network")
    }
    const svc = service({ configured: false, fetch: offline })
    expect((await svc.status()).configured).toBe(false)
    await expect(svc.getProduct("296-NEW-ND")).rejects.toMatchObject({ status: 503, code: "not_configured" })
    await expect(svc.search("NEW")).rejects.toMatchObject({ status: 503, code: "not_configured" })
    const cached = await svc.getProduct(PN)
    expect(cached.cached).toBe(true)
    const staleRecheck = await svc.recheckProduct(PN)
    expect(staleRecheck.stale).toBe(true)
    expect(staleRecheck.warning).toBe("DigiKey isn't configured on this server.")
    const cachedSearch = await svc.search("ADS1115")
    expect(cachedSearch.cached).toBe(true)
    expect(calls).toEqual([])
  })

  test("ambiguous MPN returns candidates; exact part number links; link/recheck/unlink persist across restart", async () => {
    const dataDir = path.join(root, "repo")
    let repository = await seedRepository(dataDir)
    const { fetch, calls } = makeFetch()
    const svc = service({ dataDir, fetch, repository })
    await expect(svc.linkRepositoryPart("test_repo_part-abc123", { query: "AMBIG" })).rejects.toMatchObject({
      status: 409,
      code: "ambiguous",
      extra: { candidates: expect.any(Array) },
    })
    await expect(svc.linkRepositoryPart("test_repo_part-abc123", { query: "AMBIG" })).rejects.toThrow(/Multiple DigiKey parts/)
    const linked = await svc.linkRepositoryPart("test_repo_part-abc123", { query: "ADS1115IDGSR" })
    expect(linked.created).toBe(true)
    expect(linked.entry.digikey).toMatchObject({ partNumber: PN, mpn: MPN, manufacturer: "Texas Instruments" })
    expect(linked.entry.digikey?.datasheetSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(calls.some((c) => c.url.includes("/keyword"))).toBe(true)

    // Re-linking the same canonical part number is a cache read.
    const before = calls.length
    const relinked = await svc.linkRepositoryPart("test_repo_part-abc123", { query: "ADS1115IDGSR" })
    expect(relinked.cached).toBe(true)
    expect(relinked.created).toBe(false)
    expect(calls.length).toBe(before)

    // Persisted repository file loads with the link in a fresh process.
    repository = await seedRepository(dataDir)
    expect(repository.get("test_repo_part-abc123")?.digikey?.partNumber).toBe(PN)
    const restarted = service({ dataDir, fetch: makeFetch().fetch, repository })
    const rechecked = await restarted.recheckRepositoryPart("test_repo_part-abc123")
    expect(rechecked.stale).toBe(false)
    expect(rechecked.entry.digikey?.recheckedAt).toBe(now)
    expect(rechecked.entry.digikey?.lastError).toBeNull()
    const unlinked = await restarted.unlinkRepositoryPart("test_repo_part-abc123")
    expect(unlinked.entry.digikey).toBeUndefined()
    const repositoryAfter = await seedRepository(dataDir)
    expect(repositoryAfter.get("test_repo_part-abc123")?.digikey).toBeUndefined()
    const idempotent = await restarted.unlinkRepositoryPart("test_repo_part-abc123")
    expect(idempotent.entry.digikey).toBeUndefined()
    await expect(restarted.recheckRepositoryPart("test_repo_part-abc123")).rejects.toMatchObject({ status: 409, code: "unlinked" })
  })

  test("batch recheck deduplicates, reports unlinked parts, and updates repository link metadata", async () => {
    const dataDir = path.join(root, "batch")
    const repository = await seedRepository(dataDir)
    const { fetch } = makeFetch()
    const svc = service({ dataDir, fetch, repository })
    await svc.linkRepositoryPart("test_repo_part-abc123", { query: MPN })
    const batch = await svc.recheckBatch({
      repositoryPartIds: ["test_repo_part-abc123", "missing-part"],
      partNumbers: [PN, "296-FAIL-ND"],
    })
    expect(batch.unlinked).toBe(1)
    expect(batch.refreshed).toBe(1)
    expect(batch.failed).toBe(1)
    expect(batch.results.find((r) => r.repositoryPartId === "missing-part")).toEqual({ repositoryPartId: "missing-part", status: "unlinked" })
    const refreshed = batch.results.find((r) => r.repositoryPartId === "test_repo_part-abc123")
    expect(refreshed?.status).toBe("refreshed")
    expect(refreshed?.product?.partNumber).toBe(PN)
    const failed = batch.results.find((r) => r.partNumber === "296-FAIL-ND")
    expect(failed).toMatchObject({ status: "failed", stale: false })
    expect(repository.get("test_repo_part-abc123")?.digikey?.lastError).toBeNull()
    await expect(svc.recheckBatch({ repositoryPartIds: Array.from({ length: 101 }, (_, i) => `p${i}`) })).rejects.toMatchObject({ status: 400 })
  })

  test("read_digikey_datasheet extracts page text from the cached PDF without upstream calls", async () => {
    const { fetch, calls } = makeFetch()
    const svc = service({ fetch })
    await svc.getProduct(PN)
    const before = calls.length
    const result = await svc.readDatasheet({ partNumber: PN, page: 1, maxChars: 5000 }, { agentBasePath: "/agent/tok" })
    expect(result.pageCount).toBe(1)
    expect(result.text).toContain("HELLO DIGIKEY DATASHEET")
    expect(result.truncated).toBe(false)
    expect(result.datasheet.cachePath).toMatch(/^digikey\/cache\.sqlite#datasheets\/[a-f0-9]{64}\.pdf$/)
    expect(result.datasheet.storagePath).toBe(path.join(root, "digikey", "cache.sqlite"))
    expect(result.datasheet.apiUrl).toMatch(/^\/api\/digikey\/datasheets\/[a-f0-9]{64}\.pdf$/)
    expect(result.datasheet.agentUrl).toMatch(/^\/agent\/tok\/digikey\/datasheets\/[a-f0-9]{64}\.pdf$/)
    expect(calls.length).toBe(before)
    const again = await svc.readDatasheet({ partNumber: PN })
    expect(calls.length).toBe(before)
    expect(again.page).toBe(1)
    await expect(svc.readDatasheet({ partNumber: "296-NONE-ND" })).rejects.toMatchObject({ status: 404 })
  })
})

describe("DigiKey save with entry and relink", () => {
  test("linkRepositoryPart with entry saves verified props and link, ignores forged digikey, and reuses cache", async () => {
    const dataDir = path.join(root, "entry-save")
    const repository = await seedRepository(dataDir)
    const stub = makeFetch()
    const svc = service({ dataDir, fetch: stub.fetch, repository })
    const id = "fresh_part-abc123"
    const spec = partSpec(id, "Fresh Part", { mpn: MPN, manufacturer: "Old Mfr" })
    await svc.search("ADS1115", { limit: 10 })
    const keywordAfterFirst = stub.calls.filter((c) => c.url.includes("/keyword")).length
    expect(keywordAfterFirst).toBe(1)
    await svc.search("ADS1115", { limit: 10 })
    expect(stub.calls.filter((c) => c.url.includes("/keyword"))).toHaveLength(1)
    await svc.getProduct(PN)
    expect(stub.calls.filter((c) => c.url.includes("/productdetails"))).toHaveLength(1)
    expect(stub.calls.filter((c) => c.url === PDF_URL)).toHaveLength(1)
    const forged = { partNumber: "FORGED-1-ND", mpn: "FAKE", query: "FAKE", linkedAt: 1 }
    const saved = await svc.linkRepositoryPart(id, {
      partNumber: PN,
      query: MPN,
      entry: {
        id,
        spec: { ...spec, description: "IC ADC 16BIT SIGMA-DELTA 10VSSOP", props: { mpn: MPN, manufacturer: "Texas Instruments", package: "10-VSSOP", datasheet: PDF_URL } },
        model: null,
        digikey: forged,
      },
    })
    expect(saved.created).toBe(true)
    expect(saved.cached).toBe(true)
    expect(saved.entry.spec.props).toMatchObject({ mpn: MPN, manufacturer: "Texas Instruments", package: "10-VSSOP", datasheet: PDF_URL })
    expect(saved.entry.digikey).toMatchObject({
      partNumber: PN,
      mpn: MPN,
      manufacturer: "Texas Instruments",
      query: MPN,
      productUrl: "https://www.digikey.com/en/products/detail/texas-instruments/ADS1115IDGSR/296-34936-1-ND",
      datasheetUrl: PDF_URL,
      lastError: null,
    })
    expect(saved.entry.digikey?.partNumber).not.toBe("FORGED-1-ND")
    expect(saved.entry.digikey?.datasheetSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(stub.calls.filter((c) => c.url.includes("/productdetails"))).toHaveLength(1)
    expect(stub.calls.filter((c) => c.url === PDF_URL)).toHaveLength(1)

    const allCalls = stub.calls.length
    const again = await svc.linkRepositoryPart(id, { partNumber: PN, query: MPN, entry: { id, spec: saved.entry.spec, model: null } })
    expect(again.created).toBe(false)
    expect(again.entry.digikey?.linkedAt).toBe(saved.entry.digikey?.linkedAt)
    expect(stub.calls.length).toBe(allCalls)

    const reopened = new PartsRepository(dataDir, path.join(dataDir, "models"), path.join(dataDir, "seed"))
    await reopened.open()
    expect(reopened.get(id)?.digikey?.productUrl).toBe(saved.entry.digikey?.productUrl)
    expect(reopened.get(id)?.spec.props.mpn).toBe(MPN)
  })

  test("rejects ambiguous, unknown, invalid and missing-model saves without writing", async () => {
    const dataDir = path.join(root, "entry-errors")
    const repository = await seedRepository(dataDir)
    const svc = service({ dataDir, fetch: makeFetch().fetch, repository })
    const id = "error_part-abc123"
    const entry = (over: Record<string, unknown> = {}) => ({ id, spec: { ...partSpec(id, "Error Part", { mpn: MPN }), ...over }, model: null })
    await expect(svc.linkRepositoryPart(id, { query: "AMBIG", entry: entry() })).rejects.toMatchObject({
      status: 409,
      code: "ambiguous",
      extra: { candidates: expect.any(Array) },
    })
    expect(repository.get(id)).toBeNull()
    await expect(svc.linkRepositoryPart(id, { query: "NOPE!", entry: entry() })).rejects.toMatchObject({ status: 404, code: "not_found" })
    expect(repository.get(id)).toBeNull()
    await expect(
      svc.linkRepositoryPart(id, { partNumber: PN, entry: { ...entry(), spec: { ...entry().spec, footprint: "not_a_footprint" } } }),
    ).rejects.toMatchObject({ status: 400 })
    expect(repository.get(id)).toBeNull()
    await expect(svc.linkRepositoryPart(id, { partNumber: PN, entry: { ...entry(), id: "other-id" } })).rejects.toMatchObject({ status: 400 })
    await expect(
      svc.linkRepositoryPart(id, {
        partNumber: PN,
        entry: {
          ...entry(),
          model: { source: "file", id: "e".repeat(64), name: "missing.glb", format: "glb", origin: "model", offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } },
        },
      }),
    ).rejects.toThrow(/Model file/)
    expect(repository.get(id)).toBeNull()
  })

  test("linkRepositoryPart rejects a resolved product part number outside the DigiKey pattern without writing", async () => {
    const dataDir = path.join(root, "invalid-product-pn")
    const repository = await seedRepository(dataDir)
    const { fetch } = makeFetch((url) => {
      if (url.includes("/productdetails")) return jsonResponse(productRaw({ partNumber: "BAD!" }))
      return undefined
    })
    const svc = service({ dataDir, fetch, repository })
    const id = "invalid_pn-abc123"
    await expect(
      svc.linkRepositoryPart(id, {
        partNumber: PN,
        entry: { id, spec: partSpec(id, "Invalid PN", { mpn: MPN }), model: null },
      }),
    ).rejects.toMatchObject({ status: 400, code: "invalid", message: "DigiKey returned an invalid part number." })
    expect(repository.get(id)).toBeNull()
  })

  test("a failed or missing datasheet still saves the verified link and product URL", async () => {
    const dataDir = path.join(root, "datasheet-save")
    const repository = await seedRepository(dataDir)
    const badPdf = "https://www.ti.com/bad.pdf"
    const { fetch } = makeFetch((url) => {
      if (url.includes("/productdetails")) {
        const decoded = decodeURIComponent(url.split("/search/")[1].split("/productdetails")[0])
        if (decoded === "296-BADPDF-ND") return jsonResponse(productRaw({ partNumber: decoded, datasheetUrl: badPdf }))
      }
      if (url === badPdf) return jsonResponse({ error: "no pdf" }, 503)
      return undefined
    })
    const svc = service({ dataDir, fetch, repository })
    const id1 = "badpdf_part-1"
    const res1 = await svc.linkRepositoryPart(id1, { partNumber: "296-BADPDF-ND", entry: { id: id1, spec: partSpec(id1, "Bad PDF", {}), model: null } })
    expect(res1.product.datasheet.status).toBe("failed")
    expect(res1.entry.digikey?.datasheetSha256).toBeUndefined()
    expect(res1.entry.digikey?.productUrl).toBeTruthy()
    expect(res1.entry.digikey?.datasheetUrl).toBe(badPdf)
    const id2 = "nods_part-1"
    const res2 = await svc.linkRepositoryPart(id2, { partNumber: "296-NONE-ND", entry: { id: id2, spec: partSpec(id2, "No DS", {}), model: null } })
    expect(res2.product.datasheet.status).toBe("missing")
    expect(res2.entry.digikey?.datasheetSha256).toBeUndefined()
    expect(res2.entry.digikey?.productUrl).toBeTruthy()
  })

  test("save-time ensureDatasheet retries a failed cached datasheet once without productdetails", async () => {
    let failPdf = true
    const { fetch, calls } = makeFetch((url) => {
      if (url === PDF_URL) {
        if (failPdf) return jsonResponse({ error: "no pdf" }, 503)
        return new Response(new Uint8Array(pdfBytes), { status: 200, headers: { "content-type": "application/pdf", etag: '"pdf-1"' } })
      }
      return undefined
    })
    const first = service({ fetch })
    const firstProduct = await first.getProduct(PN)
    expect(firstProduct.product.datasheet.status).toBe("failed")
    expect(calls.filter((c) => c.url.includes("/productdetails"))).toHaveLength(1)
    expect(calls.filter((c) => c.url === PDF_URL)).toHaveLength(1)
    failPdf = false
    const repository = await seedRepository(path.join(root, "retry-repo"))
    const svc = service({ fetch, repository })
    const id = "retry_part-1"
    const saved = await svc.linkRepositoryPart(id, { partNumber: PN, entry: { id, spec: partSpec(id, "Retry Part", {}), model: null } })
    expect(saved.product.datasheet.status).toBe("cached")
    expect(saved.entry.digikey?.datasheetSha256).toBeTruthy()
    expect(calls.filter((c) => c.url.includes("/productdetails"))).toHaveLength(1)
    expect(calls.filter((c) => c.url === PDF_URL)).toHaveLength(2)
  })

  test("offline save with cache works and a cache miss leaves the repository unchanged", async () => {
    const dataDir = path.join(root, "offline-save")
    const repository = await seedRepository(dataDir)
    const first = service({ dataDir, fetch: makeFetch().fetch })
    await first.getProduct(PN)
    const offline: DigiKeyFetch = async () => {
      throw new Error("offline")
    }
    const svc = service({ dataDir, configured: false, fetch: offline, repository })
    const id = "offline_part-1"
    const saved = await svc.linkRepositoryPart(id, { partNumber: PN, entry: { id, spec: partSpec(id, "Offline", {}), model: null } })
    expect(saved.cached).toBe(true)
    expect(saved.entry.digikey?.partNumber).toBe(PN)
    const before = await readFile(path.join(dataDir, "parts-repository.json"), "utf8")
    const id2 = "offline_miss-1"
    await expect(svc.linkRepositoryPart(id2, { partNumber: "296-UNCACHED-ND", entry: { id: id2, spec: partSpec(id2, "Miss", {}), model: null } })).rejects.toMatchObject({
      status: 503,
      code: "not_configured",
    })
    expect(await readFile(path.join(dataDir, "parts-repository.json"), "utf8")).toBe(before)
    expect(repository.get(id2)).toBeNull()
  })

  test("relinkRepositoryParts links single matches, reports the other statuses and leaves failed entries unchanged", async () => {
    const dataDir = path.join(root, "relink")
    const repository = await seedRepositoryEntries(dataDir, [
      { id: "single-1", spec: partSpec("single-1", "Single", { mpn: MPN }) },
      { id: "ambig-1", spec: partSpec("ambig-1", "Ambig", { mpn: "AMBIG" }) },
      { id: "notfound-1", spec: partSpec("notfound-1", "NotFound", { mpn: "NOPE!" }) },
      { id: "nompn-1", spec: partSpec("nompn-1", "NoMpn", {}) },
      { id: "already-1", spec: partSpec("already-1", "Already", { mpn: MPN }), digikey: { partNumber: PN, mpn: MPN, query: MPN, linkedAt: 1 } },
      { id: "fail-1", spec: partSpec("fail-1", "Fail", { mpn: "FAILUP" }) },
    ])
    const { fetch } = makeFetch((url, init) => {
      if (url.includes("/keyword") && String(init.body ?? "").includes("FAILUP")) return jsonResponse({ error: "down" }, 500)
      return undefined
    })
    const svc = service({ dataDir, fetch, repository })
    const result = await svc.relinkRepositoryParts({})
    expect(result).toMatchObject({ linked: 2, already: 0, ambiguous: 0, notFound: 1, noMpn: 0, failed: 1 })
    const statusOf = (id: string) => result.results.find((r) => r.id === id)?.status
    expect(statusOf("single-1")).toBe("linked")
    expect(statusOf("ambig-1")).toBe("linked")
    expect(result.results.find((r) => r.id === "ambig-1")).toMatchObject({ partNumber: "296-1-ND", autoChosen: true })
    expect(statusOf("notfound-1")).toBe("not_found")
    expect(statusOf("fail-1")).toBe("failed")
    const linked = repository.get("single-1")!
    expect(linked.digikey).toMatchObject({
      partNumber: PN,
      mpn: MPN,
      manufacturer: "Texas Instruments",
      query: MPN,
      productUrl: expect.any(String),
      datasheetUrl: PDF_URL,
      lastError: null,
    })
    expect(linked.digikey?.datasheetSha256).toBeTruthy()
    expect(linked.spec.props).toMatchObject({ mpn: MPN, manufacturer: "Texas Instruments", package: "10-VSSOP", datasheet: PDF_URL })
    expect(linked.spec.description).toBe("IC ADC 16BIT SIGMA-DELTA 10VSSOP")
    expect(repository.get("ambig-1")?.digikey?.partNumber).toBe("296-1-ND")
    expect(repository.get("notfound-1")?.digikey).toBeUndefined()
    expect(repository.get("fail-1")?.digikey).toBeUndefined()
    expect(repository.get("fail-1")?.spec.props).toEqual({ mpn: "FAILUP" })
    expect(repository.get("already-1")?.digikey?.partNumber).toBe(PN)

    const explicit = await svc.relinkRepositoryParts({ ids: ["already-1", "nompn-1", "missing-id"] })
    expect(explicit.results.map((r) => r.status)).toEqual(["already", "no_mpn", "failed"])
    expect(explicit.already).toBe(1)
    expect(explicit.noMpn).toBe(1)
    expect(explicit.failed).toBe(1)
    await expect(svc.relinkRepositoryParts({ ids: Array.from({ length: 101 }, (_, i) => `p${i}`) })).rejects.toMatchObject({ status: 400 })
  })

  test("relinkRepositoryParts picks the lowest-price qty-1 cut-tape variant for a shared MPN", async () => {
    const dataDir = path.join(root, "relink-qty1")
    const repository = await seedRepositoryEntries(dataDir, [
      { id: "relay-1", spec: partSpec("relay-1", "Relay", { mpn: "EE2-5TNUH-L" }) },
    ])
    const { fetch } = makeFetch((url, init) => {
      if (url.includes("/keyword") && String(init.body ?? "").includes("EE2-5TNUH-L")) {
        return jsonResponse(
          searchRaw([
            packagingRaw("EE2-5TNUH-L", [
              { partNumber: "399-11020-2-ND", breaks: [{ quantity: 500, unitPrice: 2.30172 }], stock: 5000 },
              { partNumber: "399-11020-1-ND", breaks: [{ quantity: 1, unitPrice: 3.14 }, { quantity: 10, unitPrice: 2.9 }], stock: 100 },
              { partNumber: "399-11020-6-ND", breaks: [{ quantity: 1, unitPrice: 3.25 }], stock: 900 },
            ]),
          ]),
        )
      }
      if (url.includes("/productdetails")) {
        const decoded = decodeURIComponent(url.split("/search/")[1].split("/productdetails")[0])
        return jsonResponse(productRaw({ partNumber: decoded, mpn: "EE2-5TNUH-L" }))
      }
      return undefined
    })
    const svc = service({ dataDir, fetch, repository })
    const result = await svc.relinkRepositoryParts({})
    expect(result).toMatchObject({ linked: 1, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 })
    expect(result.results[0]).toMatchObject({ id: "relay-1", status: "linked", partNumber: "399-11020-1-ND", autoChosen: true })
    expect(repository.get("relay-1")?.digikey?.partNumber).toBe("399-11020-1-ND")
  })

  test("relinkRepositoryParts picks the smallest first break quantity when no variant is qty-1", async () => {
    const dataDir = path.join(root, "relink-minqty")
    const repository = await seedRepositoryEntries(dataDir, [
      { id: "bulk-1", spec: partSpec("bulk-1", "Bulk Part", { mpn: "BULKMPN" }) },
    ])
    const { fetch } = makeFetch((url, init) => {
      if (url.includes("/keyword") && String(init.body ?? "").includes("BULKMPN")) {
        return jsonResponse(
          searchRaw([
            packagingRaw("BULKMPN", [
              { partNumber: "296-BULK-3-ND", breaks: [{ quantity: 500, unitPrice: 0.9 }], stock: 1000 },
              { partNumber: "296-BULK-2-ND", breaks: [{ quantity: 3000, unitPrice: 0.76856 }], stock: 9000 },
              { partNumber: "296-BULK-1-ND", breaks: [{ quantity: 100, unitPrice: 1.2 }], stock: 50 },
            ]),
          ]),
        )
      }
      if (url.includes("/productdetails")) {
        const decoded = decodeURIComponent(url.split("/search/")[1].split("/productdetails")[0])
        return jsonResponse(productRaw({ partNumber: decoded, mpn: "BULKMPN" }))
      }
      return undefined
    })
    const svc = service({ dataDir, fetch, repository })
    const result = await svc.relinkRepositoryParts({})
    expect(result).toMatchObject({ linked: 1, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 })
    expect(result.results[0]).toMatchObject({ id: "bulk-1", status: "linked", partNumber: "296-BULK-1-ND", autoChosen: true })
    expect(repository.get("bulk-1")?.digikey?.partNumber).toBe("296-BULK-1-ND")
  })

  test("relinkRepositoryParts switches to the preferred productdetails variation and caches its price breaks", async () => {
    const dataDir = path.join(root, "relink-productdetails")
    const repository = await seedRepositoryEntries(dataDir, [
      { id: "uln-1", spec: partSpec("uln-1", "ULN2803", { mpn: "ULN2803ADWR" }) },
      { id: "manual-tr", spec: partSpec("manual-tr", "Manual TR", {}) },
    ])
    const ulnRaw = {
      Product: {
        ManufacturerProductNumber: "ULN2803ADWR",
        Manufacturer: { Name: "Texas Instruments" },
        Description: { ProductDescription: "Darlington transistor array" },
        ProductUrl: "https://www.digikey.com/en/products/detail/texas-instruments/ULN2803ADWR/296-15777-1-ND",
        DatasheetUrl: PDF_URL,
        Parameters: [
          { ParameterText: "Package / Case", ValueText: "20-SOIC (0.295\", 7.50mm Width)" },
          { ParameterText: "Supplier Device Package", ValueText: "20-SOIC" },
        ],
        ProductVariations: [
          { DigiKeyProductNumber: "296-15777-2-ND", PackageType: { Name: "Tape & Reel (TR)" }, QuantityAvailable: 2000, StandardPricing: [{ BreakQuantity: 2000, UnitPrice: 0.5365 }] },
          { DigiKeyProductNumber: "296-15777-1-ND", PackageType: { Name: "Cut Tape (CT)" }, QuantityAvailable: 500, StandardPricing: [{ BreakQuantity: 1, UnitPrice: 0.9 }, { BreakQuantity: 10, UnitPrice: 0.8 }] },
          { DigiKeyProductNumber: "296-15777-6-ND", PackageType: { Name: "Digi-Reel" }, QuantityAvailable: 200, StandardPricing: [{ BreakQuantity: 1, UnitPrice: 1.0 }] },
        ],
      },
    }
    const searchOnlyTr = {
      Product: {
        ...ulnRaw.Product,
        ProductVariations: [ulnRaw.Product.ProductVariations[0]],
      },
    }
    const { fetch, calls } = makeFetch((url, init) => {
      if (url.includes("/keyword") && String(init.body ?? "").includes("ULN2803ADWR")) return jsonResponse(searchRaw([searchOnlyTr]))
      if (url.includes("/productdetails")) return jsonResponse(ulnRaw)
      return undefined
    })
    const svc = service({ dataDir, fetch, repository })
    const result = await svc.relinkRepositoryParts({})
    expect(result).toMatchObject({ linked: 1, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 })
    expect(result.results.find((r) => r.id === "uln-1")).toMatchObject({
      id: "uln-1",
      status: "linked",
      partNumber: "296-15777-1-ND",
      autoChosen: true,
    })
    const linked = repository.get("uln-1")!
    expect(linked.digikey?.partNumber).toBe("296-15777-1-ND")
    expect(linked.spec.props.package).toBe("20-SOIC")
    expect(calls.filter((c) => c.url.includes("/productdetails"))).toHaveLength(1)
    expect(calls.filter((c) => c.url.includes("/keyword"))).toHaveLength(1)

    const cached = await svc.getProduct("296-15777-1-ND")
    expect(cached.cached).toBe(true)
    expect(cached.product.partNumber).toBe("296-15777-1-ND")
    expect(cached.product.priceBreaks).toEqual([
      { quantity: 1, unitPriceUsd: 0.9, currency: "USD" },
      { quantity: 10, unitPriceUsd: 0.8, currency: "USD" },
    ])
    expect(calls.filter((c) => c.url.includes("/productdetails"))).toHaveLength(1)
    expect(calls.filter((c) => c.url === PDF_URL)).toHaveLength(1)

    const store = new DigiKeyStore({ dataDir })
    try {
      const aliases = store.readAliases()
      expect(aliases["296-15777-2-ND"]).toBe("296-15777-1-ND")
      expect(aliases["296-15777-1-ND"]).toBe("296-15777-1-ND")
      expect(aliases["ULN2803ADWR"]).toBe("296-15777-1-ND")
      expect(store.readRawProduct("296-15777-1-ND")).toMatchObject({ Product: { ManufacturerProductNumber: "ULN2803ADWR" } })
      expect(store.readProduct("296-15777-1-ND")?.partNumber).toBe("296-15777-1-ND")
      expect(store.readProduct("296-15777-2-ND")).toBeNull()
    } finally {
      store.close()
    }

    const manualTr = await svc.getProduct("296-15777-2-ND")
    expect(manualTr.product.partNumber).toBe("296-15777-2-ND")
    expect(manualTr.product.priceBreaks).toEqual([{ quantity: 2000, unitPriceUsd: 0.5365, currency: "USD" }])
    expect(calls.filter((c) => c.url.includes("/productdetails"))).toHaveLength(2)
    const manualSave = await svc.linkRepositoryPart("manual-tr", {
      partNumber: "296-15777-2-ND",
      entry: { id: "manual-tr", spec: partSpec("manual-tr", "Manual TR", { mpn: "ULN2803ADWR" }), model: null },
    })
    expect(manualSave.entry.digikey?.partNumber).toBe("296-15777-2-ND")
  })

  test("module product without Package / Case keeps package null, packaging Box and relink leaves spec.props.package unset", async () => {
    const dataDir = path.join(root, "module-package")
    const repository = await seedRepositoryEntries(dataDir, [
      { id: "module-1", spec: partSpec("module-1", "RF Module", { mpn: "MODULEMPN" }) },
    ])
    const moduleProduct = {
      ManufacturerProductNumber: "MODULEMPN",
      Manufacturer: { Name: "Module Maker" },
      Description: { ProductDescription: "RF transceiver module" },
      ProductUrl: "https://www.digikey.com/en/products/detail/x/MOD-BOX-ND",
      DatasheetUrl: PDF_URL,
      Parameters: [
        { ParameterText: "Supplier Device Package", ValueText: "LGA-8" },
      ],
      ProductVariations: [
        { DigiKeyProductNumber: "MOD-BOX-ND", PackageType: { Name: "Box" }, QuantityAvailable: 5, StandardPricing: [{ BreakQuantity: 1, UnitPrice: 12.5 }] },
      ],
    }
    const moduleRaw = { Product: moduleProduct }
    const searchResults = normalizeDigiKeySearch({ ProductSearch: { Products: [moduleProduct] } }, "MODULEMPN", "MODULEMPN", 10)
    expect(searchResults[0].package).toBeNull()
    expect(searchResults[0].packaging).toBe("Box")
    const normalized = normalizeDigiKeyProduct(moduleRaw)
    expect(normalized.package).toBeNull()
    expect(normalized.packaging).toBe("Box")
    expect(normalized.supplierDevicePackage).toBe("LGA-8")

    const { fetch } = makeFetch((url, init) => {
      if (url.includes("/keyword") && String(init.body ?? "").includes("MODULEMPN")) return jsonResponse(searchRaw([moduleRaw]))
      if (url.includes("/productdetails")) return jsonResponse(moduleRaw)
      return undefined
    })
    const svc = service({ dataDir, fetch, repository })
    const result = await svc.relinkRepositoryParts({})
    expect(result).toMatchObject({ linked: 1, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 })
    expect(result.results[0]).toMatchObject({ id: "module-1", status: "linked", partNumber: "MOD-BOX-ND" })
    const linked = repository.get("module-1")!
    expect(linked.digikey?.partNumber).toBe("MOD-BOX-ND")
    expect(linked.spec.props).not.toHaveProperty("package")
    const cached = await svc.getProduct("MOD-BOX-ND")
    expect(cached.cached).toBe(true)
    expect(cached.product.package).toBeNull()
    expect(cached.product.packaging).toBe("Box")
  })

  test("relinkRepositoryParts matches a repository MPN with a parenthetical suffix to the stripped DigiKey MPN", async () => {
    const dataDir = path.join(root, "relink-mpn-suffix")
    const repository = await seedRepositoryEntries(dataDir, [
      { id: "jst-1", spec: partSpec("jst-1", "JST Header", { mpn: "B5B-PH-K-S(LF)(SN)" }) },
    ])
    const jstPn = "455-1707-ND"
    const { fetch } = makeFetch((url, init) => {
      if (url.includes("/keyword") && String(init.body ?? "").includes("B5B-PH-K-S")) {
        return jsonResponse(searchRaw([productRaw({ partNumber: jstPn, mpn: "B5B-PH-K-S", unitPrice: 0.25 })]))
      }
      if (url.includes("/productdetails")) {
        return jsonResponse(productRaw({ partNumber: jstPn, mpn: "B5B-PH-K-S", unitPrice: 0.25 }))
      }
      return undefined
    })
    const svc = service({ dataDir, fetch, repository })
    const result = await svc.relinkRepositoryParts({ ids: ["jst-1"] })
    expect(result).toMatchObject({ linked: 1, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 })
    expect(result.results[0]).toMatchObject({ id: "jst-1", status: "linked", partNumber: jstPn })
    const linked = repository.get("jst-1")!
    expect(linked.digikey?.partNumber).toBe(jstPn)
    expect(linked.digikey?.mpn).toBe("B5B-PH-K-S")
    expect(linked.spec.props.mpn).toBe("B5B-PH-K-S(LF)(SN)")
    await expect(svc.resolveByQuery("B6B-PH-K-S(LF)(SN)")).rejects.toMatchObject({ status: 404, code: "not_found" })
  })

  test("manual link route still returns 409 with candidates for an ambiguous MPN", async () => {
    const dataDir = path.join(root, "manual-ambiguous")
    const repository = await seedRepositoryEntries(dataDir, [{ id: "manual-1", spec: partSpec("manual-1", "Manual", {}) }])
    const svc = service({ dataDir, fetch: makeFetch().fetch, repository })
    const server = await startRoutes(svc)
    try {
      const response = await fetch0(`${server.base}/api/parts/manual-1/digikey`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "AMBIG" }),
      })
      expect(response.status).toBe(409)
      expect(response.body).toMatchObject({ code: "ambiguous", candidates: expect.any(Array) })
      expect((response.body.candidates as unknown[]).length).toBeGreaterThan(1)
      expect(repository.get("manual-1")?.digikey).toBeUndefined()
    } finally {
      await server.close()
    }
  })

  test("relinkBoardParts saves missing project parts with stable ids, skips built-ins and same-MPN entries, then links", async () => {
    const dataDir = path.join(root, "relink-board")
    const repository = await seedRepositoryEntries(dataDir, [{ id: "repo_existing-1", spec: partSpec("repo_existing-1", "Existing", { mpn: MPN }) }])
    const tpsPn = "296-TPS-ND"
    const { fetch } = makeFetch((url, init) => {
      if (url.includes("/keyword") && String(init.body ?? "").includes("TPS61040DBVR")) {
        return jsonResponse(searchRaw([productRaw({ partNumber: tpsPn, mpn: "TPS61040DBVR" })]))
      }
      if (url.includes("/productdetails")) {
        const decoded = decodeURIComponent(url.split("/search/")[1].split("/productdetails")[0])
        if (decoded === tpsPn) return jsonResponse(productRaw({ partNumber: tpsPn, mpn: "TPS61040DBVR" }))
      }
      return undefined
    })
    let project = createProject("Board")
    project = addComponent(project, "resistor", { ref: "R1" }).project
    project = {
      ...project,
      parts: [
        partSpec("repo_existing-1", "Existing", { mpn: MPN }),
        partSpec("board_new-abc", "New Board Part", { mpn: "TPS61040DBVR" }),
        partSpec("board_dup-xyz", "Duplicate Mpn", { mpn: MPN }),
        partSpec("board_suffix-abc", "Suffix Mpn", { mpn: `${MPN}(LF)(SN)` }),
        partSpec("board_nompn-1", "No Mpn", {}),
      ],
    }
    const svc = service({ dataDir, fetch, repository, projectReader: async (id) => (id === "board-1" ? project : null) })
    const result = await svc.relinkBoardParts({ projectId: "board-1" })
    expect(result.saved).toBe(1)
    expect(result.savedIds).toEqual(["board_new-abc"])
    expect(result.linked).toBe(2)
    expect(result.failed).toBe(0)
    expect(repository.get("board_dup-xyz")).toBeNull()
    expect(repository.get("board_suffix-abc")).toBeNull()
    expect(repository.get("board_nompn-1")).toBeNull()
    expect(repository.get("resistor")).toBeNull()
    expect(repository.get("board_new-abc")?.id).toBe("board_new-abc")
    expect(repository.get("board_new-abc")?.digikey?.partNumber).toBe(tpsPn)
    expect(repository.get("board_new-abc")?.spec.props).toMatchObject({ mpn: "TPS61040DBVR", manufacturer: "Texas Instruments" })
    expect(repository.get("repo_existing-1")?.digikey?.partNumber).toBe(PN)
    await expect(svc.relinkBoardParts({ projectId: "" })).rejects.toMatchObject({ status: 400 })
    await expect(svc.relinkBoardParts({ projectId: "missing" })).rejects.toMatchObject({ status: 404 })
  })

  test("relink and relink-board routes return the service results and reject wrong methods", async () => {
    const dataDir = path.join(root, "relink-routes")
    const repository = await seedRepositoryEntries(dataDir, [{ id: "single-1", spec: partSpec("single-1", "Single", { mpn: MPN }) }])
    const project = { ...createProject("Board"), parts: [partSpec("single-1", "Single", { mpn: MPN })] }
    const svc = service({ dataDir, fetch: makeFetch().fetch, repository, projectReader: async (id) => (id === "board-1" ? project : null) })
    const server = await startRoutes(svc)
    try {
      const relink = await fetch0(`${server.base}/api/parts/relink`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
      expect(relink.status).toBe(200)
      expect(relink.body).toMatchObject({ linked: 1, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 })
      const board = await fetch0(`${server.base}/api/parts/relink-board`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: "board-1" }),
      })
      expect(board.status).toBe(200)
      expect(board.body).toMatchObject({ saved: 0, savedIds: [] })
      const wrongMethod = await fetch0(`${server.base}/api/parts/relink`)
      expect(wrongMethod.status).toBe(405)
    } finally {
      await server.close()
    }
  })
})

async function startRoutes(svc: DigiKeyService) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    const handled = await handleDigiKeyRequest(req, res, url, svc)
    if (!handled) {
      res.writeHead(404, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Not found." }))
    }
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

const jsonOf = async (response: Response) => (await response.json()) as Record<string, unknown>

describe("DigiKey HTTP routes", () => {
  test("status, search cache, product, recheck, datasheet headers, link/recheck/unlink and validation errors", async () => {
    const dataDir = path.join(root, "routes")
    const repository = await seedRepository(dataDir)
    const stub = makeFetch()
    const svc = service({ dataDir, fetch: stub.fetch, repository })
    const server = await startRoutes(svc)
    try {
      const status = await fetch0(`${server.base}/api/digikey/status`)
      expect(status.status).toBe(200)
      expect(status.body).toMatchObject({ configured: true, partCacheCount: 0, searchCacheCount: 0, datasheetCacheCount: 0 })
      expect(JSON.stringify(status.body)).not.toContain("test-secret")

      const badSearch = await fetch0(`${server.base}/api/digikey/search?q=`)
      expect(badSearch.status).toBe(400)
      const search1 = await fetch0(`${server.base}/api/digikey/search?q=ADS1115&limit=5`)
      expect(search1.status).toBe(200)
      expect(search1.body).toMatchObject({ cached: false, stale: false, warning: null })
      expect((search1.body.results as unknown[]).length).toBe(1)
      const search2 = await fetch0(`${server.base}/api/digikey/search?q=ADS1115&limit=5`)
      expect(search2.body).toMatchObject({ cached: true })
      expect(stub.calls.filter((c) => c.url.includes("/keyword"))).toHaveLength(1)
      const recheckSearch = await fetch0(`${server.base}/api/digikey/search?q=ADS1115&limit=5&recheck=true`)
      expect(recheckSearch.body).toMatchObject({ cached: false })
      expect(stub.calls.filter((c) => c.url.includes("/keyword"))).toHaveLength(2)

      const badPart = await fetch0(`${server.base}/api/digikey/parts/${encodeURIComponent("bad!")}`)
      expect(badPart.status).toBe(400)
      const product = await fetch0(`${server.base}/api/digikey/parts/${encodeURIComponent(PN)}`)
      expect(product.status).toBe(200)
      const productBody = product.body as { product: { partNumber: string; datasheet: { sha256: string } }; cached: boolean }
      expect(productBody.product.partNumber).toBe(PN)
      expect(productBody.cached).toBe(false)
      const productAgain = await fetch0(`${server.base}/api/digikey/parts/${encodeURIComponent(PN)}`)
      expect(productAgain.body).toMatchObject({ cached: true })
      const productRecheck = await fetch0(`${server.base}/api/digikey/parts/${encodeURIComponent(PN)}/recheck`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      expect(productRecheck.status).toBe(200)
      expect(productRecheck.body).toMatchObject({ cached: false, stale: false })

      const sha = productBody.product.datasheet.sha256
      const pdf = await fetch(`${server.base}/api/digikey/datasheets/${sha}.pdf`)
      expect(pdf.status).toBe(200)
      expect(pdf.headers.get("content-type")).toBe("application/pdf")
      expect(pdf.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
      expect(pdf.headers.get("content-disposition")).toMatch(/^inline; filename=".*-datasheet\.pdf"$/)
      expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString("latin1")).toBe("%PDF-")
      const badSha = await fetch0(`${server.base}/api/digikey/datasheets/${"z".repeat(64)}.pdf`)
      expect(badSha.status).toBe(400)
      const missingSha = await fetch0(`${server.base}/api/digikey/datasheets/${"a".repeat(64)}.pdf`)
      expect(missingSha.status).toBe(404)

      const link = await fetch0(`${server.base}/api/parts/test_repo_part-abc123/digikey`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: MPN }),
      })
      expect(link.status).toBe(200)
      expect(link.body).toMatchObject({ created: true, cached: true })
      const entry = link.body.entry as { digikey: { partNumber: string } }
      expect(entry.digikey.partNumber).toBe(PN)
      const keepLink = await fetch0(`${server.base}/api/parts/test_repo_part-abc123/digikey`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      expect(keepLink.status).toBe(200)
      expect((keepLink.body.entry as { digikey: { partNumber: string } }).digikey.partNumber).toBe(PN)
      const missingPart = await fetch0(`${server.base}/api/parts/no-such/digikey`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: MPN }),
      })
      expect(missingPart.status).toBe(404)

      const partRecheck = await fetch0(`${server.base}/api/parts/test_repo_part-abc123/digikey/recheck`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      expect(partRecheck.status).toBe(200)
      expect(partRecheck.body).toMatchObject({ stale: false, warning: null })
      // A fresh server read of the repository sees the saved link and recheck metadata.
      const reopened = new PartsRepository(dataDir, path.join(dataDir, "models"), path.join(dataDir, "seed"))
      await reopened.open()
      const persistedLink = reopened.get("test_repo_part-abc123")?.digikey
      expect(persistedLink?.partNumber).toBe(PN)
      expect(persistedLink?.datasheetSha256).toBe(sha)
      expect(persistedLink?.recheckedAt).toBeGreaterThan(0)
      expect(persistedLink?.lastError).toBeNull()
      const batch = await fetch0(`${server.base}/api/digikey/recheck`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repositoryPartIds: ["test_repo_part-abc123", "missing-part"], partNumbers: [PN] }),
      })
      expect(batch.status).toBe(200)
      expect(batch.body).toMatchObject({ refreshed: 1, failed: 0, unlinked: 1 })

      const unlink = await fetch0(`${server.base}/api/parts/test_repo_part-abc123/digikey`, { method: "DELETE" })
      expect(unlink.status).toBe(200)
      expect((unlink.body.entry as { digikey?: unknown }).digikey).toBeUndefined()
      const unlinkAgain = await fetch0(`${server.base}/api/parts/test_repo_part-abc123/digikey`, { method: "DELETE" })
      expect(unlinkAgain.status).toBe(200)
      const reopenedAfterUnlink = new PartsRepository(dataDir, path.join(dataDir, "models"), path.join(dataDir, "seed"))
      await reopenedAfterUnlink.open()
      expect(reopenedAfterUnlink.get("test_repo_part-abc123")?.digikey).toBeUndefined()
      expect(reopenedAfterUnlink.get("test_repo_part-abc123")?.spec.name).toBe("Test Repo Part")
      const unlinkedRecheck = await fetch0(`${server.base}/api/parts/test_repo_part-abc123/digikey/recheck`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      expect(unlinkedRecheck.status).toBe(409)
      expect(unlinkedRecheck.body).toMatchObject({ code: "unlinked" })
      const badLink = await fetch0(`${server.base}/api/parts/test_repo_part-abc123/digikey`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      expect(badLink.status).toBe(400)
    } finally {
      await server.close()
    }
  })

  test("unconfigured routes return 503 for misses and still serve cached products", async () => {
    const dataDir = path.join(root, "unconfigured-routes")
    const first = service({ dataDir, fetch: makeFetch().fetch })
    await first.getProduct(PN)
    await first.search("ADS1115")
    const svc = service({ dataDir, configured: false, fetch: makeFetch().fetch })
    const server = await startRoutes(svc)
    try {
      const status = await fetch0(`${server.base}/api/digikey/status`)
      expect(status.body.configured).toBe(false)
      const miss = await fetch0(`${server.base}/api/digikey/search?q=UNCACHED`)
      expect(miss.status).toBe(503)
      expect(miss.body).toMatchObject({ code: "not_configured" })
      const cached = await fetch0(`${server.base}/api/digikey/parts/${encodeURIComponent(PN)}`)
      expect(cached.status).toBe(200)
      expect(cached.body).toMatchObject({ cached: true })
    } finally {
      await server.close()
    }
  })
})

async function fetch0(url: string, init?: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, init)
  const body = await jsonOf(response)
  return { status: response.status, body }
}
