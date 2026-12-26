// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { bomCsv } from "../src/export/bom"
import { addComponent, createProject } from "../src/model/ops"
import type { Project } from "../src/model/types"
import { ExportDialogHost, FORMATS } from "../src/panels/ExportDialog"
import { connectionsNeeded, partNumbers } from "../src/panels/fabReadiness"
import { FabricationPanel } from "../src/panels/FabricationPanel"
import { getConnectivity } from "../src/store/analysis"
import { dockApi, useDock } from "../src/store/dock"
import { connectDigiKeySource, type DigiKeySource } from "../src/store/digikey"
import { connectFabQuotes, type FabQuoteSource } from "../src/store/fabQuotes"
import { connectPartsRepository } from "../src/store/partsRepository"
import { projectApi, useProjectStore } from "../src/store/projectStore"
import { uiApi, useUi } from "../src/store/uiStore"
import { built } from "./built"
import { turnOnWorkstation } from "./workstation"

// The Fabrication tab of the right panel: whether the board is ready, the order on PCBWay at its live price, every file, the other fabs, and what
// the board is made of. What it exports and orders is the Export dialog's own code.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
let saved: { name: string; blob: Blob }[]

const show = (p: Project) => {
  useProjectStore.getState().open(structuredClone(p))
  act(() => root.render(<FabricationPanel />))
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 20)))
  expect(ok(), host.textContent ?? "").toBe(true)
}
const check = (label: string) => host.querySelector(`[data-check="${label}"]`)
/** A button by its name, past the sections' own headings, which fold them. */
const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("button:not([aria-expanded])")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)
const text = (b: Blob) =>
  new Promise((done) => {
    const reader = new FileReader()
    reader.onload = () => done(reader.result)
    reader.readAsText(b)
  })
const sections = () => [...host.querySelectorAll("[data-section]")].map((s) => s.getAttribute("data-section"))
const said = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent

const quotes = (over: Partial<FabQuoteSource> = {}): FabQuoteSource => ({
  quote: async (_board, quantity) => [
    { fab: "pcbway", ok: true, quote: { fab: "pcbway", quantity, currency: "USD", price: quantity * 3, buildDays: 3, shipping: { cost: 21.4, days: "3-5", method: "DHL", country: "Canada" }, adjusted: [] } },
  ],
  sendToPcbway: async () => "https://www.pcbway.com/orderonline.aspx",
  ...over,
})

beforeEach(() => {
  turnOnWorkstation()
  uiApi().setView("schematic")
  uiApi().setRightOpen(true)
  uiApi().setExportOpen(false)
  dockApi().resetLayouts()
  useUi.setState({ folded: {}, flashSection: null, checksOpen: false })
  saved = []
  let last: Blob
  URL.createObjectURL = (b) => ((last = b as Blob), "blob:x")
  URL.revokeObjectURL = () => {}
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: last })
  })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  connectFabQuotes(undefined)
  connectDigiKeySource(null)
  connectPartsRepository(null)
  vi.restoreAllMocks()
})

describe("opening the Fabrication panel", () => {
  it("is what 3D opens on, and Order opens it in any view; where it already shows, Order goes to its order and never closes it", () => {
    uiApi().setView("3d")
    expect(useDock.getState().layout!.active).toBe("fab")
    uiApi().setView("pcb")
    uiApi().showOrder()
    expect(useDock.getState().layout).toEqual({ tabs: ["inspect", "layers", "nets", "rules", "copper", "board", "fab"], active: "fab" })
    expect(uiApi().flashSection).toBeNull()
    // The order's own section: the other fabs' where the host sends no board to PCBWay.
    useUi.setState({ folded: { "fab-others": true, "fab-pcbway": true } })
    uiApi().showOrder()
    expect(useDock.getState().layout!.active).toBe("fab")
    expect(uiApi().flashSection?.id).toBe("fab-others")
    expect(uiApi().folded["fab-others"]).toBe(false)
    connectFabQuotes({ quote: async () => [], sendToPcbway: async () => "" })
    uiApi().showOrder()
    expect(uiApi().flashSection?.id).toBe("fab-pcbway")
    expect(uiApi().folded["fab-pcbway"]).toBe(false)
    // Hidden with the right panel, it shows again.
    uiApi().setRightOpen(false)
    uiApi().showOrder()
    expect(uiApi().rightOpen).toBe(true)
  })

  it("is the Export dialog on the fabrication files in the classic layout, which has no such tab", () => {
    uiApi().setWorkstation(false)
    uiApi().updateSettings({ exportFormat: "step" })
    uiApi().showOrder()
    expect(uiApi().exportOpen).toBe(true)
    expect(uiApi().settings.exportFormat).toBe("fabrication")
  })
})

describe("readiness", () => {
  it("counts what the checks count, and says what is left to review", () => {
    const p = built("esp32-robot")
    show(p)
    const conn = getConnectivity(projectApi().project!)
    const needed = connectionsNeeded(conn, new Set(p.components.map((c) => c.id)))
    expect(check("Unrouted")!.textContent).toBe(`Unrouted0 of ${needed}`)
    const { total, missing } = partNumbers(projectApi().project!)
    expect(missing.length).toBeGreaterThan(3)
    expect(check("BOM part numbers")!.textContent).toBe(`BOM part numbers${total - missing.length} of ${total}Show`)
    const review = host.querySelectorAll('[aria-label="To review"], [aria-label="Error"]').length
    expect(said("fab-ready")).toBe(`${review} to review`)
  })

  it("never calls an empty board ready", () => {
    show(createProject("empty"))
    expect(check("Parts on the board")!.textContent).toBe("Parts on the boardNone yet")
    expect(said("fab-ready")).toMatch(/to review$/)
  })

  it("opens the rule checks from a row with findings, and the parts with no part number on the board", () => {
    const p = structuredClone(built("esp32-robot"))
    p.traces = []
    show(p)
    act(() => button("Show: Unrouted")!.click())
    expect(uiApi().checksOpen).toBe(true)
    act(() => uiApi().setView("3d"))
    act(() => button("Show: BOM part numbers")!.click())
    expect(uiApi().view).toBe("pcb")
    expect(uiApi().selection).toHaveLength(partNumbers(p).missing.length)
  })

  it("analyses the board once edits settle on the schematic, where no view analyses it, and at each edit on the PCB, whose view has", async () => {
    show(built("esp32-robot"))
    const routed = check("Unrouted")!.textContent
    act(() => projectApi().commit((p) => ({ ...p, traces: [] })))
    expect(check("Unrouted")!.textContent).toBe(routed)
    await until(() => check("Unrouted")!.textContent !== routed)
    act(() => uiApi().setView("pcb"))
    act(() => projectApi().undo())
    expect(check("Unrouted")!.textContent).toBe(routed)
  })

  it("counts an LCSC number as a part number, as well as a manufacturer's", () => {
    const p = structuredClone(built("esp32-robot"))
    const before = partNumbers(p).missing
    p.components = p.components.map((c) => (c.id === before[0].id ? { ...c, props: { ...c.props, mpn: "RC0603FR-0710KL" } } : c.id === before[1].id ? { ...c, props: { ...c.props, LCSC: "C25804" } } : c))
    expect(partNumbers(p).missing.map((c) => c.ref)).toEqual(before.slice(2).map((c) => c.ref))
  })
})

describe("ordering", () => {
  it("shows PCBWay's live price and shipping with their total, asked again when the finish changes, and sends the board from one button", async () => {
    const asked: string[] = []
    const sent: string[] = []
    const base = quotes()
    connectFabQuotes(quotes({ quote: (b, n, s) => (asked.push(b.finish), base.quote(b, n, s)), sendToPcbway: async (u) => (sent.push(u.filename), "https://www.pcbway.com/x") }))
    vi.spyOn(window, "open").mockReturnValue(null)
    show(built("esp32-robot"))
    expect(sections()).toEqual(["fab-ready", "fab-pcbway", "fab-files", "fab-others", "fab-board"])
    await until(() => said("fab-price") === "$15.00")
    expect(said("fab-total")).toBe("$36.40")
    act(() => projectApi().commit((p) => ({ ...p, board: { ...p.board, finish: "enig" } })))
    await until(() => asked.length === 2)
    expect(asked[1]).toBe("enig")
    act(() => button("Order on PCBWay")!.click())
    await until(() => sent.length === 1)
    await until(() => !!host.querySelector('a[href="https://www.pcbway.com/x"]'))
  })

  it("says why there is no price, and still takes the order", async () => {
    connectFabQuotes(quotes({ quote: () => Promise.reject(new Error("PCBWay didn't answer.")) }))
    show(built("esp32-robot"))
    await until(() => host.textContent!.includes("PCBWay's price couldn't be read: PCBWay didn't answer."))
    expect(said("fab-price")).toBeUndefined()
    expect(button("Order on PCBWay")!.disabled).toBe(false)
  })

  it("has the other fabs alone where the host sends no board to PCBWay", () => {
    show(built("esp32-robot"))
    expect(sections()).toEqual(["fab-ready", "fab-others", "fab-files", "fab-board"])
    expect(host.textContent).not.toContain("PCBWay")
    expect(host.querySelector('[data-section="fab-others"] h3')!.textContent).toBe("Order")
  })
})

describe("the files", () => {
  it("open the Export dialog, each on its own format, and download nothing themselves", () => {
    show(built("esp32-robot"))
    const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-section="fab-files"] button[data-format]')]
    expect(rows.map((r) => r.dataset.format)).toEqual(FORMATS.map((f) => f.id))
    for (const { id } of FORMATS) {
      act(() => uiApi().setExportOpen(false))
      act(() => rows.find((r) => r.dataset.format === id)!.click())
      expect(uiApi().exportOpen, id).toBe(true)
      expect(uiApi().settings.exportFormat).toBe(id)
    }
    expect(saved).toEqual([])
  })

  it("are downloaded from the dialog, which opens on the file asked for and says under Export that it was exported", async () => {
    show(built("esp32-robot"))
    act(() => button("Export Bill of materials")!.click())
    const bar = document.createElement("div")
    document.body.append(bar)
    const barRoot = createRoot(bar)
    act(() => barRoot.render(<ExportDialogHost open onClose={() => {}} />))
    try {
      expect(bar.querySelector('[role="option"][aria-selected="true"]')?.getAttribute("data-format")).toBe("bom")
      act(() => bar.querySelector<HTMLButtonElement>('button[aria-label="Download Bill of materials"]')!.click())
      await until(() => bar.querySelector('[role="status"].absolute')?.textContent === "Exported the bill of materials.")
      expect(saved.map((s) => s.name)).toEqual([expect.stringMatching(/bom\.csv$/)])
      expect(await text(saved[0].blob)).toBe(bomCsv(projectApi().project!))
    } finally {
      act(() => barRoot.unmount())
      bar.remove()
    }
  })

  it("downloads a BOM priced by line MPN through cached DigiKey search", async () => {
    const MPN = "B2B-PH-K-S(LF)(SN)"
    let searches = 0
    let products = 0
    const source = {
      status: async () => ({ configured: true, tokenCached: true, tokenExpiresAt: null, partCacheCount: 0, searchCacheCount: 0, datasheetCacheCount: 0, lastError: null }),
      search: async (query: string) => {
        searches += 1
        const result = (partNumber: string, quantity: number, unitPriceUsd: number) => ({
          partNumber,
          mpn: MPN,
          manufacturer: "JST",
          description: "JST PH header",
          package: null,
          pinCount: 2,
          stock: 100,
          unitPriceUsd,
          priceBreaks: [{ quantity, unitPriceUsd, currency: "USD" as const }],
          datasheetAvailable: false,
        })
        return {
          query,
          normalizedQuery: query.toUpperCase(),
          results: [result("455-1721-2-ND", 2000, 0.05), result("455-1721-1-ND", 1, 0.14)],
          cached: false,
          fetchedAt: 1,
          stale: false,
          warning: null,
        }
      },
      product: async (partNumber: string) => {
        products += 1
        return {
          product: {
            version: 1,
            source: "digikey",
            partNumber,
            mpn: MPN,
            manufacturer: "JST",
            description: "JST PH header",
            package: null,
            packaging: "Bag",
            supplierDevicePackage: null,
            footprint: null,
            pinCount: 2,
            mountingType: null,
            dimensions: { lengthMm: null, widthMm: null, heightMm: null, raw: null },
            parameters: [],
            priceBreaks: [{ quantity: 1, unitPriceUsd: 0.14, currency: "USD" }],
            currency: "USD",
            stock: 100,
            datasheet: { sourceUrl: null, sha256: null, bytes: null, contentType: null, fileName: null, cachePath: null, fetchedAt: null, status: "missing" },
            fetchedAt: 1,
            checkedAt: 1,
            lastError: null,
          },
          cached: true,
          stale: false,
          warning: null,
        }
      },
    } as unknown as DigiKeySource
    connectPartsRepository(null)
    connectDigiKeySource(source)
    let project = createProject("mpn export")
    project = addComponent(project, "jst_ph_2", { ref: "J4", props: { mpn: MPN } }).project
    show(project)
    act(() => button("Export Bill of materials")!.click())
    const bar = document.createElement("div")
    document.body.append(bar)
    const barRoot = createRoot(bar)
    act(() => barRoot.render(<ExportDialogHost open onClose={() => {}} />))
    try {
      act(() => bar.querySelector<HTMLButtonElement>('button[aria-label="Download Bill of materials"]')!.click())
      await until(() => bar.querySelector('[role="status"].absolute')?.textContent === "Exported the bill of materials.")
      expect(saved.map((s) => s.name)).toEqual([expect.stringMatching(/bom\.csv$/)])
      const csv = await text(saved[0].blob)
      expect(csv).toContain(`,${MPN},455-1721-1-ND,0.14,0.14,0.14,priced,`)
      expect(csv).toContain("1 priced, 0 not counted")
      expect(searches).toBe(1)
      expect(products).toBe(1)
    } finally {
      act(() => barRoot.unmount())
      bar.remove()
    }
  })

  it("downloads a BOM with a manual props.price line and without a props.excludeFromBom part", async () => {
    let project = createProject("bom custom")
    project = addComponent(project, "resistor", { ref: "R1", props: { resistance: "10k", price: "6.00" }, pcb: { placed: true } }).project
    project = addComponent(project, "resistor", { ref: "R2", props: { resistance: "22k", excludeFromBom: "yes" }, pcb: { placed: true } }).project
    show(project)
    act(() => button("Export Bill of materials")!.click())
    const bar = document.createElement("div")
    document.body.append(bar)
    const barRoot = createRoot(bar)
    act(() => barRoot.render(<ExportDialogHost open onClose={() => {}} />))
    try {
      act(() => bar.querySelector<HTMLButtonElement>('button[aria-label="Download Bill of materials"]')!.click())
      await until(() => bar.querySelector('[role="status"].absolute')?.textContent === "Exported the bill of materials.")
      const csv = await text(saved[0].blob)
      expect(csv).toContain("R1")
      expect(csv).toContain("price=6.00")
      expect(csv).toContain(",custom,")
      expect(csv).not.toContain("R2")
      expect(csv).toContain("1 priced, 0 not counted")
    } finally {
      act(() => barRoot.unmount())
      bar.remove()
    }
  })

  it("lets a viewer export, and change nothing of the board", async () => {
    show(built("esp32-robot"))
    act(() => useProjectStore.setState({ role: "viewer" }))
    try {
      expect(button("Export Pick and place")!.disabled).toBe(false)
      expect(host.querySelector<HTMLFieldSetElement>('[data-section="fab-board"] fieldset')!.disabled).toBe(true)
      expect(host.querySelector<HTMLFieldSetElement>('[data-section="fab-files"] fieldset')!.disabled).toBe(false)
    } finally {
      act(() => useProjectStore.setState({ role: "owner" }))
    }
  })
})
