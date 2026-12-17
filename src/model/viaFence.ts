import { CellGrid } from "../lib/cellGrid"
import { dist, emptyBox, expandBox, pointSegmentDistance, round, type Box } from "../lib/geometry"
import { uid } from "../lib/id"
import { arcPolyline, isArcTrace } from "./arcTracks"
import { getConnectivity } from "./connectivityCache"
import { slotEnds } from "./instances"
import { holeCentre } from "./padDistance"
import { classIndex, classValues } from "./netClasses"
import { outlineGeometry, signedArea } from "./outline"
import { parseOutlineSelectionId } from "./outlineOps"
import { itemDistance, itemEdgeDistance, type CopperItem, type PcbAnalysis } from "./pcb"
import { groundNetOf } from "./planeOps"
import { fillTester, type FillPolygon } from "./pour"
import { flattenPath, flattenSeg, type ShapePath } from "./shapes"
import { copperLayers } from "./stack"
import type { Project, Vec2, Via } from "./types"
import { zoneHoles } from "./zoneCutouts"
import { areaDistance, keepoutsFor, zoneArea, type ZoneArea } from "./zones"

// A via fence (#437): ground vias laid in a row along each side of a trace, or along the board's edge or the edge of a hole in a pour, at a
// pitch and a set distance from it. A spot where a via would break a clearance, or would not land in a pour of its net, is left out. The
// vias share a fence id (`Via.fence`): they are removed together, and routing the board again leaves them where they are.

export type FenceSides = "both" | "left" | "right"

/** What a fence runs along. */
export type FenceAlong =
  /** Traces, by id: those that meet end to end make one run. */
  | { kind: "traces"; ids: string[] }
  /** The board's whole edge, inside it: each closed loop of its outline (holes in the board too), or the rectangle. */
  | { kind: "edge" }
  /** Pieces of the board's outline (`o:<path>:<seg>` selection ids), on the board's side. */
  | { kind: "outline"; pieces: string[] }
  /** The edge of a hole cut in a zone (`zoneHoles`, ring 1 and up), outside the hole. */
  | { kind: "hole"; zone: string; ring: number }

export interface FenceSettings {
  /** The net the vias are on, by name. */
  net: string
  /** Centre to centre along the row, mm. */
  pitch: number
  /** From the copper's edge (a trace's) or the line (an edge's) to the via's edge, mm. */
  gap: number
  diameter: number
  drill: number
  /** Which side of a trace, as it was drawn; an edge's fence is always on the board's side. */
  sides: FenceSides
}

export type FenceSkip = "clearance" | "hole" | "edge" | "keepout" | "pour" | "spacing"

export interface FencePlan {
  fence: string
  vias: Via[]
  /** Spots along the row where no via could go, and why. */
  skipped: { at: Vec2; why: FenceSkip }[]
}

/** A line a fence follows: its points, the half width of each segment's copper (0 for an edge), and the sides it is fenced on (1 is the left of travel, y up). */
interface Guide {
  pts: Vec2[]
  halves: number[]
  closed: boolean
  sides: (1 | -1)[]
}

/** Arcs are flattened this finely, and every row is set a little further out than that, so a chord never brings a via inside the gap. */
const ARC_TOL = 0.0002
const MARGIN = 0.001
/** A sample on a row nearer a guide than its distance by more than this is inside the fence (a concave corner, another trace). */
const EPS = 1e-3

const sideList = (s: FenceSides): (1 | -1)[] => (s === "both" ? [1, -1] : s === "left" ? [1] : [-1])

function dedupe(pts: Vec2[], closed: boolean): Vec2[] {
  const out: Vec2[] = []
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > 1e-6) out.push(p)
  if (closed && out.length > 1 && dist(out[0], out[out.length - 1]) <= 1e-6) out.pop()
  return out
}

// ---------- what the fence follows ----------

const nodeKey = (p: Vec2) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`

/** The selected traces as runs: traces meeting end to end where no third meets them are one run, in the direction the first of them was drawn. */
function traceGuides(project: Project, ids: readonly string[], sides: (1 | -1)[]): Guide[] {
  const want = new Set(ids)
  const traces = project.traces.filter((t) => want.has(t.id) && t.points.length >= 2)
  const lines = traces.map((t) => dedupe(isArcTrace(t) ? arcPolyline(t.points, ARC_TOL) : t.points, false))
  const ends = new Map<string, number[]>()
  traces.forEach((_, i) => {
    for (const p of [lines[i][0], lines[i][lines[i].length - 1]]) {
      const k = nodeKey(p)
      const list = ends.get(k)
      if (list) list.push(i)
      else ends.set(k, [i])
    }
  })
  const used = new Set<number>()
  const out: Guide[] = []
  const walk = (start: number) => {
    // Grow the run both ways from one trace while exactly one other unused trace meets an end.
    const run: { i: number; rev: boolean }[] = [{ i: start, rev: false }]
    used.add(start)
    const next = (p: Vec2): number | null => {
      const at = ends.get(nodeKey(p)) ?? []
      if (at.length !== 2) return null
      const j = at.find((k) => !used.has(k))
      return j === undefined ? null : j
    }
    for (;;) {
      const last = run[run.length - 1]
      const line = lines[last.i]
      const tail = last.rev ? line[0] : line[line.length - 1]
      const j = next(tail)
      if (j === null) break
      used.add(j)
      run.push({ i: j, rev: nodeKey(lines[j][0]) !== nodeKey(tail) })
    }
    for (;;) {
      const first = run[0]
      const line = lines[first.i]
      const head = first.rev ? line[line.length - 1] : line[0]
      const j = next(head)
      if (j === null) break
      used.add(j)
      run.unshift({ i: j, rev: nodeKey(lines[j][lines[j].length - 1]) !== nodeKey(head) })
    }
    // Keep the direction of the trace that comes first in the project.
    const lead = run.reduce((a, b) => (b.i < a.i ? b : a))
    const order = lead.rev ? run.map((r) => ({ i: r.i, rev: !r.rev })).reverse() : run
    const pts: Vec2[] = []
    const halves: number[] = []
    for (const r of order) {
      const line = r.rev ? [...lines[r.i]].reverse() : lines[r.i]
      for (let k = 0; k < line.length; k++) {
        if (pts.length && k === 0) continue
        if (pts.length) halves.push(traces[r.i].width / 2)
        pts.push(line[k])
      }
    }
    const closed = pts.length > 2 && nodeKey(pts[0]) === nodeKey(pts[pts.length - 1]) && (ends.get(nodeKey(pts[0]))?.length ?? 0) === 2
    if (closed) pts.pop()
    out.push({ pts, halves, closed, sides })
  }
  // Runs from their ends first, then what is left is loops.
  traces.forEach((_, i) => {
    if (used.has(i)) return
    const line = lines[i]
    const deg = (p: Vec2) => ends.get(nodeKey(p))?.length ?? 0
    if (deg(line[0]) !== 2 || deg(line[line.length - 1]) !== 2) walk(i)
  })
  traces.forEach((_, i) => {
    if (!used.has(i)) walk(i)
  })
  return out
}

/** The side of a closed loop the board is on: the left of travel for a loop that runs counter-clockwise round board, or clockwise round a hole. */
const boardSide = (pts: Vec2[], hole: boolean): 1 | -1 => ((signedArea(pts) > 0) !== hole ? 1 : -1)

/** The rectangle of a board with no outline, its corners rounded. */
function rectangleLoop(project: Project): Vec2[] {
  const b = project.board
  const r = Math.max(0, Math.min(b.cornerRadius, b.width / 2, b.height / 2))
  const hw = b.width / 2 - r
  const hh = b.height / 2 - r
  const out: Vec2[] = []
  const corners: [number, number, number][] = [
    [hw, -hh, -Math.PI / 2],
    [hw, hh, 0],
    [-hw, hh, Math.PI / 2],
    [-hw, -hh, Math.PI],
  ]
  const steps = r > 0 ? Math.max(2, Math.ceil(((r * Math.PI) / 2) / 0.05)) : 0
  for (const [cx, cy, a0] of corners) {
    for (let k = 0; k <= steps; k++) {
      const a = a0 + ((Math.PI / 2) * k) / Math.max(1, steps)
      out.push({ x: b.x + cx + r * Math.cos(a), y: b.y + cy + r * Math.sin(a) })
    }
  }
  return dedupe(out, true)
}

function edgeGuides(project: Project): Guide[] {
  const g = outlineGeometry(project.board)
  if (!g) {
    const pts = rectangleLoop(project)
    return [{ pts, halves: pts.map(() => 0), closed: true, sides: [boardSide(pts, false)] }]
  }
  return g.rings.map((r) => ({ pts: r.pts, halves: r.pts.map(() => 0), closed: true, sides: [boardSide(r.pts, r.hole)] }))
}

/** Selected pieces of the outline: the pieces of one path that follow each other make one run, a path with all its pieces a loop. */
function outlineGuides(project: Project, pieces: readonly string[]): Guide[] {
  const paths = project.board.outline?.paths ?? []
  const g = outlineGeometry(project.board)
  const byPath = new Map<number, Set<number>>()
  for (const id of pieces) {
    const p = parseOutlineSelectionId(id)
    if (!p || !paths[p.path]?.segs[p.seg]) continue
    const set = byPath.get(p.path) ?? new Set<number>()
    set.add(p.seg)
    byPath.set(p.path, set)
  }
  const out: Guide[] = []
  for (const [index, segs] of byPath) {
    const path = paths[index]
    const n = path.segs.length
    let runs: number[][]
    if (path.closed && segs.size === n) runs = [[...Array(n).keys()]]
    else {
      // Start each run at a chosen piece whose previous one is not chosen.
      runs = []
      for (let s = 0; s < n; s++) {
        if (!segs.has(s)) continue
        if ((path.closed || s > 0) && segs.has((s - 1 + n) % n)) continue
        const run: number[] = []
        for (let k = s; segs.has(k) && run.length < n; k = path.closed ? (k + 1) % n : k + 1) run.push(k)
        runs.push(run)
      }
    }
    for (const run of runs) {
      const closed = path.closed && run.length === n
      const pts = dedupe(closed ? flattenPath(path) : run.flatMap((k, i) => flattenSeg(path.segs[k]).slice(i ? 1 : 0)), closed)
      if (pts.length < 2) continue
      out.push({ pts, halves: pts.map(() => 0), closed, sides: [pieceSide(pts, closed, g)] })
    }
  }
  return out
}

/** The board's side of a run of outline: a point a little to the left of its middle is on the board, or it is the right. */
function pieceSide(pts: Vec2[], closed: boolean, g: ReturnType<typeof outlineGeometry>): 1 | -1 {
  if (closed && !g) return signedArea(pts) > 0 ? 1 : -1
  let best = 0
  for (let i = 1; i < pts.length; i++) if (dist(pts[i - 1], pts[i]) > dist(pts[best], pts[best + 1] ?? pts[best])) best = i - 1
  const a = pts[best]
  const b = pts[best + 1] ?? pts[0]
  const l = dist(a, b) || 1
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  const probe = { x: m.x - ((b.y - a.y) / l) * 0.01, y: m.y + ((b.x - a.x) / l) * 0.01 }
  return !g || g.contains(probe) ? 1 : -1
}

function holeGuides(project: Project, zoneId: string, ring: number): Guide[] {
  const z = project.zones.find((x) => x.id === zoneId)
  const path: ShapePath | undefined = z ? zoneHoles(z)[ring - 1] : undefined
  if (!path) return []
  const pts = dedupe(flattenPath(path, ARC_TOL), true)
  return pts.length >= 3 ? [{ pts, halves: pts.map(() => 0), closed: true, sides: [boardSide(pts, true)] }] : []
}

function guidesOf(project: Project, along: FenceAlong, sides: FenceSides): Guide[] {
  if (along.kind === "traces") return traceGuides(project, along.ids, sideList(sides))
  if (along.kind === "edge") return edgeGuides(project)
  if (along.kind === "outline") return outlineGuides(project, along.pieces)
  return holeGuides(project, along.zone, along.ring)
}

// ---------- the rows ----------

interface GuideSeg {
  a: Vec2
  b: Vec2
  /** How far a via's centre must be from it. */
  reach: number
}

/**
 * The line a row of vias follows on one side of a guide, before anything is cut from it: each segment moved out by its distance, round an arc
 * where the guide turns away from that side, and to the point where the two moved segments cross where it turns towards it. What comes out
 * nearer the guide than that (a short segment at a sharp turn, another part of the guide) is dropped later.
 */
function rawRow(g: Guide, side: 1 | -1, reach: (i: number) => number): Vec2[] {
  const n = g.pts.length
  const segs = g.closed ? n : n - 1
  const dirs: Vec2[] = []
  const from: Vec2[] = []
  const to: Vec2[] = []
  for (let i = 0; i < segs; i++) {
    const a = g.pts[i]
    const b = g.pts[(i + 1) % n]
    const l = dist(a, b)
    const d = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }
    const r = reach(i)
    dirs.push(d)
    from.push({ x: a.x - d.y * side * r, y: a.y + d.x * side * r })
    to.push({ x: b.x - d.y * side * r, y: b.y + d.x * side * r })
  }
  const cross = (u: Vec2, w: Vec2) => u.x * w.y - u.y * w.x
  const joints = g.closed ? segs : segs - 1
  const arcs: Vec2[][] = []
  for (let i = 0; i < joints; i++) {
    const j = (i + 1) % segs
    const d = dirs[i]
    const d2 = dirs[j]
    const c = cross(d, d2)
    const dot = d.x * d2.x + d.y * d2.y
    const arc: Vec2[] = []
    if (side * c < -1e-9 || (Math.abs(c) <= 1e-9 && dot < 0)) {
      // Turning away from this side: round the corner, finely enough that a chord stays within the margin.
      const v = g.pts[(i + 1) % n]
      const n1 = { x: -d.y * side, y: d.x * side }
      const n2 = { x: -d2.y * side, y: d2.x * side }
      const sweep = Math.abs(c) <= 1e-9 ? -side * Math.PI : Math.atan2(cross(n1, n2), n1.x * n2.x + n1.y * n2.y)
      const r = (reach(i) + reach(j)) / 2
      const steps = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 128)))
      const a0 = Math.atan2(n1.y, n1.x)
      for (let k = 1; k < steps; k++) arc.push({ x: v.x + Math.cos(a0 + (sweep * k) / steps) * r, y: v.y + Math.sin(a0 + (sweep * k) / steps) * r })
    } else if (Math.abs(c) > 1e-9) {
      // Turning towards it: both moved segments end where they cross.
      const t = cross({ x: from[j].x - from[i].x, y: from[j].y - from[i].y }, d2) / c
      const m = { x: from[i].x + d.x * t, y: from[i].y + d.y * t }
      to[i] = m
      from[j] = m
    }
    arcs.push(arc)
  }
  const out: Vec2[] = []
  for (let i = 0; i < segs; i++) {
    out.push(from[i], to[i])
    if (i < joints) out.push(...arcs[i])
  }
  return out
}

/** Points along a line no further apart than `step`, every corner among them. */
function sample(line: Vec2[], closed: boolean, step: number): Vec2[] {
  const out: Vec2[] = []
  const n = line.length
  const edges = closed ? n : n - 1
  for (let i = 0; i < edges; i++) {
    const a = line[i]
    const b = line[(i + 1) % n]
    const k = Math.max(1, Math.ceil(dist(a, b) / step))
    for (let s = 0; s < k; s++) out.push({ x: a.x + ((b.x - a.x) * s) / k, y: a.y + ((b.y - a.y) * s) / k })
  }
  if (!closed && n) out.push(line[n - 1])
  return out
}

/** The parts of a sampled row that keep their distance from every guide, as runs of points; `closed` when the whole of a closed row does. */
function runsOf(pts: Vec2[], closed: boolean, ok: (p: Vec2) => boolean, step: number): { pts: Vec2[]; closed: boolean }[] {
  const good = pts.map(ok)
  if (!pts.length) return []
  if (closed && good.every(Boolean)) return [{ pts, closed: true }]
  // A closed row starts at a dropped sample, so no run is cut in two at the seam.
  const start = closed ? good.indexOf(false) : 0
  const order = closed ? [...pts.slice(start), ...pts.slice(0, start)] : pts
  const keep = closed ? [...good.slice(start), ...good.slice(0, start)] : good
  const runs: Vec2[][] = []
  let cur: Vec2[] | null = null
  for (let i = 0; i < order.length; i++) {
    if (!keep[i]) continue
    const p = order[i]
    const last = cur?.[cur.length - 1]
    // A concave corner drops the few samples where the two segments' rows cross: the row goes on from the crossing.
    if (cur && last && (keep[i - 1] || dist(last, p) <= 3 * step)) cur.push(p)
    else runs.push((cur = [p]))
  }
  return runs.filter((r) => r.length >= 1).map((r) => ({ pts: r, closed: false }))
}

/** Spots at `pitch` along a run: centred on an open one, evenly round a closed one (never further apart than the pitch). */
function spotsAlong(run: { pts: Vec2[]; closed: boolean }, pitch: number): Vec2[] {
  const pts = run.closed ? [...run.pts, run.pts[0]] : run.pts
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]))
  const total = cum[cum.length - 1]
  const at: number[] = []
  if (run.closed) {
    const n = Math.max(3, Math.ceil(total / pitch - 1e-6))
    for (let k = 0; k < n; k++) at.push((total * k) / n)
  } else {
    const n = Math.floor(total / pitch + 1e-6) + 1
    const t0 = (total - (n - 1) * pitch) / 2
    for (let k = 0; k < n; k++) at.push(t0 + k * pitch)
  }
  const out: Vec2[] = []
  let j = 1
  for (const t of at) {
    while (j < cum.length - 1 && cum[j] < t) j++
    const span = cum[j] - cum[j - 1]
    const f = span > 0 ? Math.min(1, Math.max(0, (t - cum[j - 1]) / span)) : 0
    out.push({ x: pts[j - 1].x + (pts[j].x - pts[j - 1].x) * f, y: pts[j - 1].y + (pts[j].y - pts[j - 1].y) * f })
  }
  return out
}

/** Where the vias of a fence would go along its guides, before any check: one row each side asked for. */
function fenceSpots(guides: Guide[], s: FenceSettings): Vec2[] {
  const r = s.diameter / 2
  const segs: GuideSeg[] = []
  const grid = new CellGrid(2)
  for (const g of guides) {
    const n = g.pts.length
    const count = g.closed ? n : n - 1
    for (let i = 0; i < count; i++) {
      const seg = { a: g.pts[i], b: g.pts[(i + 1) % n], reach: g.halves[i] + s.gap + r }
      const box = expandBox(expandBox(emptyBox(), seg.a, seg.reach), seg.b, seg.reach)
      grid.add(segs.length, box)
      segs.push(seg)
    }
  }
  const clear = (p: Vec2) => !grid.some({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, (k) => pointSegmentDistance(p, segs[k].a, segs[k].b) < segs[k].reach - EPS)
  const step = Math.min(0.02, s.pitch / 20)
  const out: Vec2[] = []
  for (const g of guides) {
    if (g.pts.length < 2) continue
    for (const side of g.sides) {
      const row = rawRow(g, side, (i) => g.halves[i] + s.gap + r + MARGIN)
      for (const run of runsOf(sample(row, g.closed, step), g.closed, clear, step)) out.push(...spotsAlong(run, s.pitch))
    }
  }
  return out
}

// ---------- checks ----------

const testers = new WeakMap<FillPolygon, (p: Vec2) => boolean>()
const inFill = (poly: FillPolygon, p: Vec2) => {
  let t = testers.get(poly)
  if (!t) testers.set(poly, (t = fillTester(poly)))
  return t(p)
}

/** Whether a fence is worth asking for: there is something to follow. */
export function fenceGuidesFound(project: Project, along: FenceAlong): boolean {
  return guidesOf(project, along, "both").some((g) => g.pts.length >= 2)
}

/**
 * The vias of a fence, without adding them: each spot along the rows checked against the board's copper (`analysis`, of the project as it is),
 * its holes, its edge, its keepouts and the pours of the fence's net. A spot that fails is left out, with why. The vias of the fences in
 * `replacing` are as good as gone: a fence laid again where one is (`fencesInTheWay`) is not kept out by the one it replaces.
 */
export function planViaFence(project: Project, analysis: PcbAnalysis, along: FenceAlong, s: FenceSettings, replacing?: ReadonlySet<string>): FencePlan {
  const fence = uid("f")
  const plan: FencePlan = { fence, vias: [], skipped: [] }
  if (!(s.pitch > 0) || !(s.diameter > 0) || !(s.drill > 0) || s.drill >= s.diameter || !(s.gap >= 0)) return plan
  const spots = fenceSpots(guidesOf(project, along, s.sides), s)
  if (!spots.length) return plan

  const rules = project.rules
  const r = s.diameter / 2
  const layers = [...copperLayers(project.board)]
  const sch = getConnectivity(project)
  const netId = sch.nets.find((n) => n.name === s.net)?.id ?? null
  const names = new Map(sch.nets.map((n) => [n.id, n.name]))
  const classes = classIndex(rules)
  const netOf = (it: CopperItem): string | null => {
    const island = analysis.island.get(it.id)
    const id = island === undefined ? null : (analysis.islandNet.get(island) ?? null)
    return id ?? ("netId" in it ? (it.netId ?? null) : null)
  }

  // The board's copper near each spot, by a grid of its boxes, less the vias of the fences replaced.
  const gone = replacing?.size ? new Set(project.vias.filter((v) => v.fence && replacing.has(v.fence)).map((v) => v.id)) : null
  const items = analysis.items.filter((it) => it.kind !== "zone" && !(gone && it.kind === "via" && gone.has(it.viaId)))
  const near = new CellGrid(2)
  items.forEach((it, i) => near.add(i, it.box))
  const reachOut = r + items.reduce((m, it) => (it.kind === "pad" && it.pad.clearance ? Math.max(m, it.pad.clearance) : m), classes.worst)

  // Every hole: the vias' drills and the pads' (a slot as the line between its ends; mounting holes are pads of the board's).
  const holes: { a: Vec2; b: Vec2; r: number }[] = []
  for (const v of project.vias) if (v.kind !== "micro" && !gone?.has(v.id)) holes.push({ a: v, b: v, r: v.drill / 2 })
  for (const it of items) {
    if (it.kind !== "pad" || !it.pad.holeDiameter) continue
    const ends = slotEnds(it.pad)
    const c = holeCentre(it.pad)
    holes.push({ a: ends?.[0] ?? c, b: ends?.[1] ?? c, r: it.pad.holeDiameter / 2 })
  }
  const holeGrid = new CellGrid(2)
  holes.forEach((h, i) => holeGrid.add(i, expandBox(expandBox(emptyBox(), h.a, h.r), h.b, h.r)))

  const keepouts = [...new Set(layers.flatMap((l) => keepoutsFor(project, "vias", l)))].map(zoneArea).filter((a): a is ZoneArea => !!a)
  const fills = analysis.zoneFills.filter((f) => f.netName === s.net)
  const placed = new CellGrid(2)
  const placedAt: Vec2[] = []
  const spacing = Math.max(s.diameter, s.drill + rules.holeClearance)

  const why = (p: Vec2): FenceSkip | null => {
    const box: Box = { minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r }
    const via: CopperItem = { kind: "via", id: "fence", viaId: "fence", at: p, diameter: s.diameter, layers, box }
    if (itemEdgeDistance(project.board, via) < rules.edgeClearance - 1e-4) return "edge"
    const wide = { minX: box.minX - reachOut, minY: box.minY - reachOut, maxX: box.maxX + reachOut, maxY: box.maxY + reachOut }
    const blocked = near.some(wide, (i) => {
      const it = items[i]
      const net = netOf(it)
      if (net !== null && net === netId) return (it.kind === "pad" || it.kind === "via") && itemDistance(via, it, 1e-6) <= 0
      const part = it.kind === "pad" ? it.pad.componentId : null
      const need = Math.max(classes.pair(s.net, net && net !== "short" ? (names.get(net) ?? null) : null, null, part), it.kind === "pad" ? (it.pad.clearance ?? 0) : 0)
      return itemDistance(via, it, need) < need - 1e-4
    })
    if (blocked) return "clearance"
    const reachHole = s.drill / 2 + rules.holeClearance
    const hb = { minX: p.x - reachHole, minY: p.y - reachHole, maxX: p.x + reachHole, maxY: p.y + reachHole }
    if (holeGrid.some(hb, (i) => pointSegmentDistance(p, holes[i].a, holes[i].b) - holes[i].r - s.drill / 2 < rules.holeClearance - 1e-4)) return "hole"
    if (keepouts.some((a) => areaDistance(a, p, r) < r)) return "keepout"
    if (placed.some({ minX: p.x - spacing, minY: p.y - spacing, maxX: p.x + spacing, maxY: p.y + spacing }, (i) => dist(placedAt[i], p) < spacing - 1e-6)) return "spacing"
    // Last, as copper of another net or a hole is also where the pour is not: the reason given is the one to fix.
    if (!fills.some((f) => f.polygons.some((poly) => inFill(poly, p)))) return "pour"
    return null
  }

  for (const p of spots) {
    const at = { x: round(p.x), y: round(p.y) }
    const bad = why(at)
    if (bad) {
      plan.skipped.push({ at, why: bad })
      continue
    }
    placed.add(placedAt.length, { minX: at.x, minY: at.y, maxX: at.x, maxY: at.y })
    placedAt.push(at)
    plan.vias.push({ id: uid("v"), x: at.x, y: at.y, diameter: s.diameter, drill: s.drill, routedNet: s.net, fence })
  }
  return plan
}

/**
 * The fences already on the board that a fence's vias would land on (a via's copper or drill too near one of theirs): the fence along the
 * same trace or edge, laid again with other settings. Plan with every fence `replacing` to find them, as the old fence keeps the new one's
 * spots out otherwise.
 */
export function fencesInTheWay(project: Pick<Project, "vias" | "rules">, vias: readonly Via[]): Set<string> {
  const out = new Set<string>()
  if (!vias.length) return out
  const grid = new CellGrid(2)
  vias.forEach((v, i) => grid.add(i, { minX: v.x, minY: v.y, maxX: v.x, maxY: v.y }))
  const hc = project.rules.holeClearance
  const widest = Math.max(...vias.map((v) => v.diameter))
  for (const v of project.vias) {
    if (!v.fence || out.has(v.fence)) continue
    const reach = Math.max(v.diameter, widest) + hc
    const near = { minX: v.x - reach, minY: v.y - reach, maxX: v.x + reach, maxY: v.y + reach }
    if (grid.some(near, (i) => dist(vias[i], v) < Math.max((vias[i].diameter + v.diameter) / 2, (vias[i].drill + v.drill) / 2 + hc) - 1e-6)) out.add(v.fence)
  }
  return out
}

/** The project with a fence's vias added, and the fences it replaces taken out: one edit, so one undo step. */
export function addViaFence(project: Project, plan: FencePlan, replacing?: ReadonlySet<string>): Project {
  const kept = replacing?.size ? project.vias.filter((v) => !v.fence || !replacing.has(v.fence)) : project.vias
  return plan.vias.length || kept !== project.vias ? { ...project, vias: [...kept, ...plan.vias] } : project
}

/** The vias of a fence, by its id. */
export const fenceVias = (project: Pick<Project, "vias">, fence: string): Via[] => project.vias.filter((v) => v.fence === fence)

/** The project with every via of a fence gone. */
export function removeViaFence(project: Project, fence: string): { project: Project; removed: number } {
  const vias = project.vias.filter((v) => v.fence !== fence)
  const removed = project.vias.length - vias.length
  return { project: removed ? { ...project, vias } : project, removed }
}

/** A fence's first settings: ground (else the first poured net), the net's via size, the clearance from what it follows, a pitch of about three vias. */
export function fenceDefaults(project: Project, along: FenceAlong, analysis?: PcbAnalysis): FenceSettings {
  const sch = getConnectivity(project)
  const poured = project.zones.filter((z) => z.net && !z.keepout).map((z) => z.net as string)
  const net = groundNetOf(sch.nets) ?? poured[0] ?? sch.nets.find((n) => n.pins.length)?.name ?? ""
  const v = classValues(project.rules, net)
  const rules = project.rules
  if (along.kind === "traces") {
    const names = new Map(sch.nets.map((n) => [n.id, n.name]))
    const traceNets = new Set(along.ids.map((id) => names.get(analysis?.traceNet.get(id) ?? "") ?? project.traces.find((t) => t.id === id)?.net ?? null))
    const clearance = Math.max(rules.pourClearance, ...[...traceNets].map((n) => classIndex(rules).pair(net, n)))
    return { net, pitch: Math.max(round(v.viaDiameter * 3, 1), 0.5), gap: round(clearance, 3), diameter: v.viaDiameter, drill: v.viaDrill, sides: "both" }
  }
  const gap = along.kind === "hole" ? rules.pourClearance : rules.edgeClearance
  return { net, pitch: Math.max(2, round(v.viaDiameter * 5, 1)), gap: round(gap, 3), diameter: v.viaDiameter, drill: v.viaDrill, sides: "both" }
}

/** How a plan's left-out spots read: "3 too near other copper, 2 off the pour". */
export function skippedSentence(skipped: FencePlan["skipped"]): string {
  const words: Record<FenceSkip, string> = {
    clearance: "too near other copper",
    hole: "too near a hole",
    edge: "too near the board edge",
    keepout: "in a keepout",
    pour: "outside the pour",
    spacing: "too near another fence via",
  }
  const counts = new Map<FenceSkip, number>()
  for (const s of skipped) counts.set(s.why, (counts.get(s.why) ?? 0) + 1)
  return [...counts].map(([k, n]) => `${n} ${words[k]}`).join(", ")
}
