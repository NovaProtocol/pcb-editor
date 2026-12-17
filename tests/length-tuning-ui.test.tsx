// @vitest-environment jsdom
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { tuneAt, useTune } from "../src/editor/pcb/tuneTool"
import { DEFAULT_TUNE_SETTINGS } from "../src/model/lengthTuning"
import { netLengths } from "../src/model/netLengths"
import type { NetClass, Project } from "../src/model/types"
import { GeneratorBlock, NetLengthSection } from "../src/panels/GeneratorPanels"
import { Inspector } from "../src/panels/Inspector"
import { NetClassesSection } from "../src/panels/NetClassesSection"
import { ProjectInspector } from "../src/panels/ProjectInspector"
import { TuneOptions } from "../src/panels/TuneOptions"
import { getConnectivity, getLiveAnalysis } from "../src/store/analysis"
import { projectApi } from "../src/store/projectStore"
import { uiApi } from "../src/store/uiStore"
import { bus } from "./lengthBus"

// #433 in the panels: the Nets page's length column and its sort, a class's length targets, the Inspector's net length against its target with
// Tune length, and the tune tool's bar drawing its last pattern again.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLElement
const mount = (ui: ReactElement) => act(() => root.render(ui))
const button = (name: RegExp) => [...document.querySelectorAll("button")].find((b) => name.test(`${b.textContent ?? ""}${b.getAttribute("aria-label") ?? ""}`))
const click = (b: Element | undefined) => act(() => void b!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const type = (input: HTMLInputElement, value: string) => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  act(() => void input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })))
}
const input = (label: string) => document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement
const live = () => projectApi().project!
const lengthOf = (p: Project, net: string) => {
  const a = getLiveAnalysis(p)
  return netLengths(p, getConnectivity(p), a.traceNet, a.viaNet).find((l) => l.net === net)!.total
}
const open = (classes: NetClass[] = [], jog = 3) => projectApi().open(bus({ jog, classes }))

beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  useTune.setState({ settings: DEFAULT_TUNE_SETTINGS, last: null, said: null })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  projectApi().close()
  uiApi().clearSelection()
})

describe("the Nets page", () => {
  it("shows each routed net's length, sorts by it, and marks a net off its class's target with how far", () => {
    open([{ name: "BUS", nets: ["CLK", "DATA"], matchTolerance: 0.5 }])
    uiApi().setProjectPage("nets")
    mount(<ProjectInspector project={live()} />)
    const rows = () => [...document.querySelectorAll('ul[aria-label="Nets"] li')].map((li) => li.textContent ?? "")
    const clk = lengthOf(live(), "CLK")
    const data = lengthOf(live(), "DATA")
    expect(rows().find((r) => r.startsWith("CLK"))).toContain(`${Number(clk.toFixed(2))} mm`)
    expect(rows()[0]).toMatch(/^A/)
    click(button(/^Length$/))
    expect(rows()[0]).toMatch(/^DATA/)
    expect(rows()[1]).toMatch(/^CLK/)
    // CLK is 6 mm behind DATA, past the class's 0.5 mm: in red, with how far it is from its target.
    const cell = document.querySelector('[aria-label="Length of the net, off its target"]')!
    expect(cell.textContent).toContain(`−${Number((data - clk).toFixed(2))}`)
    expect(cell.getAttribute("title")).toMatch(/mm behind DATA; target within 0.5 mm of DATA/)
  })
})

describe("the Nets page against a range", () => {
  it("gives how far a net is outside its class's range, as the Inspector says it", () => {
    open([{ name: "BUS", nets: ["CLK"], minLength: 40, maxLength: 44 }])
    uiApi().setProjectPage("nets")
    mount(<ProjectInspector project={live()} />)
    const clk = lengthOf(live(), "CLK")
    const cell = document.querySelector('[aria-label="Length of the net, off its target"]')!
    // Short of the shortest (40 mm), not of the middle of the range (42 mm) the tune tool aims for.
    expect(cell.textContent).toContain(`−${Number((40 - clk).toFixed(2))}`)
    expect(cell.getAttribute("title")).toMatch(new RegExp(`^${Number((40 - clk).toFixed(3))} mm too short`))
  })
})

describe("a class's length targets", () => {
  it("are set and cleared on the Net classes page, one undo step each", () => {
    open([{ name: "BUS", nets: ["CLK"] }])
    mount(<NetClassesSection project={live()} />)
    type(input("BUS Shortest length"), "40")
    expect(live().rules.netClasses![0].minLength).toBe(40)
    mount(<NetClassesSection project={live()} />)
    type(input("BUS Match within length"), "0.25")
    expect(live().rules.netClasses![0].matchTolerance).toBe(0.25)
    projectApi().undo()
    expect(live().rules.netClasses![0].matchTolerance).toBeUndefined()
    mount(<NetClassesSection project={live()} />)
    type(input("BUS Shortest length"), "")
    expect(live().rules.netClasses![0].minLength).toBeUndefined()
  })
})

describe("the Inspector's net length", () => {
  it("says the target and how the net stands, and Tune length meanders it there in one edit", () => {
    open([{ name: "BUS", nets: ["CLK", "DATA"], matchTolerance: 0.5 }])
    const data = lengthOf(live(), "DATA")
    mount(<NetLengthSection project={live()} net="CLK" />)
    expect(document.body.textContent).toMatch(/Target \(BUS\)within 0.5 mm of DATA/)
    expect(document.querySelector('[aria-label="Against its target"]')!.textContent).toMatch(/mm behind DATA/)
    click(button(/Tune length/))
    expect(Math.abs(lengthOf(live(), "CLK") - data)).toBeLessThan(0.005)
    expect(live().groups?.[0].gen?.kind).toBe("tuning_pattern")
    expect(document.body.textContent).toMatch(/CLK: [\d.]+ mm to [\d.]+ mm, its target/)
    mount(<NetLengthSection project={live()} net="CLK" />)
    expect(document.querySelector('[aria-label="Against its target"]')!.textContent).toBe("on target")
    expect(button(/Tune length/)).toBeUndefined()
    projectApi().undo()
    expect(live().groups ?? []).toEqual([])
  })
})

describe("the tune tool", () => {
  it("tunes the piece clicked, and its bar draws that pattern again with a changed setting", () => {
    open()
    const before = lengthOf(live(), "CLK")
    useTune.getState().set({ target: before + 5 })
    tuneAt("clk", 0, null)
    const first = live().groups![0]
    expect(first.gen!.props.rounded).toBe(true)
    expect(Math.abs(lengthOf(live(), "CLK") - (before + 5))).toBeLessThan(0.005)
    mount(<TuneOptions />)
    click(button(/^45°$/))
    const again = live().groups!
    expect(again).toHaveLength(1)
    expect(again[0].id).not.toBe(first.id)
    expect(again[0].gen!.props.rounded).toBe(false)
    expect(Math.abs(lengthOf(live(), "CLK") - (before + 5))).toBeLessThan(0.005)
    type(input("Target length in millimetres"), String(Number((before + 8).toFixed(3))))
    expect(Math.abs(lengthOf(live(), "CLK") - (before + 8))).toBeLessThan(0.005)
    expect(useTune.getState().said).toMatch(/its target/)
    // Drawn again, it says what the meanders add to the net without them, not the length it had with the last pattern.
    expect(useTune.getState().said).toContain(`CLK: ${Number(before.toFixed(3))} mm to`)
  })

  it("keeps the selection on the pattern it draws again, and Remove meanders selects the straight it puts back", () => {
    open()
    const before = lengthOf(live(), "CLK")
    useTune.getState().set({ target: before + 5 })
    tuneAt("clk", 0, null)
    const ids = () => new Set(live().traces.map((t) => `t:${t.id}`))
    expect(uiApi().selection).toEqual(live().groups![0].members.map((id) => `t:${id}`))
    mount(<TuneOptions />)
    click(button(/^One side$/))
    const g = live().groups![0]
    expect(uiApi().selection).toEqual(g.members.map((id) => `t:${id}`))
    expect(uiApi().selection.every((s) => ids().has(s))).toBe(true)
    // Asked for less than the net is without meanders: the pattern goes, and so does its selection.
    type(input("Target length in millimetres"), String(Number((before - 1).toFixed(3))))
    expect(live().groups ?? []).toEqual([])
    expect(uiApi().selection.every((s) => ids().has(s))).toBe(true)
    projectApi().undo()
    const pattern = live().groups![0]
    mount(<GeneratorBlock group={pattern} project={live()} />)
    click(button(/Remove meanders/))
    expect(live().groups ?? []).toEqual([])
    expect(uiApi().selection).toHaveLength(1)
    expect(ids().has(uiApi().selection[0])).toBe(true)
  })

  it("puts a 45° pattern, one track, in the Inspector with its Tune again and Remove meanders", () => {
    open()
    const before = lengthOf(live(), "CLK")
    useTune.getState().set({ target: before + 5, corner: "chamfer" })
    uiApi().setView("pcb")
    tuneAt("clk", 0, null)
    const g = live().groups![0]
    expect(g.members).toHaveLength(1)
    expect(uiApi().selection).toEqual([`t:${g.members[0]}`])
    mount(<Inspector />)
    expect(document.body.textContent).toContain("Tuning pattern")
    click(button(/Remove meanders/))
    expect(live().groups ?? []).toEqual([])
    expect(Math.abs(lengthOf(live(), "CLK") - before)).toBeLessThan(1e-6)
  })
})
