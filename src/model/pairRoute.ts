import type { Vec2 } from "./types"

// #436: the geometry of a differential pair routed together. The route tool draws one line, the pair's centreline, with the 45° bends of any route;
// each trace runs beside it, half the pitch (its width and the gap) to one side, the corners mitred so that along a straight or a 45° run, and round
// each bend, the two traces stay exactly the gap apart. Where the pair leaves its pads (or comes to them) the pads are rarely a pitch apart and square
// to the route: each trace jogs from its pad to its side of the centreline at 45°, and the coupled run starts where both have got there. Those jogs are
// the pair's uncoupled length, as KiCad's router has them.

const EPS = 1e-9

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y })
const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y })
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k })
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y
const len = (a: Vec2) => Math.hypot(a.x, a.y)
const unit = (a: Vec2): Vec2 => {
  const l = len(a)
  return l < EPS ? { x: 1, y: 0 } : { x: a.x / l, y: a.y / l }
}
/** The normal to a direction, to its left (y up). */
const left = (d: Vec2): Vec2 => ({ x: -d.y, y: d.x })

/** A polyline without points that repeat the one before. */
function distinct(pts: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = []
  for (const p of pts) if (!out.length || len(sub(p, out[out.length - 1])) > 1e-7) out.push(p)
  return out
}

export const polylineLength = (pts: readonly Vec2[]): number => {
  let s = 0
  for (let i = 1; i < pts.length; i++) s += len(sub(pts[i], pts[i - 1]))
  return s
}

/**
 * The polyline `d` to the left of `pts` (to the right for a negative `d`), its corners mitred: each segment of it is parallel to its own and exactly
 * `|d|` from it, whatever the bend.
 */
export function offsetPolyline(pts: readonly Vec2[], d: number, along?: Vec2): Vec2[] {
  const p = distinct(pts)
  if (p.length < 2) return p.length ? [add(p[0], mul(left(unit(along ?? { x: 1, y: 0 })), d))] : []
  const dirs = p.slice(1).map((q, i) => unit(sub(q, p[i])))
  const out: Vec2[] = [add(p[0], mul(left(dirs[0]), d))]
  for (let i = 1; i < p.length - 1; i++) {
    const a = left(dirs[i - 1])
    const b = left(dirs[i])
    const c = 1 + dot(a, b)
    // A turn straight back has no mitre: the offset point is taken along the first segment's normal.
    out.push(c < 1e-6 ? add(p[i], mul(a, d)) : add(p[i], mul(add(a, b), d / c)))
  }
  out.push(add(p[p.length - 1], mul(left(dirs[dirs.length - 1]), d)))
  return out
}

/** The point `s` along a polyline from its start (its last point past its length). */
function pointAlong(pts: readonly Vec2[], s: number): { at: Vec2; seg: number } {
  let left = s
  for (let i = 1; i < pts.length; i++) {
    const l = len(sub(pts[i], pts[i - 1]))
    if (left <= l) return { at: add(pts[i - 1], mul(unit(sub(pts[i], pts[i - 1])), left)), seg: i - 1 }
    left -= l
  }
  return { at: pts[pts.length - 1], seg: pts.length - 2 }
}

/** The polyline with `a` cut off its start and `b` off its end; null when it is not longer than both. */
export function trimPolyline(pts: readonly Vec2[], a: number, b: number): Vec2[] | null {
  const p = distinct(pts)
  const total = polylineLength(p)
  if (p.length < 2 || total - a - b < 1e-6) return null
  const s = pointAlong(p, a)
  const e = pointAlong(p, total - b)
  return distinct([s.at, ...p.slice(s.seg + 1, e.seg + 1), e.at])
}

/** From `from` to `to` in the frame of a run `d` (its normal `n`): along it, then at 45° across (`diagonalLast`), or across first. */
function jog(from: Vec2, to: Vec2, d: Vec2, diagonalLast: boolean): Vec2[] {
  const n = left(d)
  const delta = sub(to, from)
  const along = dot(delta, d)
  const across = Math.abs(dot(delta, n))
  const straight = along - across
  if (across < 1e-7 || straight < 1e-7) return distinct([from, to])
  return diagonalLast ? distinct([from, add(from, mul(d, straight)), to]) : distinct([from, sub(to, mul(d, straight)), to])
}

/** The two pads a pair starts or ends on: its positive net's and its negative net's. */
export interface PairPads {
  p: Vec2
  n: Vec2
}

export interface PairPaths {
  /** The positive trace and the negative trace, pad to pad (or to where the centreline stops). */
  p: Vec2[]
  n: Vec2[]
  /** Which side of the centreline the positive trace is on: 1 to its left, -1 to its right. */
  side: 1 | -1
  /** The length of the centreline the two run coupled along. */
  coupled: number
  /** The end pads are on the other sides of the centreline from the ones the pair has: the two traces would cross to reach them. */
  swapped: boolean
}

/**
 * The pair's two traces along `center` (the centreline from where it leaves its pads to where it ends, its first point the start pads' midpoint),
 * `pitch` apart (the width and the gap), from the `start` pads and to the `end` ones where given. The positive trace takes the side its start pad
 * is on, or `side` with no start pads.
 */
export function pairPaths(center: readonly Vec2[], pitch: number, opts: { start?: PairPads | null; end?: PairPads | null; side?: 1 | -1 } = {}): PairPaths {
  const c = distinct(center)
  const half = pitch / 2
  const first = c.length > 1 ? unit(sub(c[1], c[0])) : { x: 1, y: 0 }
  const last = c.length > 1 ? unit(sub(c[c.length - 1], c[c.length - 2])) : first
  const { start, end } = opts
  let side: 1 | -1 = opts.side ?? 1
  if (start) {
    const b = dot(sub(start.p, c[0]), left(first))
    if (Math.abs(b) > 1e-6) side = b > 0 ? 1 : -1
  }
  // How far along the centreline each trace has to go to reach its side at 45°.
  const reach = (pads: PairPads, at: Vec2, d: Vec2, sign: 1 | -1) =>
    Math.max(
      0,
      ...([
        [pads.p, side],
        [pads.n, -side],
      ] as const).map(([pad, s]) => sign * dot(sub(pad, at), d) + Math.abs(dot(sub(pad, at), left(d)) - s * half)),
    )
  const s0 = start && c.length > 1 ? reach(start, c[0], first, 1) : 0
  const s1 = end && c.length > 1 ? reach(end, c[c.length - 1], last, -1) : 0
  const swapped = !!end && c.length > 1 && (() => {
    const b = dot(sub(end.p, c[c.length - 1]), left(last)) - dot(sub(end.n, c[c.length - 1]), left(last))
    return Math.abs(b) > 1e-6 && Math.sign(b) !== side
  })()
  const total = polylineLength(c)
  // Too short for both jogs: the traces meet the centreline at one point between them.
  const run = trimPolyline(c, s0, s1) ?? [pointAlong(c, s0 + s1 > 0 ? (total * s0) / (s0 + s1) : 0).at]
  const coupled = run.length > 1 ? polylineLength(run) : 0
  const pRun = offsetPolyline(run, side * half, first)
  const nRun = offsetPolyline(run, -side * half, first)
  const trace = (run: Vec2[], from: Vec2 | undefined, to: Vec2 | undefined) => {
    let out = run
    if (from) out = [...jog(from, out[0], first, false), ...out.slice(1)]
    if (to) out = [...out.slice(0, -1), ...jog(out[out.length - 1], to, last, true)]
    return distinct(out)
  }
  return { p: trace(pRun, start?.p, end?.p), n: trace(nRun, start?.n, end?.n), side, coupled, swapped }
}

export const midpoint = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
