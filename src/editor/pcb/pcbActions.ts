import { normalizeAngle } from "../../lib/geometry"
import { alignParts, distributeParts, type AlignEdge, type DistributeAxis } from "../../model/align"
import { removeDimensions, removeImages, touchesGroup } from "../../model/boardObjects"
import { rotateObjects } from "../../model/groupMoves"
import { nextCopperLayer } from "../../model/layerOps"
import { removeItems, updateComponent } from "../../model/ops"
import { parseOutlineSelectionId, removeOutlinePath } from "../../model/outlineOps"
import { parsePadSelectionId } from "../../model/padSelection"
import { MM_PER_MIL, type LengthUnit } from "../../model/rules"
import { selectedMountingHoles } from "../../model/board"
import { removeGraphics } from "../../model/shapeOps"
import { clampLayer } from "../../model/stack"
import { removeBoardTexts, removePartText, updateBoardTexts, updatePartText } from "../../model/textOps"
import { parseTextId, worldTexts } from "../../model/texts"
import type { Project } from "../../model/types"
import { removeZones } from "../../model/zoneOps"
import { projectApi } from "../../store/projectStore"
import { commitFor } from "../../store/sheetScope"
import { selectionIds, uiApi } from "../../store/uiStore"
import { graphicIds } from "./shapeEditing"
import { textIds } from "./textEditing"
import { selectedZoneIds } from "./zoneEditing"

// What the PCB view does to its selection, one function each, so a key, the right-click menu and the command palette do the same thing.

/** The selected parts that are on the project: a hand moves, turns and flips each (a lock keeps a part out of automatic layout only, and is never shown). */
export function partsOf(project: Project, ids: string[]): string[] {
  if (!ids.length) return []
  const have = new Set(project.components.map((c) => c.id))
  return ids.filter((id) => have.has(id))
}

/** The selected parts, by component id. */
export const selectedParts = (): string[] => {
  const p = projectApi().project
  return p ? partsOf(p, selectionIds(uiApi().selection, "c")) : []
}

/** R: the selection a quarter turn counter-clockwise: one holding a group as one body, texts about their anchors, parts each about its own origin. What to say, if anything. */
export function rotateSelected(): string | null {
  const p = projectApi().project
  if (!p) return null
  const sel = uiApi().selection
  if (touchesGroup(p, sel)) {
    // A selection with a group in it turns as one body about the middle of its box.
    const turned = rotateObjects(p, sel)
    if (!turned) return null
    projectApi().commit(() => turned.project)
    return turned.notes.length ? turned.notes.join(". ") : null
  }
  if (textIds(sel).length && !selectionIds(sel, "c").length) {
    // Selected texts turn a quarter turn counter-clockwise about their own anchor.
    const ids = textIds(sel)
    projectApi().commit((x) => {
      const byId = new Map(worldTexts(x).map((t) => [t.id, t]))
      return ids.reduce((acc, id) => {
        const t = byId.get(id)
        const parsed = parseTextId(id)
        if (!t || !parsed) return acc
        return parsed.kind === "board" ? updateBoardTexts(acc, [parsed.text], { rot: t.rot + 90 }) : updatePartText(acc, parsed.component, parsed.index, { rot: t.rot + 90 })
      }, x)
    })
    return null
  }
  const comps = partsOf(p, selectionIds(sel, "c"))
  if (!comps.length) return null
  projectApi().commit((x) =>
    comps.reduce((acc, id) => {
      const c = acc.components.find((q) => q.id === id)
      return c ? updateComponent(acc, id, { pcb: { rot: normalizeAngle(c.pcb.rot + 90) } }) : acc
    }, x),
  )
  return null
}

/** F: the selected parts to the other side of the board. False when no part is selected (F then fits the board). */
export function flipSelected(): boolean {
  const comps = selectedParts()
  if (!comps.length) return false
  projectApi().commit((p) =>
    comps.reduce((acc, id) => {
      const c = acc.components.find((x) => x.id === id)
      return c ? updateComponent(acc, id, { pcb: { side: c.pcb.side === "top" ? "bottom" : "top" } }) : acc
    }, p),
  )
  return true
}

/**
 * Delete: what is selected of the board's own things (tracks, vias, drawings, texts, dimensions, images, pieces of the outline, zones, the corner
 * holes). With `parts`, the selected parts too, as the Inspector's Delete takes them: from the schematic as well. Whether anything went, or
 * a note saying why nothing could.
 */
export function deleteSelected({ parts = false } = {}): { done: boolean; note?: string } {
  const sel = uiApi().selection
  const project = projectApi().project
  if (!project) return { done: false }
  const comps = parts ? partsOf(project, selectionIds(sel, "c")) : []
  const traces = selectionIds(sel, "t")
  const vias = selectionIds(sel, "v")
  const drawings = graphicIds(sel)
  const texts = textIds(sel)
  const dims = selectionIds(sel, "m")
  const images = selectionIds(sel, "i")
  const outlinePieces = sel.map(parseOutlineSelectionId).filter((x): x is { path: number; seg: number } => x !== null)
  const zoneIds = selectedZoneIds(sel)
  // The corner holes go together: they are one setting of the board (the Board section's Mounting holes brings them back).
  const holes = selectedMountingHoles(sel).length > 0
  if (!comps.length && !traces.length && !vias.length && !drawings.length && !texts.length && !dims.length && !images.length && !outlinePieces.length && !zoneIds.length && !holes) {
    return sel.some((id) => parsePadSelectionId(id)) ? { done: false, note: "A pad is part of its part's land pattern: select the part to delete it" } : { done: false }
  }
  const rest = (current: Project): Project => {
    const p0 = holes ? { ...current, board: { ...current.board, mountingHoles: null } } : current
    const p = zoneIds.length ? removeZones(p0, zoneIds) : p0
    // Shapes of the outline go last index first, so the others keep their numbers.
    const shapesOut = [...new Set(outlinePieces.map((x) => x.path))].sort((a, b) => b - a).reduce((acc, idx) => removeOutlinePath(acc, idx), p)
    const copper = traces.length || vias.length ? removeItems(shapesOut, { traces, vias }) : shapesOut
    let out = drawings.length ? removeGraphics(copper, drawings) : copper
    if (dims.length) out = removeDimensions(out, dims)
    if (images.length) out = removeImages(out, images)
    const parsed = texts.map(parseTextId)
    const board = parsed.flatMap((q) => (q?.kind === "board" ? [q.text] : []))
    if (board.length) out = removeBoardTexts(out, board)
    // A part's own text goes, last index first; its reference and value stay (hide them in the Inspector).
    for (const q of parsed.filter((x): x is Extract<typeof x, { kind: "part" }> => x?.kind === "part").sort((a, b) => b.index - a.index)) out = removePartText(out, q.component, q.index)
    return out
  }
  const others = traces.length + vias.length + drawings.length + texts.length + dims.length + images.length + outlinePieces.length + zoneIds.length + (holes ? 1 : 0)
  // One part alone goes from the use of its sheet, as the Inspector's Delete part takes it; with more, as its Delete selection does, in one step.
  if (comps.length === 1 && !others) commitFor(comps[0], (p) => removeItems(p, { components: comps }))
  else projectApi().commit((p) => rest(comps.length ? removeItems(p, { components: comps }) : p))
  uiApi().clearSelection()
  return { done: true }
}

/** The active copper layer one down the stack (L, PgDn), or one up (⇧L, PgUp). */
export function stepActiveLayer(step: 1 | -1) {
  const p = projectApi().project
  if (!p) return
  uiApi().setActiveLayer(nextCopperLayer(p, clampLayer(p.board, uiApi().activeLayer), step))
}

/** The selected parts brought to one edge or centre line (`alignParts`): one undo step. */
export function alignSelected(edge: AlignEdge) {
  const ids = selectedParts()
  projectApi().commit((p) => alignParts(p, ids, edge))
}

/** The selected parts spread evenly along an axis (`distributeParts`): one undo step. */
export function distributeSelected(axis: DistributeAxis) {
  const ids = selectedParts()
  projectApi().commit((p) => distributeParts(p, ids, axis))
}

/** The ways the selection can be aligned, as the menus and the palette name them. */
export const ALIGN_CHOICES: { edge: AlignEdge; label: string; keywords: string[] }[] = [
  { edge: "left", label: "Align left edges", keywords: ["left"] },
  { edge: "right", label: "Align right edges", keywords: ["right"] },
  { edge: "top", label: "Align top edges", keywords: ["top", "up"] },
  { edge: "bottom", label: "Align bottom edges", keywords: ["bottom", "down"] },
  { edge: "centerX", label: "Align centres in a column", keywords: ["center", "middle", "vertical", "column"] },
  { edge: "centerY", label: "Align centres in a row", keywords: ["center", "middle", "horizontal", "row"] },
]
export const DISTRIBUTE_CHOICES: { axis: DistributeAxis; label: string; keywords: string[] }[] = [
  { axis: "x", label: "Distribute left to right", keywords: ["horizontally", "space evenly", "spread"] },
  { axis: "y", label: "Distribute top to bottom", keywords: ["vertically", "space evenly", "spread"] },
]

// ---------- the snap grid ----------

/** The snap grids offered, in millimetres: metric steps, then 5, 10, 25 and 50 mil. */
export const PCB_GRIDS_MM = [0.05, 0.1, 0.25, 0.5, 1]
export const PCB_GRIDS_MIL = [5, 10, 25, 50].map((mil) => Math.round(mil * MM_PER_MIL * 1e4) / 1e4)

const isMilGrid = (mm: number) => PCB_GRIDS_MIL.some((g) => Math.abs(g - mm) < 1e-6)

/** A grid as people name it: "0.25 mm", "25 mil". An inch grid is named in mil, a metric one in mm. */
export function gridLabel(mm: number): string {
  return isMilGrid(mm) ? `${Math.round(mm / MM_PER_MIL)} mil` : `${Number(mm.toFixed(4))} mm`
}

/** The grids in the order a menu lists them: those of the unit the user works in first. */
export const gridChoices = (unit: LengthUnit): number[] => (unit === "mil" ? [...PCB_GRIDS_MIL, ...PCB_GRIDS_MM] : [...PCB_GRIDS_MM, ...PCB_GRIDS_MIL])

export const sameGrid = (a: number, b: number) => Math.abs(a - b) < 1e-6

/** The PCB view's snap grid now (mm). */
export const pcbGrid = (): number => uiApi().settings.pcbGrid

export const setPcbGrid = (mm: number) => uiApi().updateSettings({ pcbGrid: mm })

// ---------- the view ----------

let boardFit: (() => void) | null = null

/** The PCB view's own fit to the board (F), for the palette: the open PCB view registers it, and the returned function takes it back. */
export function registerBoardFit(fit: () => void): () => void {
  boardFit = fit
  return () => {
    if (boardFit === fit) boardFit = null
  }
}

/** Fit the board in the PCB view, when one is open. */
export const fitBoard = () => boardFit?.()
