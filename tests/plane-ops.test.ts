import { describe, expect, it } from "vitest"
import { computeConnectivity } from "../src/model/connectivity"
import { setCopperLayer, setCopperLayerCount } from "../src/model/layerOps"
import { analyzePcb } from "../src/model/pcb"
import {
  applyLayerTemplate,
  currentLayerTemplate,
  groundNet,
  groundNetOf,
  LAYER_TEMPLATES,
  mainSupplyNet,
  mainSupplyNetOf,
  pourGroundEverywhere,
  pourNet,
  removeWholeBoardPours,
  splitPlaneZone,
  splitPriority,
} from "../src/model/planeOps"
import { planeLayers } from "../src/model/planes"
import { copperLayers, layerLabel, layerType } from "../src/model/stack"
import { stitchCount, stitchVias } from "../src/model/stitch"
import type { CopperLayer, Net, Project } from "../src/model/types"
import { isWholeBoardPour, polygonPath } from "../src/model/zones"
import { built } from "./built"

// Planes as whole-board actions (`model/planeOps.ts`): layer templates that type and pour the planes, ground on every layer it belongs on,
// the whole-board pours taken off again, and a split drawn over a plane. Read from the shipped ESP32 example (two layers, GND poured and stitched).

const esp32 = () => built("esp32-robot")
const pours = (p: Project) =>
  p.zones
    .filter(isWholeBoardPour)
    .map((z) => `${z.net}@${z.layer}`)
    .sort()
const errors = (p: Project) => analyzePcb(p, computeConnectivity(p)).violations.filter((v) => v.severity === "error")
const net = (name: string, pins: number, power = false): Net => ({ id: name, name, named: true, pins: Array.from({ length: pins }, (_, i) => ({ componentId: `c${i}`, pin: "1" })), ...(power && { power: { text: name, local: false } }) })
/** The example with no whole-board pour and no stitching. */
const bare = (p: Project): Project => ({ ...p, zones: p.zones.filter((z) => !isWholeBoardPour(z)), vias: p.vias.filter((v) => !v.net) })

describe("the board's ground and main supply", () => {
  it("finds GND and the most connected supply on the ESP32 board", () => {
    expect(groundNet(esp32())).toBe("GND")
    // 3V3 and 5V both have 11 pins: the logic supply wins the tie.
    expect(mainSupplyNet(esp32())).toBe("3V3")
  })

  it("never takes a ground for the supply, and goes by pins first", () => {
    expect(mainSupplyNetOf([net("GND", 40), net("VCC", 9), net("3V3", 4)])).toBe("VCC")
    expect(mainSupplyNetOf([net("AGND", 40), net("+5V", 3), net("SDA", 30)])).toBe("+5V")
    expect(mainSupplyNetOf([net("VSS", 12), net("SCL", 3)])).toBeNull()
    // A net a power symbol names counts too.
    expect(mainSupplyNetOf([net("V_LOGIC", 6, true), net("GND", 6, true)])).toBe("V_LOGIC")
    expect(groundNetOf([net("VSS", 3), net("GND", 0)])).toBe("VSS")
    expect(groundNetOf([net("SDA", 3)])).toBeNull()
  })
})

describe("layer templates", () => {
  it("offers the usual stackups, each with as many roles as layers", () => {
    expect(LAYER_TEMPLATES.map((t) => t.label)).toEqual([
      "Signal · GND · Power · Signal",
      "Signal · GND · GND · Signal",
      "Signal · GND · Signal · Signal · Power · Signal",
      "Signal · GND · Signal · Power · GND · Signal",
      "Signal · GND · Signal · GND · Power · Signal · GND · Signal",
    ])
    for (const t of LAYER_TEMPLATES) expect(t.roles.length, t.id).toBe(t.count)
    expect(new Set(LAYER_TEMPLATES.map((t) => t.id)).size).toBe(LAYER_TEMPLATES.length)
  })

  it("makes a four-layer board with a GND and a 3V3 plane, typed, named and poured", () => {
    const p = esp32()
    const next = applyLayerTemplate(p, "4-sgps")
    const layers = copperLayers(next.board)
    expect(layers).toEqual(["top", "in1", "in2", "bottom"])
    expect(layers.map((l) => layerLabel(next.board, l))).toEqual(["Top", "GND", "3V3", "Bottom"])
    expect(layers.map((l) => layerType(next.board, l))).toEqual(["signal", "power", "power", "signal"])
    expect(pours(next)).toEqual(["3V3@in2", "GND@bottom", "GND@in1", "GND@top"])
    expect([...planeLayers(next)].sort()).toEqual(["in1", "in2"])
    // The parts, traces and stitching are left as they were, and the board passes its checks.
    expect(next.traces).toEqual(p.traces)
    expect(stitchCount(next, "GND")).toBe(stitchCount(p, "GND"))
    expect(errors(next)).toEqual([])
    expect(currentLayerTemplate(next)?.id).toBe("4-sgps")
    expect(currentLayerTemplate(p)).toBeNull()
  })

  it("adds no second pour when applied again, and changes nothing for an unknown template", () => {
    const once = applyLayerTemplate(esp32(), "4-sgps")
    expect(pours(applyLayerTemplate(once, "4-sgps"))).toEqual(pours(once))
    expect(applyLayerTemplate(once, "nope")).toBe(once)
  })

  it("takes the nets it is given, and leaves a power plane unpoured with no supply", () => {
    const p = applyLayerTemplate(esp32(), "4-sgps", { power: "5V" })
    expect(layerLabel(p.board, "in2")).toBe("5V")
    expect(pours(p)).toContain("5V@in2")
    const none = applyLayerTemplate(esp32(), "4-sgps", { power: null })
    expect(layerLabel(none.board, "in2")).toBe("Power")
    expect(layerType(none.board, "in2")).toBe("power")
    expect(pours(none).filter((z) => z.endsWith("@in2"))).toEqual([])
  })

  it("moves from one template to another: the old plane's pour goes, a plane that becomes a signal layer is one again", () => {
    const four = applyLayerTemplate(esp32(), "4-sgps")
    const gg = applyLayerTemplate(four, "4-sggs")
    expect(pours(gg)).toEqual(["GND@bottom", "GND@in1", "GND@in2", "GND@top"])
    const six = applyLayerTemplate(four, "6-sgssps")
    expect(copperLayers(six.board)).toEqual(["top", "in1", "in2", "in3", "in4", "bottom"])
    expect(copperLayers(six.board).map((l) => layerType(six.board, l))).toEqual(["signal", "power", "signal", "signal", "power", "signal"])
    expect(layerLabel(six.board, "in2")).toBe("Inner 2")
    expect(pours(six)).toEqual(["3V3@in4", "GND@bottom", "GND@in1", "GND@top"])
    const eight = applyLayerTemplate(esp32(), "8-sgsgpsgs")
    expect(pours(eight).filter((z) => !z.endsWith("@top") && !z.endsWith("@bottom"))).toEqual(["3V3@in4", "GND@in1", "GND@in3", "GND@in6"])
  })
})

describe("ground on every layer", () => {
  it("pours the two layers of a two-layer board and stitches them", () => {
    const res = pourGroundEverywhere(bare(esp32()))
    expect(res.layers).toEqual(["top", "bottom"])
    expect(res.added).toBeGreaterThan(0)
    expect(pours(res.project)).toEqual(["GND@bottom", "GND@top"])
  })

  it("pours the planes too, never another net's plane, and stitches through the supply plane", () => {
    const four = applyLayerTemplate(bare(esp32()), "4-sgps", { ground: null })
    expect(pours(four)).toEqual(["3V3@in2"])
    const res = pourGroundEverywhere(four)
    expect(res.layers).toEqual(["top", "in1", "bottom"])
    expect(pours(res.project)).toEqual(["3V3@in2", "GND@bottom", "GND@in1", "GND@top"])
    expect(res.added).toBeGreaterThan(0)
    expect(errors(res.project)).toEqual([])
    // Nothing left to pour: the same project.
    const again = pourGroundEverywhere(res.project)
    expect(again.layers).toEqual([])
    expect(again.project).toBe(res.project)
  })

  it("leaves inner signal layers alone and pours an empty power layer", () => {
    const four = setCopperLayerCount(bare(esp32()), 4).project
    expect(pourGroundEverywhere(four).layers).toEqual(["top", "bottom"])
    const typed = setCopperLayer(four, "in2", { type: "power" })
    expect(pourGroundEverywhere(typed).layers).toEqual(["top", "in2", "bottom"])
  })

  it("changes nothing without a ground net", () => {
    const p = bare(esp32())
    expect(pourGroundEverywhere(p, null).project).toBe(p)
  })

  it("stitches through a supply plane: the plane is filled again round each via", () => {
    const four = applyLayerTemplate(esp32(), "4-sgps")
    const res = stitchVias(four, "GND")
    expect(res.added).toBeGreaterThan(20)
    expect(res.project.zones).toBe(four.zones)
    expect(errors(res.project)).toEqual([])
  })
})

describe("removing the whole-board pours", () => {
  it("takes the pours and their stitching, and leaves polygon zones, keepouts and other vias", () => {
    const four = applyLayerTemplate(esp32(), "4-sgps")
    const square = [polygonPath([{ x: -5, y: -5 }, { x: 5, y: -5 }, { x: 5, y: 5 }, { x: -5, y: 5 }])]
    const p: Project = {
      ...four,
      zones: [...four.zones, { id: "zp", net: "5V", layer: "in2", outline: square, priority: 1 }, { id: "zk", net: "", layer: "top", outline: square, keepout: { tracks: true } }],
      vias: [...four.vias, { id: "vx", x: 0, y: 0, diameter: 0.6, drill: 0.3, net: "VBAT" }],
    }
    const routing = p.vias.filter((v) => !v.net).length
    const res = removeWholeBoardPours(p)
    expect(res.pours).toBe(4)
    expect(res.vias).toBe(stitchCount(p, "GND"))
    expect(res.project.zones.map((z) => z.id)).toEqual(["zp", "zk"])
    expect(res.project.vias.filter((v) => !v.net).length).toBe(routing)
    expect(stitchCount(res.project, "VBAT")).toBe(1)
    expect(stitchCount(res.project, "GND")).toBe(0)
    const none = removeWholeBoardPours(res.project)
    expect(none.project).toBe(res.project)
  })

  it("pours one net on one layer, once", () => {
    const p = esp32()
    const next = pourNet(p, "3V3", "bottom")
    expect(pours(next)).toContain("3V3@bottom")
    expect(pourNet(next, "3V3", "bottom")).toBe(next)
    expect(pourNet(p, "3V3", "in5" as CopperLayer)).toBe(p)
  })
})

describe("split planes", () => {
  const pts = [
    { x: 10, y: 10 },
    { x: 30, y: 10 },
    { x: 30, y: 30 },
    { x: 10, y: 30 },
  ]

  it("draws the split on the plane's layer, above every zone there", () => {
    const four = applyLayerTemplate(esp32(), "4-sgps")
    expect(splitPriority(four, "in2")).toBe(1)
    const res = splitPlaneZone(four, "in2", "5V", pts)!
    expect(res.zone).toMatchObject({ net: "5V", layer: "in2", priority: 1 })
    expect(res.zone.outline).toHaveLength(1)
    expect(res.project.zones.at(-1)).toBe(res.zone)
    expect(splitPriority(res.project, "in2")).toBe(2)
    expect(splitPriority(res.project, "in1")).toBe(1)
    const second = splitPlaneZone(res.project, "in2", "VBAT", pts.map((p) => ({ x: p.x - 30, y: p.y })))!
    expect(second.zone.priority).toBe(2)
    // The plane keeps out of the split: no checks fail.
    expect(errors(second.project)).toEqual([])
  })

  it("takes a priority it is given, and makes nothing of a line", () => {
    const four = applyLayerTemplate(esp32(), "4-sgps")
    expect(splitPlaneZone(four, "in2", "5V", pts, 7)!.zone.priority).toBe(7)
    expect(splitPlaneZone(four, "in2", "5V", [pts[0], pts[1], { x: 50, y: 10 }])).toBeNull()
  })
})
