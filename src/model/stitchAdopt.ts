import { viaLayers } from "./stack"
import type { CopperLayer, Project, Via } from "./types"

/** The side of the squares a track's ends are sorted into, in mm: a via asks only the squares within its reach. */
const CELL = 1

/**
 * A stitching via a track is drawn onto or from becomes a routing via of the same net (`routedNet`), as it is the stitcher's no longer: "Remove
 * copper pours", a re-stitch after routing or a re-pack and set_pour take only the stitcher's own (`Via.net`), and took this one too, leaving the
 * track ending on nothing (a user's test, December 2026). Only the tracks the edit added or changed are asked about, as the stitcher lays its vias
 * clear of tracks: an edit that leaves the tracks alone, or a board with no stitching, costs nothing.
 */
export function adoptRoutedStitching(before: Project, made: Project): Project {
  if (made.traces === before.traces || !made.vias.some((v) => v.net)) return made
  const old = new Set(before.traces)
  const cells = new Map<string, { x: number; y: number; layer: CopperLayer; half: number }[]>()
  let widest = 0
  for (const t of made.traces) {
    if (old.has(t) || !t.points.length) continue
    const half = t.width / 2
    widest = Math.max(widest, half)
    for (const q of [t.points[0], t.points[t.points.length - 1]]) {
      const key = `${Math.floor(q.x / CELL)},${Math.floor(q.y / CELL)}`
      const list = cells.get(key) ?? []
      list.push({ x: q.x, y: q.y, layer: t.layer, half })
      cells.set(key, list)
    }
  }
  if (!cells.size) return made
  const reached = (v: Via): boolean => {
    const r = v.diameter / 2 + widest
    const span = viaLayers(made.board, v)
    for (let cx = Math.floor((v.x - r) / CELL); cx <= Math.floor((v.x + r) / CELL); cx++) {
      for (let cy = Math.floor((v.y - r) / CELL); cy <= Math.floor((v.y + r) / CELL); cy++) {
        for (const e of cells.get(`${cx},${cy}`) ?? []) {
          if (span.includes(e.layer) && Math.hypot(e.x - v.x, e.y - v.y) <= v.diameter / 2 + e.half + 1e-6) return true
        }
      }
    }
    return false
  }
  let changed = false
  const vias = made.vias.map((v) => {
    if (!v.net || !reached(v)) return v
    changed = true
    const { net, ...rest } = v
    return { ...rest, routedNet: v.routedNet ?? net }
  })
  return changed ? { ...made, vias } : made
}
