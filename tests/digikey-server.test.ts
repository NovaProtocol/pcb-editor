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

const service = (options: { fetch?: DigiKeyFetch; configured?: boolean; dataDir?: string; repository?: PartsRepository } = {}) =>
  new DigiKeyService({
    dataDir: options.dataDir ?? root,
    clientId: options.configured === false ? "" : "test-client",
    clientSecret: options.configured === false ? "" : "test-secret",
    now: () => now,
    log: () => {},
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.repository ? { repository: options.repository } : {}),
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
    const tokenFile = path.join(root, "digikey", "token.json")
    const tokenText = await readFile(tokenFile, "utf8")
    expect(tokenText).not.toContain("test-secret")
    expect(JSON.parse(tokenText)).toMatchObject({ version: 1, accessToken: "token-1", tokenType: "Bearer" })
    expect((await stat(tokenFile)).mode & 0o777).toBe(0o600)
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
    const raw = JSON.parse(await readFile(path.join(root, "digikey", "raw", `${createHash("sha256").update(PN).digest("hex")}.json`), "utf8"))
    expect(raw.Product.ManufacturerProductNumber).toBe(MPN)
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
    expect(datasheet.cachePath).toBe(`digikey/datasheets/${datasheet.sha256}.pdf`)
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
    expect(noDigits[0].package).toBe("Tape & Reel (TR)")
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
    expect(rechecked.product.datasheet.cachePath).toBe(`digikey/datasheets/${sha}.pdf`)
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
    expect(result.datasheet.cachePath).toMatch(/^digikey\/datasheets\/[a-f0-9]{64}\.pdf$/)
    expect(result.datasheet.storagePath).toBe(path.join(root, result.datasheet.cachePath!))
    expect(result.datasheet.apiUrl).toMatch(/^\/api\/digikey\/datasheets\/[a-f0-9]{64}\.pdf$/)
    expect(result.datasheet.agentUrl).toMatch(/^\/agent\/tok\/digikey\/datasheets\/[a-f0-9]{64}\.pdf$/)
    expect(calls.length).toBe(before)
    const again = await svc.readDatasheet({ partNumber: PN })
    expect(calls.length).toBe(before)
    expect(again.page).toBe(1)
    await expect(svc.readDatasheet({ partNumber: "296-NONE-ND" })).rejects.toMatchObject({ status: 404 })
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
      const badLink = await fetch0(`${server.base}/api/parts/test_repo_part-abc123/digikey`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      expect(badLink.status).toBe(400)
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
