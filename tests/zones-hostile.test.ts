import { describe, expect, it } from "vitest"
import { parseProjectFile, PROJECT_FILE_FORMAT, PROJECT_FILE_VERSION } from "../src/model/projectFile"
import { polygonPath } from "../src/model/zones"
import type { BoardGraphic } from "../src/model/types"
import { analyze, filled, twoResistors, withZone } from "./zones-fixtures"

describe("zones that are not what they should be", () => {
  it("a polygon that crosses itself is filled as the area it encloses, with no crash", () => {
    const bow = [{ x: -10, y: -8 }, { x: 10, y: 4 }, { x: 10, y: -8 }, { x: -10, y: 4 }]
    const p = withZone(twoResistors(), [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }], { net: "GND" })
    const crossing = { ...p, zones: p.zones.map((z) => ({ ...z, outline: [polygonPath(bow)] })) }
    const f = analyze(crossing).zoneFills[0]
    expect(f.polygons.length).toBeGreaterThan(0)
  })

  it("a polygon of 20,000 corners fills in seconds, not minutes", () => {
    const n = 20000
    const ring = Array.from({ length: n }, (_, i) => ({ x: Math.round(Math.cos((i / n) * Math.PI * 2) * 12000) / 1000, y: Math.round(Math.sin((i / n) * Math.PI * 2) * 9000) / 1000 - 4 }))
    const start = Date.now()
    const f = analyze(withZone(twoResistors(), ring, { net: "GND" })).zoneFills[0]
    expect(f.polygons.length).toBeGreaterThan(0)
    expect(Date.now() - start).toBeLessThan(20_000)
  })

  // Boards of the board corpus whose X-ray (drawn from these fills) never came out.
  it("a round board, or one with round ends, fills: a corner radius of half a side leaves no rectangle to grow", () => {
    const big = [{ x: -30, y: -30 }, { x: 30, y: -30 }, { x: 30, y: 30 }, { x: -30, y: 30 }]
    for (const board of [{ width: 40, height: 40, cornerRadius: 20 }, { width: 50, height: 30, cornerRadius: 15 }, { width: 30, height: 50, cornerRadius: 15 }]) {
      const f = analyze(withZone(twoResistors({ x: 0, y: 0, ...board }), big, { net: "GND" })).zoneFills[0]
      expect(f.polygons.length, JSON.stringify(board)).toBeGreaterThan(0)
      // Inside the board's own round shape, the edge gap in from it.
      const xs = f.polygons.flatMap((poly) => poly.flatMap((ring) => ring.map((pt) => pt.x)))
      const ys = f.polygons.flatMap((poly) => poly.flatMap((ring) => ring.map((pt) => pt.y)))
      expect(Math.max(...xs)).toBeLessThan(board.width / 2)
      expect(Math.max(...ys)).toBeLessThan(board.height / 2)
      // The corners of the board's box are outside its round ends.
      expect(filled(f, { x: board.width / 2 - 0.6, y: board.height / 2 - 0.6 })).toBe(false)
    }
  })

  it("a copper logo of thousands of little filled squares keeps the pour off it in seconds, as each square would one by one", () => {
    const square = (x: number, y: number, id: string): BoardGraphic => ({ id, type: "polygon", layer: "F.Cu", width: 0, fill: true, pts: [{ x, y }, { x: x + 0.1, y }, { x: x + 0.1, y: y + 0.1 }, { x, y: y + 0.1 }] })
    const logo: BoardGraphic[] = []
    for (let i = 0; i < 80; i++) for (let j = 0; j < 60; j++) logo.push(square(-8 + i * 0.1, 4 + j * 0.1, `g${i}-${j}`))
    const area = [{ x: -19, y: -14 }, { x: 19, y: -14 }, { x: 19, y: 14 }, { x: -19, y: 14 }]
    const start = Date.now()
    const f = analyze({ ...withZone(twoResistors(), area, { net: "GND" }), graphics: logo }).zoneFills[0]
    expect(Date.now() - start).toBeLessThan(20_000)
    // The logo's block (8 x 6 mm, from -8,4 to 0,10) is a hole in the pour, its gap round it; copper on either side of it.
    expect(filled(f, { x: -4, y: 7 })).toBe(false)
    expect(filled(f, { x: -8.1, y: 7 })).toBe(false)
    expect(filled(f, { x: -12, y: 7 })).toBe(true)
    expect(filled(f, { x: 4, y: 7 })).toBe(true)
  })

  it("a zone far off the board, or of no area, fills nothing", () => {
    expect(analyze(withZone(twoResistors(), [{ x: 1e6, y: 1e6 }, { x: 1e6 + 5, y: 1e6 }, { x: 1e6, y: 1e6 + 5 }], { net: "GND" })).zoneFills[0].polygons).toEqual([])
    const p = withZone(twoResistors(), [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], { net: "GND" })
    const flat = { ...p, zones: p.zones.map((z) => ({ ...z, outline: [polygonPath([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }])] })) }
    expect(analyze(flat).zoneFills[0].polygons).toEqual([])
  })

  it("a stored zone with NaN, a missing layer, a ring of two points or the wrong type is repaired or dropped, never thrown", () => {
    const doc = {
      format: PROJECT_FILE_FORMAT,
      version: PROJECT_FILE_VERSION,
      project: {
        name: "x",
        description: "",
        components: [],
        wires: [],
        labels: [],
        zones: [
          { id: "a", net: "GND", layer: "top", ol: [["p", 0, 0, "x", 1, 1, 0]], priority: 1 },
          { id: "b", net: "GND", layer: "top", ol: [["p", 0, 0, 1, 0]], priority: 1 },
          { id: "c", net: 5, layer: "top", ol: [["p", 0, 0, 4, 0, 4, 4]], minWidth: Number.NaN, clearance: "wide", keepout: "yes" },
          null,
          "text",
          { id: "d", layer: "top", ol: "no", priority: 1 },
        ],
      },
    }
    const read = parseProjectFile(JSON.parse(JSON.stringify(doc)), { id: "p" })
    expect(read.zones.map((z) => z.id)).toEqual(["c"])
    expect(read.zones[0]).toEqual({ id: "c", net: "", layer: "top", outline: [polygonPath([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }])] })
    expect(analyze({ ...twoResistors(), zones: read.zones })).toBeTruthy()
  })
})
