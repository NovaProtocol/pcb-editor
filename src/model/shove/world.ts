import { boxesOverlap, pointSegmentDistance, type Box } from "../../lib/geometry"
import { arcBox, arcOf, arcPolyline, isArcTrace } from "../arcTracks"
import { fromKicad } from "../checkRules"
import { classIndex, hasNetClasses, type ClassIndex } from "../netClasses"
import { getConnectivity } from "../connectivityCache"
import { pairGapClearance } from "../pairChecks"
import { outlineState } from "../outline"
import { slotEnds } from "../instances"
import { withPartZones } from "../partZones"
import { holeCentre, padRingsOf, pointPadDistance } from "../padDistance"
import { isNpthItem, itemDistance, itemEdgeDistance, type CopperItem } from "../pcb"
import { viaDiameterOn, viaLayers } from "../stack"
import type { CopperLayer, Project, Trace, Vec2, Via, Zone } from "../types"
import { keepoutViolations } from "../zoneChecks"
import { hasPolygon, zoneLayers, zoneRings } from "../zones"
import { convexHull } from "./geom"

// The board as push and shove sees it: every piece of copper a solid (a convex core grown by a radius, and the item the checks measure), on a grid
// so what is near a place is found without going through the board. The world is the board as it was when routing began; a state is what a push
// has changed on top of it (moved tracks and vias, and the new copper doing the pushing), copied cheaply for each try.

/** What a solid is. `route` is the new copper doing the pushing (the track being drawn, a track being dragged): it never moves. */
export type SolidKind = "segment" | "arc" | "via" | "pad" | "shape" | "route"

export interface Solid {
  /** Unique: the item's own id. */
  key: string
  /** What it is part of: `t:<id>` a track, `v:<id>` a via, `route` the new copper, else its own key (a pad, a drawing). */
  owner: string
  kind: SolidKind
  /** The item the checks measure (`itemDistance`), as `analyzePcb` builds it. */
  item: CopperItem
  /** Its copper as a convex core grown by `r`. */
  core: Vec2[]
  r: number
  layers: CopperLayer[]
  /** Net id; null for copper on no net (a hole, a pin that joins nothing). */
  net: string | null
  /** The part of a pad (clearance rules for a part). */
  part: string | null
  /** A pad's own clearance (KiCad's local override), raising the classes'. */
  local: number
  box: Box
  /** A via's hole (none for a micro via, which is burned by a laser and has no hole to hole rule). */
  drill?: number
}

/** What the world is built from: the board, and its analysis (`PcbAnalysis`): its copper items and the nets of its tracks and vias. */
export interface ShoveInput {
  project: Project
  items: readonly CopperItem[]
  traceNet: ReadonlyMap<string, string | null>
  viaNet: ReadonlyMap<string, string | null>
  /** A net's name by its id (clearance classes and rules are by name). */
  netName: (id: string | null) => string | null
}

const inflate = (b: Box, d: number): Box => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d })

const segBox = (a: Vec2, b: Vec2, w: number): Box => ({
  minX: Math.min(a.x, b.x) - w / 2,
  minY: Math.min(a.y, b.y) - w / 2,
  maxX: Math.max(a.x, b.x) + w / 2,
  maxY: Math.max(a.y, b.y) + w / 2,
})

/** The solids of a track: one for each straight segment, or one for an arc track. */
export function traceSolids(t: Trace, net: string | null, owner = `t:${t.id}`): Solid[] {
  if (isArcTrace(t)) {
    const arc = arcOf(t.points)
    const item: CopperItem = { kind: "segment", id: `seg:${t.id}:0`, traceId: t.id, index: 0, a: t.points[0], b: t.points[2], width: t.width, layers: [t.layer], box: arcBox(arc, t.width), arc }
    return [{ key: item.id, owner, kind: "arc", item, core: convexHull(arcPolyline(t.points)), r: t.width / 2, layers: [t.layer], net, part: null, local: 0, box: item.box }]
  }
  const out: Solid[] = []
  for (let i = 0; i + 1 < t.points.length; i++) {
    const a = t.points[i]
    const b = t.points[i + 1]
    const item: CopperItem = { kind: "segment", id: `seg:${t.id}:${i}`, traceId: t.id, index: i, a, b, width: t.width, layers: [t.layer], box: segBox(a, b, t.width) }
    out.push({ key: item.id, owner, kind: "segment", item, core: [a, b], r: t.width / 2, layers: [t.layer], net, part: null, local: 0, box: item.box })
  }
  return out
}

/** The solid of a via: its widest copper on any of its layers (a via stack's other sizes are smaller or the same). */
export function viaSolid(project: Project, v: Via, net: string | null): Solid {
  const layers = viaLayers(project.board, v)
  const diameter = Math.max(v.diameter, ...layers.map((l) => viaDiameterOn(v, l)))
  const r = diameter / 2
  const box = { minX: v.x - r, minY: v.y - r, maxX: v.x + r, maxY: v.y + r }
  const item: CopperItem = { kind: "via", id: `via:${v.id}`, viaId: v.id, at: { x: v.x, y: v.y }, diameter, layers, box }
  return { key: item.id, owner: `v:${v.id}`, kind: "via", item, core: [item.at], r, layers, net, part: null, local: 0, box, ...(v.kind === "micro" ? {} : { drill: v.drill }) }
}

/** The solid of a track the route is drawing: copper of the route's net that is not on the board yet. */
export function routeSolid(key: string, a: Vec2, b: Vec2, width: number, layer: CopperLayer, net: string | null): Solid {
  const item: CopperItem = { kind: "segment", id: key, traceId: key, index: 0, a, b, width, layers: [layer], box: segBox(a, b, width) }
  return { key, owner: "route", kind: "route", item, core: [a, b], r: width / 2, layers: [layer], net, part: null, local: 0, box: item.box }
}

/** The solid of a via the route places (`drill` 0 for a micro via). */
export function routeViaSolid(key: string, at: Vec2, diameter: number, layers: CopperLayer[], net: string | null, drill = 0): Solid {
  const r = diameter / 2
  const box = { minX: at.x - r, minY: at.y - r, maxX: at.x + r, maxY: at.y + r }
  const item: CopperItem = { kind: "via", id: key, viaId: key, at, diameter, layers, box }
  return { key, owner: "route", kind: "route", item, core: [at], r, layers, net, part: null, local: 0, box, ...(drill > 0 ? { drill } : {}) }
}

function padSolid(it: Extract<CopperItem, { kind: "pad" }>): Solid {
  const p = it.pad
  const rings = padRingsOf(p)
  let core: Vec2[]
  let r = 0
  if (rings) core = convexHull(rings.flat())
  else if (p.shape === "circle") {
    core = [{ x: p.x, y: p.y }]
    r = p.width / 2
  } else if (p.shape === "pill") {
    r = Math.min(p.width, p.height) / 2
    const half = Math.max(p.width, p.height) / 2 - r
    core = p.width >= p.height ? [{ x: p.x - half, y: p.y }, { x: p.x + half, y: p.y }] : [{ x: p.x, y: p.y - half }, { x: p.x, y: p.y + half }]
  } else {
    r = p.corner ?? 0
    const hw = Math.max(0, p.width / 2 - r)
    const hh = Math.max(0, p.height / 2 - r)
    core = convexHull([
      { x: p.x - hw, y: p.y - hh },
      { x: p.x + hw, y: p.y - hh },
      { x: p.x + hw, y: p.y + hh },
      { x: p.x - hw, y: p.y + hh },
    ])
  }
  // A hole with no copper is on no net; a pad's net is its own.
  return { key: it.id, owner: it.id, kind: "pad", item: it, core, r, layers: it.layers, net: isNpthItem(it) ? null : it.netId, part: p.componentId, local: p.clearance ?? 0, box: it.box }
}

function shapeSolid(it: Extract<CopperItem, { kind: "shape" }>): Solid {
  const pts = [...it.copper.edges.flat(), ...it.copper.fill.flat()]
  return { key: it.id, owner: it.id, kind: "shape", item: it, core: convexHull(pts.length ? pts : [{ x: it.box.minX, y: it.box.minY }]), r: it.copper.half, layers: it.layers, net: it.conducts ? (it.netId ?? null) : null, part: null, local: 0, box: it.box }
}

/** Solids by the cells of a grid they reach: a segment only the cells along it, so a long diagonal track is not in every cell of its box. */
class SolidGrid {
  private cells = new Map<number, number[]>()
  private stamp = 0
  private seen: Uint32Array
  constructor(
    solids: readonly Solid[],
    private cell: number,
  ) {
    this.seen = new Uint32Array(solids.length)
    solids.forEach((s, i) => this.add(i, s))
  }
  private key(cx: number, cy: number) {
    return (cx + 32768) * 65536 + (cy + 32768)
  }
  private put(i: number, b: Box) {
    const x0 = Math.floor(b.minX / this.cell)
    const x1 = Math.floor(b.maxX / this.cell)
    const y0 = Math.floor(b.minY / this.cell)
    const y1 = Math.floor(b.maxY / this.cell)
    if (!Number.isFinite(x0 + x1 + y0 + y1)) return
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = this.key(cx, cy)
        const list = this.cells.get(k)
        if (!list) this.cells.set(k, [i])
        else if (list[list.length - 1] !== i) list.push(i)
      }
    }
  }
  private add(i: number, s: Solid) {
    if (s.kind === "segment" && s.core.length === 2) {
      const [a, b] = s.core
      const l = Math.hypot(b.x - a.x, b.y - a.y)
      const steps = Math.max(1, Math.ceil(l / (this.cell / 2)))
      for (let k = 0; k < steps; k++) {
        const p = { x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps }
        const q = { x: a.x + ((b.x - a.x) * (k + 1)) / steps, y: a.y + ((b.y - a.y) * (k + 1)) / steps }
        this.put(i, segBox(p, q, 2 * s.r))
      }
      return
    }
    this.put(i, s.box)
  }
  /** The solids whose cells meet the box, each once. */
  near(b: Box, visit: (i: number) => void) {
    this.stamp = (this.stamp + 1) >>> 0
    if (this.stamp === 0) {
      this.seen.fill(0)
      this.stamp = 1
    }
    const x0 = Math.floor(b.minX / this.cell)
    const x1 = Math.floor(b.maxX / this.cell)
    const y0 = Math.floor(b.minY / this.cell)
    const y1 = Math.floor(b.maxY / this.cell)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const list = this.cells.get(this.key(cx, cy))
        if (!list) continue
        for (const i of list) {
          if (this.seen[i] === this.stamp) continue
          this.seen[i] = this.stamp
          visit(i)
        }
      }
    }
  }
}

/** Copper further from what it must clear than this short of the clearance is clear (the checks' own slack for a board drawn here). */
export const CHECK_SLACK = 1e-6

/** The board as it was when the push began, indexed. */
export class ShoveWorld {
  readonly project: Project
  readonly classes: ClassIndex
  private readonly byClass: boolean
  /** #436: a differential pair's two nets keep its gap from each other, as the checks have it (`pairGapClearance`). */
  private readonly pairGap: ((a: string | null | undefined, b: string | null | undefined) => number | undefined) | null
  private readonly netName: (id: string | null) => string | null
  readonly traceNet: ReadonlyMap<string, string | null>
  readonly viaNet: ReadonlyMap<string, string | null>
  readonly traces = new Map<string, Trace>()
  readonly vias = new Map<string, Via>()
  /** Tracks and vias that never move: locked ones, those in a group, and arc tracks (which push and shove does not reshape). */
  readonly fixed = new Set<string>()
  readonly base: Solid[] = []
  /** A pad's or a drawing's solid by its owner (the only one it has), so it is found without going through the board. */
  private readonly ownSolid = new Map<string, Solid>()
  private readonly grid: SolidGrid
  /** How far past a solid's box another may reach and still be too near it: the largest clearance and the widest copper's half width. */
  readonly reach: number
  /** The board's edge clearance, when its edge is checked (a board from KiCad that draws no outline has none to keep from). */
  readonly edgeClearance: number | null
  readonly hasKeepouts: boolean
  /**
   * The board with only its keepouts of tracks and vias (its parts' own among them, X30), as `keepoutViolations` reads it: a part in a keepout
   * of parts, or a pad in one of pads, is not the route's to answer, and must not fail every push on the board.
   */
  private readonly keepoutBoard: Project
  readonly slack: number
  /** The keepouts that keep tracks out, each the hull of its outline on its layers: what a route walks round. */
  readonly trackKeepouts: { id: string; hull: Vec2[]; layers: CopperLayer[] }[] = []
  /** The board's hole to hole clearance, and whether a via may sit in an SMD pad (the rules allow it, or the board is from KiCad, which has no such rule). */
  readonly holeClearance: number
  readonly viaInPad: boolean

  constructor(input: ShoveInput) {
    const { project } = input
    this.project = project
    this.classes = classIndex(project.rules)
    this.byClass = hasNetClasses(project.rules) || this.classes.ruledAny
    this.pairGap = fromKicad(project) ? null : pairGapClearance(project.rules, getConnectivity(project).nets, project.diffPairs, project.rules.minClearance ?? 0)
    this.netName = input.netName
    this.traceNet = input.traceNet
    this.viaNet = input.viaNet
    const kicad = fromKicad(project)
    // A gap within KiCad's half micrometre of the clearance passes the checks of a board from KiCad; this keeps to the stricter of the two.
    this.slack = CHECK_SLACK
    this.edgeClearance = kicad && outlineState(project.board) === "missing" ? null : project.rules.edgeClearance
    const keepouts: Zone[] = []
    for (const z of withPartZones(project).zones) {
      if (!z.keepout || !(z.keepout.tracks || z.keepout.vias)) continue
      keepouts.push({ ...z, keepout: { ...(z.keepout.tracks ? { tracks: true } : {}), ...(z.keepout.vias ? { vias: true } : {}) } })
      const ring = z.keepout.tracks && hasPolygon(z) ? zoneRings(z)[0] : undefined
      if (ring) this.trackKeepouts.push({ id: z.id, hull: convexHull(ring), layers: zoneLayers(z) })
    }
    this.hasKeepouts = keepouts.length > 0
    // No parts: with keepouts of tracks and vias alone the check reads none, and it is asked on every move of the pointer.
    this.keepoutBoard = { ...project, zones: keepouts, components: [] }
    this.holeClearance = project.rules.holeClearance
    this.viaInPad = !!project.rules.viaInPad || kicad
    const grouped = new Set((project.groups ?? []).flatMap((g) => g.members))
    for (const t of project.traces) {
      this.traces.set(t.id, t)
      if (t.locked || grouped.has(t.id) || isArcTrace(t)) this.fixed.add(`t:${t.id}`)
      this.base.push(...traceSolids(t, input.traceNet.get(t.id) ?? null))
    }
    for (const v of project.vias) {
      this.vias.set(v.id, v)
      if (v.locked || v.fence || grouped.has(v.id)) this.fixed.add(`v:${v.id}`)
      this.base.push(viaSolid(project, v, input.viaNet.get(v.id) ?? null))
    }
    let padLocal = 0
    for (const it of input.items) {
      if (it.kind === "pad") {
        const s = padSolid(it)
        padLocal = Math.max(padLocal, s.local)
        this.base.push(s)
      } else if (it.kind === "shape") this.base.push(shapeSolid(it))
    }
    let widest = 0
    for (const s of this.base) {
      widest = Math.max(widest, s.r)
      if (s.kind === "pad" || s.kind === "shape") this.ownSolid.set(s.owner, s)
    }
    this.reach = Math.max(this.classes.worst, padLocal) + widest
    this.grid = new SolidGrid(this.base, 1)
  }

  /** The solid of a pad or a drawing, by its owner. */
  solidOf(owner: string): Solid | undefined {
    return this.ownSolid.get(owner)
  }

  /** The base solids whose cells meet `b`. */
  near(b: Box, visit: (s: Solid) => void) {
    this.grid.near(b, (i) => visit(this.base[i]))
  }

  /** The clearance two pieces of copper keep, as the checks ask it (`analyzePcb`). */
  clearance(a: Solid, b: Solid): number {
    let need = this.byClass ? this.classes.pair(this.netName(a.net), this.netName(b.net), a.part, b.part) : this.classes.worst
    const gap = this.pairGap?.(this.netName(a.net), this.netName(b.net))
    if (gap !== undefined) need = Math.min(need, gap)
    if (a.local || b.local) need = Math.max(need, a.local, b.local)
    return need
  }

  /** Whether two solids are too near: on a layer they share, of different nets (or no net), closer than their clearance. */
  clash(a: Solid, b: Solid): boolean {
    if (a.owner === b.owner) return false
    if (a.net !== null && a.net === b.net) return false
    if (!a.layers.some((l) => b.layers.includes(l))) return false
    const need = this.clearance(a, b)
    if (!boxesOverlap(inflate(a.box, need), b.box)) return false
    return itemDistance(a.item, b.item, need) < need - this.slack
  }

  /** Whether a solid keeps its clearance from the board's edge. */
  clearOfEdge(s: Solid): boolean {
    if (this.edgeClearance === null) return true
    return itemEdgeDistance(this.project.board, s.item, this.edgeClearance + 0.01) >= this.edgeClearance - this.slack
  }

  /** Whether solids stay out of the keepouts that keep tracks or vias out. */
  clearOfKeepouts(solids: readonly Solid[]): boolean {
    return this.keepoutsEntered(solids).length === 0
  }

  /** The keepouts (zone ids) that solids go into. */
  keepoutsEntered(solids: readonly Solid[]): string[] {
    if (!this.hasKeepouts || !solids.length) return []
    const ids = keepoutViolations(this.keepoutBoard, solids.map((s) => s.item)).flatMap((v) => (v.items ?? []).filter((i) => i.startsWith("z:")).map((i) => i.slice(2)))
    return [...new Set(ids)]
  }
}

/** What a push has changed on top of the world: tracks and vias moved, and the new copper doing the pushing. Cheap to copy for each try. */
export class ShoveState {
  /** Tracks changed (null: gone, merged into another). */
  readonly traces: Map<string, Trace | null>
  readonly vias: Map<string, Via>
  /** The new copper (`route`), never moved. */
  route: Solid[]
  /** Owners that never move in this push beside the world's fixed ones: a dragged track. */
  readonly pinned: Set<string>
  /** Where the new copper joins the board (the route's start): a pushed track is never swept across it. */
  routeAnchors: Vec2[]
  /** Owners the new copper may touch (what a route with no net yet starts on). */
  readonly ignore: Set<string>
  private readonly solids = new Map<string, Solid[]>()

  constructor(
    readonly world: ShoveWorld,
    from?: ShoveState,
  ) {
    this.traces = new Map(from?.traces)
    this.vias = new Map(from?.vias)
    this.route = from ? [...from.route] : []
    this.pinned = new Set(from?.pinned)
    this.routeAnchors = from ? [...from.routeAnchors] : []
    this.ignore = new Set(from?.ignore)
    if (from) for (const [k, v] of from.solids) this.solids.set(k, v)
  }

  clone(): ShoveState {
    return new ShoveState(this.world, this)
  }

  trace(id: string): Trace | undefined {
    const t = this.traces.get(id)
    return t === null ? undefined : (t ?? this.world.traces.get(id))
  }
  via(id: string): Via | undefined {
    return this.vias.get(id) ?? this.world.vias.get(id)
  }
  netOfTrace(id: string): string | null {
    return this.world.traceNet.get(id) ?? null
  }
  netOfVia(id: string): string | null {
    return this.world.viaNet.get(id) ?? null
  }

  setTrace(id: string, t: Trace | null) {
    this.traces.set(id, t)
    this.solids.set(`t:${id}`, t ? traceSolids(t, this.netOfTrace(id)) : [])
  }
  setVia(v: Via) {
    this.vias.set(v.id, v)
    this.solids.set(`v:${v.id}`, [viaSolid(this.world.project, v, this.netOfVia(v.id))])
  }

  /** Whether an owner may be moved by this push. */
  movable(owner: string): boolean {
    if (owner === "route" || this.pinned.has(owner) || this.world.fixed.has(owner)) return false
    return owner.startsWith("t:") || owner.startsWith("v:")
  }

  /** The solids of an owner as they are now. */
  solidsOf(owner: string): Solid[] {
    if (owner === "route") return this.route
    const own = this.solids.get(owner)
    if (own) return own
    if (owner.startsWith("t:")) {
      const t = this.trace(owner.slice(2))
      return t ? traceSolids(t, this.netOfTrace(t.id)) : []
    }
    if (owner.startsWith("v:")) {
      const v = this.via(owner.slice(2))
      return v ? [viaSolid(this.world.project, v, this.netOfVia(v.id))] : []
    }
    const s = this.world.solidOf(owner)
    return s ? [s] : []
  }

  /** Every solid whose box meets `b`, as things are now. */
  near(b: Box): Solid[] {
    const out: Solid[] = []
    this.world.near(b, (s) => {
      if (this.solids.has(s.owner)) return
      if (boxesOverlap(s.box, b)) out.push(s)
    })
    for (const list of this.solids.values()) for (const s of list) if (boxesOverlap(s.box, b)) out.push(s)
    for (const s of this.route) if (boxesOverlap(s.box, b)) out.push(s)
    return out
  }

  /** The solids too near `s`. */
  clashes(s: Solid): Solid[] {
    return this.near(inflate(s.box, this.world.reach)).filter((o) => this.world.clash(s, o))
  }

  /**
   * Whether a via's hole at `at` keeps the hole to hole clearance from every other hole (a pad's, a via's), and stays out of SMD pads unless the
   * rules allow it: as the checks have them. `drill` is 0 for a micro via, which has no hole to hole rule.
   */
  holeClear(owner: string, at: Vec2, drill: number): boolean {
    const w = this.world
    const reach = Math.max(drill / 2, 1e-3) + w.holeClearance
    for (const s of this.near({ minX: at.x - reach, minY: at.y - reach, maxX: at.x + reach, maxY: at.y + reach })) {
      if (s.owner === owner) continue
      const it = s.item
      if (it.kind === "pad") {
        const pad = it.pad
        if (pad.holeDiameter) {
          if (!drill) continue
          const ends = slotEnds(pad)
          const a = ends?.[0] ?? holeCentre(pad)
          const b = ends?.[1] ?? holeCentre(pad)
          if (pointSegmentDistance(at, a, b) - drill / 2 - pad.holeDiameter / 2 < w.holeClearance - w.slack) return false
        } else if (!w.viaInPad && pointPadDistance(at, pad) < Math.max(drill, 1e-3) / 2) return false
      } else if (it.kind === "via" && drill && s.drill) {
        if (Math.hypot(at.x - it.at.x, at.y - it.at.y) - drill / 2 - s.drill / 2 < w.holeClearance - w.slack) return false
      }
    }
    return true
  }

  /** The owners changed so far (moved tracks and vias). */
  changedOwners(): string[] {
    return [...this.solids.keys()]
  }
}
