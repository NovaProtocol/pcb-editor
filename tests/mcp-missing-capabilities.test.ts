import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { executeTool, runTool } from "../src/ai/tools"
import { setLookRenderer, type LookImage, type LookRenderer } from "../src/ai/vision/encode"
import { newLookBudget } from "../src/ai/vision/limits"
import { bomCsv } from "../src/export/bom"
import { npthHoles } from "../src/export/excellon"
import { pnpCsv } from "../src/export/pnp"
import { createProject } from "../src/model/ops"
import { needsCheck, partFindings } from "../src/model/partChecks"
import type { Project } from "../src/model/types"

// What assistants over MCP reported missing (to December 2026) and the tools now have: a look at any sheet of a design with
// sheets, drawings on the board's silkscreen, and mounting holes at the user's own places and sizes.

const step = (p: Project, name: string, input: Record<string, unknown>) => {
  const out = runTool(p, name, input)
  expect(out.isError, out.result).toBe(false)
  return out
}
const refused = (p: Project, name: string, input: Record<string, unknown>) => {
  const out = runTool(p, name, input)
  expect(out.isError, out.result).toBe(true)
  expect(out.project).toBe(p)
  return out.result
}

describe("look at a sheet", () => {
  let drawn: string[] = []
  const picture = (width: number, height: number): LookImage => ({ mediaType: "image/png", base64: "cGljdHVyZQ==", width, height, bytes: 7 })
  const fake: LookRenderer = {
    async svg(svg, size) {
      drawn.push(svg)
      return picture(size.width, size.height)
    },
    async board3d(_p, _v, size) {
      return picture(size.width, size.height)
    },
  }
  beforeEach(() => {
    drawn = []
    setLookRenderer(fake)
  })
  afterEach(() => setLookRenderer(undefined))

  /** A root with R1, and a sheet POWER with R2 and C1. */
  function withPower(): Project {
    let p = createProject("t")
    p = step(p, "add_component", { part_id: "resistor", x: 0, y: 0 }).project
    p = step(p, "add_sheet", { name: "POWER" }).project
    p = step(p, "add_component", { part_id: "resistor", sheet: "POWER", x: 0, y: 0 }).project
    p = step(p, "add_component", { part_id: "capacitor", sheet: "POWER", x: 5, y: 0 }).project
    return p
  }
  // As over MCP: no editor, so no sheet shown.
  const look = (p: Project, input: Record<string, unknown>) => executeTool(p, () => p, "look", input, { looks: newLookBudget(), standalone: true })

  it("draws the sheet asked for, where it drew only the root before", async () => {
    const p = withPower()
    const root = await look(p, { target: "schematic" })
    expect(root.result).toContain("This is the sheet / of 2")
    const power = await look(p, { target: "schematic", sheet: "POWER" })
    expect(power.isError, power.result).toBe(false)
    expect(power.result).toContain("This is the sheet /POWER/ of 2")
    expect(power.result).toContain("pass sheet to look at another")
    expect(drawn).toHaveLength(2)
    expect(drawn[1]).not.toBe(drawn[0])
  })

  it("draws the sheet the parts named in refs are on when no sheet is given", async () => {
    const out = await look(withPower(), { target: "schematic", refs: ["C1"] })
    expect(out.isError, out.result).toBe(false)
    expect(out.result).toContain("This is the sheet /POWER/ of 2")
    expect(out.result).not.toContain("Not shown")
  })

  it("refuses a sheet that isn't there without spending a picture", async () => {
    const p = withPower()
    const budget = newLookBudget()
    const out = await executeTool(p, () => p, "look", { target: "schematic", sheet: "MOTOR" }, { looks: budget, standalone: true })
    expect(out.isError).toBe(true)
    expect(out.result).toMatch(/No sheet MOTOR.*\/POWER\//)
    expect(budget.used).toBe(0)
    const flat = createProject("flat")
    expect((await executeTool(flat, () => flat, "look", { target: "schematic", sheet: "POWER" }, { looks: newLookBudget(), standalone: true })).result).toContain("has one sheet")
  })
})

describe("pcb_draw", () => {
  const board = () => createProject("b")

  it("draws a cathode band, a filled pin-1 dot and an outline on the silkscreen, each with its id", () => {
    const out = step(board(), "pcb_draw", {
      shapes: [
        { type: "line", points: [{ x: 1, y: 0 }, { x: 1, y: 2 }], width: 0.3 },
        { type: "circle", x: -3, y: 1, r: 0.3, fill: true },
        { type: "polygon", points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }], layer: "B.SilkS" },
        { type: "line", points: [{ x: 10, y: 10 }, { x: 12, y: 10 }, { x: 12, y: 12 }], layer: "F.Fab" },
      ],
    })
    const g = out.project.graphics!
    expect(g.map((x) => [x.type, x.layer, x.width, !!x.fill])).toEqual([
      ["line", "F.SilkS", 0.3, false],
      ["circle", "F.SilkS", 0.15, true],
      ["polygon", "B.SilkS", 0.15, false],
      ["line", "F.Fab", 0.1, false],
      ["line", "F.Fab", 0.1, false],
    ])
    for (const x of g) expect(out.result).toContain(`${x.id}: ${x.type}`)
  })

  it("draws nothing on copper, the board's edge, the mask or paste, and nothing it can't make", () => {
    const p = board()
    expect(refused(p, "pcb_draw", { shapes: [{ type: "line", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], layer: "F.Cu" }] })).toContain("draw_trace")
    expect(refused(p, "pcb_draw", { shapes: [{ type: "circle", x: 0, y: 0, r: 2, layer: "Edge.Cuts" }] })).toContain("set_board")
    expect(refused(p, "pcb_draw", { shapes: [{ type: "rect", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], layer: "F.Mask" }] })).toContain("not a layer to draw on")
    expect(refused(p, "pcb_draw", { shapes: [{ type: "arc", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }] }] })).toContain("don't lie on a line")
    expect(refused(p, "pcb_draw", { shapes: [{ type: "circle", x: 0, y: 0, r: 0 }] })).toContain("radius")
    expect(refused(p, "pcb_draw", { shapes: [{ type: "rect", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }], list: true })).toContain("one of")
  })

  it("takes the call's layer, width and fill for shapes that give none, and fills only closed shapes", () => {
    const out = step(board(), "pcb_draw", {
      layer: "F.Fab",
      width: 0.2,
      fill: true,
      shapes: [{ type: "line", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }, { type: "circle", x: 3, y: 0, r: 1 }, { type: "rect", points: [{ x: 5, y: 0 }, { x: 6, y: 1 }], layer: "B.SilkS", fill: false }],
    })
    expect(out.project.graphics!.map((g) => [g.type, g.layer, g.width, !!g.fill])).toEqual([
      ["line", "F.Fab", 0.2, false],
      ["circle", "F.Fab", 0.2, true],
      ["rect", "B.SilkS", 0.2, false],
    ])
    expect(out.project.graphics![0]).not.toHaveProperty("fill")
  })

  it("lists, changes, moves and removes the board's drawings by id", () => {
    let p = step(board(), "pcb_draw", { shapes: [{ type: "rect", points: [{ x: 0, y: 0 }, { x: 2, y: 1 }] }, { type: "circle", x: 5, y: 5, r: 1, layer: "F.Fab" }] }).project
    const [rect, circle] = p.graphics!
    expect(step(p, "pcb_draw", { list: true, layer: "F.Fab" }).result).toMatch(new RegExp(`\\(1\\):\\n${circle.id}: circle centre \\(5, 5\\)`))
    p = step(p, "pcb_draw", { ids: [rect.id], move_by: { x: 1, y: 1 }, width: 0.2, fill: true }).project
    expect(p.graphics![0]).toMatchObject({ a: { x: 1, y: 1 }, b: { x: 3, y: 2 }, width: 0.2, fill: true })
    p = step(p, "pcb_draw", { ids: [rect.id], layer: "B.SilkS" }).project
    expect(p.graphics![0].layer).toBe("B.SilkS")
    expect(refused(p, "pcb_draw", { ids: [rect.id], layer: "B.Cu" })).toContain("not a layer to draw on")
    expect(refused(p, "pcb_draw", { ids: ["nope"], remove: true })).toContain("No board drawing nope")
    p = step(p, "pcb_draw", { ids: [rect.id, circle.id], remove: true }).project
    expect(p.graphics).toBeUndefined()
  })

  it("leaves a copper drawing a board brought in has alone", () => {
    const p: Project = { ...board(), graphics: [{ id: "g1", type: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, layer: "F.Cu", width: 0.25 }] }
    expect(refused(p, "pcb_draw", { ids: ["g1"], remove: true })).toContain("g1 is on F.Cu")
  })
})

describe("mounting holes at the user's places", () => {
  const holes = () =>
    step(createProject("h"), "create_part", { name: "Mounting hole M3", description: "Bare 3.2 mm hole", category: "Electromechanical", land: { pads: [{ x: 0, y: 0, drill: 3.2, plated: false }] } })

  it("makes a part of bare holes with no pins, named H, with no supplier lookup and no doubt about a pinout", async () => {
    const lookups: string[] = []
    const p0 = createProject("h")
    const input = { name: "Mounting hole M3", description: "Bare 3.2 mm hole", category: "Electromechanical", land: { pads: [{ x: 0, y: 0, drill: 3.2, plated: false }] } }
    const parts = new Proxy({}, { get: (_t, key) => () => (lookups.push(String(key)), Promise.reject(new Error("no lookup expected"))) }) as never
    const out = await executeTool(p0, () => p0, "create_part", input, { parts })
    expect(out.isError, out.result).toBe(false)
    expect(lookups).toEqual([])
    const part = out.project.parts![0]
    expect(part).toMatchObject({ refPrefix: "H", pins: [] })
    expect(out.result).toContain("1 bare hole(s), 3.2 mm across")
    expect(out.result).not.toContain("UNVERIFIED")
  })

  it("places four NPTH holes where asked, drilled as unplated, out of the BOM and the position file", () => {
    let p = holes().project
    const id = p.parts![0].id
    p = step(p, "set_board", { width: 64, height: 40 }).project
    for (let i = 0; i < 4; i++) {
      const added = step(p, "add_component", { part_id: id })
      expect(added.result).toContain("bare holes with no pins, out of the BOM and the position file")
      p = added.project
    }
    expect(p.components.map((c) => c.ref)).toEqual(["H1", "H2", "H3", "H4"])
    const at = [
      [-28, -16],
      [28, -16],
      [-28, 16],
      [28, 16],
    ]
    p = step(p, "place_parts", { placements: p.components.map((c, i) => ({ ref: c.ref, x: at[i][0], y: at[i][1], lock: true })) }).project
    expect(p.components.map((c) => [c.pcb.x, c.pcb.y, c.flags])).toEqual(at.map(([x, y]) => [x, y, { excludeFromBom: true, excludeFromPos: true }]))
    expect(bomCsv(p).split("\n").filter((l) => l && !l.startsWith("TOTAL COMPONENT COST") && !l.startsWith("COMPONENT COST PER BOARD"))).toHaveLength(1)
    expect(pnpCsv(p)).not.toContain("H1")
    expect(npthHoles(p).map((h) => [h.x, h.y, h.diameter])).toEqual(at.map(([x, y]) => [x, y, 3.2]))
  })

  it("is not flagged as unverified, nor offered to a supplier check", () => {
    let p = holes().project
    p = step(p, "add_component", { part_id: p.parts![0].id }).project
    expect(needsCheck(p.parts![0])).toBe(false)
    expect(partFindings(p)).toEqual([])
  })

  it("still refuses a land of plated pads with no numbers", () => {
    expect(refused(createProject("h"), "create_part", { name: "Odd", description: "x", category: "Electromechanical", land: { pads: [{ x: 0, y: 0, d: 2, drill: 1 }] } })).toContain("no numbered pad")
  })
})
