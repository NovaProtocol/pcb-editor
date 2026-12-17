import { layerLabel } from "../model/stack"
import type { CopperLayer, Project, Zone } from "../model/types"
import { removeZoneHoles, takesCutout, zoneHoles } from "../model/zoneCutouts"
import { isWholeBoardPour, zoneLayers } from "../model/zones"
import { parseZoneHoleSelectionId, selectedZoneIds } from "../editor/pcb/zoneEditing"
import { projectApi } from "../store/projectStore"
import { uiApi } from "../store/uiStore"

// Zone cutouts (#428) from the canvas, the context menu, the Inspector and the command palette. Drawing one is the zone tool with the cutout armed
// (`cutoutOf`): the polygon it closes is cut out of that zone (`addZoneCutout`) instead of becoming a zone.

/** The zone a cutout would go into: the one selected (or the one whose hole is), else the whole-board pour on the layer shown. */
export function cutoutZoneFor(project: Project, selection: string[], layer: CopperLayer): Zone | null {
  const ids = selectedZoneIds(selection)
  const hole = selection.map(parseZoneHoleSelectionId).find((h) => h !== null)
  const id = ids.length === 1 ? ids[0] : (hole?.zone ?? null)
  const picked = id ? project.zones.find((z) => z.id === id) : undefined
  if (picked) return takesCutout(picked) ? picked : null
  if (ids.length > 1) return null
  return project.zones.find((z) => isWholeBoardPour(z) && !z.keepout && zoneLayers(z).includes(layer)) ?? null
}

/** How a zone is named in a menu or a message: "the GND pour on Top", "the keepout". */
export function zoneWords(project: Project, z: Zone): string {
  const where = layerLabel(project.board, zoneLayers(z)[0] ?? "top")
  if (z.keepout) return z.name ? `the rule area ${z.name}` : "the rule area"
  return `the ${z.net || "unnamed"} ${isWholeBoardPour(z) ? "pour" : "zone"} on ${where}`
}

/** Arms the zone tool to cut the next polygon it draws out of a zone, on the zone's layer. */
export function startZoneCutout(zoneId: string): void {
  const p = projectApi().project
  const z = p?.zones.find((x) => x.id === zoneId)
  if (!p || !z || !takesCutout(z)) return
  const ui = uiApi()
  if (ui.view !== "pcb") ui.setView("pcb")
  const layers = zoneLayers(z)
  if (!layers.includes(ui.activeLayer) && layers[0]) ui.setActiveLayer(layers[0])
  ui.setPcbTool("zone")
  ui.setZoneDraft(null)
  ui.setCutoutOf(zoneId)
}

/** The selected holes taken out of their zones, one commit. */
export function deleteZoneHoles(holes: { zone: string; ring: number }[]): string {
  if (!holes.length) return ""
  const byZone = new Map<string, number[]>()
  for (const h of holes) byZone.set(h.zone, [...(byZone.get(h.zone) ?? []), h.ring])
  projectApi().commit((x) => [...byZone].reduce((p, [zone, rings]) => removeZoneHoles(p, zone, rings), x))
  uiApi().select(uiApi().selection.filter((s) => !s.startsWith("zh:")))
  return holes.length === 1 ? "Removed the cutout" : `Removed ${holes.length} cutouts`
}

/** How many holes a zone has, for the Inspector. */
export const holeCount = (z: Zone): number => zoneHoles(z).length
