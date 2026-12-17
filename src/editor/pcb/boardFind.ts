import { emptyBox, expandBox, type Box } from "../../lib/geometry"
import { naturalCompare } from "../../lib/natural"
import type { SchematicConnectivity } from "../../model/connectivity"
import { pcbCourtyard, valueText } from "../../model/instances"
import { findPart } from "../../model/library"
import { padItemIndex, padSelectionId, parsePadSelectionId, selectedPad } from "../../model/padSelection"
import { onBoard } from "../../model/partFlags"
import type { CopperItem, PcbAnalysis } from "../../model/pcb"
import { resolvedComponents } from "../../model/ruleAreas"
import type { Project } from "../../model/types"
import { netCopper } from "./hitIndex"

// Find on the board (⌘F, #430): parts by designator and value, nets by name, pads as REF.PAD (or REF.PIN by the pin's name). What can be found
// is listed once for each state of the board (`findIndex`), sorted as people sort designators (R2 before R10); a search goes through that list
// once, a string compare for each entry, and sorts nothing: CERN's Macbeth has 1,566 parts, 10,000 pads and thousands of nets, and a keystroke
// must not wait on the board. Where each match is on the board is worked out when it is jumped to (`findTarget`), from the board then.

export type FindKind = "part" | "net" | "pad"

export interface FindEntry {
  kind: FindKind
  /** A part's and a pad's selection id (`c:<id>`, `pd:<id>:<index>`), a net's id. */
  id: string
  /** What its row shows first: a designator, a net's name, REF.PAD. */
  label: string
  /** What the row shows after it: a part's value (its part's name where it has none), a pad's pin name and net, a net's pad count. */
  detail: string
  /** The texts it is found by, lowercase, the label's first: a part's value, a pad's REF.PIN where its pin has a name. */
  keys: string[]
}

export interface FindMatch {
  entry: FindEntry
  /** The characters of the label, and of the detail, that the search matched, to light. */
  lit: number[]
  litDetail: number[]
}

/** The pad number of a pad item, from its analysis id (`pad:<component>:<index>`, `...@<layer>` for a layer of a pad stack). */
const padIndexOf = (it: Extract<CopperItem, { kind: "pad" }>) => padItemIndex(it.id, it.pad.componentId)

let kept: { project: Project; items: readonly CopperItem[]; index: FindEntry[] } | null = null

/**
 * What can be found on the board, in the order a search lists what matches equally well: parts, then nets, then pads, each as people sort
 * them. Made once for each project and analysis (the last one asked is kept), never for each keystroke.
 */
export function findIndex(project: Project, sch: SchematicConnectivity, items: readonly CopperItem[]): FindEntry[] {
  if (kept?.project === project && kept.items === items) return kept.index
  const parts: FindEntry[] = []
  const placed = new Map<string, { ref: string; pins: Map<string, string> }>()
  for (const c of resolvedComponents(project)) {
    if (!c.pcb.placed || !onBoard(c)) continue
    const part = findPart(c.partId)
    // Its value, or for a part that has none (a connector, a module) its part's name.
    const value = valueText(c, part) || part?.name || ""
    // A pin's name where it says more than its number (VDD, not 3): what REF.PIN finds a pad by.
    const pins = new Map<string, string>()
    for (const pin of part?.pins ?? []) if (pin.name && pin.name !== pin.number && !/^[~\d]*$/.test(pin.name)) pins.set(pin.number, pin.name)
    placed.set(c.id, { ref: c.ref, pins })
    parts.push({ kind: "part", id: `c:${c.id}`, label: c.ref, detail: value, keys: value ? [c.ref.toLowerCase(), value.toLowerCase()] : [c.ref.toLowerCase()] })
  }
  parts.sort((a, b) => naturalCompare(a.label, b.label))
  const order = new Map(parts.map((e, i) => [e.id.slice(2), i]))

  const netName = new Map(sch.nets.map((n) => [n.id, n.name]))
  const padCount = new Map<string, number>()
  const pads: { entry: FindEntry; part: number; index: number }[] = []
  const seen = new Set<string>()
  for (const it of items) {
    if (it.kind !== "pad") continue
    const owner = placed.get(it.pad.componentId)
    if (!owner) continue
    const index = padIndexOf(it)
    const id = padSelectionId(it.pad.componentId, index)
    // A pad stack is an item for each of its layers: one pad all the same.
    if (seen.has(id)) continue
    seen.add(id)
    if (it.netId && it.netId !== "short") padCount.set(it.netId, (padCount.get(it.netId) ?? 0) + 1)
    const number = it.pad.padNumber ?? it.pad.pin ?? `${index + 1}`
    const label = `${owner.ref}.${number}`
    const pin = it.pad.pin ? owner.pins.get(it.pad.pin) : undefined
    const net = it.netId ? netName.get(it.netId) : undefined
    const keys = [label.toLowerCase()]
    if (pin) keys.push(`${owner.ref}.${pin}`.toLowerCase())
    const detail = pin && net && pin !== net ? `${pin} · ${net}` : (net ?? pin ?? "")
    pads.push({ entry: { kind: "pad", id, label, detail, keys }, part: order.get(it.pad.componentId) ?? 0, index })
  }
  // In the parts' order, and each part's pads by number: no sort of the whole list by name.
  pads.sort((a, b) => a.part - b.part || naturalCompare(a.entry.label, b.entry.label) || a.index - b.index)

  // The nets with copper on the board: one with no pad placed has nothing to go to.
  const nets: FindEntry[] = []
  for (const n of sch.nets) {
    const count = padCount.get(n.id)
    if (!count) continue
    nets.push({ kind: "net", id: n.id, label: n.name, detail: `${count} ${count === 1 ? "pad" : "pads"}`, keys: [n.name.toLowerCase()] })
  }
  nets.sort((a, b) => naturalCompare(a.label, b.label))

  const index = [...parts, ...nets, ...pads.map((p) => p.entry)]
  kept = { project, items, index }
  return index
}

const SEPARATORS = new Set([".", "_", "-", "/", " ", "(", ")", "+", ":", "~", ","])

/** How well a key matches: 0 the whole key, 1 its start, 2 the start of a word in it, 3 anywhere in it; -1 not at all. `at` is where. */
function rank(key: string, q: string): { rank: number; at: number } {
  if (key === q) return { rank: 0, at: 0 }
  let at = key.indexOf(q)
  if (at < 0) return { rank: -1, at: -1 }
  if (at === 0) return { rank: 1, at: 0 }
  const first = at
  for (; at >= 0; at = key.indexOf(q, at + 1)) if (SEPARATORS.has(key[at - 1])) return { rank: 2, at }
  return { rank: 3, at: first }
}

const span = (at: number, length: number) => Array.from({ length }, (_, i) => at + i)

/**
 * What a search finds, the best matches first: the whole name before its start, a word's start before anywhere in it, and within each the
 * index's own order (parts, nets, pads, as people sort them). Upper and lower case are alike. Nothing for an empty search.
 */
export function findOnBoard(index: readonly FindEntry[], query: string): FindMatch[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const buckets: FindMatch[][] = [[], [], [], []]
  for (const entry of index) {
    let best = -1
    let at = -1
    let key = 0
    for (let k = 0; k < entry.keys.length; k++) {
      const r = rank(entry.keys[k], q)
      if (r.rank >= 0 && (best < 0 || r.rank < best)) {
        best = r.rank
        at = r.at
        key = k
      }
    }
    if (best < 0) continue
    // The label lit where its own key matched; a part's value is its detail, lit there; a pad found by its pin's name lights the name.
    let lit: number[] = []
    let litDetail: number[] = []
    if (key === 0) lit = span(at, q.length)
    else {
      const d = entry.detail.toLowerCase().indexOf(entry.kind === "pad" ? q.slice(q.indexOf(".") + 1) : q)
      if (d >= 0) litDetail = span(d, entry.kind === "pad" ? q.length - q.indexOf(".") - 1 : q.length)
    }
    buckets[best].push({ entry, lit, litDetail })
  }
  return buckets.flat()
}

/** What a jump to a match does: the box to show, what to select, and the net to light (a net's own match only). */
export interface FindTarget {
  box: Box
  select: string[]
  net: string | null
}

/** A box grown round its middle to at least `least` across each way, and by `room` of its size, so what is around it shows too. */
function framed(b: Box, least: number, room: number): Box {
  const w = Math.max(least, (b.maxX - b.minX) * (1 + room))
  const h = Math.max(least, (b.maxY - b.minY) * (1 + room))
  const cx = (b.minX + b.maxX) / 2
  const cy = (b.minY + b.maxY) / 2
  return { minX: cx - w / 2, maxX: cx + w / 2, minY: cy - h / 2, maxY: cy + h / 2 }
}

/** Where a match is on the board as it is now, and what a jump to it selects; null when it is no longer there (an edit took it away since). */
export function findTarget(project: Project, pcb: PcbAnalysis, entry: FindEntry): FindTarget | null {
  if (entry.kind === "part") {
    const id = entry.id.slice(2)
    const c = resolvedComponents(project).find((x) => x.id === id)
    const box = c?.pcb.placed ? pcbCourtyard(c) : null
    return box ? { box: framed(box, 10, 2), select: [entry.id], net: null } : null
  }
  if (entry.kind === "pad") {
    const at = parsePadSelectionId(entry.id)
    const sp = at ? selectedPad(project, pcb.items, entry.id) : null
    if (!sp) return null
    const { pad } = sp
    return { box: framed({ minX: pad.x - pad.width / 2, maxX: pad.x + pad.width / 2, minY: pad.y - pad.height / 2, maxY: pad.y + pad.height / 2 }, 6, 4), select: [entry.id], net: null }
  }
  const copper = netCopper(project, pcb, entry.id)
  if (!copper) return null
  const box = emptyBox()
  for (const it of copper.pads) expandBox(expandBox(box, { x: it.box.minX, y: it.box.minY }), { x: it.box.maxX, y: it.box.maxY })
  for (const t of copper.traces) for (const q of t.points) expandBox(box, q, t.width / 2)
  for (const v of copper.vias) expandBox(box, v, v.diameter / 2)
  if (!Number.isFinite(box.minX)) return null
  return { box: framed(box, 8, 0.15), select: [], net: entry.id }
}
