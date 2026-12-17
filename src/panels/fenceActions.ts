import { parseOutlineSelectionId } from "../model/outlineOps"
import type { Project } from "../model/types"
import { addViaFence, fenceVias, planViaFence, removeViaFence, skippedSentence, type FenceAlong, type FenceSettings } from "../model/viaFence"
import { parseZoneHoleSelectionId } from "../editor/pcb/zoneEditing"
import { zoneRingPath } from "../model/zoneOps"
import { getLiveAnalysis } from "../store/analysis"
import { projectApi } from "../store/projectStore"
import { uiApi } from "../store/uiStore"

// Via fences (#437) from the canvas, the context menu and the command palette: each placing or removal is one commit (one undo step), answered
// with a sentence. The geometry and checks are `model/viaFence.ts`.

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/** What a selection can be fenced along: its traces, else its pieces of board outline, else one hole of a zone. Null when it is none of those. */
export function fenceAlongSelection(project: Project, selection: readonly string[]): FenceAlong | null {
  const traces = new Set(project.traces.map((t) => t.id))
  const ids = selection.filter((s) => s.startsWith("t:") && traces.has(s.slice(2))).map((s) => s.slice(2))
  if (ids.length) return { kind: "traces", ids }
  const pieces = selection.filter((s) => parseOutlineSelectionId(s) !== null)
  if (pieces.length) return { kind: "outline", pieces }
  for (const s of selection) {
    const hole = parseZoneHoleSelectionId(s)
    const z = hole ? project.zones.find((x) => x.id === hole.zone) : undefined
    if (hole && z && zoneRingPath(z, hole.ring)) return { kind: "hole", zone: hole.zone, ring: hole.ring }
  }
  return null
}

/** Lays a fence's vias, in place of the fences `replacing` names (a fence laid again), as one undo step, and says what it did. */
export function placeViaFence(along: FenceAlong, settings: FenceSettings, replacing?: ReadonlySet<string>): string {
  const p = projectApi().project
  if (!p) return ""
  const plan = planViaFence(p, getLiveAnalysis(p), along, settings, replacing)
  const left = skippedSentence(plan.skipped)
  if (!plan.vias.length) return plan.skipped.length ? `No via fits: ${left}` : "There is nothing to fence along"
  const old = replacing?.size ? p.vias.filter((v) => v.fence && replacing.has(v.fence)).length : 0
  projectApi().commit((x) => addViaFence(x, plan, replacing))
  return `Placed a fence of ${plural(plan.vias.length, "via")}${old ? ` in place of the ${old} there` : ""}${left ? ` (left out ${left})` : ""}`
}

/** The ids of the fences on the board. */
export const fenceIds = (project: Pick<Project, "vias">): Set<string> => new Set(project.vias.flatMap((v) => (v.fence ? [v.fence] : [])))

/** Every via of a fence gone, as one undo step. */
export function removeFence(fence: string): string {
  let removed = 0
  projectApi().commit((x) => {
    const r = removeViaFence(x, fence)
    removed = r.removed
    return r.project
  })
  if (removed) uiApi().select(uiApi().selection.filter((s) => !s.startsWith("v:") || projectApi().project?.vias.some((v) => `v:${v.id}` === s)))
  return removed ? `Removed the via fence (${plural(removed, "via")})` : "That via fence is gone already"
}

/** Every via of a fence selected. */
export function selectFence(fence: string): void {
  const p = projectApi().project
  if (p) uiApi().select(fenceVias(p, fence).map((v) => `v:${v.id}`))
}

/** The fence of the selected vias, when they are all of one. */
export function selectedFence(project: Project, selection: readonly string[]): string | null {
  const vias = selection.filter((s) => s.startsWith("v:"))
  if (!vias.length) return null
  const fences = new Set(vias.map((s) => project.vias.find((v) => v.id === s.slice(2))?.fence ?? null))
  const [only] = fences
  return fences.size === 1 && only ? only : null
}
