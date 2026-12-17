import { emptyBox, expandBox, pointInBox, pointSegmentDistance, type Box } from "../../lib/geometry"
import { pointInRing, signedArea } from "../../model/outline"
import type { ZoneFill } from "../../model/pour"
import { fillTester } from "../../model/pour"
import { flattenPath, segEnd, segStart } from "../../model/shapes"
import { areaContains, zoneArea, zoneLayers } from "../../model/zones"
import { zoneCorners, zoneRingPaths, type ZoneCorner } from "../../model/zoneOps"
import type { CopperLayer, Project, Vec2, Zone } from "../../model/types"

// The pure parts of picking and editing zones in the PCB view, kept out of the component so they can be tested without a browser.

export const zoneSelectionId = (id: string) => `z:${id}`

/** The zone ids of a selection. */
export const selectedZoneIds = (selection: string[]): string[] => selection.filter((s) => s.startsWith("z:")).map((s) => s.slice(2))

/** A hole of a zone (#428) as a selection: the zone and the ring (1 and up, `zoneRingPaths`). */
export const zoneHoleSelectionId = (zone: string, ring: number) => `zh:${zone}:${ring}`

/** The zone and ring a hole's selection id names, or null. */
export function parseZoneHoleSelectionId(id: string): { zone: string; ring: number } | null {
  if (!id.startsWith("zh:")) return null
  const at = id.lastIndexOf(":")
  const ring = Number(id.slice(at + 1))
  return at > 3 && Number.isInteger(ring) && ring >= 1 ? { zone: id.slice(3, at), ring } : null
}

/** The holes of a selection. */
export const selectedZoneHoles = (selection: string[]) => selection.map(parseZoneHoleSelectionId).filter((x): x is { zone: string; ring: number } => x !== null)

/** The nearest distance from a point to a zone's outline (its first ring: a hole's edge is the hole's), Infinity for a zone with none. */
function edgeDistance(z: Zone, at: Vec2): number {
  const area = zoneArea(z)
  if (!area) return Infinity
  let best = Infinity
  const ring = area.rings[0]
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) best = Math.min(best, pointSegmentDistance(at, ring[j], ring[i]))
  return best
}

interface HoleRing {
  zone: string
  ring: number
  pts: Vec2[]
  box: Box
  area: number
}

const holeCache = new WeakMap<Zone, HoleRing[]>()

/** A zone's holes flattened, kept with the zone object (an edit makes a new one). */
export function zoneHoleRings(z: Zone): HoleRing[] {
  let out = holeCache.get(z)
  if (out) return out
  out = []
  zoneRingPaths(z).forEach((p, ring) => {
    if (!p || ring < 1) return
    const pts = flattenPath({ ...p, closed: true })
    if (pts.length < 3) return
    const box = emptyBox()
    for (const q of pts) expandBox(box, q)
    out!.push({ zone: z.id, ring, pts, box, area: Math.abs(signedArea(pts)) })
  })
  holeCache.set(z, out)
  return out
}

/**
 * The holes of zones on the layer shown under a point: those whose edge is within `tol` of it, then (with `inside`) those it is in, the smallest
 * first. There is nothing else of a hole to click, as a cutout of the board is picked anywhere inside it.
 */
export function* holesAt(project: Project, at: Vec2, tol: number, layer: CopperLayer, inside = true): Generator<{ zone: string; ring: number }> {
  const holes = project.zones.filter((z) => (z.outline?.length ?? 0) > 1 || z.cutouts?.length).filter((z) => zoneLayers(z).includes(layer)).flatMap(zoneHoleRings)
  if (!holes.length) return
  const near = holes.filter((h) => pointInBox(at, h.box, tol))
  for (const h of near) {
    for (let i = 0, j = h.pts.length - 1; i < h.pts.length; j = i++) {
      if (pointSegmentDistance(at, h.pts[j], h.pts[i]) <= tol * 0.5) {
        yield { zone: h.zone, ring: h.ring }
        break
      }
    }
  }
  if (inside) for (const h of near.filter((x) => pointInRing(at, x.pts)).sort((a, b) => a.area - b.area)) yield { zone: h.zone, ring: h.ring }
}

/**
 * The zone under a point: one whose outline is within `tol` of it, or, where nothing else is, one whose copper or (for a rule area) whose
 * area holds it, on the layer shown. Later zones win, as they are drawn on top.
 */
export function zoneHit(project: Project, at: Vec2, tol: number, layer: CopperLayer, fills: ZoneFill[]): string | null {
  for (const id of zonesAt(project, at, tol, layer, fills)) return id
  return null
}

/** Every zone under the point (`zoneHit` is the first), by id: those whose edge it is on, then those it is inside (in its copper, or in a rule area). */
export function* zonesAt(project: Project, at: Vec2, tol: number, layer: CopperLayer, fills: ZoneFill[]): Generator<string> {
  const polygons = project.zones.filter((z) => z.outline)
  for (let i = polygons.length - 1; i >= 0; i--) if (edgeDistance(polygons[i], at) <= tol * 0.5) yield polygons[i].id
  for (let i = polygons.length - 1; i >= 0; i--) {
    const z = polygons[i]
    if (!zoneLayers(z).includes(layer)) continue
    const area = zoneArea(z)
    if (z.keepout) {
      // X20: a placement area that keeps nothing out is picked by its edge only: it usually holds half the board, and the board's own edge and the parts inside it would be out of reach.
      if (z.placement && Object.keys(z.keepout).length === 0) continue
      if (area && areaContains(area, at)) yield z.id
      continue
    }
    if (fills.some((f) => f.zoneId === z.id && f.layer === layer && f.polygons.some((poly) => fillTester(poly)(at)))) yield z.id
  }
}

/** The corner of a zone within `reach` of a point; `only` looks at one ring (a selected hole's). */
export function cornerAt(z: Zone, at: Vec2, reach: number, only?: number): ZoneCorner | null {
  return zoneCorners(z, only).find((c) => Math.hypot(c.at.x - at.x, c.at.y - at.y) <= reach) ?? null
}

/** The middles of the straight pieces of a zone's rings (of one ring with `only`): where dragging adds a corner. */
export function zoneMidpoints(z: Zone, only?: number): { ring: number; index: number; at: Vec2 }[] {
  const out: { ring: number; index: number; at: Vec2 }[] = []
  zoneRingPaths(z).forEach((p, ring) => {
    if (!p || (only !== undefined && only !== ring)) return
    p.segs.forEach((s, index) => {
      if (s.kind === "line") out.push({ ring, index, at: { x: (segStart(s).x + segEnd(s).x) / 2, y: (segStart(s).y + segEnd(s).y) / 2 } })
    })
  })
  return out
}

/** The middle of a straight piece within `reach` of a point: where dragging adds a corner. */
export function midpointAt(z: Zone, at: Vec2, reach: number, only?: number): { ring: number; index: number; at: Vec2 } | null {
  return zoneMidpoints(z, only).find((m) => Math.hypot(m.at.x - at.x, m.at.y - at.y) <= reach) ?? null
}

/** Whether the next click of the zone tool closes the polygon: it lands on the first corner of three or more. */
export const closesPolygon = (points: Vec2[], at: Vec2, reach: number): boolean => points.length >= 3 && Math.hypot(points[0].x - at.x, points[0].y - at.y) <= reach

export const ZONE_TOOL_KEY = "Z"
export const KEEPOUT_TOOL_KEY = "K"
export const PLACEMENT_TOOL_KEY = "J"
