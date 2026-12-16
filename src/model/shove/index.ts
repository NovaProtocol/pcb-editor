import { chamferedElbow, round, simplifyPolyline } from "../../lib/geometry"
import { getConnectivity } from "../connectivityCache"
import { analyzePcbOnce } from "../pcb"
import type { CopperLayer, Project, Vec2 } from "../types"
import { dist, grownHull, pathLength, polylineEnters, prefix, selfCrossing, tidyPath, walkRound } from "./geom"
import { MARGIN, pushFrom, settled, tidyLine, tidyPushed } from "./shove"
import type { RouteMode } from "./modes"
import { routeSolid, routeViaSolid, ShoveState, ShoveWorld, type Solid } from "./world"

// Push and shove routing (the route tool's W, and dragging a segment), as KiCad's and Altium's interactive routers have it. Three ways to meet
// what is in the way, toggled while routing:
// - push: the track goes round what cannot move (pads, locked copper) and pushes other nets' tracks and vias aside, each keeping its clearance;
//   where nothing more can be pushed it stops short;
// - walk around: the track goes round everything and pushes nothing;
// - ignore: the track goes where it is drawn, and what it comes too near is shown (the checks report it).
// The route itself is not on the board until it is finished: what it pushes is (a transient edit), so the finished route and its pushes are one
// undo step. The autorouter has nothing to do with any of this.

export { ShoveState, ShoveWorld, type ShoveInput, type Solid } from "./world"

export { nextRouteMode, ROUTE_MODE_HINT, ROUTE_MODE_LABEL, ROUTE_MODES, type RouteMode } from "./modes"

/** The world of a board on its own (its analysis made here): for tests and the server. The editor builds it from the analysis it has. */
export function shoveWorldOf(project: Project): ShoveWorld {
  const sch = getConnectivity(project)
  const a = analyzePcbOnce(project, sch)
  const names = new Map(sch.nets.map((n) => [n.id, n.name]))
  return new ShoveWorld({ project, items: a.items, traceNet: a.traceNet, viaNet: a.viaNet, netName: (id) => (id ? (names.get(id) ?? null) : null) })
}

/** A route being drawn: its layer, width and net (id), its corners so far (the last is where the next piece starts). */
export interface RouteSpec {
  layer: CopperLayer
  width: number
  net: string | null
  points: Vec2[]
}

/** The piece of route from the last corner to the pointer, and the board with what it pushed. */
export interface Head {
  /** From the last corner on; one point when it could not leave it. */
  path: Vec2[]
  /** Whether it got to where it was drawn to (else it stopped short, or went round to somewhere else). */
  reached: boolean
  /** The board with the pushes of the route so far and this piece. */
  state: ShoveState
  /** In ignore mode, what the piece comes too near, and the keepouts (zone ids) it goes into. */
  clashes: Solid[]
  keepouts?: string[]
}

/** The solids of a route's corners and a head after them. */
function routeSolids(spec: RouteSpec, head: readonly Vec2[]): Solid[] {
  const pts = [...spec.points, ...head.slice(1)]
  const out: Solid[] = []
  for (let i = 0; i + 1 < pts.length; i++) if (dist(pts[i], pts[i + 1]) > 1e-9) out.push({ ...routeSolid(`route~${i}`, pts[i], pts[i + 1], spec.width, spec.layer, spec.net) })
  return out
}

/** A state for a route starting from `stage`: the route's start held, and when it has no net, the copper it starts on not in its way. */
export function startStage(world: ShoveWorld, start: Vec2, net: string | null, layer: CopperLayer): ShoveState {
  const state = new ShoveState(world)
  state.routeAnchors = [start]
  if (net === null) {
    const probe = routeViaSolid("start", start, 1e-4, [layer], null)
    for (const o of state.near(probe.box)) if (o.layers.includes(layer) && world.clash(probe, o)) state.ignore.add(o.owner)
  }
  return state
}

/** The first thing a path (as the route's track) comes too near that `obstacle` says is in the way, and which segment. */
function firstClash(state: ShoveState, spec: RouteSpec, path: readonly Vec2[], obstacle: (o: Solid) => boolean): Solid | null {
  for (let k = 0; k + 1 < path.length; k++) {
    const s = routeSolid(`head~${k}`, path[k], path[k + 1], spec.width, spec.layer, spec.net)
    for (const o of state.clashes(s)) if (o.owner !== "route" && !state.ignore.has(o.owner) && obstacle(o)) return o
  }
  return null
}

/**
 * The first keepout a path as the route's track goes into, as the hull it walks round (its outline's hull, grown by the track's half width). The
 * hull walked round is a hair wider than the one a path is tested against: a path along its edge, as walking round makes it, is out of it.
 */
function keepoutIn(state: ShoveState, spec: RouteSpec, path: readonly Vec2[]): Vec2[] | null {
  for (const k of state.world.trackKeepouts) {
    if (!k.layers.includes(spec.layer)) continue
    // A little past the half width: the hull's cut corners pass the outline's corners that close, and corners are rounded to 1e-4 mm.
    if (polylineEnters(path, grownHull(k.hull, spec.width / 2 + 0.005))) return grownHull(k.hull, spec.width / 2 + 0.006)
  }
  return null
}

/** Whether a path as the route's track keeps clear of the board's edge and keepouts. */
function clearOfBoard(state: ShoveState, spec: RouteSpec, path: readonly Vec2[]): boolean {
  const solids = path.slice(1).map((p, k) => routeSolid(`head~${k}`, path[k], p, spec.width, spec.layer, spec.net))
  return solids.every((s) => state.world.clearOfEdge(s)) && state.world.clearOfKeepouts(solids)
}

/**
 * The longest start of `path` that `ok` takes, to 0.02 mm (by length, found by halving). `prefer` (the length the last move of the pointer got)
 * is tried first, and the search goes on from there: what can be pushed is not always shorter the shorter the piece (halving from scratch made
 * the piece jump between two lengths), and each try is a whole push.
 */
function longestStart(path: readonly Vec2[], ok: (p: Vec2[]) => boolean, prefer?: number): Vec2[] {
  const total = pathLength(path)
  let lo = 0
  let hi = total
  let best: Vec2[] = [path[0]]
  const test = (l: number): boolean => {
    const p = tidyPath(prefix(path, l).map((q, k) => (k === 0 ? q : { x: round(q.x), y: round(q.y) })))
    if (p.length >= 2 && ok(p)) {
      lo = l
      best = p
      return true
    }
    hi = Math.min(hi, l)
    return false
  }
  if (prefer !== undefined && prefer > STEP && prefer < total - STEP) {
    if (test(prefer)) {
      // The pointer moved on past where the route stopped, which mostly leaves it there: one try a little further says so.
      if (!test(Math.min(prefer + 0.05, (prefer + total) / 2))) return best
    } else {
      // It came back: down from there in growing steps.
      for (let back = 0.05; prefer - back > STEP; back *= 4) if (test(prefer - back)) break
    }
  }
  for (let i = 0; i < 12 && hi - lo > STEP; i++) test((lo + hi) / 2)
  return best
}

/** How near the longest piece that can be pushed the route stops (mm). */
const STEP = 0.02

/**
 * The way from the route's last corner along `raw` round what `obstacle` says is in the way: walked round each in turn, both ways round, the
 * shortest that gets there. When none gets there (the end is inside something), as far along `raw` as is clear.
 */
function walkHead(state: ShoveState, spec: RouteSpec, raw: Vec2[], obstacle: (o: Solid) => boolean, prefer?: number): { path: Vec2[]; reached: boolean } {
  if (raw.length < 2) return { path: raw, reached: true }
  if (!firstClash(state, spec, raw, obstacle) && clearOfBoard(state, spec, raw)) return { path: raw, reached: true }
  const probe = routeSolid("probe", raw[0], raw[1], spec.width, spec.layer, spec.net)
  const ways: Vec2[][] = []
  for (const ccw of [true, false]) {
    let pts = raw
    for (let n = 0; n < 48; n++) {
      const hit = firstClash(state, spec, pts, obstacle)
      // Round copper in the way, then round a keepout that keeps tracks out.
      const keepout = hit ? null : keepoutIn(state, spec, pts)
      if (!hit && !keepout) {
        if (!selfCrossing(pts) && clearOfBoard(state, spec, pts)) ways.push(pts)
        break
      }
      const walked = walkRound(pts, hit ? grownHull(hit.core, state.world.clearance(probe, hit) + hit.r + spec.width / 2 + MARGIN) : keepout!, ccw)
      if (!walked) break
      pts = tidyPath(walked)
    }
  }
  if (ways.length) {
    ways.sort((a, b) => pathLength(a) - pathLength(b))
    const way = tidyPath(ways[0].map((p, k, all) => (k === 0 || k === all.length - 1 ? p : { x: round(p.x), y: round(p.y) })))
    const line = { owner: "route", layer: spec.layer, width: spec.width, net: spec.net }
    return { path: tidyLine(state, way, line), reached: true }
  }
  return { path: longestStart(raw, (p) => !firstClash(state, spec, p, obstacle) && clearOfBoard(state, spec, p), prefer), reached: false }
}

/** The state with the route's track along `path` pushed into the board, or null when the push does not settle. */
function pushed(stage: ShoveState, spec: RouteSpec, path: readonly Vec2[]): ShoveState | null {
  const state = stage.clone()
  state.route = routeSolids(spec, path)
  if (!pushFrom(state, ["route"]) || !settled(state)) return null
  return state
}

/**
 * The route's next piece, from its last corner toward `to` (a 45° bend, `diagonalFirst` deciding which leg comes first), met the way `mode`
 * says. `stage` is the board with what the route's corners so far pushed; `prefer` is how long the piece the pointer had before was, when it
 * stopped short.
 */
export function routeHead(stage: ShoveState, spec: RouteSpec, to: Vec2, mode: RouteMode, diagonalFirst: boolean, prefer?: number): Head {
  const last = spec.points[spec.points.length - 1]
  const raw = dist(last, to) < 1e-9 ? [last] : chamferedElbow(last, to, diagonalFirst)
  if (mode === "ignore") {
    const clashes: Solid[] = []
    const solids = raw.slice(1).map((p, k) => routeSolid(`head~${k}`, raw[k], p, spec.width, spec.layer, spec.net))
    for (const s of solids) for (const o of stage.clashes(s)) if (o.owner !== "route" && !stage.ignore.has(o.owner) && !clashes.includes(o)) clashes.push(o)
    const state = stage.clone()
    state.route = routeSolids(spec, raw)
    return { path: raw, reached: true, state, clashes, keepouts: stage.world.keepoutsEntered(solids) }
  }
  if (mode === "walk") {
    const walked = walkHead(stage, spec, raw, () => true, prefer)
    const state = stage.clone()
    state.route = routeSolids(spec, walked.path)
    return { path: walked.path, reached: walked.reached, state, clashes: [] }
  }
  // Push: round what cannot move, then push the rest; where the push cannot settle, as far as it can. Not a long way about (round a whole row
  // of pads): there the route stops short where it was drawn, before the first thing that cannot move, as KiCad's router does.
  const fixed = (o: Solid) => !stage.movable(o.owner)
  const walked = walkHead(stage, spec, raw, fixed)
  const about = walked.path.length >= 2 && pathLength(walked.path) > pathLength(raw) * 1.5 + 1
  const whole = walked.path.length >= 2 && !about ? pushed(stage, spec, walked.path) : null
  if (whole) {
    tidyPushed(whole)
    return { path: walked.path, reached: walked.reached, state: whole, clashes: [] }
  }
  const along = about ? longestStart(raw, (p) => !firstClash(stage, spec, p, fixed) && clearOfBoard(stage, spec, p)) : walked.path
  let got: ShoveState | null = null
  const path =
    along.length >= 2
      ? longestStart(
          along,
          (p) => {
            const s = pushed(stage, spec, p)
            if (s) got = s
            return !!s
          },
          prefer,
        )
      : [last]
  const state: ShoveState = path.length >= 2 && got ? got : stage.clone()
  if (state !== stage && path.length >= 2) tidyPushed(state)
  state.route = routeSolids(spec, path)
  return { path, reached: false, state, clashes: [] }
}

/** A via the route places: its copper, its hole (0 for a micro via) and the layers it joins. */
export interface ViaSpec {
  diameter: number
  drill: number
  layers: CopperLayer[]
}

/**
 * A via at the end of the route's next piece (`path`, from its last corner to where the pointer has it), as KiCad's router places one: in push
 * mode what the piece and the via come too near is pushed aside, in walk-around mode the via goes only where nothing is in the way, and either
 * way its hole keeps the hole rules (no drill on another, none in an SMD pad unless the rules allow it). Where there is no room at the end, the
 * via goes as far along the piece as there is. The piece up to the via and the board with what it pushed, or null when there is no room.
 */
export function placeVia(stage: ShoveState, spec: RouteSpec, path: readonly Vec2[], via: ViaSpec, mode: RouteMode): { path: Vec2[]; state: ShoveState } | null {
  const at = (p: readonly Vec2[]): ShoveState | null => {
    const state = stage.clone()
    state.route = [...routeSolids(spec, p), routeViaSolid("route~via", p[p.length - 1], via.diameter, via.layers, spec.net, via.drill)]
    if (mode === "ignore") return state
    if (mode === "walk") return settled(state) ? state : null
    if (!pushFrom(state, ["route"]) || !settled(state)) return null
    tidyPushed(state)
    return state
  }
  const whole = path.length ? [...path] : [spec.points[spec.points.length - 1]]
  const end = at(whole)
  if (end) return { path: whole, state: end }
  if (whole.length < 2) return null
  let got: ShoveState | null = null
  const part = longestStart(whole, (p) => {
    const s = at(p)
    if (s) got = s
    return !!s
  })
  if (part.length >= 2 && got) return { path: part, state: got }
  const corner = at([whole[0]])
  return corner ? { path: [whole[0]], state: corner } : null
}

/**
 * The board after a drag (`dragged`, which changed some tracks and vias of the world's board), with what the dragged copper now comes too near
 * pushed aside (push), or only where it comes too near nothing (walk around). Null when it cannot be: the drag stays where it last could.
 */
export function dragPush(world: ShoveWorld, dragged: Project, mode: RouteMode): ShoveState | null {
  const state = new ShoveState(world)
  const owners: string[] = []
  const now = new Map(dragged.traces.map((t) => [t.id, t]))
  for (const [id, t] of world.traces) {
    const n = now.get(id)
    if (n === t) continue
    state.setTrace(id, n ?? null)
    state.pinned.add(`t:${id}`)
    if (n) owners.push(`t:${id}`)
  }
  for (const v of dragged.vias) {
    const was = world.vias.get(v.id)
    if (!was || was === v) continue
    state.setVia(v)
    state.pinned.add(`v:${v.id}`)
    owners.push(`v:${v.id}`)
  }
  if (mode === "ignore") return state
  if (mode === "walk") return settled(state) ? state : null
  if (!pushFrom(state, owners) || !settled(state)) return null
  tidyPushed(state)
  return state
}

/** The project with a push's moved tracks and vias put in (by id; what is gone from the project since is left out). */
export function applyShove(project: Project, state: ShoveState): Project {
  if (!state.traces.size && !state.vias.size) return project
  const traces = []
  for (const t of project.traces) {
    if (!state.traces.has(t.id)) {
      traces.push(t)
      continue
    }
    const n = state.traces.get(t.id)
    if (!n) continue
    const points = simplifyPolyline(n.points.map((p) => ({ x: round(p.x), y: round(p.y) })))
    if (points.length >= 2) traces.push(points.length === n.points.length && points.every((p, i) => p.x === n.points[i].x && p.y === n.points[i].y) ? n : { ...n, points })
  }
  const vias = project.vias.map((v) => {
    const n = state.vias.get(v.id)
    return n && (n.x !== v.x || n.y !== v.y) ? { ...v, x: round(n.x), y: round(n.y) } : v
  })
  return { ...project, traces, vias, updatedAt: Date.now() }
}

/** Whether two states move the same copper the same way (so the board need not be drawn again). */
export function samePush(a: ShoveState | null, b: ShoveState | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.traces.size !== b.traces.size || a.vias.size !== b.vias.size) return false
  for (const [id, t] of a.traces) {
    const u = b.traces.get(id)
    if (u === undefined) return false
    if (t === u) continue
    if (!t || !u || t.points.length !== u.points.length || t.points.some((p, i) => p.x !== u.points[i].x || p.y !== u.points[i].y)) return false
  }
  for (const [id, v] of a.vias) {
    const u = b.vias.get(id)
    if (!u || u.x !== v.x || u.y !== v.y) return false
  }
  return true
}
