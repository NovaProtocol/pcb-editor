import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { registerPart } from "../src/model/library"
import { createProject } from "../src/model/ops"
import { makeBoxSymbol } from "../src/model/symbols"
import type { PartDef, Project } from "../src/model/types"
import { chipPlan } from "../src/sim/chips"
import { buildNetlist, type SimRequest } from "../src/sim/netlist"
import { executeTool } from "../src/ai/tools"
import { cornerHz } from "../src/sim/tool"
import { simulateProject } from "../src/sim/simulate"
import { built } from "./built"
import { importSheet, place } from "./kicad-sch-parts"
import { testSimEngine } from "./simEngine"

// The chips the simulation has models for, against what their datasheets and the hand formulas say.

/** A chip with named pins, as a supplier's record or the old built-in library drew one. */
function chip(id: string, name: string, pins: [string, string][]): PartDef {
  const half = pins.slice(0, Math.ceil(pins.length / 2))
  const rest = pins.slice(half.length)
  const part: PartDef = {
    id,
    name,
    category: "ICs",
    description: name,
    refPrefix: "U",
    pins: pins.map(([number, pinName]) => ({ number, name: pinName })),
    symbol: makeBoxSymbol({ left: half.map(([number, n]) => ({ number, name: n })), right: rest.map(([number, n]) => ({ number, name: n })) }),
    // A footprint makes it a part of the circuit: a symbol with none is a drawing, which nets don't list.
    footprints: ["soic8"],
    defaultProps: { value: name },
  }
  registerPart(part)
  return part
}

const AMS1117 = chip("test_ams1117_33", "AMS1117-3.3", [["1", "GND"], ["2", "VOUT"], ["3", "VIN"]])
const LM317 = chip("test_lm317", "LM317T", [["1", "ADJ"], ["2", "VO"], ["3", "VI"]])
const LM358 = chip("test_lm358", "LM358", [["1", "1OUT"], ["2", "1IN-"], ["3", "1IN+"], ["4", "GND"], ["5", "2IN+"], ["6", "2IN-"], ["7", "2OUT"], ["8", "V+"]])
const LM393 = chip("test_lm393", "LM393", [["1", "OUTA"], ["2", "INA-"], ["3", "INA+"], ["4", "GND"], ["5", "INB+"], ["6", "INB-"], ["7", "OUTB"], ["8", "VCC"]])
const PC817 = chip("test_pc817", "PC817", [["1", "A"], ["2", "K"], ["3", "E"], ["4", "C"]])

/** A schematic from the copilot's own tools: parts, then nets as lists of pins (a name for supplies and ground). */
function circuit(parts: [string, string, Record<string, string>?][], nets: [string[], string?][], start: Project = createProject("chips")): Project {
  let p = start
  parts.forEach(([part, , props], i) => {
    const out = runTool(p, "add_component", { part_id: part, props: props ?? {}, x: i * 3, y: 0 })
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

/** The frequency of a square wave, from the rising edges after the first. */
function frequency(x: number[], v: number[]): number {
  const mid = (Math.max(...v) + Math.min(...v)) / 2
  const rises = x.filter((_, i) => i > 0 && v[i - 1] < mid && v[i] >= mid)
  return (rises.length - 2) / (rises.at(-1)! - rises[1])
}

describe("regulators", () => {
  const ldo = (load: string) =>
    circuit(
      [[AMS1117.id, "U1"], ["resistor", "R1", { resistance: load }]],
      [[["U1.VIN"], "5V"], [["U1.VOUT", "R1.1"], "3V3"], [["U1.GND", "R1.2"], "GND"]],
    )

  it("holds a 3.3 V rail at 3.3 V, draws its load and its own current from the input, and drops out below it", async () => {
    const r = await run(ldo("33"), op)
    expect(r.problems).toEqual([])
    // The rail is the regulator's now, not a supply from its name.
    expect(r.supplies.map((s) => s.net)).toEqual(["5V"])
    expect(r.op!.volts["3V3"]).toBeCloseTo(3.3, 2)
    expect(r.op!.amps["U1.VOUT"]).toBeCloseTo(0.1, 3)
    // 100 mA to the load and 5 mA for itself, from 5 V.
    expect(r.op!.supplied["5V"]).toBeCloseTo(0.105, 3)
    // 3.8 V in: 1.1 V dropout and 0.1 ohm, about 2.69 V out.
    const low = await run(ldo("33"), { ...op, sources: [{ net: "5V", wave: { kind: "dc", volts: 3.8 } }] })
    expect(low.op!.volts["3V3"]).toBeGreaterThan(2.6)
    expect(low.op!.volts["3V3"]).toBeLessThan(2.75)
    expect(low.notes.join(" ")).toMatch(/U1 \(AMS1117-3\.3 3\.3 V regulator/)
  })

  it("takes an enable pin left unwired as on and says so, and is off with its enable on ground", async () => {
    const AP2112 = chip("test_ap2112", "AP2112K-3.3", [["1", "VIN"], ["2", "GND"], ["3", "EN"], ["4", "NC"], ["5", "VOUT"]])
    const ldoWith = (enable: [string[], string?][]) =>
      circuit([[AP2112.id, "U1"], ["resistor", "R1", { resistance: "100" }]], [[["U1.VIN"], "5V"], [["U1.VOUT", "R1.1"], "3V3"], [["U1.GND", "R1.2"], "GND"], ...enable])
    const open = await run(ldoWith([]), op)
    expect(open.op!.volts["3V3"]).toBeCloseTo(3.3, 2)
    expect(open.notes).toContain("U1's enable pin isn't wired: taken as on.")
    const off = await run(ldoWith([[["U1.EN"], "GND"]]), op)
    expect(off.op!.volts["3V3"]).toBeLessThan(0.1)
    expect(off.notes.join(" ")).not.toMatch(/enable pin/)
  })

  it("keeps the supply behind a protection diode, and sees an input fed through a resistor as fed", async () => {
    // The datasheet's diode from output back to input (anode on 3V3, cathode on 5V): it carries nothing back to the input.
    const diode = circuit(
      [[AMS1117.id, "U1"], ["resistor", "R1", { resistance: "330" }], ["diode", "D1"]],
      [[["U1.VIN", "D1.K"], "5V"], [["U1.VOUT", "R1.1", "D1.A"], "3V3"], [["U1.GND", "R1.2"], "GND"]],
    )
    const r = await run(diode, op)
    expect(r.supplies.map((s) => s.net)).toEqual(["5V"])
    expect(r.op!.volts["5V"]).toBeCloseTo(5, 3)
    expect(r.op!.volts["3V3"]).toBeCloseTo(3.3, 2)
    // 5V through a 1 ohm resistor into the input: fed, so no note that nothing powers it.
    const fedThroughR = circuit(
      [[AMS1117.id, "U1"], ["resistor", "R1", { resistance: "330" }], ["resistor", "R2", { resistance: "1" }]],
      [[["R2.1"], "5V"], [["R2.2", "U1.VIN"], "VIN_F"], [["U1.VOUT", "R1.1"], "3V3"], [["U1.GND", "R1.2"], "GND"]],
    )
    const f = await run(fedThroughR, op)
    expect(f.notes.join(" ")).not.toMatch(/nothing powering/)
    expect(f.op!.volts["3V3"]).toBeCloseTo(3.3, 2)
  })

  it("doesn't let a regulator power itself through its protection diode", async () => {
    const LM7805 = chip("test_lm7805_diode", "LM7805", [["1", "IN"], ["2", "GND"], ["3", "OUT"]])
    // The input comes from a connector nothing simulates; the diode runs from the output back to the input.
    const p = circuit(
      [[LM7805.id, "U1"], ["resistor", "R1", { resistance: "1k" }], ["diode", "D1"]],
      [[["U1.IN", "D1.K"], "RAW"], [["U1.OUT", "R1.1", "D1.A"], "+5V"], [["U1.GND", "R1.2"], "GND"]],
    )
    const r = await run(p, op)
    expect(r.supplies.map((s) => s.net)).toEqual(["+5V"])
    expect(r.op!.volts["+5V"]).toBeCloseTo(5, 3)
    expect(r.notes).toContain("U1's input has nothing powering it, so +5V is held at what its name says: drive the input to simulate U1.")
  })

  it("follows an enable a simulated chip drives (a comparator's output), not taking it as on", async () => {
    const AP = chip("test_ap2112_cmp", "AP2112K-3.3", [["1", "VIN"], ["2", "GND"], ["3", "EN"], ["4", "NC"], ["5", "VOUT"]])
    const p = (vin: number) =>
      run(
        circuit(
          [[AP.id, "U1"], [LM393.id, "U2"], ["resistor", "R1", { resistance: "100" }], ["resistor", "R2", { resistance: "10k" }]],
          [[["U1.VIN", "U2.VCC", "R2.1"], "5V"], [["U1.VOUT", "R1.1"], "3V3"], [["U1.GND", "R1.2", "U2.GND"], "GND"], [["U2.OUTA", "U1.EN", "R2.2"], "EN"], [["U2.INA+"], "SENSE"], [["U2.INA-"], "REF"]],
        ),
        { ...op, sources: [{ net: "SENSE", wave: { kind: "dc", volts: vin } }, { net: "REF", wave: { kind: "dc", volts: 2.5 } }] },
      )
    expect((await p(2)).op!.volts["3V3"]).toBeLessThan(0.1)
    expect((await p(3)).op!.volts["3V3"]).toBeCloseTo(3.3, 2)
  })

  it("takes an enable that only unsimulated parts drive as on, and says so", async () => {
    const AP = chip("test_ap2112_gpio", "AP2112K-3.3", [["1", "VIN"], ["2", "GND"], ["3", "EN"], ["4", "NC"], ["5", "VOUT"]])
    const MCU = chip("test_mcu_gpio", "STM32F030", [["1", "PA0"], ["2", "VDD"], ["3", "VSS"]])
    const p = circuit(
      [[AP.id, "U1"], [MCU.id, "U2"], ["resistor", "R1", { resistance: "100" }]],
      [[["U1.VIN"], "5V"], [["U1.VOUT", "R1.1"], "3V3"], [["U1.GND", "R1.2", "U2.VSS"], "GND"], [["U1.EN", "U2.PA0"], "LDO_EN"]],
    )
    const r = await run(p, op)
    expect(r.op!.volts["3V3"]).toBeCloseTo(3.3, 2)
    expect(r.notes).toContain("U1's enable is on LDO_EN, which nothing simulated drives: taken as on.")
  })

  it("limits a short on its output to about its current limit", async () => {
    const r = await run(ldo("0.1"), op)
    expect(r.problems).toEqual([])
    expect(r.op!.amps["U1.VOUT"]).toBeGreaterThan(0.95)
    expect(r.op!.amps["U1.VOUT"]).toBeLessThan(1.05)
  })

  it("leaves an output's name to say its voltage when nothing powers the regulator's input, and says so", async () => {
    const p = circuit(
      [[AMS1117.id, "U1"], ["resistor", "R1", { resistance: "330" }]],
      [[["U1.VIN"], "RAW"], [["U1.VOUT", "R1.1"], "3V3"], [["U1.GND", "R1.2"], "GND"]],
    )
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    expect(r.op!.volts["3V3"]).toBeCloseTo(3.3, 3)
    expect(r.supplies).toEqual([{ net: "3V3", wave: { kind: "dc", volts: 3.3 }, from: "name" }])
    expect(r.notes).toContain("U1's input has nothing powering it, so 3V3 is held at what its name says: drive the input to simulate U1.")
    // Driven, it powers its output itself.
    const driven = await run(p, { ...op, sources: [{ net: "RAW", wave: { kind: "dc", volts: 5 } }] })
    expect(driven.supplies.map((s) => s.net)).toEqual(["RAW"])
    expect(driven.op!.volts["3V3"]).toBeCloseTo(3.3, 2)
  })

  it("sets an LM317 to 1.25 V times one plus R2 over R1, plus its adjust current through R2", async () => {
    const p = circuit(
      [[LM317.id, "U1"], ["resistor", "R1", { resistance: "240" }], ["resistor", "R2", { resistance: "720" }]],
      [[["U1.VI"], "12V"], [["U1.VO", "R1.1"], "OUT"], [["U1.ADJ", "R1.2", "R2.1"]], [["R2.2"], "GND"]],
    )
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    expect(r.op!.volts.OUT).toBeCloseTo(1.25 * (1 + 720 / 240) + 50e-6 * 720, 2)
  })

  it("powers a 3.3 V regulator from a 5 V one, each from the one before", async () => {
    const LM7805 = chip("test_lm7805", "LM7805", [["1", "IN"], ["2", "GND"], ["3", "OUT"]])
    const p = circuit(
      [[LM7805.id, "U1"], [AMS1117.id, "U2"], ["resistor", "R1", { resistance: "330" }]],
      [[["U1.IN"], "VIN_RAW"], [["U1.OUT", "U2.VIN"], "+5V"], [["U2.VOUT", "R1.1"], "+3V3"], [["U1.GND", "U2.GND", "R1.2"], "GND"]],
    )
    const r = await run(p, { ...op, sources: [{ net: "VIN_RAW", wave: { kind: "dc", volts: 9 } }] })
    expect(r.problems).toEqual([])
    expect(r.supplies.map((s) => s.net)).toEqual(["VIN_RAW"])
    expect(r.op!.volts["+5V"]).toBeCloseTo(5, 2)
    expect(r.op!.volts["+3V3"]).toBeCloseTo(3.3, 2)
  })

  it("simulates the shipped 3.3 V supply's AMS1117 from its input", async () => {
    const r = await run(built("regulator"), op)
    expect(r.problems).toEqual([])
    expect(r.skipped.map((s) => s.ref)).not.toContain("U1")
    expect(r.op!.volts["3V3"]).toBeCloseTo(3.3, 2)
  })
})

describe("op-amps", () => {
  /** A non-inverting stage of gain 11 on a single 5 V supply. */
  const amp = () =>
    circuit(
      [[LM358.id, "U1"], ["resistor", "R1", { resistance: "1k" }], ["resistor", "R2", { resistance: "10k" }]],
      [[["U1.V+"], "5V"], [["U1.GND", "R1.2"], "GND"], [["U1.1IN+"], "IN"], [["U1.1IN-", "R1.1", "R2.1"]], [["U1.1OUT", "R2.2"], "OUT"]],
    )

  it("gains one plus R2 over R1, and stops 1.5 V under its supply", async () => {
    const r = await run(amp(), { ...op, sources: [{ net: "IN", wave: { kind: "dc", volts: 0.2 } }] })
    expect(r.problems).toEqual([])
    expect(r.op!.volts.OUT).toBeCloseTo(2.2, 3)
    const high = await run(amp(), { ...op, sources: [{ net: "IN", wave: { kind: "dc", volts: 1 } }] })
    expect(high.op!.volts.OUT).toBeGreaterThan(3.3)
    expect(high.op!.volts.OUT).toBeLessThan(3.5)
    // Unit B has nothing wired: it isn't part of the circuit, and nothing about it is said wrong.
    expect(r.skipped).toEqual([])
  })

  it("rolls off at its gain-bandwidth over its gain", async () => {
    const r = await run(amp(), { analysis: { kind: "ac", from: 10, to: 10e6, input: "IN" }, sources: [{ net: "IN", wave: { kind: "dc", volts: 0.2 } }] })
    expect(r.problems).toEqual([])
    const { x, volts } = r.sweep!
    expect(volts.OUT[0]).toBeCloseTo(20 * Math.log10(11), 1)
    // 1 MHz over a gain of 11: about 91 kHz.
    const corner = cornerHz(x, volts.OUT)
    expect(corner).toBeGreaterThan(80e3)
    expect(corner).toBeLessThan(100e3)
  })

  it("reads a KiCad op-amp's units: each unit's + and -, and its unnamed output", async () => {
    const sheet = importSheet({
      symbols: [place("Test:OPA2", "100 100", "U1", { unit: 1, value: "TL072" }), place("Test:OPA2", "100 140", "U1", { unit: 2, value: "TL072" }), place("Test:OPA2", "140 100", "U1", { unit: 3, value: "TL072" })],
      wires: [],
      labels: [],
    })
    const p = circuit(
      [["resistor", "R1", { resistance: "10k" }], ["resistor", "R2", { resistance: "47k" }]],
      // Unit B as an inverting stage of gain -4.7, unit A a follower; ±15 V.
      [[["U1.8"], "+15V"], [["U1.4"], "-15V"], [["U1.5"], "GND"], [["R1.1"], "IN"], [["R1.2", "U1.6", "R2.1"]], [["U1.7", "R2.2"], "OUT"], [["U1.3"], "IN2"], [["U1.1", "U1.2"], "FOLLOW"]],
      sheet,
    )
    // A KiCad schematic's own nets are named with their sheet's path.
    const r = await run(p, { ...op, sources: [{ net: "/IN", wave: { kind: "dc", volts: 1 } }, { net: "/IN2", wave: { kind: "dc", volts: 2 } }] })
    expect(r.problems).toEqual([])
    expect(r.op!.volts["/OUT"]).toBeCloseTo(-4.7, 2)
    expect(r.op!.volts["/FOLLOW"]).toBeCloseTo(2, 3)
    expect(r.notes.join(" ")).toMatch(/U1 \(TL072 op-amp: 3 MHz/)
  })

  it("leaves out an op-amp whose supply pins aren't wired, rather than run it on floating rails", () => {
    const p = circuit([[LM358.id, "U1"], ["resistor", "R1", { resistance: "1k" }]], [[["U1.1IN+"], "IN"], [["U1.1OUT", "U1.1IN-", "R1.1"], "OUT"], [["R1.2"], "GND"]])
    expect(buildNetlist(p, { ...op, sources: [{ net: "IN", wave: { kind: "dc", volts: 1 } }] }).skipped).toEqual([{ ref: "U1", why: "LM358: its supply or ground pins aren't wired: pins left open" }])
  })
})

describe("op-amp symbols in other shapes", () => {
  it("reads a single op-amp whose output KiCad leaves unnamed, and Microchip's VOUTA and VINA+ names", () => {
    const single = chip("test_lm741_kicad", "LM741", [["1", "NULL"], ["2", "-"], ["3", "+"], ["4", "V-"], ["5", "NULL"], ["6", "6"], ["7", "V+"], ["8", "NC"]])
    single.pins[5].unnamed = true
    expect(chipPlan(single, { ref: "U1", props: {} } as never, undefined)).toMatchObject({ model: "cb_opamp", units: [{ ports: ["3", "2", "6", "7", "4"] }] })
    const mcp = chip("test_mcp6002_names", "MCP6002", [["1", "VOUTA"], ["2", "VINA-"], ["3", "VINA+"], ["4", "VSS"], ["5", "VINB+"], ["6", "VINB-"], ["7", "VOUTB"], ["8", "VDD"]])
    expect(chipPlan(mcp, { ref: "U2", props: {} } as never, undefined)).toMatchObject({ model: "cb_opamp", units: [{ ports: ["3", "2", "1", "8", "4"] }, { ports: ["5", "6", "7", "8", "4"] }] })
  })
})

describe("comparators", () => {
  it("pulls its open-collector output low when + is under -, and lets the pull-up have it otherwise", async () => {
    const p = (vin: number) =>
      run(
        circuit(
          [[LM393.id, "U1"], ["resistor", "R1", { resistance: "10k" }]],
          [[["U1.VCC", "R1.1"], "5V"], [["U1.GND"], "GND"], [["U1.INA+"], "IN"], [["U1.INA-"], "REF"], [["U1.OUTA", "R1.2"], "OUT"]],
        ),
        { ...op, sources: [{ net: "IN", wave: { kind: "dc", volts: vin } }, { net: "REF", wave: { kind: "dc", volts: 2.5 } }] },
      )
    expect((await p(2)).op!.volts.OUT).toBeLessThan(0.1)
    expect((await p(3)).op!.volts.OUT).toBeCloseTo(5, 2)
  })
})

describe("555 timers", () => {
  it("runs the shipped blinker at 1.44 / ((R2 + 2 R3) C1), and rests with its output low", async () => {
    const p = built("blinker")
    const f = 1.44 / ((10e3 + 2 * 68e3) * 10e-6)
    const r = await run(p, { analysis: { kind: "tran", stop: 8 / f } })
    expect(r.problems).toEqual([])
    const got = frequency(r.sweep!.x, r.sweep!.volts.U1_OUT)
    expect(Math.abs(got / f - 1)).toBeLessThan(0.05)
    const rest = await run(p, op)
    expect(rest.problems).toEqual([])
    expect(rest.notes.join(" ")).toMatch(/555 timer: the operating point shows it at rest/)
  })

  it("tells the blinker's frequency, period and duty in the transient summary, against 1.44 / ((R2 + 2 R3) C1)", async () => {
    const p = built("blinker")
    const f = 1.44 / ((10e3 + 2 * 68e3) * 10e-6)
    const out = await executeTool(p, () => p, "simulate", { analysis: "tran", stop: 8 / f, nets: ["U1_OUT"] }, { simulator: testSimEngine })
    const m = /- U1_OUT: .*, ([\d.]+) Hz \(period ([\d.]+) s\), duty (\d+) %/.exec(out.result)
    expect(m, out.result).not.toBeNull()
    expect(Math.abs(Number(m![1]) / f - 1)).toBeLessThan(0.05)
    // High while C1 charges through R2 + R3, low while it discharges through R3: (R2 + R3) / (R2 + 2 R3) = 53 %.
    expect(Math.abs(Number(m![3]) - 53.4)).toBeLessThan(5)
  })
})

describe("optocouplers", () => {
  it("passes its current transfer ratio times the LED's current to the transistor, saturating with a big pull-up", async () => {
    const p = (pullup: string) =>
      circuit(
        [[PC817.id, "U1"], ["resistor", "R1", { resistance: "1k" }], ["resistor", "R2", { resistance: pullup }]],
        [[["R1.1", "R2.1"], "5V"], [["R1.2", "U1.A"]], [["U1.K", "U1.E"], "GND"], [["U1.C", "R2.2"], "OUT"]],
      )
    // About 3.8 mA through the LED; 100 % passes 3.8 mA, 0.38 V across 100 ohm.
    expect((await run(p("100"), op)).op!.volts.OUT).toBeCloseTo(5 - 0.38, 1)
    expect((await run(p("10k"), op)).op!.volts.OUT).toBeLessThan(0.2)
  })

  it("reads KiCad's own PC817 symbol by its pinout, and leaves out one whose pins say nothing", () => {
    const unnamed = chip("test_pc817_unnamed", "PC817", [["1", "1"], ["2", "2"], ["3", "3"], ["4", "4"]])
    const c = { ref: "U1", props: { value: "PC817" } } as never
    expect(chipPlan(unnamed, c, "Isolator:PC817")).toMatchObject({ model: "cb_opto", units: [{ ports: ["1", "2", "4", "3"] }] })
    // A schematic's rescued copy of it is the same symbol.
    expect(chipPlan(unnamed, c, "myboard-rescue:PC817-Isolator")).toMatchObject({ model: "cb_opto" })
    expect(chipPlan(unnamed, c, undefined)).toEqual({ skip: "PC817: its pins have no names to tell the LED's from the transistor's" })
    // A dual or quad has its second LED on 3 and 4: not given the PC817's pinout.
    for (const lib of ["Isolator:LTV-827", "Isolator:LTV-847S", "Isolator:TLP291-4"]) expect(chipPlan(unnamed, c, lib)).not.toMatchObject({ model: "cb_opto" })
    expect(chipPlan(unnamed, c, "Isolator:TLP291")).toMatchObject({ model: "cb_opto", units: [{ ports: ["1", "2", "4", "3"] }] })
  })
})

describe("chips the simulation can't read", () => {
  it("says why, and leaves the pins open", async () => {
    const odd = chip("test_odd_ldo", "AMS1117-3.3", [["1", "1"], ["2", "2"], ["3", "3"]])
    const p = circuit([[odd.id, "U1"]], [[["U1.1"], "GND"], [["U1.3"], "5V"]])
    const n = buildNetlist(p, op)
    expect(n.skipped).toEqual([{ ref: "U1", why: "AMS1117-3.3: its symbol doesn't name the input, output and ground pins, so they can't be told apart: pins left open" }])
    const noVolts = chip("test_ams_novolts", "AMS1117", [["1", "GND"], ["2", "VOUT"], ["3", "VIN"]])
    expect(chipPlan(noVolts, { ref: "U2", props: {} } as never, undefined)).toEqual({ skip: "a 1117 regulator whose part number gives no output voltage" })
  })

  it("reads a regulator's voltage from its part number in each maker's style", () => {
    const vset = (name: string) => {
      const plan = chipPlan(chip(`test_${name}`, name, [["1", "GND"], ["2", "VO"], ["3", "VI"]]), { ref: "U1", props: {} } as never, undefined)
      return plan && "params" in plan ? plan.params.vset : null
    }
    expect(vset("LD1117S33TR")).toBe(3.3)
    expect(vset("MCP1700-3302E/TT")).toBe(3.3)
    expect(vset("XC6206P332MR")).toBe(3.3)
    expect(vset("TLV1117-50")).toBe(5)
    expect(vset("L7812CV")).toBe(12)
    expect(vset("MC78L05ACP")).toBe(5)
    expect(vset("HT7333")).toBe(3.3)
    expect(vset("ME6211C33M5G")).toBe(3.3)
    expect(vset("AMS1117-3V3")).toBe(3.3)
    expect(vset("AP2112K-1V8")).toBe(1.8)
    expect(vset("SPX1117M3-L-5-0")).toBe(5)
    expect(vset("SPX1117M3-L-3-3/TR")).toBe(3.3)
    expect(vset("SPX1117M3-3.3")).toBe(3.3)
    expect(vset("SPX1117M3-5.0")).toBe(5)
    // A package digit before the dash, onsemi's 12 V NCP1117, a 10 V LP2985 and two decimals.
    expect(vset("AZ1117CH2-3.3")).toBe(3.3)
    expect(vset("NCP1117ST12T3G")).toBe(12)
    expect(vset("NCP1117-12_SOT223")).toBe(12)
    expect(vset("NCP1117ST15T3G")).toBe(1.5)
    expect(vset("LP2985-10DBVR")).toBe(10)
    expect(vset("LP2985-10.0")).toBe(10)
    expect(vset("LP2985-33DBVR")).toBe(3.3)
    expect(vset("MIC5205-2.85YM5")).toBe(2.85)
    // The part's value says what it is, before the library symbol it was drawn with (a real board's HT7550 on KiCad's MCP1700).
    const drawn = chip("test_ht7550_on_mcp1700", "MCP1700x-120xxTT", [["1", "GND"], ["2", "VI"], ["3", "VO"]])
    const plan = chipPlan(drawn, { ref: "U2", props: { value: "HT7550-1" } } as never, "Regulator_Linear:MCP1700x-120xxTT")
    expect(plan && "params" in plan && plan.params.vset).toBe(5)
  })
})

// Round 3 (December 2026): chips met on fewer real boards, with their makers' typical numbers.

describe("negative regulators", () => {
  // KiCad's own pin names for the 79xx and the LM337.
  const L7905 = chip("test_l7905", "L7905", [["1", "GND"], ["2", "VI"], ["3", "VO"]])
  const LM337 = chip("test_lm337", "LM337_TO220", [["1", "ADJ"], ["2", "VI"], ["3", "VO"]])

  it("holds -5 V from -12 V, sinking its load and drawing its own current into the input, and drops out above it", async () => {
    const p = circuit([[L7905.id, "U1"], ["resistor", "R1", { resistance: "100" }]], [[["U1.VI"], "VIN"], [["U1.VO", "R1.1"], "-5V"], [["U1.GND", "R1.2"], "GND"]])
    const r = await run(p, { ...op, sources: [{ net: "VIN", wave: { kind: "dc", volts: -12 } }] })
    expect(r.problems).toEqual([])
    expect(r.supplies.map((s) => s.net)).toEqual(["VIN"])
    expect(r.op!.volts["-5V"]).toBeCloseTo(-5, 2)
    expect(r.notes.join(" ")).toMatch(/U1 \(L7905 -5 V regulator: 1\.4 V dropout/)
    const low = await run(p, { ...op, sources: [{ net: "VIN", wave: { kind: "dc", volts: -5.5 } }] })
    expect(low.op!.volts["-5V"]).toBeCloseTo(-4.1, 1)
  })

  it("reads each maker's 79xx and its size from the part number", () => {
    const plan = (name: string) => {
      const p = chipPlan(chip(`test_${name}`, name, [["1", "GND"], ["2", "VI"], ["3", "VO"]]), { ref: "U1", props: {} } as never, undefined)
      return p && "params" in p ? [p.model, p.params.vset, p.params.ilim] : p
    }
    expect(plan("MC7912CT")).toEqual(["cb_nldo", 12, 1.5])
    expect(plan("LM79L05ACZ")).toEqual(["cb_nldo", 5, 0.14])
    expect(plan("MC79M15CDTG")).toEqual(["cb_nldo", 15, 0.7])
    expect(plan("L7805CV")).toEqual(["cb_ldo", 5, 1.5])
    // TI's LM3370 is a buck converter, not an LM337.
    expect(plan("LM3370")).not.toEqual(expect.arrayContaining(["cb_nladj"]))
  })

  it("sets an LM337 to -1.25 V times one plus R2 over R1, less its adjust current through R2", async () => {
    const p = circuit(
      [[LM337.id, "U1"], ["resistor", "R1", { resistance: "120" }], ["resistor", "R2", { resistance: "1k" }]],
      [[["U1.VI"], "-15V"], [["U1.VO", "R1.1"], "OUT"], [["U1.ADJ", "R1.2", "R2.1"]], [["R2.2"], "GND"]],
    )
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    // Within ngspice's own 0.1 % (its RELTOL): the 1.25 V is multiplied by nine here.
    expect(Math.abs(r.op!.volts.OUT / (-1.25 * (1 + 1000 / 120) - 65e-6 * 1000) - 1)).toBeLessThan(2e-3)
  })
})

describe("shunt references", () => {
  // KiCad's pinouts: the TL431 in SOT-23 (K, REF, A) and the LM4040 in SOT-23 (K, A, NC).
  const TL431 = chip("test_tl431", "TL431DBZ", [["1", "K"], ["2", "REF"], ["3", "A"]])
  const LM4040 = chip("test_lm4040_25", "LM4040DBZ-2.5", [["1", "K"], ["2", "A"], ["3", "NC"]])

  it("holds a TL431's cathode at 2.495 V times one plus R1 over R2, sinking what its resistor brings", async () => {
    const p = circuit(
      [[TL431.id, "U1"], ["resistor", "R1", { resistance: "10k" }], ["resistor", "R2", { resistance: "10k" }], ["resistor", "R3", { resistance: "1k" }]],
      [[["R3.1"], "12V"], [["R3.2", "U1.K", "R1.1"], "VREF"], [["R1.2", "R2.1", "U1.REF"]], [["R2.2", "U1.A"], "GND"]],
    )
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    expect(r.op!.volts.VREF).toBeCloseTo(2.495 * 2, 2)
    // A chip's pin current is what comes out of it: a shunt takes it in.
    expect(r.op!.amps["U1.K"]).toBeCloseTo(-((12 - 4.99) / 1000 - 4.99 / 20e3), 4)
  })

  it("holds a two-pin reference at its voltage, and reads the voltage from each way of writing it", async () => {
    const p = circuit([[LM4040.id, "U1"], ["resistor", "R1", { resistance: "4.7k" }]], [[["R1.1"], "5V"], [["R1.2", "U1.K"], "REF"], [["U1.A"], "GND"]])
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    expect(r.op!.volts.REF).toBeCloseTo(2.5, 2)
    const volts = (name: string) => {
      const plan = chipPlan(chip(`test_${name}`, name, [["1", "K"], ["2", "A"], ["3", "REF"]]), { ref: "U1", props: {} } as never, undefined)
      return plan && "params" in plan ? plan.params.vref : plan
    }
    expect(volts("LM4040B25IDBZR")).toBe(2.5)
    expect(volts("LM4040DBZ-4.1")).toBe(4.096)
    expect(volts("LM4040AIM3-10.0")).toBe(10)
    expect(volts("LM385Z-1.2")).toBe(1.235)
    expect(volts("TLV431ASN1T1G")).toBe(1.24)
    // TI's TLV4314 is a quad op-amp, not a TLV431.
    expect(chipPlan(chip("test_TLV4314", "TLV4314", [["1", "K"], ["2", "A"], ["3", "REF"]]), { ref: "U1", props: {} } as never, undefined)).not.toMatchObject({ model: "cb_431" })
    expect(volts("LM4041DIM3-1.2")).toBe(1.225)
    expect(volts("LM4041CIM3-1.2")).toBe(1.225)
    expect(volts("LM4041B12IDBZR")).toBe(1.225)
    expect(volts("LM385BZ-2.5")).toBe(2.5)
    expect(volts("LM385M3-1.2")).toBe(1.235)
    expect(volts("LM385LP-2-5")).toBe(2.5)
    expect(volts("LM385BLP-1-2")).toBe(1.235)
    // ST's TS431 and Diodes' AZ432 are 1.24 V parts; the TL432 is a TL431.
    expect(volts("TS431AILT")).toBe(1.24)
    expect(volts("AZ432ANTR-E1")).toBe(1.24)
    expect(volts("TL432AIDBZR")).toBe(2.495)
    expect(volts("LM4040DBZ")).toEqual({ skip: "an LM4040 whose part number gives no voltage" })
  })

  it("takes a reference's + as its cathode", async () => {
    const plus = chip("test_lm385_plus", "LM385Z-1.2", [["1", "+"], ["2", "-"]])
    const p = circuit([[plus.id, "U1"], ["resistor", "R1", { resistance: "10k" }]], [[["R1.1"], "5V"], [["R1.2", "U1.+"], "REF"], [["U1.-"], "GND"]])
    expect((await run(p, op)).op!.volts.REF).toBeCloseTo(1.235, 2)
  })

  it("holds a negative reference under ground from VEE, taken as -12 V, and conducts as a diode turned round", async () => {
    const p = circuit([[LM4040.id, "U1"], ["resistor", "R1", { resistance: "10k" }]], [[["U1.K"], "GND"], [["U1.A", "R1.1"], "AREF"], [["R1.2"], "VEE"]])
    const r = await run(p, op)
    expect(r.supplies).toEqual([expect.objectContaining({ net: "VEE", wave: { kind: "dc", volts: -12 }, from: "assumed" })])
    expect(r.op!.volts.AREF).toBeCloseTo(-2.5, 2)
    const reversed = await run(p, { ...op, sources: [{ net: "VEE", wave: { kind: "dc", volts: 5 } }] })
    expect(reversed.op!.volts.AREF).toBeGreaterThan(0.5)
    expect(reversed.op!.volts.AREF).toBeLessThan(0.9)
  })
})

describe("the LM311 comparator", () => {
  // KiCad's Comparator:LM311: the output (7) unnamed, GND the emitter of its output transistor.
  const LM311 = chip("test_lm311", "LM311", [["1", "GND"], ["2", "+"], ["3", "-"], ["4", "V-"], ["5", "BAL"], ["6", "STRB"], ["7", "7"], ["8", "V+"]])
  LM311.pins[6].unnamed = true

  it("finds its GND pin wherever the symbol lists it, and says when it has none", () => {
    const vFirst = chip("test_lm311_v_first", "LM311", [["4", "V-"], ["1", "GND"], ["2", "+"], ["3", "-"], ["5", "BAL"], ["6", "STRB"], ["7", "7"], ["8", "V+"]])
    vFirst.pins[6].unnamed = true
    expect(chipPlan(vFirst, { ref: "U1", props: {} } as never, undefined)).toMatchObject({ units: [{ ports: ["2", "3", "7", "8", "1"] }] })
    const noGnd = chip("test_lm311_no_gnd", "LM311", [["1", "BAL"], ["2", "+"], ["3", "-"], ["4", "V-"], ["7", "7"], ["8", "V+"]])
    noGnd.pins[4].unnamed = true
    expect(chipPlan(noGnd, { ref: "U1", props: {} } as never, undefined)).toMatchObject({ skip: expect.stringMatching(/GND \(emitter\) pin/) })
  })

  it("pulls its output down to its GND pin, not to V-, on a ±12 V supply", async () => {
    const p = (vin: number) =>
      run(
        circuit(
          [[LM311.id, "U1"], ["resistor", "R1", { resistance: "1k" }]],
          [[["U1.V+", "R1.1"], "+12V"], [["U1.V-"], "-12V"], [["U1.GND"], "GND"], [["U1.+"], "IN"], [["U1.-"], "REF"], [["U1.7", "R1.2"], "OUT"]],
        ),
        { ...op, sources: [{ net: "IN", wave: { kind: "dc", volts: vin } }, { net: "REF", wave: { kind: "dc", volts: 1 } }] },
      )
    const low = await p(0.5)
    expect(low.problems).toEqual([])
    expect(low.op!.volts.OUT).toBeGreaterThan(-0.05)
    expect(low.op!.volts.OUT).toBeLessThan(0.6)
    expect((await p(1.5)).op!.volts.OUT).toBeCloseTo(12, 1)
  })
})

describe("op-amps by family, and any of KiCad's op-amp library", () => {
  const amp = (name: string, description = name) => {
    const part = chip(`test_amp_${name}`, name, [["1", "OUTA"], ["2", "INA-"], ["3", "INA+"], ["4", "V-"], ["5", "INB+"], ["6", "INB-"], ["7", "OUTB"], ["8", "V+"]])
    part.description = description
    return part
  }
  const params = (part: PartDef, libId?: string) => {
    const plan = chipPlan(part, { ref: "U1", props: {} } as never, libId)
    return plan && "params" in plan ? { gbw: plan.params.gbw, sr: plan.params.sr, dhi: plan.params.dhi, what: plan.what } : plan
  }

  it.each([
    ["TLV9002IDR", 1e6],
    ["TLV2372IDR", 3e6],
    ["LMC6482AIN", 1.5e6],
    ["OPA2333AIDR", 350e3],
    ["OPA365AIDBVR", 50e6],
    ["OPA2376AIDR", 5.5e6],
    ["OPA2197IDR", 10e6],
    ["OPA1612AIDR", 40e6],
    ["OPA1678IDR", 16e6],
    ["LME49720NA", 55e6],
    ["CA3140EZ", 4.5e6],
    ["TS912IN", 1e6],
    ["AD8606ARZ", 10e6],
    ["AD8542ARZ", 1e6],
  ])("matches %s to its family", (name, gbw) => {
    expect(params(amp(name))).toMatchObject({ gbw })
  })

  it("takes each family's own numbers", () => {
    expect(params(amp("MCP6022"))).toMatchObject({ gbw: 10e6, sr: 7e6 })
    expect(params(amp("MCP6002"))).toMatchObject({ gbw: 1e6 })
    expect(params(amp("MCP602-I/SN"))).toMatchObject({ gbw: 2.8e6 })
    expect(params(amp("OPA2340UA"))).toMatchObject({ gbw: 5.5e6, sr: 6e6 })
    expect(params(amp("TLV9062IDR"))).toMatchObject({ gbw: 10e6 })
    expect(params(amp("LM4562NA"))).toMatchObject({ gbw: 55e6 })
    expect(params(amp("OP07CP"))).toMatchObject({ gbw: 0.6e6, dhi: 2 })
  })

  it("simulates an op-amp KiCad's library drew with general numbers, said as assumed, rail to rail only when its description says so", () => {
    expect(params(amp("OPA1656"), "Amplifier_Operational:OPA1656ID")).toMatchObject({ gbw: 1e6, dhi: 1.5, what: expect.stringMatching(/^op-amp with no datasheet numbers here: .* assumed$/) })
    expect(params(amp("NCS2325D", "Dual Rail-to-Rail Output Operational Amplifier"), "Amplifier_Operational:NCS2325D")).toMatchObject({ dhi: 0.05 })
    expect(params(amp("NCS2325D", "Rail-to-Rail Input and Output Op Amp"), "Amplifier_Operational:NCS2325D")).toMatchObject({ dhi: 0.05 })
    expect(params(amp("XYZ9", "Rail-to-Rail Input Operational Amplifier"), "Amplifier_Operational:XYZ9")).toMatchObject({ dhi: 1.5 })
    expect(params(amp("LT1356", "Quad 12MHz Op Amp"), "MyLib:LT1356")).toMatchObject({ gbw: 1e6 })
    // Outside that library, and not said to be one, an unknown part is still no model.
    expect(chipPlan(amp("XYZ123"), { ref: "U1", props: {} } as never, "MyLib:XYZ123")).toBeNull()
  })

  it("reads a dual drawn in one piece with two + and two −, or with unnamed supply pins, by the usual pinout", () => {
    // Real boards: an MCP6022 on a DIP-8 symbol named only + and −; a schematic's own LME49720 in two units, its supply pins unnamed.
    const onePiece = chip("test_dual_one_piece", "MCP6022-I/P", [["1", "1"], ["2", "-"], ["3", "+"], ["4", "V-"], ["5", "+"], ["6", "-"], ["7", "7"], ["8", "V+"]])
    expect(chipPlan(onePiece, { ref: "U1", props: {} } as never, undefined)).toMatchObject({ units: [{ ports: ["3", "2", "1", "8", "4"] }, { ports: ["5", "6", "7", "8", "4"] }] })
    const unnamedSupply = chip("test_dual_unnamed_supply", "LME49720", [["1", "1"], ["2", "-"], ["3", "+"], ["4", "4"], ["5", "+"], ["6", "-"], ["7", "7"], ["8", "8"]])
    expect(chipPlan(unnamedSupply, { ref: "U1", props: {} } as never, undefined)).toMatchObject({ units: [{ ports: ["3", "2", "1", "8", "4"] }, { ports: ["5", "6", "7", "8", "4"] }] })
    const maker = chip("test_dual_maker_names", "NE5532", [["1", "A_OUTPUT"], ["2", "A_-INPUT"], ["3", "A_+INPUT"], ["4", "V-"], ["5", "B_+INPUT"], ["6", "B_-INPUT"], ["7", "B_OUTPUT"], ["8", "V+"]])
    expect(chipPlan(maker, { ref: "U1", props: {} } as never, undefined)).toMatchObject({ units: [{ ports: ["3", "2", "1", "8", "4"] }, { ports: ["5", "6", "7", "8", "4"] }] })
    // A pin the usual pinout would call an input, named otherwise, is no op-amp of it.
    const other = chip("test_dual_other", "MCP6022", [["1", "1"], ["2", "-"], ["3", "+"], ["4", "V-"], ["5", "EN"], ["6", "-"], ["7", "7"], ["8", "V+"]])
    expect(chipPlan(other, { ref: "U1", props: {} } as never, undefined)).toMatchObject({ skip: expect.stringMatching(/doesn't name each amplifier/) })
  })
})

describe("chips left out on purpose", () => {
  it.each([
    ["NE556", /dual 555/],
    ["MT3608", /switching regulator, not simulated/],
    ["LM2596S-5.0", /switching regulator/],
    ["TP4056", /battery charger, not simulated/],
    ["MCP73831T-2ACI/OT", /battery charger/],
    ["LM13700", /transconductance amplifier/],
  ])("says why %s isn't simulated", (name, why) => {
    const part = chip(`test_skip_${name}`, name, [["1", "IN"], ["2", "GND"], ["3", "OUT"]])
    const plan = chipPlan(part, { ref: "U1", props: {} } as never, "Amplifier_Operational:LM13700")
    expect(plan && "skip" in plan && plan.skip).toMatch(why)
  })
})
