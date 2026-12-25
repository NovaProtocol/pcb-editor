// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createProject } from "../src/model/ops"
import { LibraryPanel } from "../src/panels/LibraryPanel"
import { projectApi } from "../src/store/projectStore"
import { uiApi } from "../src/store/uiStore"
import { choose } from "./dropdown"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const render = () => act(() => root.render(<LibraryPanel />))
const text = () => document.body.textContent ?? ""
const button = (name: string | RegExp) => [...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")))
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  })
const byLabel = <T extends HTMLElement = HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)
const live = () => projectApi().project!

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  projectApi().open(createProject("generic"))
  uiApi().openPartEditor(null)
  uiApi().clearNotice()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("the Generic IC builder in the parts panel", () => {
  it("opens from the panel action, adds a DIP-8 part and component, appears under This project, and undoes as one step", () => {
    render()
    click(button("Generic IC"))
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
    expect(byLabel("Generic IC name")).toBeTruthy()
    expect(text()).toContain("Builds a saved project part from a generated box symbol")
    expect(text()).not.toContain("No custom part needed")
    expect(text()).toContain("8 pins, 4 left and 4 right")
    // Fill optional props and custom pin names from the dialog.
    type(byLabel<HTMLInputElement>("Value")!, "NE555")
    type(byLabel<HTMLInputElement>("MPN")!, "NE555P")
    type(byLabel<HTMLInputElement>("Pin names")!, "GND, TRIG, OUT, RESET, CTRL, THR, DIS, VCC")
    const add = button("Add to schematic") as HTMLButtonElement | undefined
    expect(add?.disabled).toBe(false)
    click(add)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(live().parts).toHaveLength(1)
    expect(live().components).toHaveLength(1)
    expect(live().components[0].ref).toBe("U1")
    const spec = live().parts![0]
    expect(spec).toMatchObject({ name: "Generic IC", category: "ICs", refPrefix: "U", footprint: "dip8", props: { value: "NE555", mpn: "NE555P" } })
    expect(spec.pins.map((p) => p.name)).toEqual(["GND", "TRIG", "OUT", "RESET", "CTRL", "THR", "DIS", "VCC"])
    expect(uiApi().selection).toEqual([`c:${live().components[0].id}`])
    expect(text()).toContain("This project")
    expect(text()).toContain("Generic IC")
    act(() => projectApi().undo())
    expect(live().parts ?? []).toHaveLength(0)
    expect(live().components).toHaveLength(0)
  })

  it("validates a custom footprint and pin count before enabling Add", () => {
    render()
    click(button("Generic IC"))
    click(button("Custom footprint"))
    type(byLabel<HTMLInputElement>("Custom footprint")!, "sot23_5")
    type(byLabel<HTMLInputElement>("Pin count")!, "4")
    expect(text()).toContain("extra pad(s) 5")
    expect((button("Add to schematic") as HTMLButtonElement).disabled).toBe(true)
    type(byLabel<HTMLInputElement>("Pin count")!, "5")
    type(byLabel<HTMLInputElement>("Pin names")!, "VCC, GND, EN, GPIO, NC")
    expect((button("Add to schematic") as HTMLButtonElement).disabled).toBe(false)
    click(button("Add to schematic"))
    expect(live().parts).toHaveLength(1)
    expect(live().parts![0]).toMatchObject({ footprint: "sot23_5" })
    expect(live().parts![0].pins.map((p) => p.name)).toEqual(["VCC", "GND", "EN", "GPIO", "NC"])
    expect(live().components).toHaveLength(1)
  })

  it("finds the builder when searching for generic ic or generic", () => {
    render()
    const search = byLabel<HTMLInputElement>("Search parts")!
    type(search, "generic ic")
    expect(text()).toContain("Any package and pin count")
    click(button("Generic IC"))
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
    click(byLabel("Close"))
    type(search, "generic")
    expect(text()).toContain("Any package and pin count")
  })

  it("warns in the preview when the chosen footprint has no 3D model", () => {
    render()
    click(button("Generic IC"))
    expect(text()).not.toContain("No 3D model; 2D pads only")
    choose("Package", "dip40")
    expect(text()).toContain("No 3D model; 2D pads only")
    choose("Package", "dip8")
    expect(text()).not.toContain("No 3D model; 2D pads only")
    click(button("Custom footprint"))
    type(byLabel<HTMLInputElement>("Custom footprint")!, "dfn48_p0.4mm_w5.6mm")
    type(byLabel<HTMLInputElement>("Pin count")!, "48")
    expect(text()).toContain("No 3D model; 2D pads only")
    type(byLabel<HTMLInputElement>("Custom footprint")!, "dip8")
    type(byLabel<HTMLInputElement>("Pin count")!, "8")
    expect(text()).not.toContain("No 3D model; 2D pads only")
  })

  it("offers Build a Generic IC for an unknown part", () => {
    render()
    const search = byLabel<HTMLInputElement>("Search parts")!
    type(search, "zzzzunknownpart")
    expect(button("Build a Generic IC")).toBeTruthy()
    click(button("Build a Generic IC"))
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  })

  it("focuses Name on open, traps Tab in the dialog and restores focus to the trigger on close", () => {
    render()
    const trigger = button("Generic IC")! as HTMLButtonElement
    act(() => trigger.focus())
    click(trigger)
    const name = byLabel<HTMLInputElement>("Generic IC name")!
    expect(document.activeElement).toBe(name)
    const close = byLabel<HTMLButtonElement>("Close")!
    const add = button("Add to schematic")! as HTMLButtonElement
    expect(document.activeElement).not.toBe(add)
    act(() => add.focus())
    act(() => add.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })))
    expect(document.activeElement).toBe(close)
    act(() => close.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })))
    expect(document.activeElement).toBe(add)
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})
