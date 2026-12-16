import type { Vec2 } from "../types"

// The plane geometry of pushing copper aside (push and shove routing). Everything copper is, for this, a convex core (a point, a segment's two
// ends, a pad's corners) grown by a radius; the room another piece of copper must keep from it is that grown by the clearance and its own half
// width. That room is drawn as a convex hull with edges at multiples of 45° (the core's own edges besides), so a track walked round it keeps to
// the angles a board is routed at. A hull holds the round shape it stands for, so a track outside it is clear.

export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y })
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y })
export const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k })
export const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y
export const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x
export const len = (a: Vec2) => Math.hypot(a.x, a.y)
export const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y)
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
export const unit = (a: Vec2): Vec2 => {
  const l = len(a)
  return l > 0 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 }
}

/** Points closer than this are one point (the model keeps coordinates to 1e-4 mm). */
export const SAME = 1e-5
/** How far inside a hull's edge a track must go before it counts as inside: a track laid along an edge is outside. */
const INSIDE = 1e-6

/** The convex hull of points, counter-clockwise (y up), with no three in a line. One point or two (a segment) come back as they are. */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  const uniq: Vec2[] = []
  for (const p of pts) if (!uniq.length || dist(uniq[uniq.length - 1], p) > SAME) uniq.push(p)
  if (uniq.length < 3) return uniq
  const turn = (o: Vec2, a: Vec2, b: Vec2) => cross(sub(a, o), sub(b, o))
  const lower: Vec2[] = []
  for (const p of uniq) {
    while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-12) lower.pop()
    lower.push(p)
  }
  const upper: Vec2[] = []
  for (let i = uniq.length - 1; i >= 0; i--) {
    const p = uniq[i]
    while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-12) upper.pop()
    upper.push(p)
  }
  lower.pop()
  upper.pop()
  return [...lower, ...upper]
}

/** 1 / cos(22.5°): how far an octagon's corners are from its centre, for edges at a distance of one. */
const OCTAGON_CORNER = 1 / Math.cos(Math.PI / 8)

/** The octagon round a circle of radius `r` at the origin, edges level, upright and at 45°, counter-clockwise. */
function octagon(r: number): Vec2[] {
  const out: Vec2[] = []
  for (let k = 0; k < 8; k++) {
    const a = Math.PI / 8 + (k * Math.PI) / 4
    out.push({ x: r * OCTAGON_CORNER * Math.cos(a), y: r * OCTAGON_CORNER * Math.sin(a) })
  }
  return out
}

/**
 * The room round a core grown by `r`: the core's convex hull with an octagon swept round it (their Minkowski sum), counter-clockwise. It holds
 * every point within `r` of the core; its edges are the core's own and those at multiples of 45°, so a level, upright or 45° track's is an
 * octagon whose long sides run along it at `r`.
 */
export function grownHull(core: readonly Vec2[], r: number): Vec2[] {
  const oct = octagon(Math.max(r, SAME))
  const pts: Vec2[] = []
  for (const c of core.length ? core : [{ x: 0, y: 0 }]) for (const o of oct) pts.push(add(c, o))
  return convexHull(pts)
}

/** Whether `p` is inside the convex hull `poly` (counter-clockwise) by more than `margin`. */
export function insideConvex(p: Vec2, poly: readonly Vec2[], margin = INSIDE): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]
    const e = sub(b, a)
    const l = len(e)
    if (l < 1e-12) continue
    if (cross(e, sub(p, a)) / l <= margin) return false
  }
  return true
}

/**
 * Where the segment from `a` to `b` runs inside the convex hull `poly` (counter-clockwise), by more than `INSIDE` (Cyrus–Beck): the part of it
 * from `t0` to `t1` (fractions of the way along), and the hull's edges it goes in and comes out through. Null when it does not go in.
 */
function clipConvex(a: Vec2, b: Vec2, poly: readonly Vec2[]): { t0: number; t1: number; in: number; out: number } | null {
  let t0 = 0
  let t1 = 1
  let ein = -1
  let eout = -1
  const d = sub(b, a)
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % poly.length]
    const e = sub(q, p)
    const l = len(e)
    if (l < 1e-12) continue
    // Inside this edge's half plane: cross(e, x - p) / l > INSIDE.
    const num = cross(e, sub(a, p)) / l - INSIDE
    const den = cross(e, d) / l
    if (Math.abs(den) < 1e-15) {
      if (num <= 0) return null
      continue
    }
    const t = -num / den
    if (den > 0) {
      if (t > t0) {
        t0 = t
        ein = i
      }
    } else if (t < t1) {
      t1 = t
      eout = i
    }
    if (t0 >= t1) return null
  }
  if (t1 - t0 < 1e-9) return null
  return { t0, t1, in: ein, out: eout }
}

/** Whether a polyline goes inside the convex hull `poly`. */
export function polylineEnters(points: readonly Vec2[], poly: readonly Vec2[]): boolean {
  for (let k = 0; k + 1 < points.length; k++) if (clipConvex(points[k], points[k + 1], poly)) return true
  return false
}

/**
 * The polyline walked round the convex hull `poly`, the way round `ccw` says: from where it first goes in to where it last comes out it follows the
 * hull's edge. The polyline itself when it does not go in; null when one of its ends is inside (there is no way round to it).
 */
export function walkRound(points: readonly Vec2[], poly: readonly Vec2[], ccw: boolean): Vec2[] | null {
  if (points.length < 2 || poly.length < 3) return [...points]
  let first: { k: number; t: number; edge: number } | null = null
  let last: { k: number; t: number; edge: number } | null = null
  for (let k = 0; k + 1 < points.length; k++) {
    const c = clipConvex(points[k], points[k + 1], poly)
    if (!c) continue
    if (!first) first = { k, t: c.t0, edge: c.in }
    last = { k, t: c.t1, edge: c.out }
  }
  if (!first || !last) return [...points]
  // An end inside: the walk has nowhere to start or end.
  if (first.edge < 0 || last.edge < 0) return null
  const enter = lerp(points[first.k], points[first.k + 1], first.t)
  const exit = lerp(points[last.k], points[last.k + 1], last.t)
  const n = poly.length
  const path: Vec2[] = []
  if (ccw) {
    // Counter-clockwise from a point on edge i (from poly[i] to poly[i + 1]): poly[i + 1], ..., up to the exit edge's start.
    if (first.edge === last.edge && dot(sub(exit, enter), sub(poly[(first.edge + 1) % n], poly[first.edge])) >= 0) {
      // In and out through the same edge, the exit ahead of the entry: straight along it.
    } else {
      let i = (first.edge + 1) % n
      for (let guard = 0; guard <= n; guard++) {
        path.push(poly[i])
        if (i === last.edge) break
        i = (i + 1) % n
      }
    }
  } else if (first.edge === last.edge && dot(sub(exit, enter), sub(poly[first.edge], poly[(first.edge + 1) % n])) >= 0) {
    // Clockwise along the same edge.
  } else {
    let i = first.edge
    for (let guard = 0; guard <= n; guard++) {
      path.push(poly[i])
      const next = (i - 1 + n) % n
      if (i === (last.edge + 1) % n) break
      i = next
    }
  }
  return [...points.slice(0, first.k + 1), enter, ...path, exit, ...points.slice(last.k + 1)]
}

/** Whether `p` is inside the polygon `ring` (even-odd). */
export function pointInRing(p: Vec2, ring: readonly Vec2[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]
    const b = ring[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** Whether two segments cross (touching ends excepted), by more than `eps`. */
function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2, eps = 1e-9): boolean {
  const d1 = cross(sub(b, a), sub(c, a))
  const d2 = cross(sub(b, a), sub(d, a))
  const d3 = cross(sub(d, c), sub(a, c))
  const d4 = cross(sub(d, c), sub(b, c))
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
}

/** Whether a polyline crosses itself (segments that are not neighbours). */
export function selfCrossing(points: readonly Vec2[]): boolean {
  for (let i = 0; i + 1 < points.length; i++) {
    for (let j = i + 2; j + 1 < points.length; j++) {
      if (segmentsCross(points[i], points[i + 1], points[j], points[j + 1])) return true
    }
  }
  return false
}

/** How long a polyline is. */
export function pathLength(points: readonly Vec2[]): number {
  let s = 0
  for (let i = 0; i + 1 < points.length; i++) s += dist(points[i], points[i + 1])
  return s
}

/** The polyline without repeated points, points in line with their neighbours, and turns back on itself. */
export function tidyPath(points: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = []
  for (const p of points) {
    if (out.length && dist(out[out.length - 1], p) <= SAME) continue
    out.push(p)
    // A point in line with the two either side of it goes (whether the line runs on or doubles back), as long as it is not an end.
    while (out.length >= 3) {
      const a = out[out.length - 3]
      const b = out[out.length - 2]
      const c = out[out.length - 1]
      const ab = sub(b, a)
      const bc = sub(c, b)
      const l = len(ab) * len(bc)
      if (l < 1e-18 || Math.abs(cross(ab, bc)) / l > 1e-7) break
      out.splice(out.length - 2, 1)
      if (out.length >= 2 && dist(out[out.length - 2], out[out.length - 1]) <= SAME) out.pop()
    }
  }
  return out
}

/** The point of a polyline `s` of the way along it (by length), and the index of the segment it is on. */
export function pointAlong(points: readonly Vec2[], s: number): { at: Vec2; seg: number } {
  let left = s
  for (let i = 0; i + 1 < points.length; i++) {
    const l = dist(points[i], points[i + 1])
    if (left <= l || i + 2 === points.length) return { at: l > 0 ? lerp(points[i], points[i + 1], Math.max(0, Math.min(1, left / l))) : points[i], seg: i }
    left -= l
  }
  return { at: points[0], seg: 0 }
}

/** The first `s` of a polyline (by length). */
export function prefix(points: readonly Vec2[], s: number): Vec2[] {
  if (points.length < 2) return [...points]
  const { at, seg } = pointAlong(points, s)
  return [...points.slice(0, seg + 1), at]
}

/** The closest point of the convex core (a point, a segment or a polygon, counter-clockwise) to `p`; `p` itself when it is inside. */
export function closestOnCore(core: readonly Vec2[], p: Vec2): Vec2 {
  if (core.length === 1) return core[0]
  if (core.length >= 3 && insideConvex(p, core, 0)) return p
  let best = core[0]
  let bestD = Infinity
  const n = core.length === 2 ? 1 : core.length
  for (let i = 0; i < n; i++) {
    const a = core[i]
    const b = core[(i + 1) % core.length]
    const ab = sub(b, a)
    const l2 = dot(ab, ab)
    const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0
    const q = lerp(a, b, t)
    const d = dist(p, q)
    if (d < bestD) {
      bestD = d
      best = q
    }
  }
  return best
}

/** The angle a polyline turns through at corner `i` (0 straight on, π back on itself). */
export function turnAt(a: Vec2, b: Vec2, c: Vec2): number {
  const u = unit(sub(b, a))
  const v = unit(sub(c, b))
  return Math.acos(Math.max(-1, Math.min(1, dot(u, v))))
}

/**
 * The ways from `a` to `b` a track is drawn at 45°: straight when that is level, upright or diagonal, else a straight leg and a diagonal one
 * either way round (the diagonal first, or last).
 */
export function elbows(a: Vec2, b: Vec2): Vec2[][] {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const adx = Math.abs(dx)
  const ady = Math.abs(dy)
  if (adx < SAME || ady < SAME || Math.abs(adx - ady) < SAME) return [[a, b]]
  const diag = Math.min(adx, ady)
  const dv = { x: Math.sign(dx) * diag, y: Math.sign(dy) * diag }
  return [
    [a, sub(b, dv), b],
    [a, add(a, dv), b],
  ]
}
