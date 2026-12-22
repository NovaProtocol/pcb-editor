// @vitest-environment jsdom
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { useTune } from "../src/editor/pcb/tuneTool"
import { DEFAULT_TUNE_SETTINGS } from "../src/model/lengthTuning"
import { netLengths } from "../src/model/netLengths"
import type { NetClass, Project } from "../src/model/types"
import { ProjectInspector } from "../src/panels/ProjectInspector"
import { getConnectivity, getLiveAnalysis } from "../src/store/analysis"
import { projectApi } from "../src/store/projectStore"
import { uiApi } from "../src/store/uiStore"
import { bus } from "./lengthBus"
import { turnOnClassic } from "./workstation"

// The classic layout, which the user gets back by turning New layout off; the workstation layout is the default.
turnOnClassic()

// #433 in the classic layout's Nets page (a page of Inspect with nothing selected): its length column and its sort. The rest of #433's panels,
// and the workstation layout's Nets tab, are in `length-tuning-ui.test.tsx`.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLElement
const mount = (ui: ReactElement) => act(() => root.render(ui))
const button = (name: RegExp) => [...document.querySelectorAll("button")].find((b) => name.test(`${b.textContent ?? ""}${b.getAttribute("aria-label") ?? ""}`))
const click = (b: Element | undefined) => act(() => void b!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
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
