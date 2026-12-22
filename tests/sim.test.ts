import { describe, expect, it } from "vitest"
import { executeTool, runTool } from "../src/ai/tools"
import { getPart, registerPart } from "../src/model/library"
import { createProject } from "../src/model/ops"
import type { Project } from "../src/model/types"
import { buildNetlist, voltsOfName, type SimRequest } from "../src/sim/netlist"
import { readReport, simulateProject } from "../src/sim/simulate"
import { rhythm } from "../src/sim/tool"
import { testSimEngine } from "./simEngine"

/** A schematic from the copilot's own tools: parts, then nets as lists of pins (a name for supplies and ground). */
function circuit(parts: [string, string, Record<string, string>?][], nets: [string[], string?][]): Project {
  let p = createProject("sim")
  parts.forEach(([part, , props], i) => {
    const out = runTool(p, "add_component", { part_id: part, props: props ?? {}, x: i * 2, y: 0 })
    expect(out.isError, out.result).toBe(false)
    p = out.project
  })
  for (const [pins, name] of nets) {
    const out = runTool(p, "connect", { pins, ...(name && { net_name: name }) })
    expect(out.isError, out.result).toBe(false)
    p = out.project
  }
  return p
}

const op: SimRequest = { analysis: { kind: "op" } }
const run = (p: Project, request: SimRequest) => simulateProject(p, request, testSimEngine)

/** 12 V over 10k and 2k4. */
const divider = () =>
  circuit(
    [["resistor", "R1", { resistance: "10k" }], ["resistor", "R2", { resistance: "2.4k" }]],
    [[["R1.1"], "12V"], [["R1.2", "R2.1"], "OUT"], [["R2.2"], "GND"]],
  )

describe("simulation", () => {
  it("reads a supply's voltage from its name", () => {
    expect(voltsOfName("5V")).toBe(5)
    expect(voltsOfName("+3V3")).toBe(3.3)
    expect(voltsOfName("3.3V")).toBe(3.3)
    expect(voltsOfName("-12V")).toBe(-12)
    expect(voltsOfName("1V8")).toBe(1.8)
    expect(voltsOfName("MCU_3V3")).toBe(3.3)
    expect(voltsOfName("VCC")).toBeNull()
    expect(voltsOfName("V5V")).toBeNull()
    // KiCad's analog rails.
    expect(voltsOfName("+3.3VA")).toBe(3.3)
    expect(voltsOfName("+3V3A")).toBe(3.3)
    expect(voltsOfName("VDDA")).toBeNull()
    // A local power symbol on a sub-sheet carries the sheet's path.
    expect(voltsOfName("/Power/3V3")).toBe(3.3)
  })

  it("solves a divider's operating point to the hand-worked value", async () => {
    const r = await run(divider(), op)
    expect(r.problems).toEqual([])
    expect(r.op!.volts.OUT).toBeCloseTo((12 * 2.4) / 12.4, 4)
    expect(r.op!.volts["12V"]).toBeCloseTo(12, 6)
    expect(r.op!.amps.R1).toBeCloseTo(12 / 12400, 7)
    expect(r.op!.supplied["12V"]).toBeCloseTo(12 / 12400, 7)
    expect(r.supplies).toEqual([{ net: "12V", wave: { kind: "dc", volts: 12 }, from: "name" }])
  })

  it("gives a red LED behind 330 ohm from 5 V its datasheet current", async () => {
    const p = circuit(
      [["resistor", "R1", { resistance: "330" }], ["led", "D1", { color: "red" }]],
      [[["R1.1"], "5V"], [["R1.2", "D1.A"]], [["D1.K"], "GND"]],
    )
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    // About 2.0 V across the LED at 20 mA, a little less at 9 mA: (5 - 1.96) / 331.
    expect(r.op!.amps.D1 * 1000).toBeCloseTo(9.2, 1)
    expect(r.op!.amps.R1).toBeCloseTo(r.op!.amps.D1, 6)
  })

  it("charges an RC to 63 % of a step in one time constant", async () => {
    const p = circuit(
      [["resistor", "R1", { resistance: "10k" }], ["capacitor", "C1", { capacitance: "1uF" }]],
      [[["R1.1"], "IN"], [["R1.2", "C1.1"], "OUT"], [["C1.2"], "GND"]],
    )
    const r = await run(p, { analysis: { kind: "tran", stop: 0.02, step: 1e-5 }, sources: [{ net: "IN", wave: { kind: "step", from: 0, to: 5, at: 0 } }] })
    expect(r.problems).toEqual([])
    const { x, volts } = r.sweep!
    const i = x.findIndex((t) => t >= 0.01 - 1e-9)
    expect(Math.abs(volts.OUT[i] - 5 * (1 - Math.exp(-1))) / 3.1606).toBeLessThan(0.01)
    expect(volts.OUT.at(-1)).toBeGreaterThan(4.3)
  })

  it("puts an RC low-pass 3 dB down at its corner", async () => {
    const p = circuit(
      [["resistor", "R1", { resistance: "1k" }], ["capacitor", "C1", { capacitance: "100n" }]],
      [[["R1.1"], "IN"], [["R1.2", "C1.1"], "OUT"], [["C1.2"], "GND"]],
    )
    const fc = 1 / (2 * Math.PI * 1e3 * 100e-9)
    const r = await run(p, { analysis: { kind: "ac", from: 10, to: 1e6, input: "IN" }, sources: [{ net: "IN", wave: { kind: "dc", volts: 0 } }] })
    expect(r.problems).toEqual([])
    const { x, volts, phase } = r.sweep!
    const i = x.findIndex((f) => f >= fc)
    // The nearest sweep points either side of the corner (20 a decade) are within half a dB of -3 dB.
    expect(volts.OUT[i]).toBeGreaterThan(-3.6)
    expect(volts.OUT[i]).toBeLessThan(-2.5)
    expect(volts.OUT[0]).toBeCloseTo(0, 2)
    expect(phase!.OUT.at(-1)).toBeLessThan(-80)
    // Ground has no gain to plot.
    expect(Object.keys(volts).sort()).toEqual(["IN", "OUT"])
  })

  it("says what stops a run instead of showing numbers", async () => {
    const noGround = circuit([["resistor", "R1"]], [[["R1.1"], "5V"], [["R1.2"], "OUT"]])
    expect((await run(noGround, op)).problems).toEqual(["There is no ground: place a ground symbol or name a net GND."])
    const noSupply = circuit([["resistor", "R1"]], [[["R1.1"], "A"], [["R1.2"], "GND"]])
    expect((await run(noSupply, op)).problems[0]).toMatch(/^Nothing powers the circuit/)
    const r = await run(divider(), { analysis: { kind: "ac", from: 10, to: 1e3, input: "OUT" } })
    expect(r.problems).toEqual(["The AC input OUT isn't a supply or a source: set a source on it first."])
    expect((await run(divider(), { ...op, sources: [{ net: "NOPE", wave: { kind: "dc", volts: 1 } }] })).problems).toEqual(["There is no net named NOPE to drive."])
  })

  it("leaves out parts it has no model for, and parts marked not simulated, and says so", async () => {
    let p = circuit(
      [["resistor", "R1", { resistance: "1k" }], ["resistor", "R2", { resistance: "1k" }], ["crystal", "Y1"], ["crystal", "Y2"]],
      [[["R1.1", "Y1.1"], "5V"], [["R1.2", "R2.1", "Y1.2"], "MID"], [["R2.2"], "GND"], [["Y2.1", "Y2.2"], "CLK"]],
    )
    p = { ...p, components: p.components.map((c) => (c.ref === "R2" ? { ...c, flags: { excludeFromSim: true as const } } : c)) }
    const r = await run(p, op)
    expect(r.skipped).toEqual([
      { ref: "R2", why: "marked not simulated" },
      { ref: "Y1", why: "no model: pins left open" },
      { ref: "Y2", why: "no model: pins left open" },
    ])
    // R2 is out, so nothing pulls MID down: it sits at the supply.
    expect(r.op!.volts.MID).toBeCloseTo(5, 3)
    // Only Y2 is on CLK: it isn't in the circuit solved, so it has no voltage rather than a made-up one.
    expect(Object.keys(r.op!.volts).sort()).toEqual(["5V", "GND", "MID"])
  })

  it("lets a battery power its own net and assumes a voltage only where the name has none, saying so", async () => {
    const p = circuit(
      [["battery", "BT1", { voltage: "9V" }], ["resistor", "R1", { resistance: "1k" }], ["resistor", "R2", { resistance: "1k" }]],
      [[["BT1.+", "R1.1"], "VBAT"], [["R1.2"], "VCC"], [["BT1.-", "R2.2"], "GND"], [["R2.1"], "VCC"]],
    )
    const r = await run(p, op)
    expect(r.supplies).toEqual([{ net: "VCC", wave: { kind: "dc", volts: 5 }, from: "assumed" }])
    expect(r.op!.volts.VBAT).toBeCloseTo(9 - 0.1 * (4 / 1000), 4)
  })

  it("never writes a net's name or a part's text into the netlist", () => {
    const p = circuit(
      [["resistor", "R1", { resistance: "1k\n.control\nshell echo hi" }], ["resistor", "R2", { resistance: "1k" }]],
      [[["R1.1", "R2.1"], "5V"], [["R1.2", "R2.2"], "GND"]],
    )
    const renamed = { ...p, components: p.components.map((c) => (c.ref === "R2" ? { ...c, ref: "R2\n.control" } : c)) }
    const n = buildNetlist(renamed, op)
    expect(n.text).not.toMatch(/control|shell|echo/)
    expect(n.skipped.map((s) => s.ref)).toEqual(["R1"])
  })

  it("keeps a transient under the point limit and says so", () => {
    const n = buildNetlist(divider(), { analysis: { kind: "tran", stop: 1, step: 1e-9 } })
    expect(n.text).toContain(".tran 0.0001 1")
    expect(n.notes).toEqual(["The step was made 100 µs to keep the run under 10,000 points."])
  })

  it("reads a run that didn't converge as a problem, not as numbers", () => {
    const n = buildNetlist(divider(), op)
    const r = readReport(n, op, { vectors: { "v(n1)": [0] }, log: ["Warning: singular matrix:  check node n1", "Note: Starting true gmin stepping"] })
    expect(r.op).toBeUndefined()
    expect(r.problems).toEqual(["The simulation didn't converge: singular matrix: check net 12V."])
  })
})

describe("the simulate tool", () => {
  it("answers in numbers by net and part, through the host's engine", async () => {
    const p = divider()
    const out = await executeTool(p, () => p, "simulate", { analysis: "op" }, { simulator: testSimEngine })
    expect(out.isError).toBe(false)
    expect(out.project).toBe(p)
    expect(out.result).toContain("- Nets: 12V 12 V, GND 0 V, OUT 2.32 V")
    expect(out.result).toContain("Currents (into pin 1, the anode, collector, drain or +): R1 968 µA, R2 968 µA")
    expect(out.result).toContain("Supplies: 12V 12 V (from its name), gives 968 µA")
  })

  it("reports a transient's range and an AC sweep's corner", async () => {
    const p = circuit(
      [["resistor", "R1", { resistance: "1k" }], ["capacitor", "C1", { capacitance: "100n" }]],
      [[["R1.1"], "IN"], [["R1.2", "C1.1"], "OUT"], [["C1.2"], "GND"]],
    )
    const tran = await executeTool(p, () => p, "simulate", { analysis: "tran", stop: 0.002, sources: [{ net: "IN", kind: "square", high: 5, freq: 1000 }], nets: ["OUT"] }, { simulator: testSimEngine })
    expect(tran.result).toMatch(/^Transient, 0 to 2 ms, 1001 points:\n- OUT: min 0 V, max 4\.\d+ V/)
    const ac = await executeTool(p, () => p, "simulate", { analysis: "ac", input: "IN", sources: [{ net: "IN", kind: "dc", volts: 0 }], nets: ["OUT"] }, { simulator: testSimEngine })
    // 1 / (2π · 1k · 100n) = 1.59 kHz.
    expect(ac.result).toContain("- OUT: 0.0 dB at the start, 3 dB down at 1.59 kHz, ")
  })

  it("reads a switching net's frequency, period and duty from its settled part, and says nothing for what doesn't switch", () => {
    const x = Array.from({ length: 4001 }, (_, i) => i * 1e-3)
    // 2 Hz, high a quarter of the time, 0 to 5 V, with the first cycle longer (a 555's first charge).
    const wave = (t: number) => (t < 0.9 ? 5 : t % 0.5 < 0.125 ? 5 : 0)
    const r = rhythm(x, x.map(wave))!
    expect(r.freq).toBeCloseTo(2, 1)
    expect(r.duty).toBeCloseTo(0.25, 1)
    const sine = rhythm(x, x.map((t) => 2.5 + 2.5 * Math.sin(2 * Math.PI * 5 * t)))!
    expect(sine.freq).toBeCloseTo(5, 1)
    expect(sine.duty).toBeCloseTo(0.5, 1)
    // Noise a tenth of the swing is not an edge; two periods are not enough once the first is skipped.
    expect(rhythm(x, x.map((t, i) => 2.5 + 2.5 * Math.sin(2 * Math.PI * 5 * t) + (i % 2 ? 0.2 : -0.2)))!.freq).toBeCloseTo(5, 1)
    expect(rhythm(x.slice(0, 700), x.slice(0, 700).map(wave))).toBeUndefined()
    expect(rhythm(x, x.map(() => 5))).toBeUndefined()
    // A ring that dies away is no oscillator; a wave sampled under 6 times a cycle has no edges to measure.
    expect(rhythm(x, x.map((t) => 2.5 + 2.5 * Math.exp(-t) * Math.sin(2 * Math.PI * 5 * t)))).toBeUndefined()
    expect(rhythm(x, x.map((t) => 2.5 + 2.5 * Math.sin(2 * Math.PI * 250 * t)))).toBeUndefined()
    // A first swing twice the steady one doesn't move the duty off its centre.
    expect(rhythm(x, x.map((t) => (t < 0.15 ? 2 : 0) + 2.5 + 2.5 * Math.sin(2 * Math.PI * 5 * t)))!.duty).toBeCloseTo(0.5, 1)
    expect(rhythm(x, x.map((t) => 5 * (1 - Math.exp(-t))))).toBeUndefined()
    expect(rhythm(x, x.map((i) => 5 + 1e-9 * Math.sin(i * 50)))).toBeUndefined()
  })

  it("tells a sine and a square source's own frequency in a transient", async () => {
    const p = circuit(
      [["resistor", "R1", { resistance: "1k" }], ["capacitor", "C1", { capacitance: "100n" }]],
      [[["R1.1"], "IN"], [["R1.2", "C1.1"], "OUT"], [["C1.2"], "GND"]],
    )
    const sq = await executeTool(p, () => p, "simulate", { analysis: "tran", stop: 0.01, sources: [{ net: "IN", kind: "square", high: 5, freq: 1000 }], nets: ["IN"] }, { simulator: testSimEngine })
    expect(sq.result).toMatch(/- IN: min 0 V, max 5 V, average 2\.\d+ V, end \d+(\.\d+)? V, 1 kHz \(period 1 ms\), duty 50 %/)
    const sine = await executeTool(p, () => p, "simulate", { analysis: "tran", stop: 0.01, sources: [{ net: "IN", kind: "sine", offset: 2.5, amplitude: 2, freq: 1000 }], nets: ["IN"] }, { simulator: testSimEngine })
    expect(sine.result).toMatch(/, 1 kHz \(period 1 ms\), duty 50 %/)
    // A filter that only charges has no frequency.
    const step = await executeTool(p, () => p, "simulate", { analysis: "tran", stop: 0.005, sources: [{ net: "IN", kind: "step", to: 5 }], nets: ["OUT"] }, { simulator: testSimEngine })
    expect(step.result).not.toMatch(/Hz/)
  })

  it("refuses what it can't run, and says where it can't simulate", async () => {
    const p = divider()
    expect((await executeTool(p, () => p, "simulate", { analysis: "tran" }, { simulator: testSimEngine })).result).toBe("Error: A transient needs stop, in seconds.")
    expect((await executeTool(p, () => p, "simulate", { analysis: "op", sources: [{ net: "OUT", kind: "sine" }] }, { simulator: testSimEngine })).result).toBe("Error: Source on OUT: a sine needs amplitude and freq.")
    expect((await executeTool(p, () => p, "simulate", { analysis: "op" })).result).toBe("Error: Simulation isn't available here.")
  })
})

describe("simulation of a net with no DC path", () => {
  it("solves a filter whose input nothing drives, rather than calling the matrix singular", async () => {
    const p = circuit(
      [["resistor", "R1", { resistance: "1k" }], ["capacitor", "C1", { capacitance: "100n" }], ["resistor", "R2", { resistance: "1k" }]],
      [[["R1.1"], "IN"], [["R1.2", "C1.1"], "OUT"], [["C1.2", "R2.2"], "GND"], [["R2.1"], "5V"]],
    )
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    expect(r.op!.volts.OUT).toBeCloseTo(0, 6)
    expect(r.op!.volts["5V"]).toBeCloseTo(5, 6)
  })
})

describe("simulation of parts read from their values", () => {
  it("clamps at a zener's voltage written as 3V3, and reads a pot turned to one end as that end", async () => {
    const zener = circuit(
      [["resistor", "R1", { resistance: "1k" }], ["zener", "D1", { voltage: "3V3" }]],
      [[["R1.1"], "5V"], [["R1.2", "D1.K"], "CLAMP"], [["D1.A"], "GND"]],
    )
    const z = await run(zener, op)
    expect(z.problems).toEqual([])
    expect(z.op!.volts.CLAMP).toBeGreaterThan(3.1)
    expect(z.op!.volts.CLAMP).toBeLessThan(3.5)
    expect(z.notes).toEqual([])
    const pot = circuit([["potentiometer", "RV1", { resistance: "10k", position: "0" }]], [[["RV1.1"], "GND"], [["RV1.3"], "5V"], [["RV1.2"], "WIPER"]])
    expect((await run(pot, op)).op!.volts.WIPER).toBeCloseTo(0, 3)
  })

  it("lists every net a source could drive even when nothing powers the circuit yet", async () => {
    const r = await run(circuit([["resistor", "R1"]], [[["R1.1"], "IN"], [["R1.2"], "GND"]]), op)
    expect(r.problems[0]).toMatch(/^Nothing powers the circuit/)
    expect(r.nets).toEqual(["IN"])
  })
})

describe("the engine", () => {
  it("answers a run ngspice can't solve with no numbers, not the last run's, and doesn't hang", async () => {
    const good = await testSimEngine.run("x\nV1 a 0 5\nR1 a b 1k\nR2 b 0 1k\n.op\n.end\n")
    expect(good.vectors["v(b)"]).toEqual([2.5])
    // Two sources fighting over one node: ngspice can't solve it and writes no answer of its own.
    const bad = await testSimEngine.run("x\nV1 a 0 5\nV2 a 0 3\nR1 a 0 1k\n.op\n.end\n")
    expect(bad.vectors).toEqual({})
    expect(bad.log.join(" ")).toMatch(/singular matrix/)
  })
})

describe("simulation of what review found", () => {
  it("simulates two parts that share a reference, as an unannotated import has them", async () => {
    const p = divider()
    const both = { ...p, components: p.components.map((c) => (c.ref === "R1" || c.ref === "R2" ? { ...c, ref: "R?" } : c)) }
    const r = await run(both, op)
    expect(r.op!.volts.OUT).toBeCloseTo((12 * 2.4) / 12.4, 4)
  })

  it("samples a transient finely enough for its fastest source, and says what an operating point and an AC sweep hold a wave at", async () => {
    const p = circuit([["resistor", "R1", { resistance: "1k" }]], [[["R1.1"], "IN"], [["R1.2"], "GND"]])
    const sources = [{ net: "IN", wave: { kind: "sine" as const, offset: 0, amplitude: 1, freq: 1e5 } }]
    const tran = await run(p, { analysis: { kind: "tran", stop: 1e-3 }, sources })
    expect(Math.max(...tran.sweep!.volts.IN)).toBeGreaterThan(0.95)
    expect((await run(p, { analysis: { kind: "op" }, sources })).notes).toContain("The operating point holds IN at its start, 0 V.")
    expect((await run(p, { analysis: { kind: "ac", from: 10, to: 1e3, input: "IN" }, sources })).notes).toContain("The AC sweep holds IN at its start, 0 V.")
  })
})

describe("simulation of parts not from the built-in library", () => {
  it("reads a supplier's resistor and MOSFET by their reference letter, pins and part number", async () => {
    registerPart({ ...getPart("resistor"), id: "test_lcsc_resistor", name: "0603WAF1001T5E" })
    registerPart({ ...getPart("nmos"), id: "test_supplier_mosfet", name: "AO3400A", description: "N-channel MOSFET" })
    const p = circuit(
      [["test_lcsc_resistor", "R1", { resistance: "1k" }], ["test_supplier_mosfet", "Q1"]],
      [[["R1.1"], "5V"], [["R1.2", "Q1.D"], "DRAIN"], [["Q1.G"], "5V"], [["Q1.S"], "GND"]],
    )
    const r = await run(p, op)
    expect(r.skipped).toEqual([])
    // Gate at 5 V: the MOSFET is on and pulls its drain near ground.
    expect(r.op!.volts.DRAIN).toBeLessThan(0.5)
  })

  it("answers Sakura with what stops the circuit, not as a failed call it would be refused to repeat", async () => {
    const p = circuit([["resistor", "R1"]], [[["R1.1"], "5V"], [["R1.2"], "OUT"]])
    const out = await executeTool(p, () => p, "simulate", { analysis: "op" }, { simulator: testSimEngine })
    expect(out.isError).toBe(false)
    expect(out.result).toMatch(/^Didn't run: There is no ground/)
  })
})

describe("simulation of supplies, as review found them", () => {
  it("powers a rail from the battery through its switch, and leaves it unpowered when the switch is off", async () => {
    const board = (position: string) =>
      circuit(
        [["battery", "BT1", { voltage: "3.7V" }], ["slide_switch", "SW1", { position }], ["resistor", "R1", { resistance: "1k" }]],
        [[["BT1.+", "SW1.1"]], [["SW1.C", "R1.1"], "VCC"], [["R1.2", "BT1.-"], "GND"]],
      )
    const on = await run(board("1"), op)
    expect(on.supplies).toEqual([])
    expect(on.op!.volts.VCC).toBeCloseTo(3.7, 2)
    const off = await run(board("3"), op)
    expect(off.supplies).toEqual([])
    expect(off.op!.volts.VCC).toBeCloseTo(0, 3)
  })

  it("takes GNDA for ground and 12V_SENSE for the signal it is", async () => {
    expect(voltsOfName("12V_SENSE")).toBeNull()
    expect(voltsOfName("PG_3V3")).toBeNull()
    expect(voltsOfName("5V_USB")).toBe(5)
    const p = circuit(
      [["resistor", "R1", { resistance: "100k" }], ["resistor", "R2", { resistance: "10k" }]],
      [[["R1.1"], "12V"], [["R1.2", "R2.1"], "12V_SENSE"], [["R2.2"], "GNDA"]],
    )
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    expect(r.supplies.map((s) => s.net)).toEqual(["12V"])
    expect(r.op!.volts["12V_SENSE"]).toBeCloseTo((12 * 10) / 110, 4)
  })
})
