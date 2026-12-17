import { boxesOverlap, round, samePoint, simplifyPolyline, type Box } from "../lib/geometry"
import { uid } from "../lib/id"
import { arcOf, isArcTrace } from "./arcTracks"
import type { SchematicConnectivity } from "./connectivity"
import { lengthStatuses } from "./lengthTargets"
import { cornerPercent, placeMeander, solveMeander, type MeanderCorner, type MeanderPiece, type MeanderShape, type MeanderSides, type MeanderStyle } from "./meander"
import { netLengths, type NetLength } from "./netLengths"
import { itemDistance, type CopperItem } from "./pcb"
import { ShoveWorld, traceSolids, type Solid } from "./shove/world"
import type { GenValue, PcbGroup, Project, Trace, Vec2 } from "./types"

// #433: length tuning. The tune tool (and Sakura's `set_net_class` tune) adds a meander (`meander.ts`) to a straight piece of a net's track until the net is the
// length it should be: a length given, else what its net class asks (`lengthTargets.ts`: the longest of the class when it matches lengths). The pattern
// stays on the track's layer, keeps the clearance of the net class to every other piece of copper (other nets', and its own net's other copper, so it never
// makes a junction), the board's edge clearance and out of keepouts, trying the other side, places along the track and lower bends before it gives up.
//
// A pattern is kept as KiCad keeps one: a group of its tracks with a `tuning_pattern` generator (`PcbGroup.gen`) that remembers the straight it replaced
// (`base_line`), the target and the settings, so the KiCad export writes a real tuning pattern, Checks compares the net with its target (`lengthFindings`),
// and tuning it again takes the old pattern out and puts the straight back before a new one is made, rather than stacking another on it.

/** What the tune tool makes: the target and the pattern's settings. A null amplitude or spacing is worked out from the track's width and clearance. */
export interface TuneSettings {
  /** The length to tune to, in mm; null: what the net's class asks (or the pattern's own target when tuning one again). */
  target: number | null
  amplitude: number | null
  spacing: number | null
  corner: MeanderCorner
  sides: MeanderSides
}

export const DEFAULT_TUNE_SETTINGS: TuneSettings = { target: null, amplitude: null, spacing: null, corner: "round", sides: "both" }

/** The board as the tuner reads it: the project, its connectivity, and from its analysis the copper items (pads, drawings) and the nets of tracks and vias. */
export interface TuneBoard {
  project: Project
  conn: SchematicConnectivity
  items: readonly CopperItem[]
  traceNet: ReadonlyMap<string, string | null>
  viaNet: ReadonlyMap<string, string | null>
}

export interface TuneResult {
  /** The board with the pattern; the same project when nothing was changed. */
  project: Project
  net: string | null
  /** The net's length before and after, in mm. */
  before: number
  after: number
  target: number | null
  /** `tuned`: at its target; `short`: a pattern went in but the net is still short of it; `none`: nothing was changed. */
  status: "tuned" | "short" | "none"
  message: string
  /** The groups of the patterns made. */
  groups: string[]
}

/** How close to its target a net counts as tuned (the points of a pattern are kept to 0.1 um, which moves its length by a few). */
export const TUNED_WITHIN = 0.005

const mm = (n: number) => `${Number(n.toFixed(3))} mm`

/** The bend a pattern on a track of this width reaches out by unless the tool says: 1 mm, or four widths of a wide track. */
export const defaultAmplitude = (width: number): number => Number(Math.max(1, 4 * width).toFixed(3))
/** The spacing of a pattern's legs unless the tool says: three track widths, and never less than the width and its clearance. */
export const defaultSpacing = (width: number, clearance: number): number => Number(Math.max(3 * width, width + clearance).toFixed(3))

/** The pattern's style for a track: the tool's numbers, or the defaults, the spacing never closer than the net's clearance between its legs' copper. */
export function tuneStyle(width: number, clearance: number, s: Pick<TuneSettings, "amplitude" | "spacing" | "corner" | "sides">): MeanderStyle {
  const spacing = Math.max(s.spacing ?? defaultSpacing(width, clearance), width + clearance)
  return { amplitude: Math.max(s.amplitude ?? defaultAmplitude(width), width), spacing, corner: s.corner, sides: s.sides }
}

const netNameOf = (conn: SchematicConnectivity, id: string | null | undefined): string | null => (id && id !== "short" ? (conn.nets.find((n) => n.id === id)?.name ?? null) : null)

/** The tuning pattern a track is in, if any. */
export function patternOf(project: Pick<Project, "groups">, traceId: string): PcbGroup | null {
  return project.groups?.find((g) => g.gen?.kind === "tuning_pattern" && g.members.includes(traceId)) ?? null
}

const ptOf = (v: GenValue | undefined): Vec2 | null => (v && typeof v === "object" && "xy" in v ? { x: v.xy[0], y: v.xy[1] } : null)

/** The straight a pattern stands in for: its `base_line`, else from its `origin` to its `end`. */
export function baseLineOf(g: PcbGroup): [Vec2, Vec2] | null {
  const p = g.gen?.props
  if (!p) return null
  const line = p.base_line
  if (line && typeof line === "object" && "pts" in line && line.pts.length >= 2) {
    const a = line.pts[0]
    const b = line.pts[line.pts.length - 1]
    return [
      { x: a[0], y: a[1] },
      { x: b[0], y: b[1] },
    ]
  }
  const a = ptOf(p.origin)
  const b = ptOf(p.end)
  return a && b ? [a, b] : null
}

/** What may be merged into one polyline: two straight tracks alike but for their points. */
const alike = (a: Trace, b: Trace) => !isArcTrace(a) && !isArcTrace(b) && a.layer === b.layer && Math.abs(a.width - b.width) < 1e-9 && a.net === b.net && !!a.locked === !!b.locked && !a.bare && !b.bare && !a.noNet && !b.noNet

/**
 * The board with a tuning pattern taken out and the straight it replaced put back, joined to the tracks on either side where they are straight tracks alike
 * (the track as it was before it was tuned), and the track that holds the straight now with the piece of it that is the straight. Null for a group that is
 * not a tuning pattern, or that does not say its straight.
 */
export function removePattern(project: Project, groupId: string): { project: Project; trace: string; seg: number } | null {
  const g = project.groups?.find((x) => x.id === groupId)
  const line = g ? baseLineOf(g) : null
  if (!g?.gen || g.gen.kind !== "tuning_pattern" || !line) return null
  const [a, b] = line
  const members = new Set(g.members)
  const own = project.traces.filter((t) => members.has(t.id))
  const model = own.find((t) => !isArcTrace(t)) ?? own[0]
  const layer = g.gen.layer
  const width = model?.width ?? (typeof g.gen.props.last_track_width === "number" ? g.gen.props.last_track_width : 0.25)
  let traces = project.traces.filter((t) => !members.has(t.id))
  const endsAt = (t: Trace, p: Vec2) => t.layer === layer && (samePoint(t.points[0], p) || samePoint(t.points[t.points.length - 1], p))
  const one = (p: Vec2) => {
    const at = traces.filter((t) => endsAt(t, p))
    return at.length === 1 ? at[0] : null
  }
  const before = one(a)
  const after = one(b)
  const straight: Trace = { ...(model ? stripped(model) : {}), id: uid("t"), layer, width, points: [a, b] }
  let kept: Trace
  const toEnd = (t: Trace, p: Vec2) => (samePoint(t.points[t.points.length - 1], p) ? t.points : [...t.points].reverse())
  if (before && after && before !== after && alike(before, straight) && alike(after, straight)) {
    kept = { ...before, points: simplifyPolyline([...toEnd(before, a), ...[...toEnd(after, b)].reverse()]) }
    traces = traces.filter((t) => t.id !== after.id).map((t) => (t.id === before.id ? kept : t))
  } else if (before && alike(before, straight)) {
    kept = { ...before, points: simplifyPolyline([...toEnd(before, a), b]) }
    traces = traces.map((t) => (t.id === before.id ? kept : t))
  } else if (after && alike(after, straight)) {
    kept = { ...after, points: simplifyPolyline([a, ...[...toEnd(after, b)].reverse()]) }
    traces = traces.map((t) => (t.id === after.id ? kept : t))
  } else {
    kept = straight
    traces = [...traces, straight]
  }
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  const seg = segmentAt(kept.points, mid)
  const merged = before && after && kept.id === before.id && !traces.some((t) => t.id === after.id) ? after.id : null
  const groups = (project.groups ?? [])
    .filter((x) => x.id !== groupId)
    .map((x) => {
      const m = x.members.filter((id) => id !== groupId && !members.has(id) && id !== merged)
      return m.length === x.members.length ? x : { ...x, members: m }
    })
    .filter((x) => x.members.length)
  const { groups: _old, ...rest } = project
  return { project: { ...rest, ...(groups.length ? { groups } : {}), traces, updatedAt: Date.now() }, trace: kept.id, seg }
}

/** A track's own fields but its id, points and arc: what the pieces cut from it keep. */
function stripped(t: Trace): Omit<Trace, "id" | "points"> {
  const { id: _id, points: _points, arc: _arc, ...rest } = t
  return rest
}

/** The piece of a polyline a point is on (the nearest). */
function segmentAt(points: readonly Vec2[], p: Vec2): number {
  let best = 0
  let bestD = Infinity
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]
    const b = points[i + 1]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const l2 = dx * dx + dy * dy
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
    const d = Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y)
    if (d < bestD) [best, bestD] = [i, d]
  }
  return best
}

const grow = (b: Box, d: number): Box => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d })

/** Whether two solids are closer than the clearance their nets keep: of any nets, its own included, so a pattern never touches other copper. */
function tooNear(world: ShoveWorld, a: Solid, b: Solid): boolean {
  if (!a.layers.some((l) => b.layers.includes(l))) return false
  const need = world.clearance(a, b)
  if (!boxesOverlap(grow(a.box, need), b.box)) return false
  return itemDistance(a.item, b.item, need) < need - world.slack
}

/** A piece of pattern as a track of `t`'s, for the checks and the board. */
const pieceTrace = (p: MeanderPiece, t: Trace, id: string): Trace => ({ ...stripped(t), id, points: p.points, ...(p.kind === "arc" ? { arc: true as const } : {}) })

/** Whether a pattern's pieces keep clear of every other piece of copper, the board's edge and the keepouts. `own` are the track's other pieces. */
function clearOf(world: ShoveWorld, pieces: MeanderPiece[], t: Trace, own: readonly Solid[], netId: string): boolean {
  const solids = pieces.flatMap((p, k) => traceSolids(pieceTrace(p, t, `tune~${k}`), netId, "tune"))
  const self = `t:${t.id}`
  for (const s of solids) {
    if (!world.clearOfEdge(s)) return false
    let hit = false
    world.near(grow(s.box, world.reach), (o) => {
      if (!hit && o.owner !== self && tooNear(world, s, o)) hit = true
    })
    if (hit) return false
    for (const o of own) if (tooNear(world, s, o)) return false
  }
  return world.clearOfKeepouts(solids)
}

/** A pattern that fits on a piece of track. */
interface Placed {
  pieces: MeanderPiece[]
  shape: MeanderShape
  reached: boolean
  style: MeanderStyle
  side: 1 | -1
}

/** Where along a piece of `length` mm the middle of a pattern may go, from `want` outward: up to 25 places. */
function places(want: number, lo: number, hi: number, step: number): number[] {
  const out = [Math.min(hi, Math.max(lo, want))]
  const n = Math.min(24, Math.ceil((hi - lo) / Math.max(step, 1e-3)))
  for (let k = 1; k <= n && out.length < 25; k++) {
    for (const s of [out[0] + k * step, out[0] - k * step]) if (s >= lo - 1e-9 && s <= hi + 1e-9) out.push(s)
  }
  return out
}

/**
 * The pattern that adds `extra` mm to piece `seg` of track `t`, its middle as near `at` (or the piece's middle) as it can be and clear of everything: the
 * style asked first, lower and lower bends, then the other sides. The most it can add when `extra` does not fit (`reached` false). Null when none fits.
 */
function placeOn(world: ShoveWorld, t: Trace, seg: number, netId: string, netName: string, at: Vec2 | null, extra: number, style: MeanderStyle): Placed | null {
  const p = t.points[seg]
  const q = t.points[seg + 1]
  const length = Math.hypot(q.x - p.x, q.y - p.y)
  if (!p || !q || length < 1e-6) return null
  const dir = { x: (q.x - p.x) / length, y: (q.y - p.y) / length }
  // the straight kept at each end of the piece, where it bends or meets a pad: the pattern's copper stays its clearance from it
  const margin = t.width + world.classes.clearanceOf(netName)
  const room = length - 2 * margin
  if (room <= 0) return null
  const want = at ? (at.x - p.x) * dir.x + (at.y - p.y) * dir.y : length / 2
  const own = traceSolids(t, netId).filter((s) => !(s.item.kind === "segment" && s.item.index === seg))
  const other: MeanderSides = style.sides === "both" ? "one" : "both"
  for (const sides of [style.sides, other]) {
    for (const k of [1, 0.75, 0.5, 0.35]) {
      const tried: MeanderStyle = { ...style, sides, amplitude: style.amplitude * k }
      const solved = solveMeander(extra, room, tried)
      if (!solved) continue
      const span = solved.shape.span
      const lo = margin + span / 2
      const hi = length - margin - span / 2
      if (hi < lo - 1e-9) continue
      for (const s of places(want, lo, Math.max(lo, hi), style.spacing)) {
        const origin = { x: p.x + dir.x * (s - span / 2), y: p.y + dir.y * (s - span / 2) }
        for (const side of [1, -1] as const) {
          const pieces = tidyPieces(placeMeander(solved.shape, origin, dir, side, round))
          if (pieces.length && clearOf(world, pieces, t, own, netId)) return { pieces, shape: solved.shape, reached: solved.reached, style: tried, side }
        }
      }
    }
  }
  return null
}

/** The pieces as tracks can hold them once rounded: a straight run with its doubled points taken out (and gone if nothing is left), an arc whose three points have come onto a line a straight. */
function tidyPieces(pieces: MeanderPiece[]): MeanderPiece[] {
  const out: MeanderPiece[] = []
  for (const p of pieces) {
    if (p.kind === "arc") {
      if (arcOf(p.points).circle) out.push(p)
      else out.push({ kind: "line", points: [p.points[0], p.points[2]] })
      continue
    }
    const points = simplifyPolyline(p.points)
    if (points.length >= 2) out.push({ kind: "line", points })
  }
  return out
}

/** The tracks of a pattern on the board: the track cut where the pattern starts and ends, the pattern's pieces between, and the group that holds them. */
function withPattern(project: Project, t: Trace, seg: number, placed: Placed, props: Record<string, GenValue>): { project: Project; group: string; ids: string[] } {
  const first = placed.pieces[0].points[0]
  const lastPiece = placed.pieces[placed.pieces.length - 1]
  const last = lastPiece.points[lastPiece.points.length - 1]
  const beforePts = simplifyPolyline([...t.points.slice(0, seg + 1), first])
  const afterPts = simplifyPolyline([last, ...t.points.slice(seg + 1)])
  const base = stripped(t)
  const made: Trace[] = []
  const hasBefore = beforePts.length >= 2
  if (hasBefore) made.push({ ...t, points: beforePts })
  const ids = placed.pieces.map(() => uid("t"))
  placed.pieces.forEach((p, k) => made.push({ ...base, id: ids[k], points: p.points, ...(p.kind === "arc" ? { arc: true as const } : {}) }))
  const afterId = hasBefore ? uid("t") : t.id
  if (afterPts.length >= 2) made.push({ ...base, id: afterId, points: afterPts })
  const traces = project.traces.flatMap((x) => (x.id === t.id ? made : [x]))
  const group: PcbGroup = { id: uid("gp"), name: "Tuning pattern", members: ids, gen: { kind: "tuning_pattern", layer: t.layer, props } }
  // A track in a group of the user's stays in it: so do the pieces cut from it, the pattern as a group in it.
  const groups = (project.groups ?? []).map((g) => (g.members.includes(t.id) ? { ...g, members: [...g.members, ...(afterId !== t.id ? [afterId] : []), group.id] } : g))
  return { project: { ...project, traces, groups: [...groups, group], updatedAt: Date.now() }, group: group.id, ids: [...ids, afterId] }
}

/** KiCad's words for the last tuning (`last_tuning`, "75.9800 mm (too short)"), and its status. */
const lastTuning = (after: number, status: "tuned" | "too_short") => `${after.toFixed(4)} mm (${status === "tuned" ? "tuned" : "too short"})`

/** What a pattern keeps of how it was made, by KiCad's names, so it can be tuned again and exported as KiCad's. A window (`min`, `max`) only for a length given by hand: a class's target is the class's to check. */
function patternProps(a: Vec2, b: Vec2, placed: Placed, t: Trace, net: string, target: number, after: number, window: { min: number; max: number } | null): Record<string, GenValue> {
  const s = placed.style
  const status = Math.abs(after - target) <= TUNED_WITHIN ? "tuned" : "too_short"
  return {
    tuning_mode: "single",
    base_line: { pts: [[a.x, a.y], [b.x, b.y]] },
    origin: { xy: [a.x, a.y] },
    end: { xy: [b.x, b.y] },
    corner_radius_percent: cornerPercent(s.corner),
    rounded: s.corner === "round",
    single_sided: s.sides === "one",
    initial_side: placed.side === 1 ? "left" : "right",
    max_amplitude: Number(s.amplitude.toFixed(4)),
    min_spacing: Number(s.spacing.toFixed(4)),
    target_length: Number(target.toFixed(4)),
    ...(window ? { target_length_min: Number(window.min.toFixed(4)), target_length_max: Number(window.max.toFixed(4)) } : {}),
    last_netname: net,
    last_track_width: t.width,
    last_status: status,
    last_tuning: lastTuning(after, status),
  }
}

/** Every net's length, by name. */
const lengthsOf = (b: TuneBoard): Map<string, NetLength> => new Map(netLengths(b.project, b.conn, b.traceNet, b.viaNet).map((l) => [l.net, l]))

/** What a net is tuned to, and the window a length given by hand is held to. */
interface Aim {
  target: number
  window: { min: number; max: number } | null
}

/**
 * What the net is tuned to: the length given, else its class's target, else (tuning a pattern again) the pattern's own; the pattern's own first when
 * `ownFirst` (Tune again, after its numbers were changed in the Inspector).
 */
function targetFor(b: TuneBoard, net: string, given: number | null, pattern: PcbGroup | null, lengths: ReadonlyMap<string, NetLength>, ownFirst = false): Aim | null {
  if (given !== null && given > 0) return { target: given, window: { min: given - 0.1, max: given + 0.1 } }
  const props = pattern?.gen?.props
  const own: Aim | null =
    typeof props?.target_length === "number" && props.target_length > 0
      ? { target: props.target_length, window: typeof props.target_length_min === "number" && typeof props.target_length_max === "number" ? { min: props.target_length_min, max: props.target_length_max } : null }
      : null
  if (ownFirst && own) return own
  const s = lengthStatuses(b.project, b.conn, lengths).get(net)
  if (s?.target != null) return { target: s.target, window: null }
  return own
}

const NO_TARGET = "Give a target length, or a length target on the net's class (Inspector, Net classes)"

/** The world the patterns keep clear in: the board's copper by its nets as the tuner has them. */
function worldOf(b: TuneBoard): ShoveWorld {
  const names = new Map(b.conn.nets.map((n) => [n.id, n.name]))
  return new ShoveWorld({ project: b.project, items: b.items, traceNet: b.traceNet, viaNet: b.viaNet, netName: (id) => (id ? (names.get(id) ?? null) : null) })
}

/** The board after an edit that made new tracks of a net: their net is the net (the analysis it came with knows only the old ids). */
function follow(b: TuneBoard, project: Project, netId: string, ids: readonly string[]): TuneBoard {
  const traceNet = new Map(b.traceNet)
  for (const id of ids) traceNet.set(id, netId)
  return { ...b, project, traceNet }
}

const none = (b: TuneBoard, net: string | null, before: number, target: number | null, message: string): TuneResult => ({ project: b.project, net, before, after: before, target, status: "none", message, groups: [] })

/** A pattern put down: the board with it, its group, the ids of the tracks it made (the pattern's and the track's piece after it), and the net's length now. */
interface Made {
  project: Project
  group: string
  ids: string[]
  after: number
}

/** A pattern on piece `seg` of track `t` that adds what the net lacks of `aim` (it is `now` mm), kept clear in `world`; null when none fits. */
function patternOn(b: TuneBoard, world: ShoveWorld, net: string, netId: string, t: Trace, seg: number, at: Vec2 | null, now: number, aim: Aim, style: Pick<TuneSettings, "amplitude" | "spacing" | "corner" | "sides">): Made | null {
  const placed = placeOn(world, t, seg, netId, net, at, aim.target - now, tuneStyle(t.width, world.classes.clearanceOf(net), style))
  if (!placed) return null
  const a = placed.pieces[0].points[0]
  const last = placed.pieces[placed.pieces.length - 1]
  const z = last.points[last.points.length - 1]
  const after = now + piecesLength(placed.pieces) - Math.hypot(z.x - a.x, z.y - a.y)
  const made = withPattern(b.project, t, seg, placed, patternProps(a, z, placed, t, net, aim.target, after, aim.window))
  return { ...made, after }
}

const NO_ROOM = "other copper, the board's edge or the track's own bends are too near. Try a longer straight piece, or lower bends"

/**
 * Tune a net by a pattern on one straight piece of its track: piece `seg` of track `traceId`, as near `at` as it fits (the tune tool's click). A track of a
 * tuning pattern is tuned again: the pattern goes and the straight it replaced comes back before the new one is made, with the tool's settings, or with
 * the pattern's own settings and target when `keepStyle` (the Inspector's Tune again). One edit; nothing is changed when no pattern fits or the net needs
 * no length.
 */
export function tuneTrack(board: TuneBoard, traceId: string, seg: number, at: Vec2 | null, settings: TuneSettings, opts: { keepStyle?: boolean } = {}): TuneResult {
  let b = board
  let t = b.project.traces.find((x) => x.id === traceId)
  if (!t) return none(b, null, 0, null, "That track is gone")
  const netId = b.traceNet.get(t.id) ?? null
  const net = netNameOf(b.conn, netId)
  if (!netId || !net) return none(b, null, 0, null, netId === "short" ? "This track shorts two nets: fix that first" : "This track is on no net")
  const was = lengthsOf(b)
  const before = was.get(net)?.total ?? 0
  const old = patternOf(b.project, t.id)
  let style: Pick<TuneSettings, "amplitude" | "spacing" | "corner" | "sides"> = settings
  let lengths = was
  if (old) {
    const back = removePattern(b.project, old.id)
    if (!back) return none(board, net, before, null, "This tuning pattern does not say which straight it replaced, so it cannot be tuned again: take it apart instead")
    if (opts.keepStyle) style = styleOf(old)
    b = follow(b, back.project, netId, [back.trace])
    t = back.project.traces.find((x) => x.id === back.trace)!
    seg = back.seg
    const line = baseLineOf(old)!
    at = { x: (line[0].x + line[1].x) / 2, y: (line[0].y + line[1].y) / 2 }
    lengths = lengthsOf(b)
  }
  if (isArcTrace(t)) return none(board, net, before, null, "Meanders go on a straight piece of track, not an arc")
  if (!t.points[seg + 1]) return none(board, net, before, null, "Pick a straight piece of the track")
  const now = lengths.get(net)?.total ?? 0
  const aim = targetFor(b, net, settings.target, old, lengths, opts.keepStyle)
  if (!aim) return none(board, net, before, null, `${net} is ${mm(before)}. ${NO_TARGET}`)
  if (aim.target - now <= TUNED_WITHIN) {
    // Tuning a pattern again to a length the net has without it: the pattern goes.
    if (old) return { project: b.project, net, before, after: now, target: aim.target, status: "tuned", message: `${net} is ${mm(now)} without meanders, at or past its ${mm(aim.target)} target: the pattern is taken out`, groups: [] }
    return none(board, net, before, aim.target, `${net} is ${mm(now)}, at or past its ${mm(aim.target)} target: meanders only add length`)
  }
  const made = patternOn(b, worldOf(b), net, netId, t, seg, at, now, aim, style)
  if (!made) return none(board, net, before, aim.target, `No room for meanders on this piece of ${net}: ${NO_ROOM}`)
  const exact = lengthsOf(follow(b, made.project, netId, made.ids)).get(net)?.total ?? made.after
  // A pattern drawn again says what the meanders add to the net without them ("75.6 mm to 81 mm"), not "81 mm to 81 mm".
  return result(made.project, net, old ? now : before, exact, aim.target, [made.group], "this piece")
}

const result = (project: Project, net: string, before: number, after: number, target: number, groups: string[], where: string): TuneResult => {
  const reached = Math.abs(after - target) <= TUNED_WITHIN
  const count = groups.length > 1 ? ` (${groups.length} patterns)` : ""
  return {
    project,
    net,
    before,
    after,
    target,
    status: reached ? "tuned" : "short",
    message: reached ? `${net}: ${mm(before)} to ${mm(after)}, its target${count}` : `${net}: ${mm(before)} to ${mm(after)}${count}, still ${mm(target - after)} short of ${mm(target)}: no more room for meanders on ${where}`,
    groups,
  }
}

/** The settings a pattern was made with, by KiCad's names. */
export function styleOf(g: PcbGroup): Pick<TuneSettings, "amplitude" | "spacing" | "corner" | "sides"> {
  const p = g.gen?.props ?? {}
  return {
    amplitude: typeof p.max_amplitude === "number" && p.max_amplitude > 0 ? p.max_amplitude : null,
    spacing: typeof p.min_spacing === "number" && p.min_spacing > 0 ? p.min_spacing : null,
    corner: p.rounded === false ? "chamfer" : "round",
    sides: p.single_sided === true ? "one" : "both",
  }
}

const piecesLength = (pieces: readonly MeanderPiece[]) =>
  pieces.reduce((sum, p) => {
    if (p.kind === "arc") {
      const a = arcOf(p.points)
      return sum + (a.circle ? a.circle.r * Math.abs(a.circle.sweep) : Math.hypot(p.points[2].x - p.points[0].x, p.points[2].y - p.points[0].y))
    }
    let s = 0
    for (let i = 1; i < p.points.length; i++) s += Math.hypot(p.points[i].x - p.points[i - 1].x, p.points[i].y - p.points[i - 1].y)
    return sum + s
  }, 0)

/** The most patterns one tuning of a net puts down. */
const MOST_PATTERNS = 8

/**
 * Tune a whole net: patterns on its longest straight pieces, one after another, until it reaches its target (the length given, else its class's). The net's
 * own patterns stay; a piece too short or too crowded is passed over. What the Inspector's Tune length and Sakura do.
 */
export function tuneNet(board: TuneBoard, net: string, settings: TuneSettings): TuneResult {
  const n = board.conn.nets.find((x) => x.name === net)
  if (!n) return none(board, null, 0, null, `No net named ${net}`)
  const lengths = lengthsOf(board)
  const before = lengths.get(net)?.total ?? 0
  const aim = targetFor(board, net, settings.target, null, lengths)
  if (!aim) return none(board, net, before, null, `${net} is ${mm(before)}. ${NO_TARGET}`)
  if (!board.project.traces.some((t) => board.traceNet.get(t.id) === n.id)) return none(board, net, before, aim.target, `${net} has no tracks to tune yet: route it first`)
  if (aim.target - before <= TUNED_WITHIN) return none(board, net, before, aim.target, `${net} is ${mm(before)}, at or past its ${mm(aim.target)} target: meanders only add length`)
  let b = board
  let now = before
  const groups: string[] = []
  const tried = new Set<string>()
  while (groups.length < MOST_PATTERNS && aim.target - now > TUNED_WITHIN) {
    // The net's straight pieces not tried yet, the longest first; the world is the board as it is after the last pattern.
    const pieces: { t: Trace; seg: number; key: string; length: number }[] = []
    for (const t of b.project.traces) {
      if (b.traceNet.get(t.id) !== n.id || isArcTrace(t) || patternOf(b.project, t.id)) continue
      for (let i = 0; i + 1 < t.points.length; i++) {
        const [p, q] = [t.points[i], t.points[i + 1]]
        const key = `${p.x},${p.y},${q.x},${q.y}`
        if (!tried.has(key)) pieces.push({ t, seg: i, key, length: Math.hypot(q.x - p.x, q.y - p.y) })
      }
    }
    pieces.sort((x, y) => y.length - x.length)
    const world = worldOf(b)
    let made: Made | null = null
    for (const p of pieces) {
      tried.add(p.key)
      made = patternOn(b, world, net, n.id, p.t, p.seg, null, now, aim, settings)
      if (made) break
    }
    if (!made) break
    groups.push(made.group)
    b = follow(b, made.project, n.id, made.ids)
    now = made.after
  }
  if (!groups.length) return none(board, net, before, aim.target, `No room for meanders on ${net}: every straight piece of it is too short or too crowded. Lower bends or a smaller spacing may fit`)
  const exact = lengthsOf(b).get(net)?.total ?? now
  return result(b.project, net, before, exact, aim.target, groups, "it")
}
