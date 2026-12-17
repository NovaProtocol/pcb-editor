// @vitest-environment jsdom
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { projectPairs } from "../src/model/diffPairs"
import { addNetClass } from "../src/model/netClasses"
import { createProject } from "../src/model/ops"
import type { Project } from "../src/model/types"
import { DiffPairsSection } from "../src/panels/DiffPairsSection"
import { ImpedanceSection } from "../src/panels/ImpedanceSection"
import { projectApi } from "../src/store/projectStore"
import { choose } from "./dropdown"

// #432 and #436 in the Inspector, rendered for real: the impedance calculator in Layers (a width for an impedance, a pair's width and gap, written
// into a net class in one click) and the differential pairs in Nets (found by name, taken apart and paired again, paired by hand).

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const mount = (ui: ReactElement) => act(() => root.render(ui))
const button = (name: RegExp) => [...document.querySelectorAll("button")].find((b) => name.test(`${b.textContent ?? ""}${b.getAttribute("aria-label") ?? ""}`))
const click = (b: Element | undefined) => act(() => void b!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const live = () => projectApi().project!
const result = () => document.querySelector('[aria-label="Impedance result"]')?.textContent ?? ""

/** USB_DP, USB_DM and SENSE each on a resistor's pin, on the standard 4-layer board. */
function usb(): Project {
  let p = createProject("usb")
  for (const x of [0, 10, 20]) p = runTool(p, "add_component", { part_id: "resistor", x, y: 0 }).project
  for (const [pin, net] of [["R1.1", "USB_DP"], ["R2.1", "USB_DM"], ["R3.1", "SENSE"]]) p = runTool(p, "connect", { pins: [pin], net_name: net }).project
  return runTool(p, "set_board", { copper_layers: 4 }).project
}

beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  projectApi().open(usb())
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("the impedance calculator", () => {
  it("gives the width for 50 Ω on the front layer, and a pair's for 100 Ω, and writes them into a class", () => {
    projectApi().commit((p) => ({ ...p, rules: addNetClass(p.rules, "USB") }))
    mount(<ImpedanceSection project={live()} />)
    expect(document.body.textContent).toMatch(/Top over Inner 1/)
    expect(result()).toMatch(/Trace width.*mm/)
    expect(result()).toMatch(/Impedance50\.0 Ω/)
    choose("Structure", "pair-microstrip")
    expect(result()).toMatch(/Differential impedance100\.0 Ω/)
    expect(result()).toMatch(/Odd \/ even mode/)
    choose("Net class to apply to", "USB")
    click(button(/^Apply$/))
    const usbClass = live().rules.netClasses!.find((c) => c.name === "USB")!
    expect(usbClass.diffPairWidth).toBeGreaterThan(0.05)
    expect(usbClass.diffPairGap).toBe(live().rules.clearance)
    // The page draws the project the commit made: the note says what was written, while the class still has it.
    mount(<ImpedanceSection project={live()} />)
    expect(document.body.textContent).toMatch(/USB's pairs are now/)
    act(() => projectApi().undo())
    mount(<ImpedanceSection project={live()} />)
    expect(live().rules.netClasses!.find((c) => c.name === "USB")!.diffPairWidth).toBeUndefined()
    expect(document.body.textContent).not.toMatch(/USB's pairs are now/)
  })

  it("offers stripline on an inner layer and says when no width reaches the impedance", () => {
    mount(<ImpedanceSection project={live()} />)
    choose("Layer of the track", "in1")
    expect(document.body.textContent).toMatch(/Inner 1 between Top and Inner 2/)
    choose("Structure", "stripline")
    expect(result()).toMatch(/Impedance50\.0 Ω/)
    const target = document.querySelector<HTMLInputElement>('[aria-label="Target impedance"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(target, "400")
      target.dispatchEvent(new Event("input", { bubbles: true }))
    })
    act(() => void target.dispatchEvent(new FocusEvent("focusout", { bubbles: true })))
    expect(result()).toMatch(/No width from 0.01 to 20 mm gives 400 Ω/)
  })
})

describe("the differential pairs in the Nets page", () => {
  it("lists the pair the names give, takes it apart and pairs it again, and pairs two nets by hand", () => {
    mount(<DiffPairsSection project={live()} />)
    expect(document.querySelector('[aria-label="Pair USB"]')?.textContent).toMatch(/USB_DP.*USB_DM.*by name/)
    click(button(/Take the pair USB apart/))
    expect(projectPairs(live())).toEqual([])
    mount(<DiffPairsSection project={live()} />)
    click(button(/Pair again/))
    expect(projectPairs(live()).map((x) => x.name)).toEqual(["USB"])
    expect(live().diffPairs).toBeUndefined()
    mount(<DiffPairsSection project={live()} />)
    click(button(/Swap USB_DP and USB_DM/))
    expect(projectPairs(live()).map((x) => [x.p, x.n, x.by])).toEqual([["USB_DM", "USB_DP", "user"]])
  })
})
