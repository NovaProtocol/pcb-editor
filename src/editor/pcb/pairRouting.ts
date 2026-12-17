import { pairOfNet, pairSize, projectPairs } from "../../model/diffPairs"
import { netLengths } from "../../model/netLengths"
import type { PcbAnalysis } from "../../model/pcb"
import { midpoint, polylineLength, type PairPads, type PairPaths } from "../../model/pairRoute"
import type { PairSpec } from "../../model/shove/pair"
import type { SchematicConnectivity } from "../../model/connectivity"
import type { CopperLayer, Project, Vec2 } from "../../model/types"

// #436: the route tool's side of a differential pair. A route started on copper of a pair's net, with copper of the other net beside it, routes
// both together: the pointer draws the centreline, the two traces follow at the class's pair width and gap (`model/shove/pair.ts`), and it ends on
// copper of the two nets side by side. Everything the pointer needs is found once, when the route starts: the copper of the two nets it can end on,
// and how long each net already is, so the skew shown as it moves is the two lengths it would leave.

/** A pair being routed: its nets, its sizes, where it began, and what was found about the board then. */
export interface PairRouting {
  name: string
  /** The nets' ids and names, positive and negative. */
  p: string
  n: string
  pName: string
  nName: string
  /** Which of the two the route was started on. */
  own: "p" | "n"
  width: number
  gap: number
  /** Whether the class sets the sizes (else its trace width and clearance stand in). */
  fromClass: boolean
  className: string
  start: PairPads
  /** The copper each net can start or end on, on the route's layer: pads, vias, the ends of tracks. */
  anchors: { p: Vec2[]; n: Vec2[] }
  /** Each net's length on the board when the route began (`netLengths`: tracks, vias, in package). */
  before: { p: number; n: number }
}

/** How far from the copper clicked the other net's copper may be for the two to start (or end) a pair: a few pitches, at least 1.5 mm. */
export const pairReach = (width: number, gap: number) => Math.max(1.5, 4 * (width + gap))

const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y })

/** Whether two pairs of pads are the same way round seen along `d`: the positive one on the same side of the negative one. */
const sameWay = (d: Vec2, a: PairPads, b: PairPads) => Math.sign(cross(d, sub(a.p, a.n))) === Math.sign(cross(d, sub(b.p, b.n)))

/**
 * The other net's copper nearest `at`, within `reach`. Of two as near (a USB-C receptacle's D- contacts either side of its D+), the one `prefer`
 * takes (the one that leaves the pair the same way round as where it goes), then the one nearer the pointer (`pointer`, where it was before it
 * snapped to `at`).
 */
const nearest = (pts: readonly Vec2[], at: Vec2, reach: number, pointer: Vec2 = at, except: readonly Vec2[] = [], prefer?: (q: Vec2) => boolean): Vec2 | null => {
  let best: Vec2 | null = null
  let score = Infinity
  for (const q of pts) {
    if (except.some((x) => Math.hypot(x.x - q.x, x.y - q.y) < 1e-6)) continue
    const e = Math.hypot(q.x - at.x, q.y - at.y)
    if (e > reach) continue
    // To a micrometre by distance from `at`, then by `prefer`, then by distance from the pointer.
    const s = Math.round(e * 1000) * 1e6 + (prefer && !prefer(q) ? 1e5 : 0) + Math.hypot(q.x - pointer.x, q.y - pointer.y)
    if (s < score) {
      score = s
      best = q
    }
  }
  return best
}

/** The two copper pieces of a pair at `at` (of the net `own`) and `q` (of the other), positive first. */
const padsOf = (own: "p" | "n", at: Vec2, q: Vec2): PairPads => (own === "p" ? { p: at, n: q } : { p: q, n: at })

/**
 * Where a pair started at `at` (on net `own`'s copper `mine`, the other net's `others`) most likely goes: the nearest copper of its net beyond
 * `reach` with only one piece of the other net's nearest beside it. Null where there is none, or two as near (which way round it is is not known).
 */
function destinationOf(own: "p" | "n", mine: readonly Vec2[], others: readonly Vec2[], at: Vec2, reach: number): PairPads | null {
  let best: PairPads | null = null
  let far = Infinity
  for (const e of mine) {
    const d = Math.hypot(e.x - at.x, e.y - at.y)
    if (d <= reach || d >= far) continue
    const near = others.map((q) => Math.round(Math.hypot(q.x - e.x, q.y - e.y) * 1000)).filter((x) => x <= reach * 1000)
    if (!near.length) continue
    const least = Math.min(...near)
    if (near.filter((x) => x === least).length > 1) continue
    best = padsOf(own, e, nearest(others, e, reach)!)
    far = d
  }
  return best
}

/** The copper of two nets (ids) on a layer that a pair can start or end on. */
function anchorsOf(project: Project, a: PcbAnalysis, layer: CopperLayer, nets: { p: string; n: string }): { p: Vec2[]; n: Vec2[] } {
  const out = { p: [] as Vec2[], n: [] as Vec2[] }
  const put = (net: string | null | undefined, at: Vec2) => {
    if (net === nets.p) out.p.push(at)
    else if (net === nets.n) out.n.push(at)
  }
  for (const it of a.items) {
    if (it.kind === "pad" && it.layers.includes(layer)) put(it.netId, { x: it.pad.x, y: it.pad.y })
    else if (it.kind === "via" && it.layers.includes(layer)) put(a.viaNet.get(it.viaId), it.at)
  }
  for (const t of project.traces) {
    if (t.layer !== layer || t.points.length < 2) continue
    const net = a.traceNet.get(t.id)
    if (net !== nets.p && net !== nets.n) continue
    put(net, t.points[0])
    put(net, t.points[t.points.length - 1])
  }
  return out
}

/**
 * The pair a route clicked at `at` on copper of net `netId` starts, on `layer`, beside the other net's copper nearest it (of two as near, the one
 * that has the pair the way round its next pads are, else the one nearer the pointer): null when the net is in no pair, and a note (the route then
 * goes on as one trace) when the other net has no copper near enough.
 */
export function startPair(project: Project, conn: SchematicConnectivity, a: PcbAnalysis, netId: string | null, at: Vec2, layer: CopperLayer, pointer: Vec2 = at): { pair: PairRouting } | { note: string } | null {
  if (!netId) return null
  const names = new Map(conn.nets.map((x) => [x.id, x.name]))
  const ids = new Map(conn.nets.map((x) => [x.name, x.id]))
  const found = pairOfNet(projectPairs(project), names.get(netId))
  if (!found) return null
  const { pair } = found
  const p = ids.get(pair.p)
  const n = ids.get(pair.n)
  if (!p || !n) return null
  const size = pairSize(project.rules, pair)
  const anchors = anchorsOf(project, a, layer, { p, n })
  const own = found.positive ? "p" : "n"
  const reach = pairReach(size.width, size.gap)
  const [mine, others] = own === "p" ? [anchors.p, anchors.n] : [anchors.n, anchors.p]
  // Of two contacts as near, the one that leaves the pair the same way round as where it most likely goes: else it would cross to get there.
  const dest = destinationOf(own, mine, others, at, reach)
  const prefer = dest ? (q: Vec2) => sameWay(sub(midpoint(dest.p, dest.n), at), padsOf(own, at, q), dest) : undefined
  const partner = nearest(others, at, reach, pointer, [], prefer)
  if (!partner) return { note: `${found.partner} has no copper beside this on this layer, so ${names.get(netId)} routes on its own. Start the pair where both nets are side by side.` }
  const lengths = new Map(netLengths(project, conn, a.traceNet, a.viaNet).map((x) => [x.net, x.total]))
  return {
    pair: {
      name: pair.name,
      p,
      n,
      pName: pair.p,
      nName: pair.n,
      own,
      width: size.width,
      gap: size.gap,
      fromClass: size.fromClass,
      className: size.className,
      start: padsOf(own, at, partner),
      anchors,
      before: { p: lengths.get(pair.p) ?? 0, n: lengths.get(pair.n) ?? 0 },
    },
  }
}

/** The pair's spec for push and shove, from the route's centreline corners. */
export const pairSpecOf = (r: PairRouting, layer: CopperLayer, center: Vec2[]): PairSpec => ({ layer, width: r.width, gap: r.gap, p: r.p, n: r.n, center, start: r.start })

/**
 * Where the pair ends when the pointer is on copper of one of its nets (`netId`, at `at`): between that and the other net's copper nearest it,
 * the two as the end pads. Null on other copper, or where the other net has none near.
 */
export function pairEnd(r: PairRouting, netId: string | null, at: Vec2, pointer: Vec2 = at): { at: Vec2; end: PairPads } | null {
  if (netId !== r.p && netId !== r.n) return null
  const own = netId === r.p ? "p" : "n"
  // Not the copper the pair started on.
  const started = [r.start.p, r.start.n]
  if (started.some((x) => Math.hypot(x.x - at.x, x.y - at.y) < 1e-6)) return null
  // Of two contacts as near, the one that has the pair the same way round as it started.
  const from = midpoint(r.start.p, r.start.n)
  const prefer = (q: Vec2) => sameWay(sub(at, from), r.start, padsOf(own, at, q))
  const partner = nearest(own === "p" ? r.anchors.n : r.anchors.p, at, pairReach(r.width, r.gap), pointer, started, prefer)
  if (!partner) return null
  const end = padsOf(own, at, partner)
  return { at: midpoint(end.p, end.n), end }
}

/** Each net's length were the route put down as `paths`, and the skew between them. */
export function pairSkew(r: PairRouting, paths: Pick<PairPaths, "p" | "n">): { p: number; n: number; skew: number } {
  const p = r.before.p + polylineLength(paths.p)
  const n = r.before.n + polylineLength(paths.n)
  return { p, n, skew: Math.abs(p - n) }
}
