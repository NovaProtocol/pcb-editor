import type { CopperLayer, Vec2 } from "../../model/types"

// The PCB view from below (⇧F, as KiCad's Flip board view and Altium's View > Flip Board). The viewport mirrors the whole drawing left to right in
// one transform (`ViewTransform.flip`), and every point it hands the tools is in the board's own frame, so picking, dragging, routing, what is saved
// and what is exported are the same either way. What the mirror alone does not get right is here: the order the copper layers are drawn in, and
// text, which must still read from left to right.

/**
 * The copper layers in the order they are drawn, the back first: the active one in front, the others behind it as they lie from the eye. From
 * above the bottom is the farthest; from below (`flipped`) the top is.
 */
export function layerDrawOrder(stack: readonly CopperLayer[], active: CopperLayer, flipped: boolean): CopperLayer[] {
  const rest = stack.filter((l) => l !== active)
  return [...(flipped ? rest : rest.reverse()), active]
}

const EPS = 1e-9

/**
 * How to draw a text of the board, at `rot` degrees and mirrored or not, so it reads normally in the view from below, where it stands: null when
 * it does as it is, else a map of its points (its strokes, outlines and box, in the board's frame). The mirrored view mirrors every text, so a
 * text mirrored on the board (one on the bottom side) reads normally, and any other is mirrored back about the middle of its ink (`points`): it
 * keeps the room it takes on the board, so what picks it and the box drawn round it stay right. Of the two ways to mirror it back (across the
 * line square to its baseline, or across its baseline), the one that leaves it reading left to right, or bottom to top, is taken.
 */
export function readableText(rot: number, mirror: boolean, flipped: boolean, points: Iterable<Vec2>): ((p: Vec2) => Vec2) | null {
  if (!flipped || mirror) return null
  const a = (rot * Math.PI) / 180
  const u = { x: Math.cos(a), y: Math.sin(a) }
  // The view shows the board's direction (x, y) as (-x, y). Mirrored across the line square to its baseline the text reads along -u, shown as
  // (u.x, -u.y); mirrored across its baseline it still reads along u, shown as (-u.x, u.y). The first when that goes right (or up), else the second.
  const squareTo = u.x > EPS || (Math.abs(u.x) <= EPS && u.y < 0)
  const n = squareTo ? u : { x: -u.y, y: u.x }
  let lo = Infinity
  let hi = -Infinity
  for (const p of points) {
    const d = p.x * n.x + p.y * n.y
    if (d < lo) lo = d
    if (d > hi) hi = d
  }
  if (lo > hi) return null
  const mid = (lo + hi) / 2
  return (p) => {
    const k = 2 * (p.x * n.x + p.y * n.y - mid)
    return { x: p.x - k * n.x, y: p.y - k * n.y }
  }
}

/** An angle (degrees) turned by half turns into ]-90, 90]: a line's direction read from left to right, or bottom to top when it stands upright. */
const upright = (deg: number) => {
  let a = ((deg % 360) + 360) % 360
  if (a > 90) a -= 180
  if (a > 90) a -= 180
  return a
}

/**
 * The SVG transform of a label drawn over the board (a pin's name on its pad, a net's along its track), centred on (x, y) and reading along a line at
 * `angle` degrees: from below the line is seen at -`angle`, and the label reads along it from left to right as it does from above.
 */
export function labelTransform(x: number, y: number, angle: number, flipped: boolean): string {
  if (!flipped) return `translate(${x},${y}) scale(1,-1)${angle ? ` rotate(${-angle})` : ""}`
  const a = upright(-angle)
  return `translate(${x},${y}) scale(-1,-1)${a ? ` rotate(${-a})` : ""}`
}
