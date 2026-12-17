import { arcLength, arcOf, isArcTrace } from "./arcTracks"
import { pairsOf, pairSize, type Pair } from "./diffPairs"
import type { CopperLayer, DesignRules, DiffPair, Net, Project, Trace, Vec2 } from "./types"

// #436: the checks of a differential pair. Two straight pieces of the pair's two nets on one layer, side by side (parallel, overlapping along their
// length) and no further apart than twice the gap the class asks for, run coupled. Where they do:
//  - the gap between their edges is the class's pair gap, to a tenth of it (and a hundredth of a millimetre): `diff-pair-gap`;
//  - the rest of each net's track, its pad escapes and every piece that has no partner beside it, is uncoupled; past the class's limit (the class's
//    `diffPairMaxUncoupled`, where it sets one) that is `diff-pair-uncoupled`, as KiCad's `diff_pair_uncoupled` rule has it.
// The pair's own two nets are checked against each other at the gap rather than the clearance where the gap is the smaller (`pairGapClearance`):
// a coupled pair sits closer than the rest of the board, which is the point of it.

interface Seg {
  a: Vec2
  b: Vec2
  width: number
  layer: CopperLayer
  trace: string
}

const segmentsOf = (traces: readonly Trace[]): { segs: Seg[]; arcs: number } => {
  const segs: Seg[] = []
  let arcs = 0
  for (const t of traces) {
    if (isArcTrace(t)) {
      arcs += arcLength(arcOf(t.points))
      continue
    }
    for (let i = 1; i < t.points.length; i++) segs.push({ a: t.points[i - 1], b: t.points[i], width: t.width, layer: t.layer, trace: t.id })
  }
  return { segs, arcs }
}

const segLen = (s: Seg) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y)

/** Where two pieces run side by side: the stretch of `s` (from and to, along it) that `t` lies beside, and their edges' gap; null when they don't. */
function beside(s: Seg, t: Seg, window: number): { from: number; to: number; gap: number } | null {
  if (s.layer !== t.layer) return null
  const l = segLen(s)
  const m = segLen(t)
  if (l < 1e-6 || m < 1e-6) return null
  const d = { x: (s.b.x - s.a.x) / l, y: (s.b.y - s.a.y) / l }
  const e = { x: (t.b.x - t.a.x) / m, y: (t.b.y - t.a.y) / m }
  // Parallel to a thousandth of a radian.
  if (Math.abs(d.x * e.y - d.y * e.x) > 1e-3) return null
  const across = Math.abs((t.a.x - s.a.x) * -d.y + (t.a.y - s.a.y) * d.x)
  const gap = across - (s.width + t.width) / 2
  if (gap > window || across < 1e-6) return null
  const u0 = (t.a.x - s.a.x) * d.x + (t.a.y - s.a.y) * d.y
  const u1 = (t.b.x - s.a.x) * d.x + (t.b.y - s.a.y) * d.y
  const from = Math.max(0, Math.min(u0, u1))
  const to = Math.min(l, Math.max(u0, u1))
  return to - from > 1e-6 ? { from, to, gap } : null
}

/** The length of a set of stretches along a piece, those that overlap counted once. */
function covered(spans: { from: number; to: number }[]): number {
  if (!spans.length) return 0
  spans.sort((a, b) => a.from - b.from)
  let total = 0
  let [lo, hi] = [spans[0].from, spans[0].to]
  for (const s of spans.slice(1)) {
    if (s.from > hi) {
      total += hi - lo
      ;[lo, hi] = [s.from, s.to]
    } else hi = Math.max(hi, s.to)
  }
  return total + hi - lo
}

export interface PairMeasure {
  pair: Pair
  /** Each net's track, and how much of it runs beside the other's. */
  length: { p: number; n: number }
  uncoupled: { p: number; n: number }
  /** The coupled stretch whose gap is furthest from the class's, with that gap. */
  worst: { gap: number; at: Vec2; layer: CopperLayer; traces: [string, string] } | null
}

/** A pair's tracks measured against its class's gap: how much of each runs coupled, and the coupled stretch furthest from the gap. */
export function measurePair(pair: Pair, want: number, p: readonly Trace[], n: readonly Trace[]): PairMeasure {
  const P = segmentsOf(p)
  const N = segmentsOf(n)
  const window = 2 * want
  let worst: PairMeasure["worst"] = null
  const side = (mine: Seg[], other: Seg[], keep: boolean) => {
    let coupled = 0
    let total = 0
    for (const s of mine) {
      const spans: { from: number; to: number }[] = []
      for (const t of other) {
        const b = beside(s, t, window)
        if (!b) continue
        spans.push(b)
        if (keep && (!worst || Math.abs(b.gap - want) > Math.abs(worst.gap - want))) {
          const u = (b.from + b.to) / 2 / segLen(s)
          worst = { gap: b.gap, at: { x: s.a.x + (s.b.x - s.a.x) * u, y: s.a.y + (s.b.y - s.a.y) * u }, layer: s.layer, traces: [s.trace, t.trace] }
        }
      }
      total += segLen(s)
      coupled += covered(spans)
    }
    return { total, coupled }
  }
  const a = side(P.segs, N.segs, true)
  const b = side(N.segs, P.segs, false)
  return {
    pair,
    length: { p: a.total + P.arcs, n: b.total + N.arcs },
    uncoupled: { p: a.total - a.coupled + P.arcs, n: b.total - b.coupled + N.arcs },
    worst,
  }
}

export interface PairFinding {
  kind: "diff-pair-gap" | "diff-pair-uncoupled"
  message: string
  at: Vec2
  items: string[]
}

/** How far a coupled gap may be from the class's: a tenth of it, and never under a hundredth of a millimetre (tracks are kept to 0.1 µm). */
export const gapTolerance = (want: number) => Math.max(0.01, want * 0.1)

const mm = (n: number) => `${Number(n.toFixed(3))} mm`

/**
 * The pair checks of a board: each pair that is not stale, with its tracks by net id (`traceNet`, the analysis's). The gap is checked where the class
 * sets a pair gap (`gap`, false on a project from KiCad, whose DRC has no such rule without one of its own); the uncoupled length where it sets a limit.
 */
export function pairFindings(
  project: Pick<Project, "traces" | "rules" | "diffPairs">,
  nets: readonly Pick<Net, "id" | "name" | "power" | "pins">[],
  traceNet: ReadonlyMap<string, string | null>,
  { gap = true }: { gap?: boolean } = {},
): PairFinding[] {
  const live = nets.filter((x) => x.pins.length > 0)
  const pairs = pairsOf(live, project.diffPairs ?? ([] as DiffPair[])).filter((x) => !x.stale)
  if (!pairs.length || !project.traces.length) return []
  const idOf = new Map(live.map((x) => [x.name, x.id]))
  const byNet = new Map<string, Trace[]>()
  for (const t of project.traces) {
    const id = traceNet.get(t.id)
    if (!id) continue
    const list = byNet.get(id)
    if (list) list.push(t)
    else byNet.set(id, [t])
  }
  const out: PairFinding[] = []
  for (const pair of pairs) {
    const p = byNet.get(idOf.get(pair.p) ?? "") ?? []
    const n = byNet.get(idOf.get(pair.n) ?? "") ?? []
    if (!p.length || !n.length) continue
    const size = pairSize(project.rules, pair)
    const checkGap = gap && size.fromClass
    if (!checkGap && size.maxUncoupled === undefined) continue
    const m = measurePair(pair, size.gap, p, n)
    if (checkGap && m.worst && Math.abs(m.worst.gap - size.gap) > gapTolerance(size.gap)) {
      out.push({
        kind: "diff-pair-gap",
        message: `Pair ${pair.name} (${pair.p}, ${pair.n}): gap ${mm(m.worst.gap)} where its class ${size.className} wants ${mm(size.gap)}`,
        at: m.worst.at,
        items: m.worst.traces.map((id) => `t:${id}`),
      })
    }
    if (size.maxUncoupled !== undefined) {
      const worse = m.uncoupled.p >= m.uncoupled.n ? pair.p : pair.n
      const most = Math.max(m.uncoupled.p, m.uncoupled.n)
      if (Number(most.toFixed(3)) > size.maxUncoupled) {
        const t = (worse === pair.p ? p : n)[0]
        out.push({
          kind: "diff-pair-uncoupled",
          message: `Pair ${pair.name}: ${worse} runs ${mm(most)} uncoupled, over the ${mm(size.maxUncoupled)} its class ${size.className} allows`,
          at: t.points[0],
          items: (worse === pair.p ? p : n).map((x) => `t:${x.id}`),
        })
      }
    }
  }
  return out
}

/**
 * The clearance a pair's two nets keep from each other where the gap its class sets is under the clearance they would have: a lookup by the two
 * nets' names, null when no pair has one. `floor` is the board's minimum clearance, which still holds.
 */
export function pairGapClearance(rules: DesignRules, nets: readonly Pick<Net, "name" | "power" | "pins">[], entries: readonly DiffPair[] | undefined, floor = 0): ((a: string | null | undefined, b: string | null | undefined) => number | undefined) | null {
  const pairs = pairsOf(
    nets.filter((x) => x.pins.length > 0),
    entries ?? [],
  ).filter((x) => !x.stale)
  if (!pairs.length) return null
  const gaps = new Map<string, number>()
  for (const pair of pairs) {
    const size = pairSize(rules, pair)
    if (!size.fromClass) continue
    gaps.set(`${pair.p}\u0000${pair.n}`, Math.max(size.gap, floor))
    gaps.set(`${pair.n}\u0000${pair.p}`, Math.max(size.gap, floor))
  }
  if (!gaps.size) return null
  return (a, b) => (a && b ? gaps.get(`${a}\u0000${b}`) : undefined)
}
