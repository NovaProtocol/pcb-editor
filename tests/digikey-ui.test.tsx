// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CachedDigiKeyProduct, CachedDigiKeySearchResult, DigiKeyLinkErrorBody, DigiKeyProductResponse, DigiKeySearchResponse, DigiKeyStatus } from "../src/model/digikey"
import { customPartId, registerProjectParts } from "../src/model/customParts"
import { addComponent, createProject } from "../src/model/ops"
import { installRepositoryEntries, parseRepositoryEntry, type RepositoryPartEntry } from "../src/model/partsRepository"
import type { CustomPartSpec, Project } from "../src/model/types"
import { FabricationPanel } from "../src/panels/FabricationPanel"
import { LibraryPanel } from "../src/panels/LibraryPanel"
import { PartEditor } from "../src/panels/PartEditor"
import {
  connectDigiKeySource,
  DigiKeyClientError,
  repositoryEntryForPart,
  useDigiKey,
  type DigiKeyRelinkBoardResponse,
  type DigiKeyRelinkResponse,
  type DigiKeySource,
} from "../src/store/digikey"
import { connectPartsRepository, usePartsRepository, type PartsRepositorySource } from "../src/store/partsRepository"
import { projectApi, useProjectStore } from "../src/store/projectStore"
import { connectFabQuotes } from "../src/store/fabQuotes"
import { uiApi, useUi } from "../src/store/uiStore"
import { dockApi } from "../src/store/dock"
import { turnOnWorkstation } from "./workstation"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PN = "296-34936-1-ND"
const SHA = "a".repeat(64)

const BASE: Omit<CustomPartSpec, "id"> = {
  name: "Costed Sensor",
  description: "A test sensor with a DigiKey link",
  category: "Modules",
  refPrefix: "U",
  footprint: "sot23_5",
  pins: Array.from({ length: 5 }, (_, i) => ({ number: String(i + 1), name: `P${i + 1}`, kind: "passive" as const })),
  props: { mpn: "ADS1115IDGSR", datasheet: "https://example.test/ds.pdf" },
}
const PART: CustomPartSpec = { id: customPartId(BASE), ...BASE }
const RESISTOR = "resistor"

const link = (partNumber = PN) => ({ partNumber, mpn: "ADS1115IDGSR", manufacturer: "Texas Instruments", query: "ADS1115IDGSR", linkedAt: 1000, recheckedAt: 2000, datasheetSha256: SHA, lastError: null })

const entry = (digikey?: RepositoryPartEntry["digikey"]): RepositoryPartEntry =>
  parseRepositoryEntry({ id: PART.id, spec: PART, ...(digikey ? { digikey } : {}) })

function product(partNumber = PN, unitPriceUsd = 2.31, qty10 = 2.05): CachedDigiKeyProduct {
  return {
    version: 1,
    source: "digikey",
    partNumber,
    mpn: "ADS1115IDGSR",
    manufacturer: "Texas Instruments",
    description: "IC ADC 16BIT",
    productUrl: "https://www.digikey.com/en/products/detail/texas-instruments/ADS1115IDGSR/296-34936-1-ND",
    package: "10-TFSOP",
    supplierDevicePackage: "10-VSSOP",
    footprint: "10-VSSOP",
    pinCount: 10,
    mountingType: "Surface Mount",
    dimensions: { lengthMm: 4.9, widthMm: 4.9, heightMm: null, raw: null },
    parameters: [],
    priceBreaks: [
      { quantity: 1, unitPriceUsd, currency: "USD" },
      { quantity: 10, unitPriceUsd: qty10, currency: "USD" },
    ],
    currency: "USD",
    stock: 100,
    datasheet: { sourceUrl: "https://www.ti.com/lit/ds/symlink/ads1115.pdf", sha256: SHA, bytes: 100, contentType: "application/pdf", fileName: "ads1115.pdf", cachePath: `digikey/datasheets/${SHA}.pdf`, fetchedAt: 1, status: "cached" },
    fetchedAt: 1,
    checkedAt: 1,
    lastError: null,
  }
}

const status = (over: Partial<DigiKeyStatus> = {}): DigiKeyStatus => ({
  configured: true,
  tokenCached: true,
  tokenExpiresAt: Date.now() + 60_000,
  partCacheCount: 1,
  searchCacheCount: 0,
  datasheetCacheCount: 1,
  lastError: null,
  ...over,
})

type LinkBody = { query?: string; partNumber?: string | null; recheck?: boolean; entry?: RepositoryPartEntry }

interface Fixture {
  repo: PartsRepositorySource
  source: DigiKeySource
  entries: RepositoryPartEntry[]
  setEntries: (next: RepositoryPartEntry[]) => void
  calls: {
    link: [string, LinkBody][]
    recheck: string[]
    unlink: string[]
    batch: [string[], string[] | undefined]
    product: string[]
    search: { query: string; options?: { limit?: number; recheck?: boolean; signal?: AbortSignal } }[]
    repoList: number
    repoSave: RepositoryPartEntry[]
    relink: (string[] | undefined)[]
    relinkBoard: string[]
  }
  setProduct: (partNumber: string, value: CachedDigiKeyProduct) => void
  linkImpl?: (id: string, body: LinkBody) => Promise<{ entry: RepositoryPartEntry; product: CachedDigiKeyProduct; created: boolean; cached: boolean }>
  recheckImpl?: (id: string) => Promise<{ entry: RepositoryPartEntry; product: CachedDigiKeyProduct; stale: boolean; warning: string | null }>
  batchImpl?: (ids: string[], numbers?: string[]) => Promise<{ results: { repositoryPartId?: string; partNumber?: string; status: "refreshed" | "failed" | "unlinked"; product?: CachedDigiKeyProduct; error?: string; stale?: boolean; warning?: string | null }[]; refreshed: number; failed: number; unlinked: number }>
  searchImpl?: (query: string, options?: { limit?: number; recheck?: boolean; signal?: AbortSignal }) => Promise<DigiKeySearchResponse>
  productImpl?: (partNumber: string) => Promise<DigiKeyProductResponse>
  relinkImpl?: (ids?: string[]) => Promise<DigiKeyRelinkResponse>
  relinkBoardImpl?: (projectId: string) => Promise<DigiKeyRelinkBoardResponse>
}

function fixture(initial: RepositoryPartEntry[]): Fixture {
  let entries = initial
  const byPart = new Map<string, CachedDigiKeyProduct>()
  const calls: Fixture["calls"] = {
    link: [],
    recheck: [],
    unlink: [],
    batch: [[], undefined],
    product: [],
    search: [],
    repoList: 0,
    repoSave: [],
    relink: [],
    relinkBoard: [],
  }
  const fx: Fixture = {
    entries,
    calls,
    get repo() {
      return undefined as never
    },
    source: undefined as never,
    setEntries(next) {
      entries = next
      usePartsRepository.getState().refresh()
    },
    setProduct(partNumber, value) {
      byPart.set(partNumber, value)
    },
  }
  const repo: PartsRepositorySource = {
    list: async () => {
      calls.repoList += 1
      return entries
    },
    save: async (next) => {
      calls.repoSave.push(next)
      entries = [...entries.filter((e) => e.id !== next.id), next]
      return next
    },
    remove: async (id) => {
      entries = entries.filter((e) => e.id !== id)
    },
  }
  const source: DigiKeySource = {
    status: async () => status(),
    search: async (query, options) => {
      calls.search.push({ query, ...(options ? { options } : {}) })
      if (fx.searchImpl) return fx.searchImpl(query, options)
      return { query, normalizedQuery: query.toUpperCase(), results: [], cached: true, fetchedAt: 1, stale: false, warning: null }
    },
    product: async (partNumber) => {
      calls.product.push(partNumber)
      if (fx.productImpl) return fx.productImpl(partNumber)
      const value = byPart.get(partNumber) ?? product(partNumber)
      byPart.set(partNumber, value)
      return { product: value, cached: true, stale: false, warning: null }
    },
    linkPart: async (id, body) => {
      calls.link.push([id, body])
      if (fx.linkImpl) return fx.linkImpl(id, body)
      const current = entries.find((e) => e.id === id) ?? body.entry ?? entry()
      const baseEntry = body.entry ? { ...body.entry } : { ...current }
      const partNumber = body.partNumber ?? current.digikey?.partNumber ?? baseEntry.digikey?.partNumber ?? PN
      const nextLink = current.digikey && !body.partNumber && !body.query ? current.digikey : link(partNumber)
      const updated: RepositoryPartEntry = { ...baseEntry, id, spec: { ...baseEntry.spec, id }, digikey: nextLink }
      entries = [...entries.filter((e) => e.id !== id), updated]
      const value = byPart.get(partNumber) ?? product(partNumber)
      byPart.set(partNumber, value)
      return { entry: updated, product: value, created: !current.digikey, cached: !body.partNumber }
    },
    recheckPart: async (id) => {
      calls.recheck.push(id)
      if (fx.recheckImpl) return fx.recheckImpl(id)
      const current = entries.find((e) => e.id === id) ?? entry(link())
      return { entry: current, product: product(current.digikey?.partNumber ?? PN), stale: false, warning: null }
    },
    unlinkPart: async (id) => {
      calls.unlink.push(id)
      const current = entries.find((e) => e.id === id) ?? entry(link())
      const next = parseRepositoryEntry({ id: current.id, spec: current.spec, ...(current.model ? { model: current.model } : {}) })
      entries = entries.map((e) => (e.id === id ? next : e))
      return { entry: next }
    },
    recheckBatch: async (ids, numbers) => {
      calls.batch = [ids, numbers]
      if (fx.batchImpl) return fx.batchImpl(ids, numbers)
      return {
        results: ids.map((id) => ({ repositoryPartId: id, status: "refreshed" as const, product: product() })),
        refreshed: ids.length,
        failed: 0,
        unlinked: 0,
      }
    },
    relinkParts: async (body) => {
      calls.relink.push(body.ids)
      if (fx.relinkImpl) return fx.relinkImpl(body.ids)
      return { results: [], linked: 0, already: 0, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 }
    },
    relinkBoard: async (body) => {
      calls.relinkBoard.push(body.projectId)
      if (fx.relinkBoardImpl) return fx.relinkBoardImpl(body.projectId)
      return { saved: 0, savedIds: [], results: [], linked: 0, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 }
    },
    datasheetUrl: (sha) => `/api/digikey/datasheets/${sha}.pdf`,
  }
  return Object.defineProperties(fx, {
    repo: { value: repo, enumerable: true },
    source: { value: source, enumerable: true },
  }) as Fixture
}

let root: Root
let host: HTMLElement

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await flush()
  expect(ok(), document.body.textContent ?? "").toBe(true)
}
const button = (name: string | RegExp) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")))
const byLabel = <T extends HTMLElement = HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value)
  el.dispatchEvent(new Event("input", { bubbles: true }))
}
const formDialog = () => document.querySelector<HTMLElement>('[aria-labelledby="repository-form-title"]')
const inForm = <T extends HTMLElement = HTMLElement>(label: string) => formDialog()?.querySelector<T>(`[aria-label="${label}"]`) ?? null
const formButton = (name: string | RegExp) =>
  [...(formDialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")))

beforeEach(() => {
  turnOnWorkstation()
  uiApi().setView("schematic")
  uiApi().setRightOpen(true)
  uiApi().setExportOpen(false)
  dockApi().resetLayouts()
  useUi.setState({ folded: {}, flashSection: null, checksOpen: false })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  connectPartsRepository(null)
  connectDigiKeySource(null)
  connectFabQuotes(undefined)
  uiApi().openPartEditor(null)
  uiApi().clearNotice()
})

afterEach(() => {
  connectDigiKeySource(null)
  connectPartsRepository(null)
  connectFabQuotes(undefined)
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const showFabrication = async (fx: Fixture, project: Project = createProject("cost panel")) => {
  connectPartsRepository(fx.repo)
  connectDigiKeySource(fx.source)
  await flush()
  projectApi().open(project)
  act(() => root.render(<FabricationPanel />))
  await flush()
}

describe("component cost in the Fabrication tab", () => {
  const searchResponse = (query: string, results: CachedDigiKeySearchResult[]): DigiKeySearchResponse => ({
    query,
    normalizedQuery: query.trim().replace(/\s+/g, " ").toUpperCase(),
    results,
    cached: false,
    fetchedAt: 1,
    stale: false,
    warning: null,
  })
  const searchResult = (over: Partial<CachedDigiKeySearchResult> = {}): CachedDigiKeySearchResult => ({
    partNumber: PN,
    mpn: "ADS1115IDGSR",
    manufacturer: "Texas Instruments",
    description: "IC ADC 16BIT",
    package: "10-TFSOP",
    pinCount: 10,
    stock: 100,
    unitPriceUsd: 2.31,
    priceBreaks: [{ quantity: 1, unitPriceUsd: 2.31, currency: "USD" }],
    datasheetAvailable: true,
    productUrl: "https://www.digikey.com/en/products/detail/texas-instruments/ADS1115IDGSR/296-34936-1-ND",
    ...over,
  })

  it("commits the board count separately from PCBWay, prices linked rows, rechecks all and reveals a missing row", async () => {
    const fx = fixture([entry(link())])
    fx.setProduct(PN, product())
    installRepositoryEntries([entry(link())])
    let project = createProject("cost panel")
    project = addComponent(project, PART.id, { ref: "U1" }).project
    project = addComponent(project, RESISTOR, { ref: "R1", props: { resistance: "10k" } }).project
    await showFabrication(fx, project)
    await until(() => document.querySelector('[data-testid="fab-component-cost-board"]')?.textContent === "Component cost $2.31 / board")
    expect(document.querySelector('[data-testid="fab-component-cost-batch"]')?.textContent).toBe("$2.31 for 1 board")
    expect(document.querySelector('[data-testid="fab-component-cost-breakdown"]')?.textContent).toBe("1 of 2 components priced, 1 missing")
    expect(byLabel("Some components missing from DigiKey")).toBeTruthy()
    expect(document.querySelector('[data-testid="fab-component-cost-warning"]')).toBeNull()
    expect(document.querySelector('[aria-label="Components missing from DigiKey"]')?.textContent).toContain("R1: not linked")
    // The missing row reveals its component through the schematic selection.
    const missingButton = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Components missing from DigiKey"] button')].find((b) => b.textContent?.includes("R1"))
    click(missingButton)
    expect(useUi.getState().selection.some((s) => s.includes(project.components[1].id))).toBe(true)

    // Board count is a project field; the PCBWay select is untouched, and pricing follows the batch quantity.
    const boardInput = byLabel<HTMLInputElement>("Board count")!
    expect(boardInput.value).toBe("1")
    act(() => {
      type(boardInput, "10")
      boardInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    })
    await until(() => document.querySelector('[data-testid="fab-component-cost-board"]')?.textContent === "Component cost $2.05 / board")
    expect(projectApi().project!.boardCount).toBe(10)
    const pcbwaySelect = byLabel<HTMLSelectElement>("How many boards")
    if (pcbwaySelect) expect(pcbwaySelect.value).toBe("1")
    expect(document.querySelector('[data-testid="fab-component-cost-batch"]')?.textContent).toBe("$20.50 for 10 boards")

    // Invalid counts are refused with a message and restore the committed value.
    act(() => {
      type(boardInput, "0")
      boardInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
    })
    await flush()
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Enter a positive whole number of boards.")
    expect(boardInput.value).toBe("10")
    expect(projectApi().project!.boardCount).toBe(10)

    // Recheck all sends linked repository ids once and shows the new cached price.
    fx.batchImpl = async (ids) => {
      fx.setProduct(PN, product(PN, 1.5, 1.2))
      return { results: ids.map((id) => ({ repositoryPartId: id, status: "refreshed" as const, product: product(PN, 1.5, 1.2) })), refreshed: ids.length, failed: 0, unlinked: 0 }
    }
    click(byLabel("Recheck all on DigiKey"))
    await until(() => (uiApi().notice?.text ?? "").includes("Rechecked 1 parts on DigiKey."))
    expect(fx.calls.batch[0]).toEqual([PART.id])
    expect(document.querySelector('[data-testid="fab-component-cost-board"]')?.textContent).toBe("Component cost $1.20 / board")
    expect(document.querySelector('[data-testid="fab-component-cost-batch"]')?.textContent).toBe("$12.00 for 10 boards")
  })

  it("prices a built-in connector by its MPN through cached DigiKey search, prefers the qty-1 variant, shows the hint and does not refetch on rerender", async () => {
    const fx = fixture([])
    const MPN = "B2B-PH-K-S(LF)(SN)"
    fx.searchImpl = async (query) =>
      searchResponse(query, [
        searchResult({ partNumber: "455-1721-2-ND", mpn: "B2B-PH-K-S", unitPriceUsd: 0.05, priceBreaks: [{ quantity: 2000, unitPriceUsd: 0.05, currency: "USD" }] }),
        searchResult({ partNumber: "455-1721-6-ND", mpn: "B2B-PH-K-S", unitPriceUsd: 0.16, priceBreaks: [{ quantity: 1, unitPriceUsd: 0.16, currency: "USD" }] }),
        searchResult({
          partNumber: "455-1721-1-ND",
          mpn: "b2b-ph-k-s",
          unitPriceUsd: 0.14,
          priceBreaks: [
            { quantity: 1, unitPriceUsd: 0.14, currency: "USD" },
            { quantity: 10, unitPriceUsd: 0.1, currency: "USD" },
          ],
        }),
        searchResult({ partNumber: "455-1721-9-ND", mpn: "OTHER-MPN", unitPriceUsd: 0.01, priceBreaks: [{ quantity: 1, unitPriceUsd: 0.01, currency: "USD" }] }),
      ])
    fx.setProduct("455-1721-1-ND", {
      ...product("455-1721-1-ND"),
      mpn: MPN,
      priceBreaks: [
        { quantity: 1, unitPriceUsd: 0.14, currency: "USD" },
        { quantity: 10, unitPriceUsd: 0.1, currency: "USD" },
      ],
    })
    let project = createProject("connector cost")
    project = addComponent(project, "jst_ph_2", { ref: "J4", props: { mpn: MPN } }).project
    project = addComponent(project, "resistor", { ref: "R1", props: { resistance: "10k" } }).project
    await showFabrication(fx, project)
    await until(() => document.querySelector('[data-testid="fab-component-cost-board"]')?.textContent === "Component cost $0.14 / board")
    expect(fx.calls.search).toHaveLength(1)
    expect(fx.calls.search[0]).toMatchObject({ query: MPN, options: { limit: 25 } })
    expect(fx.calls.search[0].options?.recheck).toBeUndefined()
    expect(fx.calls.product).toEqual(["455-1721-1-ND"])
    expect(document.querySelector('[data-testid="fab-component-cost-breakdown"]')?.textContent).toBe("1 of 2 components priced, 1 missing")
    expect(document.querySelector('[data-testid="fab-component-cost-mpn-hint"]')?.textContent).toContain("DigiKey by MPN")
    expect(byLabel("Components missing from DigiKey")?.textContent).toContain("R1: not linked")
    expect(byLabel("Components missing from DigiKey")?.textContent).not.toContain("J4")

    act(() => root.render(<FabricationPanel />))
    await flush()
    expect(fx.calls.search).toHaveLength(1)
    expect(fx.calls.product).toHaveLength(1)
  })

  it("keeps built-in MPN lines unlinked when no exact MPN matches and missing when the cached product cannot load", async () => {
    const fx = fixture([])
    fx.searchImpl = async (query) =>
      query === "FAILPROD" ? searchResponse(query, [searchResult({ partNumber: "FAIL-1-ND", mpn: "FAILPROD" })]) : searchResponse(query, [])
    fx.productImpl = async () => {
      throw new Error("DigiKey product failed.")
    }
    let project = createProject("unmatched mpns")
    project = addComponent(project, "jst_ph_5", { ref: "J1", props: { mpn: "NOPE-MPN" } }).project
    project = addComponent(project, "jst_ph_10", { ref: "J10", props: { mpn: "FAILPROD" } }).project
    await showFabrication(fx, project)
    await until(() => (byLabel("Components missing from DigiKey")?.textContent ?? "").includes("J10: DigiKey data missing"))
    const missing = byLabel("Components missing from DigiKey")?.textContent ?? ""
    expect(missing).toContain("J1: not linked")
    expect(missing).toContain("J10: DigiKey data missing")
    expect(document.querySelector('[data-testid="fab-component-cost-mpn-hint"]')).toBeNull()
    expect(fx.calls.search).toHaveLength(2)
    expect(fx.calls.product).toEqual(["FAIL-1-ND"])

    act(() => root.render(<FabricationPanel />))
    await flush()
    expect(fx.calls.search).toHaveLength(2)
    expect(fx.calls.product).toHaveLength(1)
  })

  it("shows the found icon when every board component is priced, and disables the board count for a viewer", async () => {
    const fx = fixture([entry(link())])
    fx.setProduct(PN, product())
    installRepositoryEntries([entry(link())])
    let project = createProject("all priced")
    project = addComponent(project, PART.id, { ref: "U1" }).project
    await showFabrication(fx, project)
    await until(() => !!byLabel("All components found on DigiKey"))
    expect(document.querySelector('[data-testid="fab-component-cost-breakdown"]')?.textContent).toBe("1 of 1 components priced")
    act(() => useProjectStore.setState({ role: "viewer" }))
    expect(byLabel<HTMLInputElement>("Board count")!.disabled).toBe(true)
  })

  it("sets and clears a manual price inline on every ref of a BOM line and marks it Custom", async () => {
    const fx = fixture([])
    let project = createProject("custom price panel")
    project = addComponent(project, "resistor", { ref: "R1", props: { resistance: "10k" } }).project
    project = addComponent(project, "resistor", { ref: "R2", props: { resistance: "10k" } }).project
    await showFabrication(fx, project)
    await until(() => (byLabel("Components missing from DigiKey")?.textContent ?? "").includes("R1, R2: not linked"))
    const input = byLabel<HTMLInputElement>("Set price ($)")!
    expect(input.placeholder).toBe("Set price ($)")
    act(() => type(input, "6.00"))
    act(() => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })))
    await until(() => document.querySelector('[data-testid="fab-component-cost-board"]')?.textContent === "Component cost $12.00 / board")
    expect(projectApi().project!.components.every((c) => c.props.price === "6.00")).toBe(true)
    expect(byLabel("Components missing from DigiKey")?.textContent).toContain("R1, R2: Custom $6.00")
    expect(byLabel<HTMLInputElement>("Set price ($)")!.value).toBe("6.00")
    expect(document.querySelector('[data-testid="fab-component-cost-breakdown"]')?.textContent).toBe("1 of 1 components priced")

    const again = byLabel<HTMLInputElement>("Set price ($)")!
    act(() => type(again, "-2"))
    act(() => again.dispatchEvent(new FocusEvent("focusout", { bubbles: true })))
    await flush()
    expect(projectApi().project!.components.every((c) => c.props.price === "6.00")).toBe(true)
    expect(again.value).toBe("6.00")

    act(() => type(again, ""))
    act(() => again.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
    await until(() => document.querySelector('[data-testid="fab-component-cost-breakdown"]')?.textContent === "0 of 1 components priced, 1 missing")
    expect(projectApi().project!.components.every((c) => !("price" in c.props))).toBe(true)
    expect(byLabel("Components missing from DigiKey")?.textContent).toContain("R1, R2: not linked")
  })

  it("excludes every component of a missing line from the BOM in one undoable edit and keeps them on the board", async () => {
    const fx = fixture([])
    let project = createProject("exclude panel")
    project = addComponent(project, "resistor", { ref: "R1", props: { resistance: "10k" } }).project
    project = addComponent(project, "resistor", { ref: "R2", props: { resistance: "10k" } }).project
    await showFabrication(fx, project)
    await until(() => (byLabel("Components missing from DigiKey")?.textContent ?? "").includes("R1, R2: not linked"))
    click(byLabel("Exclude from BOM"))
    await until(() => !byLabel("Components missing from DigiKey"))
    const excluded = projectApi().project!
    expect(excluded.components).toHaveLength(2)
    expect(excluded.components.every((c) => c.props.excludeFromBom === "true")).toBe(true)
    expect(excluded.components.every((c) => !c.flags?.notOnBoard)).toBe(true)
    act(() => projectApi().undo())
    await until(() => (byLabel("Components missing from DigiKey")?.textContent ?? "").includes("R1, R2: not linked"))
    expect(projectApi().project!.components.every((c) => !c.props.excludeFromBom)).toBe(true)
    expect(projectApi().project!.components).toHaveLength(2)
  })

  it("prices a manual line with an MPN without searching DigiKey", async () => {
    const fx = fixture([])
    let project = createProject("custom mpn panel")
    project = addComponent(project, "jst_ph_2", { ref: "J4", props: { mpn: "B2B-PH-K-S", price: "6.50" } }).project
    await showFabrication(fx, project)
    await until(() => document.querySelector('[data-testid="fab-component-cost-board"]')?.textContent === "Component cost $6.50 / board")
    expect(fx.calls.search).toHaveLength(0)
    expect(fx.calls.product).toHaveLength(0)
    expect(byLabel("Components missing from DigiKey")?.textContent).toContain("J4: Custom $6.50")
    expect(document.querySelector('[data-testid="fab-component-cost-breakdown"]')?.textContent).toBe("1 of 1 components priced")
  })
})

describe("DigiKey link in the parts repository dialog", () => {
  const mountLibrary = async (fx: Fixture, project = createProject("repo dialog")) => {
    connectPartsRepository(fx.repo)
    connectDigiKeySource(fx.source)
    await flush()
    projectApi().open(project)
    act(() =>
      root.render(
        <>
          <LibraryPanel />
          <PartEditor />
        </>,
      ),
    )
    await flush()
  }
  const openDialog = async () => {
    click(button(/^Parts repository/))
    await until(() => !!document.querySelector('[role="dialog"]'))
  }

  it("links by query, shows ambiguous candidates and links the chosen part number", async () => {
    const fx = fixture([entry()])
    const candidates: NonNullable<DigiKeyLinkErrorBody["candidates"]> = [
      { partNumber: "296-1-ND", mpn: "ADS1115IDGSR", package: "10-VSSOP", stock: 100 },
      { partNumber: PN, mpn: "ADS1115IDGSR", package: "10-VSSOP", stock: 200 },
    ]
    fx.linkImpl = async (_id, body) => {
      if (!body.partNumber) throw new DigiKeyClientError(409, "Multiple DigiKey parts matched. Send partNumber to choose one.", "ambiguous", candidates)
      const updated = entry(link(body.partNumber))
      fx.setEntries([updated])
      return { entry: updated, product: product(body.partNumber), created: true, cached: false }
    }
    await mountLibrary(fx)
    await openDialog()
    const input = byLabel<HTMLInputElement>("DigiKey part number or MPN")!
    expect(input).toBeTruthy()
    act(() => type(input, "ADS1115IDGSR"))
    click(button("Link"))
    await until(() => !!document.querySelector('[aria-label="Matching DigiKey parts"]'))
    expect(fx.calls.link[0]).toEqual([PART.id, { query: "ADS1115IDGSR" }])
    expect(document.querySelector('[aria-label="Matching DigiKey parts"]')?.textContent).toContain("296-1-ND")
    click(byLabel("Link 296-1-ND"))
    await until(() => document.body.textContent!.includes("DigiKey 296-1-ND"))
    expect(fx.calls.link[1]).toEqual([PART.id, { partNumber: "296-1-ND" }])
    expect(uiApi().notice?.text).toContain("linked to DigiKey 296-1-ND")
    expect(usePartsRepository.getState().entries[0].digikey?.partNumber).toBe("296-1-ND")
  })

  it("shows a linked row's cached status, source, recheck and unlink", async () => {
    const fx = fixture([entry(link())])
    fx.setProduct(PN, product())
    let rechecked = false
    fx.recheckImpl = async (_id) => {
      rechecked = true
      const updated = entry({ ...link(), recheckedAt: 3000 })
      fx.setEntries([updated])
      return { entry: updated, product: product(PN, 2.2, 1.9), stale: false, warning: null }
    }
    const opened: string[] = []
    vi.spyOn(window, "open").mockImplementation((url) => {
      opened.push(String(url))
      return null
    })
    await mountLibrary(fx)
    await openDialog()
    await until(() => document.body.textContent!.includes("DigiKey 296-34936-1-ND"))
    await until(() => document.body.textContent!.includes("cached"))
    const inDialog = <T extends HTMLElement = HTMLElement>(label: string) => document.querySelector<T>(`[role="dialog"] [aria-label="${label}"]`)
    const sourceButton = inDialog<HTMLButtonElement>(`DigiKey source for ${PART.name}`)!
    expect(sourceButton.disabled).toBe(false)
    click(sourceButton)
    expect(opened).toEqual([`/api/digikey/datasheets/${SHA}.pdf`])
    click(inDialog(`Recheck ${PART.name} on DigiKey`))
    await until(() => rechecked && uiApi().notice?.text === `${PART.name} rechecked on DigiKey.`)
    expect(fx.calls.recheck).toEqual([PART.id])
    expect(usePartsRepository.getState().entries[0].digikey?.recheckedAt).toBe(3000)
    click(inDialog(`Unlink ${PART.name} from DigiKey`))
    await until(() => uiApi().notice?.text === `${PART.name} unlinked from DigiKey.`)
    expect(fx.calls.unlink).toEqual([PART.id])
    await until(() => !inDialog(`DigiKey source for ${PART.name}`) && !!inDialog("DigiKey part number or MPN"))
  })

  it("shows a link error in the dialog and keeps the row unlinked", async () => {
    const fx = fixture([entry()])
    fx.linkImpl = async () => {
      throw new Error("DigiKey didn't answer.")
    }
    await mountLibrary(fx)
    await openDialog()
    const input = byLabel<HTMLInputElement>("DigiKey part number or MPN")!
    act(() => type(input, "ADS1115"))
    click(button("Link"))
    await until(() => document.body.textContent!.includes("DigiKey didn't answer."))
    expect(usePartsRepository.getState().entries[0].digikey).toBeUndefined()
  })
})

describe("DigiKey source in the library and part editor", () => {
  it("links to the cached datasheet from the library row badge and the Part editor source button", async () => {
    const fx = fixture([entry(link())])
    fx.setProduct(PN, product())
    connectPartsRepository(fx.repo)
    connectDigiKeySource(fx.source)
    await flush()
    projectApi().open({ ...createProject("library source"), parts: [PART] })
    const opened: string[] = []
    vi.spyOn(window, "open").mockImplementation((url) => {
      opened.push(String(url))
      return null
    })
    act(() =>
      root.render(
        <>
          <LibraryPanel />
          <PartEditor />
        </>,
      ),
    )
    await until(() => !!byLabel(`DigiKey source for ${PART.name}`))
    click(byLabel(`DigiKey source for ${PART.name}`))
    expect(opened).toEqual([`/api/digikey/datasheets/${SHA}.pdf`])
    act(() => uiApi().openPartEditor(PART.id))
    await until(() => !!byLabel<HTMLButtonElement>("DigiKey source"))
    const editorButton = byLabel<HTMLButtonElement>("DigiKey source")!
    expect(editorButton.title).toBe(`/api/digikey/datasheets/${SHA}.pdf`)
    click(editorButton)
    expect(opened).toEqual([`/api/digikey/datasheets/${SHA}.pdf`, `/api/digikey/datasheets/${SHA}.pdf`])
    expect(useDigiKey.getState().products[PN]?.datasheet.sha256).toBe(SHA)
  })
})

describe("DigiKey-backed add form and relink UI", () => {
  const searchResult = (over: Partial<CachedDigiKeySearchResult> = {}): CachedDigiKeySearchResult => ({
    partNumber: PN,
    mpn: "ADS1115IDGSR",
    manufacturer: "Texas Instruments",
    description: "IC ADC 16BIT",
    package: "10-TFSOP",
    pinCount: 10,
    stock: 100,
    unitPriceUsd: 2.31,
    priceBreaks: [{ quantity: 1, unitPriceUsd: 2.31, currency: "USD" }],
    datasheetAvailable: true,
    productUrl: "https://www.digikey.com/en/products/detail/texas-instruments/ADS1115IDGSR/296-34936-1-ND",
    ...over,
  })
  const searchResponse = (query: string, results: CachedDigiKeySearchResult[], over: Partial<DigiKeySearchResponse> = {}): DigiKeySearchResponse => ({
    query,
    normalizedQuery: query.trim().replace(/\s+/g, " ").toUpperCase(),
    results,
    cached: false,
    fetchedAt: 1,
    stale: false,
    warning: null,
    ...over,
  })
  const mount = async (fx: Fixture, project: Project = { ...createProject("form panel"), parts: [PART] }) => {
    connectPartsRepository(fx.repo)
    connectDigiKeySource(fx.source)
    await flush()
    projectApi().open(project)
    act(() =>
      root.render(
        <>
          <LibraryPanel />
          <PartEditor />
        </>,
      ),
    )
    await flush()
  }
  const openDialog = async () => {
    click(button(/^Parts repository/))
    await until(() => !!document.querySelector('[role="dialog"]'))
  }
  const openAddForm = async (label = "Add") => {
    await openDialog()
    click(button(label))
    await until(() => !!formDialog())
  }
  const settle = async () => {
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve()
    })
  }

  it("debounces live search, runs Enter immediately and reuses the cached product on a repeat query", async () => {
    const fx = fixture([])
    fx.searchImpl = async (query) => searchResponse(query, [searchResult()], { cached: true })
    fx.setProduct(PN, product())
    await mount(fx)
    await openAddForm()
    vi.useFakeTimers()
    try {
      const input = inForm<HTMLInputElement>("DigiKey part number or MPN")!
      act(() => type(input, "AD"))
      act(() => {
        vi.advanceTimersByTime(100)
      })
      act(() => type(input, "ADS1115IDGSR"))
      act(() => {
        vi.advanceTimersByTime(299)
      })
      expect(fx.calls.search).toHaveLength(0)
      act(() => {
        vi.advanceTimersByTime(1)
      })
      await settle()
      expect(fx.calls.search).toHaveLength(1)
      expect(fx.calls.search[0].query).toBe("ADS1115IDGSR")
      expect(fx.calls.search[0].options?.limit).toBe(10)
      expect(fx.calls.product).toEqual([PN])
      expect(inForm("DigiKey match summary")).toBeTruthy()

      click(formButton("Search DigiKey"))
      await settle()
      expect(fx.calls.search).toHaveLength(2)
      expect(fx.calls.product).toEqual([PN])

      act(() => type(input, "PN123"))
      act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
      expect(fx.calls.search).toHaveLength(3)
      act(() => {
        vi.advanceTimersByTime(300)
      })
      await settle()
      expect(fx.calls.search).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it("auto-selects an exact MPN, shows ambiguous candidates without auto-select and fills the match summary", async () => {
    const fx = fixture([])
    const ambiguous = [
      searchResult({ partNumber: "296-1-ND", mpn: "AMBIG", package: "10-VSSOP", stock: 10 }),
      searchResult({ partNumber: "296-2-ND", mpn: "AMBIG", package: "8-SOIC", stock: 20 }),
    ]
    fx.searchImpl = async (query) => {
      const normalized = query.trim().toUpperCase()
      if (normalized === "AMBIG") return searchResponse(query, ambiguous)
      return searchResponse(query, [searchResult()])
    }
    fx.setProduct(PN, product())
    fx.setProduct("296-2-ND", { ...product("296-2-ND"), package: "8-SOIC", supplierDevicePackage: "8-SOIC" })
    await mount(fx)
    await openAddForm()
    click(formButton("Search DigiKey"))
    await until(() => !!inForm("DigiKey match summary"))
    expect(fx.calls.product).toEqual([PN])
    expect(document.body.textContent).toContain(PN)
    expect(document.body.textContent).toContain("10-VSSOP")
    expect(document.body.textContent).toContain("2.31")
    expect(inForm<HTMLInputElement>("MPN")!.value).toBe("ADS1115IDGSR")
    expect(inForm<HTMLInputElement>("Manufacturer")!.value).toBe("Texas Instruments")
    expect(inForm<HTMLTextAreaElement>("Description")!.value).toBe(PART.description)
    expect(inForm<HTMLInputElement>("Package")!.value).toBe("10-VSSOP")
    expect(inForm<HTMLInputElement>("Datasheet URL")!.value).toBe("https://example.test/ds.pdf")
    expect(inForm<HTMLButtonElement>("Open cached datasheet PDF")!.disabled).toBe(false)
    expect(inForm<HTMLButtonElement>("Open DigiKey product page")!.disabled).toBe(false)

    const searchInput = inForm<HTMLInputElement>("DigiKey part number or MPN")!
    act(() => type(searchInput, "AMBIG"))
    click(formButton("Search DigiKey"))
    await until(() => !!inForm("DigiKey match candidates"))
    const list = inForm("DigiKey match candidates")!
    expect(list.textContent).toContain("296-1-ND")
    expect(list.textContent).toContain("296-2-ND")
    expect(fx.calls.product).toEqual([PN])
    click(inForm("Choose 296-2-ND"))
    await until(() => document.body.textContent!.includes("296-2-ND") && document.body.textContent!.includes("8-SOIC"))
    expect(fx.calls.product).toEqual([PN, "296-2-ND"])
  })

  it("prefills empty fields, keeps non-empty values with a Differs action, and saves edited fields with a stable id", async () => {
    const fx = fixture([])
    fx.searchImpl = async (query) => searchResponse(query, [searchResult()])
    fx.setProduct(PN, product())
    await mount(fx)
    await openAddForm()
    click(formButton("Search DigiKey"))
    await until(() => !!inForm("DigiKey match summary"))
    expect(inForm<HTMLInputElement>("MPN")!.value).toBe("ADS1115IDGSR")
    expect(inForm<HTMLInputElement>("Manufacturer")!.value).toBe("Texas Instruments")
    expect(inForm<HTMLTextAreaElement>("Description")!.value).toBe(PART.description)
    expect(inForm<HTMLInputElement>("Package")!.value).toBe("10-VSSOP")
    expect(inForm<HTMLInputElement>("Datasheet URL")!.value).toBe("https://example.test/ds.pdf")
    expect(document.body.textContent).toContain("Differs from DigiKey")
    expect(inForm<HTMLButtonElement>("Use DigiKey value for Description")).toBeTruthy()
    expect(inForm<HTMLButtonElement>("Use DigiKey value for Datasheet URL")).toBeTruthy()

    click(inForm("Use DigiKey value for Description"))
    expect(inForm<HTMLTextAreaElement>("Description")!.value).toBe("IC ADC 16BIT")
    act(() => type(inForm<HTMLInputElement>("Manufacturer")!, "Edited Mfr"))
    act(() => type(inForm<HTMLInputElement>("Datasheet URL")!, ""))
    click(formButton("Add to repository"))
    await flush()
    expect(fx.calls.link).toHaveLength(1)
    const [savedId, body] = fx.calls.link[0]
    expect(savedId).toBe(PART.id)
    expect(body.partNumber).toBe(PN)
    expect(body.query).toBe("ADS1115IDGSR")
    expect(body.entry?.id).toBe(PART.id)
    expect(body.entry?.spec.description).toBe("IC ADC 16BIT")
    expect(body.entry?.spec.props).toMatchObject({ mpn: "ADS1115IDGSR", manufacturer: "Edited Mfr", package: "10-VSSOP" })
    expect(body.entry?.spec.props).not.toHaveProperty("datasheet")
    expect(usePartsRepository.getState().entries.find((e) => e.id === PART.id)?.digikey?.partNumber).toBe(PN)
    expect(uiApi().notice?.text).toMatch(/Costed Sensor saved to the parts repository/)
  })

  it("keeps Save disabled for no match, source errors, product failures and ambiguous results", async () => {
    const fx = fixture([])
    await mount(fx)
    await openAddForm()
    expect((formButton("Add to repository") as HTMLButtonElement).disabled).toBe(true)
    expect(document.body.textContent).toContain("Match a DigiKey part to add it to the repository.")
    const input = inForm<HTMLInputElement>("DigiKey part number or MPN")!

    fx.searchImpl = async (query) => searchResponse(query, [])
    act(() => type(input, "ZZZ!"))
    click(formButton("Search DigiKey"))
    await until(() => document.body.textContent!.includes("No DigiKey part matched that query."))
    expect((formButton("Add to repository") as HTMLButtonElement).disabled).toBe(true)

    fx.searchImpl = async () => {
      throw new Error("DigiKey didn't answer.")
    }
    act(() => type(input, "ERR"))
    click(formButton("Search DigiKey"))
    await until(() => document.body.textContent!.includes("DigiKey didn't answer."))
    expect((formButton("Add to repository") as HTMLButtonElement).disabled).toBe(true)

    fx.searchImpl = async (query) => searchResponse(query, [searchResult({ partNumber: "296-CAND-ND", mpn: "OTHER" })])
    fx.productImpl = async () => {
      throw new Error("DigiKey product failed.")
    }
    act(() => type(input, "CAND"))
    click(formButton("Search DigiKey"))
    await until(() => !!inForm("Choose 296-CAND-ND"))
    click(inForm("Choose 296-CAND-ND"))
    await until(() => document.body.textContent!.includes("DigiKey product failed."))
    expect(inForm("Choose 296-CAND-ND")).toBeTruthy()
    expect((formButton("Add to repository") as HTMLButtonElement).disabled).toBe(true)

    fx.searchImpl = async (query) =>
      searchResponse(query, [searchResult({ partNumber: "296-1-ND", mpn: "AMBIG" }), searchResult({ partNumber: "296-2-ND", mpn: "AMBIG" })])
    act(() => type(input, "AMBIG"))
    click(formButton("Search DigiKey"))
    await until(() => !!inForm("Choose 296-1-ND") && !!inForm("Choose 296-2-ND"))
    expect((formButton("Add to repository") as HTMLButtonElement).disabled).toBe(true)
    expect(fx.calls.link).toEqual([])
    expect(fx.calls.repoSave).toEqual([])
  })

  it("renders save-time ambiguous candidates and saves after picking one", async () => {
    const fx = fixture([])
    fx.searchImpl = async (query) => searchResponse(query, [searchResult()])
    fx.setProduct(PN, product())
    fx.setProduct("296-1-ND", product("296-1-ND"))
    let attempts = 0
    fx.linkImpl = async (id, body) => {
      attempts += 1
      if (attempts === 1) {
        throw new DigiKeyClientError(409, "Multiple DigiKey parts matched.", "ambiguous", [
          { partNumber: "296-1-ND", mpn: "ADS1115IDGSR", package: "10-VSSOP", stock: 1 },
          { partNumber: PN, mpn: "ADS1115IDGSR", package: "10-VSSOP", stock: 2 },
        ])
      }
      const next = { ...body.entry!, id, spec: { ...body.entry!.spec, id }, digikey: link(body.partNumber ?? PN) }
      fx.setEntries([next])
      return { entry: next, product: product(body.partNumber ?? PN), created: true, cached: true }
    }
    await mount(fx)
    await openAddForm()
    click(formButton("Search DigiKey"))
    await until(() => !!inForm("DigiKey match summary"))
    click(formButton("Add to repository"))
    await until(() => !!inForm("Choose 296-1-ND"))
    expect(usePartsRepository.getState().entries).toEqual([])
    click(inForm("Choose 296-1-ND"))
    await until(() => !(formButton("Add to repository") as HTMLButtonElement).disabled)
    click(formButton("Add to repository"))
    await flush()
    expect(attempts).toBe(2)
    expect(fx.calls.link[1][1].partNumber).toBe("296-1-ND")
    expect(usePartsRepository.getState().entries[0].digikey?.partNumber).toBe("296-1-ND")
  })

  it("links all repository parts with MPN, shows the summary and renders ambiguous candidates", async () => {
    const fx = fixture([entry()])
    const candidates: NonNullable<DigiKeyLinkErrorBody["candidates"]> = [
      { partNumber: "296-1-ND", mpn: "ADS1115IDGSR", package: "10-VSSOP", stock: 100 },
      { partNumber: PN, mpn: "ADS1115IDGSR", package: "10-VSSOP", stock: 200 },
    ]
    fx.relinkImpl = async () => ({
      results: [{ id: PART.id, name: PART.name, mpn: "ADS1115IDGSR", status: "ambiguous", candidates }],
      linked: 0,
      already: 0,
      ambiguous: 1,
      notFound: 0,
      noMpn: 0,
      failed: 0,
    })
    await mount(fx, createProject("relink dialog"))
    await openDialog()
    click(button("Link all with MPN"))
    await until(() => (document.querySelector('[data-testid="relink-summary"]')?.textContent ?? "").includes("Linked 0 parts; 1 ambiguous, 0 not found"))
    expect(fx.calls.relink).toEqual([undefined])
    const list = document.querySelector('[aria-label="Matching DigiKey parts"]')
    expect(list?.textContent).toContain("296-1-ND")

    fx.setEntries([entry(link())])
    fx.relinkImpl = async () => {
      fx.setEntries([entry(link())])
      return {
        results: [{ id: PART.id, name: PART.name, mpn: "ADS1115IDGSR", status: "linked", partNumber: PN }],
        linked: 1,
        already: 0,
        ambiguous: 0,
        notFound: 0,
        noMpn: 0,
        failed: 0,
      }
    }
    click(button("Link all with MPN"))
    await until(() => (document.querySelector('[data-testid="relink-summary"]')?.textContent ?? "").includes("Linked 1 parts; 0 ambiguous, 0 not found"))
    await until(() => document.body.textContent!.includes(`DigiKey ${PN}`))
  })

  it("resolves repository entries by id first and then by a unique normalized MPN", () => {
    const otherBase = { ...BASE, name: "Other Sensor", props: { mpn: "OTHER-MPN" } }
    const other = parseRepositoryEntry({ id: customPartId(otherBase), spec: otherBase })
    const secondBase = { ...BASE, name: "Second Sensor", props: { mpn: "OTHER-MPN" } }
    const second = parseRepositoryEntry({ id: customPartId(secondBase), spec: secondBase })
    const linked = entry(link())
    expect(repositoryEntryForPart([linked, other], { id: PART.id, mpn: "OTHER-MPN" })?.id).toBe(PART.id)
    expect(repositoryEntryForPart([other], { id: "missing-id", mpn: " other-mpn " })?.id).toBe(other.id)
    expect(repositoryEntryForPart([linked], { id: `${PART.id}@sub` })?.id).toBe(PART.id)
    expect(repositoryEntryForPart([other, second], { id: "missing-id", mpn: "OTHER-MPN" })).toBeNull()
    expect(repositoryEntryForPart([linked], { id: "resistor" })).toBeNull()
    const jstBase = { ...BASE, name: "JST Suffix", props: { mpn: "B5B-PH-K-S(LF)(SN)" } }
    const jst = parseRepositoryEntry({ id: customPartId(jstBase), spec: jstBase })
    const strippedBase = { ...BASE, name: "JST Stripped", props: { mpn: "B5B-PH-K-S" } }
    const stripped = parseRepositoryEntry({ id: customPartId(strippedBase), spec: strippedBase })
    expect(repositoryEntryForPart([jst], { id: "missing-id", mpn: "B5B-PH-K-S" })?.id).toBe(jst.id)
    expect(repositoryEntryForPart([stripped], { id: "missing-id", mpn: "B5B-PH-K-S (RoHS)" })?.id).toBe(stripped.id)
    expect(repositoryEntryForPart([jst], { id: "missing-id", mpn: "B6B-PH-K-S(LF)(SN)" })).toBeNull()
    expect(repositoryEntryForPart([jst], { id: "missing-id", mpn: "B5B-PH-K-S-DK" })).toBeNull()
  })

  it("clears the product loading state when a new query supersedes a PN fallback", async () => {
    const fx = fixture([])
    let resolveProduct!: (value: DigiKeyProductResponse) => void
    const deferred = new Promise<DigiKeyProductResponse>((resolve) => {
      resolveProduct = resolve
    })
    fx.searchImpl = async (query) => {
      if (query.trim() === "296-SLOW-ND") return searchResponse(query, [])
      return searchResponse(query, [searchResult({ partNumber: "296-1-ND", mpn: "AMBIG" }), searchResult({ partNumber: "296-2-ND", mpn: "AMBIG" })])
    }
    fx.productImpl = () => deferred
    await mount(fx)
    await openAddForm()
    const input = inForm<HTMLInputElement>("DigiKey part number or MPN")!
    act(() => type(input, "296-SLOW-ND"))
    click(formButton("Search DigiKey"))
    await until(() => document.body.textContent!.includes("Loading DigiKey part"))
    expect(fx.calls.product).toEqual(["296-SLOW-ND"])
    act(() => type(input, "AMBIG"))
    click(formButton("Search DigiKey"))
    await until(() => !!inForm("Choose 296-1-ND") && !!inForm("Choose 296-2-ND"))
    expect(inForm<HTMLButtonElement>("Choose 296-1-ND")!.disabled).toBe(false)
    expect((formButton("Search DigiKey") as HTMLButtonElement).disabled).toBe(false)
    expect(document.body.textContent).not.toContain("Loading DigiKey part")
    act(() => resolveProduct({ product: product("296-SLOW-ND"), cached: true, stale: false, warning: null }))
    await flush()
    expect(inForm("DigiKey match candidates")).toBeTruthy()
    expect(inForm<HTMLButtonElement>("Choose 296-1-ND")!.disabled).toBe(false)
    expect((formButton("Search DigiKey") as HTMLButtonElement).disabled).toBe(false)
  })

  it("keeps the cached PDF link enabled when a failed refresh still has cached bytes", async () => {
    const fx = fixture([])
    fx.searchImpl = async (query) => searchResponse(query, [searchResult()])
    fx.setProduct(PN, {
      ...product(),
      datasheet: { ...product().datasheet, status: "failed", error: "DigiKey refresh failed.", sha256: SHA, bytes: 100 },
    })
    vi.spyOn(window, "open").mockImplementation(() => null)
    await mount(fx)
    await openAddForm()
    click(formButton("Search DigiKey"))
    await until(() => !!inForm("DigiKey match summary"))
    const pdf = inForm<HTMLButtonElement>("Open cached datasheet PDF")!
    expect(pdf.disabled).toBe(false)
    click(pdf)
    expect(window.open).toHaveBeenCalledWith(`/api/digikey/datasheets/${SHA}.pdf`, "_blank", "noreferrer")
  })

  it("prices a board part by its unique MPN match and saves and links board parts from Component cost", async () => {
    const boardBase = { ...BASE, name: "Board Sensor" }
    const boardPart = { id: customPartId(boardBase), ...boardBase }
    let project: Project = { ...createProject("cost panel"), parts: [boardPart] }
    registerProjectParts(project)
    project = addComponent(project, boardPart.id, { ref: "U1" }).project
    const fx = fixture([entry(link())])
    fx.setProduct(PN, product())
    installRepositoryEntries([entry(link())])
    await showFabrication(fx, project)
    await until(() => document.querySelector('[data-testid="fab-component-cost-board"]')?.textContent === "Component cost $2.31 / board")
    expect(document.querySelector('[data-testid="fab-component-cost-breakdown"]')?.textContent).toBe("1 of 1 components priced")

    const fx2 = fixture([])
    fx2.setProduct(PN, product())
    fx2.relinkBoardImpl = async (projectId) => {
      expect(projectId).toBe(project.id)
      const linkedEntry = parseRepositoryEntry({ id: boardPart.id, spec: boardPart, digikey: link() })
      fx2.setEntries([linkedEntry])
      return {
        saved: 1,
        savedIds: [boardPart.id],
        results: [{ id: boardPart.id, name: boardPart.name, mpn: "ADS1115IDGSR", status: "linked", partNumber: PN }],
        linked: 1,
        ambiguous: 0,
        notFound: 0,
        noMpn: 0,
        failed: 0,
      }
    }
    await showFabrication(fx2, project)
    await until(() => document.body.textContent!.includes("not linked"))
    const linkButton = byLabel<HTMLButtonElement>("Save and link board parts")!
    expect(linkButton).toBeTruthy()
    click(linkButton)
    await until(() => (document.querySelector('[data-testid="relink-board-summary"]')?.textContent ?? "").includes("Saved 1 board parts"))
    expect(fx2.calls.relinkBoard).toEqual([project.id])
    expect(document.querySelector('[data-testid="relink-board-summary"]')?.textContent).toContain("Linked 1 parts; 0 ambiguous, 0 not found")
    await until(() => document.querySelector('[data-testid="fab-component-cost-board"]')?.textContent === "Component cost $2.31 / board")
  })
})
