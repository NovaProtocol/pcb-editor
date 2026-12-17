import { describe, expect, it } from "vitest"
import { arcPolyline } from "../src/model/arcTracks"
import { cornerSize, meanderAdded, meanderShape, mostLegs, placeMeander, solveMeander, type MeanderPiece, type MeanderStyle } from "../src/model/meander"
import type { Vec2 } from "../src/model/types"

// #433: the shape of a length tuning pattern. What it adds is exact, it never crosses itself, its legs keep their spacing, and it stays inside its span and
// amplitude.

const STYLES: MeanderStyle[] = [
  { amplitude: 1, spacing: 0.6, corner: "round", sides: "both" },
  { amplitude: 1, spacing: 0.6, corner: "chamfer", sides: "both" },
  { amplitude: 1.5, spacing: 0.75, corner: "round", sides: "one" },
  { amplitude: 1.5, spacing: 0.75, corner: "chamfer", sides: "one" },
]

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y)

/** The pattern's centre line as one polyline, arcs flattened finely. */
function path(pieces: MeanderPiece[]): Vec2[] {
  const out: Vec2[] = []
  for (const p of pieces) {
    const pts = p.kind === "arc" ? arcPolyline(p.points, 1e-4) : p.points
    for (const q of pts) if (!out.length || dist(out[out.length - 1], q) > 1e-9) out.push(q)
  }
  return out
}

/** The length of the pieces as they are drawn: lines by their points, arcs by their circle. */
const length = (pieces: MeanderPiece[]) => {
  let s = 0
  for (const p of pieces) {
    if (p.kind === "line") for (let i = 1; i < p.points.length; i++) s += dist(p.points[i], p.points[i - 1])
    else {
      const f = arcPolyline(p.points, 1e-7)
      for (let i = 1; i < f.length; i++) s += dist(f[i], f[i - 1])
    }
  }
  return s
}

function segDist(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  const pd = (p: Vec2, s: Vec2, e: Vec2) => {
    const dx = e.x - s.x
    const dy = e.y - s.y
    const l2 = dx * dx + dy * dy
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - s.x) * dx + (p.y - s.y) * dy) / l2)) : 0
    return Math.hypot(s.x + dx * t - p.x, s.y + dy * t - p.y)
  }
  const cross = (o: Vec2, p: Vec2, q: Vec2) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x)
  const d1 = cross(c, d, a)
  const d2 = cross(c, d, b)
  const d3 = cross(a, b, c)
  const d4 = cross(a, b, d)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0
  return Math.min(pd(a, c, d), pd(b, c, d), pd(c, a, b), pd(d, a, b))
}

/** The least distance between two pieces of the centre line more than `along` mm apart along it: where the pattern comes back near itself. */
function closestReturn(pts: Vec2[], along: number): number {
  const at: number[] = [0]
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + dist(pts[i], pts[i - 1]))
  let best = Infinity
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let j = i + 1; j + 1 < pts.length; j++) {
      if (at[j] - at[i + 1] < along) continue
      best = Math.min(best, segDist(pts[i], pts[i + 1], pts[j], pts[j + 1]))
    }
  }
  return best
}

describe("a meander's shape", () => {
  it.each(STYLES)("adds what its length says, and its length is its pieces' (%o)", (style) => {
    for (const legs of [2, 4, 6]) {
      for (const h of [0.2, 0.6, style.amplitude]) {
        const s = meanderShape(legs, h, style)
        expect(s.length).toBeCloseTo(length(s.pieces), 4)
        expect(s.span).toBeCloseTo(2 * cornerSize(style.spacing, style.corner, h) + (legs - 1) * style.spacing, 9)
        expect(meanderAdded(s)).toBeGreaterThan(0)
      }
    }
  })

  it.each(STYLES)("starts and ends on its base line, stays within its span and amplitude, and never crosses itself (%o)", (style) => {
    const s = meanderShape(6, style.amplitude, style)
    const pts = path(s.pieces)
    expect(pts[0]).toEqual({ x: 0, y: 0 })
    expect(pts[pts.length - 1].x).toBeCloseTo(s.span, 9)
    expect(pts[pts.length - 1].y).toBeCloseTo(0, 9)
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(-1e-9)
      expect(p.x).toBeLessThanOrEqual(s.span + 1e-9)
      expect(Math.abs(p.y)).toBeLessThanOrEqual(style.amplitude + 1e-9)
      if (style.sides === "one") expect(p.y).toBeGreaterThanOrEqual(-1e-9)
    }
    // Parts of the line more than a U-turn apart along it are never nearer than the spacing between legs: no crossing, no touching.
    expect(closestReturn(pts, Math.PI * style.spacing + 2 * style.amplitude)).toBeGreaterThanOrEqual(style.spacing - 1e-6)
  })

  it("rounds a U-turn as one half circle, and cuts a 45 degree one with a flat top half the spacing wide", () => {
    const round = meanderShape(2, 1, { spacing: 0.6, corner: "round", sides: "both" })
    expect(round.pieces.map((p) => p.kind)).toEqual(["arc", "line", "arc", "line", "arc"])
    const top = round.pieces[2]
    expect(top.points[1].x).toBeCloseTo(0.6, 9)
    expect(top.points[1].y).toBeCloseTo(1, 9)
    const cut = meanderShape(2, 1, { spacing: 0.6, corner: "chamfer", sides: "both" })
    expect(cut.pieces).toHaveLength(1)
    const tops = cut.pieces[0].points.filter((p) => Math.abs(p.y - 1) < 1e-9)
    expect(tops).toHaveLength(2)
    expect(dist(tops[0], tops[1])).toBeCloseTo(0.3, 9)
  })

  it("one side: whole bumps only", () => {
    const style = { amplitude: 1, spacing: 0.5, corner: "round" as const, sides: "one" as const }
    expect(mostLegs(2.4, 1, style) % 2).toBe(0)
    expect(mostLegs(0.6, 1, style)).toBe(0)
    expect(mostLegs(0.5 + 0.5, 1, style)).toBe(2)
  })
})

describe("a meander that adds a given length", () => {
  it.each(STYLES)("adds it within a micrometre, with the fewest legs (%o)", (style) => {
    for (const extra of [0.05, 0.3, 1.7, 4.2, 9.9]) {
      const solved = solveMeander(extra, 40, style)!
      expect(solved.reached).toBe(true)
      expect(meanderAdded(solved.shape)).toBeCloseTo(extra, 6)
      expect(solved.shape.amplitude).toBeLessThanOrEqual(style.amplitude + 1e-9)
      expect(solved.shape.span).toBeLessThanOrEqual(40)
      if (solved.shape.legs > 2) {
        // one leg (one bump on one side) fewer would not have done it at the full amplitude
        const fewer = meanderShape(solved.shape.legs - (style.sides === "one" ? 2 : 1), style.amplitude, style)
        expect(meanderAdded(fewer)).toBeLessThan(extra)
      }
    }
  })

  it("is the most that fits when the room cannot hold enough", () => {
    const style = STYLES[0]
    const solved = solveMeander(50, 4, style)!
    expect(solved.reached).toBe(false)
    expect(solved.shape.span).toBeLessThanOrEqual(4)
    expect(solved.shape.amplitude).toBe(style.amplitude)
    expect(solveMeander(50, 0.5, style)).toBeNull()
    expect(solveMeander(0, 10, style)).toBeNull()
  })

  it("is placed along its base line on the side asked, its ends on the line", () => {
    const shape = solveMeander(3, 20, STYLES[0])!.shape
    const dir = { x: Math.SQRT1_2, y: Math.SQRT1_2 }
    const left = placeMeander(shape, { x: 10, y: 5 }, dir, 1)
    const right = placeMeander(shape, { x: 10, y: 5 }, dir, -1)
    const first = left[0].points[0]
    const end = left[left.length - 1].points[left[left.length - 1].points.length - 1]
    expect(first).toEqual({ x: 10, y: 5 })
    expect(end.x).toBeCloseTo(10 + shape.span * Math.SQRT1_2, 9)
    expect(end.y).toBeCloseTo(5 + shape.span * Math.SQRT1_2, 9)
    // The first bend goes to the left of the way along (y up) for side 1, to the right for -1.
    const side = (pieces: MeanderPiece[]) => {
      const p = path(pieces).find((q) => dist(q, first) > 0.2)!
      return Math.sign(dir.x * (p.y - first.y) - dir.y * (p.x - first.x))
    }
    expect(side(left)).toBe(1)
    expect(side(right)).toBe(-1)
    expect(length(left)).toBeCloseTo(shape.length, 4)
  })
})
