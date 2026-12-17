import type { Vec2 } from "./types"

// #433: the shape of a length tuning pattern (a meander, KiCad's and Altium's trombone or accordion) laid along a straight piece of track. Pure geometry: where
// it goes on the board and what it must keep clear of is `lengthTuning.ts`'s.
//
// The pattern runs along its base line from the origin toward +x. It is a row of legs square to the base line, `spacing` apart centre to centre, joined
// alternately at their ends by U-turns. With both sides the legs swing from +amplitude to -amplitude (the first bend toward +y); with one side they rise
// from the base line to +amplitude and come back down to it. Every corner is cut at 45 degrees or rounded: a round U-turn is a half circle, a 45 degree
// one has a flat top half the spacing wide. Lower than its corners need, a pattern takes smaller corners, so any added length down to nothing can be made.

/** How a meander's corners are made: rounded (arc tracks), or cut at 45 degrees. */
export type MeanderCorner = "round" | "chamfer"
/** Whether the legs swing to both sides of the base line, or rise to one side of it only. */
export type MeanderSides = "both" | "one"

/** One piece of copper of a pattern: a straight run of track (a polyline), or an arc track by its start, a point on it and its end. */
export type MeanderPiece = { kind: "line"; points: Vec2[] } | { kind: "arc"; points: [Vec2, Vec2, Vec2] }

export interface MeanderStyle {
  /** The most a bend may reach out from the base line, centre line to centre line (KiCad's `max_amplitude`). */
  amplitude: number
  /** Between neighbouring legs, centre line to centre line (KiCad's `min_spacing`). */
  spacing: number
  corner: MeanderCorner
  sides: MeanderSides
}

export interface MeanderShape {
  /** In the pattern's own frame: the base line along x from the origin, the first bend toward +y. */
  pieces: MeanderPiece[]
  legs: number
  /** How far the bends reach out from the base line. */
  amplitude: number
  /** The copper's length along its centre line. */
  length: number
  /** How long a stretch of the base line the pattern stands in for: it starts at the origin and ends at (span, 0). */
  span: number
}

/** What a pattern adds to its track's length: its copper less the straight it replaces. */
export const meanderAdded = (s: Pick<MeanderShape, "length" | "span">): number => s.length - s.span

/** The corner a pattern of this spacing and amplitude has: KiCad's `corner_radius_percent` of half the spacing (all of it rounded, half of it cut at 45 degrees), and no more than half the amplitude. */
export function cornerSize(spacing: number, corner: MeanderCorner, amplitude: number): number {
  return Math.max(0, Math.min(corner === "round" ? spacing / 2 : spacing / 4, amplitude / 2))
}

/** KiCad's `corner_radius_percent` for a corner style. */
export const cornerPercent = (corner: MeanderCorner): number => (corner === "round" ? 100 : 50)

const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y })
const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y })
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k })
const len = (a: Vec2) => Math.hypot(a.x, a.y)
const unit = (a: Vec2): Vec2 => {
  const l = len(a)
  return l > 0 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 }
}
const same = (a: Vec2, b: Vec2) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9

/** The fewest legs a pattern of these sides has, and how many more each step takes (one side: whole bumps, two legs each). */
export const legStep = (sides: MeanderSides): number => (sides === "one" ? 2 : 1)

/** The pattern's corners before they are cut: every one a right angle. */
function squarePath(legs: number, amplitude: number, spacing: number, c: number, sides: MeanderSides): Vec2[] {
  const h = amplitude
  // the level each leg but the last ends at; the last comes back to the base line
  const turn = (k: number) => (k % 2 === 0 ? h : sides === "one" ? 0 : -h)
  const pts: Vec2[] = [{ x: 0, y: 0 }]
  let y = 0
  for (let k = 0; k < legs; k++) {
    const x = c + k * spacing
    const to = k === legs - 1 ? 0 : turn(k)
    pts.push({ x, y }, { x, y: to })
    y = to
  }
  pts.push({ x: c + (legs - 1) * spacing + c, y: 0 })
  // a leg of no height (one side's bottom run on the base line) leaves two points on one spot
  return pts.filter((p, i) => i === 0 || !same(p, pts[i - 1]))
}

/**
 * The pattern with `legs` legs reaching `amplitude` out, its corners cut or rounded. `legs` is at least 2 (one side: even). The pieces are in the pattern's
 * own frame; `placeMeander` puts them on the board.
 */
export function meanderShape(legs: number, amplitude: number, style: Pick<MeanderStyle, "spacing" | "corner" | "sides">): MeanderShape {
  const { spacing, corner, sides } = style
  const c = cornerSize(spacing, corner, amplitude)
  const square = squarePath(legs, amplitude, spacing, c, sides)
  const span = 2 * c + (legs - 1) * spacing
  const pieces: MeanderPiece[] = []
  let length = 0
  if (corner === "chamfer" || c <= 0) {
    const pts: Vec2[] = [square[0]]
    for (let j = 1; j < square.length - 1; j++) {
      const u = unit(sub(square[j], square[j - 1]))
      const v = unit(sub(square[j + 1], square[j]))
      pts.push(sub(square[j], mul(u, c)), add(square[j], mul(v, c)))
    }
    pts.push(square[square.length - 1])
    const line = pts.filter((p, i) => i === 0 || !same(p, pts[i - 1]))
    for (let i = 1; i < line.length; i++) length += len(sub(line[i], line[i - 1]))
    pieces.push({ kind: "line", points: line })
    return { pieces, legs, amplitude, length, span }
  }
  // Round: a quarter circle at every corner, straight runs between; two quarters of one circle with no run between them are one half circle.
  let run: Vec2[] = [square[0]]
  const endRun = () => {
    if (run.length > 1) {
      pieces.push({ kind: "line", points: run })
      for (let i = 1; i < run.length; i++) length += len(sub(run[i], run[i - 1]))
    }
  }
  for (let j = 1; j < square.length - 1; j++) {
    const v0 = square[j]
    const u = unit(sub(v0, square[j - 1]))
    const v = unit(sub(square[j + 1], v0))
    const p1 = sub(v0, mul(u, c))
    const p2 = add(v0, mul(v, c))
    const centre = add(p1, mul(v, c))
    const mid = add(centre, mul(unit(sub(mul(add(p1, p2), 0.5), centre)), c))
    if (!same(run[run.length - 1], p1)) run.push(p1)
    endRun()
    length += (c * Math.PI) / 2
    const last = pieces[pieces.length - 1]
    if (last?.kind === "arc" && same(last.points[2], p1) && same(centreOf(last.points), centre)) {
      // the second quarter of a U-turn: the half circle from the first's start, through where they meet, to this one's end
      pieces[pieces.length - 1] = { kind: "arc", points: [last.points[0], p1, p2] }
    } else pieces.push({ kind: "arc", points: [p1, mid, p2] })
    run = [p2]
  }
  const end = square[square.length - 1]
  if (!same(run[run.length - 1], end)) run.push(end)
  endRun()
  return { pieces, legs, amplitude, length, span }
}

/** The centre of a quarter or half circle by its three points (they are never on a line). */
function centreOf([a, b, c]: readonly Vec2[]): Vec2 {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y))
  if (Math.abs(d) < 1e-15) return { x: NaN, y: NaN }
  const a2 = a.x * a.x + a.y * a.y
  const b2 = b.x * b.x + b.y * b.y
  const c2 = c.x * c.x + c.y * c.y
  return { x: (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d, y: (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d }
}

/** The most legs of this style that fit in `room` mm of base line at `amplitude`, or 0 when not even the fewest do. */
export function mostLegs(room: number, amplitude: number, style: Pick<MeanderStyle, "spacing" | "corner" | "sides">): number {
  const c = cornerSize(style.spacing, style.corner, amplitude)
  const fit = Math.floor((room - 2 * c) / style.spacing + 1e-9) + 1
  if (!(fit >= 2)) return 0
  return fit - ((fit - 2) % legStep(style.sides))
}

/** A pattern that adds `extra` mm, as worked out by `solveMeander`: `reached` is false when the room it has could not hold enough, and it is then the most that fits. */
export interface SolvedMeander {
  shape: MeanderShape
  reached: boolean
}

/**
 * The pattern that adds exactly `extra` mm in at most `room` mm of base line: the fewest legs that can, at the amplitude that makes it exact (no more than
 * `style.amplitude`). Where no number of legs that fits can add enough, the most that fits at the full amplitude, `reached` false. Null when not even two
 * legs fit, or nothing is to be added.
 */
export function solveMeander(extra: number, room: number, style: MeanderStyle): SolvedMeander | null {
  const { amplitude: hMax, spacing } = style
  if (!(extra > 0) || !(hMax > 0) || !(spacing > 0)) return null
  const most = mostLegs(room, hMax, style)
  if (!most) return null
  const step = legStep(style.sides)
  for (let legs = 2; legs <= most; legs += step) {
    const full = meanderShape(legs, hMax, style)
    if (meanderAdded(full) < extra) continue
    // What the pattern adds grows with its amplitude: halve the interval until it is exact.
    let lo = 0
    let hi = hMax
    let best = full
    for (let i = 0; i < 60 && hi - lo > 1e-9; i++) {
      const h = (lo + hi) / 2
      const s = meanderShape(legs, h, style)
      if (meanderAdded(s) >= extra) {
        hi = h
        best = s
      } else lo = h
    }
    return { shape: best, reached: true }
  }
  return { shape: meanderShape(most, hMax, style), reached: false }
}

/**
 * The pieces of a pattern on the board: its base line from `origin` along the unit direction `dir`, its first bend to the left of it (`side` 1, y up) or
 * to the right (-1). Points are rounded to the editor's 0.1 um so the pieces meet the tracks they join exactly.
 */
export function placeMeander(shape: Pick<MeanderShape, "pieces">, origin: Vec2, dir: Vec2, side: 1 | -1, round: (n: number) => number = (n) => n): MeanderPiece[] {
  const n = { x: -dir.y * side, y: dir.x * side }
  const at = (p: Vec2): Vec2 => ({ x: round(origin.x + dir.x * p.x + n.x * p.y), y: round(origin.y + dir.y * p.x + n.y * p.y) })
  return shape.pieces.map((p) => (p.kind === "line" ? { kind: "line", points: p.points.map(at) } : { kind: "arc", points: [at(p.points[0]), at(p.points[1]), at(p.points[2])] }))
}
