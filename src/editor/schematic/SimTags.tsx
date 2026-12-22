import { useMemo } from "react"
import { pinKey } from "../../model/connectivity"
import type { Project, Vec2 } from "../../model/types"
import { getConnectivity } from "../../store/analysis"
import { useTabShown } from "../../store/uiStore"
import { useSim } from "../../store/simStore"
import { si } from "../../sim/format"
import type { ViewTransform } from "../viewport"

/**
 * Where each net's voltage is written on the sheet shown (`sheet`, the use at `path` of `whole`), longest wire first: the
 * middle of its longest wire, else its first label. Nets are named as the whole design names them, which is how the simulation names them: a
 * sheet's own view can't see what its sheet pins join. Worked out when the design changes, not as the view pans.
 */
function tagSpots(whole: Project, path: string, sheet: Project): Map<string, Vec2> {
  const conn = getConnectivity(whole)
  const wireNet = conn.byUse?.wireNet.get(path) ?? conn.wireNet
  const labelNet = conn.byUse?.labelNet.get(path) ?? conn.labelNet
  const nameOf = new Map(conn.nets.map((n) => [n.id, n.name]))
  const best = new Map<string, { at: Vec2; length: number }>()
  for (const w of sheet.wires) {
    const name = nameOf.get(wireNet.get(w.id) ?? "")
    if (!name) continue
    for (let i = 1; i < w.points.length; i++) {
      const a = w.points[i - 1]
      const b = w.points[i]
      const length = Math.hypot(b.x - a.x, b.y - a.y)
      if (length > (best.get(name)?.length ?? -1)) best.set(name, { at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, length })
    }
  }
  // Longest wire first: where tags would cover each other, the one on the longer wire is kept.
  const spots = new Map([...best].sort(([, a], [, b]) => b.length - a.length).map(([name, b]) => [name, b.at]))
  for (const l of sheet.labels) {
    const name = nameOf.get(labelNet.get(l.id) ?? "")
    if (name && !spots.has(name)) spots.set(name, { x: l.x, y: l.y })
  }
  return spots
}

/**
 * The net a probe's click lands on, named as the whole design names it (as the simulation does): a wire's, a label's or a pin's
 * on the use at `path`. Null for anything else.
 */
export function probeNetName(whole: Project, path: string, hit: { wire: string } | { label: string } | { componentId: string; pin: string }): string | null {
  const conn = getConnectivity(whole)
  const id =
    "wire" in hit
      ? (conn.byUse?.wireNet.get(path) ?? conn.wireNet).get(hit.wire)
      : "label" in hit
        ? (conn.byUse?.labelNet.get(path) ?? conn.labelNet).get(hit.label)
        : conn.pinNet.get(pinKey(hit.componentId, hit.pin))
  return (id && conn.nets.find((n) => n.id === id)?.name) || null
}

/** A tag's size on screen: 11 px monospace, about 6.6 px a character, with its padding and border. */
const TAG_CHAR_PX = 6.6
const TAG_PAD_PX = 10
const TAG_H_PX = 18

/**
 * The operating point's voltages on the schematic, while the Simulation panel is shown: a small tag on each net, drawn in
 * screen space so it reads the same at any zoom. Nothing is drawn for a net the run didn't solve, and a tag that would
 * cover one already placed (the longer wire's goes first) is left out, so tags never stack into an unreadable pile.
 */
export function SimTags({ whole, path, sheet, t }: { whole: Project; path: string; sheet: Project; t: ViewTransform }) {
  const shown = useTabShown("simulate")
  const volts = useSim((s) => s.report?.op?.volts)
  const stale = useSim((s) => s.status !== "idle")
  const spots = useMemo(() => (shown && volts ? tagSpots(whole, path, sheet) : null), [shown, volts, whole, path, sheet])
  if (!spots || !volts) return null
  const placed: { x: number; y: number; w: number }[] = []
  const tags: { name: string; text: string; x: number; y: number }[] = []
  for (const [name, at] of spots) {
    if (!(name in volts)) continue
    const text = si(volts[name], "V")
    const x = at.x * t.scale + t.tx
    const y = -at.y * t.scale + t.ty - 3
    const w = text.length * TAG_CHAR_PX + TAG_PAD_PX
    if (placed.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 && Math.abs(p.y - y) < TAG_H_PX)) continue
    placed.push({ x, y, w })
    tags.push({ name, text, x, y })
  }
  return (
    <>
      {tags.map(({ name, text, x, y }) => (
        <div
          key={name}
          aria-hidden
          className={`mono pointer-events-none absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-[5px] border border-line bg-surface px-1 text-[11px] leading-[16px] text-ink shadow-chip ${stale ? "opacity-70" : ""}`}
          style={{ left: x, top: y }}
        >
          {text}
        </div>
      ))}
    </>
  )
}
