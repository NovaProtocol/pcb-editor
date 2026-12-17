import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { kicadFiles } from "../src/export/kicad"
import { arcLength, arcOf, isArcTrace } from "../src/model/arcTracks"
import { computeConnectivity } from "../src/model/connectivity"
import { lengthStatuses, lengthTargetFindings } from "../src/model/lengthTargets"
import { DEFAULT_TUNE_SETTINGS, patternOf, removePattern, tuneNet, tuneTrack, type TuneBoard, type TuneSettings } from "../src/model/lengthTuning"
import { layerDistance } from "../src/model/machining"
import { setClassLength } from "../src/model/netClasses"
import { netLengths } from "../src/model/netLengths"
import { analyzePcb } from "../src/model/pcb"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import { viaLayers } from "../src/model/stack"
import type { NetClass, Project, Trace } from "../src/model/types"
import { built } from "./built"
import { bus, padOf } from "./lengthBus"

// #433: length readout, the tune tool's meanders on a board, and the net classes' length targets in Checks.

const analysis = (p: Project) => analyzePcb(p, computeConnectivity(p))
const boardOf = (p: Project): TuneBoard => {
  const conn = computeConnectivity(p)
  const a = analyzePcb(p, conn)
  return { project: p, conn, items: a.items, traceNet: a.traceNet, viaNet: a.viaNet }
}
const lengthOf = (p: Project, net: string) => {
  const b = boardOf(p)
  return netLengths(p, b.conn, b.traceNet, b.viaNet).find((l) => l.net === net)
}
const errors = (p: Project) =>
  analysis(p)
    .violations.filter((v) => v.severity === "error")
    .map((v) => `${v.kind}: ${v.message}`)
const settings = (extra: Partial<TuneSettings> = {}): TuneSettings => ({ ...DEFAULT_TUNE_SETTINGS, ...extra })
const trackLength = (t: Trace) => (isArcTrace(t) ? arcLength(arcOf(t.points)) : t.points.slice(1).reduce((s, q, i) => s + Math.hypot(q.x - t.points[i].x, q.y - t.points[i].y), 0))

describe("a net's length", () => {
  it("is its tracks, its vias through the stackup and nothing else, on a shipped routed board", () => {
    const p = built("esp32-robot")
    const conn = computeConnectivity(p)
    const a = analyzePcb(p, conn)
    const lengths = netLengths(p, conn, a.traceNet, a.viaNet)
    expect(lengths.length).toBeGreaterThan(10)
    for (const l of lengths) {
      const id = conn.nets.find((n) => n.name === l.net)!.id
      const tracks = p.traces.filter((t) => a.traceNet.get(t.id) === id).reduce((s, t) => s + trackLength(t), 0)
      const vias = p.vias.filter((v) => a.viaNet.get(v.id) === id)
      const height = vias.reduce((s, v) => {
        const span = viaLayers(p.board, v)
        return s + layerDistance(p.board, span[0], span[span.length - 1])
      }, 0)
      expect(l.tracks, l.net).toBeCloseTo(tracks, 5)
      expect(l.viaCount, l.net).toBe(vias.length)
      expect(l.total, l.net).toBeCloseTo(tracks + height, 5)
    }
  })

  it("of the straight test track is the distance between its pads", () => {
    const p = bus()
    const [a, b] = [padOf(p, "R1.2"), padOf(p, "R2.1")]
    expect(lengthOf(p, "CLK")!.total).toBeCloseTo(Math.hypot(b.x - a.x, b.y - a.y), 6)
  })
})

describe("the tune tool", () => {
  it("adds meanders to a straight track until the net is the length asked, in one edit that keeps every clearance", () => {
    const p = bus()
    const before = lengthOf(p, "CLK")!.total
    const r = tuneTrack(boardOf(p), "clk", 0, { x: 0, y: 0 }, settings({ target: before + 6 }))
    expect(r.status).toBe("tuned")
    expect(r.after).toBeCloseTo(before + 6, 2)
    const l = lengthOf(r.project, "CLK")!
    expect(Math.abs(l.total - (before + 6))).toBeLessThan(0.005)
    // Still one run from pad to pad, and the board has no new errors.
    expect(l.simple).toBe(true)
    expect(errors(r.project)).toEqual(errors(p))
    expect(analysis(r.project).ratsnest).toHaveLength(analysis(p).ratsnest.length)
    // A tuning pattern group of the meander's tracks, on the track's layer, that says how it was made.
    const g = r.project.groups!.find((x) => x.gen?.kind === "tuning_pattern")!
    expect(g.members.length).toBeGreaterThan(2)
    expect(g.gen!.layer).toBe("top")
    expect(g.gen!.props).toMatchObject({ tuning_mode: "single", rounded: true, last_netname: "CLK", target_length: Number((before + 6).toFixed(4)), last_status: "tuned" })
    for (const id of g.members) expect(r.project.traces.find((t) => t.id === id)!.layer).toBe("top")
    // Round corners are arc tracks.
    expect(r.project.traces.some((t) => g.members.includes(t.id) && isArcTrace(t))).toBe(true)
  })

  it("cuts its corners at 45 degrees as one track when asked, on one side", () => {
    const p = bus()
    const before = lengthOf(p, "CLK")!.total
    const r = tuneTrack(boardOf(p), "clk", 0, null, settings({ target: before + 3, corner: "chamfer", sides: "one" }))
    expect(r.status).toBe("tuned")
    const g = r.project.groups!.find((x) => x.gen?.kind === "tuning_pattern")!
    expect(g.members).toHaveLength(1)
    expect(g.gen!.props).toMatchObject({ rounded: false, single_sided: true })
    expect(Math.abs(lengthOf(r.project, "CLK")!.total - (before + 3))).toBeLessThan(0.005)
  })

  it("keeps clear of another net's track beside it: the other side, or lower bends", () => {
    // DATA 1.3 mm above CLK: a bend of 1 mm toward it would come within 0.05 mm.
    const p = bus({ dataY: 1.3 })
    const before = lengthOf(p, "CLK")!.total
    const r = tuneTrack(boardOf(p), "clk", 0, null, settings({ target: before + 4, amplitude: 1 }))
    expect(r.status).toBe("tuned")
    expect(errors(r.project)).toEqual(errors(p))
    const g = r.project.groups!.find((x) => x.gen?.kind === "tuning_pattern")!
    const top = Math.max(...r.project.traces.filter((t) => g.members.includes(t.id)).flatMap((t) => t.points.map((q) => q.y)))
    // The pattern's copper stays the clearance below DATA's.
    expect(top + 0.125 + 0.2).toBeLessThanOrEqual(1.3 - 0.125 + 1e-6)
  })

  it("keeps the board's edge clearance", () => {
    // CLK along the board's bottom edge, 1.2 mm in: a bend of 1.5 mm toward the edge would leave the board.
    const p = bus({ clkY: -15 + 1.2 })
    const before = lengthOf(p, "CLK")!.total
    const r = tuneTrack(boardOf(p), "clk", 0, null, settings({ target: before + 5, amplitude: 1.5 }))
    expect(r.status).toBe("tuned")
    expect(analysis(r.project).violations.filter((v) => v.kind === "edge-clearance" || v.kind === "outside-board")).toEqual([])
    expect(errors(r.project)).toEqual(errors(p))
  })

  it("tunes a pattern again by replacing it, and takes it out for a length the net has without it", () => {
    const p = bus()
    const before = lengthOf(p, "CLK")!.total
    const first = tuneTrack(boardOf(p), "clk", 0, null, settings({ target: before + 4 }))
    const g1 = first.project.groups!.find((x) => x.gen?.kind === "tuning_pattern")!
    // A click on a track of the pattern tunes it again: one pattern still, the new length.
    const again = tuneTrack(boardOf(first.project), g1.members[1], 0, null, settings({ target: before + 7, corner: "chamfer" }))
    expect(again.status).toBe("tuned")
    const patterns = again.project.groups!.filter((x) => x.gen?.kind === "tuning_pattern")
    expect(patterns).toHaveLength(1)
    expect(patterns[0].id).not.toBe(g1.id)
    for (const id of g1.members) expect(again.project.traces.some((t) => t.id === id)).toBe(false)
    expect(Math.abs(lengthOf(again.project, "CLK")!.total - (before + 7))).toBeLessThan(0.005)
    expect(errors(again.project)).toEqual(errors(p))
    // Asked for no more than it is without meanders: the straight comes back, one track from pad to pad as before.
    const out = tuneTrack(boardOf(again.project), patterns[0].members[0], 0, null, settings({ target: before - 1 }))
    expect(out.project.groups ?? []).toEqual([])
    expect(out.project.traces.filter((t) => t.layer === "top" && boardOf(out.project).traceNet.get(t.id) === boardOf(p).traceNet.get("clk"))).toHaveLength(1)
    expect(lengthOf(out.project, "CLK")!.total).toBeCloseTo(before, 4)
  })

  it("takes a pattern out, putting its straight back", () => {
    const p = bus()
    const before = lengthOf(p, "CLK")!.total
    const tuned = tuneTrack(boardOf(p), "clk", 0, null, settings({ target: before + 2 })).project
    const g = tuned.groups!.find((x) => x.gen?.kind === "tuning_pattern")!
    const back = removePattern(tuned, g.id)!
    expect(back.project.groups).toBeUndefined()
    expect(back.project.traces).toHaveLength(2)
    expect(lengthOf(back.project, "CLK")!.total).toBeCloseTo(before, 4)
    expect(patternOf(back.project, back.trace)).toBeNull()
  })

  it("says why it does nothing: an arc, no target, no room, a net long enough", () => {
    const p = bus()
    expect(tuneTrack(boardOf(p), "clk", 0, null, settings()).message).toMatch(/Give a target length/)
    expect(tuneTrack(boardOf(p), "clk", 0, null, settings({ target: 5 })).message).toMatch(/meanders only add length/)
    const short: Project = { ...p, traces: p.traces.map((t) => (t.id === "clk" ? { ...t, points: [t.points[0], { x: t.points[0].x + 0.8, y: 0 }] } : t)) }
    expect(tuneTrack(boardOf(short), "clk", 0, null, settings({ target: 50 })).message).toMatch(/No room/)
    for (const r of [tuneTrack(boardOf(p), "clk", 0, null, settings()), tuneTrack(boardOf(short), "clk", 0, null, settings({ target: 50 }))]) expect(r.project).toBe(r.status === "none" ? r.project : null)
  })

  it("tunes a whole net over several straight pieces when one cannot hold enough", () => {
    const p = bus()
    // The track in two straight pieces of 15 mm, a jog between them: at 0.5 mm bends one piece holds about 11 mm more, not 18.
    const cut: Project = { ...p, traces: p.traces.map((t) => (t.id === "clk" ? { ...t, points: [t.points[0], { x: -0.5, y: t.points[0].y }, { x: 0.5, y: t.points[0].y - 1 }, { x: t.points[1].x, y: t.points[0].y - 1 }] } : t)) }
    const start = lengthOf(cut, "CLK")!.total
    const one = tuneTrack(boardOf(cut), "clk", 0, null, settings({ target: start + 18, amplitude: 0.5 }))
    expect(one.status).toBe("short")
    expect(one.message).toMatch(/short of/)
    const whole = tuneNet(boardOf(cut), "CLK", settings({ target: start + 18, amplitude: 0.5 }))
    expect(whole.status).toBe("tuned")
    expect(whole.groups.length).toBe(2)
    expect(Math.abs(lengthOf(whole.project, "CLK")!.total - (start + 18))).toBeLessThan(0.01)
    expect(errors(whole.project)).toEqual(errors(cut))
  })

  it("writes the pattern as KiCad's tuning pattern, and the project file keeps it", async () => {
    const p = bus()
    const before = lengthOf(p, "CLK")!.total
    const tuned = tuneTrack(boardOf(p), "clk", 0, null, settings({ target: before + 3 })).project
    const pcb = Object.entries((await kicadFiles(tuned)).files).find(([k]) => k.endsWith(".kicad_pcb"))![1] as string
    expect(pcb).toMatch(/\(type tuning_pattern\)/)
    expect(pcb).toMatch(/\(last_netname "CLK"\)/)
    const back = parseProjectFile(serializeProject(tuned), { id: tuned.id })
    expect(back.groups).toEqual(tuned.groups)
    expect(lengthOf(back, "CLK")!.total).toBeCloseTo(lengthOf(tuned, "CLK")!.total, 6)
  })
})

describe("length targets of a net class", () => {
  const bus2 = (cls: Partial<NetClass>, extra: Parameters<typeof bus>[0] = {}) => bus({ ...extra, classes: [{ name: "BUS", nets: ["CLK", "DATA"], ...cls }] })

  it("are kept by the project file, and set and cleared one at a time", () => {
    const p = bus2({ minLength: 20, maxLength: 40, matchTolerance: 0 })
    const back = parseProjectFile(serializeProject(p), { id: p.id })
    expect(back.rules.netClasses![0]).toMatchObject({ minLength: 20, maxLength: 40, matchTolerance: 0 })
    let r = setClassLength(p.rules, "BUS", "minLength", undefined)
    expect(r.netClasses![0].minLength).toBeUndefined()
    r = setClassLength(r, "BUS", "maxLength", -3)
    expect(r.netClasses![0].maxLength).toBe(40)
  })

  it("Checks names a net outside its class's range, its length and the range", () => {
    const p = bus2({ minLength: 40 })
    const len = lengthOf(p, "CLK")!.total
    const found = analysis(p).violations.filter((v) => v.kind === "length")
    expect(found.map((v) => v.message)).toContain(`Net CLK is ${Number(len.toFixed(3))} mm; its class BUS wants at least 40 mm`)
    expect(found.every((v) => v.severity === "error")).toBe(true)
    const long = analysis(bus2({ minLength: 10, maxLength: 20 })).violations.filter((v) => v.kind === "length")
    expect(long.map((v) => v.message)).toContain(`Net CLK is ${Number(len.toFixed(3))} mm; its class BUS wants 10 to 20 mm`)
    expect(analysis(bus2({ minLength: 10, maxLength: 60 })).violations.filter((v) => v.kind === "length")).toEqual([])
  })

  it("Checks names a net further behind the longest of its class than the class matches to, and tuning it to the longest clears it", () => {
    const p = bus2({ matchTolerance: 0.5 }, { jog: 3 })
    const clk = lengthOf(p, "CLK")!.total
    const data = lengthOf(p, "DATA")!.total
    expect(data - clk).toBeCloseTo(6, 3)
    const found = analysis(p).violations.filter((v) => v.kind === "length")
    expect(found).toHaveLength(1)
    expect(found[0].message).toBe(`Net CLK is ${Number(clk.toFixed(3))} mm, ${Number((data - clk).toFixed(3))} mm shorter than DATA (${Number(data.toFixed(3))} mm); class BUS matches lengths within 0.5 mm`)
    // The tune tool's target for CLK is DATA's length, and the class's own.
    const b = boardOf(p)
    const s = lengthStatuses(p, b.conn, new Map(netLengths(p, b.conn, b.traceNet, b.viaNet).map((l) => [l.net, l])))
    expect(s.get("CLK")).toMatchObject({ problem: "match", longest: { net: "DATA" } })
    expect(s.get("CLK")!.target).toBeCloseTo(data, 3)
    expect(s.get("DATA")!.problem).toBeNull()
    const tuned = tuneNet(b, "CLK", settings())
    expect(tuned.status).toBe("tuned")
    expect(Math.abs(lengthOf(tuned.project, "CLK")!.total - data)).toBeLessThan(0.005)
    expect(analysis(tuned.project).violations.filter((v) => v.kind === "length")).toEqual([])
    // A class target is the class's to check: the pattern holds no window of its own.
    expect(tuned.project.groups![0].gen!.props.target_length_min).toBeUndefined()
  })

  it("never calls a net with connections still to route short, only long", () => {
    const p = bus2({ minLength: 40 })
    const half: Project = { ...p, traces: p.traces.map((t) => (t.id === "clk" ? { ...t, points: [t.points[0], { x: 0, y: 0 }] } : t)) }
    const b = boardOf(half)
    const clk = b.conn.nets.find((n) => n.name === "CLK")!.id
    expect(lengthTargetFindings(half, b.conn, b.traceNet, b.viaNet, new Set([clk])).map((f) => f.net)).toEqual(["DATA"])
    expect(analysis(half).violations.filter((v) => v.kind === "length" && v.message.includes("CLK"))).toEqual([])
    const max = bus2({ maxLength: 5 })
    const mb = boardOf(max)
    const open = new Set([mb.conn.nets.find((n) => n.name === "CLK")!.id])
    expect(lengthTargetFindings(max, mb.conn, mb.traceNet, mb.viaNet, open).map((f) => f.net)).toContain("CLK")
  })

  it("a board whose classes set no length looks for none", () => {
    expect(analysis(bus()).violations.filter((v) => v.kind === "length")).toEqual([])
  })
})

describe("Sakura's length targets", () => {
  it("set_net_class sets a class's lengths, tunes its short nets to them in one edit, and lists every net's length", () => {
    const p = bus({ jog: 3 })
    const data = lengthOf(p, "DATA")!.total
    const out = runTool(p, "set_net_class", { name: "BUS", nets: ["CLK", "DATA"], match_tolerance: 0.2, tune: true })
    expect(out.isError).toBe(false)
    expect(out.result).toMatch(/Tuned: CLK: [\d.]+ mm to [\d.]+ mm, its target\./)
    expect(out.result).toContain(`Lengths: CLK ${Number(data.toFixed(2))} mm, DATA ${Number(data.toFixed(2))} mm.`)
    expect(out.project.rules.netClasses![0]).toMatchObject({ name: "BUS", matchTolerance: 0.2 })
    expect(Math.abs(lengthOf(out.project, "CLK")!.total - data)).toBeLessThan(0.005)
    expect(errors(out.project)).toEqual(errors(p))
    // A change of lengths alone does not send the assistant to route again, which would take the meanders out.
    const again = runTool(out.project, "set_net_class", { name: "BUS", min_length: 20 })
    expect(again.result).not.toMatch(/clear_routing/)
    expect(again.result).toMatch(/Lengths: CLK/)
  })

  it("set_net_class refuses a range that is upside down or a length below 0, and resets a length", () => {
    const p = bus()
    expect(runTool(p, "set_net_class", { name: "BUS", min_length: 40, max_length: 30 }).result).toMatch(/min_length \(40 mm\) is more than its max_length/)
    expect(runTool(p, "set_net_class", { name: "BUS", max_length: -1 }).isError).toBe(true)
    const set = runTool(p, "set_net_class", { name: "BUS", nets: ["CLK"], min_length: 40 }).project
    expect(runTool(set, "run_checks", {}).result).toMatch(/Net CLK is 30\.\d* mm; its class BUS wants at least 40 mm/)
    const cleared = runTool(set, "set_net_class", { name: "BUS", reset: ["min_length"] }).project
    expect(cleared.rules.netClasses![0].minLength).toBeUndefined()
  })

  it("get_design gives each routed net's length, and how a net misses its class's target", () => {
    const p = bus({ classes: [{ name: "BUS", nets: ["CLK"], minLength: 40 }] })
    const design = JSON.parse(runTool(p, "get_design", {}).result) as { nets: { name: string; length_mm?: number; length_off?: string }[]; design_rules_mm: { net_classes?: { min_length?: number }[] } }
    const clk = design.nets.find((n) => n.name === "CLK")!
    expect(clk.length_mm).toBeCloseTo(lengthOf(p, "CLK")!.total, 2)
    expect(clk.length_off).toMatch(/mm too short: BUS wants at least 40 mm/)
    expect(design.nets.find((n) => n.name === "DATA")!.length_off).toBeUndefined()
    expect(design.design_rules_mm.net_classes![0].min_length).toBe(40)
  })
})
