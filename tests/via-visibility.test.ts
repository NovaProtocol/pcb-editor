import { beforeEach, describe, expect, it } from "vitest"
import { hitTest } from "../src/editor/pcb/PcbEditor"
import { stitchingVias, viaShown } from "../src/editor/pcb/viaRoles"
import { computeConnectivity } from "../src/model/connectivity"
import { moveVias } from "../src/model/layerOps"
import { analyzePcb, type CopperItem } from "../src/model/pcb"
import { settleEdit } from "../src/model/settleEdit"
import { removeStitching, stitchVias } from "../src/model/stitch"
import type { Project, Via } from "../src/model/types"
import { useUi } from "../src/store/uiStore"
import { built } from "./built"

// Routing vias and stitching vias are shown, hidden and drawn apart in the PCB view (a user's request, December 2026). A stitching via is the
// stitcher's own (`Via.net`) or one on a net (`routedNet`) that no track and no pad touches; a hidden via is not picked.

/** A click's reach on the board, in mm. */
const TOL = 0.1

const itemsOf = (p: Project): CopperItem[] => analyzePcb(p, computeConnectivity(p)).items

const robot = built("esp32-robot")
const robotItems = itemsOf(robot)

/** A via of `p` nothing else is under, by kind: the click on its middle picks it with every via shown. */
function lonelyVia(p: Project, items: CopperItem[], stitching: boolean): Via {
  const kinds = stitchingVias(p, items)
  for (const v of p.vias) {
    if (kinds.has(v.id) !== stitching) continue
    const h = hitTest(p, v, TOL, "top", items)
    if (h?.type === "via" && h.id === v.id) return v
  }
  throw new Error(`no ${stitching ? "stitching" : "routing"} via to click`)
}

beforeEach(() => {
  useUi.setState({ layers: { ...useUi.getState().layers, top: true, bottom: true, vias: true, stitchingVias: true }, hiddenCopper: {} })
})

describe("telling stitching vias from routing vias", () => {
  const kinds = stitchingVias(robot, robotItems)

  it("counts every via the stitcher laid as stitching", () => {
    const laid = robot.vias.filter((v) => v.net)
    expect(laid.length).toBeGreaterThan(0)
    for (const v of laid) expect(kinds.has(v.id)).toBe(true)
  })

  it("counts every via a routed track reaches as routing", () => {
    const routed = robot.vias.filter((v) => !v.net)
    expect(routed.length).toBeGreaterThan(0)
    for (const v of routed) expect(kinds.has(v.id), v.id).toBe(false)
  })

  it("counts a via on a net that nothing touches as stitching, one on no net or in a pad as routing", () => {
    const pad = robotItems.find((it): it is Extract<CopperItem, { kind: "pad" }> => it.kind === "pad" && it.layers.includes("top") && it.layers.includes("bottom"))!
    const free = { x: robot.board.width + 50, y: robot.board.height + 50 }
    const p: Project = {
      ...robot,
      vias: [
        ...robot.vias,
        { id: "v-on-gnd", ...free, diameter: 0.6, drill: 0.3, routedNet: "GND" },
        // One just put down with the via tool, to route to: hiding stitching vias must not hide it.
        { id: "v-new", x: free.x + 5, y: free.y, diameter: 0.6, drill: 0.3 },
        { id: "v-in-pad", x: pad.pad.x, y: pad.pad.y, diameter: 0.6, drill: 0.3, routedNet: "GND" },
      ],
    }
    const k = stitchingVias(p, itemsOf(p))
    expect(k.has("v-on-gnd")).toBe(true)
    expect(k.has("v-new")).toBe(false)
    expect(k.has("v-in-pad")).toBe(false)
  })

  it("counts a stitcher's via a track is drawn onto as routing", () => {
    const v = robot.vias.find((x) => x.net)!
    const p: Project = { ...robot, traces: [...robot.traces, { id: "t-onto-stitch", layer: "top", width: 0.25, points: [{ x: v.x - 2, y: v.y }, { x: v.x, y: v.y }] }] }
    expect(stitchingVias(p, itemsOf(p)).has(v.id)).toBe(false)
  })

  it("is found again when the copper changes, and kept while it does not", () => {
    const p: Project = { ...robot, vias: robot.vias.filter((v) => !v.net) }
    const first = stitchingVias(p, itemsOf(p))
    expect(first.size).toBe(0)
    // A new analysis of the same copper (the worker's, after the page's), and an edit of the schematic, keep it.
    expect(stitchingVias(p, itemsOf(p))).toBe(first)
    expect(stitchingVias({ ...p, name: "renamed", wires: [] }, itemsOf(p))).toBe(first)
    expect(stitchingVias(robot, robotItems)).toEqual(kinds)
  })
})

describe("showing vias by kind", () => {
  it("shows each kind by its own switch", () => {
    const k = () => new Set(["s"])
    expect(viaShown({ vias: true, stitchingVias: false }, k, "s")).toBe(false)
    expect(viaShown({ vias: true, stitchingVias: false }, k, "r")).toBe(true)
    expect(viaShown({ vias: false, stitchingVias: true }, k, "s")).toBe(true)
    expect(viaShown({ vias: false, stitchingVias: true }, k, "r")).toBe(false)
  })

  it("does not sort the vias while both kinds are shown or both hidden", () => {
    const k = () => {
      throw new Error("sorted")
    }
    expect(viaShown({ vias: true, stitchingVias: true }, k, "s")).toBe(true)
    expect(viaShown({ vias: false, stitchingVias: false }, k, "s")).toBe(false)
  })

  it("does not pick a routing via while routing vias are hidden", () => {
    const v = lonelyVia(robot, robotItems, false)
    useUi.setState({ layers: { ...useUi.getState().layers, vias: false } })
    const h = hitTest(robot, v, TOL, "top", robotItems)
    expect(h?.type === "via" && h.id === v.id).toBe(false)
    useUi.setState({ layers: { ...useUi.getState().layers, vias: true, stitchingVias: false } })
    expect(hitTest(robot, v, TOL, "top", robotItems)).toMatchObject({ type: "via", id: v.id })
  })

  it("does not pick a stitching via while stitching vias are hidden", () => {
    const v = lonelyVia(robot, robotItems, true)
    useUi.setState({ layers: { ...useUi.getState().layers, stitchingVias: false } })
    const h = hitTest(robot, v, TOL, "top", robotItems)
    expect(h?.type === "via" && h.id === v.id).toBe(false)
    useUi.setState({ layers: { ...useUi.getState().layers, stitchingVias: true, vias: false } })
    expect(hitTest(robot, v, TOL, "top", robotItems)).toMatchObject({ type: "via", id: v.id })
  })
})

describe("a stitching via a track is drawn onto", () => {
  const v = robot.vias.find((x) => x.net === "GND")!
  const drawn: Project = { ...robot, traces: [...robot.traces, { id: "t-onto-stitch", layer: "top", width: 0.25, points: [{ x: v.x - 2, y: v.y }, { x: v.x, y: v.y }] }] }
  const settled = settleEdit(robot, drawn)
  const adopted = settled.vias.find((x) => x.id === v.id)!

  it("becomes a routing via of its net, the stitcher's no longer", () => {
    expect(adopted.net).toBeUndefined()
    expect(adopted.routedNet).toBe("GND")
    expect(stitchingVias(settled, itemsOf(settled)).has(v.id)).toBe(false)
  })

  it("stays when the stitching is removed or laid again, so the track keeps its end", () => {
    expect(removeStitching(settled, "GND").vias.some((x) => x.id === v.id)).toBe(true)
    expect(stitchVias(settled, "GND").project.vias.some((x) => x.id === v.id)).toBe(true)
  })

  it("leaves the other stitching vias, and an edit that draws no track, alone", () => {
    expect(settled.vias.filter((x) => x.net === "GND")).toHaveLength(robot.vias.filter((x) => x.net === "GND").length - 1)
    const renamed = { ...robot, name: "renamed" }
    expect(settleEdit(robot, renamed).vias).toBe(robot.vias)
  })
})

describe("dragging a via", () => {
  it("moves it with the ends of the tracks on it", () => {
    const t = robot.traces.find((x) => robot.vias.some((w) => !w.net && x.points.at(-1)!.x === w.x && x.points.at(-1)!.y === w.y))!
    const end = t.points.at(-1)!
    const v = robot.vias.find((w) => w.x === end.x && w.y === end.y)!
    const moved = moveVias(robot, [v.id], 0.5, -0.25)
    expect(moved.vias.find((w) => w.id === v.id)).toMatchObject({ x: v.x + 0.5, y: v.y - 0.25 })
    const after = moved.traces.find((x) => x.id === t.id)!
    expect(after.points.at(-1)).toEqual({ x: v.x + 0.5, y: v.y - 0.25 })
    expect(after.points[0]).toEqual(t.points[0])
    expect(moveVias(robot, [v.id], 0, 0)).toBe(robot)
  })
})
