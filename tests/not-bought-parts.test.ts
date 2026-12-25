import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { bomCsv } from "../src/export/bom"
import { pnpCsv } from "../src/export/pnp"
import { createProject } from "../src/model/ops"
import { isTestPoint } from "../src/model/partFlags"
import { placeComponent } from "../src/model/schematicEdit"
import type { Project } from "../src/model/types"

// Bare test point pads and mounting holes are copper and drilling on the board, nothing to buy or place: however a part is
// added (the schematic's toolbar, Sakura, an assistant over MCP), one starts out of the BOM and the position file, as KiCad's
// own footprints for them do. A test point with a part number is bought. The user can change either.

const step = (p: Project, name: string, input: Record<string, unknown>) => {
  const out = runTool(p, name, input)
  expect(out.isError, out.result).toBe(false)
  return out.project
}

const testPoint = (props?: Record<string, string>) =>
  step(createProject("t"), "create_part", { name: "Test point", description: "1 mm pad", category: "Connectors", ref_prefix: "TP", pins: [{ number: "1", name: "TP", type: "passive" }], land: { pads: [{ number: "1", x: 0, y: 0, d: 1 }] }, ...(props && { props }) })
const mountingHole = () =>
  step(createProject("h"), "create_part", { name: "Mounting hole M3", description: "Bare 3.2 mm hole", category: "Electromechanical", land: { pads: [{ x: 0, y: 0, drill: 3.2, plated: false }] } })

/** The part placed as the schematic's toolbar places it. */
function placed(p: Project, partId: string): Project {
  const res = placeComponent(p, partId, { sch: { x: 20, y: 20, rot: 0 } })
  if (!res.ok) throw new Error(res.message)
  return res.project
}

const bomRows = (p: Project) =>
  bomCsv(p)
    .split("\n")
    .filter(Boolean)
    .slice(1)
    .filter((l) => !l.startsWith("TOTAL COMPONENT COST") && !l.startsWith("COMPONENT COST PER BOARD"))

describe("test points and mounting holes are nothing to buy", () => {
  it("knows a test point by its TP designator or its name", () => {
    expect(isTestPoint({ refPrefix: "TP", name: "Probe pad" })).toBe(true)
    expect(isTestPoint({ refPrefix: "J", name: "Test Point loop, red" })).toBe(true)
    expect(isTestPoint({ refPrefix: "J", name: "Header 1x2" })).toBe(false)
  })

  it("places a test point from the schematic out of the BOM and the position file", () => {
    let p = testPoint()
    p = placed(p, p.parts![0].id)
    p = step(p, "place_parts", { placements: [{ ref: "TP1", x: 0, y: 0 }] })
    expect(p.components[0].flags).toEqual({ excludeFromBom: true, excludeFromPos: true })
    expect(bomRows(p)).toEqual([])
    expect(pnpCsv(p)).not.toContain("TP1")
  })

  it("places a mounting hole from the schematic out of the BOM and the position file", () => {
    let p = mountingHole()
    p = placed(p, p.parts![0].id)
    expect(p.components[0]).toMatchObject({ ref: "H1", flags: { excludeFromBom: true, excludeFromPos: true } })
    expect(bomRows(p)).toEqual([])
  })

  it("tells Sakura a test point it adds is out of the BOM, and puts one back when asked", () => {
    const p0 = testPoint()
    const added = runTool(p0, "add_component", { part_id: p0.parts![0].id })
    expect(added.result).toContain("A test point: out of the BOM and the position file (in_bom and in_pos_files put it back)")
    // Back in the BOM alone, an assembler would get a line with no place on the board: the hint names both.
    let back = step(added.project, "update_component", { ref: "TP1", in_bom: true, in_pos_files: true })
    back = step(back, "place_parts", { placements: [{ ref: "TP1", x: 0, y: 0 }] })
    expect(bomRows(back)).toHaveLength(1)
    expect(pnpCsv(back)).toContain("TP1")
  })

  it("leaves a test point with a part number in the BOM and the position file: a test loop or a clip is bought and placed", () => {
    for (const props of [{ lcsc: "C238122" }, { mpn: "5001" }] as Record<string, string>[]) {
      let p = testPoint(props)
      p = placed(p, p.parts![0].id)
      p = step(p, "place_parts", { placements: [{ ref: "TP1", x: 0, y: 0 }] })
      expect(p.components[0].flags, JSON.stringify(props)).toBeUndefined()
      expect(bomRows(p)).toHaveLength(1)
      expect(pnpCsv(p)).toContain("TP1")
    }
    const p0 = testPoint({ lcsc: "C238122" })
    expect(runTool(p0, "add_component", { part_id: p0.parts![0].id }).result).not.toContain("out of the BOM")
  })

  it("leaves a part to buy in the BOM", () => {
    const p = placed(createProject("r"), "resistor")
    expect(p.components[0].flags).toBeUndefined()
    expect(bomRows(p)).toHaveLength(1)
  })
})
