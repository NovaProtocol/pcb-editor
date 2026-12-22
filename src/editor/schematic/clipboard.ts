import { round } from "../../lib/geometry"
import { contentsOf } from "../../model/blocks"
import { drawingBounds } from "../../model/drawings"
import { pasteItems, type Clipboard } from "../../model/schematicEdit"
import type { Project, Vec2 } from "../../model/types"
import { getConnectivity } from "../../store/analysis"
import { projectApi } from "../../store/projectStore"
import { commitHere, shownProject } from "../../store/sheetScope"
import { selectionIds, uiApi } from "../../store/uiStore"

// Copy on the schematic: what a selection copies. Pasting it back is `pasteItems` in
// `model/schematicEdit.ts`, which refuses a paste that would change what the sheet's pins connect to.
// Here rather than in the canvas, so ⌘C, ⌘V and ⌘D and the Edit menu run the same code.

/** The selected parts, wires, labels and drawings, with everything the selected blocks hold. */
export function selectedItems(p: Project, sel: string[]) {
  const held = contentsOf(p, selectionIds(sel, "b"))
  return {
    components: [...new Set([...selectionIds(sel, "c"), ...held.components])],
    labels: [...new Set([...selectionIds(sel, "l"), ...held.labels])],
    wires: [...new Set([...selectionIds(sel, "w"), ...held.wires])],
    drawings: [...new Set([...selectionIds(sel, "d"), ...held.drawings])],
  }
}

let clipboard: Clipboard | null = null

/** Where a duplicate lands, and a paste with no pointer on the sheet: half a grid step right and up of the original. */
const BESIDE: Vec2 = { x: 0.5, y: -0.5 }

/** The selection on the shown sheet of a project as something to copy, or null when it holds nothing a paste would bring. */
function selectionClip(whole: Project | null = projectApi().project, sel: string[] = uiApi().selection): Clipboard | null {
  if (!whole || !sel.length) return null
  const p = shownProject(whole)
  const clip: Clipboard = { project: p, ...selectedItems(p, sel), blocks: selectionIds(sel, "b") }
  return clip.components.length || clip.wires.length || clip.labels.length || clip.drawings?.length ? clip : null
}

/** Whether a selection (the one on the schematic by default) holds something to copy: a part, a wire, a label or a drawing. */
export const schematicCopyable = (project?: Project | null, selection?: string[]) => !!selectionClip(project, selection)

/** Whether something copied on the schematic is waiting to be pasted. */
export const hasSchematicClip = () => !!clipboard

/** Paste or duplicate, with a note on the canvas instead when it would have changed what the sheet's pins connect to. */
function pasteOnSheet(clip: Clipboard, offset: Vec2, what: string) {
  uiApi().clearNotice() // what was said about the last edit is not about this one
  const res = pasteItems(shownProject(), clip, offset, what, { conn: getConnectivity })
  if (!res.ok) {
    uiApi().showNotice(res.message)
    return
  }
  commitHere(() => res.project)
  uiApi().select(res.selection)
}

/** Copy the selection; false with nothing to copy. */
export function copySchematicSelection(): boolean {
  const clip = selectionClip()
  if (!clip) return false
  clipboard = clip
  return true
}

/** Copy the selection and paste it beside itself; false with nothing to copy. */
export function duplicateSchematicSelection(): boolean {
  const clip = selectionClip()
  if (!clip) return false
  clipboard = clip
  pasteOnSheet(clip, BESIDE, "duplicate")
  return true
}

/** Paste what was copied: its first part (or wire, or drawing) at `at` on the sheet, or beside the original with no point given. */
export function pasteSchematic(at: Vec2 | null = null): boolean {
  const src = clipboard
  if (!src) return false
  const firstDrawing = src.project.drawings?.find((d) => d.id === src.drawings?.[0])
  const anchor =
    src.project.components.find((x) => x.id === src.components[0])?.sch ??
    src.project.wires.find((w) => w.id === src.wires[0])?.points[0] ??
    (firstDrawing && (firstDrawing.type === "line" ? firstDrawing.points[0] : "x" in firstDrawing ? firstDrawing : { x: drawingBounds(firstDrawing).minX, y: drawingBounds(firstDrawing).minY }))
  const offset = at && anchor ? { x: round(at.x - anchor.x), y: round(at.y - anchor.y) } : BESIDE
  pasteOnSheet(src, offset, "paste")
  return true
}
