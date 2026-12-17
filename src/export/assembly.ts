import { emptyBox, expandBox, type Box } from "../lib/geometry"
import { naturalCompare } from "../lib/natural"
import { pcbCourtyardRing, pcbPads, pcbShapes, type WorldPad } from "../model/instances"
import { findPart } from "../model/library"
import { inBom, onBoard } from "../model/partFlags"
import { resolvedComponents } from "../model/ruleAreas"
import { flattenPath, shapePolylines } from "../model/shapes"
import { copperLayers } from "../model/stack"
import type { ComponentInstance, CopperLayer, Project, Vec2 } from "../model/types"
import { bomLines, type BomLine } from "./bom"

// What an assembly drawing shows, worked out from the board before anything is drawn (`assemblyPdf.ts` draws it): for each side that has
// parts, the board's outline and cutouts, every part's outline (its fabrication drawing, else its courtyard drawing, else the box of its
// land), its label (its reference, or its line in the bill of materials), and the marks that say which way round it goes: pin 1, a
// diode's cathode, a polarised capacitor's plus. All in mm, as the side is seen: the bottom is mirrored, as a person turning the board
// over sees it. Pure, so the MCP server makes it too.

export type AssemblySide = "top" | "bottom"

/** What a part is labelled with: its reference (R1), or its line in the bill of materials (3) with the lines listed on the page. */
export type AssemblyLabels = "reference" | "bom"

export interface AssemblyPart {
  id: string
  ref: string
  label: string
  /** Its line in the bill of materials (from 1), null for a part not in it. */
  bomLine: number | null
  /** The outline: strokes of the fabrication or courtyard drawing, or the land's box, closed where `closed`. */
  outline: { points: Vec2[]; closed: boolean; fill?: boolean }[]
  /** Which drawing the outline is. */
  source: "fab" | "courtyard" | "box"
  /** The outline's box: where the label goes, in its middle. */
  box: Box
  /** Pin 1, for a part with more than two pads or a connector. */
  pin1?: Vec2
  /** A diode's cathode: a band across the outline beside the cathode's pad. */
  cathode?: [Vec2, Vec2]
  /** Where the plus of a polarised part goes, beyond its positive pad. */
  plus?: Vec2
  /** Not fitted (do not populate): drawn dashed and crossed out. */
  dnp: boolean
}

export interface AssemblyView {
  side: AssemblySide
  /** The board's closed loops (its edge and its cutouts) and any open edge, as polylines. */
  board: { loops: Vec2[][]; open: Vec2[][] }
  /** Everything drawn: the board and the parts. */
  box: Box
  parts: AssemblyPart[]
}

export interface AssemblyDrawing {
  /** A view for each side with parts, the top first; the top alone for a board with none. */
  views: AssemblyView[]
  /** The bill of materials' lines, as `bomCsv` lists them. */
  bom: BomLine[]
}

// A diode's pins by name (the library's are A and K); a polarised capacitor's or a battery's positive pin.
const CATHODE = /^(K|KATHODE|CATHODE|CATH)$/
const ANODE = /^(A|ANODE|AN)$/
const PLUS = /^(\+|POS|PLUS|POSITIVE|VIN\+)$/
const norm = (s: string) => s.trim().toUpperCase()

/** The board's edge as polylines: its outline's paths, or its rectangle with rounded corners. */
function boardEdges(project: Project): { loops: Vec2[][]; open: Vec2[][] } {
  const b = project.board
  if (b.outline?.paths.length) {
    const loops: Vec2[][] = []
    const open: Vec2[][] = []
    for (const p of b.outline.paths) {
      const pts = flattenPath(p, 0.01)
      if (p.closed) loops.push(pts)
      else open.push(pts)
    }
    return { loops, open }
  }
  const r = Math.max(0, Math.min(b.cornerRadius, b.width / 2, b.height / 2))
  const x0 = b.x - b.width / 2
  const x1 = b.x + b.width / 2
  const y0 = b.y - b.height / 2
  const y1 = b.y + b.height / 2
  if (r <= 0) return { loops: [[{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]], open: [] }
  const loop: Vec2[] = []
  const corner = (cx: number, cy: number, from: number) => {
    for (let i = 0; i <= 8; i++) {
      const a = ((from + (i / 8) * 90) * Math.PI) / 180
      loop.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) })
    }
  }
  corner(x1 - r, y0 + r, 270)
  corner(x1 - r, y1 - r, 0)
  corner(x0 + r, y1 - r, 90)
  corner(x0 + r, y0 + r, 180)
  return { loops: [loop], open: [] }
}

const centroid = (pads: WorldPad[]): Vec2 => ({ x: pads.reduce((s, p) => s + p.x, 0) / pads.length, y: pads.reduce((s, p) => s + p.y, 0) / pads.length })

/** The pads of a part whose pin's name matches. */
function padsNamed(c: ComponentInstance, pads: WorldPad[], name: RegExp): WorldPad[] {
  const part = findPart(c.partId)
  const pins = new Set((part?.pins ?? []).filter((p) => name.test(norm(p.name))).map((p) => p.number))
  return pads.filter((p) => p.pin !== null && pins.has(p.pin))
}

/** The ends of the stretch of a set of points along a direction through `at`, measured from `at`. */
function extent(points: Vec2[], at: Vec2, dir: Vec2): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (const p of points) {
    const t = (p.x - at.x) * dir.x + (p.y - at.y) * dir.y
    lo = Math.min(lo, t)
    hi = Math.max(hi, t)
  }
  return [lo, hi]
}

/** Pin 1 of a part with more than two pads, or of a connector of two or more: pad 1, else A1. A part of one pad (a test point) goes any way round. */
function pinOne(c: ComponentInstance, pads: WorldPad[]): Vec2 | undefined {
  const numbered = pads.filter((p) => p.padNumber)
  const part = findPart(c.partId)
  const distinct = new Set(numbered.map((p) => p.padNumber))
  if (distinct.size < 2 || (distinct.size < 3 && part?.category !== "Connectors")) return undefined
  const first = numbered.find((p) => p.padNumber === "1") ?? numbered.find((p) => p.padNumber === "A1")
  if (first) return { x: first.x, y: first.y }
  return undefined
}

function partOf(c: ComponentInstance, side: CopperLayer, count: number): Omit<AssemblyPart, "label" | "bomLine"> | null {
  const fab = side === "top" ? "F.Fab" : "B.Fab"
  const crtyd = side === "top" ? "F.CrtYd" : "B.CrtYd"
  const shapes = pcbShapes(c, count)
  const drawn = (layer: string) =>
    shapes
      .filter((s) => s.layer === layer)
      .flatMap((s) => shapePolylines(s, 0.01).map((points) => ({ points, closed: points.length > 2 && points[0].x === points[points.length - 1].x && points[0].y === points[points.length - 1].y, ...(s.fill ? { fill: true } : {}) })))
      .filter((l) => l.points.length > 1)
  let outline = drawn(fab)
  let source: AssemblyPart["source"] = "fab"
  if (!outline.length) {
    outline = drawn(crtyd)
    source = "courtyard"
  }
  if (!outline.length) {
    const ring = pcbCourtyardRing(c)
    if (!ring) return null
    outline = [{ points: [...ring, ring[0]], closed: true }]
    source = "box"
  }
  const box = emptyBox()
  for (const l of outline) for (const p of l.points) expandBox(box, p)
  const all = outline.flatMap((l) => l.points)
  const pads = pcbPads(c, count)
  const out: Omit<AssemblyPart, "label" | "bomLine"> = { id: c.id, ref: c.ref, outline, source, box, dnp: !!c.flags?.dnp }
  // A diode's cathode: a band across the outline between the cathode's pads and the outline's end beyond them, clear of the label in the middle.
  const k = padsNamed(c, pads, CATHODE)
  const a = padsNamed(c, pads, ANODE)
  const plus = padsNamed(c, pads, PLUS)
  if (k.length && a.length && k.length + a.length === pads.filter((p) => p.pin).length) {
    const kc = centroid(k)
    const ac = centroid(a)
    const len = Math.hypot(kc.x - ac.x, kc.y - ac.y)
    if (len > 1e-6) {
      const u = { x: (kc.x - ac.x) / len, y: (kc.y - ac.y) / len }
      const n = { x: -u.y, y: u.x }
      const [, end] = extent(all, kc, u)
      const along = end > 0.05 ? end / 2 : -Math.min(len * 0.25, 0.4)
      const at = { x: kc.x + u.x * along, y: kc.y + u.y * along }
      const [lo, hi] = extent(all, at, n)
      out.cathode = [
        { x: at.x + n.x * lo, y: at.y + n.y * lo },
        { x: at.x + n.x * hi, y: at.y + n.y * hi },
      ]
    }
  } else if (plus.length && pads.length >= 2) {
    // A polarised capacitor or a battery: a plus beyond the positive pad, along the line from the other pads, halfway to the outline's
    // edge. Always inside the outline: just outside a small part, it lands on the part next to it and reads as that one's.
    const pc = centroid(plus)
    const rest = pads.filter((p) => !plus.includes(p))
    const oc = rest.length ? centroid(rest) : { x: c.pcb.x, y: c.pcb.y }
    const len = Math.hypot(pc.x - oc.x, pc.y - oc.y)
    if (len > 1e-6) {
      const u = { x: (pc.x - oc.x) / len, y: (pc.y - oc.y) / len }
      const [, hi] = extent(all, pc, u)
      const d = Math.max(hi, 0) / 2
      out.plus = { x: pc.x + u.x * d, y: pc.y + u.y * d }
    }
  }
  if (!out.cathode && !out.plus) {
    const one = pinOne(c, pads)
    if (one) out.pin1 = one
  }
  return out
}

/** The bottom seen from below: left and right swap. */
const mirrorX = (p: Vec2): Vec2 => ({ x: -p.x, y: p.y })
const mirrorBox = (b: Box): Box => ({ minX: -b.maxX, maxX: -b.minX, minY: b.minY, maxY: b.maxY })

function seenFrom<T extends Omit<AssemblyPart, "label" | "bomLine">>(p: T, side: AssemblySide): T {
  if (side === "top") return p
  return {
    ...p,
    outline: p.outline.map((l) => ({ ...l, points: l.points.map(mirrorX) })),
    box: mirrorBox(p.box),
    ...(p.pin1 ? { pin1: mirrorX(p.pin1) } : {}),
    ...(p.cathode ? { cathode: [mirrorX(p.cathode[0]), mirrorX(p.cathode[1])] as [Vec2, Vec2] } : {}),
    ...(p.plus ? { plus: mirrorX(p.plus) } : {}),
  }
}

/** The assembly drawing of a board: a view of each side that has parts, labelled by reference or by BOM line. */
export function assemblyDrawing(project: Project, labels: AssemblyLabels = "reference"): AssemblyDrawing {
  const count = copperLayers(project.board).length
  const bom = bomLines(project)
  const lineOf = new Map<string, number>()
  bom.forEach((l, i) => l.refs.forEach((r) => lineOf.set(r, i + 1)))
  const placed = resolvedComponents(project).filter((c) => c.pcb.placed && onBoard(c))
  const edges = boardEdges(project)
  const views: AssemblyView[] = []
  for (const side of ["top", "bottom"] as const) {
    const parts: AssemblyPart[] = []
    for (const c of placed) {
      if (c.pcb.side !== side) continue
      const p = partOf(c, side, count)
      if (!p) continue
      const line = inBom(c) ? (lineOf.get(c.ref) ?? null) : null
      parts.push({ ...seenFrom(p, side), label: labels === "bom" && line !== null ? String(line) : c.ref, bomLine: line })
    }
    if (!parts.length && (side === "bottom" || placed.some((c) => c.pcb.side === "bottom"))) continue
    parts.sort((a, b) => naturalCompare(a.ref, b.ref))
    const board = side === "top" ? edges : { loops: edges.loops.map((l) => l.map(mirrorX)), open: edges.open.map((l) => l.map(mirrorX)) }
    const box = emptyBox()
    for (const l of [...board.loops, ...board.open]) for (const p of l) expandBox(box, p)
    for (const p of parts) {
      expandBox(box, { x: p.box.minX, y: p.box.minY })
      expandBox(box, { x: p.box.maxX, y: p.box.maxY })
      if (p.plus) expandBox(box, p.plus)
    }
    views.push({ side, board, box, parts })
  }
  return { views, bom }
}
