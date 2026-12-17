import { normalizeAngle, rotate90, round, type Box } from "../lib/geometry"
import { uid } from "../lib/id"
import { planConnect } from "./attach"
import { mountingHoles } from "./board"
import { blockFrames } from "./blocks"
import { dimensionBox, memberOfSelection, moveDimension, rotateDimension } from "./boardObjects"
import { bareName, pinKey, type SchematicConnectivity } from "./connectivity"
import { getConnectivity } from "./connectivityCache"
import { drawingBounds } from "./drawings"
import { selectionBounds } from "./groupMoves"
import { isPhysical, pcbCourtyard, schematicBounds, schematicPins } from "./instances"
import { labelBox } from "./labels"
import { findPart } from "./library"
import { labelTextFor } from "./netNames"
import { nextRef, partFollowers } from "./ops"
import { holds, paperOf } from "./paper"
import { derivedCopperNets } from "./pcb"
import { pasteItems } from "./schematicEdit"
import { commitOnUse, hasUse, isHierarchical, sheetView, symbolsOnSheet, useAt, usesOfSheet } from "./sheets"
import { mapShape } from "./shapes"
import { SCH_GRID } from "./symbols"
import { defaultTextId } from "./textCodec"
import { connectRail } from "./tidy/nets"
import type { BoardDimension, BoardGraphic, BoardText, ComponentInstance, PcbGroup, PinRef, Project, SheetPaper, Trace, Vec2, Via, Zone } from "./types"
import type { PathSeg, ShapePath } from "./shapes"
import { boardBox } from "./zones"

/**
 * Copy, paste, duplicate and arrays on the board (⌘C, ⌘V, ⌘D, Array…). A part on the board is a part of the schematic, so a copied part
 * comes back as a new part of the schematic too, with a reference of its own: pasted on its sheet by the schematic's own paste (`pasteItems`),
 * with what hangs off its pins alone (its power ports, its labels, the wires between the copied parts), beside the original.
 *
 * Nets, where the copy's pins land and its copper with them:
 * - A net that only joins copied pins is the copy's own new net. A label on it is given a new name (LED_A becomes LED_A_2), so the copy
 *   is not joined to the original; the copper on it lands on the new net.
 * - A net that reaches past the copy and that the schematic names (a supply, ground, a labelled signal) is joined: the copy's pin gets the
 *   port or label the original's had, or one drawn as Sakura's connect draws it. Its copper keeps the net.
 * - A net that reaches past the copy by wires alone (a microcontroller pin wired to the copied resistor) is not joined, since that would
 *   add a connection nobody drew: the copy's pin is left open, and the copied copper on that net is left out rather than kept as copper
 *   of no net touching the copy's pads.
 * Copper copied without parts (tracks, vias, zones on their own) keeps its nets.
 */

/** What ⌘C took from the board: the project as it was, the ids of what was picked, and the nets the copper was on then. */
export interface BoardClip {
  project: Project
  /** The parts picked on the board, by component id. */
  parts: string[]
  traces: string[]
  vias: string[]
  /** Zones with an outline of their own (a whole-board pour is not copied). */
  zones: string[]
  /** Board texts, by id. */
  texts: string[]
  graphics: string[]
  dimensions: string[]
  /** The net (by name) each copied track and via was on, from what it touches; null for none. */
  traceNets: Record<string, string | null>
  viaNets: Record<string, string | null>
  /** The box what was copied takes on the board. */
  box: Box
}

/** Where one copy goes: turned by `turn` degrees counter-clockwise about `about` (the board's origin when absent), then moved by (dx, dy). */
export interface Place {
  dx: number
  dy: number
  turn?: number
  about?: Vec2
}

export type BoardPasteResult = { ok: true; project: Project; selection: string[]; notes: string[] } | { ok: false; message: string }

export interface BoardCopyOptions {
  /** Memoised connectivity (the store's `getConnectivity`). */
  conn?: (p: Project) => SchematicConnectivity
}

const r6 = (n: number) => Math.round(n * 1e6) / 1e6 || 0
const ids = (sel: string[], prefix: string) => sel.filter((s) => s.startsWith(`${prefix}:`)).map((s) => s.slice(prefix.length + 1))

/**
 * What a selection on the board copies: its parts, tracks, vias, zones, texts, drawings and dimensions. `copper` is the nets of the
 * board's tracks and vias by net id (the live analysis's `traceNet` and `viaNet`); without it they are worked out from what they touch.
 * Null when nothing in the selection can be copied.
 */
export function boardClip(project: Project, selection: string[], copper?: { traceNet: Map<string, string | null>; viaNet: Map<string, string | null> }, o: BoardCopyOptions = {}): BoardClip | null {
  const have = <T extends { id: string }>(list: readonly T[] | undefined, want: string[]) => {
    const set = new Set(want)
    return (list ?? []).filter((x) => set.has(x.id)).map((x) => x.id)
  }
  const parts = have(project.components, ids(selection, "c")).filter((id) => isPhysical(findPart(project.components.find((c) => c.id === id)!.partId)))
  const traces = have(project.traces, ids(selection, "t"))
  const vias = have(project.vias, ids(selection, "v"))
  const zones = have(
    project.zones.filter((z) => z.outline?.length && !z.part),
    ids(selection, "z"),
  )
  const texts = have(project.texts, ids(selection, "x"))
  const graphics = have(project.graphics, ids(selection, "g"))
  const dimensions = have(project.dimensions, ids(selection, "m"))
  if (!parts.length && !traces.length && !vias.length && !zones.length && !texts.length && !graphics.length && !dimensions.length) return null
  const conn = (o.conn ?? getConnectivity)(project)
  const names = new Map(conn.nets.map((n) => [n.id, n.name]))
  const nets = copper ?? (traces.length || vias.length ? derivedCopperNets(project, conn) : { traceNet: new Map(), viaNet: new Map() })
  const named = (id: string | null | undefined) => (id ? (names.get(id) ?? null) : null)
  const traceNets: Record<string, string | null> = {}
  for (const id of traces) traceNets[id] = named(nets.traceNet.get(id))
  const viaNets: Record<string, string | null> = {}
  for (const id of vias) viaNets[id] = named(nets.viaNet.get(id))
  const sel = [...parts.map((id) => `c:${id}`), ...traces.map((id) => `t:${id}`), ...vias.map((id) => `v:${id}`), ...texts.map((id) => `x:${id}`), ...graphics.map((id) => `g:${id}`), ...dimensions.map((id) => `m:${id}`)]
  const box = selectionBounds(project, sel) ?? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const z of project.zones) {
    if (!zones.includes(z.id)) continue
    for (const p of z.outline!) for (const s of p.segs) for (const q of segPoints(s)) addPoint(box, q)
  }
  if (!(box.minX <= box.maxX)) return null
  return { project, parts, traces, vias, zones, texts, graphics, dimensions, traceNets, viaNets, box }
}

const addPoint = (b: Box, p: Vec2) => {
  b.minX = Math.min(b.minX, p.x)
  b.minY = Math.min(b.minY, p.y)
  b.maxX = Math.max(b.maxX, p.x)
  b.maxY = Math.max(b.maxY, p.y)
}

function segPoints(s: PathSeg): Vec2[] {
  switch (s.kind) {
    case "line":
      return [s.a, s.b]
    case "arc":
      return [s.start, s.mid, s.end]
    case "bezier":
      return [s.p0, s.c1, s.c2, s.p1]
    default:
      return [
        { x: s.c.x - s.rx, y: s.c.y - s.rx },
        { x: s.c.x + s.rx, y: s.c.y + s.rx },
      ]
  }
}

/** The middle of a box. */
export const boxMiddle = (b: Box): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 })

/** A place as a map of the board's points. */
export function placeMap(pl: Place): (p: Vec2) => Vec2 {
  const turn = normalizeAngle(pl.turn ?? 0)
  const about = pl.about ?? { x: 0, y: 0 }
  return (p) => {
    const r = turn ? rotate90({ x: p.x - about.x, y: p.y - about.y }, turn) : { x: p.x - about.x, y: p.y - about.y }
    return { x: r6(r.x + about.x + pl.dx), y: r6(r.y + about.y + pl.dy) }
  }
}

function mapSeg(s: PathSeg, f: (p: Vec2) => Vec2, turn: number): PathSeg {
  switch (s.kind) {
    case "line":
      return { kind: "line", a: f(s.a), b: f(s.b) }
    case "arc":
      return { kind: "arc", start: f(s.start), mid: f(s.mid), end: f(s.end) }
    case "bezier":
      return { kind: "bezier", p0: f(s.p0), c1: f(s.c1), c2: f(s.c2), p1: f(s.p1) }
    default:
      return { ...s, c: f(s.c), rot: s.rot + (turn * Math.PI) / 180 }
  }
}

const mapPaths = (paths: ShapePath[], f: (p: Vec2) => Vec2, turn: number): ShapePath[] => paths.map((p) => ({ ...p, segs: p.segs.map((s) => mapSeg(s, f, turn)) }))

/** A dimension where a place puts it: turned by quarter turns as the R key turns one, and at any other angle only carried round. */
function placeDimension(d: BoardDimension, pl: Place, f: (p: Vec2) => Vec2): BoardDimension {
  const turn = normalizeAngle(pl.turn ?? 0)
  if (turn % 90 === 0) {
    let out = d
    for (let i = 0; i < turn / 90; i++) out = rotateDimension(out, pl.about ?? { x: 0, y: 0 })
    return moveDimension(out, pl.dx, pl.dy)
  }
  const to = f(d.a)
  return moveDimension(d, to.x - d.a.x, to.y - d.a.y)
}

// ---------- the schematic side: the copied parts as new parts of their sheet ----------

/** The boxes of what is on a view of a sheet: symbols, sheet symbols, block frames, drawings, wire pieces and labels. */
function sheetBoxes(view: Project, skip: { components?: Set<string>; wires?: Set<string>; labels?: Set<string> } = {}): Box[] {
  const out: Box[] = []
  for (const c of view.components) if (!skip.components?.has(c.id)) out.push(schematicBounds(c))
  for (const q of symbolsOnSheet(view, useAt(view, view.scope ?? "").sheet)) out.push({ minX: q.x, minY: q.y, maxX: q.x + q.w, maxY: q.y + q.h })
  for (const f of blockFrames(view)) out.push(f.box)
  for (const d of view.drawings ?? []) out.push(drawingBounds(d))
  for (const w of view.wires) {
    if (skip.wires?.has(w.id)) continue
    for (let i = 1; i < w.points.length; i++) {
      const a = w.points[i - 1]
      const b = w.points[i]
      out.push({ minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) })
    }
  }
  for (const l of view.labels) if (!skip.labels?.has(l.id)) out.push(labelBox(l))
  return out
}

const overlaps = (a: Box, b: Box, gap: number) => a.minX - gap < b.maxX && b.minX - gap < a.maxX && a.minY - gap < b.maxY && b.minY - gap < a.maxY

const GAP = 4 * SCH_GRID
const snapUp = (n: number) => Math.ceil(n / SCH_GRID - 1e-6) * SCH_GRID

/**
 * Offsets to try for a copy of `box` on a sheet, nearest first: beside it to the right, then the rows below and above, and last past
 * everything on the sheet. Each is clear of what `obstacles` holds; those that keep the copy on the sheet's page (inside its frame and clear
 * of its title block) come before those that don't.
 */
function schematicOffsets(box: Box, obstacles: Box[], paper: SheetPaper): Vec2[] {
  const w = snapUp(box.maxX - box.minX + GAP)
  const h = snapUp(box.maxY - box.minY + GAP)
  const tries: { i: number; j: number; r: number }[] = []
  for (let r = 1; r <= 6; r++) for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) if (Math.max(Math.abs(i), Math.abs(j)) === r) tries.push({ i, j, r })
  tries.sort((a, b) => a.r - b.r || Math.abs(a.j) - Math.abs(b.j) || b.i - a.i || a.j - b.j)
  const onPage: Vec2[] = []
  const offPage: Vec2[] = []
  for (const t of tries) {
    const d = { x: round(t.i * w), y: round(t.j * h) }
    const moved = { minX: box.minX + d.x, minY: box.minY + d.y, maxX: box.maxX + d.x, maxY: box.maxY + d.y }
    if (!obstacles.some((b) => overlaps(moved, b, 2 * SCH_GRID))) (holds(paper, moved) ? onPage : offPage).push(d)
  }
  const right = obstacles.reduce((m, b) => Math.max(m, b.maxX), box.maxX)
  return [...onPage, ...offPage, { x: round(snapUp(right + GAP - box.minX)), y: 0 }]
}

/** A label name no label or net of the project has: `NAME_2`, `NAME_3`... */
function freshName(name: string, taken: Set<string>): string {
  const base = name.replace(/_\d+$/, "")
  for (let i = 2; ; i++) {
    const next = `${base}_${i}`
    if (!taken.has(next)) return next
  }
}

interface SheetCopy {
  project: Project
  /** Original part id to its copy's. */
  copies: Map<string, string>
  notes: string[]
}

/**
 * The parts `ids` (all on the use of a sheet at `path`) pasted again on that sheet as new parts, beside the originals, with what hangs off
 * their pins alone. Labels of nets that only join copied pins get new names. Refused, with why, when the schematic's paste refuses.
 */
function copyOnSheet(project: Project, clip: BoardClip, path: string, partIds: string[], conn0: SchematicConnectivity): SheetCopy | { message: string } {
  const src = sheetView(clip.project, path)
  const followers = partFollowers(src, partIds)
  const all = [...partIds, ...followers.components]
  const copied = new Set(partIds)
  const pins = new Set(partIds.flatMap((id) => schematicPins(src.components.find((c) => c.id === id)!).map((p) => pinKey(id, p.pin))))
  // A net is the copy's own when every pin on it is a copied part's, and no power port names it.
  const own = new Set(conn0.nets.filter((n) => !n.power && n.pins.length && n.pins.every((p) => pins.has(pinKey(p.componentId, p.pin)))).map((n) => n.id))
  const target = sheetView(project, path)
  const targetConn = getConnectivity(target)
  const taken = new Set<string>([...target.labels.map((l) => l.name), ...targetConn.nets.map((n) => bareName(n)), ...project.labels.map((l) => l.name)])
  const renamed = new Map<string, string>()
  const newName = new Map<string, string>()
  for (const id of followers.labels) {
    const l = src.labels.find((x) => x.id === id)
    const net = conn0.labelNet.get(id)
    if (!l || !net || !own.has(net)) continue
    let name = newName.get(l.name)
    if (!name) {
      name = freshName(l.name, taken)
      taken.add(name)
      newName.set(l.name, name)
    }
    renamed.set(id, name)
  }
  const clipProject = renamed.size ? { ...clip.project, labels: clip.project.labels.map((l) => (renamed.has(l.id) ? { ...l, name: renamed.get(l.id)! } : l)) } : clip.project
  // Blocks copied whole come back as blocks of the copies.
  const blocks = (src.blocks ?? []).filter((b) => b.components.length && b.components.every((m) => copied.has(m))).map((b) => b.id)
  const items = { project: clipProject, components: all, wires: followers.wires, labels: followers.labels, blocks }
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const id of all) {
    const b = schematicBounds(src.components.find((c) => c.id === id)!)
    addPoint(box, { x: b.minX, y: b.minY })
    addPoint(box, { x: b.maxX, y: b.maxY })
  }
  for (const id of followers.wires) for (const p of src.wires.find((w) => w.id === id)?.points ?? []) addPoint(box, p)
  for (const id of followers.labels) {
    const l = src.labels.find((x) => x.id === id)
    if (!l) continue
    const b = labelBox(l)
    addPoint(box, { x: b.minX, y: b.minY })
    addPoint(box, { x: b.maxX, y: b.maxY })
  }
  let last = "the paste was refused"
  let tries = 0
  for (const offset of schematicOffsets(box, sheetBoxes(target), paperOf(project, useAt(project, path).sheet))) {
    if (tries++ >= 8) break
    let copies: Map<string, string> | null = null
    const next = commitOnUse(project, path, (view) => {
      const res = pasteItems(view, items, offset, "paste")
      if (!res.ok) {
        last = res.message
        return view
      }
      copies = res.copies
      return res.project
    })
    if (copies) return { project: next, copies, notes: [] }
  }
  return { message: last }
}

/**
 * The copies' pins that the schematic names a net at in the original but that no port or label came along to: each is put on that net
 * as Sakura's connect puts a pin on a named net (a port for a supply or ground, else a label). What can't be drawn is said.
 */
function joinNamedNets(project: Project, path: string, pairs: { from: PinRef; to: PinRef }[], conn0: SchematicConnectivity, conn: (p: Project) => SchematicConnectivity): { project: Project; notes: string[] } {
  const now = conn(project)
  const byName = new Map<string, PinRef[]>()
  for (const { from, to } of pairs) {
    const id = conn0.pinNet.get(pinKey(from.componentId, from.pin))
    const net = id ? conn0.nets.find((n) => n.id === id) : undefined
    if (!net || !(net.named || net.power || net.label)) continue
    const nowId = now.pinNet.get(pinKey(to.componentId, to.pin))
    const nowNet = nowId ? now.nets.find((n) => n.id === nowId) : undefined
    if (nowNet?.name === net.name) continue
    // A pin the copy already put on a net of its own (a wire to another copied pin) is left as it is: a label would join two nets.
    if (nowNet && nowNet.pins.length > 1) continue
    const name = bareName(net)
    byName.set(name, [...(byName.get(name) ?? []), to])
  }
  if (!byName.size) return { project, notes: [] }
  const notes: string[] = []
  let out = project
  for (const [name, refs] of byName) {
    out = commitOnUse(out, path, (view) => {
      const before = getConnectivity(view)
      const port = connectRail(view, before, refs.map((r) => pinKey(r.componentId, r.pin)), name)
      const plan = planConnect(view, before, refs, {
        netName: view.netNames ? labelTextFor(before.nets, name) : name,
        nameFor: () => name,
        netOf: () => null,
        port,
      })
      if (plan.failed.length) notes.push(`${plan.failed.length === 1 ? "A pin" : `${plan.failed.length} pins`} of the copy could not be put on ${name} on the schematic.`)
      return plan.onNet.length ? plan.project : view
    })
  }
  return { project: out, notes }
}

/** Gives a copy whose reference another part of the project has (a part pasted on a sheet of a project of several) a reference of its own. */
function uniqueRefs(project: Project, made: Set<string>): Project {
  if (!isHierarchical(project)) return project
  const others = new Set(project.components.filter((c) => !made.has(c.id)).map((c) => c.ref))
  const renamed = new Map<string, string>()
  let out = project
  for (const c of project.components) {
    if (!made.has(c.id) || !others.has(c.ref)) continue
    let ref = renamed.get(c.ref)
    if (!ref) {
      ref = nextRef(out, findPart(c.partId)?.refPrefix ?? c.ref.replace(/\d+$/, ""))
      renamed.set(c.ref, ref)
    }
    const to = ref
    out = { ...out, components: out.components.map((x) => (x.id === c.id ? { ...x, ref: to } : x)) }
  }
  return out
}

// ---------- the paste ----------

/** What becomes of copper on a net: kept as it is, put on another net (by name), or left out. */
type CopperFate = { keep: true } | { net: string } | { drop: true }

/**
 * Pastes the clip once for each place, in one project (one undo step): parts as new parts of the schematic with fresh references,
 * placed and turned on the board as the place says, and the copper, texts, drawings and dimensions with them. The selection is what
 * was made (the copies' parts, tracks, vias, zones, texts, drawings and dimensions).
 */
export function pasteOnBoard(project: Project, clip: BoardClip, places: Place[], o: BoardCopyOptions = {}): BoardPasteResult {
  const conn = o.conn ?? getConnectivity
  const conn0 = conn(clip.project)
  const notes = new Set<string>()
  const selection: string[] = []
  // Every unit of a copied part goes with it, under one new reference.
  const picked = clip.parts.map((id) => clip.project.components.find((c) => c.id === id)).filter((c): c is ComponentInstance => !!c)
  const units = clip.project.components.filter((c) => picked.some((p) => p.ref === c.ref && (p.inst ?? "") === (c.inst ?? "")))
  const byPath = new Map<string, string[]>()
  for (const c of units) {
    const path = hasUse(clip.project, c.inst ?? "") ? (c.inst ?? "") : ""
    byPath.set(path, [...(byPath.get(path) ?? []), c.id])
  }
  for (const path of byPath.keys()) {
    const use = useAt(clip.project, path)
    if (path && usesOfSheet(clip.project, use.sheet).length > 1) {
      return { ok: false, message: "Didn't copy: parts of a sheet used more than once are copied on the schematic, where the sheet is. Copy them there, copy only the copper, or use Copy layout to other channels." }
    }
  }
  let next = project
  // What was left out: copper by kind, and the copies' pins left unconnected (`REF.PIN`).
  const dropped = { tracks: 0, vias: 0, other: 0 }
  const open: string[] = []
  for (const pl of places) {
    const f = placeMap(pl)
    const turn = normalizeAngle(pl.turn ?? 0)
    const copyOf = new Map<string, string>()
    // ---------- parts ----------
    for (const [path, partIds] of byPath) {
      const made = copyOnSheet(next, clip, path, partIds, conn0)
      if ("message" in made) return { ok: false, message: made.message }
      next = made.project
      made.notes.forEach((n) => notes.add(n))
      for (const [a, b] of made.copies) copyOf.set(a, b)
      const pairs = partIds.flatMap((id) => {
        const c = clip.project.components.find((x) => x.id === id)!
        const to = made.copies.get(id)
        return to && isPhysical(findPart(c.partId)) ? schematicPins(c).map((p) => ({ from: { componentId: id, pin: p.pin }, to: { componentId: to, pin: p.pin } })) : []
      })
      const joined = joinNamedNets(next, path, pairs, conn0, conn)
      next = joined.project
      joined.notes.forEach((n) => notes.add(n))
    }
    const madeIds = new Set(copyOf.values())
    next = uniqueRefs(next, madeIds)
    // On the board: where the place puts the original. A copy is a new footprint to KiCad: none of the original's uuids or lone nets.
    const original = new Map(units.map((c) => [c.id, c]))
    const originalOf = new Map([...copyOf].map(([a, b]) => [b, original.get(a)]))
    next = {
      ...next,
      components: next.components.map((c) => {
        const o0 = originalOf.get(c.id)
        if (!o0) return c
        const at = f({ x: o0.pcb.x, y: o0.pcb.y })
        const { uuid: _uuid, loneNets: _lone, ...rest } = c
        void _uuid
        void _lone
        return { ...rest, pcb: { x: round(at.x), y: round(at.y), rot: normalizeAngle(o0.pcb.rot + turn), side: o0.pcb.side, placed: o0.pcb.placed } }
      }),
    }
    for (const id of clip.parts) {
      const to = copyOf.get(id)
      if (to) selection.push(`c:${to}`)
    }
    // ---------- nets: where each copied pin's net went ----------
    const conn1 = conn(next)
    const names0 = new Map(conn0.nets.map((n) => [n.id, n.name]))
    const names1 = new Map(conn1.nets.map((n) => [n.id, n.name]))
    const went = new Map<string, Set<string | null>>()
    const refOf = new Map(next.components.filter((c) => madeIds.has(c.id)).map((c) => [c.id, c.ref]))
    for (const [from, to] of copyOf) {
      const c = original.get(from)
      if (!c || !isPhysical(findPart(c.partId))) continue
      for (const p of schematicPins(c)) {
        const n0 = names0.get(conn0.pinNet.get(pinKey(from, p.pin)) ?? "")
        if (!n0) continue
        const id1 = conn1.pinNet.get(pinKey(to, p.pin))
        const n1 = id1 ? (names1.get(id1) ?? null) : null
        went.set(n0, (went.get(n0) ?? new Set()).add(n1))
        if (!n1) open.push(`${refOf.get(to) ?? c.ref}.${p.pin}`)
      }
    }
    const fate = (net: string | null | undefined): CopperFate => {
      if (!net) return { keep: true }
      const to = went.get(net)
      if (!to) return { keep: true }
      const [only] = to
      if (to.size !== 1 || !only) return { drop: true }
      return only === net ? { keep: true } : { net: only }
    }
    const traceMap = new Map<string, string>()
    const viaMap = new Map<string, string>()
    // ---------- copper ----------
    const traces: Trace[] = []
    for (const id of clip.traces) {
      const t = clip.project.traces.find((x) => x.id === id)
      if (!t) continue
      const fa = fate(t.net ?? clip.traceNets[id])
      if ("drop" in fa) {
        dropped.tracks++
        continue
      }
      const copy: Trace = { ...t, id: uid("t"), points: t.points.map(f), ...(t.net && "net" in fa ? { net: fa.net } : {}) }
      traces.push(copy)
      traceMap.set(id, copy.id)
      selection.push(`t:${copy.id}`)
    }
    const vias: Via[] = []
    for (const id of clip.vias) {
      const v = clip.project.vias.find((x) => x.id === id)
      if (!v) continue
      const fa = fate(v.routedNet ?? v.net ?? clip.viaNets[id])
      if ("drop" in fa) {
        dropped.vias++
        continue
      }
      const at = f(v)
      const copy: Via = { ...v, id: uid("v"), x: at.x, y: at.y, ...(v.net && "net" in fa ? { net: fa.net } : {}), ...(v.routedNet && "net" in fa ? { routedNet: fa.net } : {}) }
      vias.push(copy)
      viaMap.set(id, copy.id)
      selection.push(`v:${copy.id}`)
    }
    const zones: Zone[] = []
    for (const id of clip.zones) {
      const z = clip.project.zones.find((x) => x.id === id)
      if (!z?.outline) continue
      const fa = fate(z.net || null)
      if ("drop" in fa) {
        dropped.other++
        continue
      }
      // A copy is filled anew: the fill KiCad kept and its identity stay with the original.
      const { kept: _kept, uuid: _uuid, ...rest } = z
      void _kept
      void _uuid
      const hatchAt = z.hatchAt ? (Object.fromEntries(Object.entries(z.hatchAt).map(([l, p]) => [l, f(p!)])) as Zone["hatchAt"]) : undefined
      const copy: Zone = { ...rest, id: uid("z"), outline: mapPaths(z.outline, f, turn), ...("net" in fa ? { net: fa.net } : {}), ...(hatchAt ? { hatchAt } : {}) }
      zones.push(copy)
      selection.push(`z:${copy.id}`)
    }
    // ---------- texts, drawings, dimensions ----------
    const texts: BoardText[] = []
    const textMap = new Map<string, string>()
    const textIds = new Set((next.texts ?? []).map((t) => t.id))
    for (const id of clip.texts) {
      const t = clip.project.texts.find((x) => x.id === id)
      if (!t) continue
      let tid = defaultTextId(textIds.size)
      for (let n = textIds.size; textIds.has(tid); n++) tid = defaultTextId(n)
      if (textIds.has(tid)) tid = uid("kt")
      textIds.add(tid)
      const at = f(t)
      texts.push({ ...t, id: tid, x: at.x, y: at.y, rot: r6(normalizeAngle(t.rot + turn)) })
      textMap.set(id, tid)
      selection.push(`x:${tid}`)
    }
    const graphics: BoardGraphic[] = []
    const graphicMap = new Map<string, string>()
    for (const id of clip.graphics) {
      const g = clip.project.graphics?.find((x) => x.id === id)
      if (!g) continue
      const fa = fate(g.net || null)
      if ("drop" in fa) {
        dropped.other++
        continue
      }
      const copy = { ...mapShape(g, f), id: uid("g"), ...("net" in fa ? { net: fa.net } : {}) } as BoardGraphic
      graphics.push(copy)
      graphicMap.set(id, copy.id)
      selection.push(`g:${copy.id}`)
    }
    const dimensions: BoardDimension[] = []
    const dimensionMap = new Map<string, string>()
    for (const id of clip.dimensions) {
      const d = clip.project.dimensions?.find((x) => x.id === id)
      if (!d) continue
      const copy = { ...placeDimension(d, pl, f), id: uid("dm") }
      dimensions.push(copy)
      dimensionMap.set(id, copy.id)
      selection.push(`m:${copy.id}`)
    }
    // A group copied whole comes back as a group of the copies (a generated one, whose points are its own, does not).
    const memberMap = new Map<string, string>([...copyOf, ...traceMap, ...viaMap, ...textMap, ...graphicMap, ...dimensionMap])
    const groups: PcbGroup[] = []
    let grew = true
    while (grew) {
      grew = false
      for (const g of clip.project.groups ?? []) {
        if (g.gen || memberMap.has(g.id) || !g.members.length || !g.members.every((m) => memberMap.has(m))) continue
        const copy: PcbGroup = { ...g, id: uid("gp"), members: g.members.map((m) => memberMap.get(m)!) }
        delete copy.lib
        groups.push(copy)
        memberMap.set(g.id, copy.id)
        grew = true
      }
    }
    next = {
      ...next,
      traces: [...next.traces, ...traces],
      vias: [...next.vias, ...vias],
      zones: [...next.zones, ...zones],
      texts: [...(next.texts ?? []), ...texts],
      ...(graphics.length ? { graphics: [...(next.graphics ?? []), ...graphics] } : {}),
      ...(dimensions.length ? { dimensions: [...(next.dimensions ?? []), ...dimensions] } : {}),
      ...(groups.length ? { groups: [...(next.groups ?? []), ...groups] } : {}),
    }
  }
  const said = leftOutNote(open, dropped)
  if (said) notes.add(said)
  return { ok: true, project: { ...next, updatedAt: Date.now() }, selection, notes: [...notes] }
}

const counted = (n: number, one: string, many = `${one}s`) => (n ? `${n} ${n === 1 ? one : many}` : "")
const listed = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`)

/**
 * What a paste says about the pins it left unconnected (`REF.PIN`, their nets reach the rest of the circuit by wires alone, which the copy is
 * not wired into) and the copper it left out on them.
 */
export function leftOutNote(open: string[], dropped: { tracks: number; vias: number; other: number }): string | null {
  const copper = listed([counted(dropped.tracks, "track"), counted(dropped.vias, "via"), counted(dropped.other, "other piece", "other pieces")].filter(Boolean))
  if (!open.length) return copper ? `Left out ${copper} on nets the copy doesn't keep whole.` : null
  const one = open.length === 1
  const pins = open.length <= 3 ? listed(open) : `${open.slice(0, 3).join(", ")} and ${open.length - 3} more pins`
  const total = dropped.tracks + dropped.vias + dropped.other
  const what = total === 1 ? (dropped.tracks ? "track" : dropped.vias ? "via" : "copper") : copper
  return (
    `${pins} ${one ? "is" : "are"} left unconnected: on the schematic, ${one ? "its net reaches" : "their nets reach"} the rest of the circuit by wires only, ` +
    `and a copy isn't wired in. Wire ${one ? "it" : "them"} on the schematic if ${one ? "it" : "they"} should join.` +
    (total ? ` The ${what} on ${one ? "its net" : "their nets"} ${total === 1 ? "was" : "were"} left out.` : "")
  )
}

// ---------- moving what a paste made, while it follows the pointer ----------

/** What a paste made, moved by (dx, dy) and turned `turn` degrees about `about`: the paste that follows the pointer until a click drops it. */
export function placeSelection(project: Project, selection: string[], pl: Place): Project {
  const turn = normalizeAngle(pl.turn ?? 0)
  if (!pl.dx && !pl.dy && !turn) return project
  const f = placeMap(pl)
  const pick = (prefix: string) => new Set(ids(selection, prefix))
  const c = pick("c")
  const t = pick("t")
  const v = pick("v")
  const z = pick("z")
  const x = pick("x")
  const g = pick("g")
  const m = pick("m")
  return {
    ...project,
    components: project.components.map((q) => {
      if (!c.has(q.id)) return q
      const at = f({ x: q.pcb.x, y: q.pcb.y })
      return { ...q, pcb: { ...q.pcb, x: round(at.x), y: round(at.y), rot: normalizeAngle(q.pcb.rot + turn) } }
    }),
    traces: t.size ? project.traces.map((q) => (t.has(q.id) ? { ...q, points: q.points.map(f) } : q)) : project.traces,
    vias: v.size ? project.vias.map((q) => (v.has(q.id) ? { ...q, ...f(q) } : q)) : project.vias,
    zones: z.size ? project.zones.map((q) => (z.has(q.id) && q.outline ? { ...q, outline: mapPaths(q.outline, f, turn) } : q)) : project.zones,
    texts: x.size ? project.texts.map((q) => (x.has(q.id) ? { ...q, ...f(q), rot: r6(normalizeAngle(q.rot + turn)) } : q)) : project.texts,
    ...(g.size && project.graphics ? { graphics: project.graphics.map((q) => (g.has(q.id) ? mapShape(q, f) : q)) } : {}),
    ...(m.size && project.dimensions ? { dimensions: project.dimensions.map((q) => (m.has(q.id) ? placeDimension(q, pl, f) : q)) } : {}),
  }
}

/**
 * Where ⌘D puts a copy of `clip`: beside it (right, left, above, below, then twice and three times as far), on the grid, at the first spot on
 * the board that no other part's courtyard nor a corner hole reaches and, failing that, the one with the least copper of other nets under it.
 * Walks the board once per call (a key press, not a pointer move).
 */
export function duplicateSpot(project: Project, clip: BoardClip, grid: number): Vec2 {
  const b = clip.box
  const snap = (n: number) => round(Math.ceil(n / grid - 1e-6) * grid, 4)
  const w = snap(b.maxX - b.minX + 1)
  const h = snap(b.maxY - b.minY + 1)
  const own = new Set(clip.parts)
  const parts: Box[] = []
  for (const c of project.components) {
    if (own.has(c.id) || !c.pcb.placed) continue
    const q = pcbCourtyard(c)
    if (q) parts.push(q)
  }
  // The board's corner holes are in the way as a part is.
  for (const h of mountingHoles(project.board)) parts.push({ minX: h.x - h.diameter / 2, minY: h.y - h.diameter / 2, maxX: h.x + h.diameter / 2, maxY: h.y + h.diameter / 2 })
  const copper: Box[] = []
  const tracks = new Set(clip.traces)
  for (const t of project.traces) {
    if (tracks.has(t.id)) continue
    for (let i = 1; i < t.points.length; i++) {
      const [p, q] = [t.points[i - 1], t.points[i]]
      const r = t.width / 2
      copper.push({ minX: Math.min(p.x, q.x) - r, minY: Math.min(p.y, q.y) - r, maxX: Math.max(p.x, q.x) + r, maxY: Math.max(p.y, q.y) + r })
    }
  }
  const vias = new Set(clip.vias)
  for (const v of project.vias) if (!vias.has(v.id)) copper.push({ minX: v.x - v.diameter / 2, minY: v.y - v.diameter / 2, maxX: v.x + v.diameter / 2, maxY: v.y + v.diameter / 2 })
  const on = boardBox(project.board)
  const meets = (a: Box, q: Box) => a.minX < q.maxX && q.minX < a.maxX && a.minY < q.maxY && q.minY < a.maxY
  const tries: Vec2[] = []
  for (const k of [1, 2, 3]) tries.push({ x: k * w, y: 0 }, { x: -k * w, y: 0 }, { x: 0, y: k * h }, { x: 0, y: -k * h })
  let best = tries[0]
  let least = Infinity
  for (const d of tries) {
    const m = { minX: b.minX + d.x, minY: b.minY + d.y, maxX: b.maxX + d.x, maxY: b.maxY + d.y }
    const off = m.minX < on.minX || m.minY < on.minY || m.maxX > on.maxX || m.maxY > on.maxY
    const cost = (off ? 1e6 : 0) + 1e3 * parts.filter((q) => meets(m, q)).length + copper.filter((q) => meets(m, q)).length
    if (cost < least) {
      least = cost
      best = d
      if (!cost) break
    }
  }
  return best
}

/** The box of what a selection holds on the board, zones included. */
export function placedBox(project: Project, selection: string[]): Box | null {
  const box = selectionBounds(project, selection.filter((s) => memberOfSelection(s) !== null)) ?? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  const z = new Set(ids(selection, "z"))
  for (const q of project.zones) if (z.has(q.id)) for (const p of q.outline ?? []) for (const s of p.segs) for (const pt of segPoints(s)) addPoint(box, pt)
  for (const id of ids(selection, "m")) {
    const d = project.dimensions?.find((q) => q.id === id)
    if (d) {
      const b = dimensionBox(d)
      addPoint(box, { x: b.minX, y: b.minY })
      addPoint(box, { x: b.maxX, y: b.maxY })
    }
  }
  return box.minX <= box.maxX ? box : null
}

// ---------- arrays ----------

export type ArraySpec =
  /** `columns` × `rows` in all (the original is the first), `pitch` apart: columns to the right, rows down. */
  | { kind: "grid"; columns: number; rows: number; pitch: Vec2 }
  /** `count` in all round `centre`, the original first, `angle` degrees apart counter-clockwise; `turn` turns each copy as it goes round. */
  | { kind: "circle"; count: number; centre: Vec2; angle: number; turn: boolean }

/** The most copies an array makes at once. */
export const ARRAY_LIMIT = 400

/** The places of an array's copies (the original, at none, not among them), for a selection whose middle is `middle`. */
export function arrayPlaces(spec: ArraySpec, middle: Vec2): Place[] {
  const out: Place[] = []
  if (spec.kind === "grid") {
    for (let j = 0; j < spec.rows; j++) for (let i = 0; i < spec.columns; i++) if (i || j) out.push({ dx: r6(i * spec.pitch.x), dy: r6(-j * spec.pitch.y) })
    return out.slice(0, ARRAY_LIMIT)
  }
  for (let k = 1; k < spec.count; k++) {
    const turn = normalizeAngle(k * spec.angle)
    if (spec.turn) out.push({ dx: 0, dy: 0, turn, about: spec.centre })
    else {
      const to = placeMap({ dx: 0, dy: 0, turn, about: spec.centre })(middle)
      out.push({ dx: r6(to.x - middle.x), dy: r6(to.y - middle.y) })
    }
  }
  return out.slice(0, ARRAY_LIMIT)
}
