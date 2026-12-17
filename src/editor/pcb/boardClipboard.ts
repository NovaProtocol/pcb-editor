import { create } from "zustand"
import { snapPoint } from "../../lib/geometry"
import { arrayPlaces, boardClip, boxMiddle, duplicateSpot, pasteOnBoard, type ArraySpec, type BoardClip, type BoardPasteResult } from "../../model/boardCopy"
import { copyChannelLayout } from "../../model/channelLayout"
import { getConnectivity } from "../../model/connectivityCache"
import type { Project, Vec2 } from "../../model/types"
import { getLiveAnalysis } from "../../store/analysis"
import { projectApi } from "../../store/projectStore"
import { uiApi } from "../../store/uiStore"

// Copy, paste, duplicate and arrays on the PCB, as the keys (⌘C, ⌘V, ⌘D), the right-click menu and the command palette do them. What each
// makes, and what becomes of the copies' nets, is `model/boardCopy.ts`'s. Each is one undo step.

let clip: BoardClip | null = null

/** Whether ⌘C has taken something from this project's board that ⌘V can paste. A clip of another project's isn't pasted: its parts, sheets
 * and nets are that project's. */
export const hasBoardClip = () => clip !== null && clip.project.id === projectApi().project?.id

/** The clip of the board's selection now, with the copper's nets as the live analysis has them. */
function clipOfSelection(): BoardClip | null {
  const p = projectApi().project
  if (!p) return null
  const sel = uiApi().selection
  const live = sel.some((s) => s.startsWith("t:") || s.startsWith("v:")) ? getLiveAnalysis(p) : null
  return boardClip(p, sel, live ? { traceNet: live.traceNet, viaNet: live.viaNet } : undefined, { conn: getConnectivity })
}

/** ⌘C: the selection is kept to paste. False when nothing selected can be copied. */
export function copyBoardSelection(): boolean {
  const next = clipOfSelection()
  if (!next) return false
  clip = next
  return true
}

/** Says what a paste left out, or why it was refused; what was said about the last edit is not about this one. */
function tell(res: BoardPasteResult) {
  uiApi().clearNotice()
  if (!res.ok) uiApi().showNotice(res.message)
  else tellNotes(res.notes)
}

/** What a paste left out, once it is made (⌘V says it at the click that drops the paste). */
export function tellNotes(notes: string[]) {
  if (notes.length) uiApi().showNotice(notes.join(" "), "info")
}

/** ⌘D: a copy of the selection beside it, selected, in one undo step. False when nothing selected can be copied. */
export function duplicateBoardSelection(grid: number): boolean {
  const c = clipOfSelection()
  if (!c) return false
  clip = c
  const d = duplicateSpot(c.project, c, grid)
  const res = pasteOnBoard(c.project, c, [{ dx: d.x, dy: d.y }], { conn: getConnectivity })
  tell(res)
  if (!res.ok) return true
  projectApi().commit(() => res.project)
  uiApi().select(res.selection)
  return true
}

/** The paste of the clip with its middle at `at` (on the grid), for ⌘V to follow the pointer with; null when there is nothing to paste. */
export function pasteBoardClip(base: Project, at: Vec2, grid: number): Extract<BoardPasteResult, { ok: true }> | null {
  if (!clip || clip.project.id !== base.id) return null
  const mid = boxMiddle(clip.box)
  const d = snapPoint({ x: at.x - mid.x, y: at.y - mid.y }, grid)
  const res = pasteOnBoard(base, clip, [{ dx: d.x, dy: d.y }], { conn: getConnectivity })
  uiApi().clearNotice()
  if (!res.ok) uiApi().showNotice(res.message)
  return res.ok ? res : null
}

let boardPaste: ((at?: Vec2) => void) | null = null

/** The open PCB view's ⌘V, for the palette and the right-click menu: the view registers it, and the returned function takes it back. */
export function registerBoardPaste(paste: (at?: Vec2) => void): () => void {
  boardPaste = paste
  return () => {
    if (boardPaste === paste) boardPaste = null
  }
}

/** Pastes as ⌘V does (at `at`, else under the pointer), when a PCB view is open and something was copied. */
export const pasteOnOpenBoard = (at?: Vec2) => {
  if (hasBoardClip()) boardPaste?.(at)
}

// ---------- channels ----------

/** Lays the other uses of the selected parts' sheet out as they are, placement and routing, in one undo step and selected. */
export function layOutOtherChannels(grid: number): boolean {
  const p = projectApi().project
  if (!p) return false
  uiApi().clearNotice()
  const res = copyChannelLayout(p, uiApi().selection, grid, { conn: getConnectivity })
  if (!res.ok) {
    uiApi().showNotice(res.message)
    return false
  }
  projectApi().commit(() => res.project)
  uiApi().select(res.selection)
  uiApi().showNotice(`Copied the layout to ${res.uses} other channel${res.uses === 1 ? "" : "s"}${res.notes.length ? `. ${res.notes.join(". ")}` : ""}.`, "info")
  return true
}

// ---------- arrays ----------

interface ArrayDialogState {
  /** The selection the dialog arrays, as it was when it opened; null when it is closed. */
  clip: BoardClip | null
}

/** The Array dialog: open with what it will repeat. */
export const useArrayDialog = create<ArrayDialogState>(() => ({ clip: null }))

/** Opens the Array dialog on the selection. False when nothing selected can be copied. */
export function openArrayDialog(): boolean {
  const c = clipOfSelection()
  if (!c) {
    uiApi().showNotice("Select parts, tracks, vias, zones or text on the board to repeat them")
    return false
  }
  useArrayDialog.setState({ clip: c })
  return true
}

export const closeArrayDialog = () => useArrayDialog.setState({ clip: null })

/** Repeats the dialog's selection as `spec` says, in one undo step, and selects the original with every copy. */
export function makeArray(spec: ArraySpec): boolean {
  const c = useArrayDialog.getState().clip
  const now = projectApi().project
  if (!c || !now) return false
  const places = arrayPlaces(spec, boxMiddle(c.box))
  if (!places.length) return false
  const res = pasteOnBoard(now, c, places, { conn: getConnectivity })
  tell(res)
  if (!res.ok) return false
  projectApi().commit(() => res.project)
  uiApi().select([...uiApi().selection, ...res.selection])
  closeArrayDialog()
  return true
}
