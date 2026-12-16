import { describe, expect, it } from "vitest"
import { pointSegmentDistance, segmentSegmentDistance } from "../src/lib/geometry"
import { getConnectivity } from "../src/model/connectivityCache"
import { moveVias } from "../src/model/layerOps"
import { addTrace, createProject } from "../src/model/ops"
import { analyzePcbOnce, type CopperItem } from "../src/model/pcb"
import { applyShove, dragPush, placeVia, routeHead, shoveWorldOf, startStage, ShoveWorld, type RouteMode, type RouteSpec } from "../src/model/shove"
import { dragSegment, planSegmentDrag } from "../src/model/traceDrag"
import type { CopperLayer, Project, Trace, Vec2, Via, Zone } from "../src/model/types"
import { routeSolid } from "../src/model/shove/world"
import { keepoutViolations } from "../src/model/zoneChecks"
import { importKicadBoard } from "../src/model/kicad/board"
import { hasCourtyard } from "../src/model/instances"
import { withPartZones } from "../src/model/partZones"
import { built } from "./built"
import { board as kicadBoard, footprint, pad } from "./kicad-board-fixtures"

// Push and shove routing: the route being drawn pushes other nets' tracks and vias aside, each keeping its clearance; what cannot move (a pad,
// locked copper) is gone round or stops it; walk-around mode pushes nothing.

const P = (x: number, y: number): Vec2 => ({ x, y })
const tr = (id: string, points: [number, number][], extra: Partial<Trace> = {}): Trace => ({ id, layer: "top", width: 0.25, points: points.map(([x, y]) => P(x, y)), ...extra })
const via = (id: string, x: number, y: number, extra: Partial<Via> = {}): Via => ({ id, x, y, diameter: 0.6, drill: 0.3, ...extra })
const board = (traces: Trace[], vias: Via[] = []): Project => ({ ...createProject("shove"), traces, vias })

/** A world where each track and via is on the net its id starts with (`b1` on B). */
function worldOf(p: Project, pads: CopperItem[] = []): ShoveWorld {
  const net = (id: string) => id[0].toUpperCase()
  return new ShoveWorld({
    project: p,
    items: pads,
    traceNet: new Map(p.traces.map((t) => [t.id, net(t.id)])),
    viaNet: new Map(p.vias.map((v) => [v.id, net(v.id)])),
    netName: (id) => id,
  })
}

const padItem = (id: string, x: number, y: number, net: string | null, size = 1): CopperItem => ({
  kind: "pad",
  id,
  pad: { componentId: "c", pin: "1", padNumber: "1", shape: "rect", x, y, width: size, height: size, layers: ["top"] },
  netId: net,
  layers: ["top"],
  box: { minX: x - size / 2, minY: y - size / 2, maxX: x + size / 2, maxY: y + size / 2 },
})

function route(p: Project, from: Vec2, to: Vec2, mode: RouteMode = "push", pads: CopperItem[] = [], width = 0.25) {
  const world = worldOf(p, pads)
  const spec: RouteSpec = { layer: "top", width, net: "A", points: [from] }
  const head = routeHead(startStage(world, from, "A", "top"), spec, to, mode, false)
  return { head, project: applyShove(p, head.state), spec }
}

const pts = (p: Project, id: string) => p.traces.find((t) => t.id === id)?.points.map((q) => [q.x, q.y])

/** The least gap between the route and the board's other-net copper (tracks and vias). */
function gap(p: Project, path: Vec2[], width = 0.25): number {
  let least = Infinity
  for (let i = 0; i + 1 < path.length; i++) {
    for (const t of p.traces) {
      if (t.id.startsWith("a")) continue
      for (let k = 0; k + 1 < t.points.length; k++) least = Math.min(least, segmentSegmentDistance(path[i], path[i + 1], t.points[k], t.points[k + 1]) - width / 2 - t.width / 2)
    }
    for (const v of p.vias) if (!v.id.startsWith("a")) least = Math.min(least, pointSegmentDistance(v, path[i], path[i + 1]) - width / 2 - v.diameter / 2)
  }
  return least
}

/** The least gap between copper of different nets on the board (tracks and vias), but the route's. */
function boardGap(p: Project): number {
  let least = Infinity
  const segs = p.traces.flatMap((t) => t.points.slice(1).map((q, k) => ({ id: t.id, a: t.points[k], b: q, w: t.width })))
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      if (segs[i].id[0] === segs[j].id[0]) continue
      least = Math.min(least, segmentSegmentDistance(segs[i].a, segs[i].b, segs[j].a, segs[j].b) - segs[i].w / 2 - segs[j].w / 2)
    }
    for (const v of p.vias) if (v.id[0] !== segs[i].id[0]) least = Math.min(least, pointSegmentDistance(v, segs[i].a, segs[i].b) - segs[i].w / 2 - v.diameter / 2)
  }
  return least
}

describe("push mode", () => {
  it("pushes a track running alongside out to its clearance, with 45° jogs either side", () => {
    const p = board([tr("b1", [[-10, 0], [10, 0]])])
    const { head, project } = route(p, P(-5, 0.3), P(5, 0.3))
    expect(head.reached).toBe(true)
    expect(head.path).toEqual([P(-5, 0.3), P(5, 0.3)])
    const b = pts(project, "b1")!
    expect(b[0]).toEqual([-10, 0])
    expect(b[b.length - 1]).toEqual([10, 0])
    expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
    // Pushed down, not round the top.
    expect(Math.min(...b.map((q) => q[1]))).toBeLessThan(-0.14)
    expect(Math.max(...b.map((q) => q[1]))).toBeLessThanOrEqual(0)
    // Only 0°, 45° and 90° segments.
    for (let i = 0; i + 1 < b.length; i++) {
      const dx = Math.abs(b[i + 1][0] - b[i][0])
      const dy = Math.abs(b[i + 1][1] - b[i][1])
      expect(dx < 1e-3 || dy < 1e-3 || Math.abs(dx - dy) < 1e-3).toBe(true)
    }
  })

  it("cuts the corners of a track pushed round the route's end at 45°, as the optimizer of KiCad's router does", () => {
    // The route comes down from a pad above the track and stops below it: the track goes round the route's end, its shoulders cut.
    const p = board([tr("b1", [[-10, 0], [10, 0]])])
    const { head, project } = route(p, P(0, 2), P(0, -1.5), "push", [padItem("pa", 0, 2, "A", 0.6)])
    expect(head.reached).toBe(true)
    const b = project.traces.find((t) => t.id === "b1")!.points
    expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
    expect(Math.min(...b.map((q) => q.y))).toBeLessThan(-1.5)
    for (let i = 1; i + 1 < b.length; i++) {
      const u = { x: b[i].x - b[i - 1].x, y: b[i].y - b[i - 1].y }
      const v = { x: b[i + 1].x - b[i].x, y: b[i + 1].y - b[i].y }
      const turn = Math.acos((u.x * v.x + u.y * v.y) / Math.hypot(u.x, u.y) / Math.hypot(v.x, v.y))
      // Every corner a 45° one: none square, none sharper.
      expect(turn).toBeLessThan(Math.PI / 4 + 1e-3)
    }
  })

  it("wraps a track the route crosses round the route's end, never back over its start", () => {
    const p = board([tr("b1", [[0, -10], [0, 10]])])
    const { head, project } = route(p, P(-5, 2), P(5, 2))
    expect(head.reached).toBe(true)
    const b = pts(project, "b1")!
    expect(b[0]).toEqual([0, -10])
    expect(b[b.length - 1]).toEqual([0, 10])
    expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
    expect(Math.max(...b.map((q) => q[0]))).toBeGreaterThan(5)
    expect(Math.min(...b.map((q) => q[0]))).toBeGreaterThanOrEqual(0)
  })

  it("pushes a via straight away, and the track on it comes along", () => {
    const p = board([tr("b1", [[0, 0.2], [0, 5]])], [via("b2", 0, 0.2)])
    const { head, project } = route(p, P(-5, 0), P(5, 0))
    expect(head.reached).toBe(true)
    const v = project.vias[0]
    expect(v.x).toBeCloseTo(0, 3)
    expect(v.y).toBeGreaterThanOrEqual(0.625 - 1e-4)
    expect(v.y).toBeLessThan(0.7)
    const b = pts(project, "b1")!
    expect(b[0]).toEqual([v.x, v.y])
    expect(b[b.length - 1]).toEqual([0, 5])
    expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
  })

  it("pushes on what the pushed track comes too near", () => {
    const p = board([tr("b1", [[-10, 0], [10, 0]]), tr("c1", [[-10, -0.5], [10, -0.5]])])
    const { head, project } = route(p, P(-5, 0.3), P(5, 0.3))
    expect(head.reached).toBe(true)
    expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
    expect(boardGap(project)).toBeGreaterThanOrEqual(0.2 - 1e-6)
    expect(Math.min(...pts(project, "c1")!.map((q) => q[1]))).toBeLessThan(-0.55)
  })

  it("never moves locked copper: the route stops short of it", () => {
    // Across the whole board, so there is no way round its ends.
    const p = board([tr("b1", [[-30, 0], [30, 0]], { locked: true })])
    const { head, project } = route(p, P(-5, 2), P(-5, -2))
    expect(head.reached).toBe(false)
    expect(pts(project, "b1")).toEqual([[-30, 0], [30, 0]])
    expect(head.path.length).toBe(2)
    expect(head.path[1].y).toBeGreaterThanOrEqual(0.45 - 1e-3)
  })

  it("goes round a pad of another net and pushes the track beyond it", () => {
    const pad = padItem("pad:x", 0, 0, "X", 1)
    const p = board([tr("b1", [[-10, 1.2], [10, 1.2]])])
    const { head, project } = route(p, P(-5, 0.7), P(5, 0.7), "push", [pad])
    expect(head.reached).toBe(true)
    // The route bends over the pad...
    expect(Math.max(...head.path.map((q) => q.y))).toBeGreaterThanOrEqual(0.5 + 0.325)
    // ...and the track over it is pushed up, clear of the route.
    expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
  })

  it("stops short where the pushed track would have to cross a pad", () => {
    const pad = padItem("pad:x", 0, -1, "X", 1.5)
    const p = board([tr("b1", [[-10, 0], [10, 0]])])
    const { head, project } = route(p, P(0, 3), P(0, -0.2))
    void project
    const blocked = route(p, P(0, 3), P(0, -0.2), "push", [pad])
    expect(head.reached).toBe(true)
    expect(blocked.head.reached).toBe(false)
    expect(gap(blocked.project, blocked.head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
  })

  it("treats tracks joined end to end as one line", () => {
    const p = board([tr("b1", [[-10, 0], [0, 0]]), tr("b2", [[0, 0], [10, 0]])])
    const { head, project } = route(p, P(-1, 0.3), P(1, 0.3))
    expect(head.reached).toBe(true)
    expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
  })

  it("keeps a track's join where another track tees into it", () => {
    const p = board([tr("b1", [[-10, 0], [10, 0]]), tr("b2", [[3, 0], [3, -5]])])
    const { head, project } = route(p, P(-4, 0.3), P(1, 0.3))
    expect(head.reached).toBe(true)
    const b = pts(project, "b1")!
    expect(b.some((q) => Math.abs(q[0] - 3) < 1e-6 && Math.abs(q[1]) < 1e-6) || b.some((q, i) => i + 1 < b.length && pointSegmentDistance(P(3, 0), P(q[0], q[1]), P(b[i + 1][0], b[i + 1][1])) < 1e-4)).toBe(true)
    expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
  })

  it("places a via at the end of the piece to the pointer, pushing what is round it", () => {
    const p = board([tr("b1", [[-10, 0.5], [10, 0.5]])])
    const world = worldOf(p)
    const spec: RouteSpec = { layer: "top", width: 0.25, net: "A", points: [P(-5, 0)] }
    const v = { diameter: 0.6, drill: 0.3, layers: ["top", "bottom"] as CopperLayer[] }
    const got = placeVia(startStage(world, P(-5, 0), "A", "top"), spec, [P(-5, 0), P(0, 0)], v, "push")
    expect(got?.path).toEqual([P(-5, 0), P(0, 0)])
    const made = applyShove(p, got!.state)
    const b = pts(made, "b1")!
    expect(Math.min(...b.map((q) => Math.hypot(q[0], q[1] ?? 0)))).toBeGreaterThan(0.3)
    // Walking round, the via goes back along the piece to where nothing is in its way.
    const up: RouteSpec = { ...spec, points: [P(0, -3)] }
    const walked = placeVia(startStage(world, P(0, -3), "A", "top"), up, [P(0, -3), P(0, 0)], v, "walk")
    expect(walked).not.toBeNull()
    expect(applyShove(p, walked!.state)).toBe(p)
    const end = walked!.path[walked!.path.length - 1]
    expect(end.x).toBe(0)
    expect(end.y).toBeLessThanOrEqual(0.5 - 0.125 - 0.2 - 0.3 + 1e-6)
    expect(end.y).toBeGreaterThan(-0.2)
  })

  it("never puts a via's hole on another hole or in an SMD pad", () => {
    const p = board([])
    const world = worldOf(p, [padItem("pad:a", 0, 0, "A", 1)])
    const spec: RouteSpec = { layer: "top", width: 0.25, net: "A", points: [P(0, 0)] }
    const v = { diameter: 0.6, drill: 0.3, layers: ["top", "bottom"] as CopperLayer[] }
    // On its own net's SMD pad, where it starts: no room there (via in pad), so as far back along the piece as it is out of the pad.
    const got = placeVia(startStage(world, P(0, 0), "A", "top"), spec, [P(0, 0), P(3, 0)], v, "push")
    expect(got?.path[got.path.length - 1]).toEqual(P(3, 0))
    expect(placeVia(startStage(world, P(0, 0), "A", "top"), spec, [P(0, 0)], v, "push")).toBeNull()
    // Beside another via of its own net: its hole keeps the hole clearance.
    const q = board([], [via("a9", 3, 0)])
    const near = placeVia(startStage(worldOf(q), P(0, 0), "A", "top"), spec, [P(0, 0), P(3.5, 0)], v, "push")
    expect(near).not.toBeNull()
    const at = near!.path[near!.path.length - 1]
    expect(Math.hypot(at.x - 3, at.y) - 0.3).toBeGreaterThanOrEqual(q.rules.holeClearance - 1e-6)
  })

  it("pushes a bundle of parallel tracks the route crosses round its end, nearest first", () => {
    // Four tracks of four nets held by locked vias at their ends, crossed by a route coming down: each wraps round the one inside it.
    const traces: Trace[] = []
    const vias: Via[] = []
    for (let k = 0; k < 4; k++) {
      const n = "bcde"[k]
      vias.push(via(`${n}L`, -9 + k, -0.7 * k, { locked: true }), via(`${n}R`, 9 - k, -0.7 * k, { locked: true }))
      traces.push(tr(`${n}${k}`, [[-9 + k, -0.7 * k], [9 - k, -0.7 * k]]))
    }
    const p = board(traces, vias)
    for (const y of [-0.7, -2.1, -3, -5.5]) {
      const { head, project } = route(p, P(0, 2.5), P(0, y))
      expect(head.reached).toBe(true)
      expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
      expect(boardGap(project)).toBeGreaterThanOrEqual(0.2 - 1e-6)
      expect(Math.min(...pts(project, "e3")!.map((q) => q[1]))).toBeLessThan(y - 0.4)
    }
  })

  it("pushes a via on the route's middle line square to it, never back past where the route starts", () => {
    const p = board([tr("b1", [[0, -2], [2, -4]])], [via("b2", 0, -2)])
    const { head, project } = route(p, P(0, 2), P(0, -4))
    expect(head.reached).toBe(true)
    const v = project.vias[0]
    expect(v.y).toBeLessThan(0)
    expect(v.x).toBeGreaterThan(0.6)
    expect(gap(project, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
  })
})

describe("walk-around mode", () => {
  it("goes round a via and pushes nothing", () => {
    const p = board([], [via("b2", 0, 0)])
    const { head, project } = route(p, P(-5, 0), P(5, 0), "walk")
    expect(head.reached).toBe(true)
    expect(project).toBe(p)
    expect(head.path.length).toBeGreaterThan(2)
    expect(gap(p, head.path)).toBeGreaterThanOrEqual(0.2 - 1e-6)
  })

  it("stops short of a track it cannot get round", () => {
    const p = board([tr("b1", [[0, -30], [0, 30]])])
    const { head } = route(p, P(-5, 2), P(5, 2), "walk")
    expect(head.reached).toBe(false)
    expect(head.path[head.path.length - 1].x).toBeLessThanOrEqual(-0.45 + 1e-3)
  })
})

describe("keepouts", () => {
  const keepout = (x0: number, y0: number, x1: number, y1: number): Zone => ({
    id: "ko",
    net: "",
    layer: "top",
    outline: [
      {
        closed: true,
        segs: [
          { kind: "line", a: P(x0, y0), b: P(x1, y0) },
          { kind: "line", a: P(x1, y0), b: P(x1, y1) },
          { kind: "line", a: P(x1, y1), b: P(x0, y1) },
          { kind: "line", a: P(x0, y1), b: P(x0, y0) },
        ],
      },
    ],
    keepout: { tracks: true, vias: true },
  })

  it("walks round a keepout that keeps tracks out, and pushes nothing into it", () => {
    // The second hugged its outline so closely that the walk round it was still taken to go in.
    const cases = [
      { zone: keepout(-1, -1, 1, 1), from: P(-5, 0), to: P(5, 0), half: 1 },
      { zone: keepout(14, -8, 18, -11.5), from: P(21.5, -9.5), to: P(11, -9.5), half: 1.5 },
    ]
    for (const c of cases) {
      const p = { ...board([]), zones: [c.zone] }
      for (const mode of ["walk", "push"] as const) {
        const { head } = route(p, c.from, c.to, mode)
        expect(head.reached).toBe(true)
        expect(head.path.length).toBeGreaterThan(2)
        expect(Math.max(...head.path.map((q) => Math.abs(q.y - c.from.y)))).toBeGreaterThanOrEqual(c.half + 0.125 - 1e-6)
        expect(keepoutViolations(p, head.path.slice(1).map((q, k) => routeSolid(`r${k}`, head.path[k], q, 0.25, "top", "A").item))).toEqual([])
      }
    }
  })

  it("says, ignoring it, which keepout the route goes into", () => {
    const p = { ...board([]), zones: [keepout(-1, -1, 1, 1)] }
    const { head } = route(p, P(-5, 0), P(5, 0), "ignore")
    expect(head.keepouts).toEqual(["ko"])
  })

  it("goes round a part's own keepout (X30), as the checks have it", () => {
    const zone = `(zone (net 0) (net_name "") (layer "F.Cu") (uuid "00000000-0000-4000-8000-000000000001") (hatch edge 0.5) (keepout (tracks not_allowed) (vias not_allowed) (pads allowed) (copperpour not_allowed) (footprints allowed)) (placement (enabled no) (sheetname "")) (polygon (pts (xy 9 4) (xy 11 4) (xy 11 6) (xy 9 6))))`
    const r = importKicadBoard(kicadBoard({ nets: ['(net 0 "")'], body: [footprint({ ref: "U1", at: "10 5", pads: [pad({ at: "-3 0" })], extra: zone })] }))
    if (r.status !== "imported") throw new Error(r.status)
    const p = r.project
    expect(p.zones).toHaveLength(0)
    const world = shoveWorldOf(p)
    const spec: RouteSpec = { layer: "top", width: 0.25, net: null, points: [P(14, -5)] }
    for (const mode of ["walk", "push"] as const) {
      const head = routeHead(startStage(world, P(14, -5), null, "top"), spec, P(8.5, -5), mode, false)
      expect(head.reached, mode).toBe(true)
      expect(keepoutViolations(withPartZones(p), head.path.slice(1).map((q, k) => routeSolid(`r${k}`, head.path[k], q, 0.25, "top", null).item)), mode).toEqual([])
    }
    const ignored = routeHead(startStage(world, P(14, -5), null, "top"), spec, P(8.5, -5), "ignore", false)
    expect(ignored.keepouts).toHaveLength(1)
  })

  it("is not stopped by a part in a keepout of parts: that is not the route's to answer", () => {
    const p0 = built("blinker")
    const c = p0.components.find((x) => x.pcb.placed && hasCourtyard(x))!
    const parts = { ...keepout(c.pcb.x - 0.5, c.pcb.y - 0.5, c.pcb.x + 0.5, c.pcb.y + 0.5), keepout: { tracks: true as const, footprints: true as const } }
    const p = { ...p0, zones: [...p0.zones, parts] }
    // The part is in it (the checks say so), and a route across empty board far from it still gets there.
    expect(keepoutViolations(p, []).length).toBeGreaterThan(0)
    const world = shoveWorldOf(p)
    const spec: RouteSpec = { layer: "top", width: 0.25, net: null, points: [P(-6, 12)] }
    for (const mode of ["walk", "push"] as const) expect(routeHead(startStage(world, P(-6, 12), null, "top"), spec, P(6, 12), mode, false).reached, mode).toBe(true)
  })
})

describe("ignore mode", () => {
  it("draws straight through and says what it comes too near", () => {
    const p = board([tr("b1", [[0, -10], [0, 10]])])
    const { head, project } = route(p, P(-5, 2), P(5, 2), "ignore")
    expect(head.path).toEqual([P(-5, 2), P(5, 2)])
    expect(project).toBe(p)
    expect(head.clashes.map((s) => s.owner)).toEqual(["t:b1"])
  })
})

describe("dragging a segment", () => {
  it("pushes the neighbour it is dragged into", () => {
    const p = board([tr("a1", [[-10, 0], [-6, 0], [-4, 2], [4, 2], [6, 0], [10, 0]]), tr("b1", [[-10, 3], [10, 3]])])
    const plan = planSegmentDrag(p, "a1", 2, [])!
    const dragged = dragSegment(p, plan, P(0, 0.8))
    const st = dragPush(worldOf(p), dragged, "push")
    expect(st).not.toBeNull()
    const made = applyShove(dragged, st!)
    expect(boardGap(made)).toBeGreaterThanOrEqual(0.2 - 1e-6)
    expect(Math.max(...pts(made, "b1")!.map((q) => q[1]))).toBeGreaterThan(3)
    // Walk-around mode does not let the drag in.
    expect(dragPush(worldOf(p), dragged, "walk")).toBeNull()
  })
})

describe("dragging a via", () => {
  it("pushes the track it is dragged into, its own track coming along", () => {
    const p = board([tr("a1", [[0, 0], [0, -5]]), tr("b1", [[-10, 1.5], [10, 1.5]])], [via("a2", 0, 0)])
    const dragged = moveVias(p, ["a2"], 0, 1)
    const st = dragPush(worldOf(p), dragged, "push")
    expect(st).not.toBeNull()
    const made = applyShove(dragged, st!)
    expect(made.vias[0]).toMatchObject({ x: 0, y: 1 })
    expect(boardGap(made)).toBeGreaterThanOrEqual(0.2 - 1e-6)
    expect(Math.max(...pts(made, "b1")!.map((q) => q[1]))).toBeGreaterThan(1.5)
    expect(dragPush(worldOf(p), dragged, "walk")).toBeNull()
  })
})

describe("on a routed board", () => {
  // Routes drawn across the ESP32 robot's routed board from its pads, toward points beside other nets' tracks: whatever the push does, the
  // board's checks find nothing new about the copper it moved or the route.
  it("never leaves a clearance, edge or keepout error behind", () => {
    const p0 = built("esp32-robot")
    const sch = getConnectivity(p0)
    const before = analyzePcbOnce(p0, sch)
    const pads = before.items.filter((it): it is Extract<CopperItem, { kind: "pad" }> => it.kind === "pad" && !!it.netId && it.layers.includes("top"))
    const segs = before.items.filter((it): it is Extract<CopperItem, { kind: "segment" }> => it.kind === "segment" && it.layers[0] === "top" && !it.arc)
    let seed = 7
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
    const world = shoveWorldOf(p0)
    let pushedAny = 0
    for (let n = 0; n < 24; n++) {
      const pad = pads[Math.floor(rand() * pads.length)]
      const seg = segs[Math.floor(rand() * segs.length)]
      if (before.traceNet.get(seg.traceId) === pad.netId) continue
      const along = { x: seg.a.x + (seg.b.x - seg.a.x) * rand(), y: seg.a.y + (seg.b.y - seg.a.y) * rand() }
      const start = { x: pad.pad.x, y: pad.pad.y }
      const spec: RouteSpec = { layer: "top", width: 0.25, net: pad.netId, points: [start] }
      const head = routeHead(startStage(world, start, pad.netId, "top"), spec, { x: along.x + 0.2, y: along.y + 0.2 }, "push", n % 2 === 0)
      if (head.path.length < 2) continue
      const moved = new Set([...head.state.traces.keys()].map((id) => `t:${id}`).concat([...head.state.vias.keys()].map((id) => `v:${id}`)))
      if (moved.size) pushedAny++
      const made = addTrace(applyShove(p0, head.state), { layer: "top", width: 0.25, points: head.path })
      const routeId = made.trace ? `t:${made.trace.id}` : ""
      const after = analyzePcbOnce(made.project, getConnectivity(made.project))
      const bad = after.violations.filter((v) => ["clearance", "short", "edge-clearance", "keepout"].includes(v.kind) && (v.items ?? []).some((id) => moved.has(id) || id === routeId))
      expect(bad.map((v) => v.message)).toEqual([])
    }
    expect(pushedAny).toBeGreaterThan(0)
  }, 60_000)
})
