// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { probeNetName } from "../src/editor/schematic/SimTags"
import { createProject } from "../src/model/ops"
import type { Project } from "../src/model/types"
import { SimulationPanel } from "../src/panels/SimulationPanel"
import { registerBrowserSimEngine } from "../src/sim/engine"
import { DEFAULT_SIM, setSimSettings, togglePlotted, useSim } from "../src/store/simStore"
import { useProjectStore } from "../src/store/projectStore"
import { useUi } from "../src/store/uiStore"
import { testSimEngine } from "./simEngine"

// The Simulation panel's plots: the cursor's readout by pointer and by keys, the phase of an AC sweep, probing a net from
// the schematic, and a part's row showing the part.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** An RC low-pass driven on IN, with a resistor R2 loading OUT. */
function rc(): Project {
  let p = createProject("rc")
  const step = (tool: string, input: object) => {
    const out = runTool(p, tool, input)
    expect(out.isError, out.result).toBe(false)
    p = out.project
  }
  ;[["resistor", { resistance: "1k" }], ["capacitor", { capacitance: "100n" }], ["resistor", { resistance: "100k" }]].forEach(([part, props], i) => step("add_component", { part_id: part, props, x: i * 4, y: 0 }))
  for (const [pins, net_name] of [[["R1.1"], "IN"], [["R1.2", "C1.1", "R2.1"], "OUT"], [["C1.2", "R2.2"], "GND"]] as const) step("connect", { pins, net_name })
  return p
}

let root: Root
let host: HTMLDivElement
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 50)))
  expect(ok(), JSON.stringify({ status: useSim.getState().status, problems: useSim.getState().report?.problems, project: useSim.getState().projectId })).toBe(true)
}

beforeEach(() => {
  registerBrowserSimEngine(async () => testSimEngine)
  useSim.setState({ projectId: null, probing: false, settings: DEFAULT_SIM, status: "idle", report: null })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("the Simulation panel's plots", () => {
  it("reads the AC sweep's gain and phase where the keys put the cursor, and says it", async () => {
    const p = rc()
    useProjectStore.getState().open(p)
    setSimSettings({ analysis: "ac", from: 10, to: 1e6, input: "IN", sources: [{ net: "IN", wave: { kind: "dc", volts: 0 } }], plotted: ["OUT"] })
    act(() => root.render(<SimulationPanel />))
    await until(() => !!useSim.getState().report?.sweep && !!host.querySelector('[role="slider"]'))
    // A gain plot and a phase plot under it.
    expect([...host.querySelectorAll("figure span")].map((s) => s.textContent)).toEqual(expect.arrayContaining(["gain", "phase"]))
    const plot = host.querySelector<HTMLElement>('[role="slider"]')!
    expect(plot.getAttribute("aria-label")).toBe("Gain and phase of OUT against frequency. Arrow keys read it point by point.")
    act(() => plot.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })))
    const readout = () => host.querySelector("figcaption")!.textContent
    // R2 (100k) loads the output: 0.1 dB down before the corner.
    expect(readout()).toBe("At 10 Hz: OUT -0.1 dB 0°")
    act(() => plot.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })))
    // A decade and more past the corner (1.6 kHz): far down, and near -90°.
    expect(readout()).toMatch(/^At 1 MHz: OUT -5\d\.\d dB -(89|90)°$/)
    // A screen reader hears the point as the slider's value, which the keys move.
    expect(plot.getAttribute("aria-valuetext")).toBe(readout())
    // Decade lines and labels to read the corner by.
    expect([...host.querySelectorAll("figure [aria-hidden] span")].map((x) => x.textContent)).toEqual(["10Hz", "100Hz", "1kHz", "10kHz", "100kHz", "1MHz"])
    act(() => plot.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(readout()).toBe("Point at the plot to read it.")
  })

  it("adds a probed net to the plot and takes it off again, and turns probing on and off", async () => {
    const p = rc()
    useProjectStore.getState().open(p)
    setSimSettings({ analysis: "tran", stop: 0.001, sources: [{ net: "IN", wave: { kind: "step", from: 0, to: 5, at: 0 } }], plotted: ["OUT"] })
    act(() => root.render(<SimulationPanel />))
    await until(() => !!useSim.getState().report?.sweep)
    // A click on the wire of IN names the net, as the probe reads it.
    const wire = p.wires.find((w) => probeNetName(p, "", { wire: w.id }) === "IN")
    expect(wire).toBeDefined()
    act(() => togglePlotted("IN"))
    expect(useSim.getState().settings.plotted).toEqual(["OUT", "IN"])
    act(() => togglePlotted("IN"))
    expect(useSim.getState().settings.plotted).toEqual(["OUT"])
    // A net the run has no line for isn't added, and the probe says why.
    expect(togglePlotted("NOPE")).toBe("NOPE has no curve: ground, or a net no simulated part reaches.")
    act(() => togglePlotted("NOPE"))
    expect(useSim.getState().settings.plotted).toEqual(["OUT"])
    const probe = [...host.querySelectorAll("button")].find((b) => b.textContent === "Probe")!
    expect(probe.getAttribute("aria-pressed")).toBe("false")
    act(() => probe.click())
    expect(useSim.getState().probing).toBe(true)
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })))
    expect(useSim.getState().probing).toBe(false)
  })

  it("shows a source as the level an operating point holds it at, and its waveform only in a transient", async () => {
    const p = rc()
    useProjectStore.getState().open(p)
    setSimSettings({ analysis: "op", sources: [{ net: "IN", wave: { kind: "sine", offset: 1, amplitude: 2, freq: 1000 } }] })
    act(() => root.render(<SimulationPanel />))
    await until(() => !!useSim.getState().report?.op)
    const label = (name: string) => host.querySelector(`[aria-label="${name}"]`)
    // No kind to pick and no peak or frequency: one field, the sine's offset, which is what the operating point reads.
    expect(label("Source on IN")).toBeNull()
    expect(label("IN peak")).toBeNull()
    expect((label("IN volts") as HTMLInputElement).value).toBe("1 V")
    expect(useSim.getState().report!.op!.volts.IN).toBeCloseTo(1, 6)
    expect(host.textContent).toContain("Sine in a transient; held at its start here.")
    // A transient plays it: the kind and all its numbers.
    act(() => setSimSettings({ analysis: "tran", stop: 0.001 }))
    await until(() => !!useSim.getState().report?.sweep && !!label("Source on IN") && !!label("IN peak") && !!label("IN frequency"))
    expect(host.textContent).not.toContain("held at its start here")
  })

  it("shows a part on the schematic, selected, when its row is clicked", async () => {
    const p = rc()
    useProjectStore.getState().open(p)
    setSimSettings({ analysis: "op", sources: [{ net: "IN", wave: { kind: "dc", volts: 5 } }] })
    act(() => root.render(<SimulationPanel />))
    await until(() => !!useSim.getState().report?.op)
    const row = [...host.querySelectorAll("button")].find((b) => b.textContent === "R2")!
    act(() => row.click())
    const r2 = p.components.find((c) => c.ref === "R2")!
    expect(useUi.getState().selection).toEqual([`c:${r2.id}`])
    expect(useUi.getState().focusRequest).toMatchObject({ view: "schematic", x: r2.sch.x, y: r2.sch.y })
  })

  it("builds a second edit of a source on the first, before the run of the first answers", async () => {
    useProjectStore.getState().open(rc())
    setSimSettings({ analysis: "tran", stop: 0.001, sources: [{ net: "IN", wave: { kind: "step", from: 0, to: 5, at: 0 } }] })
    act(() => root.render(<SimulationPanel />))
    await until(() => !!useSim.getState().report?.sweep && !!host.querySelector('[aria-label="IN to"]'))
    const commit = (name: string, text: string) => {
      const input = host.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!
      act(() => {
        input.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text)
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      act(() => input.blur())
    }
    commit("IN to", "3")
    commit("IN at", "100u")
    const [source] = useSim.getState().settings.sources
    expect(source).toMatchObject({ net: "IN", wave: { kind: "step", from: 0, to: 3 } })
    expect((source.wave as { at: number }).at).toBeCloseTo(1e-4, 12)
  })
})
