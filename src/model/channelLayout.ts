import { round, type Box } from "../lib/geometry"
import { uid } from "../lib/id"
import { removeCopper } from "./boardCopper"
import { pinKey, type SchematicConnectivity } from "./connectivity"
import { getConnectivity } from "./connectivityCache"
import { pruneDangling } from "./danglingCopper"
import { isPhysical, pcbCourtyard, schematicPins } from "./instances"
import { findPart } from "./library"
import { analyzePcb, copperTouches, derivedCopperNets } from "./pcb"
import { copyKey, sheetsOf, usesOfSheet } from "./sheets"
import type { ComponentInstance, Project, Trace, Via } from "./types"

/**
 * Copy a channel's layout onto the other channels (Altium's Copy Room Format): a sheet used more than once has its parts once per use, and the
 * parts of one use that are laid out and routed are copied, placement and copper, onto the matching parts of every other use. Parts match by
 * the symbol they are copies of on the sheet (`copyKey`), whatever their references.
 *
 * - Each other use keeps its place: its parts move round the middle of where they were (beside the channel when none were placed).
 * - The copper copied is what is selected, else every track and via inside the channel's box on its nets. Each piece lands on the net the
 *   matching pins have in that use (the channel's own nets are each use's own; a supply or ground is the same net everywhere). Copper on a
 *   net the use's pins don't agree on is left out.
 * - The use's old routing is taken up first, so it isn't left behind where its parts were: the copper inside the box they had on nets of its
 *   own, and every track and via that met their pads (a supply's, one out to a connector), with what that leaves leading nowhere.
 */

export type ChannelLayoutResult =
  | { ok: true; project: Project; selection: string[]; notes: string[]; uses: number }
  | { ok: false; message: string }

/** The channel a selection is on: placed parts of one use of a sheet that is used more than once. Null for any other selection. */
export function selectedChannel(project: Project, selection: string[]): { sheet: string; use: string; name: string; others: string[]; parts: ComponentInstance[] } | null {
  const ids = new Set(selection.filter((s) => s.startsWith("c:")).map((s) => s.slice(2)))
  if (!ids.size) return null
  const parts = project.components.filter((c) => ids.has(c.id) && c.pcb.placed && isPhysical(findPart(c.partId)))
  const use = parts[0]?.inst
  if (!use || parts.some((c) => c.inst !== use)) return null
  const sheet = usesOfInst(project, use)
  if (!sheet) return null
  const others = usesOfSheet(project, sheet).map((u) => u.path).filter((p) => p !== use)
  if (!others.length) return null
  return { sheet, use, name: sheetsOf(project).find((s) => s.id === sheet)?.name ?? "the sheet", others, parts }
}

const usesOfInst = (project: Project, use: string): string | null => {
  const last = use.slice(use.lastIndexOf("/") + 1)
  return project.sheetSymbols?.find((s) => s.id === last)?.child ?? null
}

const emptyBox = (): Box => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity })
const grow = (b: Box, q: Box) => {
  b.minX = Math.min(b.minX, q.minX)
  b.minY = Math.min(b.minY, q.minY)
  b.maxX = Math.max(b.maxX, q.maxX)
  b.maxY = Math.max(b.maxY, q.maxY)
}
const partsBox = (parts: ComponentInstance[]): Box => {
  const b = emptyBox()
  for (const c of parts) grow(b, pcbCourtyard(c) ?? { minX: c.pcb.x, minY: c.pcb.y, maxX: c.pcb.x, maxY: c.pcb.y })
  return b
}
const inside = (b: Box, x: number, y: number, slack: number) => x >= b.minX - slack && x <= b.maxX + slack && y >= b.minY - slack && y <= b.maxY + slack
const middle = (b: Box) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 })

/** The net each pin of `parts` is on, by the pin's place in its symbol: `copyKey:pin` → net id. */
function pinNets(parts: ComponentInstance[], conn: SchematicConnectivity): Map<string, string> {
  const out = new Map<string, string>()
  for (const c of parts)
    for (const pin of schematicPins(c)) {
      const n = conn.pinNet.get(pinKey(c.id, pin.pin))
      if (n) out.set(`${copyKey(c)}:${pin.pin}`, n)
    }
  return out
}

/**
 * Lays the other uses of the selected channel out as it is (`targets`, by use path; every other use when absent), in one edit. `grid` snaps
 * how far each use moves.
 */
export function copyChannelLayout(
  project: Project,
  selection: string[],
  grid: number,
  o: { targets?: string[]; conn?: (p: Project) => SchematicConnectivity } = {},
): ChannelLayoutResult {
  const ch = selectedChannel(project, selection)
  if (!ch) return { ok: false, message: "Select placed parts of one use of a sheet that is used more than once, to lay its other uses out alike" }
  const conn = (o.conn ?? getConnectivity)(project)
  const netName = new Map(conn.nets.map((n) => [n.id, n.name]))
  const copperNets = derivedCopperNets(project, conn)
  const box = partsBox(ch.parts)
  const srcPins = pinNets(ch.parts, conn)
  const pickedTraces = new Set(selection.filter((s) => s.startsWith("t:")).map((s) => s.slice(2)))
  const pickedVias = new Set(selection.filter((s) => s.startsWith("v:")).map((s) => s.slice(2)))
  const srcNets = new Set(srcPins.values())
  // The copper to copy: what is picked, else the channel's own routing (inside its box, on nets its pins are on).
  const picked = pickedTraces.size + pickedVias.size > 0
  const traces = project.traces.filter((t) =>
    picked ? pickedTraces.has(t.id) : srcNets.has(copperNets.traceNet.get(t.id) ?? "") && t.points.every((q) => inside(box, q.x, q.y, 0.5)),
  )
  const vias = project.vias.filter((v) => (picked ? pickedVias.has(v.id) : !v.net && srcNets.has(copperNets.viaNet.get(v.id) ?? "") && inside(box, v.x, v.y, 0.5)))
  const snap = (n: number) => round(Math.round(n / grid) * grid, 4)

  let components = project.components
  let outTraces: Trace[] = project.traces
  let outVias: Via[] = project.vias
  const addedTraces: Trace[] = []
  const addedVias: Via[] = []
  /** The parts moved, and the nets of their pins: copper of those nets that led to them may be left leading nowhere. */
  const movedParts = new Set<string>()
  const movedNets = new Set<string>()
  const sel: string[] = []
  const notes: string[] = []
  let missing = 0
  let dropped = 0
  let done = 0
  const targets = (o.targets ?? ch.others).filter((t) => ch.others.includes(t))
  targets.forEach((use, i) => {
    const byKey = new Map(project.components.filter((c) => c.inst === use).map((c) => [copyKey(c), c]))
    const pairs = ch.parts.flatMap((s) => {
      const t = byKey.get(copyKey(s))
      if (!t) missing++
      return t ? [[s, t] as const] : []
    })
    if (!pairs.length) return
    const placed = pairs.filter(([, t]) => t.pcb.placed).map(([, t]) => t)
    const was = partsBox(placed)
    const at =
      placed.length * 2 >= pairs.length
        ? middle(was)
        : { x: middle(box).x + (i + 1) * (box.maxX - box.minX + 2), y: middle(box).y }
    const d = { x: snap(at.x - middle(box).x), y: snap(at.y - middle(box).y) }

    // Where each of the channel's nets lands in this use; a net its pins don't agree on lands nowhere.
    const tgtPins = pinNets(pairs.map(([, t]) => t), conn)
    const lands = new Map<string, string | null>()
    for (const [k, n] of srcPins) {
      const t = tgtPins.get(k)
      if (!t) continue
      lands.set(n, lands.has(n) && lands.get(n) !== t ? null : t)
    }
    // Its own routing where its parts were: on its own nets (not shared with the channel, as a supply is), inside the box they took.
    const own = new Set([...lands.values()].filter((n): n is string => !!n && !srcNets.has(n)))
    if (placed.length) {
      outTraces = outTraces.filter((t) => !(own.has(copperNets.traceNet.get(t.id) ?? "") && t.points.every((q) => inside(was, q.x, q.y, 0.5))))
      outVias = outVias.filter((v) => !(!v.net && own.has(copperNets.viaNet.get(v.id) ?? "") && inside(was, v.x, v.y, 0.5)))
    }

    const moved = new Map(pairs.map(([s, t]) => [t.id, s]))
    for (const [, t] of pairs) if (t.pcb.placed) movedParts.add(t.id)
    for (const n of tgtPins.values()) movedNets.add(n)
    components = components.map((c) => {
      const s = moved.get(c.id)
      return s ? { ...c, pcb: { ...c.pcb, x: round(s.pcb.x + d.x, 4), y: round(s.pcb.y + d.y, 4), rot: s.pcb.rot, side: s.pcb.side, placed: true } } : c
    })
    for (const [, t] of pairs) sel.push(`c:${t.id}`)

    const landing = (net: string | null | undefined) => (net ? lands.get(net) : undefined)
    for (const t of traces) {
      const to = landing(copperNets.traceNet.get(t.id))
      if (!to) {
        dropped++
        continue
      }
      const id = uid("t")
      addedTraces.push({ ...t, id, points: t.points.map((q) => ({ x: round(q.x + d.x, 6), y: round(q.y + d.y, 6) })), ...(t.net ? { net: netName.get(to) ?? t.net } : {}) })
      sel.push(`t:${id}`)
    }
    for (const v of vias) {
      const to = v.net ? undefined : landing(copperNets.viaNet.get(v.id))
      if (!v.net && !to) {
        dropped++
        continue
      }
      const id = uid("v")
      addedVias.push({ ...v, id, x: round(v.x + d.x, 6), y: round(v.y + d.y, 6), ...(v.routedNet && to ? { routedNet: netName.get(to) ?? v.routedNet } : {}) })
      sel.push(`v:${id}`)
    }
    done++
  })
  if (!done) return { ok: false, message: `The other uses of ${ch.name} have none of these parts` }
  if (missing) notes.push(`${missing} part${missing === 1 ? "" : "s"} had no match in another channel`)
  if (dropped) notes.push(`Left out ${dropped} piece${dropped === 1 ? "" : "s"} of copper on nets the other channels don't share`)
  const laidOut = leftovers(project, { ...project, components, traces: outTraces, vias: outVias }, movedParts, movedNets, conn)
  return { ok: true, project: { ...laidOut, traces: [...laidOut.traces, ...addedTraces], vias: [...laidOut.vias, ...addedVias] }, selection: sel, notes, uses: done }
}

/**
 * `after` (the parts in `moved` moved, the rest of `before` as it was) without the old routing of those parts: the copper of `nets` that met
 * their pads where they were is taken up (a part moved, a track to its pad leads to where it no longer is, or runs under where another part
 * lands now), then the copper that this leaves leading nowhere is taken up or cut back to where it still meets its net (`pruneDangling`), as
 * `clear_routing` leaves none. Locked copper and a via of a net of its own (a stitching via) stay. The pours are left out of both analyses:
 * filling them is the slow part, and only copper reached from the parts is looked at.
 */
function leftovers(before: Project, after: Project, moved: Set<string>, nets: Set<string>, conn: SchematicConnectivity): Project {
  if (!moved.size || !(before.traces.length + before.vias.length)) return after
  const was = analyzePcb(before, conn, { fills: [] })
  const touches = copperTouches(was)
  const traceOf = new Map(after.traces.map((t) => [t.id, t]))
  const viaOf = new Map(after.vias.map((v) => [v.id, v]))
  const may = (o: string) => {
    const id = o.slice(2)
    if (o.startsWith("t:")) {
      const t = traceOf.get(id)
      return !!t && !t.locked && nets.has(was.traceNet.get(id) ?? "")
    }
    const v = viaOf.get(id)
    return !!v && !v.locked && !v.net && nets.has(was.viaNet.get(id) ?? "")
  }
  const owner = (i: number) => {
    const it = was.items[i]
    return it.kind === "segment" ? `t:${it.traceId}` : it.kind === "via" ? `v:${it.viaId}` : null
  }
  const atPart = (i: number) => {
    const it = was.items[i]
    return it.kind === "pad" && moved.has(it.pad.componentId)
  }
  // The copper on the parts' pads, and what touches it: looked at again once it has gone.
  const gone = new Set<string>()
  const near = new Set<string>()
  for (const [id, t] of touches.traces) {
    if (!t.segs.some((q) => q.touch.some(atPart)) || !may(`t:${id}`)) continue
    gone.add(`t:${id}`)
    for (const q of t.segs) for (const i of q.touch) near.add(owner(i) ?? "")
  }
  for (const [id, v] of touches.vias) {
    if (![...v.touch.keys()].some(atPart) || !may(`v:${id}`)) continue
    gone.add(`v:${id}`)
    for (const i of v.touch.keys()) near.add(owner(i) ?? "")
  }
  if (!gone.size) return after
  for (const o of [...near]) if (!o || gone.has(o)) near.delete(o)
  const ids = (prefix: string) => new Set([...gone].filter((o) => o.startsWith(prefix)).map((o) => o.slice(2)))
  // With the parts off the board: where they land now may lie across copper of theirs that leads nowhere.
  const off = removeCopper(
    { ...after, components: after.components.map((c) => (moved.has(c.id) ? { ...c, pcb: { ...c.pcb, placed: false } } : c)) },
    ids("t:"),
    ids("v:"),
  )
  const pruned = near.size ? pruneDangling(off, analyzePcb(off, conn, { fills: [] }), may, near).project : off
  return { ...after, traces: pruned.traces, vias: pruned.vias, zones: pruned.zones }
}
