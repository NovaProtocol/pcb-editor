import { afterEach, describe, expect, test } from "vitest"
import { bomCsv, bomLines, BOM_HEADER } from "../src/export/bom"
import { costTotals, lineCost, parseCustomPrice, priceBreakFor, round2, round4, unitPriceText } from "../src/model/digikeyCost"
import { isDigiKeyMpnMatch, normalizeDigiKeyMpn, type CachedDigiKeyProduct, type DigiKeyPriceBreak } from "../src/model/digikey"
import { customPartId } from "../src/model/customParts"
import { addComponent, createProject } from "../src/model/ops"
import { installRepositoryEntries, parseRepositoryEntry, type RepositoryPartEntry } from "../src/model/partsRepository"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import type { CustomPartSpec } from "../src/model/types"
import { connectDigiKeySource, loadBomPricing, useDigiKey, type DigiKeySource } from "../src/store/digikey"
import { connectPartsRepository } from "../src/store/partsRepository"

const nm = (quantity: number, unitPriceUsd: number): DigiKeyPriceBreak => ({ quantity, unitPriceUsd, currency: "USD" })
const BREAKS: DigiKeyPriceBreak[] = [nm(1, 2.31), nm(10, 2.05), nm(100, 1.5), nm(1000, 1.1)]

afterEach(() => {
  connectDigiKeySource(null)
  connectPartsRepository(null)
  installRepositoryEntries([])
})

describe("DigiKey pricing math", () => {
  test("selects the largest price break at or below the batch quantity", () => {
    expect(priceBreakFor([nm(10, 2.05)], 1)).toBeNull()
    expect(priceBreakFor([nm(5, 3), nm(10, 2)], 10)).toEqual(nm(10, 2))
    expect(priceBreakFor(BREAKS, 1)).toEqual(nm(1, 2.31))
    expect(priceBreakFor(BREAKS, 10)).toEqual(nm(10, 2.05))
    expect(priceBreakFor(BREAKS, 15)).toEqual(nm(10, 2.05))
    expect(priceBreakFor(BREAKS, 100)).toEqual(nm(100, 1.5))
    expect(priceBreakFor(BREAKS, 2500)).toEqual(nm(1000, 1.1))
    expect(priceBreakFor([], 5)).toBeNull()
  })

  test("batch qty multiplies per-board refs by boardCount, line costs round to 2 decimals and per-board keeps 4", () => {
    const product = { priceBreaks: BREAKS } as CachedDigiKeyProduct
    const cost = lineCost(2, 10, product, true)
    expect(cost).toMatchObject({ status: "priced", qtyPerBoard: 2, batchQty: 20, unitPriceUsd: 2.05, lineBatchCostUsd: 41, lineBoardCostUsd: 4.1 })
    // 7 * 0.0125 = 0.0875 rounds to 0.09.
    const small = lineCost(7, 1, { priceBreaks: [nm(1, 0.0125)] } as CachedDigiKeyProduct, true)
    expect(small.lineBatchCostUsd).toBe(0.09)
    expect(small.lineBoardCostUsd).toBe(0.09)
    // 21 * 0.002 = 0.042 rounds to 0.04; per board for 3 boards keeps 4 decimals: 0.0133.
    const split = lineCost(7, 3, { priceBreaks: [nm(1, 0.002)] } as CachedDigiKeyProduct, true)
    expect(split.lineBatchCostUsd).toBe(0.04)
    expect(split.lineBoardCostUsd).toBe(0.0133)
    expect(round2(0.005)).toBe(0.01)
    expect(round4(1.23456)).toBe(1.2346)
  })

  test("a manual price overrides DigiKey data, keeps the same rounding and counts as priced", () => {
    const product = { priceBreaks: [nm(10, 1)] } as CachedDigiKeyProduct
    const custom = lineCost(2, 3, product, true, 6)
    expect(custom).toEqual({ status: "custom", qtyPerBoard: 2, batchQty: 6, unitPriceUsd: 6, lineBatchCostUsd: 36, lineBoardCostUsd: 12 })
    expect(lineCost(1, 1, null, false, 0)).toMatchObject({ status: "custom", unitPriceUsd: 0, lineBatchCostUsd: 0, lineBoardCostUsd: 0 })
    // 7 * 3 * 0.0125 = 0.2625 rounds to 0.26; per board keeps four decimals.
    const rounded = lineCost(7, 3, null, false, 0.0125)
    expect(rounded).toMatchObject({ status: "custom", lineBatchCostUsd: 0.26, lineBoardCostUsd: 0.0867 })
    expect(parseCustomPrice(" 6.00 ")).toBe(6)
    expect(parseCustomPrice("0")).toBe(0)
    expect(parseCustomPrice(".5")).toBe(0.5)
    for (const bad of ["", "-1", "1e2", "6,5", "abc", "Infinity", "NaN"]) expect(parseCustomPrice(bad)).toBeNull()

    const lines = [lineCost(1, 3, { priceBreaks: [nm(1, 1)] } as CachedDigiKeyProduct, true), custom, lineCost(1, 3, null, false)]
    const totals = costTotals(lines, 3)
    expect(totals.priced).toBe(2)
    expect(totals.notCounted).toBe(1)
    expect(totals.totalBatchCostUsd).toBe(39)
    expect(totals.totalBoardCostUsd).toBe(13)
    expect(totals.totalPricedQtyPerBoard).toBe(3)
    expect(totals.totalPricedBatchQty).toBe(9)
  })

  test("markers unlinked, missing and no price lines and totals divide the summed batch cost", () => {
    const priced = { priceBreaks: [nm(1, 0.01)] } as CachedDigiKeyProduct
    const lines = [
      lineCost(1, 3, priced, true),
      lineCost(1, 3, priced, true),
      lineCost(1, 3, null, true),
      lineCost(1, 3, null, false),
      lineCost(1, 3, { priceBreaks: [nm(10, 1)] } as CachedDigiKeyProduct, true),
    ]
    expect(lines.map((l) => l.status)).toEqual(["priced", "priced", "missing", "unlinked", "no price"])
    const totals = costTotals(lines, 3)
    expect(totals.totalBatchCostUsd).toBe(0.06)
    expect(totals.totalBoardCostUsd).toBe(0.02)
    expect(totals.priced).toBe(2)
    expect(totals.notCounted).toBe(3)
    expect(totals.totalPricedQtyPerBoard).toBe(2)
    expect(totals.totalPricedBatchQty).toBe(6)
    expect(unitPriceText(0.0125)).toBe("0.0125")
    expect(unitPriceText(2.31)).toBe("2.31")
  })
})

const BASE: Omit<CustomPartSpec, "id"> = {
  name: "Costed Part",
  description: "A tiny regulator",
  category: "ICs",
  refPrefix: "U",
  footprint: "soic8",
  pins: Array.from({ length: 8 }, (_, i) => ({ number: String(i + 1), name: `P${i + 1}`, kind: "passive" })),
  props: { mpn: "ADS1115IDGSR", datasheet: "https://example.test/ds.pdf" },
}
const COST_PART = customPartId(BASE)

function costedEntry(digikey?: RepositoryPartEntry["digikey"]): RepositoryPartEntry {
  return parseRepositoryEntry({
    id: COST_PART,
    spec: { id: COST_PART, ...BASE },
    ...(digikey ? { digikey } : {}),
  })
}

function costProduct(priceBreaks: DigiKeyPriceBreak[]): CachedDigiKeyProduct {
  return {
    version: 1,
    source: "digikey",
    partNumber: "296-34936-1-ND",
    mpn: "ADS1115IDGSR",
    manufacturer: "Texas Instruments",
    description: "IC ADC",
    package: "10-TSSOP",
    supplierDevicePackage: "10-VSSOP",
    footprint: "10-VSSOP",
    pinCount: 10,
    mountingType: "Surface Mount",
    dimensions: { lengthMm: 4.9, widthMm: 4.9, heightMm: null, raw: null },
    parameters: [],
    priceBreaks,
    currency: "USD",
    stock: 100,
    datasheet: { sourceUrl: null, sha256: null, bytes: null, contentType: null, fileName: null, cachePath: null, fetchedAt: null, status: "missing" },
    fetchedAt: 1,
    checkedAt: 1,
    lastError: null,
  }
}

describe("BOM CSV with pricing", () => {
  test("writes the 13 columns, priced and unlinked rows, and the two summary rows", () => {
    const link = { partNumber: "296-34936-1-ND", mpn: "ADS1115IDGSR", query: "ADS1115IDGSR", linkedAt: 100 }
    installRepositoryEntries([costedEntry(link)])
    let project = createProject("Costed")
    project = addComponent(project, COST_PART, { ref: "U1" }).project
    project = addComponent(project, "resistor", { ref: "R1", props: { resistance: "10k" } }).project
    project = { ...project, boardCount: 10 }
    const products = new Map([["296-34936-1-ND", costProduct([nm(1, 2.31), nm(10, 2.05)])]])
    const csv = bomCsv(project, { boardCount: 10, products })
    const rows = csv.trimEnd().split("\n").map((line) => {
      // Tiny CSV parser for the quoting this test checks.
      const fields: string[] = []
      let cur = ""
      let quoted = false
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (quoted) {
          if (ch === '"' && line[i + 1] === '"') {
            cur += '"'
            i++
          } else if (ch === '"') quoted = false
          else cur += ch
        } else if (ch === '"') quoted = true
        else if (ch === ",") {
          fields.push(cur)
          cur = ""
        } else cur += ch
      }
      fields.push(cur)
      return fields
    })
    expect(rows[0]).toEqual([...BOM_HEADER])
    expect(rows[0]).toHaveLength(13)
    const u1 = rows.find((r) => r[0] === "U1")!
    expect(u1).toHaveLength(13)
    expect(u1[1]).toBe("1")
    expect(u1[2]).toBe("10")
    expect(u1[6]).toBe("ADS1115IDGSR")
    expect(u1[7]).toBe("296-34936-1-ND")
    expect(u1[8]).toBe("2.05")
    expect(u1[9]).toBe("2.05")
    expect(u1[10]).toBe("20.50")
    expect(u1[11]).toBe("priced")
    const r1 = rows.find((r) => r[0] === "R1")!
    expect(r1[7]).toBe("")
    expect(r1[8]).toBe("")
    expect(r1[9]).toBe("")
    expect(r1[10]).toBe("")
    expect(r1[11]).toBe("unlinked")
    const totalRow = rows[rows.length - 2]
    expect(totalRow).toHaveLength(13)
    expect(totalRow[0]).toBe("TOTAL COMPONENT COST (10 boards)")
    expect(totalRow[2]).toBe("10")
    expect(totalRow[9]).toBe("2.05")
    expect(totalRow[10]).toBe("20.50")
    expect(totalRow[11]).toBe("1 priced, 1 not counted")
    const boardRow = rows[rows.length - 1]
    expect(boardRow).toHaveLength(13)
    expect(boardRow[0]).toBe("COMPONENT COST PER BOARD")
    expect(boardRow[2]).toBe("1")
    expect(boardRow[9]).toBe("2.05")
    expect(boardRow[12]).toBe("Batch total 20.50 / 10 boards")
    installRepositoryEntries([])
  })

  test("prices a line by props.price, keeps the Properties entry, empties DigiKey PN and writes custom status", () => {
    let project = createProject("Custom priced")
    project = addComponent(project, "resistor", { ref: "R1", props: { resistance: "10k", price: "6.00" } }).project
    project = addComponent(project, "resistor", { ref: "R2", props: { resistance: "10k", price: "6.00" } }).project
    const csv = bomCsv(project, { boardCount: 2 })
    const rows = csv.trimEnd().split("\n")
    const line = rows.find((row) => row.startsWith('"R1, R2"'))!
    expect(line).toContain("price=6.00")
    expect(line).toContain(",,6,12.00,24.00,custom,Fixed resistor")
    expect(rows[rows.length - 2]).toContain(',24.00,"1 priced, 0 not counted",')
    expect(rows[rows.length - 1]).toContain("Batch total 24.00 / 2 boards")
    // An explicit DigiKey link and product with no qty-1 break do not override the manual price.
    const link = { partNumber: "296-34936-1-ND", mpn: "ADS1115IDGSR", query: "ADS1115IDGSR", linkedAt: 100 }
    installRepositoryEntries([costedEntry(link)])
    let linked = createProject("Custom over linked")
    linked = addComponent(linked, COST_PART, { ref: "U1", props: { price: "6.00" } }).project
    const products = new Map([["296-34936-1-ND", costProduct([nm(10, 1)])]])
    const linkedCsv = bomCsv(linked, { boardCount: 1, products })
    const u1 = linkedCsv.trimEnd().split("\n").find((row) => row.startsWith("U1,"))!
    expect(u1).toContain("ADS1115IDGSR,,6,6.00,6.00,custom,")
    expect(u1).not.toContain("296-34936-1-ND")
    expect(linkedCsv).toContain("1 priced, 0 not counted")
    installRepositoryEntries([])
  })

  test("excludes props.excludeFromBom truthy values from bomLines and BOM CSV but keeps falsy ones", () => {
    for (const value of ["1", "true", "TRUE", "yes", "Yes", " true "]) {
      let project = createProject("Excluded")
      project = addComponent(project, "resistor", { ref: "R1", props: { resistance: "10k", excludeFromBom: value } }).project
      project = addComponent(project, "resistor", { ref: "R2", props: { resistance: "22k" } }).project
      expect(bomLines(project).map((line) => line.refs)).toEqual([["R2"]])
      const csv = bomCsv(project)
      expect(csv).not.toContain("R1")
      expect(csv).toContain("R2")
      // The component stays in the project.
      expect(project.components).toHaveLength(2)
      expect(project.components.some((c) => c.ref === "R1")).toBe(true)
    }
    for (const value of ["0", "false", "no", "exclude", ""]) {
      let project = createProject("Included")
      project = addComponent(project, "resistor", { ref: "R1", props: { resistance: "10k", excludeFromBom: value } }).project
      expect(bomLines(project).map((line) => line.refs)).toEqual([["R1"]])
    }
  })

  test("loadBomPricing skips excluded lines and does not look up manual prices through DigiKey", async () => {
    let searches = 0
    let products = 0
    const source = {
      status: async () => ({ configured: true, tokenCached: true, tokenExpiresAt: null, partCacheCount: 0, searchCacheCount: 0, datasheetCacheCount: 0, lastError: null }),
      search: async (query: string) => {
        searches += 1
        return { query, normalizedQuery: query.toUpperCase(), results: [], cached: false, fetchedAt: 1, stale: false, warning: null }
      },
      product: async () => {
        products += 1
        throw new Error("should not load a product")
      },
    } as unknown as DigiKeySource
    connectDigiKeySource(source)
    let project = createProject("No lookups")
    project = addComponent(project, "jst_ph_2", { ref: "J1", props: { mpn: "CUSTOM-MPN", price: "6.00" } }).project
    project = addComponent(project, "jst_ph_2", { ref: "J2", props: { mpn: "EXCLUDED-MPN", excludeFromBom: "yes" } }).project
    const csv = bomCsv(project, await loadBomPricing(project, 1))
    expect(searches).toBe(0)
    expect(products).toBe(0)
    const rows = csv.trimEnd().split("\n")
    expect(rows.some((row) => row.startsWith("J1,"))).toBe(true)
    expect(rows.some((row) => row.startsWith("J2,"))).toBe(false)
    expect(rows.find((row) => row.startsWith("J1,"))).toContain(",custom,")
    expect(csv).toContain("1 priced, 0 not counted")
  })

  test("shows missing and no price status, and zero totals when nothing is priced", () => {
    const link = { partNumber: "296-34936-1-ND", mpn: "ADS1115IDGSR", query: "ADS1115IDGSR", linkedAt: 100 }
    installRepositoryEntries([costedEntry(link)])
    let project = createProject("Unpriced")
    project = addComponent(project, COST_PART, { ref: "U1" }).project
    const missing = bomCsv(project, { boardCount: 2, products: new Map() })
    expect(missing).toContain("missing")
    expect(missing).toContain("TOTAL COMPONENT COST (2 boards)")
    expect(missing).toContain("0 priced, 1 not counted")
    expect(missing).toContain("COMPONENT COST PER BOARD,,0,,,,,,,0.00,,,Batch total 0.00 / 2 boards")
    const noPrice = bomCsv(project, { boardCount: 1, products: new Map([["296-34936-1-ND", costProduct([nm(50, 1)])]]) })
    expect(noPrice).toContain("no price")
    const absent = bomCsv(project)
    expect(absent.trimEnd().split("\n")[0]).toBe(BOM_HEADER.join(","))
    expect(absent).toContain("unlinked")
    installRepositoryEntries([])
  })
})

describe("BOM pricing by line MPN through cached DigiKey data", () => {
  const searchResult = (partNumber: string, mpn: string, quantity: number, unitPriceUsd: number) => ({
    partNumber,
    mpn,
    manufacturer: "JST",
    description: "JST PH header",
    package: null,
    pinCount: 2,
    stock: 100,
    unitPriceUsd,
    priceBreaks: [nm(quantity, unitPriceUsd)],
    datasheetAvailable: false,
  })
  const searchResponse = (query: string, results: ReturnType<typeof searchResult>[]) => ({
    query,
    normalizedQuery: query.toUpperCase(),
    results,
    cached: false,
    fetchedAt: 1,
    stale: false,
    warning: null,
  })
  const mpnProduct = (partNumber: string, mpn: string, priceBreaks: DigiKeyPriceBreak[]) => ({
    ...costProduct(priceBreaks),
    partNumber,
    mpn,
    description: "JST PH header",
    package: null,
    packaging: "Bag",
  })

  test("prices a built-in part without a repository entry by exact MPN, prefers the qty-1 lowest-price variant and caches in the client store", async () => {
    const MPN = "B2B-PH-K-S(LF)(SN)"
    const searches: { query: string; options?: { limit?: number; recheck?: boolean } }[] = []
    const products: string[] = []
    const chosen = mpnProduct("455-1721-1-ND", MPN, [nm(1, 0.14), nm(10, 0.1)])
    const source = {
      status: async () => ({ configured: true, tokenCached: true, tokenExpiresAt: null, partCacheCount: 0, searchCacheCount: 0, datasheetCacheCount: 0, lastError: null }),
      search: async (query: string, options?: { limit?: number; recheck?: boolean }) => {
        searches.push({ query, ...(options ? { options } : {}) })
        return searchResponse(query, [
          searchResult("455-1721-2-ND", MPN, 2000, 0.05),
          searchResult("455-1721-6-ND", MPN, 1, 0.16),
          searchResult("455-1721-1-ND", MPN.toLowerCase(), 1, 0.14),
          searchResult("455-1721-9-ND", "OTHER-MPN", 1, 0.01),
        ])
      },
      product: async (partNumber: string) => {
        products.push(partNumber)
        return { product: chosen, cached: true, stale: false, warning: null }
      },
    } as unknown as DigiKeySource
    connectDigiKeySource(source)
    let project = createProject("MPN Board")
    project = addComponent(project, "jst_ph_2", { ref: "J4", props: { mpn: MPN } }).project
    project = addComponent(project, "resistor", { ref: "R1", props: { resistance: "10k" } }).project

    const options = await loadBomPricing(project, 10)
    expect(searches).toEqual([{ query: MPN, options: { limit: 25 } }])
    expect(products).toEqual(["455-1721-1-ND"])
    expect(useDigiKey.getState().mpnLookups[normalizeDigiKeyMpn(MPN)]).toMatchObject({ status: "resolved", partNumber: "455-1721-1-ND", autoChosen: true })

    const csv = bomCsv(project, options)
    const rows = csv.trimEnd().split("\n")
    const j4 = rows.find((row) => row.startsWith("J4,"))!
    expect(j4).toContain(`,${MPN},455-1721-1-ND,0.1,0.10,1.00,priced,`)
    const r1 = rows.find((row) => row.startsWith("R1,"))!
    expect(r1).toContain(",,,,,unlinked,")
    expect(rows[rows.length - 2]).toContain(',0.10,1.00,"1 priced, 1 not counted",')

    // Repeated pricing/rerenders reuse the client store: no more search or product calls.
    const again = await loadBomPricing(project, 10)
    expect(bomCsv(project, again)).toBe(csv)
    expect(searches).toHaveLength(1)
    expect(products).toHaveLength(1)
  })

  test("matches a JST MPN with a parenthetical suffix to the stripped DigiKey MPN and rejects different bases or hyphen suffixes", async () => {
    const searches: string[] = []
    const products: string[] = []
    const source = {
      status: async () => ({ configured: true, tokenCached: true, tokenExpiresAt: null, partCacheCount: 0, searchCacheCount: 0, datasheetCacheCount: 0, lastError: null }),
      search: async (query: string) => {
        searches.push(query)
        if (query === "B4B-PH-K-S") return searchResponse(query, [searchResult("455-1799-ND", "B4B-PH-K-S-DK", 1, 0.25)])
        return searchResponse(query, [searchResult("455-1707-ND", "B5B-PH-K-S", 1, 0.25)])
      },
      product: async (partNumber: string) => {
        products.push(partNumber)
        return { product: mpnProduct(partNumber, "B5B-PH-K-S", [nm(1, 0.25)]), cached: true, stale: false, warning: null }
      },
    } as unknown as DigiKeySource
    connectDigiKeySource(source)

    expect(isDigiKeyMpnMatch("B5B-PH-K-S", "B5B-PH-K-S (RoHS)")).toBe(true)
    expect(isDigiKeyMpnMatch("B5B-PH-K-S", "B5B-PH-K-S[LF]")).toBe(true)
    expect(isDigiKeyMpnMatch("B5B-PH-K-S-DK", "B5B-PH-K-S(LF)(SN)")).toBe(false)
    expect(isDigiKeyMpnMatch("B6B-PH-K-S", "B5B-PH-K-S(LF)(SN)")).toBe(false)
    const lookup = await useDigiKey.getState().resolveMpn("B5B-PH-K-S(LF)(SN)")
    expect(lookup).toMatchObject({ status: "resolved", partNumber: "455-1707-ND" })
    expect(products).toEqual(["455-1707-ND"])
    let project = createProject("JST Board")
    project = addComponent(project, "jst_ph_5", { ref: "J1", props: { mpn: "B5B-PH-K-S(LF)(SN)" } }).project
    const csv = bomCsv(project, await loadBomPricing(project, 1))
    const j1 = csv.trimEnd().split("\n").find((row) => row.startsWith("J1,"))!
    expect(j1).toContain("B5B-PH-K-S(LF)(SN),455-1707-ND,0.25,0.25,0.25,priced,")
    expect(csv).toContain("1 priced, 0 not counted")
    expect(searches).toHaveLength(1)
    expect(products).toHaveLength(1)

    const wrongBase = await useDigiKey.getState().resolveMpn("B6B-PH-K-S(LF)(SN)")
    expect(wrongBase).toMatchObject({ status: "not_found", partNumber: null })
    const extraSuffix = await useDigiKey.getState().resolveMpn("B4B-PH-K-S")
    expect(extraSuffix).toMatchObject({ status: "not_found", partNumber: null })
    expect(searches).toEqual(["B5B-PH-K-S(LF)(SN)", "B6B-PH-K-S(LF)(SN)", "B4B-PH-K-S"])
  })

  test("keeps non-exact MPNs unlinked and product load failures missing without refetching cached negative lookups", async () => {
    let searches = 0
    let productCalls = 0
    const source = {
      status: async () => ({ configured: true, tokenCached: true, tokenExpiresAt: null, partCacheCount: 0, searchCacheCount: 0, datasheetCacheCount: 0, lastError: null }),
      search: async (query: string) => {
        searches += 1
        if (query === "FAILPROD") return searchResponse(query, [searchResult("FAIL-1-ND", "FAILPROD", 1, 0.2)])
        return searchResponse(query, [searchResult("WRONG-1-ND", "NOPE-OTHER", 1, 0.1)])
      },
      product: async () => {
        productCalls += 1
        throw new Error("DigiKey is down.")
      },
    } as unknown as DigiKeySource
    connectDigiKeySource(source)
    let project = createProject("Unresolved MPNs")
    project = addComponent(project, "jst_ph_5", { ref: "J1", props: { mpn: "NOPE-MPN" } }).project
    project = addComponent(project, "jst_ph_10", { ref: "J10", props: { mpn: "FAILPROD" } }).project
    const csv = bomCsv(project, await loadBomPricing(project, 1))
    const rows = csv.trimEnd().split("\n")
    expect(rows.find((row) => row.startsWith("J1,"))).toContain(",,,,,unlinked,")
    const j10 = rows.find((row) => row.startsWith("J10,"))!
    expect(j10).toContain("FAIL-1-ND")
    expect(j10).toContain(",missing,")
    expect(rows[rows.length - 2]).toContain("0 priced, 2 not counted")
    expect(searches).toBe(2)
    expect(productCalls).toBe(1)

    const again = bomCsv(project, await loadBomPricing(project, 1))
    expect(again).toBe(csv)
    expect(searches).toBe(2)
    expect(productCalls).toBe(1)
  })
})

describe("persistence shapes", () => {
  test("repository entries keep and validate their digikey link, and old entries load unchanged", () => {
    const linked = costedEntry({ partNumber: "296-34936-1-ND", mpn: "ADS1115IDGSR", manufacturer: "Texas Instruments", query: "ADS1115IDGSR", linkedAt: 10, recheckedAt: 20, datasheetSha256: "a".repeat(64), lastError: null })
    expect(linked.digikey).toEqual({
      partNumber: "296-34936-1-ND",
      mpn: "ADS1115IDGSR",
      manufacturer: "Texas Instruments",
      query: "ADS1115IDGSR",
      linkedAt: 10,
      recheckedAt: 20,
      datasheetSha256: "a".repeat(64),
      lastError: null,
    })
    const old = costedEntry()
    expect(old.digikey).toBeUndefined()
    expect(() => parseRepositoryEntry({ id: COST_PART, spec: { id: COST_PART, ...BASE }, digikey: { partNumber: "bad\u0001pn", mpn: "X", query: "X", linkedAt: 1 } })).toThrow(/control/)
    expect(() => parseRepositoryEntry({ id: COST_PART, spec: { id: COST_PART, ...BASE }, digikey: { partNumber: "X", mpn: "X", query: "X", linkedAt: Number.NaN } })).toThrow(/linkedAt/)
    expect(() => parseRepositoryEntry({ id: COST_PART, spec: { id: COST_PART, ...BASE }, digikey: { partNumber: "X", mpn: "X", query: "X", linkedAt: 1, datasheetSha256: "abc" } })).toThrow(/datasheetSha256/)
    expect(() => parseRepositoryEntry({ id: COST_PART, spec: { id: COST_PART, ...BASE }, digikey: "nope" })).toThrow(/digikey must be an object/)
  })

  test("project boardCount parses, defaults to 1 when absent or invalid, and omits 1 on write", () => {
    const origin = { id: "p1", createdAt: 1, updatedAt: 2 }
    const base = createProject("Boards")
    const withCount = { ...base, boardCount: 12 }
    expect(parseProjectFile(serializeProject(withCount), origin).boardCount).toBe(12)
    expect(JSON.parse(serializeProject(withCount)).project.boardCount).toBe(12)
    const one = { ...base, boardCount: 1 }
    const readOne = parseProjectFile(serializeProject(one), origin)
    expect(readOne.boardCount).toBeUndefined()
    expect(JSON.parse(serializeProject(readOne)).project).not.toHaveProperty("boardCount")
    for (const bad of [0, -3, 1.5, 100001, "10", null, Infinity]) {
      const read = parseProjectFile(serializeProject({ ...base, boardCount: bad } as never), origin)
      expect(read.boardCount).toBeUndefined()
    }
  })
})
