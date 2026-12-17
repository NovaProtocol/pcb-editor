import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { pointSegmentDistance } from "../src/lib/geometry"
import { computeConnectivity } from "../src/model/connectivity"
import { addTrace } from "../src/model/ops"
import { analyzePcb } from "../src/model/pcb"
import { pourNet } from "../src/model/planeOps"
import type { Project, Vec2, Via } from "../src/model/types"
import { addZoneCutout } from "../src/model/zoneCutouts"
import { addViaFence, fenceDefaults, fencesInTheWay, planViaFence, removeViaFence, type FenceAlong, type FenceSettings } from "../src/model/viaFence"
import { placeViaFence, removeFence } from "../src/panels/fenceActions"
import { projectApi } from "../src/store/projectStore"
import { rectangle, twoResistors } from "./zones-fixtures"

const SETTINGS: FenceSettings = { net: "GND", pitch: 1, gap: 0.3, diameter: 0.6, drill: 0.3, sides: "both" }
/** Centre line to via centre for a 0.5 mm trace: half the trace, the gap and half the via (and the 1 µm the rows keep beyond it). */
const D = 0.25 + 0.3 + 0.3

/** The two-resistor board poured with GND on top, with a 0.5 mm trace of no net along the points given. */
function board(points: Vec2[], arc = false): { p: Project; id: string } {
  const r = addTrace(pourNet(twoResistors(), "GND", "top"), { layer: "top", width: 0.5, points })
  const id = r.project.traces[r.project.traces.length - 1].id
  const p = arc ? { ...r.project, traces: r.project.traces.map((t) => (t.id === id ? { ...t, arc: true as const } : t)) } : r.project
  return { p, id }
}

const analysisOf = (p: Project) => analyzePcb(p, computeConnectivity(p))
const plan = (p: Project, along: FenceAlong, s: Partial<FenceSettings> = {}) => planViaFence(p, analysisOf(p), along, { ...SETTINGS, ...s })
const traceDistance = (v: Vec2, pts: Vec2[]) => Math.min(...pts.slice(1).map((q, i) => pointSegmentDistance(v, pts[i], q)))

describe("via fence: where the vias go", () => {
  it("lays a row each side of a straight trace, at the pitch and the offset", () => {
    const { p, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    const f = plan(p, { kind: "traces", ids: [id] })
    expect(f.skipped).toEqual([])
    const above = f.vias.filter((v) => v.y > -10).sort((a, b) => a.x - b.x)
    const below = f.vias.filter((v) => v.y < -10).sort((a, b) => a.x - b.x)
    expect(above).toHaveLength(21)
    expect(below).toHaveLength(21)
    for (const v of f.vias) expect(Math.abs(Math.abs(v.y + 10) - D)).toBeLessThan(0.002)
    above.slice(1).forEach((v, i) => expect(v.x - above[i].x).toBeCloseTo(1, 4))
    expect(above[0].x).toBeCloseTo(-10, 4)
    expect(new Set(f.vias.map((v) => v.fence)).size).toBe(1)
    expect(f.vias.every((v) => v.fence === f.fence && v.routedNet === "GND" && v.diameter === 0.6 && v.drill === 0.3 && !v.net)).toBe(true)
  })

  it("keeps to one side when asked: the left of the trace as it was drawn", () => {
    const { p, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    expect(plan(p, { kind: "traces", ids: [id] }, { sides: "left" }).vias.every((v) => v.y > -10)).toBe(true)
    expect(plan(p, { kind: "traces", ids: [id] }, { sides: "right" }).vias.every((v) => v.y < -10)).toBe(true)
  })

  it("follows a corner: round the outside, to the crossing on the inside, never nearer the trace than the offset", () => {
    const pts = [{ x: -14, y: -10 }, { x: -4, y: -10 }, { x: -4, y: -3 }]
    const { p, id } = board(pts)
    const f = plan(p, { kind: "traces", ids: [id] })
    expect(f.skipped).toEqual([])
    for (const v of f.vias) {
      const d = traceDistance(v, pts)
      expect(d).toBeGreaterThan(D - 1e-3)
      expect(d).toBeLessThan(D + 3e-3)
    }
    // On the outside a via sits on the rounded corner; on the inside one sits at the crossing, both near the corner's diagonal.
    const outside = f.vias.filter((v) => v.x > -4 && v.y < -10)
    expect(outside.length).toBeGreaterThan(0)
    const inside = f.vias.filter((v) => v.x < -4 && v.y > -10)
    expect(inside.length).toBeGreaterThan(10)
    // Neighbours along each row are a pitch apart (or less across the outside corner).
    const near = (v: Via) => Math.min(...f.vias.filter((w) => w !== v).map((w) => Math.hypot(w.x - v.x, w.y - v.y)))
    for (const v of f.vias) expect(near(v)).toBeLessThan(1 + 1e-3)
  })

  it("follows an arc track on both sides at the pitch along each row", () => {
    // A half circle of radius 5 round (0, -8), from (-5, -8) under the centre to (5, -8).
    const pts = [{ x: -5, y: -8 }, { x: 0, y: -13 }, { x: 5, y: -8 }]
    const { p, id } = board(pts, true)
    const f = plan(p, { kind: "traces", ids: [id] })
    const radius = (v: Vec2) => Math.hypot(v.x, v.y + 8)
    const outer = f.vias.filter((v) => radius(v) > 5)
    const inner = f.vias.filter((v) => radius(v) < 5)
    for (const v of outer) expect(radius(v)).toBeCloseTo(5 + D, 2)
    for (const v of inner) expect(radius(v)).toBeCloseTo(5 - D, 2)
    expect(outer).toHaveLength(Math.floor(Math.PI * (5 + D)) + 1)
    expect(inner).toHaveLength(Math.floor(Math.PI * (5 - D)) + 1)
  })

  it("rings the board's edge, inside it, and a cutout of a pour, outside it", () => {
    const { p } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    const edge = plan(p, { kind: "edge" }, { pitch: 3, gap: 0.4 })
    // 40 by 30 board: every via the edge clearance and its radius in from the edge.
    const fromEdge = (v: Vec2) => Math.min(20 - Math.abs(v.x), 15 - Math.abs(v.y))
    expect(edge.vias.length).toBeGreaterThan(30)
    for (const v of edge.vias) expect(fromEdge(v)).toBeGreaterThan(0.4 + 0.3 - 1e-3)
    const pour = p.zones[0].id
    const cut = addZoneCutout(p, pour, rectangle(4, -6, 10, -2))
    if ("error" in cut) throw new Error(cut.error)
    const hole = plan(cut.project, { kind: "hole", zone: pour, ring: 1 }, { gap: 0.3 })
    expect(hole.vias.length).toBeGreaterThan(10)
    for (const v of hole.vias) {
      const outside = v.x < 4 || v.x > 10 || v.y < -6 || v.y > -2
      expect(outside).toBe(true)
    }
  })
})

describe("via fence: what it leaves out", () => {
  it("skips spots too near other copper and keeps clear of it", () => {
    const { p: base, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    // A piece of loose copper right across the row above the trace.
    const p = addTrace(base, { layer: "top", width: 0.3, points: [{ x: 0, y: -9.5 }, { x: 0, y: -8 }] }).project
    const stub = p.traces[p.traces.length - 1]
    const f = plan(p, { kind: "traces", ids: [id] })
    expect(f.skipped.some((s) => s.why === "clearance")).toBe(true)
    for (const v of f.vias) expect(traceDistance(v, stub.points) - 0.15 - 0.3).toBeGreaterThanOrEqual(0.2 - 1e-4)
    expect(f.vias.length).toBeLessThan(42)
  })

  it("skips spots off a pour of its net, and spots too near another via's hole", () => {
    const { p, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    const off = plan({ ...p, zones: [] }, { kind: "traces", ids: [id] })
    expect(off.vias).toEqual([])
    expect(off.skipped.every((s) => s.why === "pour")).toBe(true)
    const withVia = { ...p, vias: [{ id: "x", x: 0, y: -10 - D, diameter: 0.6, drill: 0.3, routedNet: "GND" }] }
    const f = plan(withVia, { kind: "traces", ids: [id] })
    expect(f.skipped.some((s) => s.why === "clearance" || s.why === "hole")).toBe(true)
    expect(f.vias.every((v) => Math.hypot(v.x, v.y + 10 + D) - 0.3 >= 0.25 - 1e-4)).toBe(true)
  })

  it("adds no check finding along a signal trace that runs pad to pad", () => {
    const p = pourNet(twoResistors(), "GND", "top")
    const sig = p.traces[0]
    const f = plan(p, { kind: "traces", ids: [sig.id] }, { pitch: 0.8 })
    expect(f.vias.length).toBeGreaterThan(20)
    // Near the pads the rows stop: those spots are too near the resistors' copper.
    expect(f.skipped.some((s) => s.why === "clearance")).toBe(true)
    const errors = (q: Project) => analysisOf(q).violations.filter((v) => v.severity === "error").map((v) => v.message)
    expect(errors(addViaFence(p, f))).toEqual(errors(p))
  })

  it("starts from ground, the net's via size and the pair's clearance", () => {
    const { p, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    const d = fenceDefaults(p, { kind: "traces", ids: [id] })
    expect(d).toMatchObject({ net: "GND", diameter: 0.6, drill: 0.3, sides: "both", gap: 0.3 })
    expect(fenceDefaults(p, { kind: "edge" }).gap).toBe(0.4)
  })
})

describe("via fence: one undo step, removed together, kept by the router", () => {
  it("places the fence as one step and undoes it as one", () => {
    const { p, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    projectApi().open(p)
    const before = projectApi().past.length
    expect(placeViaFence({ kind: "traces", ids: [id] }, SETTINGS)).toMatch(/Placed a fence of 42 vias/)
    expect(projectApi().past.length).toBe(before + 1)
    expect(projectApi().project!.vias).toHaveLength(42)
    projectApi().undo()
    expect(projectApi().project!.vias).toHaveLength(0)
  })

  it("removes a fence's vias together and leaves the others", () => {
    const { p, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    const one = plan(p, { kind: "traces", ids: [id] }, { sides: "left" })
    const two = plan(p, { kind: "traces", ids: [id] }, { sides: "right" })
    const both = addViaFence(addViaFence({ ...p, vias: [{ id: "mine", x: 15, y: 10, diameter: 0.6, drill: 0.3 }] }, one), two)
    const r = removeViaFence(both, one.fence)
    expect(r.removed).toBe(21)
    expect(r.project.vias.map((v) => v.fence ?? v.id).every((f) => f === two.fence || f === "mine")).toBe(true)
    projectApi().open(both)
    expect(removeFence(two.fence)).toMatch(/21 vias/)
    expect(projectApi().project!.vias).toHaveLength(22)
  })

  it("Sakura lays one with place_vias fence, by net name or trace id, and removes it by its id", () => {
    const { p, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    const r = runTool(p, "place_vias", { fence: { along: [id], pitch: 1, gap: 0.3 }, diameter: 0.6, drill: 0.3 })
    expect(r.isError).toBe(false)
    expect(r.result).toMatch(/via fence of 42 GND vias/)
    const fence = /fence id ([^)]+)\)/.exec(r.result)![1]
    expect(r.project.vias.every((v) => v.fence === fence)).toBe(true)
    const edge = runTool(p, "place_vias", { fence: { along: ["edge"], pitch: 3 } })
    expect(edge.isError).toBe(false)
    expect(runTool(p, "place_vias", { fence: { along: ["NOPE"] } }).isError).toBe(true)
    const gone = runTool(r.project, "place_vias", { remove_fence: fence })
    expect(gone.project.vias).toHaveLength(0)
  })

  it("is laid again in place of the fence already along the trace, in one step, and Sakura is told which fence is there", () => {
    const { p, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    const along: FenceAlong = { kind: "traces", ids: [id] }
    const first = plan(p, along)
    const fenced = addViaFence({ ...p, vias: [{ id: "mine", x: 15, y: 10, diameter: 0.6, drill: 0.3 }] }, first)
    // The old fence keeps every spot of a denser one out, so nothing would go.
    expect(plan(fenced, along, { pitch: 0.7 }).vias).toEqual([])
    // Planned with every fence out of the way, the new one lands on the old one, and on nothing else.
    const free = planViaFence(fenced, analysisOf(fenced), along, { ...SETTINGS, pitch: 0.7 }, new Set([first.fence]))
    expect(free.vias.length).toBeGreaterThan(50)
    expect([...fencesInTheWay(fenced, free.vias)]).toEqual([first.fence])
    // A row on the other side of a farther trace is not in the way.
    expect(fencesInTheWay(fenced, [{ id: "far", x: 0, y: 5, diameter: 0.6, drill: 0.3 }]).size).toBe(0)
    projectApi().open(fenced)
    const before = projectApi().past.length
    expect(placeViaFence(along, { ...SETTINGS, pitch: 0.7 }, new Set([first.fence]))).toMatch(/^Placed a fence of \d+ vias in place of the 42 there$/)
    expect(projectApi().past.length).toBe(before + 1)
    const now = projectApi().project!.vias
    expect(now.some((v) => v.fence === first.fence)).toBe(false)
    expect(now.find((v) => v.id === "mine")).toBeDefined()
    expect(now.filter((v) => v.fence).length).toBe(free.vias.length)
    projectApi().undo()
    expect(projectApi().project!.vias.filter((v) => v.fence === first.fence)).toHaveLength(42)
    const again = runTool(fenced, "place_vias", { fence: { along: [id], pitch: 0.7, gap: 0.3 }, diameter: 0.6, drill: 0.3 })
    expect(again.isError).toBe(true)
    expect(again.result).toContain(`The via fence ${first.fence} is there already: remove_fence it first`)
  })

  it("stays when the board's routing is cleared", () => {
    const { p, id } = board([{ x: -10, y: -10 }, { x: 10, y: -10 }])
    const fenced = addViaFence(p, plan(p, { kind: "traces", ids: [id] }))
    const cleared = runTool(fenced, "clear_routing", {}).project
    expect(cleared.vias).toHaveLength(42)
    expect(cleared.traces.some((t) => t.id === id)).toBe(false)
  })
})
