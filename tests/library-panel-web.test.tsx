// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { connectSupplierParts, type SupplierPartsSource } from "../src/ai/supplierParts"
import { createProject } from "../src/model/ops"
import { LibraryPanel } from "../src/panels/LibraryPanel"
import { connectAgentBridge } from "../src/store/agentBridge"
import { projectApi } from "../src/store/projectStore"
import { uiApi } from "../src/store/uiStore"

// The parts panel's web-host copy and connector browsing: built-in-only search footers, Generic IC
// discoverability, and folded connector subfamilies with every built-in part still reachable.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const render = () => act(() => root.render(<LibraryPanel />))
const text = () => document.body.textContent ?? ""
const button = (name: string | RegExp) =>
  [...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")))
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
const search = () => document.querySelector<HTMLInputElement>('[aria-label="Search parts"]')!
const bridgeOn = () => connectAgentBridge({ Panel: () => null, TopBar: () => null, open: () => {}, toggle: () => {} })

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  projectApi().open(createProject("web parts"))
  uiApi().openPartEditor(null)
  connectAgentBridge(null)
  connectSupplierParts(null)
})
afterEach(() => {
  connectAgentBridge(null)
  connectSupplierParts(null)
  act(() => root.unmount())
  host.remove()
  projectApi().close()
})

describe("the Library panel in the self-hosted web editor", () => {
  it("describes built-in search plus Generic IC and KiCad import on idle and search, with no database or LCSC promises", () => {
    bridgeOn()
    render()
    expect(text()).toContain("These are the built-in parts")
    expect(text()).toContain("Generic IC")
    expect(text()).toContain("Import KiCad")
    expect(text()).not.toMatch(/parts database|LCSC/)

    type(search(), "zzzzunknownpart")
    expect(text()).toContain("Search finds built-in parts")
    expect(text()).toContain("Generic IC")
    expect(text()).toContain("Import KiCad")
    expect(text()).not.toMatch(/parts database|LCSC|Sakura/)
    expect(button("Build a Generic IC")).toBeTruthy()
    expect(button("Import KiCad files")).toBeTruthy()
    click(button("Build a Generic IC"))
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  })

  it("suggests the Generic IC builder for partial words like generic", () => {
    bridgeOn()
    render()
    type(search(), "generic")
    expect(text()).toContain("Any package and pin count")
    expect(button("Build a Generic IC")).toBeTruthy()
  })

  it("still offers the full database and LCSC search copy when the host supplies those capabilities", () => {
    const source = {
      search: async () => ({ query: "x", candidates: [], source: "easyeda", fetchedAt: "", attribution: "test" }),
      part: async () => null,
      index: { search: async (query: string) => ({ query, hits: [], attribution: [] }), part: async () => null },
    } as SupplierPartsSource
    connectSupplierParts(source)
    render()
    expect(text()).toContain("Search finds any other by name or number")
    type(search(), "TPS61023")
    expect(text()).toContain("parts database (KiCad's libraries and the LCSC parts we keep)")
  })
})

describe("the Connectors group", () => {
  const subgroups = () => [...document.querySelectorAll("h4 button")] as HTMLButtonElement[]

  it("groups connectors into folded subfamilies, keeping all 236 parts reachable", () => {
    render()
    const names = subgroups().map((b) => b.querySelector("span")?.textContent ?? "")
    expect(names).toEqual(["Headers", "IC Sockets", "JST & Qwiic", "Terminal Blocks", "USB / Barrel / Other"])
    const counts = subgroups().map((b) => Number((b.textContent ?? "").match(/(\d+)$/)?.[1] ?? 0))
    expect(counts.reduce((a, b) => a + b, 0)).toBe(236)
    // Folded by default: the connector rows are not a wall in the DOM.
    expect(text()).not.toContain("Pin Header 1x2")
    expect(text()).not.toContain("Qwiic / STEMMA QT")
    click(subgroups()[0])
    expect(subgroups()[0].getAttribute("aria-expanded")).toBe("true")
    expect(text()).toContain("Pin Header 1x2")
    expect(text()).toContain("Female Header 1x2")
    click(subgroups()[2])
    expect(text()).toContain("Qwiic / STEMMA QT")
    expect(text()).toContain("JST SH 4P Right-Angle")
  })

  it("keeps search flat and fast when connectors are folded", () => {
    render()
    type(search(), "female header 1x4")
    expect(text()).toContain("Female Header 1x4")
    expect(document.querySelectorAll("h4").length).toBe(0)
  })
})
