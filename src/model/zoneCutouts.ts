import { FillRule } from "@countertype/clipper2-ts"
import { signedArea } from "./outline"
import { flattenPath, type ShapePath } from "./shapes"
import type { Project, Vec2, Zone } from "./types"
import { areaMm2, boardLoops, difference, intersect, ring, toVec, union, upright } from "./zoneGeom"
import { dedupe, MIN_CORNERS, zoneRingPaths } from "./zoneOps"
import { polygonPath } from "./zones"

// Zone cutouts (#428): a hole drawn into a zone, as KiCad's Add a cutout. A zone with a polygon keeps its holes as KiCad stores them, in its
// outline after the first path; a whole-board pour has no polygon, so its holes are its own list (`Zone.cutouts`) and it stays the board's pour.
// Either way a hole is ring 1 and up (`zoneRingPaths`), so the PCB view edits both alike. Every change is a pure function returning a new project.

/** The holes of a zone, in ring order (ring 1 first). */
export const zoneHoles = (z: Zone): ShapePath[] => zoneRingPaths(z).slice(1).filter((p): p is ShapePath => p !== null)

/** Whether a zone can have a cutout drawn into it: a pour or a rule area of the board itself, not a teardrop or a zone of a part. */
export const takesCutout = (z: Zone): boolean => z.teardrop === undefined && z.part === undefined && (!!z.outline?.length || !z.keepout)

/** A hole's area below this (mm²) is nothing: a sliver left by a cutout along an edge. */
const SLIVER_MM2 = 1e-4

/** The polygon of a path as a Clipper ring wound as an outline. */
const ringOf = (p: ShapePath) => upright(ring(flattenPath({ ...p, closed: true })))

/** A Clipper ring back as a closed path of straight pieces. */
const pathOf = (r: ReturnType<typeof ring>): ShapePath => polygonPath(toVec(r))

export type CutoutResult = { project: Project; zone: Zone; /** The ring the new hole is, or null when the cutout notched the outline instead. */ ring: number | null } | { error: string }

/**
 * A cutout drawn into a zone. Inside the zone and clear of its holes, it is a hole of its own, kept exactly as drawn. Across the zone's edge it takes
 * that bite out of the outline, as KiCad's cutout does, and over other holes it joins them into one (both made of straight pieces then). A cutout that
 * would cut the zone in two, or leave nothing of it, is refused, as is one off the zone. A whole-board pour's cutout keeps to the board.
 */
export function addZoneCutout(project: Project, zoneId: string, points: Vec2[]): CutoutResult {
  const z = project.zones.find((x) => x.id === zoneId)
  if (!z) return { error: "That zone is not on the board any more" }
  if (!takesCutout(z)) return { error: z.teardrop ? "A teardrop is its track's copper: it has no cutouts" : "This zone belongs to a part: change it in the part's footprint" }
  const pts = dedupe(points)
  if (pts.length < MIN_CORNERS || Math.abs(signedArea(pts)) < 1e-9) return { error: "A cutout needs three corners that do not lie on a line" }
  const cut = [upright(ring(pts))]
  const zone = z.outline ? cutPolygon(z, pts, cut) : cutWholeBoard(project, z, pts, cut)
  if ("error" in zone) return zone
  return { project: { ...project, zones: project.zones.map((x) => (x.id === zoneId ? zone.zone : x)), updatedAt: Date.now() }, zone: zone.zone, ring: zone.ring }
}

/** A whole-board pour's cutout: clipped to the board, and joined with the cutouts it overlaps. */
function cutWholeBoard(project: Project, z: Zone, pts: Vec2[], cut: ReturnType<typeof ring>[]): { zone: Zone; ring: number } | { error: string } {
  const board = boardLoops(project.board)
  const on = intersect(cut, board)
  if (areaMm2(on) < SLIVER_MM2) return { error: "That cutout is off the board" }
  // Kept as drawn when it lies on the board; else the part of it that does.
  const inside = areaMm2(difference(cut, board)) < SLIVER_MM2
  const holes = z.cutouts ?? []
  const touching = holes.map((h, i) => ({ h, i })).filter(({ h }) => areaMm2(intersect([ringOf(h)], on)) > SLIVER_MM2)
  let added: ShapePath[]
  if (!touching.length) added = inside ? [polygonPath(pts)] : on.filter((r) => areaMm2([r]) > SLIVER_MM2).map(pathOf)
  else added = union([...on, ...touching.map(({ h }) => ringOf(h))]).filter((r) => signedArea(toVec(r)) > 0 && areaMm2([r]) > SLIVER_MM2).map(pathOf)
  if (!added.length) return { error: "That cutout is off the board" }
  const gone = new Set(touching.map(({ i }) => i))
  const cutouts = [...holes.filter((_, i) => !gone.has(i)), ...added]
  return { zone: { ...z, cutouts }, ring: cutouts.length }
}

/** A polygon zone's cutout: a hole as drawn when it lies inside, clear of the other holes; otherwise the zone's polygon less the cutout. */
function cutPolygon(z: Zone, pts: Vec2[], cut: ReturnType<typeof ring>[]): { zone: Zone; ring: number | null } | { error: string } {
  const rings = z.outline!.map((p) => flattenPath({ ...p, closed: true }))
  const outer = [upright(ring(rings[0]))]
  if (!intersect(cut, outer).length || areaMm2(intersect(cut, outer)) < SLIVER_MM2) return { error: "That cutout is outside the zone" }
  const holes = rings.slice(1).map((r) => upright(ring(r)))
  const inside = areaMm2(difference(cut, outer)) < SLIVER_MM2
  const clear = holes.every((h) => areaMm2(intersect(cut, [h])) < SLIVER_MM2)
  if (inside && clear) {
    const outline = [...z.outline!, polygonPath(pts)]
    return { zone: { ...z, outline }, ring: outline.length - 1 }
  }
  // The zone as it fills (its outline less its holes) less the cutout, which must leave one piece.
  const area = difference(union([outer[0]], [], FillRule.EvenOdd), union(holes))
  const left = difference(area, cut).filter((r) => areaMm2([r]) > SLIVER_MM2)
  const outlines = left.filter((r) => signedArea(toVec(r)) > 0)
  if (!outlines.length) return { error: "That cutout covers the whole zone: delete the zone instead" }
  if (outlines.length > 1) return { error: "That cutout would cut the zone in two: draw a smaller one, or two zones" }
  const inner = left.filter((r) => signedArea(toVec(r)) < 0)
  const outline = [pathOf(outlines[0]), ...inner.map((r) => pathOf([...r].reverse()))]
  // The hole the cutout became, if it is one: the one holding a corner of the cutout's middle.
  const mid = { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length }
  const at = inner.findIndex((r) => areaMm2(intersect([upright(r)], cut)) > SLIVER_MM2 && pointIn(mid, toVec(r)))
  return { zone: { ...z, outline }, ring: at >= 0 ? at + 1 : null }
}

function pointIn(p: Vec2, pts: Vec2[]): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const u = pts[i]
    const v = pts[j]
    if (u.y > p.y !== v.y > p.y && p.x < ((v.x - u.x) * (p.y - u.y)) / (v.y - u.y) + u.x) inside = !inside
  }
  return inside
}

/** Holes of a zone taken out by ring (1 and up); the outline (ring 0) is never one of them. The project is the same object when none is there. */
export function removeZoneHoles(project: Project, zoneId: string, rings: Iterable<number>): Project {
  const z = project.zones.find((x) => x.id === zoneId)
  if (!z) return project
  const gone = new Set([...rings].filter((r) => r >= 1))
  const paths = zoneRingPaths(z)
  if (![...gone].some((r) => paths[r])) return project
  let next: Zone
  if (z.outline) next = { ...z, outline: z.outline.filter((_, i) => !gone.has(i)) }
  else {
    const cutouts = (z.cutouts ?? []).filter((_, i) => !gone.has(i + 1))
    next = { ...z }
    if (cutouts.length) next.cutouts = cutouts
    else delete next.cutouts
  }
  return { ...project, zones: project.zones.map((x) => (x.id === zoneId ? next : x)), updatedAt: Date.now() }
}

/** The area of one hole (mm²), for a message or the Inspector. */
export function holeArea(z: Zone, ringIndex: number): number {
  const p = zoneRingPaths(z)[ringIndex]
  return p ? Math.abs(signedArea(flattenPath({ ...p, closed: true }))) : 0
}
