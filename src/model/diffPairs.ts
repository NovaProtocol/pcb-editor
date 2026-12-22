import { isObject } from "../lib/guards"
import { getConnectivity } from "./connectivityCache"
import { classIndex, type ClassValues } from "./netClasses"
import type { DesignRules, DiffPair, Net, Project } from "./types"

// #436: differential pairs. Two nets are a pair when their names say so, as KiCad's router reads them (`USB_DP` and `USB_DN`, `TX_P` and `TX_N`,
// `D+` and `D-`, `CLKP` and `CLKN`), or when the user pairs them in the Rules tab; a pair found by name can be taken apart there, and renamed. What
// the user changed is kept in `Project.diffPairs`; every other pair is worked out from the names each time, so a net renamed in the schematic
// finds its partner again. The route tool routes a pair's two traces together at its class's pair width and gap, and the checks hold the pair to
// its gap and, where the class says, to the most it may run uncoupled.

/** A pair as the board has it: its name, its positive and negative net, and whether its names gave it or the user did. */
export interface Pair {
  name: string
  p: string
  n: string
  by: "name" | "user"
  /** A pair the user set whose nets the board no longer has both of: it routes and checks nothing. */
  stale?: boolean
}

/** The ends of a pair's net names, positive then negative, the more telling first: `USB_DP` is a `DP`/`DM` or `DP`/`DN` pair before a `P`/`N` one. */
const SUFFIXES: readonly [string, string][] = [
  ["_P", "_N"],
  ["DP", "DM"],
  ["DP", "DN"],
  ["+", "-"],
  ["P", "N"],
  ["_p", "_n"],
  ["dp", "dm"],
  ["dp", "dn"],
  ["p", "n"],
]

/** Ground's names (`GND`, `AGND`, `VSS`...), as `model/planeOps.ts` reads them. */
const GROUND = /^\/?((A|D|P|S|CHASSIS)?(GND|GROUND|VSS)[A-Z0-9_]*|0V)$/i

/** Names that read as a supply (`V+`, `VCC+`, `5V-`): an op amp's rails are no pair. */
const SUPPLY_BASE = /^\/?(V|VCC|VDD|VEE|VSS|VS|VIN|VBAT|\+?\d+(\.\d+)?V\d*)$/i

/** The pair's name from the part of the net names they share: `USB_D` for `USB_DP` and `USB_DM`, `TX` for `TX_P`; the positive net's name when nothing is left. */
function baseName(p: string, suffix: string): string {
  const base = p.slice(0, p.length - suffix.length).replace(/[_\-.]+$/, "")
  return base.replace(/^\//, "") || p
}

/**
 * The pairs the nets' names give, among `nets` (those with pins): each net in one pair at most, the first suffix that finds a partner deciding.
 * Nets a power symbol names, ground and supplies are left alone.
 */
export function pairsByName(nets: readonly Pick<Net, "name" | "power">[]): { name: string; p: string; n: string }[] {
  const eligible = new Set(nets.filter((x) => !x.power && !GROUND.test(x.name)).map((x) => x.name))
  const out: { name: string; p: string; n: string }[] = []
  const used = new Set<string>()
  for (const p of [...eligible].sort()) {
    if (used.has(p)) continue
    for (const [sp, sn] of SUFFIXES) {
      if (!p.endsWith(sp) || p.length === sp.length) continue
      const n = p.slice(0, p.length - sp.length) + sn
      if (!eligible.has(n) || used.has(n)) continue
      const stem = p.slice(0, p.length - sp.length)
      if (SUPPLY_BASE.test(stem.replace(/[_\-.]+$/, ""))) break
      used.add(p).add(n)
      out.push({ name: baseName(p, sp), p, n })
      break
    }
  }
  return out
}

const key = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`)

const memo = new WeakMap<object, WeakMap<object, Pair[]>>()
const NONE: DiffPair[] = []

/**
 * Every differential pair of the project, by name: those set by hand (stale ones too, flagged), then those the names give among the nets with pins
 * that no entry of `diffPairs` names. Worked out once for each connectivity and list of entries.
 */
export function projectPairs(project: Project): Pair[] {
  const conn = getConnectivity(project)
  const entries = project.diffPairs ?? NONE
  let byEntries = memo.get(conn)
  if (!byEntries) memo.set(conn, (byEntries = new WeakMap()))
  const hit = byEntries.get(entries)
  if (hit) return hit
  const live = conn.nets.filter((n) => n.pins.length > 0)
  const out = pairsOf(live, entries)
  byEntries.set(entries, out)
  return out
}

/** `projectPairs` from the nets and entries alone. */
export function pairsOf(live: readonly Pick<Net, "name" | "power">[], entries: readonly DiffPair[]): Pair[] {
  const names = new Set(live.map((n) => n.name))
  const named = new Set<string>()
  const off = new Set<string>()
  const out: Pair[] = []
  for (const e of entries) {
    named.add(e.p).add(e.n)
    if (e.off) {
      off.add(key(e.p, e.n))
      continue
    }
    out.push({ name: e.name, p: e.p, n: e.n, by: "user", ...(names.has(e.p) && names.has(e.n) ? {} : { stale: true }) })
  }
  for (const f of pairsByName(live)) {
    if (named.has(f.p) || named.has(f.n) || off.has(key(f.p, f.n))) continue
    out.push({ ...f, by: "name" })
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.p < b.p ? -1 : 1))
}

/** The pair a net is in (and which side of it), among pairs that are not stale; null for a net in none. */
export function pairOfNet(pairs: readonly Pair[], net: string | null | undefined): { pair: Pair; partner: string; positive: boolean } | null {
  if (!net) return null
  for (const pair of pairs) {
    if (pair.stale) continue
    if (pair.p === net) return { pair, partner: pair.n, positive: true }
    if (pair.n === net) return { pair, partner: pair.p, positive: false }
  }
  return null
}

/** A pair's sizes: its positive net's class's pair width and gap; where the class sets none, its trace width and its clearance. */
export interface PairSize {
  width: number
  gap: number
  /** Whether the class sets them (else they stand in). */
  fromClass: boolean
  className: string
  maxUncoupled?: number
}

export function pairSize(rules: DesignRules, pair: Pick<Pair, "p">): PairSize {
  const index = classIndex(rules)
  const v: ClassValues = index.values(pair.p)
  const own = v.diffPairWidth !== undefined && v.diffPairGap !== undefined
  return {
    width: v.diffPairWidth ?? v.traceWidth,
    gap: v.diffPairGap ?? v.clearance,
    fromClass: own,
    className: v.name,
    ...(v.diffPairMaxUncoupled !== undefined ? { maxUncoupled: v.diffPairMaxUncoupled } : {}),
  }
}

// ---------- editing ----------

const withEntries = (project: Project, list: DiffPair[]): Project => {
  const { diffPairs: _gone, ...rest } = project
  return list.length ? { ...rest, diffPairs: list } : (rest as Project)
}

/** A name no other pair has: `name`, else `name 2`, `name 3`... */
function freeName(pairs: readonly Pair[], name: string, except?: Pair): string {
  const taken = new Set(pairs.filter((x) => x !== except).map((x) => x.name))
  if (!taken.has(name)) return name
  let i = 2
  while (taken.has(`${name} ${i}`)) i++
  return `${name} ${i}`
}

/** The project with `p` and `n` a pair (`p` the positive net): any entry either was in goes, as two nets are in one pair at most. */
export function addPair(project: Project, p: string, n: string, name?: string): Project {
  if (!p || !n || p === n) return project
  const rest = (project.diffPairs ?? []).filter((e) => e.p !== p && e.n !== p && e.p !== n && e.n !== n)
  const pairs = projectPairs(withEntries(project, rest))
  const found = pairs.find((x) => x.p === p && x.n === n && x.by === "name")
  const wanted = name?.trim() || found?.name || p
  const others = pairs.filter((x) => x.p !== p && x.n !== p && x.p !== n && x.n !== n)
  return withEntries(project, [...rest, { name: freeName(others, wanted), p, n }])
}

/** The project without a pair: an entry set by hand goes, and a pair the names give is kept apart from then on. */
export function removePair(project: Project, pair: Pick<Pair, "p" | "n" | "name">): Project {
  const rest = (project.diffPairs ?? []).filter((e) => !(e.p === pair.p && e.n === pair.n))
  const still = pairsOf(getConnectivity(project).nets.filter((x) => x.pins.length > 0), rest).some((x) => x.p === pair.p && x.n === pair.n)
  return withEntries(project, still ? [...rest, { name: pair.name, p: pair.p, n: pair.n, off: true }] : rest)
}

/** The pairs the names give that the user took apart. */
export const pairsTakenApart = (project: Project): DiffPair[] => (project.diffPairs ?? []).filter((e) => e.off)

/** The project with a pair the names give, taken apart, paired again. */
export function restorePair(project: Project, entry: Pick<DiffPair, "p" | "n">): Project {
  return withEntries(project, (project.diffPairs ?? []).filter((e) => !(e.off && e.p === entry.p && e.n === entry.n)))
}

/** The project with a pair renamed (a pair the names gave is set by hand from then on, under its new name). */
export function renamePair(project: Project, pair: Pair, name: string): Project {
  const next = name.trim()
  if (!next || next === pair.name) return project
  const pairs = projectPairs(project)
  const taken = pairs.some((x) => x !== pair && x.name === next && !(x.p === pair.p && x.n === pair.n))
  if (taken) return project
  const rest = (project.diffPairs ?? []).filter((e) => !(e.p === pair.p && e.n === pair.n))
  return withEntries(project, [...rest, { name: next, p: pair.p, n: pair.n }])
}

/** The project with a pair's positive and negative nets the other way round. */
export function swapPair(project: Project, pair: Pair): Project {
  const rest = (project.diffPairs ?? []).filter((e) => !(e.p === pair.p && e.n === pair.n))
  return withEntries(project, [...rest, { name: pair.name, p: pair.n, n: pair.p }])
}

/** Whether a name is already a pair's (other than `except`). */
export const pairNameTaken = (project: Project, name: string, except?: Pair): boolean => projectPairs(project).some((x) => x !== except && x.name === name.trim())

// ---------- the file ----------

/** The entries of a stored project, each valid or gone, a net in one entry at most; absent when none is left. */
export function normalizeDiffPairs(raw: unknown): DiffPair[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: DiffPair[] = []
  const used = new Set<string>()
  for (const e of raw) {
    if (!isObject(e) || typeof e.name !== "string" || typeof e.p !== "string" || typeof e.n !== "string") continue
    if (!e.p || !e.n || e.p === e.n || used.has(e.p) || used.has(e.n)) continue
    used.add(e.p).add(e.n)
    out.push({ name: e.name, p: e.p, n: e.n, ...(e.off === true ? { off: true as const } : {}) })
  }
  return out.length ? out : undefined
}

/** The entries' nets renamed by `renamed` (old name to new), as a schematic rename moves them. The same project when none names one. */
export function renamePairNets(project: Project, renamed: Record<string, string>): Project {
  const list = project.diffPairs
  if (!list?.some((e) => renamed[e.p] !== undefined || renamed[e.n] !== undefined)) return project
  return { ...project, diffPairs: list.map((e) => (renamed[e.p] !== undefined || renamed[e.n] !== undefined ? { ...e, p: renamed[e.p] ?? e.p, n: renamed[e.n] ?? e.n } : e)) }
}
