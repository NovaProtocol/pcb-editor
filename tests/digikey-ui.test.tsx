// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CachedDigiKeyProduct, DigiKeyLinkErrorBody, DigiKeyStatus } from "../src/model/digikey"
import { customPartId } from "../src/model/customParts"
import { addComponent, createProject } from "../src/model/ops"
import { installRepositoryEntries, parseRepositoryEntry, type RepositoryPartEntry } from "../src/model/partsRepository"
import type { CustomPartSpec } from "../src/model/types"
import { FabricationPanel } from "../src/panels/FabricationPanel"
import { LibraryPanel } from "../src/panels/LibraryPanel"
import { PartEditor } from "../src/panels/PartEditor"
import { connectDigiKeySource, DigiKeyClientError, useDigiKey, type DigiKeySource } from "../src/store/digikey"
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

interface Fixture {
  repo: PartsRepositorySource
  source: DigiKeySource
  entries: RepositoryPartEntry[]
  setEntries: (next: RepositoryPartEntry[]) => void
  calls: { link: [string, { query?: string; partNumber?: string | null; recheck?: boolean }][]; recheck: string[]; unlink: string[]; batch: [string[], string[] | undefined]; product: string[] }
  setProduct: (partNumber: string, value: CachedDigiKeyProduct) => void
  linkImpl?: (id: string, body: { query?: string; partNumber?: string | null; recheck?: boolean }) => Promise<{ entry: RepositoryPartEntry; product: CachedDigiKeyProduct; created: boolean; cached: boolean }>
  recheckImpl?: (id: string) => Promise<{ entry: RepositoryPartEntry; product: CachedDigiKeyProduct; stale: boolean; warning: string | null }>
  batchImpl?: (ids: string[], numbers?: string[]) => Promise<{ results: { repositoryPartId?: string; partNumber?: string; status: "refreshed" | "failed" | "unlinked"; product?: CachedDigiKeyProduct; error?: string; stale?: boolean; warning?: string | null }[]; refreshed: number; failed: number; unlinked: number }>
}

function fixture(initial: RepositoryPartEntry[]): Fixture {
  let entries = initial
  const byPart = new Map<string, CachedDigiKeyProduct>()
  const calls: Fixture["calls"] = { link: [], recheck: [], unlink: [], batch: [[], undefined], product: [] }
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
    list: async () => entries,
    save: async (next) => {
      entries = [...entries.filter((e) => e.id !== next.id), next]
      return next
    },
    remove: async (id) => {
      entries = entries.filter((e) => e.id !== id)
    },
  }
  const source: DigiKeySource = {
    status: async () => status(),
    search: async (query) => ({ query, normalizedQuery: query.toUpperCase(), results: [], cached: true, fetchedAt: 1, stale: false, warning: null }),
    product: async (partNumber) => {
      calls.product.push(partNumber)
      const value = byPart.get(partNumber) ?? product(partNumber)
      byPart.set(partNumber, value)
      return { product: value, cached: true, stale: false, warning: null }
    },
    linkPart: async (id, body) => {
      calls.link.push([id, body])
      if (fx.linkImpl) return fx.linkImpl(id, body)
      const current = entries.find((e) => e.id === id) ?? entry()
      const updated = { ...current, digikey: link(body.partNumber ?? PN) }
      entries = entries.map((e) => (e.id === id ? updated : e))
      return { entry: updated, product: product(updated.digikey!.partNumber), created: true, cached: false }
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

const showFabrication = async (fx: Fixture, project = createProject("cost panel")) => {
  connectPartsRepository(fx.repo)
  connectDigiKeySource(fx.source)
  await flush()
  projectApi().open(project)
  act(() => root.render(<FabricationPanel />))
  await flush()
}

describe("component cost in the Fabrication tab", () => {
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
