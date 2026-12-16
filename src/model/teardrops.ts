import { dist, pointSegmentDistance, round, type Box } from "../lib/geometry"
import { isArcTrace } from "./arcTracks"
import { pinKey } from "./connectivity"
import { getConnectivity, sameSchematic } from "./connectivityCache"
import { pcbPads, type WorldPad } from "./instances"
import { padBox, pointPadDistance } from "./padDistance"
import { onBoard } from "./partFlags"
import { resolvedComponents } from "./ruleAreas"
import { DEFAULT_TEARDROPS } from "./rules"
import { copperLayers, viaDiameterOn, viaLayers } from "./stack"
import type { CopperLayer, DesignRules, Project, TeardropRules, Trace, Vec2, Via, Zone } from "./types"
import { polygonPath } from "./zones"

// Teardrops: a flare of copper where a track ends on a pad or a via, which keeps the joint whole when the drill wanders or the copper is etched thin.
// Each is a teardrop zone of its own (`Zone.teardrop` "padvia"), as KiCad makes them, so the fill, Checks, the views and every export already know it:
// it joins its pad solidly, keeps its clearance from other nets and is plotted as copper. The board's rule (`DesignRules.teardrops`) says where they go and
// how big; a pad or a via can say otherwise. They are made again after every edit that could move them (`settleTeardrops`, run by `settleEdit`), so a track
// dragged, rerouted or removed takes its teardrops with it. The editor's own are told apart by their id (`tear0_<trace>` at a track's start, `tear1_` at its
// end): a teardrop brought in from KiCad is left as it was, until the board's rule is first switched on and the editor's take their place.

export { DEFAULT_TEARDROPS }

/** No teardrop on a track as wide as 90% of its pad's size, where it would add nothing (KiCad's `filter_ratio`). */
const FILTER_RATIO = 0.9
/** The thinnest copper a teardrop's fill keeps: KiCad's, small enough that the fill keeps the flare's sharp tip. */
export const TEARDROP_MIN_WIDTH = 0.0254
/** A teardrop shorter than this along its track is not made (mm). */
const MIN_LENGTH = 0.02
/** Points along each curved side. */
const CURVE_STEPS = 8
const CELL = 2

/** Whether the zone is one of the editor's own teardrops, which `settleTeardrops` makes and replaces. */
export const isMadeTeardrop = (z: Pick<Zone, "id" | "teardrop">): boolean => z.teardrop === "padvia" && /^tear[01]_/.test(z.id)

const madeId = (trace: Trace, end: 0 | 1) => `tear${end}_${trace.id}`

/** The board's rule with every size filled in, whether or not it is on. */
export const teardropSettings = (rules: Pick<DesignRules, "teardrops">): TeardropRules => rules.teardrops ?? DEFAULT_TEARDROPS

/** Whether the board's rule makes teardrops anywhere. */
export const boardTeardropsOn = (rules: Pick<DesignRules, "teardrops">): boolean => !!(rules.teardrops?.pads || rules.teardrops?.vias)

/** Whether teardrops are made anywhere on the board: by its rule, or by a pad or a via that asks for them. */
export function teardropsWanted(project: Project): boolean {
  if (boardTeardropsOn(project.rules)) return true
  return project.vias.some((v) => v.teardrops === true) || project.components.some((c) => c.teardrops && Object.values(c.teardrops).includes(true))
}

// ---------- where a track ends ----------

interface PadTarget {
  kind: "pad"
  /** The pad as it is on the track's layer (a pad stack's own shape there). */
  pad: WorldPad
  net: string | null
  on: boolean
}
interface ViaTarget {
  kind: "via"
  via: Via
  diameter: number
  on: boolean
}
type Target = PadTarget | ViaTarget

class Grid<T> {
  private cells = new Map<string, T[]>()
  add(box: Box, item: T) {
    for (let x = Math.floor(box.minX / CELL); x <= Math.floor(box.maxX / CELL); x++) {
      for (let y = Math.floor(box.minY / CELL); y <= Math.floor(box.maxY / CELL); y++) {
        const k = `${x},${y}`
        const list = this.cells.get(k)
        if (list) list.push(item)
        else this.cells.set(k, [item])
      }
    }
  }
  at(p: Vec2): readonly T[] {
    return this.cells.get(`${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`) ?? []
  }
}

interface Board {
  pads: Grid<{ pad: WorldPad; layer: CopperLayer; net: string | null; on: boolean }>
  vias: Grid<{ via: Via; layers: CopperLayer[]; on: boolean }>
}

function boardOf(project: Project): Board {
  const rule = project.rules.teardrops
  const count = copperLayers(project.board).length
  const sch = getConnectivity(project)
  const netName = new Map(sch.nets.map((n) => [n.id, n.name]))
  const pads: Board["pads"] = new Grid()
  for (const c of resolvedComponents(project)) {
    if (!c.pcb.placed || !onBoard(c)) continue
    pcbPads(c, count).forEach((pad, i) => {
      if (pad.plated === false) return
      const id = pad.pin ? sch.pinNet.get(pinKey(c.id, pad.pin)) : undefined
      const net = id ? (netName.get(id) ?? null) : null
      const on = c.teardrops?.[String(i)] ?? !!rule?.pads
      for (const layer of pad.layers) {
        const shape = pad.variants?.[layer] ?? pad
        pads.add(padBox(shape), { pad: shape, layer, net, on })
      }
    })
  }
  const vias: Board["vias"] = new Grid()
  for (const via of project.vias) {
    const r = via.diameter / 2
    vias.add({ minX: via.x - r, minY: via.y - r, maxX: via.x + r, maxY: via.y + r }, { via, layers: viaLayers(project.board, via), on: via.teardrops ?? !!rule?.vias })
  }
  return { pads, vias }
}

/** What a track's end at `p` on `layer` lands on: a pad first (the nearest centre when it is in two), then a via. */
function targetAt(board: Board, p: Vec2, layer: CopperLayer): Target | null {
  let best: PadTarget | null = null
  let bestD = Infinity
  for (const e of board.pads.at(p)) {
    if (e.layer !== layer || pointPadDistance(p, e.pad) > 1e-9) continue
    const d = dist(p, e.pad)
    if (d < bestD) {
      bestD = d
      best = { kind: "pad", pad: e.pad, net: e.net, on: e.on }
    }
  }
  if (best) return best
  for (const e of board.vias.at(p)) {
    if (!e.layers.includes(layer)) continue
    const diameter = viaDiameterOn(e.via, layer)
    if (dist(p, e.via) <= diameter / 2 + 1e-9) return { kind: "via", via: e.via, diameter, on: e.on }
  }
  return null
}

// ---------- the nets of tracks that end on vias ----------

/**
 * The net of each track from what it touches: pads at its ends, vias, other tracks it ends on, and the nets the copper says it is on. Only a teardrop on a
 * via asks (a pad says its own net), and a via of a board drawn here names none. A track whose copper reaches two nets has none.
 */
function trackNets(project: Project, board: Board): (traceIndex: number) => string | null {
  const traces = project.traces
  const n = traces.length
  const parent = Array.from({ length: n + project.vias.length }, (_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  const join = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[ra] = rb
  }
  const seeds: (string | null)[] = new Array(parent.length).fill(null)
  const viaIndex = new Map(project.vias.map((v, j) => [v.id, n + j]))
  project.vias.forEach((v, j) => (seeds[n + j] = v.routedNet ?? v.net ?? null))
  const segments = new Grid<{ t: number; a: Vec2; b: Vec2 }>()
  traces.forEach((t, i) => {
    if (t.net) seeds[i] = t.net
    const r = t.width / 2
    for (let k = 1; k < t.points.length; k++) {
      const a = t.points[k - 1]
      const b = t.points[k]
      segments.add({ minX: Math.min(a.x, b.x) - r, minY: Math.min(a.y, b.y) - r, maxX: Math.max(a.x, b.x) + r, maxY: Math.max(a.y, b.y) + r }, { t: i, a, b })
    }
  })
  const extra: [number, string][] = []
  traces.forEach((t, i) => {
    if (t.points.length < 2) return
    for (const p of [t.points[0], t.points[t.points.length - 1]]) {
      const hit = targetAt(board, p, t.layer)
      if (hit?.kind === "pad" && hit.net) extra.push([i, hit.net])
      if (hit?.kind === "via") join(i, viaIndex.get(hit.via.id)!)
      for (const s of segments.at(p)) {
        if (s.t === i || traces[s.t].layer !== t.layer) continue
        if (pointSegmentDistance(p, s.a, s.b) <= traces[s.t].width / 2 + 1e-6) join(i, s.t)
      }
    }
  })
  const nets = new Map<number, string | null>()
  const give = (i: number, net: string | null) => {
    if (!net) return
    const root = find(i)
    const had = nets.get(root)
    if (had === undefined) nets.set(root, net)
    else if (had !== net) nets.set(root, null)
  }
  seeds.forEach((net, i) => give(i, net))
  for (const [i, net] of extra) give(i, net)
  return (i) => nets.get(find(i)) ?? null
}

// ---------- the shape ----------

/**
 * The outline of a teardrop where the track `points` (starting at its end on the pad) leaves the pad `inside` says is the pad's copper, of the pad's
 * `size` (its smaller side, a via's diameter), centred at `centre`; null where none fits (a track as wide as the pad, one that bends or ends too soon
 * after leaving it, a pad too narrow for the flare across the track).
 */
export function teardropOutline(points: readonly Vec2[], width: number, inside: (p: Vec2) => boolean, centre: Vec2, size: number, set: TeardropRules): Vec2[] | null {
  if (!(size > 0) || width >= FILTER_RATIO * size) return null
  // The segment the track leaves the pad on: every point before it is inside.
  let k = 0
  while (k < points.length - 1 && inside(points[k + 1])) k++
  if (k >= points.length - 1) return null
  const a = points[k]
  const b = points[k + 1]
  const segLen = dist(a, b)
  if (segLen < 1e-6) return null
  const d = { x: (b.x - a.x) / segLen, y: (b.y - a.y) / segLen }
  const nrm = { x: -d.y, y: d.x }
  const at = (o: Vec2, u: number, v: number): Vec2 => ({ x: o.x + d.x * u + nrm.x * v, y: o.y + d.y * u + nrm.y * v })
  /** Where a ray from `o` (inside) along the track leaves the pad, as the distance along it; null when it has not left by `far`. */
  const exit = (o: Vec2, far: number): number | null => {
    if (inside(at(o, far, 0))) return null
    let lo = 0
    let hi = far
    for (let i = 0; i < 40 && hi - lo > 1e-7; i++) {
      const mid = (lo + hi) / 2
      if (inside(at(o, mid, 0))) lo = mid
      else hi = mid
    }
    return hi
  }
  const tE = exit(a, segLen)
  if (tE === null) return null
  const w = width / 2
  const length = Math.min(set.lengthRatio * size, set.maxLength, segLen - tE)
  let h = Math.min(set.widthRatio * size, set.maxWidth) / 2
  if (length < MIN_LENGTH || h <= w + 1e-4) return null
  // The flare starts across the track from the pad's centre (where the track passes it), or from the track's end inside the pad.
  const tc = (centre.x - a.x) * d.x + (centre.y - a.y) * d.y
  let tX = Math.min(tc, tE - 1e-4)
  if (!inside(at(a, tX, 0))) tX = 0
  const x = at(a, tX, 0)
  // As wide as fits inside the pad there.
  for (let i = 0; i < 16 && !(inside(at(x, 0, h)) && inside(at(x, 0, -h))); i++) h = w + (h - w) * 0.6
  if (h <= w + 1e-4 || !inside(at(x, 0, h)) || !inside(at(x, 0, -h))) return null
  const tip = tE - tX + length
  const far = tip + size + h
  const up = exit(at(x, 0, h), far)
  const down = exit(at(x, 0, -h), far)
  // The pad's edge across the flare must come well before its tip, or the flare would fold back on itself.
  if (up === null || down === null || Math.max(up, down) > tip - 0.25 * length) return null
  const side = (s: 1 | -1, from: number): Vec2[] => {
    const out: Vec2[] = []
    const steps = set.curved ? CURVE_STEPS : 1
    for (let i = 0; i <= steps; i++) {
      const f = i / steps
      // A curved side narrows as the square of the way along it, so it meets the track's edge along the track.
      const v = w + (h - w) * (set.curved ? (1 - f) * (1 - f) : 1 - f)
      out.push(at(x, from + (tip - from) * f, s * v))
    }
    return out
  }
  const left = side(1, up)
  const right = side(-1, down).reverse()
  const ring = [at(x, 0, h), ...left, ...right, at(x, 0, -h)]
  return ring.map((p) => ({ x: round(p.x, 4), y: round(p.y, 4) }))
}

const padSize = (pad: WorldPad): number => {
  if (pad.shape === "circle") return pad.width
  const o = pad.oriented
  return o ? Math.min(o.width, o.height) : Math.min(pad.width, pad.height)
}

// ---------- the board's teardrops ----------

/** The teardrops the board's rule and its pads and vias ask for, made fresh from its tracks, in the order of the tracks. */
export function makeTeardrops(project: Project): Zone[] {
  const set = teardropSettings(project.rules)
  const board = boardOf(project)
  let netOf: ((i: number) => string | null) | null = null
  const out: Zone[] = []
  project.traces.forEach((trace, i) => {
    if (trace.points.length < 2 || isArcTrace(trace)) return
    for (const end of [0, 1] as const) {
      const points = end === 0 ? trace.points : [...trace.points].reverse()
      const target = targetAt(board, points[0], trace.layer)
      if (!target?.on) continue
      let ring: Vec2[] | null
      let net: string | null
      if (target.kind === "pad") {
        const pad = target.pad
        ring = teardropOutline(points, trace.width, (p) => pointPadDistance(p, pad) <= 0, pad, padSize(pad), set)
        net = target.net
      } else {
        const { via, diameter } = target
        const r = diameter / 2
        ring = teardropOutline(points, trace.width, (p) => dist(p, via) <= r, via, diameter, set)
        net = trace.net ?? via.routedNet ?? via.net ?? (netOf ??= trackNets(project, board))(i)
      }
      if (!ring || !net) continue
      out.push({ id: madeId(trace, end), net, layer: trace.layer, outline: [polygonPath(ring)], teardrop: "padvia", clearance: project.rules.clearance, minWidth: TEARDROP_MIN_WIDTH })
    }
  })
  return out
}

const sameZone = (a: Zone, b: Zone) => JSON.stringify(a) === JSON.stringify(b)

/**
 * The project with its teardrops as its rule and its copper make them now: the editor's own are replaced (a locked one stays as it is), and with
 * `adopt` the unlocked teardrops brought in from KiCad at pads and vias go too, for the editor's take their place. The very same project comes back
 * when nothing changed, and an unchanged teardrop stays the same object.
 */
export function withTeardrops(project: Project, adopt = false): Project {
  const made = teardropsWanted(project) ? makeTeardrops(project) : []
  const old = new Map<string, Zone>()
  const kept: Zone[] = []
  let dropped = false
  for (const z of project.zones) {
    if (isMadeTeardrop(z) && !z.locked) old.set(z.id, z)
    else if (adopt && z.teardrop === "padvia" && !z.locked) dropped = true
    else kept.push(z)
  }
  const keptIds = new Set(kept.map((z) => z.id))
  const fresh = made.filter((z) => !keptIds.has(z.id)).map((z) => {
    const was = old.get(z.id)
    return was && sameZone(was, z) ? was : z
  })
  const before = project.zones.filter((z) => old.has(z.id))
  if (!dropped && fresh.length === before.length && fresh.every((z, i) => z === before[i])) return project
  return { ...project, zones: [...kept, ...fresh] }
}

/** How many of the board's zones are teardrops, the editor's own and the rest. */
export function teardropCount(project: Pick<Project, "zones">): { made: number; other: number } {
  let made = 0
  let other = 0
  for (const z of project.zones) {
    if (!z.teardrop) continue
    if (isMadeTeardrop(z)) made++
    else other++
  }
  return { made, other }
}

/**
 * What every edit is finished with (`settleEdit`): the board's teardrops made again when anything they hang on changed (the tracks, the vias, the parts,
 * their lands, the nets, the rules) or the zones did (an unlocked teardrop edited or deleted by hand comes back as made), on a board that has any to make or had some made. Switching the board's rule on takes the place of the teardrops
 * brought in from KiCad; switching every teardrop off removes the editor's. An edit that touched none of it costs nothing.
 */
export function settleTeardrops(before: Project, made: Project): Project {
  const wanted = teardropsWanted(made)
  if (!wanted && !(teardropsWanted(before) || made.zones.some(isMadeTeardrop))) return made
  const same =
    before.traces === made.traces &&
    before.vias === made.vias &&
    before.components === made.components &&
    before.footprints === made.footprints &&
    before.zones === made.zones &&
    before.rules === made.rules &&
    before.board === made.board &&
    sameSchematic(before, made)
  if (same) return made
  return withTeardrops(made, boardTeardropsOn(made.rules) && !boardTeardropsOn(before.rules))
}

// ---------- what a pad or a via says for itself ----------

/** A pad's own teardrop choice, by its place in its part's land: `null` follows the board's rule. */
export function setPadTeardrops(project: Project, componentId: string, index: number, value: boolean | null): Project {
  const key = String(index)
  let changed = false
  const components = project.components.map((c) => {
    if (c.id !== componentId || (c.teardrops?.[key] ?? null) === value) return c
    changed = true
    const own = { ...c.teardrops }
    if (value === null) delete own[key]
    else own[key] = value
    const { teardrops: _t, ...rest } = c
    return Object.keys(own).length ? { ...rest, teardrops: own } : rest
  })
  return changed ? { ...project, updatedAt: Date.now(), components } : project
}

/** Vias' own teardrop choice: `null` follows the board's rule. */
export function setViaTeardrops(project: Project, viaIds: readonly string[], value: boolean | null): Project {
  const ids = new Set(viaIds)
  let changed = false
  const vias = project.vias.map((v) => {
    if (!ids.has(v.id) || (v.teardrops ?? null) === value) return v
    changed = true
    const { teardrops: _t, ...rest } = v
    return value === null ? rest : { ...rest, teardrops: value }
  })
  return changed ? { ...project, updatedAt: Date.now(), vias } : project
}

/** The board's rule with a change: a rule the board did not have starts from the defaults, switched off. */
export function setTeardropRules(project: Project, patch: Partial<TeardropRules>): Project {
  const teardrops: TeardropRules = { ...DEFAULT_TEARDROPS, pads: false, vias: false, ...project.rules.teardrops, ...patch }
  return { ...project, updatedAt: Date.now(), rules: { ...project.rules, teardrops } }
}
