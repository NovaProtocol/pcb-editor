import type { SchematicConnectivity } from "./connectivity"
import { classIndex } from "./netClasses"
import { netLengths, type NetLength } from "./netLengths"
import type { DesignRules, NetClass, Project, Vec2 } from "./types"

// #433: the length targets of the net classes (`NetClass.minLength`, `maxLength`, `matchTolerance`): what each net should be, how far it is from it, and the
// findings Checks makes of it. A net's length is KiCad's (`netLengths`: tracks, vias through the stackup, the length inside the pads' packages), and the rules
// are KiCad's length and skew constraints (`DRC_TEST_PROVIDER_MATCHED_LENGTH`): a length is judged against the class's range, and a class that matches its
// nets holds each within the tolerance of the longest. A net with no copper yet, or with connections still to route, is not called short: the unrouted
// check already says so.
//
// Groups of nets to match are the classes with a match tolerance. A differential pair's two nets are a group of their own (its skew) once pairs are
// defined (#436): `matchGroups` is where they join.

/** What a class asks of the lengths of its nets. */
export interface LengthRule {
  cls: string
  min?: number
  max?: number
  /** Every routed net of the class within this of the longest. */
  match?: number
}

export const hasLengthRule = (c: NetClass): boolean => c.minLength !== undefined || c.maxLength !== undefined || c.matchTolerance !== undefined

/** Whether any class of the rules has a length target: a board with none does not look for lengths at all. */
export const hasLengthTargets = (rules: DesignRules): boolean => !!rules.netClasses?.some(hasLengthRule)

/** The length rule of a net's class, or null when its class has none (or it is in Default). */
export function lengthRuleOf(rules: DesignRules, net: string): LengthRule | null {
  if (!hasLengthTargets(rules)) return null
  const c = classIndex(rules).classOf(net)
  if (!c || !hasLengthRule(c)) return null
  return { cls: c.name, ...(c.minLength !== undefined ? { min: c.minLength } : {}), ...(c.maxLength !== undefined ? { max: c.maxLength } : {}), ...(c.matchTolerance !== undefined ? { match: c.matchTolerance } : {}) }
}

/** The groups of nets whose lengths are matched: each class with a match tolerance, with every net of the board in it (by name). */
export function matchGroups(project: Pick<Project, "rules">, conn: SchematicConnectivity): { cls: string; tolerance: number; nets: string[] }[] {
  const classes = (project.rules.netClasses ?? []).filter((c) => c.matchTolerance !== undefined)
  if (!classes.length) return []
  const index = classIndex(project.rules)
  const by = new Map(classes.map((c) => [c.name, [] as string[]]))
  for (const n of conn.nets) {
    if (!n.pins.length) continue
    const c = index.classOf(n.name)
    if (c) by.get(c.name)?.push(n.name)
  }
  return classes.map((c) => ({ cls: c.name, tolerance: c.matchTolerance!, nets: by.get(c.name) ?? [] }))
}

/** A net against its class's length targets. */
export interface NetLengthStatus {
  net: string
  rule: LengthRule
  /** Its length now; null when it has no copper yet. */
  length: NetLength | null
  /** For a class that matches lengths: its longest routed net, and how much shorter this one is (0 for the longest itself). */
  longest?: { net: string; total: number }
  behind?: number
  /** The length the tune tool aims for: the longest of the class when it matches lengths (at least the class's shortest), else the middle of the range, or the shortest. Null when nothing says (a longest length alone: meanders only add length). */
  target: number | null
  /** Out of its targets now: shorter than the class's shortest, longer than its longest, or further than the tolerance behind the longest. Null when within them. */
  problem: "short" | "long" | "match" | null
}

const r3 = (n: number) => Number(n.toFixed(3))

/**
 * The nets of classes with length targets against them, by name, from their lengths (`netLengths` of the analysis). Nets of other classes are not in it.
 */
export function lengthStatuses(project: Project, conn: SchematicConnectivity, lengths: ReadonlyMap<string, NetLength>): Map<string, NetLengthStatus> {
  const out = new Map<string, NetLengthStatus>()
  if (!hasLengthTargets(project.rules)) return out
  const longestOf = new Map<string, { net: string; total: number }>()
  for (const g of matchGroups(project, conn)) {
    let best: { net: string; total: number } | null = null
    for (const n of g.nets) {
      const l = lengths.get(n)
      if (l && l.tracks > 0 && (!best || l.total > best.total)) best = { net: n, total: l.total }
    }
    if (best) longestOf.set(g.cls, best)
  }
  for (const n of conn.nets) {
    if (!n.pins.length || out.has(n.name)) continue
    const rule = lengthRuleOf(project.rules, n.name)
    if (!rule) continue
    const l = lengths.get(n.name)
    const length = l && l.tracks > 0 ? l : null
    const longest = rule.match !== undefined ? longestOf.get(rule.cls) : undefined
    const total = length ? r3(length.total) : 0
    let target: number | null = null
    if (longest) target = Math.max(longest.total, rule.min ?? 0)
    else if (rule.min !== undefined) target = rule.max !== undefined ? (rule.min + rule.max) / 2 : rule.min
    if (target !== null && rule.max !== undefined) target = Math.min(target, rule.max)
    let problem: NetLengthStatus["problem"] = null
    if (length) {
      if (rule.max !== undefined && total > r3(rule.max)) problem = "long"
      else if (rule.min !== undefined && total < r3(rule.min)) problem = "short"
      else if (longest && rule.match !== undefined && r3(longest.total - length.total) > r3(rule.match)) problem = "match"
    }
    out.set(n.name, {
      net: n.name,
      rule,
      length,
      ...(longest && length ? { longest, behind: Math.max(0, longest.total - length.total) } : {}),
      target: target === null ? null : r3(target),
      problem,
    })
  }
  return out
}

/** A finding of the length targets: the net, what is wrong with it in words, and where to show it. */
export interface LengthTargetFinding {
  net: string
  message: string
  at: Vec2
  /** The net's tracks (`t:<id>`), the first few: what run_checks names. */
  items: string[]
}

const mm = (n: number) => `${r3(n)} mm`

/** A class's range in words: "25 to 26 mm", "at least 25 mm", "at most 26 mm". */
export function rangeWords(rule: Pick<LengthRule, "min" | "max">): string {
  if (rule.min !== undefined && rule.max !== undefined) return `${r3(rule.min)} to ${mm(rule.max)}`
  if (rule.min !== undefined) return `at least ${mm(rule.min)}`
  return `at most ${mm(rule.max ?? 0)}`
}

/**
 * The nets that are off their class's length targets: longer than its longest length, shorter than its shortest, or further behind the class's longest net than
 * it matches to. `open` holds the nets (by id) with connections still to route: one of those is never called short, only long. Nothing for a board whose
 * classes set no length.
 */
export function lengthTargetFindings(
  project: Project,
  conn: SchematicConnectivity,
  traceNet: ReadonlyMap<string, string | null>,
  viaNet: ReadonlyMap<string, string | null>,
  open: ReadonlySet<string> = new Set(),
): LengthTargetFinding[] {
  if (!hasLengthTargets(project.rules)) return []
  const lengths = new Map(netLengths(project, conn, traceNet, viaNet).map((l) => [l.net, l]))
  const statuses = lengthStatuses(project, conn, lengths)
  const ids = new Map(conn.nets.map((n) => [n.name, n.id]))
  const tracks = new Map<string, Project["traces"]>()
  for (const t of project.traces) {
    const id = traceNet.get(t.id)
    if (!id) continue
    const list = tracks.get(id)
    if (list) list.push(t)
    else tracks.set(id, [t])
  }
  const out: LengthTargetFinding[] = []
  for (const s of statuses.values()) {
    if (!s.problem || !s.length) continue
    const id = ids.get(s.net) ?? ""
    if (s.problem !== "long" && open.has(id)) continue
    const own = tracks.get(id) ?? []
    // the middle of the net's longest straight piece of track, where the finding is easy to see (and where a meander would go)
    const piece = longestPiece(own)
    const at = piece ? { x: (piece.a.x + piece.b.x) / 2, y: (piece.a.y + piece.b.y) / 2 } : { x: project.board.x, y: project.board.y }
    const total = s.length.total
    const message =
      s.problem === "match"
        ? `Net ${s.net} is ${mm(total)}, ${mm(s.behind ?? 0)} shorter than ${s.longest!.net} (${mm(s.longest!.total)}); class ${s.rule.cls} matches lengths within ${mm(s.rule.match ?? 0)}`
        : `Net ${s.net} is ${mm(total)}; its class ${s.rule.cls} wants ${rangeWords(s.rule)}`
    const first = piece ? [piece.t, ...own.filter((t) => t !== piece.t)] : own
    out.push({ net: s.net, message, at, items: first.slice(0, 3).map((t) => `t:${t.id}`) })
  }
  return out
}

/** The longest straight piece of these tracks (an arc's chord counts for an arc track). */
function longestPiece(tracks: Project["traces"]): { t: Project["traces"][number]; a: Vec2; b: Vec2 } | null {
  let best: { t: Project["traces"][number]; a: Vec2; b: Vec2; d: number } | null = null
  for (const t of tracks) {
    const pts = t.arc ? [t.points[0], t.points[t.points.length - 1]] : t.points
    for (let i = 0; i + 1 < pts.length; i++) {
      const d = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)
      if (!best || d > best.d) best = { t, a: pts[i], b: pts[i + 1], d }
    }
  }
  return best
}

/** A net's length target in words: "within 0.5 mm of CLK (30.35 mm)", "25 to 26 mm", "at least 40 mm". */
export function targetWords(s: NetLengthStatus): string {
  const range = s.rule.min !== undefined || s.rule.max !== undefined ? rangeWords(s.rule) : null
  if (s.longest && s.rule.match !== undefined) return `within ${r3(s.rule.match)} mm of ${s.longest.net} (${r3(s.longest.total)} mm)${range ? `, ${range}` : ""}`
  return range ?? (s.rule.match !== undefined ? `within ${r3(s.rule.match)} mm of the longest of ${s.rule.cls}` : "")
}

/**
 * How far a net is off its targets, signed in mm, as `standingWords` says it: short of the class's shortest (below 0), past its longest (above 0), or
 * behind the class's longest net (below 0, within the tolerance too: the skew). Null when it is within its range and behind nothing, or not routed.
 */
export function offTarget(s: NetLengthStatus): number | null {
  const l = s.length?.total
  if (l === undefined) return null
  if (s.problem === "long") return l - (s.rule.max ?? l)
  if (s.problem === "short") return l - (s.rule.min ?? l)
  return s.behind ? -s.behind : null
}

/** How a net stands against its target, briefly: "4.2 mm too short", "1.3 mm too long", "2.1 mm behind CLK", "on target", or "not routed". */
export function standingWords(s: NetLengthStatus): string {
  const l = s.length?.total
  if (l === undefined) return "not routed"
  if (s.problem === "long") return `${r3(l - (s.rule.max ?? l))} mm too long`
  if (s.problem === "short") return `${r3((s.rule.min ?? l) - l)} mm too short`
  if (s.problem === "match") return `${r3(s.behind ?? 0)} mm behind ${s.longest?.net ?? "the longest"}`
  return "on target"
}
