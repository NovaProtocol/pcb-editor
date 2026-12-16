import { pointSegmentDistance, round, type Box } from "../../lib/geometry"
import { pointPadDistance } from "../padDistance"
import { viaLayers } from "../stack"
import type { CopperLayer, Trace, Vec2, Via } from "../types"
import { add, closestOnCore, dist, elbows, grownHull, len, mul, pathLength, pointInRing, selfCrossing, sub, tidyPath, turnAt, unit, walkRound } from "./geom"
import { routeSolid, viaSolid, type ShoveState, type Solid } from "./world"

// Pushing copper aside, as KiCad's and Altium's interactive routers do. What pushes (the track being drawn, a track being dragged) is fixed; a
// track it comes too near is walked round the room it needs (its hull) on the side that leaves it where it was, as a line from one joint to the
// next (where a pad, a via or a third track holds it); a via is moved straight away, and the tracks ending on it come with it. Whatever moved
// pushes in its turn, and what cannot move (a pad, locked copper, the board's edge) pushes it back. A push that does not settle in a few rounds,
// or leaves anything nearer anything than the checks allow, fails as a whole: the caller then stops the track short, or goes round instead.

/** The room a hull keeps past the clearance: coordinates are kept to 1e-4 mm, and a point moved by that must stay clear. */
export const MARGIN = 2e-4
/** Points this close are one joint. */
const JOINT = 1e-4
/** How many pushes one move of the pointer may make, and how many times one thing may be pushed. */
const MAX_STEPS = 160
const MAX_MOVES = 12

/** What pushes: its solids, and the points it holds (where it joins the rest of the board), which a pushed track must not be swept across. */
export interface Pusher {
  owner: string
  solids: Solid[]
  anchors: Vec2[]
}

const pointBox = (p: Vec2, d: number): Box => ({ minX: p.x - d, minY: p.y - d, maxX: p.x + d, maxY: p.y + d })
const roundPt = (p: Vec2): Vec2 => ({ x: round(p.x), y: round(p.y) })
const centre = (b: Box): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 })

/** A geometry key for a segment or a via, to tell copper the push made from copper that was there. */
const segKey = (id: string, a: Vec2, b: Vec2) => {
  const p = `${round(a.x)},${round(a.y)}`
  const q = `${round(b.x)},${round(b.y)}`
  return p < q ? `${id}|${p}|${q}` : `${id}|${q}|${p}`
}

/** Whether a solid is copper that was on the board as it is (a push did not make or move it). */
function isOld(state: ShoveState, s: Solid): boolean {
  if (s.kind === "pad" || s.kind === "shape" || s.kind === "arc") return true
  if (s.kind === "route") return false
  if (s.kind === "via") {
    const v = state.world.vias.get(s.item.kind === "via" ? s.item.viaId : "")
    return !!v && s.item.kind === "via" && Math.abs(v.x - s.item.at.x) < 1e-9 && Math.abs(v.y - s.item.at.y) < 1e-9
  }
  if (s.item.kind !== "segment") return true
  return oldSegments(state).has(segKey(s.item.traceId, s.item.a, s.item.b))
}

const oldSegs = new WeakMap<object, Set<string>>()
function oldSegments(state: ShoveState): Set<string> {
  let set = oldSegs.get(state.world)
  if (!set) {
    set = new Set()
    for (const t of state.world.traces.values()) for (let i = 0; i + 1 < t.points.length; i++) set.add(segKey(t.id, t.points[i], t.points[i + 1]))
    oldSegs.set(state.world, set)
  }
  return set
}

/** Whether two solids clash in a way this push must answer: not two pieces of copper that were both there as they are. */
function clashNow(state: ShoveState, s: Solid, o: Solid): boolean {
  if (s.owner === "route" && state.ignore.has(o.owner)) return false
  if (o.owner === "route" && state.ignore.has(s.owner)) return false
  if (!state.world.clash(s, o)) return false
  return !(isOld(state, s) && isOld(state, o))
}

/** The pusher an owner is: its solids now, and the points it holds. */
export function pusherOf(state: ShoveState, owner: string): Pusher {
  const solids = state.solidsOf(owner)
  if (owner === "route") return { owner, solids, anchors: state.routeAnchors }
  if (owner.startsWith("t:")) {
    const t = state.trace(owner.slice(2))
    return { owner, solids, anchors: t ? [t.points[0], t.points[t.points.length - 1]] : [] }
  }
  return { owner, solids, anchors: solids.map((s) => (s.item.kind === "via" ? s.item.at : s.item.kind === "pad" ? { x: s.item.pad.x, y: s.item.pad.y } : centre(s.box))) }
}

// ---------- lines ----------

/** A track to push: a run of copper between two joints, from a range of one track or from whole tracks end to end. */
interface Line {
  owner: string
  layer: CopperLayer
  width: number
  net: string | null
  points: Vec2[]
  /** Puts the line's new points on the board; the owner it is then. */
  write: (state: ShoveState, points: Vec2[]) => string
}

/** The points inside a track (not its ends) where other copper joins it: another track's end, a via, a pad, the new copper's end. */
function joinsOf(state: ShoveState, t: Trace): Vec2[] {
  const n = t.points.length
  const ends = [t.points[0], t.points[n - 1]]
  const onTrack = (p: Vec2) => {
    if (ends.some((e) => dist(e, p) <= JOINT)) return false
    for (let i = 0; i + 1 < n; i++) if (pointSegmentDistance(p, t.points[i], t.points[i + 1]) <= JOINT) return true
    return false
  }
  const box = t.points.reduce((b, p) => ({ minX: Math.min(b.minX, p.x), minY: Math.min(b.minY, p.y), maxX: Math.max(b.maxX, p.x), maxY: Math.max(b.maxY, p.y) }), pointBox(t.points[0], JOINT))
  const out: Vec2[] = []
  const take = (p: Vec2) => {
    if (onTrack(p) && !out.some((q) => dist(q, p) <= JOINT)) out.push(p)
  }
  const net = state.netOfTrace(t.id)
  for (const s of state.near(box)) {
    if (s.owner === `t:${t.id}` || !s.layers.includes(t.layer)) continue
    // Copper of another net that touches the track is too near it (a short, or the route being pushed past it), not joined to it.
    if (net !== null && s.net !== null && s.net !== net) continue
    if (s.item.kind === "segment") {
      if (s.kind === "route" || s.item.index === 0) take(s.item.a)
      take(s.item.b)
    } else if (s.item.kind === "via") take(s.item.at)
    else if (s.item.kind === "pad") {
      const pad = s.item.pad
      if (ends.some((e) => pointPadDistance(e, pad) <= 1e-6)) continue
      for (let i = 0; i + 1 < n; i++) {
        const a = t.points[i]
        const b = t.points[i + 1]
        if (pointSegmentDistance({ x: pad.x, y: pad.y }, a, b) <= Math.max(pad.width, pad.height) / 2 && pointPadDistance(closest(a, b, pad), pad) <= 1e-6) take(closest(a, b, pad))
      }
    }
  }
  return out
}

function closest(a: Vec2, b: Vec2, p: Vec2): Vec2 {
  const ab = sub(b, a)
  const l2 = ab.x * ab.x + ab.y * ab.y
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / l2)) : 0
  return { x: a.x + ab.x * t, y: a.y + ab.y * t }
}

/** A track's points with the joins put in as corners, and which corners they are. */
function withJoins(points: readonly Vec2[], joins: readonly Vec2[]): { points: Vec2[]; marks: Set<number> } {
  const out: Vec2[] = []
  const marks = new Set<number>()
  for (let i = 0; i < points.length; i++) {
    out.push(points[i])
    if (i + 1 === points.length) break
    const a = points[i]
    const b = points[i + 1]
    const on = joins.filter((p) => pointSegmentDistance(p, a, b) <= JOINT && dist(p, a) > JOINT && dist(p, b) > JOINT).sort((p, q) => dist(p, a) - dist(q, a))
    for (const p of on) {
      marks.add(out.length)
      out.push(p)
    }
  }
  // A join on a corner of the track is a mark too.
  for (let i = 1; i + 1 < points.length; i++) if (joins.some((p) => dist(p, points[i]) <= JOINT)) marks.add(out.findIndex((q) => q === points[i]))
  return { points: out, marks }
}

/** What meets a point on a layer, beside the tracks in `skip`: the ends of tracks there, and whether anything else holds it. */
function jointAt(state: ShoveState, p: Vec2, layer: CopperLayer, net: string | null, skip: ReadonlySet<string>): { ends: { id: string; atStart: boolean }[]; held: boolean } {
  const ends: { id: string; atStart: boolean }[] = []
  let held = false
  for (const s of state.near(pointBox(p, JOINT))) {
    if (!s.layers.includes(layer) || (net !== null && s.net !== null && s.net !== net)) continue
    const it = s.item
    if (it.kind === "via") {
      if (dist(it.at, p) <= it.diameter / 2 + JOINT) held = true
    } else if (it.kind === "pad") {
      if (pointPadDistance(p, it.pad) <= 1e-6) held = true
    } else if (it.kind === "segment") {
      if (s.kind === "route" || s.kind === "arc") {
        if (pointSegmentDistance(p, it.a, it.b) <= JOINT + it.width / 2) held = true
        continue
      }
      if (skip.has(it.traceId)) continue
      const t = state.trace(it.traceId)
      if (!t) continue
      const n = t.points.length
      if (dist(t.points[0], p) <= JOINT) {
        if (!ends.some((e) => e.id === t.id)) ends.push({ id: t.id, atStart: true })
      } else if (dist(t.points[n - 1], p) <= JOINT) {
        if (!ends.some((e) => e.id === t.id)) ends.push({ id: t.id, atStart: false })
      } else if (pointSegmentDistance(p, it.a, it.b) <= JOINT) held = true
    } else if (it.kind === "shape" && s.box.minX <= p.x && p.x <= s.box.maxX && s.box.minY <= p.y && p.y <= s.box.maxY) held = true
  }
  return { ends, held }
}

const sameStyle = (a: Trace, b: Trace) => a.width === b.width && a.layer === b.layer && a.net === b.net && !!a.noNet === !!b.noNet && JSON.stringify(a.bare ?? null) === JSON.stringify(b.bare ?? null)

/** The line through segment `seg` of a track, or null when it cannot be pushed. `hint` is near where it is pushed (to pick between joins). */
function lineAt(state: ShoveState, traceId: string, seg: number, hint: Vec2): Line | null {
  const t = state.trace(traceId)
  if (!t || t.points.length < 2 || !state.movable(`t:${t.id}`)) return null
  const net = state.netOfTrace(t.id)
  const joins = joinsOf(state, t)
  if (joins.length) {
    // Between the two joins either side of where it is pushed; the rest of the track stays.
    const { points: tp, marks } = withJoins(t.points, joins)
    let k = 0
    let best = Infinity
    for (let i = 0; i + 1 < tp.length; i++) {
      const d = pointSegmentDistance(hint, tp[i], tp[i + 1])
      if (d < best) {
        best = d
        k = i
      }
    }
    void seg
    let from = 0
    let to = tp.length - 1
    for (const m of marks) {
      if (m <= k && m > from) from = m
      if (m >= k + 1 && m < to) to = m
    }
    return {
      owner: `t:${t.id}`,
      layer: t.layer,
      width: t.width,
      net,
      points: tp.slice(from, to + 1),
      write: (st, pts) => {
        st.setTrace(t.id, { ...t, points: [...tp.slice(0, from), ...pts, ...tp.slice(to + 1)] })
        return `t:${t.id}`
      },
    }
  }
  // Whole tracks end to end, through joints where only two of them meet.
  const pieces: { t: Trace; reversed: boolean }[] = [{ t, reversed: false }]
  let pts = [...t.points]
  const used = new Set([t.id])
  for (const atEnd of [true, false]) {
    for (let guard = 0; guard < 64; guard++) {
      const p = atEnd ? pts[pts.length - 1] : pts[0]
      const j = jointAt(state, p, t.layer, net, used)
      if (j.held || j.ends.length !== 1) break
      const u = state.trace(j.ends[0].id)
      if (!u || u.arc || !state.movable(`t:${u.id}`) || !sameStyle(u, t) || joinsOf(state, u).length) break
      const away = j.ends[0].atStart ? u.points : [...u.points].reverse()
      if (atEnd) {
        pts = [...pts, ...away.slice(1)]
        pieces.push({ t: u, reversed: !j.ends[0].atStart })
      } else {
        pts = [...[...away].reverse().slice(0, -1), ...pts]
        pieces.unshift({ t: u, reversed: j.ends[0].atStart })
      }
      used.add(u.id)
    }
  }
  return {
    owner: `t:${pieces[0].t.id}`,
    layer: t.layer,
    width: t.width,
    net,
    points: pts,
    write: (st, next) => {
      const [first, ...rest] = pieces
      st.setTrace(first.t.id, { ...first.t, points: first.reversed ? [...next].reverse() : next })
      for (const r of rest) st.setTrace(r.t.id, null)
      return `t:${first.t.id}`
    },
  }
}

/** The solids of a path drawn as a track of the line. */
function pathSolids(path: readonly Vec2[], line: Pick<Line, "owner" | "layer" | "width" | "net">): Solid[] {
  const out: Solid[] = []
  for (let i = 0; i + 1 < path.length; i++) out.push({ ...routeSolid(`${line.owner}~${i}`, path[i], path[i + 1], line.width, line.layer, line.net), owner: line.owner, kind: "segment" })
  return out
}

/**
 * The line walked round the pusher's solids it comes too near, the same way round each, trying both ways and both orders: the shortest that
 * clears them all, crosses neither itself nor the points the pusher holds. Null when there is none.
 */
function walkLine(state: ShoveState, line: Line, pusher: Pusher): Vec2[] | null {
  const probe = { ...pathSolids(line.points.slice(0, 2), line)[0] }
  // The pusher's solids are looked for near the line as it is walked: a walk round one solid can take it to the next (down a deep bend of a track
  // pushed before it).
  const reach = state.world.reach + line.width / 2 + MARGIN
  const tries: Vec2[][] = []
  for (const ccw of [true, false]) {
    for (const reverse of [false, true]) {
      const order = reverse ? [...pusher.solids].reverse() : pusher.solids
      let pts = line.points
      let ok = false
      for (let n = 0; n < order.length * 3 + 4; n++) {
        const solids = pathSolids(pts, line)
        const box = growBox(boxOf(pts), reach)
        const hit = order.find((p) => p.box.maxX >= box.minX && p.box.minX <= box.maxX && p.box.maxY >= box.minY && p.box.minY <= box.maxY && solids.some((s) => state.world.clash(s, p)))
        if (!hit) {
          ok = true
          break
        }
        const need = state.world.clearance(probe, hit) + hit.r + line.width / 2 + MARGIN
        const walked = walkRound(pts, grownHull(hit.core, need), ccw)
        if (!walked) break
        pts = tidyPath(walked)
      }
      if (!ok || selfCrossing(pts)) continue
      const ring = [...pts, ...[...line.points].reverse()]
      if (pusher.anchors.some((a) => pointInRing(a, ring))) continue
      if (tries.some((t) => t.length === pts.length && t.every((q, i) => dist(q, pts[i]) < 1e-9))) continue
      tries.push(pts)
    }
  }
  if (!tries.length) return null
  tries.sort((a, b) => pathLength(a) - pathLength(b))
  return tidyPath(tries[0].map((p, i, all) => (i === 0 || i === all.length - 1 ? p : roundPt(p))))
}

function boxOf(points: readonly Vec2[]): Box {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const p of points) {
    if (p.x < b.minX) b.minX = p.x
    if (p.y < b.minY) b.minY = p.y
    if (p.x > b.maxX) b.maxX = p.x
    if (p.y > b.maxY) b.maxY = p.y
  }
  return b
}
const growBox = (b: Box, d: number): Box => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d })

/** Push the track of `target` out of the pusher's way. The owners it changed, or null when it cannot. */
function pushLine(state: ShoveState, target: Solid, pusher: Pusher): string[] | null {
  if (target.item.kind !== "segment") return null
  const hintFrom = pusher.solids.find((p) => state.world.clash(target, p))
  const hint = hintFrom ? closestOnCore([target.item.a, target.item.b], centre(hintFrom.box)) : target.item.a
  const line = lineAt(state, target.item.traceId, target.item.index, hint)
  if (!line) return null
  const pts = walkLine(state, line, pusher)
  if (!pts) return null
  return [line.write(state, pts)]
}

// ---------- vias ----------

/** A track's points with its first point moved to `to`, the first segment keeping its angle where the second can take up the difference. */
export function dragStart(points: readonly Vec2[], to: Vec2): Vec2[] {
  const [v, p1, p2] = points
  if (points.length >= 3) {
    const d1 = sub(p1, v)
    const e = sub(p2, p1)
    const den = d1.x * e.y - d1.y * e.x
    if (Math.abs(den) > 1e-12) {
      const w = sub(p1, to)
      const s = (w.x * e.y - w.y * e.x) / den
      const t = (w.x * d1.y - w.y * d1.x) / den
      if (s * len(d1) > 1e-3 && t < 1 - 1e-3) return tidyPath([to, add(to, mul(d1, s)), ...points.slice(2)])
    }
  }
  // A jog at 45° from the new end to the next corner, leaving the way the track left before.
  const options = elbows(to, p1)
  const was = unit(sub(p1, v))
  options.sort((a, b) => dotDir(b, was) - dotDir(a, was))
  return tidyPath([...options[0], ...points.slice(2)])
}
const dotDir = (path: Vec2[], d: Vec2) => {
  const u = unit(sub(path[1], path[0]))
  return u.x * d.x + u.y * d.y
}

/** Move a via, and the ends of the tracks on it with it. The owners changed, or null when a track on it cannot move. */
function moveVia(state: ShoveState, v: Via, to: Vec2): string[] | null {
  const from = { x: v.x, y: v.y }
  const delta = sub(to, from)
  const layers = viaLayers(state.world.project.board, v)
  const owners = [`v:${v.id}`]
  const r = v.diameter / 2
  const seen = new Set<string>()
  for (const s of state.near(pointBox(from, r))) {
    if (s.item.kind !== "segment" || !s.layers.some((l) => layers.includes(l))) continue
    const id = s.item.traceId
    if (s.kind === "route") {
      // The new copper ends on this via (it is of its net): it holds the via where it is.
      if (s.net !== null && s.net === state.netOfVia(v.id) && pointSegmentDistance(from, s.item.a, s.item.b) <= r) return null
      continue
    }
    if (seen.has(id)) continue
    seen.add(id)
    const t = state.trace(id)
    if (!t) continue
    const n = t.points.length
    const atStart = dist(t.points[0], from) <= r
    const atEnd = dist(t.points[n - 1], from) <= r
    if (!atStart && !atEnd) {
      // A track running past the via's middle is joined to it there: the via cannot leave it.
      if (t.points.some((p, i) => i + 1 < n && pointSegmentDistance(from, p, t.points[i + 1]) <= JOINT)) return null
      continue
    }
    if (!state.movable(`t:${id}`)) return null
    let pts = t.points
    if (atStart) pts = dragStart(pts, add(pts[0], delta))
    if (atEnd) pts = [...dragStart([...pts].reverse(), add(pts[pts.length - 1], delta))].reverse()
    pts = tidyPath(pts.map(roundPt))
    if (pts.length < 2) return null
    state.setTrace(id, { ...t, points: pts })
    owners.push(`t:${id}`)
  }
  state.setVia({ ...v, x: to.x, y: to.y })
  return owners
}

/** Push a via out of the pusher's way, straight away from what it is too near. */
function pushVia(state: ShoveState, target: Solid, pusher: Pusher): string[] | null {
  if (target.item.kind !== "via") return null
  const v = state.via(target.item.viaId)
  if (!v || !state.movable(`v:${v.id}`)) return null
  const net = state.netOfVia(v.id)
  let pos = { x: v.x, y: v.y }
  for (let k = 0; ; k++) {
    const vs = viaSolid(state.world.project, { ...v, ...pos }, net)
    const hit = pusher.solids.find((p) => state.world.clash(vs, p))
    if (!hit) break
    if (k >= 10) return null
    const q = closestOnCore(hit.core, pos)
    let dir = sub(pos, q)
    if (len(dir) < 1e-9) dir = sideways(state, v, hit, pos)
    const need = state.world.clearance(vs, hit) + hit.r + vs.r + MARGIN
    pos = add(q, mul(unit(dir), need))
  }
  return moveVia(state, v, roundPt(pos))
}

/**
 * Which way to push a via that sits on the middle line of what pushes it: square to a track (never along it, which would slide the via past the
 * track's end, behind where a route starts), to the side its own tracks leave it on; away from the middle of anything else.
 */
function sideways(state: ShoveState, v: Via, hit: Solid, at: Vec2): Vec2 {
  // (`at` is where the via has been pushed to so far; its tracks still leave from where it was.)
  if (hit.core.length === 2 && dist(hit.core[0], hit.core[1]) > 1e-9) {
    const along = unit(sub(hit.core[1], hit.core[0]))
    const normal = { x: -along.y, y: along.x }
    const c = { x: v.x, y: v.y }
    let lean = 0
    for (const s of state.near(pointBox(c, v.diameter / 2))) {
      if (s.item.kind !== "segment" || s.kind === "route") continue
      const t = state.trace(s.item.traceId)
      if (!t || t.points.length < 2) continue
      const n = t.points.length
      const next = dist(t.points[0], c) <= v.diameter / 2 ? t.points[1] : dist(t.points[n - 1], c) <= v.diameter / 2 ? t.points[n - 2] : null
      if (next) lean += normal.x * (next.x - c.x) + normal.y * (next.y - c.y)
    }
    return lean < 0 ? mul(normal, -1) : normal
  }
  const away = sub(at, centre(hit.box))
  return len(away) > 1e-9 ? away : { x: 0, y: 1 }
}

/** Push one solid out of a pusher's way: a via moves, a track is walked round. */
function pushSolid(state: ShoveState, target: Solid, pusher: Pusher): string[] | null {
  if (!state.movable(target.owner)) return null
  if (target.kind === "via") return pushVia(state, target, pusher)
  if (target.kind === "segment") return pushLine(state, target, pusher)
  return null
}

// ---------- the push ----------

/**
 * The first clash of an owner's copper that this push must answer, or null: along its copper from its start, the nearest thing it comes too near
 * (so a bundle of tracks is pushed from the nearest out). A via comes first: the tracks on it move with it.
 */
function firstClash(state: ShoveState, owner: string): { s: Solid; o: Solid } | null {
  let found: { s: Solid; o: Solid } | null = null
  let best = Infinity
  for (const s of state.solidsOf(owner)) {
    const from = s.core[0]
    for (const o of state.clashes(s)) {
      if (!clashNow(state, s, o)) continue
      if (o.kind === "via" || s.kind === "via") return { s, o }
      const d = dist(from, closestOnCore(o.core, from))
      if (d < best) {
        best = d
        found = { s, o }
      }
    }
    if (found) return found
  }
  return found
}

/**
 * Push aside what the copper of `starts` (owners already where they are to be: the route, a dragged track) comes too near, and what that pushes
 * in turn, until nothing clashes. False when it does not settle, or something cannot move: the state is then half pushed and must be dropped.
 */
export function pushFrom(state: ShoveState, starts: readonly string[]): boolean {
  // What moved last pushes first: a track pushed aside pushes the next before the route goes on, so a bundle moves out in order.
  const queue = [...starts].reverse()
  const moves = new Map<string, number>()
  let steps = 0
  while (queue.length) {
    const owner = queue[queue.length - 1]
    const c = firstClash(state, owner)
    if (!c) {
      queue.pop()
      continue
    }
    if (++steps > MAX_STEPS) return false
    let moved: string[] | null
    if (state.movable(c.o.owner)) moved = pushSolid(state, c.o, pusherOf(state, owner))
    else if (state.movable(owner)) moved = pushSolid(state, c.s, pusherOf(state, c.o.owner))
    else return false
    if (!moved) return false
    for (const m of moved) {
      const n = (moves.get(m) ?? 0) + 1
      if (n > MAX_MOVES) return false
      moves.set(m, n)
      const at = queue.indexOf(m)
      if (at >= 0) queue.splice(at, 1)
      queue.push(m)
    }
  }
  return true
}

/** Whether what the push made keeps every rule: no clash, the board's edge, keepouts. */
export function settled(state: ShoveState): boolean {
  const made: Solid[] = []
  for (const owner of [...state.changedOwners(), "route"]) {
    for (const s of state.solidsOf(owner)) {
      if (isOld(state, s)) continue
      made.push(s)
      if (state.clashes(s).some((o) => clashNow(state, s, o))) return false
      if (!state.world.clearOfEdge(s)) return false
      if (s.item.kind === "via" && !state.holeClear(s.owner, s.item.at, s.drill ?? 0)) return false
    }
  }
  return state.world.clearOfKeepouts(made)
}

// ---------- tidying ----------

/** The largest turn a tidied track may make at a corner: a right angle. */
const MAX_TURN = Math.PI / 2 + 1e-6

/**
 * A path made shorter where it can be: a run of corners replaced by a straight or 45° way between its ends that is clear of everything, never
 * turning sharper than a right angle where it joins the rest. Only runs inside the corners from `from` to `to` are tried (where the push changed
 * it), so a jog is never slid off along copper the push left alone, and the points of `keep` (where other copper joins it) stay corners.
 */
export function tidyLine(state: ShoveState, path: readonly Vec2[], line: Pick<Line, "owner" | "layer" | "width" | "net">, from = 0, to = path.length - 1, keep: readonly Vec2[] = [], span = 6): Vec2[] {
  let pts = [...path]
  const clear = (seg: Vec2[]) => {
    const solids = pathSolids(seg, line)
    return solids.every((s) => !state.clashes(s).some((o) => o.owner !== line.owner && clashNow(state, s, o)) && state.world.clearOfEdge(s)) && state.world.clearOfKeepouts(solids)
  }
  const kept = (i: number, j: number) => keep.some((q) => pts.slice(i + 1, j).some((p) => dist(p, q) <= JOINT))
  for (let pass = 0; pass < 6; pass++) {
    let changed = false
    const lo = Math.max(0, from)
    const hi = Math.min(pts.length - 1, to)
    outer: for (let i = lo; i < hi - 1; i++) {
      for (let j = Math.min(hi, i + span); j >= i + 2; j--) {
        if (kept(i, j)) continue
        const run = pts.slice(i, j + 1)
        const was = pathLength(run)
        for (const way of elbows(pts[i], pts[j])) {
          const now = pathLength(way)
          if (now > was + 1e-6) continue
          if (way.length >= run.length && now >= was - 1e-6) continue
          if (i > 0 && turnAt(pts[i - 1], pts[i], way[1]) > MAX_TURN) continue
          if (j < pts.length - 1 && turnAt(way[way.length - 2], pts[j], pts[j + 1]) > MAX_TURN) continue
          const next = [...pts.slice(0, i), ...way, ...pts.slice(j + 1)]
          if (selfCrossing(next) || !clear(way)) continue
          const before = pts.length
          pts = tidyPath(next.map((p, k) => (k === 0 || k === next.length - 1 ? p : roundPt(p))))
          to = Math.max(0, to - (before - pts.length))
          changed = true
          break outer
        }
      }
    }
    if (!changed) break
  }
  return chamfer(pts, Math.max(0, from), Math.min(pts.length - 1, to), clear, keep)
}

/**
 * Right-angle corners of `pts` (from corner `from` to corner `to`) cut at 45°, as large as nothing in the way (`clear`) allows, as KiCad's
 * optimizer and Altium's hugging leave a pushed track: a push round the side of a pad or another track meets it square, then the corners are cut.
 */
function chamfer(path: Vec2[], from: number, to: number, clear: (seg: Vec2[]) => boolean, keep: readonly Vec2[]): Vec2[] {
  let pts = path
  for (let k = Math.max(1, from); k <= Math.min(to, pts.length - 2); k++) {
    const [a, b, c] = [pts[k - 1], pts[k], pts[k + 1]]
    if (Math.abs(turnAt(a, b, c) - Math.PI / 2) > 1e-3 || keep.some((q) => dist(q, b) <= JOINT)) continue
    const most = Math.min(dist(a, b), dist(b, c))
    const u = unit(sub(b, a))
    const v = unit(sub(c, b))
    for (const f of [1, 0.75, 0.5, 0.3, 0.15]) {
      const cut = most * f
      if (cut < CHAMFER_MIN) break
      const p = roundPt(add(b, mul(u, -cut)))
      const q = roundPt(add(b, mul(v, cut)))
      const next = [...pts.slice(0, k), p, q, ...pts.slice(k + 1)]
      if (selfCrossing(next) || !clear([p, q])) continue
      const before = pts.length
      pts = tidyPath(next)
      // The cut may have merged with a neighbour (a cut the whole length of a leg): the corners after it moved along by as many.
      to += pts.length - before
      k += pts.length - before
      break
    }
  }
  return pts
}

/** The smallest corner cut worth making (mm). */
const CHAMFER_MIN = 0.05

/** The changed tracks of a push tidied (fewer, shorter corners where nothing is in the way); what does the pushing is left as it is. */
export function tidyPushed(state: ShoveState) {
  for (const owner of state.changedOwners()) {
    if (!owner.startsWith("t:") || !state.movable(owner)) continue
    const id = owner.slice(2)
    const t = state.trace(id)
    const was = state.world.traces.get(id)
    if (!t || t.arc || t.points.length < 4) continue
    // From where the track first leaves the line it had to where it last comes back to it: a jog is never slid along copper the push left alone.
    let from = 0
    let to = t.points.length - 1
    if (was) {
      const onWas = (p: Vec2) => was.points.some((q, i) => i + 1 < was.points.length && pointSegmentDistance(p, q, was.points[i + 1]) <= 1e-6)
      const kept = (k: number) => onWas(t.points[k]) && onWas(t.points[k + 1]) && onWas(mul(add(t.points[k], t.points[k + 1]), 0.5))
      while (from < t.points.length - 1 && kept(from)) from++
      while (to > 0 && kept(to - 1)) to--
      if (from >= to) continue
    }
    const line = { owner, layer: t.layer, width: t.width, net: state.netOfTrace(id) }
    const next = tidyLine(state, t.points, line, from, to, joinsOf(state, t))
    if (next.length !== t.points.length || next.some((p, i) => dist(p, t.points[i]) > 1e-9)) state.setTrace(id, { ...t, points: next })
  }
}
