import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { registerPart } from "../src/model/library"
import { createProject } from "../src/model/ops"
import { makeBoxSymbol } from "../src/model/symbols"
import type { PartDef, Project } from "../src/model/types"
import { autoPinMap, shownProps, simParams } from "../src/sim/attached"
import { bomCsv } from "../src/export/bom"
import { kicadFiles } from "../src/export/kicad"
import { buildNetlist, type SimRequest } from "../src/sim/netlist"
import { simulateProject } from "../src/sim/simulate"
import { SimEngineError, type SimEngine } from "../src/sim/engine"
import { checkModel, MAX_ELEMENTS, MAX_MODEL_CHARS, parsePinMap } from "../src/sim/spiceText"
import { importSheet, place } from "./kicad-sch-parts"
import { testSimEngine } from "./simEngine"

// A maker's SPICE model on a part, and KiCad's Sim fields: what is read, what is refused, and that nothing refused reaches ngspice.

/**
 * An op-amp macro model in a maker's style, written for this test: a differential input stage, a gain stage with its pole,
 * an output buffer clamped by diodes, PSpice-like comments and continuation lines.
 */
const MACRO = `* GENERIC OPAMP MACROMODEL (test)
* connections:   non-inverting input
*                | inverting input
*                | | positive supply
*                | | | negative supply
*                | | | | output
.SUBCKT XOP741  1 2 99 50 28   ; pins in that order
Rin 1 2 2Meg
EG 10 0 1 2 1
RG1 10 11 1K
CG1 11 0
+ 159.15n   $ 1 kHz pole
GB 0 12 11 0 1m
RB 12 0 100Meg
EB 13 0 12 0 1
RO 13 28 75
D1 28 99 DCLAMP
D2 50 28 DCLAMP
.MODEL DCLAMP D(IS=1E-14 N=1)
.ENDS XOP741
.end
`

function chip(id: string, name: string, pins: [string, string][]): PartDef {
  const half = pins.slice(0, Math.ceil(pins.length / 2))
  const rest = pins.slice(half.length)
  const part: PartDef = {
    id,
    name,
    category: "ICs",
    description: name,
    refPrefix: "U",
    pins: pins.map(([number, n]) => ({ number, name: n })),
    symbol: makeBoxSymbol({ left: half.map(([number, n]) => ({ number, name: n })), right: rest.map(([number, n]) => ({ number, name: n })) }),
    footprints: ["soic8"],
    defaultProps: { value: name },
  }
  registerPart(part)
  return part
}

const AMP = chip("test_maker_amp", "OPA-X", [["1", "OUT"], ["2", "IN-"], ["3", "IN+"], ["4", "V-"], ["8", "V+"]])

function circuit(parts: [string, string, Record<string, string>?][], nets: [string[], string?][], start: Project = createProject("models")): Project {
  let p = start
  // Parts added to a sheet that has some go below them.
  const y = start.components.length ? -10 : 0
  parts.forEach(([part, , props], i) => {
    // The tools refuse a model that can't be used; these tests need parts as an old file holds them, so its text is set past them.
    const { "Sim.Text": text, ...rest } = props ?? {}
    const out = runTool(p, "add_component", { part_id: part, props: rest, x: i * 4, y })
    expect(out.isError, out.result).toBe(false)
    const before = new Set(p.components.map((c) => c.id))
    p = out.project
    if (text !== undefined) p = { ...p, components: p.components.map((c) => (before.has(c.id) ? c : { ...c, props: { ...c.props, "Sim.Text": text } })) }
  })
  for (const [pins, name] of nets) {
    const out = runTool(p, "connect", { pins, ...(name && { net_name: name }) })
    expect(out.isError, out.result).toBe(false)
    p = out.project
  }
  return p
}

/** A follower-with-gain stage (gain 11) around U1, with `props` on U1. */
const stage = (props: Record<string, string>) =>
  circuit(
    [[AMP.id, "U1", props], ["resistor", "R1", { resistance: "1k" }], ["resistor", "R2", { resistance: "10k" }]],
    [[["U1.V+"], "+12V"], [["U1.V-"], "-12V"], [["U1.IN+"], "IN"], [["U1.IN-", "R1.1", "R2.1"]], [["R1.2"], "GND"], [["U1.OUT", "R2.2"], "OUT"]],
  )
const op: SimRequest = { analysis: { kind: "op" } }
const run = (p: Project, request: SimRequest) => simulateProject(p, request, testSimEngine)

describe("reading a maker's model", () => {
  it("reads subcircuits, their ports and models, dropping comments and joining continued lines", () => {
    const m = checkModel(MACRO)
    if ("error" in m) throw new Error(m.error)
    expect([...m.subckts.values()].map(({ name, ports }) => ({ name, ports }))).toEqual([{ name: "XOP741", ports: ["1", "2", "99", "50", "28"] }])
    expect(m.lines).toContain("CG1 11 0 159.15n")
    expect(m.lines.some((l) => /[;$*]/.test(l.replace(/^\*/, "")) && !l.startsWith("."))).toBe(false)
    // A $ after a space starts a comment, as ngspice reads it (so the call below is to T, not U); one inside a word stays.
    const dollar = checkModel(".subckt A in out\nR1 in n$1 1k\nX1 n$1 out T $x U\n.ends\n.subckt T a b\nR1 a b 1k\n.ends")
    expect("error" in dollar ? dollar.error : dollar.lines.slice(1, 3)).toEqual(["R1 in n$1 1k", "X1 n$1 out T"])
  })

  it("refuses everything that could run a command, read or write a file, or reach past the model", () => {
    const refused = (text: string) => {
      const m = checkModel(text)
      return "error" in m ? m.error : null
    }
    const sub = (body: string) => `.subckt S a b\n${body}\n.ends`
    expect(refused(".control\nshell rm -rf /\n.endc")).toMatch(/runs commands/)
    expect(refused(sub(".control\nwrdata /tmp/x v(a)\n.endc"))).toMatch(/runs commands/)
    expect(refused('.include "/etc/passwd"')).toMatch(/reads a file/)
    expect(refused(".inc models.lib")).toMatch(/reads a file/)
    expect(refused(".lib models.lib typ")).toMatch(/\.lib sections/)
    expect(refused(sub("A1 a b filesrc\n.model filesrc filesource(file=\"x.txt\")"))).toMatch(/A element isn't supported|type FILESOURCE/)
    expect(refused('.model fs filesource(file="data.txt")')).toMatch(/type FILESOURCE isn't allowed/)
    expect(refused(sub("N1 a b osdimodel"))).toMatch(/N element isn't supported/)
    expect(refused(".option noinit")).toMatch(/isn't part of a model/)
    expect(refused(".tran 1u 1m")).toMatch(/isn't part of a model/)
    expect(refused(".global n1")).toMatch(/isn't part of a model/)
    expect(refused("R1 n1 0 1")).toMatch(/outside a \.subckt/)
    expect(refused(sub(".end"))).toMatch(/\.end inside/)
    expect(refused(".subckt S a b\nR1 a b 1")).toMatch(/has no \.ends/)
    expect(refused(".ends")).toMatch(/no \.subckt/)
    expect(refused(sub("X1 a b S"))).toMatch(/S calls itself/i)
    expect(refused(`${sub("X1 a b T")}\n.subckt T a b\nX1 a b S\n.ends`)).toMatch(/calls itself/)
    expect(refused(sub("X1 a b MISSING"))).toMatch(/doesn't define/)
    expect(refused(sub("D1 a b NOMODEL"))).toMatch(/names a model the text doesn't define/)
    expect(refused(".subckt cb_ldo a b\nR1 a b 1\n.ends")).toMatch(/simulator's own/)
    expect(refused(".model cb_x D(IS=1n)")).toMatch(/simulator's own/)
    expect(refused('.model q NPN(BF="x")')).toMatch(/quoted text/)
    expect(refused(sub("R1 a b 1kΩ"))).toMatch(/character SPICE doesn't read/)
    expect(refused(".subckt S a b\nR1 a b 1\r.control\r.ends")).toMatch(/runs commands/)
    expect(refused(`* ${"x".repeat(MAX_MODEL_CHARS)}\n.model d D`)).toMatch(/the most is 64 KB/)
    expect(refused("* nothing here")).toMatch(/no \.subckt or \.model/)
    // A code model whose name starts with a device's letter is still a code model.
    expect(refused('.model src d_source(input_file="x.txt")')).toMatch(/type \(none\) isn't allowed/)
    expect(refused(".model st d_state(state_file=x)")).toMatch(/type \(none\) isn't allowed/)
    // Ten levels that each call the next eight times: a few hundred bytes, a billion elements.
    const levels = Array.from({ length: 10 }, (_, i) => `.subckt L${i} a b\n${Array.from({ length: 8 }, (_, j) => (i === 9 ? `R${j} a b 1k` : `X${j} a b L${i + 1}`)).join("\n")}\n.ends`).join("\n")
    expect(refused(levels)).toBe(`l0 expands to more than ${MAX_ELEMENTS.toLocaleString("en")} elements through the subcircuits it calls.`)
  })

  it("reads a subcircuit's call and its model as ngspice does, and keeps an expression with spaces in one word", () => {
    const refused = (text: string) => {
      const m = checkModel(text)
      return "error" in m ? m.error : null
    }
    // ngspice calls the subcircuit named before the first parameter: here S itself, whatever word follows.
    expect(refused(".subckt S a b\nX1 a b S k=1 T\n.ends\n.subckt T a b\nR1 a b 1\n.ends")).toMatch(/words after its parameters/)
    expect(refused(".subckt S a b\nX1 a b S params: k=1\n.ends")).toMatch(/S calls itself/i)
    // A node named like a model is no model: the model is the word at its place.
    expect(refused(".model a D\n.subckt S a b\nD1 a b NOPE\n.ends")).toMatch(/names a model the text doesn't define/)
    // A maker's usual forms: params on the .subckt, a space before a model's parentheses, nested subcircuits, an expression with spaces.
    const ti = checkModel(".SUBCKT OPA X Y params: G=1\n.model Q1 NPN (BF=100)\n.subckt T a b params: k=1\nR1 a b {k*1k}\n.ends\nX1 X Y T params: k={G + 2}\nQ1 X Y 0 Q1\n.ENDS")
    if ("error" in ti) throw new Error(ti.error)
    expect(ti.subckts.get("opa")!.ports).toEqual(["X", "Y"])
    expect(ti.lines).toContain("X1 X Y T params: k={G + 2}")
  })

  it("refuses functions that call themselves, and functions or subcircuits that would be too much text written out", () => {
    const refused = (text: string) => {
      const m = checkModel(text)
      return "error" in m ? m.error : null
    }
    expect(refused(".func f(x) {f(x)+1}\n.model d D")).toBe("The function f calls itself.")
    expect(refused(".func f(x) {g(x)}\n.func g(x) {f(x)}\n.model d D")).toMatch(/calls itself/)
    // Forty functions that each call the one before twice: 2^40 copies.
    const doubling = Array.from({ length: 40 }, (_, i) => (i === 0 ? ".func f0(x) {x+1}" : `.func f${i}(x) {f${i - 1}(x)+f${i - 1}(x)}`)).join("\n")
    expect(refused(`${doubling}\n.model d D`)).toMatch(/more than 2,000,000 characters/)
    expect(refused(".func f(x) {x*2}\n.subckt S a b\nB1 a b V=f(v(a))\n.ends")).toBeNull()
    // ngspice writes out functions inside a subcircuit no one places too.
    const nested = Array.from({ length: 24 }, (_, i) => (i === 0 ? ".func f0(x) {x+x}" : `.func f${i}(x) {f${i - 1}(x)+f${i - 1}(x)}`)).join("\n")
    expect(refused(`.subckt OUTER a b\nR1 a b 1k\n.subckt INNER c d\n${nested}\nR1 c d {f23(1)}\n.ends\n.ends`)).toMatch(/more than 2,000,000 characters/)
  })

  it("reads text built to be slow in time that grows with its length, not its square", () => {
    // Deep nesting and thousands of functions: one scope string kept, one pattern for every function call.
    const deep = `${Array.from({ length: 1500 }, (_, i) => `.subckt N${i} a b`).join("\n")}\n${"R1 a b 1k\n".repeat(1500)}${".ends\n".repeat(1500)}`
    const funcs = Array.from({ length: 4000 }, (_, i) => `.func g${i}() 1`).join("\n")
    const start = performance.now()
    checkModel(deep.slice(0, MAX_MODEL_CHARS))
    checkModel(`${funcs.slice(0, MAX_MODEL_CHARS - 100)}\n.model d D`)
    expect(performance.now() - start).toBeLessThan(1500)
    const t0 = performance.now()
    checkModel(`.param${" ".repeat(60_000)}x=1`)
    checkModel(`.subckt S a b\nR1 a b ${"=".repeat(30_000)}\n.ends`)
    simParams("a".repeat(2000))
    simParams(`dc${" ".repeat(1500)}=5`)
    expect(performance.now() - t0).toBeLessThan(500)
    // Sim.Params past its cap isn't read at all.
    expect(simParams(`dc=5 ${"x".repeat(3000)}`).size).toBe(0)
  })

  it("maps a model's ports to a symbol's pins by name and by what they do, and never by their order", () => {
    // A KiCad op-amp unit: + and -, V+ and V-, an output with no name.
    const pins = [
      { number: "1", name: "1", unnamed: true as const },
      { number: "2", name: "-" },
      { number: "3", name: "+" },
      { number: "4", name: "V-" },
      { number: "8", name: "V+" },
    ]
    expect(autoPinMap(pins, ["IN+", "IN-", "VCC", "VEE", "OUT"])).toEqual(new Map([["3", "IN+"], ["2", "IN-"], ["8", "VCC"], ["4", "VEE"], ["1", "OUT"]]))
    // Numbers for ports: nothing to go by, so nothing is guessed.
    expect(autoPinMap(pins, ["1", "2", "99", "50", "28"]).size).toBe(0)
    expect(parsePinMap("1=IN+ 2=IN- junk 3=")).toEqual(new Map([["1", "IN+"], ["2", "IN-"]]))
    expect(simParams('dc=5 ampl=0.5 f=1k name="x" r=10k')).toEqual(new Map([["dc", 5], ["ampl", 0.5], ["f", 1000], ["r", 10000]]))
  })
})

describe("a part with its maker's model", () => {
  const withMacro = { "Sim.Device": "SUBCKT", "Sim.Name": "XOP741", "Sim.Pins": "3=1 2=2 8=99 4=50 1=28", "Sim.Text": MACRO }

  it("is simulated with it, its ports on the pins the map gives", async () => {
    const p = stage(withMacro)
    const n = buildNetlist(p, op)
    expect(n.skipped).toEqual([])
    expect(n.text).toMatch(/^X\w+ (\S+ ){5}XOP741$/m)
    expect(n.text).toContain(".SUBCKT XOP741 1 2 99 50 28")
    expect(n.notes).toContain("U1 uses its maker's SPICE model.")
    const r = await run(p, { ...op, sources: [{ net: "IN", wave: { kind: "dc", volts: 0.5 } }] })
    expect(r.problems).toEqual([])
    // Its own gain (1e6 through two stages) closes the loop at 11.
    expect(r.op!.volts.OUT).toBeCloseTo(5.5, 2)
  })

  it("is left out, with why, when its model is refused or its map leaves a port open, and none of the text gets through", () => {
    const hostile = stage({ ...withMacro, "Sim.Text": `${MACRO}\n.control\nshell calc.exe\n.endc` })
    const n = buildNetlist(hostile, op)
    expect(n.skipped).toEqual([{ ref: "U1", why: "its SPICE model can't be used: Line 23: a .control block runs commands, which a model can't." }])
    expect(n.text).not.toMatch(/\.control|shell|calc|XOP741/i)
    const open = buildNetlist(stage({ ...withMacro, "Sim.Pins": "3=1 2=2 8=99 4=50" }), op)
    expect(open.skipped[0].why).toBe("its pin map leaves 28 of XOP741 unconnected")
    const named = buildNetlist(stage({ ...withMacro, "Sim.Name": "OTHER" }), op)
    expect(named.skipped[0].why).toBe("its model text has no .subckt named OTHER")
  })

  it("writes a text two parts share once, and refuses a second text that defines the same name", () => {
    const p = circuit([[AMP.id, "U2", withMacro], [AMP.id, "U3", { ...withMacro, "Sim.Text": MACRO.replace("RO 13 28 75", "RO 13 28 50") }]], [], stage(withMacro))
    const n = buildNetlist(p, op)
    expect(n.text.match(/\.SUBCKT XOP741/g)).toHaveLength(1)
    expect(n.skipped).toEqual([{ ref: "U3", why: "another part's model already defines xop741" }])
  })

  it("refuses a .model of another device than the part's Sim.Device, which would stop ngspice on the whole netlist", () => {
    const p = circuit([["npn", "Q1", { "Sim.Device": "NPN", "Sim.Text": ".model MYD D(IS=1n)" }], ["resistor", "R1", { resistance: "1k" }]], [[["R1.1"], "5V"], [["R1.2", "Q1.C"]], [["Q1.E", "Q1.B"], "GND"]])
    const n = buildNetlist(p, op)
    expect(n.skipped).toEqual([{ ref: "Q1", why: "its Sim.Device is NPN, but MYD is a D model" }])
    expect(n.text).not.toMatch(/MYD/)
  })

  it("keeps the model when Sakura gives back the few words get_design wrote for it", () => {
    const p = stage(withMacro)
    const shown = shownProps(p.components.find((c) => c.ref === "U1")!.props)
    expect(shown["Sim.Text"]).toBe("(a SPICE model, 22 lines)")
    const out = runTool(p, "update_component", { ref: "U1", props: shown })
    expect(out.isError, out.result).toBe(false)
    expect(out.project.components.find((c) => c.ref === "U1")!.props["Sim.Text"]).toBe(MACRO)
  })

  it("refuses a dangerous pasted model when update_component or add_component sets it, changing nothing, as simulate refuses it", () => {
    const bad = `${MACRO}\n.control\nshell echo x\n.endc\n`
    const p = stage({})
    const set = runTool(p, "update_component", { ref: "U1", props: { "Sim.Text": bad } })
    expect(set.isError).toBe(true)
    expect(set.result).toMatch(/a \.control block runs commands/)
    expect(set.project).toBe(p)
    const added = runTool(p, "add_component", { part_id: AMP.id, ref: "U9", props: { "Sim.Text": bad } })
    expect(added.isError).toBe(true)
    expect(added.result).toMatch(/a \.control block runs commands/)
    expect(added.project).toBe(p)
    // A good one still goes in.
    expect(runTool(p, "update_component", { ref: "U1", props: { "Sim.Text": MACRO } }).isError).toBe(false)
    // A file that already holds a bad model is still refused at the run.
    const good = stage({ "Sim.Device": "SUBCKT", "Sim.Name": "XOP741", "Sim.Text": MACRO })
    const old = { ...good, components: good.components.map((c) => (c.ref === "U1" ? { ...c, props: { ...c.props, "Sim.Text": bad } } : c)) }
    expect(buildNetlist(old, op).skipped[0].why).toMatch(/\.control/)
  })

  it("leaves simulation fields out of the BOM and the model's text out of the KiCad files", async () => {
    const p = circuit([[AMP.id, "U2", {}]], [], stage(withMacro))
    const bom = bomCsv(p)
    // U1 with a model and U2 without are the same part: one line, and no Sim field in it.
    expect(bom).not.toMatch(/Sim\./)
    expect(bom.split("\n").filter((l) => l.includes("OPA-X"))).toHaveLength(1)
    const { files } = await kicadFiles(p)
    const sch = Object.entries(files).filter(([name]) => name.endsWith(".kicad_sch")).map(([, text]) => text).join("\n")
    // KiCad keeps a model in a file, which a pasted one has none of: none of its fields go, so KiCad sees no model rather than a missing one.
    expect(sch).not.toMatch(/Sim\.|GENERIC OPAMP/)
  })

  it("uses a maker's MOSFET model, drain, gate and source in SPICE's order", async () => {
    const board = circuit([["nmos", "Q1", { "Sim.Device": "NMOS", "Sim.Text": ".model MYN NMOS(LEVEL=1 VTO=2 KP=0.5)" }], ["resistor", "R1", { resistance: "100" }]], [[["R1.1"], "5V"], [["R1.2", "Q1.D"], "D"], [["Q1.G"], "G"], [["Q1.S"], "GND"]])
    const fet = (gate: number) => run(board, { ...op, sources: [{ net: "G", wave: { kind: "dc", volts: gate } }] })
    expect((await fet(5)).op!.volts.D).toBeLessThan(0.5)
    expect((await fet(0)).op!.volts.D).toBeCloseTo(5, 3)
    // Drain (through its meter), gate, source, and the source again as the body.
    expect(buildNetlist(board, { ...op, sources: [{ net: "G", wave: { kind: "dc", volts: 5 } }] }).text).toMatch(/^Mp\d+ \S+ \S+ (\S+) \1 MYN$/m)
  })

  it("keeps a switch's Ron, drops a VDMOS's, and drops documentation stuck to the type or alone in parentheses", () => {
    const lines = (text: string) => {
      const m = checkModel(text)
      if ("error" in m) throw new Error(m.error)
      return m.lines
    }
    expect(lines(".model SL SW(Vt=2.5 Vh=0.1 Ron=10m Roff=1G)")).toEqual([".model SL SW(Vt=2.5 Vh=0.1 Ron=10m Roff=1G)"])
    expect(lines(".model IRF VDMOS(Vto=3 Ron=20m Qg=40n mfg=IR)")).toEqual([".model IRF VDMOS(Vto=3)"])
    expect(lines(".model D1 D (mfg=Diodes)")).toEqual([".model D1 D()"])
    expect(lines(".model Q1 NPN(Vceo=40 Is=1f BF=200)")).toEqual([".model Q1 NPN(Is=1f BF=200)"])
  })

  it("refuses what makes ngspice stop: a call with the wrong number of nodes, a coupling or a controlled source naming nothing", () => {
    const refused = (text: string) => {
      const m = checkModel(text)
      return "error" in m ? m.error : null
    }
    expect(refused(".subckt CORE a b c d\nR1 a b 1k\n.ends\n.subckt TOP a b c\nX1 a b c CORE\n.ends")).toBe("Line 5: it gives core 3 nodes; it has 4 ports.")
    expect(refused(".subckt S a b\nL1 a b 1u\nK1 L1 L2 0.9\n.ends")).toMatch(/names l2, which isn't an inductor of its subcircuit/)
    expect(refused(".subckt S a b\nF1 a b VX 2\n.ends")).toMatch(/names vx, which isn't a voltage source of its subcircuit/)
    expect(refused(".subckt S a b\nVX a c 0\nR1 c b 1k\nF1 a b VX 2\nL1 a b 1u\nL2 a c 1u\nK1 L1 L2 0.9\n.ends")).toBeNull()
  })

  it("reads the makers' usual op-amp forms: a POLY current source, the same model in two subcircuits", () => {
    const boyle = ".subckt BOY 1 2 3 4 5\nvb 6 0 0\nvc 7 0 0\nfb 3 4 poly(2) vb vc 0 10 -10\nR1 6 1 1k\nR2 7 2 1k\nR3 3 5 1k\n.ends"
    expect(checkModel(boyle)).not.toHaveProperty("error")
    expect(checkModel(".subckt A 1 2\n.model DX D(IS=1n)\nD1 1 2 DX\n.ends\n.subckt B 1 2\n.model DX D(IS=2n)\nD1 1 2 DX\n.ends")).not.toHaveProperty("error")
    expect(checkModel(".subckt BOY 1 2\nfb 1 2 poly(2) vb vx 0 1 1\nvb 1 0 0\n.ends")).toMatchObject({ error: expect.stringMatching(/names vx/) })
  })

  it("keeps two makers' texts from sharing a top-level .param, and passes a subcircuit only the parameters it declares", () => {
    const a = `${MACRO}\n.param rout=75`
    const b = ".subckt OTHER 1 2\nR1 1 2 {rout}\n.ends\n.param rout=10"
    const p = circuit([["resistor", "R3", { resistance: "1k", "Sim.Device": "SUBCKT", "Sim.Name": "OTHER", "Sim.Pins": "1=1 2=2", "Sim.Text": b }]], [[["R3.1"], "+12V"], [["R3.2"], "GND"]], stage({ ...withMacro, "Sim.Text": a }))
    expect(buildNetlist(p, op).skipped).toEqual([{ ref: "R3", why: "another part's model already defines param:rout" }])
    const withParams = stage({ ...withMacro, "Sim.Params": "r=10k gain=2" })
    expect(buildNetlist(withParams, op).text).toMatch(/^X\w+ (\S+ ){5}XOP741$/m)
  })

  it("drops LTspice's documentation from a .model, which ngspice would stop on", async () => {
    const m = checkModel(".model MBR0520 D(IS=1e-14 N=1 Iave=200m Vpk=75 mfg=OnSemi type=silicon)")
    if ("error" in m) throw new Error(m.error)
    expect(m.lines).toEqual([".model MBR0520 D(IS=1e-14 N=1)"])
    const p = circuit([["resistor", "R1", { resistance: "1k" }], ["diode", "D1", { "Sim.Device": "D", "Sim.Text": ".model MBR0520 D(IS=1e-6 N=1 Iave=200m mfg=OnSemi type=silicon)" }]], [[["R1.1"], "5V"], [["R1.2", "D1.A"], "A"], [["D1.K"], "GND"]])
    expect((await run(p, op)).problems).toEqual([])
  })

  it("names the parts with makers' models when the engine stops or takes too long", async () => {
    const stuck: SimEngine = { run: async () => Promise.reject(new SimEngineError("timeout", "The simulation took longer than 10 s.")) }
    const r = await simulateProject(stage(withMacro), op, stuck)
    expect(r.problems).toEqual(["The simulation took longer than 10 s. U1 uses a maker's model, which may be what stopped it: check its .model parameters."])
  })

  it("doesn't copy get_design's few words for a model into a part added with those props", () => {
    const shown = shownProps(stage(withMacro).components.find((c) => c.ref === "U1")!.props)
    const out = runTool(stage(withMacro), "add_component", { part_id: AMP.id, props: shown, x: 30, y: 30 })
    expect(out.isError, out.result).toBe(false)
    expect(out.project.components.at(-1)!.props["Sim.Text"]).toBeUndefined()
  })

  it("lets a maker's model on a regulator drive its output, rather than the rail's name", async () => {
    // A 1117 whose maker's model (made up here) holds 3.0 V: the 3V3 rail shows 3.0 V, not the 3.3 its name says.
    const ldo = chip("test_maker_ldo", "AMS1117-3.3", [["1", "GND"], ["2", "VOUT"], ["3", "VIN"]])
    const model = ".subckt LDO30 IN OUT GND\nRin IN GND 1Meg\nV1 OUT2 GND 3.0\nR1 OUT2 OUT 0.01\n.ends"
    const p = circuit([[ldo.id, "U1", { "Sim.Device": "SUBCKT", "Sim.Name": "LDO30", "Sim.Pins": "3=IN 2=OUT 1=GND", "Sim.Text": model }], ["resistor", "R1", { resistance: "1k" }]], [[["U1.VIN"], "5V"], [["U1.VOUT", "R1.1"], "3V3"], [["U1.GND", "R1.2"], "GND"]])
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    expect(r.supplies.map((s) => s.net)).toEqual(["5V"])
    expect(r.op!.volts["3V3"]).toBeCloseTo(3.0, 2)
  })

  it("lets a maker's model on a chip we have no model of drive the outputs its ports name", async () => {
    const odd = chip("test_unknown_ldo", "TPS7A02", [["1", "IN"], ["2", "GND"], ["3", "OUT"]])
    const model = ".subckt TPS IN GND OUT\nRin IN GND 1Meg\nV1 O2 GND 2.9\nR1 O2 OUT 0.01\n.ends"
    const p = circuit([[odd.id, "U1", { "Sim.Device": "SUBCKT", "Sim.Text": model }], ["resistor", "R1", { resistance: "1k" }]], [[["U1.IN"], "5V"], [["U1.OUT", "R1.1"], "3V3"], [["U1.GND", "R1.2"], "GND"]])
    const r = await run(p, op)
    expect(r.supplies.map((s) => s.net)).toEqual(["5V"])
    expect(r.op!.volts["3V3"]).toBeCloseTo(2.9, 2)
  })

  it("uses a maker's VDMOS power MOSFET model, drain, gate and source with no body node", async () => {
    const vd = ".model IRFX VDMOS(Vto=3 Kp=10 Rd=10m Rs=10m)"
    const board = circuit([["nmos", "Q1", { "Sim.Device": "NMOS", "Sim.Text": vd }], ["resistor", "R1", { resistance: "100" }]], [[["R1.1"], "12V"], [["R1.2", "Q1.D"], "D"], [["Q1.G"], "G"], [["Q1.S"], "GND"]])
    const on = { ...op, sources: [{ net: "G", wave: { kind: "dc" as const, volts: 10 } }] }
    expect(buildNetlist(board, on).text).toMatch(/^Mp\d+ \S+ \S+ \S+ IRFX$/m)
    expect((await run(board, on)).op!.volts.D).toBeLessThan(0.5)
    expect(checkModel(`.subckt PWR d g s\nM1 d g s IRFINT\n.model IRFINT VDMOS(Vto=3)\n.ends`)).not.toHaveProperty("error")
  })

  it("holds the whole netlist, not only one text, to the caps", () => {
    const big = `.subckt BIG a b\n${Array.from({ length: 12_000 }, (_, i) => `R${i} a b 1k`).join("\n")}\n.ends`
    expect(big.length).toBeLessThan(MAX_MODEL_CHARS * 4)
    const many = `.subckt MANY a b\n${Array.from({ length: 300 }, (_, i) => `X${i} a b LEAF`).join("\n")}\n.ends\n.subckt LEAF a b\n${Array.from({ length: 40 }, (_, i) => `R${i} a b 1k`).join("\n")}\n.ends`
    const m = checkModel(many)
    if ("error" in m) throw new Error(m.error)
    expect(m.subckts.get("many")!.elements).toBe(12_000)
    // Two parts on it: 24,000 elements, past the 20,000 one text may come to.
    const p = circuit([["resistor", "R1", { "Sim.Device": "SUBCKT", "Sim.Name": "MANY", "Sim.Text": many, "Sim.Pins": "1=a 2=b" }], ["resistor", "R2", { "Sim.Device": "SUBCKT", "Sim.Name": "MANY", "Sim.Text": many, "Sim.Pins": "1=a 2=b" }]], [[["R1.1", "R2.1"], "5V"], [["R1.2", "R2.2"], "GND"]])
    expect(buildNetlist(p, op).skipped).toEqual([{ ref: "R2", why: "the makers' models placed come to more than the simulator takes" }])
  })

  it("resolves a model or subcircuit only where ngspice would see it", () => {
    const m = checkModel(".subckt A 1 2\n.model DX D(IS=1n)\nD1 1 2 DX\n.ends\n.subckt B 1 2\nD1 1 2 DX\n.ends")
    expect("error" in m && m.error).toBe("Line 6: it names a model the text doesn't define where this line can see it.")
    const nested = checkModel(".subckt A 1 2\n.subckt IN 1 2\nR1 1 2 1k\n.ends\nX1 1 2 IN\n.ends\n.subckt B 1 2\nX1 1 2 IN\n.ends")
    expect("error" in nested && nested.error).toBe("Line 8: it calls in, which is defined inside another subcircuit.")
  })

  it("uses a maker's .model on a diode in place of the built-in one", async () => {
    const diode = (props: Record<string, string>) =>
      circuit([["resistor", "R1", { resistance: "1k" }], ["diode", "D1", props]], [[["R1.1"], "5V"], [["R1.2", "D1.A"], "A"], [["D1.K"], "GND"]])
    const own = await run(diode({ "Sim.Device": "D", "Sim.Text": ".model BIGD D(IS=1e-6 N=1)" }), op)
    const built = await run(diode({}), op)
    expect(own.problems).toEqual([])
    // A diode with a thousand times the saturation current drops far less.
    expect(own.op!.volts.A).toBeLessThan(built.op!.volts.A - 0.2)
  })
})

describe("KiCad's Sim fields", () => {
  it("leaves out a part whose Sim.Enable is 0, and says where a model file it names would be needed", () => {
    const p = circuit(
      [["resistor", "R1", { resistance: "1k", "Sim.Enable": "0" }], [AMP.id, "U1", { "Sim.Device": "SUBCKT", "Sim.Library": "${KICAD7_SYMBOL_DIR}/../models/opx.lib", "Sim.Name": "OPX" }]],
      [[["R1.1"], "5V"], [["R1.2"], "GND"]],
    )
    expect(buildNetlist(p, op).skipped).toEqual([
      { ref: "R1", why: "marked not simulated (Sim.Enable)" },
      { ref: "U1", why: "its model OPX is in opx.lib, which isn't attached: pins left open" },
    ])
  })

  it("runs KiCad's sine and pulse sources from their Sim fields, and says which kind it can't read", async () => {
    // R1 is any two-pin part whose Sim fields make it a source, as KiCad's VSIN and VPULSE symbols are; R2 its load.
    const source = (fields: string) =>
      circuit(
        [["resistor", "R1", { resistance: "1", ...Object.fromEntries(fields.split("|").map((kv) => kv.split("::") as [string, string])) }], ["resistor", "R2", { resistance: "1k" }]],
        [[["R1.1", "R2.1"], "OUT"], [["R1.2", "R2.2"], "GND"]],
      )
    const sine = await run(source("Sim.Device::V|Sim.Type::SIN|Sim.Params::dc=0 ampl=1 f=1k|Sim.Pins::1=+ 2=-"), { analysis: { kind: "tran", stop: 0.002 } })
    expect(Math.max(...sine.sweep!.volts.OUT)).toBeCloseTo(1, 1)
    expect(Math.min(...sine.sweep!.volts.OUT)).toBeCloseTo(-1, 1)
    const pulse = await run(source("Sim.Device::V|Sim.Type::PULSE|Sim.Params::y1=0 y2=5 tw=0.5m per=1m|Sim.Pins::1=+ 2=-"), { analysis: { kind: "tran", stop: 0.002 } })
    expect(Math.max(...pulse.sweep!.volts.OUT)).toBeCloseTo(5, 2)
    expect(buildNetlist(source("Sim.Device::V|Sim.Type::PWL|Sim.Pins::1=+ 2=-"), op).skipped).toEqual([{ ref: "R1", why: "its PWL source isn't read" }])
  })

  it("lets a source the user sets on a KiCad source's net take its place", () => {
    const p = circuit([["resistor", "R1", { resistance: "1", "Sim.Device": "V", "Sim.Type": "DC", "Sim.Params": "dc=5", "Sim.Pins": "1=+ 2=-" }], ["resistor", "R2", { resistance: "1k" }]], [[["R1.1", "R2.1"], "OUT"], [["R1.2", "R2.2"], "GND"]])
    const n = buildNetlist(p, { ...op, sources: [{ net: "OUT", wave: { kind: "dc", volts: 2 } }] })
    expect(n.skipped).toEqual([{ ref: "R1", why: "replaced by the source set on OUT" }])
    expect(n.text.match(/^V\w+ /gm)).toHaveLength(1)
  })

  it("runs a KiCad DC source symbol from its Sim fields", async () => {
    const sheet = importSheet({
      symbols: [place("Device:R", "100 100", "R1", { value: "1k" }), place("Device:R", "120 100", "V1", { value: "5", extra: '(property "Sim.Device" "V" (at 0 0 0) (effects (hide yes))) (property "Sim.Type" "DC" (at 0 0 0) (effects (hide yes))) (property "Sim.Params" "dc=5" (at 0 0 0) (effects (hide yes))) (property "Sim.Pins" "1=+ 2=-" (at 0 0 0) (effects (hide yes)))' })],
      wires: [],
      labels: [],
    })
    const p = circuit([], [[["V1.1", "R1.1"], "OUT"], [["V1.2", "R1.2"], "GND"]], sheet)
    const r = await run(p, op)
    expect(r.problems).toEqual([])
    expect(r.op!.volts.OUT ?? r.op!.volts["/OUT"]).toBeCloseTo(5, 4)
    expect(r.notes).toContain("V1 is a source from its Sim fields: DC 5.")
  })
})
