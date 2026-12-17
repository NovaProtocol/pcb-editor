import { uid } from "../lib/id"
import { anchorSide, orderedOtherLayers } from "./zoneLayers"
import { polygonPath, zoneLayers } from "./zones"
import type { PathSeg, ShapePath } from "./shapes"
import { segEnd, segStart } from "./shapes"
import { signedArea } from "./outline"
import { withoutKept } from "./zoneKeep"
import type { CopperLayer, Project, Vec2, Zone, ZoneKeepout } from "./types"

// Editing zones (X3): every change to a zone is a pure function returning a new project (or zone), so the PCB view's tools, the Inspector and
// Sakura's tool share one set of rules and every change can be undone. Nothing here touches a project that has no polygon zones.

/** The least corners a polygon needs. */
export const MIN_CORNERS = 3

export interface NewZoneOptions {
  net?: string
  layers?: CopperLayer[]
  priority?: number
  clearance?: number
  name?: string
  keepout?: ZoneKeepout
}

/** The zone a drawn polygon makes: on the layers given (the top layer by default), on the net given or none. Null when the polygon has too few corners or no area. */
export function makeZone(points: Vec2[], opts: NewZoneOptions = {}): Zone | null {
  const pts = dedupe(points)
  if (pts.length < MIN_CORNERS || Math.abs(signedArea(pts)) < 1e-9) return null
  const layers = opts.layers && opts.layers.length ? [...new Set(opts.layers)] : (["top"] as CopperLayer[])
  const zone: Zone = { id: uid("z"), net: opts.keepout ? "" : (opts.net ?? ""), layer: layers[0], outline: [polygonPath(pts)] }
  if (layers.length > 1) zone.layers = layers
  if (opts.priority && opts.priority > 0) zone.priority = Math.round(opts.priority)
  if (opts.clearance !== undefined && opts.clearance >= 0) zone.clearance = opts.clearance
  if (opts.name) zone.name = opts.name
  if (opts.keepout) zone.keepout = { ...opts.keepout }
  return zone
}

/** The corners without a point repeated one after the other (a double click adds the last one twice), and without the closing point. */
export function dedupe(points: Vec2[]): Vec2[] {
  const out: Vec2[] = []
  for (const p of points) if (!out.length || Math.hypot(p.x - out[out.length - 1].x, p.y - out[out.length - 1].y) > 1e-9) out.push({ x: p.x, y: p.y })
  while (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= 1e-9) out.pop()
  return out
}

const stamp = (p: Project): Project => ({ ...p, updatedAt: Date.now() })

export const addZone = (project: Project, zone: Zone): Project => stamp({ ...project, zones: [...project.zones, zone] })

/** Remove zones by id; a zone not found is left alone. The project is the same object when none is there. */
export function removeZones(project: Project, ids: Iterable<string>): Project {
  const gone = new Set(ids)
  if (!project.zones.some((z) => gone.has(z.id))) return project
  return stamp({ ...project, zones: project.zones.filter((z) => !gone.has(z.id)) })
}

/**
 * Refill: let go of KiCad's stored fill of the zones given (every zone when none are given), so the editor fills them from now on by its own rules. A zone kept its stored fill
 * only until an edit near it would change it (`model/zoneKeep.ts`); this is the way to ask for the editor's fill without such an edit. The project is the same object when no zone had one.
 */
export function refillZones(project: Project, ids?: Iterable<string>): Project {
  const next = withoutKept(project, ids)
  return next === project ? project : stamp(next)
}

/** Fields a patch may set: `undefined` clears one. */
export type ZonePatch = Partial<Omit<Zone, "id" | "outline">>

export function updateZone(project: Project, id: string, patch: ZonePatch): Project {
  const z = project.zones.find((x) => x.id === id)
  if (!z) return project
  const next: Zone = { ...z }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete (next as unknown as Record<string, unknown>)[k]
    else (next as unknown as Record<string, unknown>)[k] = v
  }
  // The first layer is the zone's own: a patch to `layers` keeps `layer` the first of them, and a lone layer is just `layer`.
  if (patch.layers !== undefined && patch.layers.length) {
    const layers = [...new Set(patch.layers)]
    next.layer = layers[0]
    if (layers.length > 1) next.layers = layers
    else delete next.layers
  } else if (patch.layer !== undefined && !next.layers?.includes(patch.layer)) {
    delete next.layers
  }
  // A rule area has no net; a pour that stops being one gets none.
  if (next.keepout) next.net = ""
  return stamp({ ...project, zones: project.zones.map((x) => (x.id === id ? next : x)) })
}

/**
 * Where a zone is: the copper layers it is on and the layers that are not copper (X29). A pour is on one kind or the other (a rule area may be on both); a zone with no layer at all is
 * refused. The zone's `layer` follows its first copper layer, or the side of its first other layer.
 */
export function setZoneSurface(project: Project, id: string, copper: readonly CopperLayer[], other: readonly string[]): Project {
  const z = project.zones.find((x) => x.id === id)
  if (!z) return project
  const cu = [...new Set(copper)]
  const ot = orderedOtherLayers(other)
  if (!cu.length && !ot.length) return project
  if (!z.keepout && cu.length && ot.length) return project
  const next: Zone = { ...z, layer: cu[0] ?? anchorSide(ot) }
  delete next.layers
  delete next.other
  if (cu.length > 1) next.layers = cu
  else if (!cu.length) next.layers = []
  if (ot.length) next.other = ot
  // A zone that is not on copper is on no net and has no teardrop.
  if (!cu.length) {
    next.net = ""
    delete next.teardrop
  }
  return stamp({ ...project, zones: project.zones.map((x) => (x.id === id ? next : x)) })
}

// ---------- the polygon ----------

export interface ZoneCorner {
  ring: number
  index: number
  at: Vec2
}

/**
 * The paths of a zone by ring: its outline first, then its holes. A whole-board pour has no outline (ring 0 is null) and its holes are its
 * `cutouts`, so a hole is ring 1 and up either way.
 */
export function zoneRingPaths(z: Zone): (ShapePath | null)[] {
  if (z.outline) return z.outline
  return z.cutouts?.length ? [null, ...z.cutouts] : []
}

/** The path of one ring of a zone (see `zoneRingPaths`), or null when it has none. */
export const zoneRingPath = (z: Zone, ring: number): ShapePath | null => zoneRingPaths(z)[ring] ?? null

/** The zone with one ring's path replaced: a ring of its polygon, or a cutout of a whole-board pour. A ring that is not there leaves it as it is. */
export function withZoneRing(z: Zone, ring: number, path: ShapePath): Zone {
  if (z.outline) return z.outline[ring] ? { ...z, outline: z.outline.map((p, i) => (i === ring ? path : p)) } : z
  if (ring < 1 || !z.cutouts?.[ring - 1]) return z
  return { ...z, cutouts: z.cutouts.map((p, i) => (i === ring - 1 ? path : p)) }
}

/** Every corner of a zone's polygon: where each piece of each ring starts, a whole-board pour's cutouts too. `only` keeps one ring's. */
export function zoneCorners(z: Zone, only?: number): ZoneCorner[] {
  const out: ZoneCorner[] = []
  zoneRingPaths(z).forEach((p, ring) => {
    if (p && (only === undefined || only === ring)) p.segs.forEach((s, index) => out.push({ ring, index, at: segStart(s) }))
  })
  return out
}

const withStart = (s: PathSeg, at: Vec2): PathSeg => {
  switch (s.kind) {
    case "line":
      return { ...s, a: at }
    case "arc":
      return { ...s, start: at }
    case "bezier":
      return { ...s, p0: at }
    default:
      return s
  }
}
const withEnd = (s: PathSeg, at: Vec2): PathSeg => {
  switch (s.kind) {
    case "line":
      return { ...s, b: at }
    case "arc":
      return { ...s, end: at }
    case "bezier":
      return { ...s, p1: at }
    default:
      return s
  }
}

/** A path with one corner moved: the piece that starts there and the piece before it that ends there. */
export function moveCorner(path: ShapePath, index: number, to: Vec2): ShapePath {
  const n = path.segs.length
  const segs = path.segs.map((s, i) => {
    let out = s
    if (i === index) out = withStart(out, to)
    if ((i + 1) % n === index) out = withEnd(out, to)
    return out
  })
  return { ...path, segs }
}

/** The zone with a corner of one of its rings moved. A corner that is not there leaves the zone as it is. */
export function setZoneCorner(z: Zone, ring: number, index: number, to: Vec2): Zone {
  const path = zoneRingPath(z, ring)
  if (!path || index < 0 || index >= path.segs.length) return z
  return withZoneRing(z, ring, moveCorner(path, index, to))
}

/** A path moved by a distance. */
function movePath(p: ShapePath, dx: number, dy: number): ShapePath {
  const m = (q: Vec2): Vec2 => ({ x: q.x + dx, y: q.y + dy })
  const seg = (s: PathSeg): PathSeg => {
    switch (s.kind) {
      case "line":
        return { kind: "line", a: m(s.a), b: m(s.b) }
      case "arc":
        return { kind: "arc", start: m(s.start), mid: m(s.mid), end: m(s.end) }
      case "bezier":
        return { kind: "bezier", p0: m(s.p0), c1: m(s.c1), c2: m(s.c2), p1: m(s.p1) }
      default:
        return { ...s, c: m(s.c) }
    }
  }
  return { ...p, segs: p.segs.map(seg) }
}

/** The zone moved by a distance, everything in it. A whole-board pour stays where the board is. */
export function moveZone(z: Zone, dx: number, dy: number): Zone {
  if (!z.outline) return z
  return { ...z, outline: z.outline.map((p) => movePath(p, dx, dy)) }
}

/** One hole of a zone moved by a distance (ring 1 and up: see `zoneRingPaths`); the rest of the zone stays. */
export function moveZoneHole(z: Zone, ring: number, dx: number, dy: number): Zone {
  const path = ring >= 1 ? zoneRingPath(z, ring) : null
  return path ? withZoneRing(z, ring, movePath(path, dx, dy)) : z
}

/** A corner added on a straight piece, where the piece is cut in two. A piece that is not straight cannot be cut here: the zone is returned as it is. */
export function insertZoneCorner(z: Zone, ring: number, index: number, at: Vec2): Zone {
  const path = zoneRingPath(z, ring)
  const s = path?.segs[index]
  if (!path || !s || s.kind !== "line") return z
  const segs: PathSeg[] = [...path.segs.slice(0, index), { kind: "line", a: s.a, b: at }, { kind: "line", a: at, b: s.b }, ...path.segs.slice(index + 1)]
  return withZoneRing(z, ring, { ...path, segs })
}

/**
 * A corner removed: the pieces either side are joined by a straight one. A ring keeps its three corners (and a zone its outline): what would
 * leave fewer is returned as it is. Deleting a corner between a line and an arc keeps the arc whole and joins to its end.
 */
export function deleteZoneCorner(z: Zone, ring: number, index: number): Zone {
  const path = zoneRingPath(z, ring)
  if (!path || path.segs.length <= MIN_CORNERS || index < 0 || index >= path.segs.length) return z
  const n = path.segs.length
  const prev = (index + n - 1) % n
  const joined: PathSeg = { kind: "line", a: segEnd(path.segs[prev]), b: segEnd(path.segs[index]) }
  // The piece before the corner is replaced by a line from where it started to the end of the piece at the corner.
  const start = segStart(path.segs[prev])
  const segs = path.segs.flatMap((s, i) => (i === prev ? [{ ...joined, a: start }] : i === index ? [] : [s]))
  return withZoneRing(z, ring, { ...path, segs })
}

/** The outline as a list of points (its corners), for a tool or a message; arcs are held by their ends. */
export const outlinePoints = (z: Zone): Vec2[] => (z.outline?.[0] ? z.outline[0].segs.map(segStart) : [])

export { zoneLayers }
