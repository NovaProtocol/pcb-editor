import { afterEach, describe, expect, it } from "vitest"
import { getFootprint } from "../src/model/footprints"
import { stockModelExists } from "../src/model/kicad/board/stockModels"
import { LIBRARY_MODEL_SOURCES } from "../src/model/libraryModelSources"
import { libraryModel, registerLibraryModels, resetLibraryModels } from "../src/model/libraryModels"
import { parseCustomModelManifest, registerCustomModels } from "../src/model/customModels"
import TABLE from "../src/model/libraryModels.json"
import { KICAD_MODEL_ID } from "../src/model/supplier/kicadModel"
import PADS from "./library-model-pads.json"
import type { Model3D } from "../src/model/types"

// The built-in parts' KiCad models (`libraryModels.json`), kept in step with our footprints without
// fetching anything: `library-models.generate.test.ts` wrote where KiCad's pads land on each
// footprint, and every one of them must still find a pad of ours there. A footprint that changes
// under its model fails here, and the table is written again (npm run library-models).

const TOLERANCE = 0.35
const key = (part: string, footprint: string) => `${part}\n${footprint}`
const sources = new Map(LIBRARY_MODEL_SOURCES.map((s) => [key(s.part, s.footprint), s]))

describe("the built-in parts' 3D models", () => {
  it("has one for every source, and only for those", () => {
    expect(TABLE.models.map((m) => key(m.part, m.footprint)).sort()).toEqual([...sources.keys()].sort())
  })

  it("names a STEP file KiCad's 3D library has at the release the parts index serves", () => {
    for (const { model } of TABLE.models) {
      expect(model.id, model.id).toMatch(KICAD_MODEL_ID)
      const [release, library, file] = model.id.split("/")
      expect(release).toBe(TABLE.release)
      expect(stockModelExists(library, file.replace(/\.step$/, "")), model.id).toBe(true)
    }
  })

  it.each(PADS.map((p) => [p.part, p.footprint, p.pads] as const))("%s on %s still sits on KiCad's pads", (part, footprint, pads) => {
    const source = sources.get(key(part, footprint))!
    const ours = getFootprint(footprint)
      .pads.filter((p) => p.pin && p.plated !== false && !source.ignore?.includes(p.pin))
      .map((p) => ({ x: p.x, y: p.y }))
    const theirs = pads.map(([, x, y]) => ({ x: Number(x), y: Number(y) }))
    const worst = (a: typeof ours, b: typeof ours) => Math.max(...a.map((p) => Math.min(...b.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))))
    expect(ours.length).toBeGreaterThan(0)
    expect(Math.max(worst(theirs, ours), worst(ours, theirs))).toBeLessThanOrEqual(source.tolerance ?? TOLERANCE)
  })

  it("is a built-in part's own, else the package's whatever part is in it, else none", () => {
    expect(libraryModel("resistor", "0603")?.id).toBe("10.0.7/Resistor_SMD.3dshapes/R_0603_1608Metric.step")
    expect(libraryModel("capacitor", "0603")?.id).toBe("10.0.7/Capacitor_SMD.3dshapes/C_0603_1608Metric.step")
    expect(libraryModel("ne555", "soic8")?.id).toBe("10.0.7/Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.step")
    expect(libraryModel("socket_dip8", "dip8")?.id).toBe("10.0.7/Package_DIP.3dshapes/DIP-8_W7.62mm_Socket.step")
    expect(libraryModel("attiny85", "dip8")?.id).toBe("10.0.7/Package_DIP.3dshapes/DIP-8_W7.62mm.step")
    // A chip footprint says nothing about what part is on it: an 0603 of no known kind has no model.
    expect(libraryModel("fuse", "0603")).toBeNull()
    // No made-up bodies: a switch or a dev board KiCad has no model of.
    expect(libraryModel("slide_switch", "eg1218")).toBeNull()
    expect(libraryModel("esp32_devkit_v1", "esp32_devkit_v1")).toBeNull()
  })

  it("maps generic screw terminals, the 10 mm radial electrolytic, the SSOP-24 and the barrel jack", () => {
    expect(libraryModel("screw_terminal_2", "terminal_block_5mm_2")?.id).toBe(
      "10.0.7/TerminalBlock_Phoenix.3dshapes/TerminalBlock_Phoenix_PT-1,5-2-5.0-H_1x02_P5.00mm_Horizontal.step",
    )
    expect(libraryModel("screw_terminal_3", "terminal_block_5mm_3")?.id).toBe(
      "10.0.7/TerminalBlock_Phoenix.3dshapes/TerminalBlock_Phoenix_PT-1,5-3-5.0-H_1x03_P5.00mm_Horizontal.step",
    )
    expect(libraryModel("screw_terminal_2", "pinrow2_p5mm_id1.3mm_od2.6mm")?.id).toBe(
      "10.0.7/TerminalBlock_Phoenix.3dshapes/TerminalBlock_Phoenix_MKDS-1,5-2_1x02_P5.00mm_Horizontal.step",
    )
    expect(libraryModel("screw_terminal_3", "pinrow3_p5mm_id1.3mm_od2.6mm")?.id).toBe(
      "10.0.7/TerminalBlock_Phoenix.3dshapes/TerminalBlock_Phoenix_MKDS-1,5-3_1x03_P5.00mm_Horizontal.step",
    )
    expect(libraryModel("screw_terminal_2", "pinrow2_p5.08mm")?.id).toBe(
      "10.0.7/TerminalBlock_Phoenix.3dshapes/TerminalBlock_Phoenix_MKDS-1,5-2-5.08_1x02_P5.08mm_Horizontal.step",
    )
    expect(libraryModel("screw_terminal_3", "pinrow3_p5.08mm")?.id).toBe(
      "10.0.7/TerminalBlock_Phoenix.3dshapes/TerminalBlock_Phoenix_MKDS-1,5-3-5.08_1x03_P5.08mm_Horizontal.step",
    )
    expect(libraryModel("capacitor_polarized", "electrolytic")?.id).toBe(
      "10.0.7/Capacitor_THT.3dshapes/CP_Radial_D10.0mm_P7.50mm.step",
    )
    expect(libraryModel("anything", "ssop24_p0.65mm_pw0.4mm_pl1.5mm_w7.05mm")?.id).toBe(
      "10.0.7/Package_SO.3dshapes/SSOP-24_5.3x8.2mm_P0.65mm.step",
    )
    expect(libraryModel("barrel_jack", "barrel_jack_pj002a")?.id).toBe(
      "10.0.7/Connector_BarrelJack.3dshapes/BarrelJack_Horizontal.step",
    )
    expect(libraryModel("barrel_jack", "barrel_jack_pj002a")?.rotation.z).toBe(90)
  })

  it("turns a diode's model so its band is on our cathode, which is pin 2 where KiCad's is pad 1", () => {
    for (const [part, footprint] of [
      ["diode", "sod123"],
      ["led", "0603"],
      ["schottky", "diode_smc"],
    ]) {
      expect(libraryModel(part, footprint)?.rotation.z, `${part} on ${footprint}`).toBe(180)
    }
    // Polarized capacitors are numbered + first, as KiCad's are.
    expect(libraryModel("capacitor_tantalum", "tantalum_3528")?.rotation.z).toBe(0)
  })
})

const packagedModel = (overrides: Partial<Model3D> = {}): Model3D => ({
  source: "file",
  id: "a".repeat(64),
  name: "generic-terminal.glb",
  format: "glb",
  origin: "model",
  offset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: 1000,
  ...overrides,
})

describe("packaged built-in models", () => {
  afterEach(() => resetLibraryModels())

  it("resolves missing parts from registered models, but the KiCad table wins", () => {
    const custom = packagedModel()
    const other = packagedModel({ id: "b".repeat(64), name: "other.glb" })
    registerLibraryModels([
      { part: "resistor", footprint: "0603", model: custom },
      { part: "ne555", footprint: "soic8", model: custom },
      { part: "slide_switch", footprint: "eg1218", model: custom },
      { part: "*", footprint: "custom_package", model: other },
    ])
    // A KiCad entry of the part's own, or the package's, is never replaced.
    expect(libraryModel("resistor", "0603")?.id).toBe("10.0.7/Resistor_SMD.3dshapes/R_0603_1608Metric.step")
    expect(libraryModel("ne555", "soic8")?.id).toBe("10.0.7/Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.step")
    // A part KiCad has no model for gets the registered one, exact or wildcard.
    expect(libraryModel("slide_switch", "eg1218")).toEqual(custom)
    expect(libraryModel("anything", "custom_package")).toEqual(other)
    resetLibraryModels()
    expect(libraryModel("slide_switch", "eg1218")).toBeNull()
    expect(libraryModel("anything", "custom_package")).toBeNull()
  })

  it("validates the manifest and registers its entries", () => {
    const model = packagedModel()
    const valid = { models: [{ part: "slide_switch", footprint: "eg1218", model }] }
    expect(parseCustomModelManifest(valid)).toEqual(valid.models)
    registerCustomModels(valid)
    expect(libraryModel("slide_switch", "eg1218")).toEqual(model)
  })

  it("rejects a malformed manifest entry", () => {
    const model = packagedModel()
    const entry = { part: "slide_switch", footprint: "eg1218", model }
    const bad: unknown[] = [
      null,
      {},
      { models: {} },
      { models: [null] },
      { models: [{ ...entry, part: "" }] },
      { models: [{ ...entry, footprint: "" }] },
      { models: [{ ...entry, model: { ...model, source: "kicad" } }] },
      { models: [{ ...entry, model: { ...model, id: "a".repeat(63) } }] },
      { models: [{ ...entry, model: { ...model, id: "A".repeat(64) } }] },
      { models: [{ ...entry, model: { ...model, name: "" } }] },
      { models: [{ ...entry, model: { ...model, format: "pdf" } }] },
      { models: [{ ...entry, model: { ...model, origin: "center" } }] },
      { models: [{ ...entry, model: { ...model, offset: { x: 0, y: 0 } } }] },
      { models: [{ ...entry, model: { ...model, rotation: { x: 0, y: "0", z: 0 } } }] },
      { models: [{ ...entry, model: { ...model, scale: 0 } }] },
      { models: [{ ...entry, model: { ...model, scale: Number.NaN } }] },
    ]
    for (const manifest of bad) expect(() => parseCustomModelManifest(manifest)).toThrow()
  })
})
