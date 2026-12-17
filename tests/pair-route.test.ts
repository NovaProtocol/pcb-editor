import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { getConnectivity } from "../src/model/connectivityCache"
import { analyzePcbOnce, type PcbAnalysis } from "../src/model/pcb"
import { pairEnd, pairSkew, startPair, type PairRouting } from "../src/editor/pcb/pairRouting"
import { createProject } from "../src/model/ops"
import type { CopperItem } from "../src/model/pcb"
import { applyShove, startStage, ShoveWorld, type RouteMode } from "../src/model/shove"
import { pairHead, type PairSpec } from "../src/model/shove/pair"
import type { Project, Trace, Vec2, Via } from "../src/model/types"

// #436: a differential pair routed together on push and shove: the two traces are the route's copper, each on its net, side by side at the pitch;
// they go where drawn (ignore), push what is in the way as one (push), or stop short of it together (walk around).

const P = (x: number, y: number): Vec2 => ({ x, y })
const tr = (id: string, points: [number, number][]): Trace => ({ id, layer: "top", width: 0.25, points: points.map(([x, y]) => P(x, y)) })
const via = (id: string, x: number, y: number): Via => ({ id, x, y, diameter: 0.6, drill: 0.3 })
const board = (traces: Trace[], vias: Via[] = []): Project => ({ ...createProject("pair"), traces, vias })

/** A world where each track and via is on the net its id starts with (`b1` on B). */
function worldOf(p: Project, pads: CopperItem[]): ShoveWorld {
  const net = (id: string) => id[0].toUpperCase()
  return new ShoveWorld({ project: p, items: pads, traceNet: new Map(p.traces.map((t) => [t.id, net(t.id)])), viaNet: new Map(p.vias.map((v) => [v.id, net(v.id)])), netName: (id) => id })
}

const padItem = (id: string, x: number, y: number, net: string): CopperItem => ({
  kind: "pad",
  id,
  pad: { componentId: id, pin: "1", padNumber: "1", shape: "rect", x, y, width: 0.4, height: 0.4, layers: ["top"] },
  netId: net,
  layers: ["top"],
  box: { minX: x - 0.2, minY: y - 0.2, maxX: x + 0.2, maxY: y + 0.2 },
})

// The pair leaves two pads 1 mm apart, square to the route, toward +x: 0.2 mm traces 0.15 mm apart.
const start = { p: P(10, 9.5), n: P(10, 10.5) }
const pads = [padItem("pp", 10, 9.5, "P"), padItem("pn", 10, 10.5, "N")]
const spec: PairSpec = { layer: "top", width: 0.2, gap: 0.15, p: "P", n: "N", center: [P(10, 10)], start }

function head(p: Project, to: Vec2, mode: RouteMode) {
  const world = worldOf(p, pads)
  const stage = startStage(world, spec.center[0], "P", "top")
  stage.routeAnchors = [start.p, start.n]
  return pairHead(stage, spec, to, mode, false)
}

/** The distance from a point to a segment. */
function segDist(q: Vec2, a: Vec2, b: Vec2): number {
  const l = (b.x - a.x) ** 2 + (b.y - a.y) ** 2
  const t = l ? Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / l)) : 0
  return Math.hypot(q.x - a.x - t * (b.x - a.x), q.y - a.y - t * (b.y - a.y))
}

/** The distance between two parallel segments' lines. */
const across = (a: Vec2, b: Vec2, c: Vec2) => Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y)

describe("a pair's piece on push and shove", () => {
  it("runs both traces from their pads, the pitch apart, where nothing is in the way", () => {
    for (const mode of ["ignore", "walk", "push"] as const) {
      const h = head(board([]), P(20, 13), mode)
      expect(h.reached, mode).toBe(true)
      expect(h.pair.p[0]).toEqual(start.p)
      expect(h.pair.n[0]).toEqual(start.n)
      // After the jogs, each segment of one trace is parallel to the other's and 0.35 mm (the pitch) from it.
      const run = (pts: Vec2[]) => pts.slice(pts.length - 3)
      const [p, n] = [run(h.pair.p), run(h.pair.n)]
      for (let i = 0; i + 1 < p.length; i++) {
        expect(across(p[i], p[i + 1], n[i]), mode).toBeCloseTo(0.35, 3)
        expect(across(p[i], p[i + 1], n[i + 1]), mode).toBeCloseTo(0.35, 3)
      }
      expect(h.clashes).toEqual([])
    }
  })

  it("keeps the traces at least the pitch apart on 45° runs, their corners rounded to 0.1 µm (the checks hold them to the gap)", () => {
    for (const to of [P(17.3, 16.1), P(23.7, 4.9), P(19.91, 13.37), P(31.3, 2.71)]) {
      const h = head(board([]), to, "ignore")
      const [p, n] = [h.pair.p, h.pair.n]
      // Each corner of one trace from each segment of the other: never under the pitch, past the rounding.
      let least = Infinity
      for (const q of p) for (let i = 0; i + 1 < n.length; i++) least = Math.min(least, segDist(q, n[i], n[i + 1]))
      for (const q of n) for (let i = 0; i + 1 < p.length; i++) least = Math.min(least, segDist(q, p[i], p[i + 1]))
      expect(least, `to ${to.x}, ${to.y}`).toBeGreaterThanOrEqual(0.35)
    }
  })

  it("pushes another net's track it crosses round the end of both traces", () => {
    // A track of B across the pair's way, wrapped round the head as one route's push does.
    const p = board([tr("b1", [[15, 5], [15, 15]])])
    const h = head(p, P(18, 10), "push")
    expect(h.reached).toBe(true)
    const moved = applyShove(p, h.state).traces.find((t) => t.id === "b1")!
    expect(moved.points[0]).toEqual(P(15, 5))
    expect(moved.points[moved.points.length - 1]).toEqual(P(15, 15))
    // Past the end of the outer trace (the pitch's half and a width out) and the clearance.
    expect(Math.max(...moved.points.map((q) => q.x))).toBeGreaterThan(18 + 0.2)
    // ignore mode leaves it and says what the pair comes too near
    const shown = head(p, P(18, 10), "ignore")
    expect(shown.clashes.map((c) => c.owner)).toEqual(["t:b1"])
  })

  it("stops short, together, of what it may not push", () => {
    // Walking round, a via in the way stops the pair before it.
    const p = board([], [via("b1", 15, 10)])
    const h = head(p, P(20, 10), "walk")
    expect(h.reached).toBe(false)
    const end = h.path[h.path.length - 1]
    expect(end.x).toBeLessThan(15 - 0.3)
    expect(end.x).toBeGreaterThan(12)
    expect(h.pair.p.length).toBeGreaterThan(1)
    expect(h.pair.n.length).toBeGreaterThan(1)
  })

  it("does not land on end pads the other way round: the traces would cross", () => {
    const world = worldOf(board([]), pads)
    const stage = startStage(world, spec.center[0], "P", "top")
    const swapped = pairHead(stage, spec, P(20, 10), "ignore", false, { p: P(20.5, 10.5), n: P(20.5, 9.5) })
    expect(swapped.crossed).toBe(true)
    const right = pairHead(stage, spec, P(20, 10), "ignore", false, { p: P(20.5, 9.5), n: P(20.5, 10.5) })
    expect(right.crossed).toBeUndefined()
    expect(right.pair.p[right.pair.p.length - 1]).toEqual(P(20.5, 9.5))
  })
})

describe("starting and ending a pair in the route tool", () => {
  /** USB_DP on R1.1 and R3.1, USB_DM on R2.1 and R4.1: R1 and R2 a millimetre apart at x 0, R3 and R4 at x 10. */
  function usb(): Project {
    let p = createProject("usb")
    const at = [[0, 0], [0, 1], [10, 0], [10, 1]]
    for (const [x, y] of at) p = runTool(p, "add_component", { part_id: "resistor", x: x * 10, y: y * 10 }).project
    p = runTool(p, "connect", { pins: ["R1.1", "R3.1"], net_name: "USB_DP" }).project
    p = runTool(p, "connect", { pins: ["R2.1", "R4.1"], net_name: "USB_DM" }).project
    return { ...p, components: p.components.map((c, i) => ({ ...c, pcb: { ...c.pcb, x: at[i][0], y: at[i][1], placed: true } })) }
  }
  const padOf = (p: Project, a: PcbAnalysis, ref: string): Vec2 => {
    const id = p.components.find((c) => c.ref === ref)!.id
    const it = a.items.find((x) => x.kind === "pad" && x.pad.componentId === id && x.pad.padNumber === "1")!
    return it.kind === "pad" ? { x: it.pad.x, y: it.pad.y } : P(0, 0)
  }

  it("starts on a pad of a pair's net beside the other net's pad, and ends between the two nets' pads", () => {
    const p = usb()
    const conn = getConnectivity(p)
    const a = analyzePcbOnce(p, conn)
    const id = (name: string) => conn.nets.find((n) => n.name === name)!.id
    const started = startPair(p, conn, a, id("USB_DM"), padOf(p, a, "R2"), "top")
    expect(started && "pair" in started).toBe(true)
    const pr = (started as { pair: PairRouting }).pair
    expect([pr.name, pr.pName, pr.nName, pr.own]).toEqual(["USB", "USB_DP", "USB_DM", "n"])
    expect(pr.start).toEqual({ p: padOf(p, a, "R1"), n: padOf(p, a, "R2") })
    expect(pr.before).toEqual({ p: 0, n: 0 })
    // On R4's pad (the other net's pad R3 beside it), the pair ends between them.
    const end = pairEnd(pr, id("USB_DM"), padOf(p, a, "R4"))!
    expect(end.end).toEqual({ p: padOf(p, a, "R3"), n: padOf(p, a, "R4") })
    expect(end.at).toEqual({ x: (end.end.p.x + end.end.n.x) / 2, y: (end.end.p.y + end.end.n.y) / 2 })
    // Not on the pads it started on, nor on copper of another net.
    expect(pairEnd(pr, id("USB_DM"), pr.start.n)).toBeNull()
    expect(pairEnd(pr, null, padOf(p, a, "R4"))).toBeNull()
    // The skew: each trace's length on top of its net's.
    expect(pairSkew(pr, { p: [P(0, 0), P(3, 0)], n: [P(0, 1), P(3.5, 1)] })).toEqual({ p: 3, n: 3.5, skew: 0.5 })
  })

  it("routes a net on its own, saying why, where the other net has no copper beside it", () => {
    const p = usb()
    const conn = getConnectivity(p)
    const a = analyzePcbOnce(p, conn)
    const far = { ...p, components: p.components.map((c) => (c.ref === "R2" ? { ...c, pcb: { ...c.pcb, y: 8 } } : c)) }
    const fa = analyzePcbOnce(far, getConnectivity(far))
    const dp = conn.nets.find((n) => n.name === "USB_DP")!.id
    const said = startPair(far, getConnectivity(far), fa, dp, padOf(far, fa, "R1"), "top")
    expect(said && "note" in said && said.note).toMatch(/USB_DM has no copper beside this/)
    // A net in no pair starts no pair.
    const gnd = runTool(p, "connect", { pins: ["R1.2"], net_name: "SENSE" }).project
    const gc = getConnectivity(gnd)
    expect(startPair(gnd, gc, analyzePcbOnce(gnd, gc), gc.nets.find((n) => n.name === "SENSE")!.id, P(0, 0), "top")).toBeNull()
    expect(a.items.length).toBeGreaterThan(0)
  })

  it("starts beside the other net's contact nearer the pointer, of two as near (a USB-C receptacle's D- either side of its D+)", () => {
    let p = createProject("usb-c")
    p = runTool(p, "add_component", { part_id: "usb_c", x: 50, y: 50 }).project
    p = runTool(p, "connect", { pins: ["J1.A6", "J1.B6"], net_name: "USB_DP" }).project
    p = runTool(p, "connect", { pins: ["J1.A7", "J1.B7"], net_name: "USB_DM" }).project
    p = { ...p, components: p.components.map((c) => (c.ref === "J1" ? { ...c, pcb: { ...c.pcb, x: 0, y: 0, rot: 270, placed: true } } : c)) }
    const conn = getConnectivity(p)
    const a = analyzePcbOnce(p, conn)
    const pad = (n: string) => {
      const it = a.items.find((x) => x.kind === "pad" && x.pad.padNumber === n)!
      return it.kind === "pad" ? P(it.pad.x, it.pad.y) : P(0, 0)
    }
    const dp = conn.nets.find((n) => n.name === "USB_DP")!.id
    // A6 sits between B7 and A7, half a millimetre from each.
    const a6 = pad("A6")
    const toward = (q: Vec2) => P(a6.x + (q.x - a6.x) * 0.2, a6.y + (q.y - a6.y) * 0.2)
    const start = (pointer: Vec2) => (startPair(p, conn, a, dp, a6, "top", pointer) as { pair: PairRouting }).pair.start.n
    expect(start(toward(pad("A7")))).toEqual(pad("A7"))
    expect(start(toward(pad("B7")))).toEqual(pad("B7"))
  })

  it("of two contacts as near, starts and ends with the pair the way round its other pads are, so the traces need not cross", () => {
    // J1 a USB-C receptacle, J2 a micro-USB one 30 mm to its right, as the browser fixture has them.
    let p = createProject("usb-c to micro")
    p = runTool(p, "add_component", { part_id: "usb_c", x: 50, y: 50 }).project
    p = runTool(p, "add_component", { part_id: "micro_usb", x: 150, y: 50 }).project
    p = runTool(p, "connect", { pins: ["J1.A6", "J1.B6", "J2.3"], net_name: "USB_DP" }).project
    p = runTool(p, "connect", { pins: ["J1.A7", "J1.B7", "J2.2"], net_name: "USB_DM" }).project
    const place = { J1: { x: -15, y: 0, rot: 270 }, J2: { x: 15, y: 3, rot: 90 } } as const
    p = { ...p, components: p.components.map((c) => (c.ref in place ? { ...c, pcb: { ...c.pcb, ...place[c.ref as keyof typeof place], placed: true } } : c)) }
    const conn = getConnectivity(p)
    const a = analyzePcbOnce(p, conn)
    const pad = (ref: string, n: string) => {
      const id = p.components.find((c) => c.ref === ref)!.id
      const it = a.items.find((x) => x.kind === "pad" && x.pad.componentId === id && x.pad.padNumber === n)!
      return it.kind === "pad" ? P(it.pad.x, it.pad.y) : P(0, 0)
    }
    const dp = conn.nets.find((n) => n.name === "USB_DP")!.id
    const [a6, a7, b7] = [pad("J1", "A6"), pad("J1", "A7"), pad("J1", "B7")]
    // J2's D+ is on the same side of its D- as A6 is of A7: whichever half of A6 is clicked, the pair starts beside A7.
    const sameSide = Math.sign(pad("J2", "3").y - pad("J2", "2").y) === Math.sign(a6.y - a7.y)
    const other = sameSide ? a7 : b7
    for (const pointer of [a6, P(a6.x, a6.y + (a7.y - a6.y) * 0.2), P(a6.x, a6.y + (b7.y - a6.y) * 0.2)]) {
      expect((startPair(p, conn, a, dp, a6, "top", pointer) as { pair: PairRouting }).pair.start.n).toEqual(other)
    }
    // From J2 back to J1, it ends beside the contact that has it the way round it started.
    const back = (startPair(p, conn, a, dp, pad("J2", "3"), "top") as { pair: PairRouting }).pair
    for (const pointer of [a6, P(a6.x, a6.y + (a7.y - a6.y) * 0.2), P(a6.x, a6.y + (b7.y - a6.y) * 0.2)]) expect(pairEnd(back, dp, a6, pointer)!.end.n).toEqual(other)
  })
})
