// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { registerPart } from "../src/model/library"
import { createProject } from "../src/model/ops"
import { makeBoxSymbol } from "../src/model/symbols"
import type { Project } from "../src/model/types"
import { SimModelEditor } from "../src/panels/SimModelEditor"
import { useProjectStore } from "../src/store/projectStore"

// Adding a maker's model to a part in the Simulation panel: what is saved where, and when it can't be saved yet.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PINS: [string, string][] = [["1", "OUT"], ["2", "IN-"], ["3", "IN+"], ["4", "V-"], ["8", "V+"]]
registerPart({
  id: "test_editor_amp",
  name: "OPA-Y",
  category: "ICs",
  description: "OPA-Y",
  refPrefix: "U",
  pins: PINS.map(([number, name]) => ({ number, name })),
  symbol: makeBoxSymbol({ left: PINS.slice(0, 3).map(([number, name]) => ({ number, name })), right: PINS.slice(3).map(([number, name]) => ({ number, name })) }),
  footprints: ["soic8"],
  defaultProps: { value: "OPA-Y" },
})

const NAMED = ".subckt AMPY IN+ IN- V+ V- OUT\nE1 OUT 0 IN+ IN- 1e5\n.ends"

function board(props: Record<string, string>[]): Project {
  let p = createProject("models")
  props.forEach((pr, i) => (p = runTool(p, "add_component", { part_id: "test_editor_amp", props: pr, x: i * 6, y: 0 }).project))
  return p
}

let root: Root
let host: HTMLDivElement
let closed = 0
let opened = 0
// A new editor each time, as the panel keys it by the part.
const open = (ref: string) => act(() => root.render(<SimModelEditor key={++opened} refName={ref} onClose={() => closed++} />))
const props = (ref: string) => useProjectStore.getState().project!.components.find((c) => c.ref === ref)!.props
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)

/** Type into the model's text box as a user would: React reads the native value and an input event. */
function type(text: string) {
  const area = host.querySelector("textarea")!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text)
    area.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  closed = 0
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("the model editor", () => {
  it("saves the model, its name and its pin map on the part, and clears the Sim fields it had", () => {
    useProjectStore.getState().open(board([{ "Sim.Params": "r=10k", "Sim.Type": "X" }, {}]))
    open("U1")
    type(NAMED)
    expect(button("Use this model")!.disabled).toBe(false)
    act(() => button("Use this model")!.click())
    expect(props("U1")).toMatchObject({ "Sim.Device": "SUBCKT", "Sim.Name": "AMPY", "Sim.Pins": "3=IN+ 2=IN- 8=V+ 4=V- 1=OUT", "Sim.Text": NAMED })
    expect(props("U1")["Sim.Params"]).toBeUndefined()
    expect(props("U1")["Sim.Type"]).toBeUndefined()
    // "U1 only": U2, of the same part, is left as it was.
    expect(props("U2")["Sim.Text"]).toBeUndefined()
    expect(closed).toBe(1)
  })

  it("hides the part's own default Sim fields under the new model, writing them empty", () => {
    registerPart({ ...(useProjectStore.getState(), { id: "x" }), id: "test_editor_amp_defaults", name: "OPA-Z", category: "ICs", description: "OPA-Z", refPrefix: "U", pins: PINS.map(([number, name]) => ({ number, name })), symbol: makeBoxSymbol({ left: PINS.slice(0, 3).map(([number, name]) => ({ number, name })), right: PINS.slice(3).map(([number, name]) => ({ number, name })) }), footprints: ["soic8"], defaultProps: { value: "OPA-Z", "Sim.Params": "dc=0 ampl=1" } })
    let p = createProject("defaults")
    p = runTool(p, "add_component", { part_id: "test_editor_amp_defaults", x: 0, y: 0 }).project
    useProjectStore.getState().open(p)
    open("U1")
    type(NAMED)
    act(() => button("Use this model")!.click())
    expect(props("U1")["Sim.Params"]).toBe("")
  })

  it("puts back the part's own KiCad Sim fields when the maker's model comes off", () => {
    useProjectStore.getState().open(board([{ "Sim.Device": "SUBCKT", "Sim.Library": "${KIPRJMOD}/opamp.lib", "Sim.Name": "OPA" }]))
    open("U1")
    type(NAMED)
    act(() => button("Use this model")!.click())
    expect(props("U1")["Sim.Library"]).toBeUndefined()
    open("U1")
    act(() => button("Remove model")!.click())
    expect(props("U1")).toMatchObject({ "Sim.Device": "SUBCKT", "Sim.Library": "${KIPRJMOD}/opamp.lib", "Sim.Name": "OPA" })
    expect(props("U1")["Sim.Original"]).toBeUndefined()
    expect(props("U1")["Sim.Text"]).toBeUndefined()
  })

  it("takes off a model the part carries by default (a part picked with its stored model), hiding it", () => {
    registerPart({ id: "test_editor_amp_stored", name: "OPA-S", category: "ICs", description: "OPA-S", refPrefix: "U", pins: PINS.map(([number, name]) => ({ number, name })), symbol: makeBoxSymbol({ left: PINS.slice(0, 3).map(([number, name]) => ({ number, name })), right: PINS.slice(3).map(([number, name]) => ({ number, name })) }), footprints: ["soic8"], defaultProps: { value: "OPA-S", "Sim.Device": "SUBCKT", "Sim.Name": "AMPY", "Sim.Text": NAMED } })
    let p = createProject("stored")
    p = runTool(p, "add_component", { part_id: "test_editor_amp_stored", x: 0, y: 0 }).project
    useProjectStore.getState().open(p)
    open("U1")
    act(() => button("Remove model")!.click())
    expect(props("U1")).toMatchObject({ "Sim.Device": "", "Sim.Name": "", "Sim.Text": "" })
  })

  it("saves it on every part like it when asked, and Remove takes it off every part that has that text", () => {
    useProjectStore.getState().open(board([{}, {}]))
    open("U1")
    type(NAMED)
    act(() => [...host.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "All 2 like it")!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
    act(() => button("Use this model")!.click())
    expect([props("U1")["Sim.Text"], props("U2")["Sim.Text"]]).toEqual([NAMED, NAMED])
    // "U1 only" takes it off U1 alone; "All 2 like it" off both.
    open("U2")
    act(() => button("Remove model")!.click())
    expect([props("U1")["Sim.Text"], props("U2")["Sim.Text"]]).toEqual([NAMED, undefined])
    open("U1")
    act(() => [...host.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "All 2 like it")?.dispatchEvent(new MouseEvent("click", { bubbles: true })))
    act(() => button("Remove from all 1")!.click())
    expect([props("U1")["Sim.Text"], props("U1")["Sim.Name"]]).toEqual([undefined, undefined])
  })

  it("opens with its text box focused, and Escape closes it only when nothing typed would be lost", () => {
    useProjectStore.getState().open(board([{}]))
    open("U1")
    expect(document.activeElement).toBe(host.querySelector("textarea"))
    type(NAMED)
    const esc = () => act(() => host.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    esc()
    expect(closed).toBe(0)
    type("")
    esc()
    expect(closed).toBe(1)
  })

  it("keeps the pin map set by hand while the text is edited, as long as it names the text's ports", () => {
    const numbered = ".subckt N 1 2 3\nR1 1 2 1k\nR2 2 3 1k\n.ends"
    useProjectStore.getState().open(board([{ "Sim.Device": "SUBCKT", "Sim.Name": "N", "Sim.Pins": "3=1 2=2 1=3", "Sim.Text": numbered }]))
    open("U1")
    type(numbered.replace("R2 2 3 1k", "R2 2 3 2k"))
    expect(host.textContent).not.toContain("Pick a pin")
    act(() => button("Use this model")!.click())
    expect(props("U1")).toMatchObject({ "Sim.Pins": "3=1 2=2 1=3", "Sim.Text": numbered.replace("R2 2 3 1k", "R2 2 3 2k") })
    // Ports the map doesn't name: the names give the map again, and here they give none.
    open("U1")
    type(".subckt M a b c\nR1 a b 1k\nR2 b c 1k\n.ends")
    expect(host.textContent).toContain("Pick a pin for a, b, c.")
  })

  it("won't save while a port has no pin, and says which, nor a text the reader refuses", () => {
    useProjectStore.getState().open(board([{}]))
    open("U1")
    // Ports named by number: nothing to map them by, so nothing is guessed.
    type(".subckt N 1 2 3\nR1 1 2 1k\nR2 2 3 1k\n.ends")
    expect(button("Use this model")!.disabled).toBe(true)
    expect(host.textContent).toContain("Pick a pin for 1, 2, 3.")
    type(".control\nshell calc\n.endc")
    expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/runs commands/)
    expect(button("Use this model")!.disabled).toBe(true)
  })
})
