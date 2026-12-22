/**
 * The room a panel lying over the canvas takes from its sides. In the classic layout (`pages/ClassicEditor.tsx`) Sakura's panel lies over
 * the canvas's left side, and the right panel (the tool tabs) over its right side, instead of pushing it aside, so opening or closing either
 * moves nothing on the canvas: the page sets `--canvas-inset` (Sakura's width, 0 when closed) and `--canvas-inset-right` (the right panel's,
 * 0 when it has no tab) on the canvas's column, and what floats on the canvas anchors to the room between the panels with these. The
 * workstation layout docks every panel beside the canvas, so it sets neither and both read 0.
 */

/** In place of `left-3`: 12 px in from the canvas's visible left edge. */
export const AT_LEFT = "left-[calc(var(--canvas-inset,0px)_+_0.75rem)]"

/** In place of `right-3`: 12 px in from the canvas's visible right edge. */
export const AT_RIGHT = "right-[calc(var(--canvas-inset-right,0px)_+_0.75rem)]"

/** In place of `left-1/2`, with `-translate-x-1/2`: the middle of the visible canvas. */
export const AT_MIDDLE = "left-[calc(50%_+_(var(--canvas-inset,0px)_-_var(--canvas-inset-right,0px))_/_2)]"

/** In place of `inset-0`: the visible canvas. */
export const OVER_VISIBLE = "inset-y-0 left-[var(--canvas-inset,0px)] right-[var(--canvas-inset-right,0px)]"

const px = (el: Element, name: string) => {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(name))
  return Number.isFinite(v) && v > 0 ? v : 0
}

/** How far in from the canvas's left and right edges a viewport frames what it fits or centres on. */
export function canvasInsets(el: Element): { left: number; right: number } {
  return { left: px(el, "--canvas-inset"), right: px(el, "--canvas-inset-right") }
}
