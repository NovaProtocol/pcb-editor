import { pathLength } from "../../model/shove/geom"
import { applyShove, dragPush, routeHead, startStage, ShoveWorld, type Head, type RouteMode, type RouteSpec, type ShoveState } from "../../model/shove"
import type { CopperLayer, Project, Trace, Vec2, Via } from "../../model/types"
import { getConnectivity, getLiveAnalysis } from "../../store/analysis"

// The route tool's and the segment drag's side of push and shove (`model/shove`). A route, from its first click to its last, is one transient
// edit (one undo step): what it has put down so far (pieces ending on a via, a change of width, an arc) is shown on the board, and the piece being
// drawn now has its own session, the board as that piece began indexed once, with what each click has pushed, so a move of the pointer only
// works out the piece from the last click.

/**
 * The push and shove world of a board, from the analysis the view has of `base` (the board as the route began: its pads, and the nets of its
 * tracks and vias, which a push never changes) with the copper of `own` (what the route has put down) on the route's net. The analysis of the
 * board part way through a route has its pours as they were filled before it, which a new via or a pushed track can seem to short.
 */
export function worldOf(project: Project, base: Project = project, own: { net: string | null; ids: ReadonlySet<string> } | null = null): ShoveWorld {
  const sch = getConnectivity(base)
  const a = getLiveAnalysis(base)
  const names = new Map(sch.nets.map((n) => [n.id, n.name]))
  const nets = (of: ReadonlyMap<string, string | null>, items: readonly { id: string }[]) => {
    if (!own?.ids.size) return of
    const out = new Map(of)
    for (const x of items) if (own.ids.has(x.id)) out.set(x.id, own.net)
    return out
  }
  return new ShoveWorld({ project, items: a.items, traceNet: nets(a.traceNet, project.traces), viaNet: nets(a.viaNet, project.vias), netName: (id) => (id ? (names.get(id) ?? null) : null) })
}

/** A piece of route being drawn: the board it began on, and what the corners clicked so far pushed (one stage a click, `count` corners then). */
export interface RouteSession {
  world: ShoveWorld
  stages: { state: ShoveState; count: number }[]
  /** The pushes the board shows now: the last piece's. */
  shown: ShoveState | null
  /** The last piece worked out, and where it was worked out to. */
  head: Head | null
  to: Vec2 | null
}

/** What a route has put down before the piece being drawn: what it pushed, its track, the via it ends on; and the route as it was, to go back to. */
export interface RoutePiece<M> {
  push: ShoveState | null
  traces: Trace[]
  via: Via | null
  before: M
  session: RouteSession | null
}

/** A route from its first click: the pieces it has put down, and the session of the piece being drawn (opened when first needed). */
export interface RouteRun<M> {
  pieces: RoutePiece<M>[]
  session: RouteSession | null
  /** The board with the pieces on it, for the base it was made on (the transient edit's base, which an edit from elsewhere replaces). */
  made: { base: Project; board: Project } | null
}

export const newRun = <M>(): RouteRun<M> => ({ pieces: [], session: null, made: null })

/** The board with what a route has put down so far: the same object for the same base. */
export function piecesOn<M>(run: RouteRun<M>, base: Project): Project {
  if (!run.pieces.length) return base
  if (run.made?.base === base) return run.made.board
  let p = base
  for (const pc of run.pieces) {
    if (pc.push) p = applyShove(p, pc.push)
    const traces = pc.traces.filter((t) => !p.traces.some((x) => x.id === t.id))
    const via = pc.via && !p.vias.some((v) => v.id === pc.via!.id) ? pc.via : null
    if (traces.length || via) p = { ...p, traces: [...p.traces, ...traces], vias: via ? [...p.vias, via] : p.vias, updatedAt: Date.now() }
  }
  run.made = { base, board: p }
  return p
}

/** The session of a route's next piece, from `start` on `layer`: on `base` (the board as the route began) with what the route has put down. */
export function openRoute<M>(base: Project, run: RouteRun<M>, start: Vec2, net: string | null, layer: CopperLayer): RouteSession {
  const ids = new Set(run.pieces.flatMap((pc) => [...pc.traces.map((t) => t.id), ...(pc.via ? [pc.via.id] : [])]))
  const world = worldOf(piecesOn(run, base), base, { net, ids })
  return { world, stages: [{ state: startStage(world, start, net, layer), count: 1 }], shown: null, head: null, to: null }
}

/** What the corners so far pushed. */
export const stageOf = (s: RouteSession): ShoveState => s.stages[s.stages.length - 1].state

/** The piece from the last corner to `to`. Where the last one stopped short, a piece as long is tried first, so the route does not jump about. */
export function headTo(s: RouteSession, spec: RouteSpec, to: Vec2, mode: RouteMode, diagonalFirst: boolean): Head {
  const prefer = s.head && !s.head.reached ? pathLength(s.head.path) : undefined
  return routeHead(stageOf(s), spec, to, mode, diagonalFirst, prefer)
}

/** A click fixed the corners of `head`: what they pushed stays, and the next piece starts from there. */
export function fixHead(s: RouteSession, head: Head, count: number) {
  s.stages.push({ state: head.state, count })
  s.head = null
}

/** The last corner taken back: the stages of the corners that are gone go with them. */
export function dropCorners(s: RouteSession, count: number) {
  while (s.stages.length > 1 && s.stages[s.stages.length - 1].count > count) s.stages.pop()
  s.head = null
}

/**
 * The board after a drag made `dragged` of `base`, with what it pushed (`mode`), or null when the move cannot be made (the caller keeps the last
 * one that could). Ignore mode lets every move in.
 */
export function pushedDrag(world: ShoveWorld, base: Project, dragged: Project, mode: RouteMode): Project | null {
  if (dragged === base || mode === "ignore") return dragged
  const st = dragPush(world, dragged, mode)
  return st ? applyShove(dragged, st) : null
}
