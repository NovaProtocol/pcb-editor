import { describe, expect, it } from "vitest"
import { computeConnectivity } from "../src/model/connectivity"
import { EXTENSION_NAMES, importKicadBoard } from "../src/model/kicad/board"
import { analyzePcb } from "../src/model/pcb"
import type { ZoneFill } from "../src/model/pour"
import type { Project, Vec2 } from "../src/model/types"
import { board, footprint, pad } from "./kicad-board-fixtures"

// A track of another net that crosses a pour's fill with both of its ends outside it is a short. The editor's own fill steps back from every
// track after an edit, so this shows only with a fill older than the copper: a KiCad board's stored fill, or the fill kept while something is dragged.

const imp = (text: string): Project => {
  const r = importKicadBoard(text, { built: new Set(Object.keys(EXTENSION_NAMES)) })
  if (r.status !== "imported") throw new Error(`refused: ${r.message}`)
  return r.project
}
/** The same project as if drawn here: nothing marks an import, and a track's net is what it touches. */
const drawnHere = (p: Project): Project => ({ ...p, kicad: undefined, netNames: undefined, properties: undefined, traces: p.traces.map(({ net: _, ...t }) => t) })
const analysis = (p: Project, fills: ZoneFill[]) => analyzePcb(p, computeConnectivity(p), { fills })
const messages = (p: Project, fills: ZoneFill[], kind: string) => analysis(p, fills).violations.filter((v) => v.kind === kind).map((v) => v.message)
/** The nets of each short, in name order. */
const shorts = (p: Project, fills: ZoneFill[]) => messages(p, fills, "short").map((m) => m.replace(/^Short between /, "").split(", ").sort().join(", "))

const net = (n: number, name: string) => `(net ${n} "${name}")`
const NETS = ['(net 0 "")', net(1, "VIN"), net(2, "SIG")]
const OUTLINE = '(gr_rect (start 0 0) (end 40 20) (stroke (width 0.1) (type default)) (fill none) (layer "Edge.Cuts"))'
const part = (ref: string, at: string, n: number, name: string) => footprint({ ref, at, pads: [pad({ number: "1", at: "0 0", net: net(n, name) })] })
const seg = (a: string, b: string, n: number) => `(segment (start ${a}) (end ${b}) (width 0.2) (layer "F.Cu") (net ${n}))`

/** A ring as KiCad's coordinates write it (y down); the import turns y up. */
const ring = (pts: [number, number][]): Vec2[] => pts.map(([x, y]) => ({ x, y: -y }))
/** A VIN fill on top: a strip from x 4 to 16 and y 4 to 6, round VIN's two pads, with a notch from below at x 9.6 to 10.4 up to y 5.5 when asked. */
const strip = (vin: string, notch = false): ZoneFill => ({
  zoneId: "z1",
  netId: vin,
  netName: "VIN",
  layer: "top",
  polygons: [[ring(notch ? [[4, 4], [9.6, 4], [9.6, 5.5], [10.4, 5.5], [10.4, 4], [16, 4], [16, 6], [4, 6]] : [[4, 4], [16, 4], [16, 6], [4, 6]])]],
})

/** Two VIN pads in the strip, and two SIG pads above and below it joined by a track from (10, 1) to `end`. */
const crossing = (end: string) => imp(board({ nets: NETS, body: [part("R1", "5 5", 1, "VIN"), part("R2", "15 5", 1, "VIN"), part("R3", "10 1", 2, "SIG"), part("R4", "10 9", 2, "SIG"), seg("10 1", end, 2)], outline: OUTLINE }))
const vinOf = (p: Project) => computeConnectivity(p).nets.find((n) => n.name === "VIN")!.id

describe("a track of another net across a fill", () => {
  const p = crossing("10 9")
  it("is a short when both of its ends are outside the fill, as when one is inside it", () => {
    expect(shorts(p, [strip(vinOf(p))])).toEqual(["SIG, VIN"])
    const end = crossing("10 5.2")
    expect(shorts(end, [strip(vinOf(end))])).toEqual(["SIG, VIN"])
  })
  it("on a project drawn here too, where the track's net is what it touches", () => {
    const here = drawnHere(p)
    expect(here.traces.every((t) => !t.net)).toBe(true)
    expect(shorts(here, [strip(vinOf(here))])).toEqual(["SIG, VIN"])
  })
  it("but not when the fill stepped back from it, as the editor's own fill does", () => {
    const end = crossing("10 5.2")
    expect(shorts(end, [strip(vinOf(end), true)])).toEqual([])
    expect(shorts(drawnHere(end), [strip(vinOf(end), true)])).toEqual([])
  })
})

describe("a track of the fill's own net across it", () => {
  // A VIN pad in the strip, and two VIN pads above and below it joined by a track across it with both ends outside.
  const p = imp(board({ nets: NETS, body: [part("R1", "5 5", 1, "VIN"), part("R5", "10 1", 1, "VIN"), part("R6", "10 9", 1, "VIN"), seg("10 1", "10 9", 1)], outline: OUTLINE }))
  it("still joins it only by its ends, as KiCad does: one connection to make", () => {
    expect(shorts(p, [strip(vinOf(p))])).toEqual([])
    expect(messages(p, [strip(vinOf(p))], "unrouted")).toEqual(["Unrouted connection on VIN"])
  })
})
