// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { BoardFind, besideFind } from "../src/editor/pcb/FindBox"
import type { Project } from "../src/model/types"
import { getConnectivity } from "../src/store/analysis"
import { projectApi } from "../src/store/projectStore"
import { uiApi } from "../src/store/uiStore"
import { built } from "./built"

// The find box over the PCB (⌘F, #430), rendered for real: opened by ⌘F, typed in, Enter to go to a match and again to the next, ⌘G to cycle,
// Escape to close with what it selected left selected.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const box = () => document.querySelector<HTMLElement>("[data-board-find]")
const field = () => document.querySelector<HTMLInputElement>('[aria-label="Find a part, net or pad"]')!
const status = () => document.querySelector('[role="status"]')?.textContent
const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = window) =>
  act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })))
const type = (value: string) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
    set.call(field(), value)
    field().dispatchEvent(new Event("input", { bubbles: true }))
  })

beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  projectApi().open(structuredClone(built("esp32-robot")) as Project)
  uiApi().setView("pcb")
  uiApi().select([])
  uiApi().setHighlightNet(null)
  act(() => root.render(<BoardFind />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("the find box", () => {
  it("opens on ⌘F, counts the matches and goes to one on Enter, zoomed to and selected", () => {
    expect(box()).toBeNull()
    press("f", { metaKey: true })
    expect(box()).not.toBeNull()
    expect(document.activeElement).toBe(field())
    type("R1")
    expect(status()).toMatch(/^1 of \d+$/)
    const before = uiApi().focusRequest?.n ?? 0
    press("Enter", {}, field())
    const ref = projectApi().project!.components.find((c) => c.ref === "R1")!
    expect(uiApi().selection).toEqual([`c:${ref.id}`])
    expect(uiApi().focusRequest).toMatchObject({ view: "pcb", fit: true, n: before + 1 })
    // Enter again goes on to the next match, ⇧⌘G back.
    press("Enter", {}, field())
    expect(status()).toMatch(/^2 of /)
    press("g", { metaKey: true, shiftKey: true }, field())
    expect(status()).toMatch(/^1 of /)
    expect(uiApi().selection).toEqual([`c:${ref.id}`])
  })

  it("lights a net found by name whole, and Escape closes it with the selection kept", () => {
    press("f", { ctrlKey: true })
    type("GND")
    press("Enter", {}, field())
    const gnd = getConnectivity(projectApi().project!).nets.find((n) => n.name === "GND")!
    expect(uiApi().highlightNet).toBe(gnd.id)
    const picked = uiApi().selection
    press("Escape", {}, field())
    expect(box()).toBeNull()
    expect(uiApi().selection).toEqual(picked)
  })

  it("says when nothing matches", () => {
    press("f", { metaKey: true })
    type("zzzz-nothing")
    expect(status()).toBe("No match")
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })
})

describe("a match framed beside the find box", () => {
  /** A canvas of `width` x 800 px with the right panel over its last `inset` px, and the find box 360 px wide 12 px in from that panel. */
  const layout = (width: number, inset: number) => {
    const canvas = document.createElement("div")
    canvas.style.setProperty("--canvas-inset-right", `${inset}px`)
    const find = document.createElement("div")
    canvas.appendChild(find)
    Object.defineProperties(canvas, { clientWidth: { value: width }, clientHeight: { value: 800 } })
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, width, 800)
    const left = width - inset - 12 - 360
    find.getBoundingClientRect = () => new DOMRect(left, 56, 360, 400)
    Object.defineProperty(find, "offsetParent", { value: canvas })
    return find
  }
  /** Where a board point lands on the canvas once the view fits `fitted` on the room between the panels (`Viewport.fit`, no padding). */
  const onCanvas = (fitted: { minX: number; maxX: number; minY: number; maxY: number }, w: number, x: number) => {
    const scale = Math.min(w / (fitted.maxX - fitted.minX), 800 / (fitted.maxY - fitted.minY))
    return w / 2 - ((fitted.minX + fitted.maxX) / 2) * scale + x * scale
  }

  it("puts the whole match left of the box, in the middle of the room there", () => {
    const find = layout(1440, 368)
    const match = { minX: -50, maxX: 50, minY: -20, maxY: 20 }
    const fitted = besideFind(match, find, false)
    const w = 1440 - 368
    const boxLeft = 1440 - 368 - 12 - 360
    expect(onCanvas(fitted, w, match.maxX)).toBeLessThanOrEqual(boxLeft - 12 + 1e-6)
    expect(onCanvas(fitted, w, match.minX)).toBeGreaterThanOrEqual(-1e-6)
    expect(onCanvas(fitted, w, 0)).toBeCloseTo((boxLeft - 12) / 2, 6)
  })

  it("puts the match left of the box from below too, where the board's x grows to the left", () => {
    const find = layout(1440, 368)
    const match = { minX: -50, maxX: 50, minY: -20, maxY: 20 }
    const fitted = besideFind(match, find, true)
    const w = 1440 - 368
    const boxLeft = 1440 - 368 - 12 - 360
    // Mirrored: a board point lands where its mirror image would in the top view.
    const mirrored = { minX: -fitted.maxX, maxX: -fitted.minX, minY: fitted.minY, maxY: fitted.maxY }
    expect(onCanvas(mirrored, w, -match.minX)).toBeLessThanOrEqual(boxLeft - 12 + 1e-6)
    expect(onCanvas(mirrored, w, -match.maxX)).toBeGreaterThanOrEqual(-1e-6)
    expect(onCanvas(mirrored, w, 0)).toBeCloseTo((boxLeft - 12) / 2, 6)
  })

  it("frames on the whole canvas when the room beside the box is narrow, or the box is not laid out", () => {
    const match = { minX: -5, maxX: 5, minY: -5, maxY: 5 }
    expect(besideFind(match, layout(800, 300))).toBe(match)
    expect(besideFind(match, document.createElement("div"))).toBe(match)
    expect(besideFind(match, null)).toBe(match)
  })
})
