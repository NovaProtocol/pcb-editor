// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { createProject } from "../src/model/ops"
import { registerBrowserSimEngine } from "../src/sim/engine"
import { DEFAULT_SIM, plottedOf, runSimulation, setSimSettings, togglePlotted, useSim } from "../src/store/simStore"
import { testSimEngine } from "./simEngine"

// The Simulation panel's runs: one per change of circuit or settings, the newest one's answer kept.

function rc() {
  let p = createProject("rc")
  for (const [part, props] of [["resistor", { resistance: "1k" }], ["capacitor", { capacitance: "100n" }]] as const) p = runTool(p, "add_component", { part_id: part, props }).project
  for (const [pins, net_name] of [[["R1.1"], "5V"], [["R1.2", "C1.1"], "OUT"], [["C1.2"], "GND"]] as const) p = runTool(p, "connect", { pins, net_name }).project
  return p
}

describe("the Simulation panel's runs", () => {
  let runs = 0
  beforeEach(() => {
    runs = 0
    registerBrowserSimEngine(async () => ({ run: (text, signal) => (runs++, testSimEngine.run(text, signal)) }))
    useSim.setState({ projectId: null, settings: DEFAULT_SIM, status: "idle", report: null })
  })

  it("runs once for a circuit and its settings, again when either changes", async () => {
    const p = rc()
    await runSimulation(p)
    expect(useSim.getState().report?.op?.volts.OUT).toBeCloseTo(5, 6)
    await runSimulation({ ...p })
    expect(runs).toBe(1)
    setSimSettings({ analysis: "tran", stop: 0.001 })
    await runSimulation(p)
    expect(runs).toBe(2)
    expect(useSim.getState().report?.sweep?.x.at(-1)).toBeCloseTo(0.001, 9)
  })

  it("keeps the newest run's answer when an older one ends after it", async () => {
    const p = rc()
    const first = runSimulation(p)
    setSimSettings({ analysis: "tran", stop: 0.001 })
    await Promise.all([first, runSimulation(p)])
    expect(useSim.getState().report?.analysis).toBe("tran")
  })

  it("feeds an AC sweep from the first supply until one is picked", async () => {
    setSimSettings({ analysis: "ac" })
    await runSimulation(rc())
    expect(useSim.getState().settings.input).toBe("5V")
    expect(useSim.getState().report?.problems).toEqual([])
  })

  it("runs again after a rename, which leaves the netlist as it was, and takes off a source whose net is gone", async () => {
    let p = rc()
    setSimSettings({ sources: [{ net: "OUT", wave: { kind: "dc", volts: 1 } }] })
    await runSimulation(p)
    expect(useSim.getState().report?.op?.volts.OUT).toBeCloseTo(1, 6)
    p = runTool(p, "edit_net", { net: "OUT", rename_to: "VOUT" }).project
    await runSimulation(p)
    expect(useSim.getState().settings.sources).toEqual([])
    const report = useSim.getState().report!
    expect(report.problems).toEqual([])
    expect(report.op?.volts.VOUT).toBeCloseTo(5, 6)
    expect(report.notes).toContain("The source on OUT was taken off: that net is gone, or is ground now.")
  })

  it("starts another project from the default settings", async () => {
    await runSimulation(rc())
    setSimSettings({ analysis: "tran" })
    await runSimulation({ ...rc(), id: "another" })
    expect(useSim.getState().settings).toEqual(DEFAULT_SIM)
  })

  it("plots no ground, and a net gone from the sweep holds no slot in the plot", async () => {
    setSimSettings({ analysis: "tran", stop: 0.001 })
    await runSimulation(rc())
    expect(useSim.getState().report?.sweep?.volts.GND).toBeUndefined()
    expect(togglePlotted("GND")).toMatch(/has no curve/)
    setSimSettings({ plotted: ["OUT", "GONE"] })
    expect(plottedOf(useSim.getState().settings, useSim.getState().report)).toEqual(["OUT"])
    expect(togglePlotted("5V")).toBeNull()
    expect(useSim.getState().settings.plotted).toEqual(["OUT", "5V"])
  })
})
