import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { addPair, pairOfNet, pairsByName, pairsOf, pairSize, projectPairs, removePair, renamePair, renamePairNets, swapPair, normalizeDiffPairs } from "../src/model/diffPairs"
import { measurePair, pairFindings, pairGapClearance } from "../src/model/pairChecks"
import { offsetPolyline, pairPaths, polylineLength, trimPolyline } from "../src/model/pairRoute"
import { analyzePcbOnce } from "../src/model/pcb"
import { getConnectivity } from "../src/model/connectivityCache"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import { createProject } from "../src/model/ops"
import type { Project, Trace, Vec2 } from "../src/model/types"
import { projectChanges } from "../src/store/changes"

const nets = (...names: string[]) => names.map((name) => ({ name }))

describe("pairs found by name", () => {
  it("pairs _P/_N, DP/DM, DP/DN, +/- and P/N, the more telling suffix first", () => {
    const found = pairsByName(nets("USB_DP", "USB_DM", "ETH_TX_P", "ETH_TX_N", "D+", "D-", "CLKP", "CLKN", "HS_DP", "HS_DN", "SDA", "SCL"))
    expect(found).toEqual(
      expect.arrayContaining([
        { name: "USB", p: "USB_DP", n: "USB_DM" },
        { name: "ETH_TX", p: "ETH_TX_P", n: "ETH_TX_N" },
        { name: "D", p: "D+", n: "D-" },
        { name: "CLK", p: "CLKP", n: "CLKN" },
        { name: "HS", p: "HS_DP", n: "HS_DN" },
      ]),
    )
    expect(found).toHaveLength(5)
  })

  it("leaves supplies, ground and nets a power symbol names alone, and a net with no partner", () => {
    expect(pairsByName(nets("V+", "V-", "VCC+", "VCC-", "GND_P", "GND_N", "5V+", "5V-", "TX_P"))).toEqual([])
    expect(pairsByName([{ name: "A_P", power: { text: "A_P", local: false } }, { name: "A_N" }])).toEqual([])
    // lower case pairs with lower case
    expect(pairsByName(nets("usb_p", "usb_n"))).toEqual([{ name: "usb", p: "usb_p", n: "usb_n" }])
  })

  it("puts each net in one pair at most", () => {
    const found = pairsByName(nets("X_DP", "X_DM", "X_DN"))
    expect(found).toEqual([{ name: "X", p: "X_DP", n: "X_DM" }])
  })
})

describe("pairs set by hand", () => {
  const live = nets("USB_DP", "USB_DN", "LVDS_A", "LVDS_B", "OTHER")
  it("adds to, takes apart and renames the pairs the names give", () => {
    expect(pairsOf(live, []).map((p) => [p.name, p.by])).toEqual([["USB", "name"]])
    const set = pairsOf(live, [{ name: "LVDS", p: "LVDS_A", n: "LVDS_B" }])
    expect(set.map((p) => [p.name, p.p, p.n, p.by])).toEqual([
      ["LVDS", "LVDS_A", "LVDS_B", "user"],
      ["USB", "USB_DP", "USB_DN", "name"],
    ])
    expect(pairsOf(live, [{ name: "USB", p: "USB_DP", n: "USB_DN", off: true }])).toEqual([])
    expect(pairsOf(live, [{ name: "GONE", p: "GONE_P", n: "USB_DN" }]).map((p) => [p.name, !!p.stale])).toEqual([["GONE", true]])
  })

  it("edits the project's entries: add, remove (a pair by name stays apart), rename, swap", () => {
    let p = labelled(["USB_DP", "USB_DN", "LVDS_A", "LVDS_B"])
    expect(projectPairs(p).map((x) => x.name)).toEqual(["USB"])
    p = addPair(p, "LVDS_A", "LVDS_B", "LVDS")
    expect(p.diffPairs).toEqual([{ name: "LVDS", p: "LVDS_A", n: "LVDS_B" }])
    const usb = projectPairs(p).find((x) => x.name === "USB")!
    const renamed = renamePair(p, usb, "USB 2")
    expect(projectPairs(renamed).map((x) => [x.name, x.by])).toEqual([
      ["LVDS", "user"],
      ["USB 2", "user"],
    ])
    const gone = removePair(p, usb)
    expect(gone.diffPairs).toContainEqual({ name: "USB", p: "USB_DP", n: "USB_DN", off: true })
    expect(projectPairs(gone).map((x) => x.name)).toEqual(["LVDS"])
    // A pair set by hand goes with nothing left behind; one the names give comes back by adding it.
    expect(removePair(gone, projectPairs(gone)[0]).diffPairs).toEqual([{ name: "USB", p: "USB_DP", n: "USB_DN", off: true }])
    expect(projectPairs(addPair(gone, "USB_DP", "USB_DN")).map((x) => x.name)).toEqual(["LVDS", "USB"])
    const swapped = swapPair(p, projectPairs(p).find((x) => x.name === "LVDS")!)
    expect(projectPairs(swapped).find((x) => x.name === "LVDS")).toMatchObject({ p: "LVDS_B", n: "LVDS_A" })
    // a net is in one pair at most: pairing it again takes it out of the first
    expect(addPair(p, "LVDS_A", "USB_DN").diffPairs).toEqual([{ name: "LVDS_A", p: "LVDS_A", n: "USB_DN" }])
  })

  it("reads, writes and syncs the entries, and follows a renamed net", () => {
    const p = addPair(labelled(["A1", "A2"]), "A1", "A2", "A")
    const back = parseProjectFile(serializeProject(p), { id: p.id, createdAt: 0, updatedAt: 0 })
    expect(back.diffPairs).toEqual([{ name: "A", p: "A1", n: "A2" }])
    expect(normalizeDiffPairs([{ name: "x", p: "a", n: "a" }, { name: "y", p: "b", n: "c", off: true }, { name: "z", p: "b", n: "d" }, "junk"])).toEqual([{ name: "y", p: "b", n: "c", off: true }])
    expect(normalizeDiffPairs([])).toBeUndefined()
    expect(projectChanges(createProject("x"), { ...createProject("x"), diffPairs: [{ name: "A", p: "A1", n: "A2" }] }).length).toBeGreaterThan(0)
    expect(renamePairNets(p, { A1: "B1" }).diffPairs).toEqual([{ name: "A", p: "B1", n: "A2" }])
  })

  it("takes a pair's sizes from its positive net's class, standing in the trace width and clearance where the class sets none", () => {
    const p = labelled(["USB_DP", "USB_DN"])
    const pair = projectPairs(p)[0]
    expect(pairSize(p.rules, pair)).toMatchObject({ width: p.rules.traceWidth, gap: p.rules.clearance, fromClass: false })
    const withClass = runTool(p, "set_net_class", { name: "USB", nets: ["USB_DP", "USB_DN"], diff_pair_width: 0.2, diff_pair_gap: 0.15, max_uncoupled: 2 }).project
    expect(pairSize(withClass.rules, pair)).toEqual({ width: 0.2, gap: 0.15, fromClass: true, className: "USB", maxUncoupled: 2 })
    expect(pairOfNet(projectPairs(withClass), "USB_DN")).toMatchObject({ partner: "USB_DP", positive: false })
  })
})

describe("the coupled route's geometry", () => {
  const gapAlong = (a: Vec2[], b: Vec2[]) => {
    // Each segment of one trace against the same segment of the other: parallel, and their distance apart.
    const out: number[] = []
    for (let i = 0; i + 1 < a.length && i + 1 < b.length; i++) {
      const d = { x: a[i + 1].x - a[i].x, y: a[i + 1].y - a[i].y }
      const e = { x: b[i + 1].x - b[i].x, y: b[i + 1].y - b[i].y }
      const l = Math.hypot(d.x, d.y)
      expect(Math.abs(d.x * e.y - d.y * e.x) / (l * Math.hypot(e.x, e.y))).toBeLessThan(1e-9)
      out.push(Math.abs(((b[i].x - a[i].x) * -d.y + (b[i].y - a[i].y) * d.x) / l))
    }
    return out
  }

  it("keeps the traces exactly the pitch apart along straight and 45° runs and round each bend", () => {
    const center = [
      { x: 0, y: 0 },
      { x: 0, y: 5 },
      { x: 3, y: 8 },
      { x: 10, y: 8 },
      { x: 13, y: 5 },
      { x: 13, y: 0 },
    ]
    for (const d of [0.2, 0.35]) {
      const l = offsetPolyline(center, d)
      const r = offsetPolyline(center, -d)
      expect(l).toHaveLength(center.length)
      const gaps = gapAlong(l, r)
      expect(gaps.length).toBeGreaterThanOrEqual(center.length - 1)
      for (const g of gaps) expect(g).toBeCloseTo(2 * d, 9)
      // every segment parallel to its own
      for (let i = 0; i + 1 < center.length; i++) {
        const a = { x: center[i + 1].x - center[i].x, y: center[i + 1].y - center[i].y }
        const b = { x: l[i + 1].x - l[i].x, y: l[i + 1].y - l[i].y }
        expect(Math.abs(a.x * b.y - a.y * b.x)).toBeLessThan(1e-9)
      }
    }
  })

  it("jogs from pads a pitch apart straight in, and from pads further apart at 45°", () => {
    // USB-C D+ and D- side by side 0.5 mm apart, a pair of 0.2 mm tracks 0.3 mm apart: no jog at all.
    const straight = pairPaths(
      [
        { x: 0, y: 0 },
        { x: 0, y: 6 },
      ],
      0.5,
      { start: { p: { x: -0.25, y: 0 }, n: { x: 0.25, y: 0 } } },
    )
    expect(straight.p).toEqual([
      { x: -0.25, y: 0 },
      { x: -0.25, y: 6 },
    ])
    expect(straight.coupled).toBeCloseTo(6, 9)
    // Pads 1.27 mm apart, the same pair: each jogs in at 45°, then the two run coupled.
    const r = pairPaths(
      [
        { x: 0, y: 0 },
        { x: 0, y: 6 },
        { x: 4, y: 10 },
      ],
      0.5,
      { start: { p: { x: 0.635, y: 0 }, n: { x: -0.635, y: 0 } } },
    )
    expect(r.side).toBe(-1)
    const jog = { x: r.p[1].x - r.p[0].x, y: r.p[1].y - r.p[0].y }
    expect(Math.abs(jog.x)).toBeCloseTo(Math.abs(jog.y), 9)
    expect(r.p[1].x).toBeCloseTo(0.25, 9)
    expect(r.n[1].x).toBeCloseTo(-0.25, 9)
    for (const g of gapAlong(r.p.slice(1), r.n.slice(1))) expect(g).toBeCloseTo(0.5, 9)
    expect(r.coupled).toBeCloseTo(polylineLength([{ x: 0, y: 0.385 }, { x: 0, y: 6 }, { x: 4, y: 10 }]), 9)
  })

  it("lands on the end pads, and says when they are the other way round", () => {
    const center = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ]
    const start = { p: { x: 0, y: 0.25 }, n: { x: 0, y: -0.25 } }
    const ok = pairPaths(center, 0.5, { start, end: { p: { x: 10, y: 0.4 }, n: { x: 10, y: -0.4 } } })
    expect(ok.swapped).toBe(false)
    expect(ok.p[ok.p.length - 1]).toEqual({ x: 10, y: 0.4 })
    expect(ok.n[ok.n.length - 1]).toEqual({ x: 10, y: -0.4 })
    expect(pairPaths(center, 0.5, { start, end: { p: { x: 10, y: -0.4 }, n: { x: 10, y: 0.4 } } }).swapped).toBe(true)
  })

  it("trims a polyline at both ends", () => {
    expect(trimPolyline([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }], 1, 1)).toEqual([{ x: 1, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }])
    expect(trimPolyline([{ x: 0, y: 0 }, { x: 1, y: 0 }], 0.6, 0.6)).toBeNull()
  })
})

describe("the pair checks", () => {
  const t = (id: string, layer: Trace["layer"], width: number, ...points: [number, number][]): Trace => ({ id, layer, width, points: points.map(([x, y]) => ({ x, y })) })
  const pair = { name: "D", p: "DP", n: "DN", by: "name" as const }

  it("measures the coupled and uncoupled length and the gap of a coupled run", () => {
    const p = [t("p", "top", 0.2, [0, 0.25], [10, 0.25], [12, 3])]
    const n = [t("n", "top", 0.2, [0, -0.25], [10, -0.25])]
    const m = measurePair(pair, 0.3, p, n)
    expect(m.length.p).toBeCloseTo(10 + Math.hypot(2, 2.75), 9)
    expect(m.uncoupled.p).toBeCloseTo(Math.hypot(2, 2.75), 9)
    expect(m.uncoupled.n).toBeCloseTo(0, 9)
    expect(m.worst!.gap).toBeCloseTo(0.3, 9)
    // Further apart than twice the gap is not coupled at all.
    expect(measurePair(pair, 0.1, p, n).uncoupled.n).toBeCloseTo(10, 9)
  })

  it("reports a gap off the class's and an uncoupled length over its limit, and the pair keeps its gap rather than the clearance", () => {
    let p = labelled(["DP", "DN"])
    p = runTool(p, "set_net_class", { name: "USB", nets: ["DP", "DN"], diff_pair_width: 0.2, diff_pair_gap: 0.2, max_uncoupled: 1 }).project
    const conn = getConnectivity(p)
    const id = (name: string) => conn.nets.find((x) => x.name === name)!.id
    const traces = [t("p", "top", 0.2, [0, 0.25], [10, 0.25], [12, 3]), t("n", "top", 0.2, [0, -0.25], [10, -0.25])]
    const traceNet = new Map([
      ["p", id("DP")],
      ["n", id("DN")],
    ])
    const found = pairFindings({ ...p, traces }, conn.nets, traceNet)
    expect(found.map((f) => f.kind).sort()).toEqual(["diff-pair-gap", "diff-pair-uncoupled"])
    expect(found.find((f) => f.kind === "diff-pair-gap")!.message).toBe("Pair D (DP, DN): gap 0.3 mm where its class USB wants 0.2 mm")
    expect(found.find((f) => f.kind === "diff-pair-uncoupled")!.message).toMatch(/^Pair D: DP runs 3.4 mm uncoupled, over the 1 mm its class USB allows$/)
    // At the class's gap, and within its limit: nothing. A project from KiCad has no gap check.
    const good = [t("p", "top", 0.2, [0, 0.2], [10, 0.2]), t("n", "top", 0.2, [0, -0.2], [10, -0.2])]
    expect(pairFindings({ ...p, traces: good }, conn.nets, traceNet)).toEqual([])
    expect(pairFindings({ ...p, traces }, conn.nets, traceNet, { gap: false }).map((f) => f.kind)).toEqual(["diff-pair-uncoupled"])
    // The two nets of the pair keep the gap from each other, never under the board's minimum.
    const gap = pairGapClearance(p.rules, conn.nets, p.diffPairs, 0.1)!
    expect(gap("DP", "DN")).toBe(0.2)
    expect(gap("DP", "GND")).toBeUndefined()
    expect(pairGapClearance(p.rules, conn.nets, p.diffPairs, 0.25)!("DN", "DP")).toBe(0.25)
  })

  it("lets a coupled pair at its gap pass the clearance check where the gap is under the clearance", () => {
    let p = labelled(["DP", "DN"])
    p = runTool(p, "set_net_class", { name: "USB", nets: ["DP", "DN"], clearance: 0.2, diff_pair_width: 0.2, diff_pair_gap: 0.12 }).project
    const conn = getConnectivity(p)
    expect(conn.nets.find((x) => x.name === "DP")!.pins.length).toBeGreaterThan(0)
    // Two tracks 0.12 mm apart, each from a pad of its own net: no clearance error between them.
    const routed: Project = { ...p, traces: [t("p", "top", 0.2, [30, 30.16], [40, 30.16]), t("n", "top", 0.2, [30, 29.84], [40, 29.84])].map((x, i) => ({ ...x, net: i ? "DN" : "DP" })) }
    const a = analyzePcbOnce(routed, getConnectivity(routed))
    expect(a.violations.filter((v) => v.kind === "clearance")).toEqual([])
    // Without the pair (taken apart), the same tracks are too close.
    const apart = removePair(routed, projectPairs(routed)[0])
    expect(analyzePcbOnce(apart, getConnectivity(apart)).violations.some((v) => v.kind === "clearance")).toBe(true)
  })
})

/** A project whose nets are named `names`, each on a pin of its own resistor (two pins: the other on GND), placed on the board. */
function labelled(names: string[]): Project {
  let p = createProject("pairs")
  for (const [i] of names.entries()) p = runTool(p, "add_component", { part_id: "resistor", x: i * 5, y: 0 }).project
  const refs = p.components.filter((c) => c.ref.startsWith("R")).map((c) => c.ref)
  names.forEach((n, i) => {
    p = runTool(p, "connect", { pins: [`${refs[i]}.1`], net_name: n }).project
  })
  return p
}
