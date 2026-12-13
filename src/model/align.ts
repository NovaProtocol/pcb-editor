import { round, type Box } from "../lib/geometry"
import { pcbCourtyard } from "./instances"
import type { ComponentInstance, Project } from "./types"

// Align and distribute the selected parts on the board, as KiCad's and Altium's do: by the box each part takes (its courtyard), or by its origin
// when it has no footprint. A hand edit like a drag, so a part Sakura locked moves too (a lock binds automatic layout only, and is never shown).

/** Which edge or centre line the parts are brought to: the board's y is up, so `top` is the largest y. */
export type AlignEdge = "left" | "right" | "top" | "bottom" | "centerX" | "centerY"
export type DistributeAxis = "x" | "y"

/** The box a part is aligned by: its courtyard on the board, else the point it is placed at. */
function partBox(c: ComponentInstance): Box {
  return pcbCourtyard(c) ?? { minX: c.pcb.x, maxX: c.pcb.x, minY: c.pcb.y, maxY: c.pcb.y }
}

/** The parts of `ids` on the board, in the project's order. */
function placedParts(project: Project, ids: readonly string[]): ComponentInstance[] {
  const want = new Set(ids)
  return project.components.filter((c) => want.has(c.id) && c.pcb.placed)
}

/** The project with each part moved by its offset; the project itself when none moves. */
function moveParts(project: Project, offsets: Map<string, { dx: number; dy: number }>): Project {
  const moving = [...offsets].filter(([, d]) => Math.abs(d.dx) > 1e-9 || Math.abs(d.dy) > 1e-9)
  if (!moving.length) return project
  const by = new Map(moving)
  return {
    ...project,
    updatedAt: Date.now(),
    components: project.components.map((c) => {
      const d = by.get(c.id)
      return d ? { ...c, pcb: { ...c.pcb, x: round(c.pcb.x + d.dx), y: round(c.pcb.y + d.dy) } } : c
    }),
  }
}

/**
 * The parts of `ids` brought to one edge or centre line of the box around them all: `left` puts every part's left edge where the leftmost part's
 * is, `centerX` every part's middle on the vertical line through the middle of that box. Fewer than two parts on the board: the project itself.
 */
export function alignParts(project: Project, ids: readonly string[], edge: AlignEdge): Project {
  const parts = placedParts(project, ids)
  if (parts.length < 2) return project
  const boxes = parts.map((c) => ({ id: c.id, box: partBox(c) }))
  const all: Box = {
    minX: Math.min(...boxes.map((b) => b.box.minX)),
    maxX: Math.max(...boxes.map((b) => b.box.maxX)),
    minY: Math.min(...boxes.map((b) => b.box.minY)),
    maxY: Math.max(...boxes.map((b) => b.box.maxY)),
  }
  const offsets = new Map<string, { dx: number; dy: number }>()
  for (const { id, box } of boxes) {
    const dx = edge === "left" ? all.minX - box.minX : edge === "right" ? all.maxX - box.maxX : edge === "centerX" ? (all.minX + all.maxX) / 2 - (box.minX + box.maxX) / 2 : 0
    const dy = edge === "bottom" ? all.minY - box.minY : edge === "top" ? all.maxY - box.maxY : edge === "centerY" ? (all.minY + all.maxY) / 2 - (box.minY + box.maxY) / 2 : 0
    offsets.set(id, { dx, dy })
  }
  return moveParts(project, offsets)
}

/**
 * The parts of `ids` spread evenly along an axis between the two outermost, which stay: the gaps between their boxes made equal, or, where the
 * boxes are too wide for the room between those two, their middles evenly spaced. Fewer than three parts on the board: the project itself.
 */
export function distributeParts(project: Project, ids: readonly string[], axis: DistributeAxis): Project {
  const parts = placedParts(project, ids)
  if (parts.length < 3) return project
  const lo = (b: Box) => (axis === "x" ? b.minX : b.minY)
  const hi = (b: Box) => (axis === "x" ? b.maxX : b.maxY)
  const mid = (b: Box) => (lo(b) + hi(b)) / 2
  const sorted = parts.map((c) => ({ id: c.id, box: partBox(c) })).sort((a, b) => mid(a.box) - mid(b.box) || a.id.localeCompare(b.id))
  const first = sorted[0].box
  const last = sorted[sorted.length - 1].box
  const sizes = sorted.reduce((sum, s) => sum + hi(s.box) - lo(s.box), 0)
  const gap = (hi(last) - lo(first) - sizes) / (sorted.length - 1)
  const offsets = new Map<string, { dx: number; dy: number }>()
  let at = lo(first)
  const step = (mid(last) - mid(first)) / (sorted.length - 1)
  sorted.forEach((s, i) => {
    // Each part's new low edge (equal gaps) or new middle (equal steps); the first and the last stay where they are.
    const d = gap >= 0 ? at - lo(s.box) : mid(first) + step * i - mid(s.box)
    at += hi(s.box) - lo(s.box) + gap
    if (i === 0 || i === sorted.length - 1) return
    offsets.set(s.id, axis === "x" ? { dx: d, dy: 0 } : { dx: 0, dy: d })
  })
  return moveParts(project, offsets)
}
