import { arcOf, isArcTrace, pointArcDistance } from "../../model/arcTracks"
import { pointSegmentDistance } from "../../lib/geometry"
import { BOARD_OWNER, endMeets, isNpthItem, type CopperItem } from "../../model/pcb"
import { resolvedComponents } from "../../model/ruleAreas"
import { viaLayers } from "../../model/stack"
import type { CopperLayer, Project, Via } from "../../model/types"
import type { LayerVisibility } from "../../store/uiStore"
import { hitIndex } from "./hitIndex"

// Stitching vias and routing vias, told apart so the PCB view can show, hide and colour them separately (a user's request, December 2026: a board's
// stitching vias were most of what was drawn, and hid the routing). A routing via carries a connection: a track or a pad touches it. A stitching
// via only ties pours together: the stitcher's own (`Via.net`) or a via on a net (`routedNet`), as KiCad's via stitching lays them, that nothing
// but pours touches. A track drawn onto a stitcher's via makes it a routing via: hidden with the stitching ones, the track would end on nothing. A via that touches nothing and is on no net (one just put down with the via tool, to route to) is a routing via still to be
// routed: hiding stitching vias does not hide it. The checks' `copperTouches` (model/pcb.ts) is not used: it counts copper of the via's own net,
// which a big board's analysis has only once the worker's lands, so every via would draw as a routing one while it opens, then all change at once.

/**
 * What a project's pads and copper are made from, besides its vias: the stitching vias are found again only when one of these changes. The parts are
 * the ones the board has (`resolvedComponents`, the same array while nothing that decides it changes), not `components`: a sheet or a rule area
 * taken off the board takes its parts' pads with it.
 */
const copperOf = (p: Project): unknown[] => [p.traces, resolvedComponents(p), p.parts, p.footprints, p.board]

/** The stitching vias found last for a board's vias, with the copper they were found for: a board no longer open takes its entry with it. */
const kept = new WeakMap<Via[], { copper: unknown[]; ids: ReadonlySet<string> }>()

/**
 * The ids of a project's stitching vias: the ones the stitcher laid (`net`) or on a net (`routedNet`: a KiCad board's, Sakura's `place_vias`)
 * that no track and no pad of a part touches on a layer they run through (a board's corner mounting holes are not parts). Found again
 * only when the vias or their copper change (`copperOf`): the worker's analysis of the same copper and an edit of the schematic leave it.
 */
export function stitchingVias(p: Project, items: CopperItem[]): ReadonlySet<string> {
  const copper = copperOf(p)
  const last = kept.get(p.vias)
  if (last && last.copper.every((x, i) => x === copper[i])) return last.ids
  const touched = touchedVias(p, items)
  const ids = new Set<string>()
  p.vias.forEach((v, i) => {
    if (!touched[i] && (v.net || v.routedNet)) ids.add(v.id)
  })
  kept.set(p.vias, { copper, ids })
  return ids
}

/** For each via of `p` (by index), whether a track or a part's pad touches it on a layer it runs through. */
function touchedVias(p: Project, items: CopperItem[]): Uint8Array {
  const index = hitIndex(p, items)
  const spans = p.vias.map((v) => viaLayers(p.board, v))
  // Most routing vias have a track ending on them: found from the tracks' ends first, each asked of the vias near it, so only the rest are
  // measured against every piece of track near them. Measuring every via against every piece took a second on a dense board (18,490 tracks,
  // 5,115 vias).
  const touched = new Uint8Array(p.vias.length)
  for (const t of p.traces) {
    if (!t.points.length) continue
    const half = t.width / 2
    for (let end = 0; end < 2; end++) {
      const q = t.points[end ? t.points.length - 1 : 0]
      index.viaGrid.some({ minX: q.x - half, minY: q.y - half, maxX: q.x + half, maxY: q.y + half }, (i) => {
        const v = p.vias[i]
        if (!touched[i] && spans[i].includes(t.layer) && Math.hypot(q.x - v.x, q.y - v.y) <= v.diameter / 2 + half + 1e-6) touched[i] = 1
        return false
      })
    }
  }
  p.vias.forEach((v, i) => {
    if (!touched[i] && touchesConnection(p, index, v, spans[i])) touched[i] = 1
  })
  return touched
}

/** Whether a track or a part's pad touches a via on a layer it runs through. A hole with no copper (`isNpthItem`) carries nothing. */
function touchesConnection(p: Project, index: ReturnType<typeof hitIndex>, v: Via, span: CopperLayer[]): boolean {
  const r = v.diameter / 2
  const box = { minX: v.x - r, minY: v.y - r, maxX: v.x + r, maxY: v.y + r }
  for (const i of index.padGrid.near(box)) {
    const it = index.pads[i]
    if (it.pad.componentId === BOARD_OWNER || isNpthItem(it) || !it.layers.some((l) => span.includes(l))) continue
    const b = it.box
    if (v.x < b.minX - r || v.x > b.maxX + r || v.y < b.minY - r || v.y > b.maxY + r) continue
    if (endMeets(v, r, it)) return true
  }
  for (const i of index.traceGrid.near(box)) {
    const t = p.traces[i]
    if (!span.includes(t.layer)) continue
    const reach = r + t.width / 2 + 1e-6
    if (isArcTrace(t)) {
      if (pointArcDistance(v, arcOf(t.points)) <= reach) return true
      continue
    }
    // Each piece by its box first: a dense board has a hundred tracks near a via.
    for (let s = 0; s < t.points.length - 1; s++) {
      const a = t.points[s]
      const b = t.points[s + 1]
      if (v.x < Math.min(a.x, b.x) - reach || v.x > Math.max(a.x, b.x) + reach || v.y < Math.min(a.y, b.y) - reach || v.y > Math.max(a.y, b.y) + reach) continue
      if (pointSegmentDistance(v, a, b) <= reach) return true
    }
  }
  return false
}

/**
 * Whether the PCB view draws a via, by what it is: routing vias and stitching vias are shown and hidden apart in the Layers menu. The kinds are
 * asked for (`stitching`) only when one kind is shown and the other is not.
 */
export function viaShown(layers: Pick<LayerVisibility, "vias" | "stitchingVias">, stitching: () => ReadonlySet<string>, id: string): boolean {
  if (layers.vias === layers.stitchingVias) return layers.vias
  return stitching().has(id) ? layers.stitchingVias : layers.vias
}
