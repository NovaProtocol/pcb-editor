import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { parseCustomModelManifest, registerCustomModels } from "../src/model/customModels"
import MANIFEST from "../src/model/customModels.json"
import { EXAMPLES } from "../src/model/examples"
import { PARTS } from "../src/model/library"
import { libraryModel, libraryMountVariant, resetLibraryModels } from "../src/model/libraryModels"
import TABLE from "../src/model/libraryModels.json"
import { componentModel, fileModel, modelPlacement } from "../src/model/models3d"
import { TEMPLATES } from "../src/model/templates"
import type { Model3D, Project } from "../src/model/types"

const ENTRIES = parseCustomModelManifest(MANIFEST)
const MODELS_DIR = fileURLToPath(new URL("../public/builtin-models", import.meta.url))

/** The models shipped with the web host, in manifest order; `footprint@mount` for mounted variants. */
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
  "esp32_devkit_v1@female_socket",
  "oled096_i2c@female_socket",
  "arduino_nano@female_socket",
  "esp32_devkitc@female_socket",
  "wemos_d1_mini@female_socket",
  "xiao_esp32c3@female_socket",
] as const

const MODULE_FOOTPRINTS = [
  "esp32_devkit_v1",
  "oled096_i2c",
  "arduino_nano",
  "esp32_devkitc",
  "wemos_d1_mini",
  "xiao_esp32c3",
] as const

/** SHA-256 ids of the module assets, keyed by footprint and mount. */
const PINS_UNDER_IDS: Record<string, string> = {
  esp32_devkit_v1: "53c9fad7d2f83dfff281ba42b5dad4fc6355f4911859d91d0d947f304ce6d4f3",
  oled096_i2c: "d7d98ec9cbc376494660ba9c637166ca026bc21e6a1c22834746b1844abf6299",
  arduino_nano: "7a77cc46c5c3d2c1b671f8dd3821127a4761857540a480d9868bfea314d6147f",
  esp32_devkitc: "e3957c9e31d4476f4053e2c5b3356d6235473ae9b640e1834ba4e59847491931",
  wemos_d1_mini: "a138dc2755cb1b02cedf3e6e7454910c791073dac7adba72c272947169a7fa1a",
  xiao_esp32c3: "fc90a8bb588e8576d126df64e114862ecb3ec7fa860850f59d22bcce41e58105",
}

const SOCKETED_IDS: Record<string, string> = {
  esp32_devkit_v1: "af47d27c6459c148dafb7e107faa37c9ba5402e91c87c13f87962caa7616830c",
  oled096_i2c: "4af9200f556c6ead2acba444e803c5531f89c65baa104f332d8bbda7bac1f73c",
  arduino_nano: "4ab795e093b96c3b53246fdfe3413430ca62f19de03be823d5bccf5a551b8c82",
  esp32_devkitc: "cb56e3534ef8c07b5833d4fc19d426ce1d3f9ff85e7d460adb1552b8c5cec490",
  wemos_d1_mini: "89f6949b63b2739f73da7889fb6bce3de58d8d8fc1e27fe591ca9c9d32f8c259",
  xiao_esp32c3: "a666abe5dffba89ecfa8ccf3096e27e430f39a86269f272384b2d26f139e1b9d",
}

/** Exact sizes of the 17 shipped GLBs. */
const EXPECTED_BYTES: Record<string, number> = {
  "2b7eec0a8ca13d2f76c5c34977bfae6bd519568ac768f6e5d8b49dfd31778d75": 19036,
  "e7a6ab2fadbafec2aa9ad7e45ab568d453019e29721be0c6e4fd40ef6887bc07": 30720,
  "b000cbd68780fc9728c928cf4973c19bd1dab3c7c536859d0749f5adde39c7ec": 57148,
  "388af9f69deaefa28f312d2e782488a6bb09a85ded74adc09c4a9b2ffa569718": 17692,
  "99e08ddc21c7ac6aabe7b8028c9840eaceb9ffe6ef6ba1eea61fb40e4906abda": 23472,
  ...Object.fromEntries([
    [PINS_UNDER_IDS.esp32_devkit_v1, 150620],
    [PINS_UNDER_IDS.oled096_i2c, 50756],
    [PINS_UNDER_IDS.arduino_nano, 100676],
    [PINS_UNDER_IDS.esp32_devkitc, 135740],
    [PINS_UNDER_IDS.wemos_d1_mini, 78800],
    [PINS_UNDER_IDS.xiao_esp32c3, 68900],
    [SOCKETED_IDS.esp32_devkit_v1, 304656],
    [SOCKETED_IDS.oled096_i2c, 68768],
    [SOCKETED_IDS.arduino_nano, 258976],
    [SOCKETED_IDS.esp32_devkitc, 345600],
    [SOCKETED_IDS.wemos_d1_mini, 154504],
    [SOCKETED_IDS.xiao_esp32c3, 137276],
  ]),
}

const entryLabel = (entry: (typeof ENTRIES)[number]) =>
  entry.model.mount && entry.model.mount !== "pins_under" ? `${entry.footprint}@${entry.model.mount}` : entry.footprint

const modelFor = (footprint: string, mount?: string): Model3D => {
  const entry = ENTRIES.find((e) => e.footprint === footprint && e.model.mount === mount)
  if (!entry) throw new Error(`no manifest entry for ${footprint}${mount ? ` on ${mount}` : ""}`)
  return entry.model
}

const gltfOf = (bytes: Buffer) => {
  const jsonLen = bytes.readUInt32LE(12)
  return JSON.parse(bytes.subarray(20, 20 + jsonLen).toString("utf8"))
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
    expect(ENTRIES.map(entryLabel)).toEqual([...SHIPPED])
    for (const { part, footprint, model } of ENTRIES) {
      const label = entryLabel({ part, footprint, model })
      expect(part, label).toBe("*")
      const base = fileModel(model.id, model.name, "glb")
      if (model.mount) {
        expect(model.mount, label).toBe("female_socket")
        expect(model, label).toEqual({ ...base, mount: "female_socket", preMounted: true })
      } else {
        expect(model, label).toEqual(base)
        expect(model, label).not.toHaveProperty("mount")
        expect(model, label).not.toHaveProperty("preMounted")
      }
      expect(model, label).toMatchObject({
        source: "file",
        format: "glb",
        origin: "model",
        offset: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: 1000,
      })
    }
  })

  it("parses the six entry-level female_socket mount variants and rejects unknown mounts", () => {
    const variants = ENTRIES.filter((e) => e.model.mount)
    expect(variants.map((e) => e.footprint)).toEqual([...MODULE_FOOTPRINTS])
    for (const { footprint, model } of variants) {
      expect(model.mount, footprint).toBe("female_socket")
      expect(model.preMounted, footprint).toBe(true)
      expect(model.id, footprint).toBe(SOCKETED_IDS[footprint])
      expect(model.name, footprint).toBe(`${modelFor(footprint).name} on Female Socket`)
    }
    const base = fileModel("a".repeat(64), "base.glb", "glb")
    expect(() =>
      parseCustomModelManifest({ models: [{ part: "*", footprint: "esp32_devkit_v1", mount: "not_a_mount", model: base }] }),
    ).toThrow(/mount/)
  })

  it("has every manifest file under public/builtin-models by hash, as a complete GLB", () => {
    expect(new Set(ENTRIES.map((e) => e.model.id)).size).toBe(ENTRIES.length)
    expect(readdirSync(MODELS_DIR).sort()).toEqual(ENTRIES.map((e) => `${e.model.id}.${e.model.format}`).sort())
    for (const { footprint, model } of ENTRIES) {
      const label = `${footprint} ${model.id.slice(0, 8)}`
      const file = path.join(MODELS_DIR, `${model.id}.${model.format}`)
      expect(existsSync(file), label).toBe(true)
      const bytes = readFileSync(file)
      expect(createHash("sha256").update(bytes).digest("hex"), label).toBe(model.id)
      expect(bytes.length, label).toBe(EXPECTED_BYTES[model.id])
      expect(bytes.subarray(0, 4).toString("latin1"), label).toBe("glTF")
      expect(bytes.readUInt32LE(4), label).toBe(2)
      expect(bytes.readUInt32LE(8), label).toBe(bytes.length)
      let offset = 12
      while (offset < bytes.length) {
        const length = bytes.readUInt32LE(offset)
        const type = bytes.subarray(offset + 4, offset + 8).toString("latin1")
        expect(["JSON", "BIN\0"], label).toContain(type)
        expect(length % 4, label).toBe(0)
        offset += 8 + length
      }
      expect(offset, label).toBe(bytes.length)
      const gltf = gltfOf(bytes)
      expect(gltf.asset, label).toEqual({ generator: "Custom 3D model", version: "2.0" })
      expect(JSON.stringify(gltf), label).not.toContain("extras")
    }
  })

  it("keeps the module asset metadata names neutral and free of paths or unexpected text", () => {
    const ids = [...Object.values(PINS_UNDER_IDS), ...Object.values(SOCKETED_IDS)]
    const neutral = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/
    for (const id of ids) {
      const gltf = gltfOf(readFileSync(path.join(MODELS_DIR, `${id}.glb`)))
      const names = [
        ...(gltf.nodes ?? []).map((n: { name?: string }) => n.name),
        ...(gltf.meshes ?? []).map((m: { name?: string }) => m.name),
        ...(gltf.materials ?? []).map((m: { name?: string }) => m.name),
        ...(gltf.scenes ?? []).map((s: { name?: string }) => s.name),
      ]
      expect(names.length, id).toBeGreaterThan(0)
      for (const name of names) {
        expect(name, `${id} name`).toMatch(neutral)
      }
      const text = JSON.stringify(gltf)
      expect(text, id).not.toContain("/")
      expect(text, id).not.toContain("\\")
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
    for (const { footprint, model } of ENTRIES.filter((e) => !e.model.mount)) {
      expect(libraryModel("some_other_part", footprint), footprint).toEqual(model)
    }
    expect(libraryModel("esp32_devkit_v1-1sqvof", "esp32_devkit_v1")).toEqual(modelFor("esp32_devkit_v1"))
    expect(libraryModel("oled_0_96_i2c-vk2sjv", "oled096_i2c")).toEqual(modelFor("oled096_i2c"))
  })

  it("keeps the new pins-under defaults and resolves all six female_socket variants as pre-mounted", () => {
    for (const footprint of MODULE_FOOTPRINTS) {
      expect(modelFor(footprint).id, footprint).toBe(PINS_UNDER_IDS[footprint])
      expect(modelFor(footprint)).not.toHaveProperty("mount")
      for (const partId of [footprint, "some_other_module"]) {
        const variant = libraryMountVariant(partId, footprint, "female_socket")
        expect(variant, `${partId}/${footprint}`).toEqual(modelFor(footprint, "female_socket"))
        expect(variant, `${partId}/${footprint}`).toMatchObject({
          id: SOCKETED_IDS[footprint],
          mount: "female_socket",
          preMounted: true,
        })
        const fromComponent = componentModel({ models: [] }, { partId, footprint }, "female_socket")
        expect(fromComponent, `${partId}/${footprint}`).toEqual(variant)
        expect(fromComponent?.preMounted, `${partId}/${footprint}`).toBe(true)
      }
      expect(componentModel({ models: [] }, { partId: footprint, footprint }), footprint).toEqual(modelFor(footprint))
    }
    expect(libraryMountVariant("esp32_devkit_v1", "esp32_devkit_v1", "ic_socket")).toBeNull()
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
        { part: "esp32_devkit_v1", footprint: "esp32_devkit_v1", model: { ...override, mount: "female_socket" } },
      ],
    }
    const slide = { partId: "slide_switch", footprint: "eg1218" }
    expect(libraryModel("slide_switch", "eg1218")?.id).not.toBe(override.id)
    expect(componentModel(project, slide)).toEqual(override)
    expect(modelPlacement(project, slide)).toMatchObject({ name: "Project override.glb" })
    expect(modelPlacement(project, slide)).not.toHaveProperty("built_in")
    expect(componentModel(project, { partId: "resistor", footprint: "0603" })).toEqual(override)
    expect(libraryModel("resistor", "0603")?.source).toBe("kicad")
    expect(
      componentModel(project, { partId: "esp32_devkit_v1", footprint: "esp32_devkit_v1" }, "female_socket"),
    ).toEqual({ ...override, mount: "female_socket" })
  })
})
