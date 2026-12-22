import type { PartIndexPart, PartIndexSpice } from "@cherryblossom/api-contract"
import { beforeAll, describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { customPartId } from "../src/model/customParts"
import { addDraftToProject, draftFromIndexPart } from "../src/model/indexPart"
import type { Imported } from "../src/model/kicad/library"
import { createProject } from "../src/model/ops"
import type { Project } from "../src/model/types"
import { buildNetlist, type SimRequest } from "../src/sim/netlist"
import { simulateProject } from "../src/sim/simulate"
import { loadImported, storedPart } from "./index-part-support"
import { testSimEngine } from "./simEngine"

// A part picked from the parts index with the SPICE model its source stores (`GET /api/v1/parts/index/{id}`'s `spice`): the
// model goes into the part's own simulation fields, as a maker's model pasted in the panel does, and is read by the same check
// at every run. What the server cuts and serves is the hosted app's to test.

/**
 * KiCad 10.0.7's `Simulation_SPICE.sp` cut to `kicad_builtin_opamp_dual` as the parts database serves it: the dual op-amp and
 * the single one it places, as the file writes them. CC-BY-SA 4.0 with the KiCad libraries exception; the single op-amp's
 * model is Holger Vogt's, public domain.
 */
const KICAD_DUAL = `* kicad_builtin_opamp_dual, from Simulation_SPICE.sp of the KiCad libraries: (the server's credit line)
.subckt kicad_builtin_opamp in+ in- vcc vee out params: POLE=20 GAIN=20k VOFF=10m ROUT=10
* add offset voltage
  Voff in+ inoff dc {VOFF}
* gain stage with RC pole
  G10 0 int inoff in- 100u
  R1 int 0 {GAIN/100u}
  C1 int 0 {1/(6.28*(GAIN/100u)*POLE)}
* output decoupling, output resistance
  Eout 2 0 int 0 1
  Rout 2 out {ROUT}
* output limited to vee, vcc
  Elow lee 0 vee 0 1
  Ehigh lcc 0 vcc 0 1
  Dlow lee int Dlimit
  Dhigh int lcc Dlimit
  .model Dlimit D N=0.01
*
.ends
.subckt kicad_builtin_opamp_dual out1 in1- in1+ vee in2+ in2- out2 vcc params: POLE=20 GAIN=20k VOFF=10m ROUT=10
X1 in1+ in1- vcc vee out1 kicad_builtin_opamp POLE={POLE} GAIN={GAIN} VOFF={VOFF} ROUT={ROUT}
X2 in2+ in2- vcc vee out2 kicad_builtin_opamp POLE={POLE} GAIN={GAIN} VOFF={VOFF} ROUT={ROUT}
.ends`

const FIELDS = {
  "Sim.Device": "SUBCKT",
  "Sim.Name": "kicad_builtin_opamp_dual",
  "Sim.Pins": "1=out1 2=in1- 3=in1+ 4=vee 5=in2+ 6=in2- 7=out2 8=vcc",
  "Sim.Library": "${KICAD10_SYMBOL_DIR}/Simulation_SPICE.sp",
}

const spice = (over: Partial<PartIndexSpice> = {}): PartIndexSpice => ({
  fields: FIELDS,
  model: { name: "kicad_builtin_opamp_dual", library: "Simulation_SPICE.sp", text: KICAD_DUAL },
  licence: "CC-BY-SA-4.0 WITH KiCad-libraries-exception",
  attribution: "Symbols, footprints and 3D models from the KiCad libraries (https://gitlab.com/kicad/libraries), © KiCad library contributors, CC BY-SA 4.0.",
  ...over,
})

let imported: Imported
beforeAll(async () => {
  imported = await loadImported()
})

/**
 * KiCad's NCS2325D (a dual op-amp in SOIC-8, which round 2's chip families don't know) as the index stores it whole, with
 * `withSpice` as its stored model. KiCad's own symbols with a library model have no footprint, so none is stored whole yet:
 * this pairs a real stored part with KiCad's real model and fields, as a part with both would come.
 */
const dual = (withSpice?: PartIndexSpice): PartIndexPart => ({ ...storedPart(imported, "Amplifier_Operational:NCS2325D"), ...(withSpice && { spice: withSpice }) })

function picked(part: PartIndexPart): { project: Project; partId: string; props: Record<string, string> } {
  const built = draftFromIndexPart(part)
  if ("error" in built) throw new Error(built.error)
  const added = addDraftToProject(createProject("picked"), built)
  if ("error" in added) throw new Error(added.error)
  return { project: added.project, partId: added.spec.id, props: added.spec.props }
}

/** A gain-of-11 non-inverting stage on the first amplifier, the second as a grounded follower, on ±12 V. */
function stage(part: PartIndexPart): Project {
  const { project, partId } = picked(part)
  let p = project
  const step = (tool: string, args: Record<string, unknown>) => {
    const out = runTool(p, tool, args)
    expect(out.isError, out.result).toBe(false)
    p = out.project
  }
  step("add_component", { part_id: partId, x: 0, y: 0 })
  step("add_component", { part_id: "resistor", props: { resistance: "1k" }, x: 8, y: 0 })
  step("add_component", { part_id: "resistor", props: { resistance: "10k" }, x: 12, y: 0 })
  const [u, r1, r2] = p.components.map((c) => c.ref)
  for (const [pins, net] of [
    [[`${u}.8`], "+12V"],
    [[`${u}.4`], "-12V"],
    [[`${u}.3`], "IN"],
    [[`${u}.2`, `${r1}.1`, `${r2}.1`]],
    [[`${r1}.2`, `${u}.5`], "GND"],
    [[`${u}.1`, `${r2}.2`], "OUT"],
    [[`${u}.6`, `${u}.7`]],
  ] as [string[], string?][]) step("connect", { pins, ...(net && { net_name: net }) })
  return p
}

const op: SimRequest = { analysis: { kind: "op" }, sources: [{ net: "IN", wave: { kind: "dc", volts: 0.5 } }] }

describe("a part from the parts index with its stored SPICE model", () => {
  it("keeps KiCad's fields and the model's text as the part's own simulation fields", () => {
    const { props } = picked(dual(spice()))
    expect(props).toMatchObject({ ...FIELDS, "Sim.Text": KICAD_DUAL })
  })

  it("simulates with that model: the stage's gain of 11 on KiCad's op-amp, less its 10 mV offset", async () => {
    const p = stage(dual(spice()))
    const nl = buildNetlist(p, op)
    expect(nl.skipped.map((s) => s.ref)).toEqual([])
    expect(nl.text).toMatch(/^X\S+ .* kicad_builtin_opamp_dual$/m)
    const r = await simulateProject(p, op, testSimEngine)
    expect(r.problems).toEqual([])
    // V(out) = 11 × (0.5 V − VOFF) at a gain of 20k: 5.387 V.
    expect(r.op!.volts.OUT).toBeCloseTo(11 * 0.49 * (1 / (1 + 11 / 20_000)), 2)
  })

  it("without it, the same part runs on our general op-amp, read by the usual dual pinout and said as assumed", async () => {
    const nl = buildNetlist(stage(dual()), op)
    expect(nl.skipped).toEqual([])
    expect(nl.notes.join(" ")).toMatch(/U1 \(NCS2325D op-amp with no datasheet numbers here: .* assumed\)/)
  })

  it("still reads the text through the model check: a command in it is refused and never written", () => {
    const hostile = KICAD_DUAL.replace("X2 in2+", ".control\nshell calc.exe\n.endc\nX2 in2+")
    const nl = buildNetlist(stage(dual(spice({ model: { name: "kicad_builtin_opamp_dual", library: "Simulation_SPICE.sp", text: hostile } }))), op)
    expect(nl.skipped).toEqual([expect.objectContaining({ why: expect.stringMatching(/SPICE model can't be used: .*runs commands/) })])
    expect(nl.text).not.toMatch(/\.control|shell|calc\.exe/)
  })

  it("leaves a part whose source stores a built-in device's fields and no model as it was, the same part as before", () => {
    const without = picked(dual())
    const fieldsOnly = picked(dual(spice({ fields: { "Sim.Device": "D", "Sim.Pins": "1=K 2=A" }, model: null })))
    expect(Object.keys(fieldsOnly.props).filter((k) => k.startsWith("Sim."))).toEqual([])
    expect(fieldsOnly.partId).toBe(without.partId)
    expect(customPartId(draftOf(dual(spice({ fields: { "Sim.Device": "NPN" }, model: null }))))).toBe(without.partId)
  })

  it("keeps the fields of a library model the server couldn't send, so the simulation names the file it lacks", () => {
    const { props } = picked(dual(spice({ model: null })))
    expect(props).toMatchObject(FIELDS)
    expect(props).not.toHaveProperty("Sim.Text")
    const nl = buildNetlist(stage(dual(spice({ model: null }))), op)
    expect(nl.notes.join(" ")).toMatch(/U1: its model kicad_builtin_opamp_dual is in Simulation_SPICE\.sp, which isn't attached, so it runs on our model of its family/)
  })

  it("runs an op-amp KiCad's library drew on our model when the server couldn't send its own, and says which file it lacks", () => {
    // NCS2325D with its pins named by amplifier, as a supplier's record draws a dual: our general op-amp can read it.
    const named: PartIndexPart = { ...dual(spice({ model: null })), pins: dual().pins.map((p) => ({ ...p, name: { "1": "OUTA", "2": "INA-", "3": "INA+", "5": "INB+", "6": "INB-", "7": "OUTB" }[p.number] ?? p.name })) }
    const nl = buildNetlist(stage(named), op)
    expect(nl.skipped).toEqual([])
    expect(nl.notes.join(" ")).toMatch(/U1: its model kicad_builtin_opamp_dual is in Simulation_SPICE\.sp, which isn't attached, so it runs on our model of its family/)
  })

  it("takes only KiCad's simulation fields from the server, as text, and the model's text only from the model", () => {
    const odd = spice({ fields: { ...FIELDS, "Sim.Text": ".control", "Sim.Original": "{}", "Sim.Enable": "0", "Sim.Params": 5 as unknown as string, Footprint: "x" } })
    const { props } = picked(dual(odd))
    expect(props["Sim.Text"]).toBe(KICAD_DUAL)
    expect(props).not.toHaveProperty("Sim.Original")
    expect(props).not.toHaveProperty("Sim.Enable")
    expect(props).not.toHaveProperty("Sim.Params")
    expect(props).not.toHaveProperty("Footprint")
  })
})

function draftOf(part: PartIndexPart) {
  const built = draftFromIndexPart(part)
  if ("error" in built) throw new Error(built.error)
  return built.draft
}
