import { boxesOverlap, pointSegmentDistance, type Box } from "../lib/geometry"
import { pcbPads } from "./instances"
import { pointPadDistance, segmentPadDistance } from "./pcb"
import { polygonHitsWire } from "./polygonHits"
import { flattenPath } from "./shapes"
import type { ComponentInstance, Project, Trace, Zone } from "./types"

// Copper on a board that a part's place decides: shared by place_parts and by taking a part off the board.

/** Unlocked and locked traces and vias whose copper touches a pad of one of these parts, as they stand now. */
export function copperOn(project: Project, parts: ComponentInstance[]) {
  const pads = parts.flatMap((c) => (c.pcb.placed ? pcbPads(c) : []))
  const traces = project.traces.filter((t) =>
    t.points.slice(1).some((p, i) => pads.some((pad) => pad.layers.includes(t.layer) && segmentPadDistance(t.points[i], p, pad) <= t.width / 2 + 1e-6)),
  )
  const vias = project.vias.filter((v) => !v.net && pads.some((pad) => pointPadDistance(v, pad) <= v.diameter / 2 + 1e-6))
  return { traces, vias }
}

/**
 * Delete traces and vias. A routed via that a removed trace ended on, and that no trace left standing
 * and no pad touches, joins nothing any more and goes with it; so does a teardrop (below).
 */
export function removeCopper(project: Project, traceIds: Set<string>, viaIds: Set<string>): Project {
  const gone = project.traces.filter((t) => traceIds.has(t.id))
  const traces = project.traces.filter((t) => !traceIds.has(t.id))
  const pads = project.components.flatMap((c) => (c.pcb.placed ? pcbPads(c) : []))
  const touches = (t: Project["traces"][number], v: Project["vias"][number]) =>
    t.points.some((pt, i) => (i === 0 ? pointSegmentDistance(v, pt, pt) : pointSegmentDistance(v, t.points[i - 1], pt)) <= t.width / 2 + v.diameter / 2 + 1e-6)
  const orphan = (v: Project["vias"][number]) =>
    !v.net && !v.locked && !v.fence && gone.some((t) => touches(t, v)) && !traces.some((t) => touches(t, v)) && !pads.some((pad) => pointPadDistance(v, pad) <= v.diameter / 2 + 1e-6)
  const vias = project.vias.filter((v) => !viaIds.has(v.id) && !orphan(v))
  return { ...project, updatedAt: Date.now(), traces, vias, zones: withoutStaleTeardrops(project.zones, gone, traces) }
}

/**
 * The zones less each teardrop a removed trace touched that no trace left standing touches. KiCad makes a teardrop where a track
 * meets a pad, a via or another track, as a zone of its own (`Zone.teardrop`), and it is the track's: with the track gone it is a
 * flare of copper pointing at nothing. Clearing a KiCad board's routing used to leave them all (Corne had 897, ESP32-PoE 608),
 * stale copper the router had to go round and hundreds of zones to fill again on every check: ESP32-EVB routed 15% with them and
 * 100% without. A teardrop no removed trace touched (one with no track at all) and a locked one stay.
 */
export function withoutStaleTeardrops(zones: Zone[], gone: readonly Trace[], kept: readonly Trace[]): Zone[] {
  if (!gone.length || !zones.some((z) => z.teardrop)) return zones
  const boxOf = (t: Trace) => {
    const r = t.width / 2
    return t.points.reduce((b, p) => ({ minX: Math.min(b.minX, p.x - r), minY: Math.min(b.minY, p.y - r), maxX: Math.max(b.maxX, p.x + r), maxY: Math.max(b.maxY, p.y + r) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity })
  }
  const goneBoxes = gone.map(boxOf)
  let keptBoxes: Box[] | null = null
  const stale = new Set<string>()
  for (const z of zones) {
    if (!z.teardrop || z.locked || !z.outline?.length) continue
    const ring = flattenPath(z.outline[0])
    if (ring.length < 3) continue
    const box = ring.reduce((b, p) => ({ minX: Math.min(b.minX, p.x), minY: Math.min(b.minY, p.y), maxX: Math.max(b.maxX, p.x), maxY: Math.max(b.maxY, p.y) }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity })
    const layers = z.layers?.length ? z.layers : [z.layer]
    const hits = (t: Trace, tb: Box) => boxesOverlap(tb, box) && layers.includes(t.layer) && t.points.slice(1).some((p, i) => polygonHitsWire(ring, t.points[i], p, t.width / 2))
    if (!gone.some((t, i) => hits(t, goneBoxes[i]))) continue
    keptBoxes ??= kept.map(boxOf)
    if (kept.some((t, i) => hits(t, keptBoxes![i]))) continue
    stale.add(z.id)
  }
  return stale.size ? zones.filter((z) => !stale.has(z.id)) : zones
}

/** What taking a part off the board removed, as a sentence ending in a space-free full stop; empty when nothing went. */
export function copperRemovedNote(before: Project, after: Project): string {
  const t = before.traces.length - after.traces.length
  const v = before.vias.length - after.vias.length
  if (t <= 0 && v <= 0) return ""
  const parts = [t > 0 ? `${t} trace${t === 1 ? "" : "s"}` : "", v > 0 ? `${v} via${v === 1 ? "" : "s"}` : ""].filter(Boolean)
  return `${parts.join(" and ")} that touched its pads ${t + v === 1 ? "was" : "were"} removed (locked copper stays)`
}

/** Copper that reaches the pads of parts that are leaving the board: the unlocked traces and vias go, as they do when a part moves away. */
export function withoutCopperOf(project: Project, parts: ComponentInstance[]): Project {
  const attached = copperOn(project, parts)
  const traces = new Set(attached.traces.filter((t) => !t.locked).map((t) => t.id))
  const vias = new Set(attached.vias.filter((v) => !v.locked).map((v) => v.id))
  return traces.size || vias.size ? removeCopper(project, traces, vias) : project
}
