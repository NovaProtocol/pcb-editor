import { afterEach, describe, expect, it } from "vitest"
import { connectManagedAi } from "../src/ai/managedAi"
import { runTool } from "../src/ai/tools"
import { customPartId, registerProjectParts } from "../src/model/customParts"
import { addComponent, createProject, updateComponent } from "../src/model/ops"
import { partFindings } from "../src/model/partChecks"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import type { CustomPartSpec, PartSource, Project } from "../src/model/types"

afterEach(() => connectManagedAi(null))

// What the Checks panel and run_checks say about project parts, and how a part's provenance is
// kept in the project file.

const draft = (source?: PartSource): Omit<CustomPartSpec, "id"> => ({
  name: "TPS61023",
  description: "boost",
  category: "Power",
  refPrefix: "U",
  footprint: "sot563",
  pins: "FB EN VIN GND SW VOUT".split(" ").map((name, i) => ({ number: String(i + 1), name })),
  props: { mpn: "TPS61023" },
  ...(source && { source }),
})

function withPart(source?: PartSource): Project {
  const d = draft(source)
  const spec = { id: customPartId(d), ...d }
  let p: Project = { ...createProject("p"), parts: [spec] }
  registerProjectParts(p)
  p = addComponent(p, spec.id).project
  return p
}

const supplier: PartSource = {
  pins: "supplier",
  land: "checked",
  supplier: { lcsc: "C919459", mpn: "TPS61023DRLR", confidence: "single_source", vendors: 1, fetchedAt: "2026-10-19T00:00:00.000Z" },
}

describe("part provenance in the Checks panel", () => {
  it("says nothing about a part built from supplier data", () => {
    expect(partFindings(withPart(supplier))).toEqual([])
  })

  it("warns about a part made from memory, or made before provenance existed", () => {
    const legacy = partFindings(withPart())
    expect(legacy).toEqual([
      expect.objectContaining({ severity: "warning", message: "U1 (TPS61023): pinout and footprint not verified against a supplier; made from memory" }),
    ])
    const memory = partFindings(withPart({ pins: "memory", land: "memory", note: "No supplier record for TPS61023" }))
    expect(memory[0].message).toBe("U1 (TPS61023): pinout and footprint not verified against a supplier; made from memory (No supplier record for TPS61023)")
  })

  it("reports a datasheet comparison neutrally without a Sakura host, and names Sakura on desktop", () => {
    const source: PartSource = { pins: "memory", land: "memory", datasheet: { at: "x", lcsc: "C919459", pages: [1] } }
    connectManagedAi(null)
    expect(partFindings(withPart(source))[0].message).toBe(
      "U1 (TPS61023): pinout and footprint not verified against a supplier; made from memory; its pins were compared with the datasheet (p.1, LCSC C919459), which is not a supplier check",
    )
    connectManagedAi({ getAccessToken: async () => "token-1" })
    expect(partFindings(withPart(source))[0].message).toBe(
      "U1 (TPS61023): pinout and footprint not verified against a supplier; made from memory; Sakura compared its pins with the datasheet (p.1, LCSC C919459), which is not a supplier check",
    )
    connectManagedAi(null)
  })

  it("makes a part a supplier contradicts an error, with what disagrees", () => {
    const found = partFindings(
      withPart({ pins: "memory", land: "memory", check: { at: "x", lcsc: "C919459", verdict: "contradicted", findings: ["pin 6 is VOUT (a supply output), drawn as VIN (a supply input)."] } }),
    )
    expect(found).toEqual([
      expect.objectContaining({ severity: "error", message: "U1 (TPS61023) doesn't match LCSC C919459. pin 6 is VOUT (a supply output), drawn as VIN (a supply input)." }),
    ])
  })

  it("warns when supplier drawings disagree, and when a checked land is swapped for another", () => {
    const disputed = withPart({ ...supplier, supplier: { ...supplier.supplier!, confidence: "disputed", disputes: ["LCSC C1's drawing disagrees: pin 1 is GND there, SIG here."] } })
    expect(partFindings(disputed)[0].message).toBe(
      "U1 (TPS61023): supplier drawings of LCSC C919459 disagree about its pins: LCSC C1's drawing disagrees: pin 1 is GND there, SIG here.",
    )
    let p = withPart(supplier)
    p = updateComponent(p, p.components[0].id, { footprint: "sot23_6" })
    expect(partFindings(p).map((f) => f.message)).toEqual(["U1 (TPS61023): footprint changed to sot23_6, which wasn't checked against the supplier's land"])
    expect(runTool(p, "run_checks", {}).result).toContain("- warning: U1 (TPS61023): footprint changed to sot23_6")
  })

  it("only reports parts that are on the board", () => {
    const d = draft()
    const p: Project = { ...createProject("p"), parts: [{ id: customPartId(d), ...d }] }
    expect(partFindings(p)).toEqual([])
  })
})

describe("a component whose part is gone", () => {
  it("is an error that names it and how to bring the part back", () => {
    const p = withPart()
    const gone: Project = { ...p, components: p.components.map((c) => ({ ...c, partId: "lm9999-gone00" })), parts: undefined }
    expect(partFindings(gone)).toEqual([
      {
        partId: "lm9999-gone00",
        severity: "error",
        message: 'U1: its part lm9999-gone00 is missing from the project, so it has no pins or footprint and is left off the board; make the part again with create_part replaces "lm9999-gone00" to switch it over.',
        componentIds: [p.components[0].id],
      },
    ])
    expect(runTool(gone, "run_checks", {}).result).toContain("- error: U1: its part lm9999-gone00 is missing from the project")
  })

  it("says why a part the file kept no longer builds", () => {
    const p = withPart()
    const file = JSON.parse(serializeProject(p))
    file.project.parts[0] = { ...file.project.parts[0], id: "tps61023-lost00", pins: file.project.parts[0].pins.slice(0, 5) }
    file.project.components[0].partId = "tps61023-lost00"
    const back = parseProjectFile(JSON.stringify(file), { id: "p" })
    expect(back.unbuiltParts?.map((s) => s.id)).toEqual(["tps61023-lost00"])
    expect(partFindings(back).map((f) => f.message)).toEqual([
      'U1: its part tps61023-lost00 (TPS61023) no longer builds (pad(s) 6 of sot563 have no pin: list them (name NC, kind nc if unused) or map them with pad_alias), so it has no pins or footprint and is left off the board; make the part again with create_part replaces "tps61023-lost00" to switch it over.',
    ])
  })
})

describe("part provenance in the project file", () => {
  it("is saved and read back, and doesn't change the part's id", () => {
    const p = withPart(supplier)
    const back = parseProjectFile(serializeProject(p), { id: "p" })
    expect(back.parts?.[0].source).toEqual(supplier)
    expect(customPartId(draft(supplier))).toBe(customPartId(draft()))
  })

  it("reads malformed provenance as none, keeping the part", () => {
    const p = withPart()
    const text = serializeProject({ ...p, parts: [{ ...p.parts![0], source: "verified" as unknown as PartSource }] })
    const back = parseProjectFile(text, { id: "p" })
    expect(back.parts).toHaveLength(1)
    expect(back.parts![0].source).toBeUndefined()
  })
})
