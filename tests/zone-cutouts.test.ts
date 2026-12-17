import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { zoneText } from "../src/export/kicadZones"
import { computeConnectivity } from "../src/model/connectivity"
import { pcbPads } from "../src/model/instances"
import { pourNet } from "../src/model/planeOps"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import { flattenPath, type ShapePath } from "../src/model/shapes"
import type { Project, Vec2, Zone } from "../src/model/types"
import { addZoneCutout, holeArea, removeZoneHoles, zoneHoles } from "../src/model/zoneCutouts"
import { deleteZoneCorner, insertZoneCorner, moveZoneHole, setZoneCorner, zoneCorners } from "../src/model/zoneOps"
import { isWholeBoardPour, needsZoneEngine } from "../src/model/zones"
import { analyze, filled, rectangle, twoResistors, withZone } from "./zones-fixtures"

const gndPad = (p: Project, i: number) => pcbPads(p.components[i]).find((x) => x.pin === "2")!

/** The GND pads joined by copper: no GND connection left in the ratsnest. */
function gndJoined(p: Project): boolean {
  const gnd = computeConnectivity(p).nets.find((n) => n.name === "GND")!
  return !analyze(p).ratsnest.some((r) => r.netId === gnd.id)
}

const cut = (p: Project, id: string, pts: Vec2[]) => {
  const r = addZoneCutout(p, id, pts)
  if ("error" in r) throw new Error(r.error)
  return r
}

const zoneOf = (p: Project, id = "z1"): Zone => p.zones.find((z) => z.id === id)!
const square = (c: Vec2, h: number) => rectangle(c.x - h, c.y - h, c.x + h, c.y + h)
const ringPoints = (path: ShapePath) => flattenPath(path)

describe("zone cutouts: a hole in a polygon zone", () => {
  it("adds a hole inside the zone as drawn, which the pour leaves empty", () => {
    const p = withZone(twoResistors(), rectangle(-15, -12, 15, 3), { net: "GND" })
    const r = cut(p, "z1", rectangle(-3, -9, 3, -5))
    expect(r.ring).toBe(1)
    expect(r.zone.outline).toHaveLength(2)
    expect(ringPoints(r.zone.outline![1])).toHaveLength(4)
    const f = analyze(r.project).zoneFills.find((x) => x.zoneId === "z1")!
    expect(filled(f, { x: 0, y: -7 })).toBe(false)
    expect(filled(f, { x: 8, y: -7 })).toBe(true)
  })

  it("a pad inside the hole is not joined by the pour", () => {
    const p = withZone(twoResistors(), rectangle(-15, -12, 15, 4), { net: "GND" })
    expect(gndJoined(p)).toBe(true)
    const pad = gndPad(p, 1)
    const r = cut(p, "z1", square(pad, 2))
    expect(gndJoined(r.project)).toBe(false)
  })

  it("bites into the outline when drawn across its edge, joins holes it overlaps, and refuses what would leave no zone or two", () => {
    const p = withZone(twoResistors(), rectangle(-15, -12, 15, 3), { net: "GND" })
    // Across the bottom edge: a notch, no hole.
    const notch = cut(p, "z1", rectangle(-2, -14, 2, -9))
    expect(notch.ring).toBeNull()
    expect(notch.zone.outline).toHaveLength(1)
    expect(ringPoints(notch.zone.outline![0]).length).toBeGreaterThan(4)
    // Two overlapping holes become one.
    const one = cut(p, "z1", rectangle(-6, -9, -2, -5))
    const two = cut(one.project, "z1", rectangle(-4, -8, 0, -6))
    expect(two.zone.outline).toHaveLength(2)
    expect(holeArea(two.zone, 1)).toBeCloseTo(16 + 4, 3)
    expect(addZoneCutout(p, "z1", rectangle(-20, -20, 20, 20))).toEqual({ error: expect.stringMatching(/whole zone/) })
    expect(addZoneCutout(p, "z1", rectangle(-1, -14, 1, 5))).toEqual({ error: expect.stringMatching(/in two/) })
    expect(addZoneCutout(p, "z1", rectangle(16, 0, 18, 2))).toEqual({ error: expect.stringMatching(/outside the zone/) })
  })
})

describe("zone cutouts: a whole-board pour", () => {
  it("keeps the pour the board's, with holes of its own the fill leaves empty", () => {
    const p = pourNet(twoResistors(), "GND", "top")
    const id = p.zones[0].id
    expect(needsZoneEngine(p)).toBe(false)
    const pad = gndPad(p, 1)
    const r = cut(p, id, square(pad, 2))
    expect(r.zone.cutouts).toHaveLength(1)
    expect(r.zone.outline).toBeUndefined()
    expect(isWholeBoardPour(r.zone)).toBe(true)
    expect(needsZoneEngine(r.project)).toBe(true)
    const f = analyze(r.project).zoneFills.find((x) => x.zoneId === id)!
    expect(filled(f, { x: pad.x + 1.8, y: pad.y })).toBe(false)
    expect(filled(f, { x: 0, y: -10 })).toBe(true)
    expect(gndJoined(p)).toBe(true)
    expect(gndJoined(r.project)).toBe(false)
  })

  it("clips a cutout to the board, joins overlapping ones, and refuses one off the board", () => {
    const p = pourNet(twoResistors(), "GND", "top")
    const id = p.zones[0].id
    // The board is 40 by 30 round the origin: a cutout over the right edge keeps to the board.
    const edge = cut(p, id, rectangle(18, -2, 25, 2))
    const pts = ringPoints(edge.zone.cutouts![0])
    expect(Math.max(...pts.map((q) => q.x))).toBeCloseTo(20, 3)
    const joined = cut(edge.project, id, rectangle(15, -1, 19, 1))
    expect(joined.zone.cutouts).toHaveLength(1)
    expect(addZoneCutout(p, id, rectangle(30, 30, 35, 35))).toEqual({ error: expect.stringMatching(/off the board/) })
  })

  it("takes a hole out by ring and leaves no empty list", () => {
    const p = pourNet(twoResistors(), "GND", "top")
    const id = p.zones[0].id
    const a = cut(p, id, rectangle(-15, -10, -12, -7)).project
    const b = cut(a, id, rectangle(12, -10, 15, -7)).project
    expect(zoneHoles(zoneOf(b, id))).toHaveLength(2)
    const one = removeZoneHoles(b, id, [1])
    expect(zoneHoles(zoneOf(one, id))).toHaveLength(1)
    expect(ringPoints(zoneOf(one, id).cutouts![0])[0].x).toBeCloseTo(12, 6)
    const none = removeZoneHoles(one, id, [1])
    expect("cutouts" in zoneOf(none, id)).toBe(false)
    expect(removeZoneHoles(none, id, [1])).toBe(none)
  })
})

describe("zone cutouts: editing a hole", () => {
  const base = () => cut(withZone(twoResistors(), rectangle(-15, -12, 15, 3), { net: "GND" }), "z1", rectangle(-3, -9, 3, -5)).zone
  const wholeBoard = () => {
    const p = pourNet(twoResistors(), "GND", "top")
    return cut(p, p.zones[0].id, rectangle(-3, -9, 3, -5)).zone
  }

  for (const [name, make] of [
    ["a polygon zone", base],
    ["a whole-board pour", wholeBoard],
  ] as const) {
    it(`moves, adds and removes a hole's corners, and moves the hole, in ${name}`, () => {
      const z = make()
      const corners = zoneCorners(z, 1)
      expect(corners).toHaveLength(4)
      expect(corners.every((c) => c.ring === 1)).toBe(true)
      const moved = setZoneCorner(z, 1, 0, { x: -4, y: -10 })
      expect(zoneCorners(moved, 1)[0].at).toEqual({ x: -4, y: -10 })
      // The outline is untouched by a hole's edit.
      expect(zoneCorners(moved, 0)).toEqual(zoneCorners(z, 0))
      const more = insertZoneCorner(z, 1, 1, { x: 0, y: -10 })
      expect(zoneCorners(more, 1)).toHaveLength(5)
      const less = deleteZoneCorner(more, 1, 1)
      expect(zoneCorners(less, 1)).toHaveLength(4)
      // A triangle keeps its three corners.
      const tri = deleteZoneCorner(less, 1, 0)
      expect(zoneCorners(deleteZoneCorner(tri, 1, 0), 1)).toHaveLength(3)
      const shifted = moveZoneHole(z, 1, 2, 1)
      expect(zoneCorners(shifted, 1)[0].at.x).toBeCloseTo(zoneCorners(z, 1)[0].at.x + 2, 6)
      expect(zoneCorners(shifted, 0)).toEqual(zoneCorners(z, 0))
    })
  }
})

describe("zone cutouts: saved and written out", () => {
  it("a whole-board pour's cutouts survive the project file", () => {
    const p = pourNet(twoResistors(), "GND", "top")
    const id = p.zones[0].id
    const r = cut(p, id, rectangle(-3, -9, 3, -5)).project
    const read = parseProjectFile(serializeProject(r), r)
    expect(zoneOf(read, id).cutouts).toEqual(zoneOf(r, id).cutouts)
    expect(zoneOf(read, id).outline).toBeUndefined()
  })

  it("the KiCad file has the holes as the zone's polygons after the first", () => {
    const p = pourNet(twoResistors(), "GND", "top")
    const id = p.zones[0].id
    const r = cut(p, id, rectangle(-3, -9, 3, -5)).project
    const box = [{ closed: true, segs: rectangle(-20, -15, 20, 15).map((a, i, all) => ({ kind: "line" as const, a, b: all[(i + 1) % 4] })) }]
    const text = zoneText(r, zoneOf(r, id), [], () => 1, box)
    expect(text.match(/\(polygon /g)).toHaveLength(2)
    const poly = withZone(twoResistors(), rectangle(-15, -12, 15, 3), { net: "GND" })
    const holed = cut(poly, "z1", rectangle(-3, -9, 3, -5)).project
    expect(zoneText(holed, zoneOf(holed), [], () => 1, box).match(/\(polygon /g)).toHaveLength(2)
  })
})

describe("zone cutouts: Sakura's set_pour", () => {
  it("cuts a hole out of a whole-board pour by net and layer, and out of a zone by id, and takes them out again", () => {
    const p = pourNet(twoResistors(), "GND", "top")
    const id = p.zones[0].id
    const a = runTool(p, "set_pour", { net: "GND", layer: "top", cutout: [-3, -9, 3, -9, 3, -5, -3, -5] })
    expect(a.isError).toBe(false)
    expect(a.result).toMatch(/cutout 1 of 1/)
    expect(zoneOf(a.project, id).cutouts).toHaveLength(1)
    const b = runTool(a.project, "set_pour", { id, layer: "top", cutout: [10, -9, 14, -9, 14, -5] })
    expect(zoneHoles(zoneOf(b.project, id))).toHaveLength(2)
    expect(runTool(b.project, "set_pour", { id, layer: "top", cutout: [30, 30, 35, 30, 35, 35] }).result).toMatch(/off the board/)
    const c = runTool(b.project, "set_pour", { id, layer: "top", remove_cutouts: true })
    expect(c.result).toMatch(/Removed 2 cutout/)
    expect(zoneHoles(zoneOf(c.project, id))).toHaveLength(0)
    expect(runTool(p, "set_pour", { net: "GND", layer: "bottom", cutout: [0, 0, 1, 0, 1, 1] }).isError).toBe(true)
  })
})
