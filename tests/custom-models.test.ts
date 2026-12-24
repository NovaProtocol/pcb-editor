import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { parseCustomModelManifest, registerCustomModels } from "../src/model/customModels"
import MANIFEST from "../src/model/customModels.json"
import { EXAMPLES } from "../src/model/examples"
import { PARTS } from "../src/model/library"
import { libraryModel, resetLibraryModels } from "../src/model/libraryModels"
import TABLE from "../src/model/libraryModels.json"
import { componentModel, fileModel, modelPlacement } from "../src/model/models3d"
import { TEMPLATES } from "../src/model/templates"
import type { Model3D, Project } from "../src/model/types"

const ENTRIES = parseCustomModelManifest(MANIFEST)
const MODELS_DIR = fileURLToPath(new URL("../public/builtin-models", import.meta.url))

/** The models shipped with the web host, in manifest order. */
const SHIPPED = [
  "radial_p2.5mm",
  "potentiometer",
  "cr2032_holder",
  "micro_usb_b",
  "eg1218",
  "esp32_devkit_v1",
  "oled096_i2c",
  "arduino_nano",
  "esp32_devkitc",
  "wemos_d1_mini",
  "xiao_esp32c3",
] as const

const modelFor = (footprint: string): Model3D => {
  const entry = ENTRIES.find((e) => e.footprint === footprint)
  if (!entry) throw new Error(`no manifest entry for ${footprint}`)
  return entry.model
}

const checkProject = (label: string, project: Project) => {
  const components = (project.components ?? []).filter((c) => c.footprint)
  expect(components.length, `${label} has placed parts`).toBeGreaterThan(0)
  for (const c of components) {
    const model = componentModel(project, c)
    expect(model, `${label} ${c.ref} ${c.partId}/${c.footprint}`).not.toBeNull()
    const placement = modelPlacement(project, c)
    expect(placement, `${label} ${c.ref} ${c.partId}/${c.footprint}`).not.toBeNull()
    expect(placement?.built_in, `${label} ${c.ref} ${c.partId}/${c.footprint}`).toBe(true)
  }
}

describe("the packaged built-in model manifest", () => {
  it("ships the planned models in order, each a wildcard GLB placed like fileModel", () => {
    expect(ENTRIES.map((e) => e.footprint)).toEqual([...SHIPPED])
    for (const { part, footprint, model } of ENTRIES) {
      expect(part, footprint).toBe("*")
      expect(model, footprint).toEqual(fileModel(model.id, model.name, "glb"))
      expect(model, footprint).toMatchObject({
        source: "file",
        format: "glb",
        origin: "model",
        offset: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: 1000,
      })
    }
  })

  it("has every manifest file under public/builtin-models by hash, as a complete GLB", () => {
    expect(readdirSync(MODELS_DIR).sort()).toEqual(ENTRIES.map((e) => `${e.model.id}.${e.model.format}`).sort())
    for (const { footprint, model } of ENTRIES) {
      const file = path.join(MODELS_DIR, `${model.id}.${model.format}`)
      expect(existsSync(file), `${footprint} ${file}`).toBe(true)
      const bytes = readFileSync(file)
      expect(createHash("sha256").update(bytes).digest("hex"), footprint).toBe(model.id)
      expect(bytes.subarray(0, 4).toString("latin1"), footprint).toBe("glTF")
      expect(bytes.readUInt32LE(4), footprint).toBe(2)
      expect(bytes.readUInt32LE(8), footprint).toBe(bytes.length)
    }
  })

  it("never shares a footprint with a KiCad table entry", () => {
    const footprints = new Set(ENTRIES.map((e) => e.footprint))
    expect(TABLE.models.filter((m) => footprints.has(m.footprint))).toEqual([])
  })
})

describe("the packaged built-in models once registered", () => {
  beforeEach(() => registerCustomModels(MANIFEST))
  afterEach(() => resetLibraryModels())

  it("gives every built-in part's declared footprint a model, covering the 13 former gaps", () => {
    for (const part of PARTS) {
      for (const footprint of part.footprints) {
        expect(libraryModel(part.id, footprint), `${part.id}/${footprint}`).not.toBeNull()
      }
    }
    const formerGaps: [string, string][] = [
      ["capacitor", "radial_p2.5mm"],
      ["capacitor_polarized", "electrolytic"],
      ["potentiometer", "potentiometer"],
      ["coin_cell_cr2032", "cr2032_holder"],
      ["screw_terminal_2", "pinrow2_p5.08mm"],
      ["screw_terminal_2", "pinrow2_p5mm_id1.3mm_od2.6mm"],
      ["screw_terminal_2", "terminal_block_5mm_2"],
      ["screw_terminal_3", "pinrow3_p5mm_id1.3mm_od2.6mm"],
      ["screw_terminal_3", "pinrow3_p5.08mm"],
      ["screw_terminal_3", "terminal_block_5mm_3"],
      ["micro_usb", "micro_usb_b"],
      ["barrel_jack", "barrel_jack_pj002a"],
      ["slide_switch", "eg1218"],
    ]
    for (const [part, footprint] of formerGaps) {
      expect(libraryModel(part, footprint), `${part}/${footprint}`).not.toBeNull()
    }
  })

  it("fills the no-model library footprints and retired part ids through wildcard entries", () => {
    for (const footprint of [
      "esp32_devkit_v1",
      "eg1218",
      "oled096_i2c",
      "micro_usb_b",
      "cr2032_holder",
      "arduino_nano",
      "esp32_devkitc",
      "wemos_d1_mini",
      "xiao_esp32c3",
    ]) {
      expect(libraryModel("some_other_part", footprint), footprint).toEqual(modelFor(footprint))
    }
    for (const { footprint, model } of ENTRIES) {
      expect(libraryModel("some_other_part", footprint), footprint).toEqual(model)
    }
    expect(libraryModel("esp32_devkit_v1-1sqvof", "esp32_devkit_v1")).toEqual(modelFor("esp32_devkit_v1"))
    expect(libraryModel("oled_0_96_i2c-vk2sjv", "oled096_i2c")).toEqual(modelFor("oled096_i2c"))
  })

  it("draws every placed part in every shipped example and template", () => {
    for (const example of EXAMPLES) checkProject(example.id, example.project)
    for (const template of TEMPLATES) checkProject(template.id, template.build())
  })

  it("leaves every KiCad table entry resolving to its own model", () => {
    expect(TABLE.models.length).toBeGreaterThan(0)
    for (const entry of TABLE.models) {
      expect(libraryModel(entry.part, entry.footprint), `${entry.part}/${entry.footprint}`).toEqual(entry.model)
    }
    expect(libraryModel("resistor", "0603")?.source).toBe("kicad")
    expect(libraryModel("capacitor_polarized", "electrolytic")?.id).toBe(
      "10.0.7/Capacitor_THT.3dshapes/CP_Radial_D10.0mm_P7.50mm.step",
    )
    expect(libraryModel("screw_terminal_2", "terminal_block_5mm_2")?.source).toBe("kicad")
    expect(libraryModel("anything", "ssop24_p0.65mm_pw0.4mm_pl1.5mm_w7.05mm")?.source).toBe("kicad")
  })

  it("lets a project's own model assignment win over the built-in one", () => {
    const override: Model3D = {
      source: "file",
      id: "c".repeat(64),
      name: "Project override.glb",
      format: "glb",
      origin: "model",
      offset: { x: 1, y: 2, z: 3 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: 1000,
    }
    const project: Pick<Project, "models"> = {
      models: [
        { part: "slide_switch", footprint: "eg1218", model: override },
        { part: "resistor", footprint: "0603", model: override },
      ],
    }
    const slide = { partId: "slide_switch", footprint: "eg1218" }
    expect(libraryModel("slide_switch", "eg1218")?.id).not.toBe(override.id)
    expect(componentModel(project, slide)).toEqual(override)
    expect(modelPlacement(project, slide)).toMatchObject({ name: "Project override.glb" })
    expect(modelPlacement(project, slide)).not.toHaveProperty("built_in")
    expect(componentModel(project, { partId: "resistor", footprint: "0603" })).toEqual(override)
    expect(libraryModel("resistor", "0603")?.source).toBe("kicad")
  })
})
