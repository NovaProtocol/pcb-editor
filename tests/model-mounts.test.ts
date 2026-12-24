import * as THREE from "three"
import { afterEach, describe, expect, it } from "vitest"
import { placementMatrix } from "../src/editor/three/files/placement"
import { socketOverlay } from "../src/editor/three/socketGeometry"
import { parseCustomModelManifest, registerCustomModels } from "../src/model/customModels"
import { libraryModel, libraryMountVariant, registerLibraryModels, resetLibraryModels } from "../src/model/libraryModels"
import {
  FEMALE_SOCKET_HEIGHT_MM,
  IC_SOCKET_HEIGHT_MM,
  effectiveMount,
  footprintSupportsMount,
  isDipFootprint,
  mountLift,
  mountOf,
} from "../src/model/mounts"
import {
  componentModel,
  fileModel,
  modelAssignment,
  modelPlacement,
  normalizeModels,
  setModel,
} from "../src/model/models3d"
import { addComponent, createProject } from "../src/model/ops"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import type { Model3D, Project } from "../src/model/types"
import { readPlacedModels } from "../src/export/placedModels"

/** A box model in its own frame. */
function box(min: [number, number, number], max: [number, number, number]): THREE.Group {
  const g = new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2])
  g.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2)
  const group = new THREE.Group()
  group.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial()))
  return group
}

const bounds = (m: Model3D, object: THREE.Group, footprint?: string) => {
  const box3 = new THREE.Box3()
  const v = new THREE.Vector3()
  const matrix = placementMatrix(m, object, footprint)
  object.updateWorldMatrix(true, true)
  object.traverse((o) => {
    const mesh = o as THREE.Mesh
    const pos = mesh.isMesh ? (mesh.geometry.getAttribute("position") as THREE.BufferAttribute | undefined) : undefined
    if (!pos) return
    for (let i = 0; i < pos.count; i++) box3.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(matrix))
  })
  return box3
}

const expectBox = (b: THREE.Box3, min: [number, number, number], max: [number, number, number]) => {
  expect([b.min.x, b.min.y, b.min.z]).toEqual(min.map((v) => expect.closeTo(v, 5)))
  expect([b.max.x, b.max.y, b.max.z]).toEqual(max.map((v) => expect.closeTo(v, 5)))
}

/** A scale-1 mesh model, so placement boxes are in millimetres directly. */
const glb = (name = "part.stl", extra: Partial<Model3D> = {}): Model3D => ({
  ...fileModel("a".repeat(64), name.endsWith(".stl") ? name : name.replace(/\.(glb|glb)$/, ".stl"), "stl"),
  ...extra,
})

const variantModel = (name: string, extra: Partial<Model3D> = {}): Model3D => ({
  source: "file",
  id: "b".repeat(64),
  name,
  format: "glb",
  origin: "model",
  offset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: 1000,
  ...extra,
})

describe("mount modes in the document", () => {
  it("defaults old models to pins under without adding fields", () => {
    const m = glb()
    expect(mountOf(m)).toBe("pins_under")
    expect(m).not.toHaveProperty("mount")
    const [kept] = normalizeModels([{ part: "a", footprint: "f", model: m }])
    expect(kept.model).toEqual(m)
    expect(kept.model).not.toHaveProperty("mount")
    expect(kept.model).not.toHaveProperty("preMounted")
  })

  it("keeps a valid mount and pre-mounted flag through normalization and a project file round trip", () => {
    const withMount = glb("mounted.glb", { mount: "pins_over" })
    const baked = variantModel("socketed.glb", { mount: "female_socket", preMounted: true })
    const out = normalizeModels([
      { part: "a", footprint: "f", model: withMount },
      { part: "b", footprint: "f", model: baked },
      { part: "c", footprint: "f", model: { ...withMount, mount: "sideways" } },
      { part: "d", footprint: "f", model: { ...baked, mount: undefined, preMounted: true } },
    ])
    expect(out.map((x) => [x.part, x.model.mount, x.model.preMounted])).toEqual([
      ["a", "pins_over", undefined],
      ["b", "female_socket", true],
      ["c", undefined, undefined],
      ["d", undefined, undefined],
    ])
    let project = createProject("Mounted", "")
    project = setModel(project, "resistor", "0603", withMount)
    project = setModel(project, "capacitor", "0603", baked)
    const back = parseProjectFile(serializeProject(project), { id: "x" })
    expect(modelAssignment(back, "resistor", "0603")).toEqual(withMount)
    expect(modelAssignment(back, "capacitor", "0603")).toEqual(baked)
  })

  it("reports the mount setting through modelPlacement", () => {
    let project = createProject("Report", "")
    const added = addComponent(project, "resistor", { footprint: "0603", pcb: { placed: true } })
    project = added.project
    const c = added.component
    expect(modelPlacement(project, c)).not.toHaveProperty("mount")
    const mounted = glb("mounted.glb", { mount: "pins_over" })
    project = setModel(project, c.partId, c.footprint, mounted)
    expect(modelPlacement(project, c)).toMatchObject({ mount: "pins_over", offset_mm: { x: 0, y: 0, z: 0 } })
    const baked = variantModel("socketed.glb", { mount: "female_socket", preMounted: true })
    project = setModel(project, c.partId, c.footprint, baked)
    expect(modelPlacement(project, c)).toMatchObject({ mount: "female_socket", pre_mounted: true })
  })
})

describe("mount placement", () => {
  it("leaves pins under unchanged", () => {
    const object = box([1, 0, 0.5], [3, 2, 1.5])
    const m = glb("plain.glb", { offset: { x: 4, y: -1, z: 0.25 }, rotation: { x: 0, y: 0, z: 0 } })
    expectBox(bounds(m, object), [5, -1, 0.75], [7, 1, 1.75])
    expectBox(bounds(m, object), [5, -1, 0.75], [7, 1, 1.75])
  })

  it("flips pins over about the footprint x axis and seats the turned model on the board top", () => {
    const object = box([1, 0, 0], [3, 2, 0.8])
    const m = glb("module.glb", { mount: "pins_over" })
    // y is mirrored, z turns over and rises so its lowest point is at z = 0.
    expectBox(bounds(m, object), [1, -2, 0], [3, 0, 0.8])
  })

  it("composes pins over with offset and user rotation", () => {
    const object = box([1, 0, 0], [3, 2, 1])
    const m = glb("module.glb", {
      mount: "pins_over",
      offset: { x: 5, y: -4, z: 1.5 },
      rotation: { x: 0, y: 0, z: 90 },
    })
    // Flip then turn 90 about z: (x, y, z) -> (y, x, -z); seat lowest point; move by offset.
    expectBox(bounds(m, object), [5, -3, 1.5], [7, -1, 2.5])
  })

  it("centres a pins-over model in plan when placed by its centre", () => {
    const object = box([1, 0, 0], [3, 2, 1])
    const m = glb("module.glb", { mount: "pins_over", origin: "center" })
    expectBox(bounds(m, object), [-1, -1, 0], [1, 1, 1])
  })

  it("raises a model by the standard socket height and ignores a mode its footprint can't hold", () => {
    const object = box([0, 0, 0], [2, 2, 0.5])
    const female = glb("mod.glb", { mount: "female_socket" })
    expectBox(bounds(female, object, "esp32_devkit_v1"), [0, 0, FEMALE_SOCKET_HEIGHT_MM], [2, 2, FEMALE_SOCKET_HEIGHT_MM + 0.5])
    const dip = glb("chip.glb", { mount: "ic_socket" })
    expectBox(bounds(dip, object, "dip8"), [0, 0, IC_SOCKET_HEIGHT_MM], [2, 2, IC_SOCKET_HEIGHT_MM + 0.5])
    // A non-DIP footprint has no IC socket, and an SMD footprint has no through-hole female strips.
    expectBox(bounds(dip, object, "soic8"), [0, 0, 0], [2, 2, 0.5])
    expectBox(bounds(female, object, "0603"), [0, 0, 0], [2, 2, 0.5])
    expect(mountLift("female_socket")).toBe(FEMALE_SOCKET_HEIGHT_MM)
    expect(mountLift("ic_socket")).toBe(IC_SOCKET_HEIGHT_MM)
  })

  it("leaves a built-in pre-mounted variant as authored and keeps its mount setting", () => {
    const object = box([0, 0, 0], [2, 2, 0.5])
    const baked = glb("socketed.glb", { mount: "female_socket", preMounted: true })
    expect(mountOf(baked)).toBe("female_socket")
    expect(effectiveMount(baked, "esp32_devkit_v1")).toBe("pins_under")
    expectBox(bounds(baked, object, "esp32_devkit_v1"), [0, 0, 0], [2, 2, 0.5])
  })

  it("detects DIP footprints and which modes they support", () => {
    expect(isDipFootprint("dip8")).toBe(true)
    expect(isDipFootprint("dip14_w15.24mm")).toBe(true)
    expect(isDipFootprint("dip28_w7.62mm")).toBe(true)
    expect(isDipFootprint("soic8")).toBe(false)
    expect(isDipFootprint("dip8_socket")).toBe(false)
    expect(isDipFootprint("notdip8")).toBe(false)
    expect(footprintSupportsMount("dip8", "ic_socket")).toBe(true)
    expect(footprintSupportsMount("soic8", "ic_socket")).toBe(false)
    expect(footprintSupportsMount("pinrow4", "female_socket")).toBe(true)
    expect(footprintSupportsMount("esp32_devkit_v1", "female_socket")).toBe(true)
    expect(footprintSupportsMount("0603", "female_socket")).toBe(false)
    expect(footprintSupportsMount("0603", "pins_over")).toBe(true)
  })
})

describe("built-in mount variants", () => {
  afterEach(() => resetLibraryModels())

  it("parses variant entries from the manifest and rejects an unknown mount", () => {
    const base = variantModel("default.glb", { id: "a".repeat(64) })
    const socketed = variantModel("socketed.glb", { id: "c".repeat(64) })
    const manifest = {
      models: [
        { part: "*", footprint: "esp32_devkit_v1", model: base },
        { part: "*", footprint: "esp32_devkit_v1", mount: "female_socket", model: socketed },
      ],
    }
    const parsed = parseCustomModelManifest(manifest)
    expect(parsed[0].model).toEqual(base)
    expect(parsed[0].model).not.toHaveProperty("mount")
    expect(parsed[1].model).toEqual({ ...socketed, mount: "female_socket", preMounted: true })
    expect(() => parseCustomModelManifest({ models: [{ part: "*", footprint: "x", mount: "sideways", model: base }] })).toThrow(/mount/)
  })

  it("resolves project override > built-in variant > default", () => {
    const part = "esp32_devkit_v1"
    const footprint = "esp32_devkit_v1"
    const base = variantModel("Pins under.glb", { id: "a".repeat(64) })
    const over = variantModel("Pins over.glb", { id: "b".repeat(64) })
    const socketed = variantModel("Socketed.glb", { id: "c".repeat(64) })
    registerCustomModels({
      models: [
        { part: "*", footprint, model: base },
        { part: "*", footprint, mount: "pins_over", model: over },
        { part: "*", footprint, mount: "female_socket", model: socketed },
      ],
    })
    // Default lookup is unchanged; mount lookup returns the registered variant.
    expect(libraryModel(part, footprint)).toEqual(base)
    expect(libraryMountVariant(part, footprint, "pins_over")).toMatchObject({ id: over.id, mount: "pins_over", preMounted: true })
    expect(libraryModel(part, footprint, "pins_over")).toMatchObject({ id: over.id, mount: "pins_over" })
    expect(libraryModel("some_other_part", footprint, "female_socket")).toMatchObject({ id: socketed.id })
    // No variant for that mode falls back to the default model.
    expect(libraryModel(part, footprint, "ic_socket")).toEqual(base)

    // An exact part variant is preferred over a wildcard one.
    const exact = variantModel("Exact Socketed.glb", { id: "d".repeat(64), mount: "female_socket", preMounted: true })
    registerLibraryModels([{ part, footprint, model: exact }])
    expect(libraryMountVariant(part, footprint, "female_socket")).toEqual(exact)
    expect(libraryMountVariant("other", footprint, "female_socket")).toEqual({ ...socketed, mount: "female_socket", preMounted: true })

    // A project's own assignment wins even when a mount variant is asked for.
    let project: Project = createProject("Precedence", "")
    const added = addComponent(project, part, { footprint, pcb: { placed: true } })
    project = added.project
    expect(componentModel(project, added.component, "pins_over")).toMatchObject({ id: over.id })
    const override = glb("Project.glb", { mount: "pins_over" })
    project = setModel(project, part, footprint, override)
    expect(componentModel(project, added.component, "pins_over")).toEqual(override)
    expect(modelAssignment(project, part, footprint)?.id).toBe(override.id)
  })

  it("keeps the default models when no variants are registered", () => {
    registerLibraryModels([{ part: "*", footprint: "esp32_devkit_v1", model: variantModel("Default.glb") }])
    expect(libraryModel("esp32_devkit_v1", "esp32_devkit_v1", "pins_over")).toMatchObject({ name: "Default.glb" })
    expect(libraryMountVariant("esp32_devkit_v1", "esp32_devkit_v1", "pins_over")).toBeNull()
  })
})

describe("procedural socket overlays", () => {
  const materials = { body: new THREE.MeshBasicMaterial(), contact: new THREE.MeshBasicMaterial() }
  const overlayBounds = (g: THREE.Group) => new THREE.Box3().setFromObject(g)

  it("draws female socket strips to the socket height for through-hole footprints", () => {
    const group = socketOverlay(glb("mod.glb", { mount: "female_socket" }), "pinrow4", materials)!
    expect(group).toBeTruthy()
    const b = overlayBounds(group)
    expect(b.min.z).toBeCloseTo(0, 5)
    expect(b.max.z).toBeCloseTo(FEMALE_SOCKET_HEIGHT_MM, 5)
    expect(group.getObjectByName("female-socket-body")).toBeTruthy()
    expect(group.getObjectByName("female-socket-contacts")).toBeTruthy()
    // A module footprint groups its two pin rows into strips.
    const module = socketOverlay(glb("mod.glb", { mount: "female_socket" }), "esp32_devkit_v1", materials)!
    expect(overlayBounds(module).max.z).toBeCloseTo(FEMALE_SOCKET_HEIGHT_MM, 5)
  })

  it("draws DIP socket rails to the IC socket height only on DIP footprints", () => {
    const dip = socketOverlay(glb("chip.glb", { mount: "ic_socket" }), "dip8", materials)!
    expect(dip).toBeTruthy()
    const b = overlayBounds(dip)
    expect(b.min.z).toBeCloseTo(0, 5)
    expect(b.max.z).toBeCloseTo(IC_SOCKET_HEIGHT_MM, 5)
    expect(dip.getObjectByName("ic-socket-body")).toBeTruthy()
    expect(dip.getObjectByName("ic-socket-contacts")).toBeTruthy()
    expect(socketOverlay(glb("chip.glb", { mount: "ic_socket" }), "soic8", materials)).toBeNull()
    expect(socketOverlay(glb("mod.glb", { mount: "pins_over" }), "esp32_devkit_v1", materials)).toBeNull()
    expect(socketOverlay(glb("mod.glb", { mount: "female_socket" }), "0603", materials)).toBeNull()
    expect(socketOverlay(glb("socketed.glb", { mount: "female_socket", preMounted: true }), "esp32_devkit_v1", materials)).toBeNull()
  })
})

describe("exports use the same mount placement", () => {
  it("gives a pins-over model the flipped, seated box and a socketed model its raise", async () => {
    const reader = {
      meshes: async () => box([0, 0, 0], [2, 4, 1]),
      bytes: async () => new ArrayBuffer(0),
    }
    let project = createProject("Export", "")
    const added = addComponent(project, "esp32_devkit_v1", { footprint: "esp32_devkit_v1", pcb: { placed: true } })
    project = added.project
    const c = added.component
    project = setModel(project, c.partId, c.footprint, glb("module.glb", { mount: "pins_over" }))
    const over = await readPlacedModels(project, reader, { dropsPart: false })
    const overFile = over.files.get(over.of.get(c.id)!)!
    expectBox(overFile.box!, [0, -4, 0], [2, 0, 1])

    project = setModel(project, c.partId, c.footprint, glb("module.glb", { mount: "female_socket" }))
    const socketed = await readPlacedModels(project, reader, { dropsPart: false })
    const socketFile = socketed.files.get(socketed.of.get(c.id)!)!
    expectBox(socketFile.box!, [0, 0, FEMALE_SOCKET_HEIGHT_MM], [2, 4, FEMALE_SOCKET_HEIGHT_MM + 1])
  })
})
