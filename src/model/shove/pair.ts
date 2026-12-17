import { chamferedElbow, round } from "../../lib/geometry"
import { pairPaths, type PairPads, type PairPaths } from "../pairRoute"
import type { CopperLayer, Vec2 } from "../types"
import { dist, tidyPath } from "./geom"
import { longestStart, type Head } from "./index"
import type { RouteMode } from "./modes"
import { pushFrom, settled, tidyPushed } from "./shove"
import { routeSolid, type ShoveState, type Solid } from "./world"

// #436: a differential pair's two traces as the route tool draws them, on the push and shove of `model/shove`: the tool draws the pair's centreline
// with the 45° bends of any route, and the two traces (`model/pairRoute.ts`) are the route's copper, each on its own net, side by side. Ignoring
// what is in the way they go where they are drawn; pushing, they push what they come near as one route does, and where that cannot settle they stop
// short, together; walking round, they stop short of what is in the way. A pair does not walk round on its own: its two traces would part.

/** A pair being routed: its layer, its traces' width and gap, its two nets (ids), the centreline's corners so far, and the pads it leaves from. */
export interface PairSpec {
  layer: CopperLayer
  width: number
  gap: number
  p: string | null
  n: string | null
  /** The centreline's corners so far: the first is between the start pads, the last where the next piece starts. */
  center: Vec2[]
  start: PairPads
}

/** The piece of centreline from the last corner (`path`, as a route's head), and the two traces it makes, pad to pad. */
export interface PairHead extends Head {
  pair: PairPaths
  /** The end pads are the other way round from the start's: the traces would cross to reach them, so the piece stops beside them. */
  crossed?: boolean
}

/**
 * How much wider than the gap the traces are set apart: their corners are kept to 0.1 µm, which on a 45° run can bring the two up to 0.14 µm
 * nearer, under the gap the checks hold them to.
 */
export const PAIR_SLACK = 0.0002

/** The two traces of a centreline, from the start pads and to the `end` ones where given, their corners to 0.1 µm. */
export function pairTraces(spec: PairSpec, head: readonly Vec2[], end: PairPads | null = null): PairPaths {
  const center = [...spec.center, ...head.slice(1)]
  const paths = pairPaths(center, spec.width + spec.gap + PAIR_SLACK, { start: spec.start, end })
  const tidy = (pts: Vec2[]) => tidyPath(pts.map((q) => ({ x: round(q.x, 4), y: round(q.y, 4) })))
  return { ...paths, p: tidy(paths.p), n: tidy(paths.n) }
}

/** The solids of the pair's two traces, each on its net. */
export function pairSolids(spec: PairSpec, paths: Pick<PairPaths, "p" | "n">): Solid[] {
  const out: Solid[] = []
  const add = (pts: Vec2[], net: string | null, tag: string) => {
    for (let i = 0; i + 1 < pts.length; i++) if (dist(pts[i], pts[i + 1]) > 1e-9) out.push(routeSolid(`route~${tag}${i}`, pts[i], pts[i + 1], spec.width, spec.layer, net))
  }
  add(paths.p, spec.p, "p")
  add(paths.n, spec.n, "n")
  return out
}

/** What the traces come too near (other than each other and what the route may touch), and the keepouts they go into. */
function clashesOf(stage: ShoveState, solids: readonly Solid[]): Solid[] {
  const out: Solid[] = []
  for (const s of solids) for (const o of stage.clashes(s)) if (o.owner !== "route" && !stage.ignore.has(o.owner) && !out.includes(o)) out.push(o)
  return out
}

const clearOfBoard = (stage: ShoveState, solids: readonly Solid[]) => solids.every((s) => stage.world.clearOfEdge(s)) && stage.world.clearOfKeepouts(solids)

/**
 * The pair's next piece, from the centreline's last corner toward `to` (a 45° bend, `diagonalFirst` deciding which leg comes first), to the
 * `end` pads when the pointer is on them, met the way `mode` says. `prefer` is how long the piece the pointer had before was, when it stopped short.
 */
export function pairHead(stage: ShoveState, spec: PairSpec, to: Vec2, mode: RouteMode, diagonalFirst: boolean, end: PairPads | null = null, prefer?: number): PairHead {
  const last = spec.center[spec.center.length - 1]
  const raw = dist(last, to) < 1e-9 ? [last] : chamferedElbow(last, to, diagonalFirst)
  const make = (path: Vec2[], toEnd: boolean) => {
    const pair = pairTraces(spec, path, toEnd ? end : null)
    return { pair, solids: pairSolids(spec, pair) }
  }
  let whole = make(raw, true)
  // Two traces that cross are a short the push cannot see (they are both the route): the piece goes to beside the pads, not onto them.
  const crossed = whole.pair.swapped
  if (crossed) whole = make(raw, false)
  const flag = crossed ? { crossed: true } : {}
  if (mode === "ignore") {
    const state = stage.clone()
    state.route = whole.solids
    return { path: raw, reached: true, state, clashes: clashesOf(stage, whole.solids), keepouts: stage.world.keepoutsEntered(whole.solids), pair: whole.pair, ...flag }
  }
  /** The board with the traces along a piece pushed in (push), or left as it is where they come too near nothing (walk); null where neither. */
  const tryPiece = (solids: Solid[]): ShoveState | null => {
    if (!clearOfBoard(stage, solids)) return null
    const state = stage.clone()
    state.route = solids
    if (mode === "walk") return clashesOf(stage, solids).length ? null : state
    if (!pushFrom(state, ["route"]) || !settled(state)) return null
    tidyPushed(state)
    return state
  }
  const got = raw.length >= 2 ? tryPiece(whole.solids) : null
  if (got) return { path: raw, reached: true, state: got, clashes: [], pair: whole.pair, ...flag }
  // Short of the pointer: as far along as both traces can go, without the end pads' jogs.
  let best: { state: ShoveState; pair: PairPaths } | null = null
  const path = raw.length >= 2
    ? longestStart(
        raw,
        (p) => {
          const m = make(p, false)
          const s = tryPiece(m.solids)
          if (s) best = { state: s, pair: m.pair }
          return !!s
        },
        prefer,
      )
    : [last]
  const kept = best as { state: ShoveState; pair: PairPaths } | null
  if (path.length >= 2 && kept) return { path, reached: false, state: kept.state, clashes: [], pair: kept.pair }
  const state = stage.clone()
  const pair = pairTraces(spec, [last])
  state.route = pairSolids(spec, pair)
  return { path: [last], reached: false, state, clashes: [], pair }
}
