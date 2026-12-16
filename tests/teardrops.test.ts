import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { writeKicadBoard } from "../src/export/kicadBoard"
import { gerberCopper } from "../src/export/gerber"
import { getConnectivity } from "../src/model/connectivityCache"
import { analyzePcbOnce } from "../src/model/pcb"
import { pointInPolygon } from "../src/model/polygonHits"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import { normalizeRules } from "../src/model/rules"
import { settleEdit } from "../src/model/settleEdit"
import {
  DEFAULT_TEARDROPS,
  isMadeTeardrop,
  setPadTeardrops,
  setTeardropRules,
  setViaTeardrops,
  teardropCount,
  teardropOutline,
  withTeardrops,
} from "../src/model/teardrops"
import type { Project, Vec2, Zone } from "../src/model/types"
import { polygonPath, zoneRings } from "../src/model/zones"
import { built } from "./built"

const STRAIGHT = { ...DEFAULT_TEARDROPS, curved: false }
const circle = (c: Vec2, r: number) => (p: Vec2) => Math.hypot(p.x - c.x, p.y - c.y) <= r
const on = (p: Project, patch = {}) => settleEdit(p, setTeardropRules(p, { pads: true, vias: true, ...patch }))
const made = (p: Project) => p.zones.filter(isMadeTeardrop)
const errors = (p: Project) =>
  analyzePcbOnce(p, getConnectivity(p))
    .violations.filter((v) => v.severity === "error")
    .map((v) => `${v.kind}: ${v.message}`)

describe("the shape of a teardrop", () => {
  it("flares from the pad's size down to the track, half the pad's size past its edge", () => {
    const ring = teardropOutline([{ x: 0, y: 0 }, { x: 5, y: 0 }], 0.2, circle({ x: 0, y: 0 }, 0.5), { x: 0, y: 0 }, 1, STRAIGHT)!
    expect(ring).not.toBeNull()
    expect(Math.max(...ring.map((p) => p.x))).toBeCloseTo(1, 3)
    expect(Math.max(...ring.map((p) => Math.abs(p.y)))).toBeCloseTo(0.5, 3)
    // A straight side: at 0.7 mm along, 0.1 + 0.4 x 0.3 off the track's centre.
    expect(pointInPolygon(ring, { x: 0.7, y: 0.2 })).toBe(true)
    expect(pointInPolygon(ring, { x: 0.7, y: 0.25 })).toBe(false)
    // The tip is as wide as the track.
    expect(pointInPolygon(ring, { x: 0.99, y: 0.09 })).toBe(true)
    expect(pointInPolygon(ring, { x: 0.99, y: 0.12 })).toBe(false)
  })

  it("curves in to meet the track, with less copper than a straight one", () => {
    const ring = teardropOutline([{ x: 0, y: 0 }, { x: 5, y: 0 }], 0.2, circle({ x: 0, y: 0 }, 0.5), { x: 0, y: 0 }, 1, DEFAULT_TEARDROPS)!
    expect(pointInPolygon(ring, { x: 0.7, y: 0.2 })).toBe(false)
    expect(pointInPolygon(ring, { x: 0.7, y: 0.13 })).toBe(true)
  })

  it("is capped by the longest and widest, and follows the track's direction", () => {
    const ring = teardropOutline([{ x: 0, y: 0 }, { x: 0, y: -9 }], 0.25, circle({ x: 0, y: 0 }, 2), { x: 0, y: 0 }, 4, STRAIGHT)!
    // 4 mm pad: half is 2 mm long, capped at 1; as wide as the pad, capped at 2.
    expect(Math.min(...ring.map((p) => p.y))).toBeCloseTo(-3, 3)
    expect(Math.max(...ring.map((p) => Math.abs(p.x)))).toBeCloseTo(1, 3)
  })

  it("makes none where it adds nothing or does not fit", () => {
    const pad = circle({ x: 0, y: 0 }, 0.3)
    // A track as wide as 90% of the pad.
    expect(teardropOutline([{ x: 0, y: 0 }, { x: 5, y: 0 }], 0.55, pad, { x: 0, y: 0 }, 0.6, STRAIGHT)).toBeNull()
    // A track that bends as soon as it leaves the pad.
    expect(teardropOutline([{ x: 0, y: 0 }, { x: 0.305, y: 0 }, { x: 0.305, y: 3 }], 0.15, pad, { x: 0, y: 0 }, 0.6, STRAIGHT)).toBeNull()
    // A track that never leaves it.
    expect(teardropOutline([{ x: 0, y: 0 }, { x: 0.1, y: 0 }], 0.15, pad, { x: 0, y: 0 }, 0.6, STRAIGHT)).toBeNull()
  })
})

describe("the board's teardrops", () => {
  const blinker = built("blinker")
  const withDrops = on(blinker)

  it("are made at pads and vias when the rule is switched on, on the nets they join, with no new check errors", () => {
    expect(blinker.rules.teardrops).toBeUndefined()
    expect(made(blinker)).toHaveLength(0)
    const drops = made(withDrops)
    expect(drops.length).toBeGreaterThan(10)
    for (const z of drops) {
      expect(z.teardrop).toBe("padvia")
      expect(z.net).not.toBe("")
      expect(zoneRings(z)[0].length).toBeGreaterThanOrEqual(6)
    }
    expect(errors(withDrops)).toEqual(errors(blinker))
  })

  it("are left as they are by an edit that moves nothing they join, the very same objects", () => {
    expect(withTeardrops(withDrops)).toBe(withDrops)
    const renamed = settleEdit(withDrops, { ...withDrops, name: "Renamed" })
    expect(renamed.zones).toBe(withDrops.zones)
  })

  it("follow a track that moves and go with one that is removed", () => {
    const drop = made(withDrops).find((z) => z.id.startsWith("tear0_"))!
    const traceId = drop.id.slice("tear0_".length)
    const trace = withDrops.traces.find((t) => t.id === traceId)!
    // Turn the first segment a little about the pad: the teardrop turns with it.
    const turned = trace.points.map((p, i) => (i === 1 ? { x: p.x + 0.05 * Math.sign(p.y - trace.points[0].y || 1), y: p.y + 0.05 * Math.sign(trace.points[0].x - p.x || 1) } : p))
    const moved = settleEdit(withDrops, { ...withDrops, traces: withDrops.traces.map((t) => (t.id === traceId ? { ...t, points: turned } : t)) })
    const after = moved.zones.find((z) => z.id === drop.id)
    expect(after && JSON.stringify(after.outline)).not.toBe(JSON.stringify(drop.outline))
    const gone = settleEdit(withDrops, { ...withDrops, traces: withDrops.traces.filter((t) => t.id !== traceId) })
    expect(gone.zones.some((z) => z.id.endsWith(`_${traceId}`))).toBe(false)
    expect(made(gone).length).toBeLessThan(made(withDrops).length)
  })

  it("go when the rule is switched off, and only where pads or vias are on", () => {
    expect(made(settleEdit(withDrops, setTeardropRules(withDrops, { pads: false, vias: false })))).toHaveLength(0)
    const viaIds = new Set(withDrops.vias.map((v) => v.id))
    const padsOnly = on(blinker, { vias: false })
    const viasOnly = on(blinker, { pads: false })
    expect(made(padsOnly).length + made(viasOnly).length).toBe(made(withDrops).length)
    expect(made(padsOnly).length).toBeGreaterThan(0)
    expect(viaIds.size).toBeGreaterThan(0)
  })

  it("keep a pad's or a via's own choice", () => {
    const drop = made(withDrops)[0]
    const trace = withDrops.traces.find((t) => drop.id.endsWith(`_${t.id}`))!
    const end = drop.id.startsWith("tear0_") ? trace.points[0] : trace.points[trace.points.length - 1]
    const via = withDrops.vias.find((v) => Math.hypot(v.x - end.x, v.y - end.y) <= v.diameter / 2)
    if (via) {
      const off = settleEdit(withDrops, setViaTeardrops(withDrops, [via.id], false))
      expect(off.zones.some((z) => z.id === drop.id)).toBe(false)
      // With the board's rule off, a via that asks for them still has them.
      const lone = settleEdit(blinker, setViaTeardrops(blinker, [via.id], true))
      expect(made(lone).some((z) => z.id === drop.id)).toBe(true)
      return
    }
    // The pad the track ends on, by its place in its part's land.
    const analysis = analyzePcbOnce(withDrops, getConnectivity(withDrops))
    const pad = analysis.items.find((it) => it.kind === "pad" && it.layers.includes(trace.layer) && Math.hypot(it.pad.x - end.x, it.pad.y - end.y) < 1e-3)!
    const [, componentId, index] = pad.id.split(":")
    const off = settleEdit(withDrops, setPadTeardrops(withDrops, componentId, Number(index), false))
    expect(off.zones.some((z) => z.id === drop.id)).toBe(false)
    const lone = settleEdit(blinker, setPadTeardrops(blinker, componentId, Number(index), true))
    expect(made(lone).some((z) => z.id === drop.id)).toBe(true)
  })

  it("take the place of teardrops brought in from KiCad once switched on, and leave a locked one", () => {
    const drop = made(withDrops)[0]
    const imported: Zone = { ...drop, id: "z1", uuid: "0".repeat(32) }
    const locked: Zone = { ...drop, id: "z2", locked: true }
    const kicad: Project = { ...blinker, zones: [...blinker.zones, imported, locked] }
    // Off: an edit leaves them.
    const edited = settleEdit(kicad, { ...kicad, traces: kicad.traces.slice(0, -1) })
    expect(edited.zones.some((z) => z.id === "z2")).toBe(true)
    expect(teardropCount(edited)).toMatchObject({ made: 0 })
    // On: the editor's take the place of the unlocked one.
    const switched = on(kicad)
    expect(switched.zones.some((z) => z.id === "z1")).toBe(false)
    expect(switched.zones.some((z) => z.id === "z2")).toBe(true)
    expect(teardropCount(switched)).toEqual({ made: made(withDrops).length, other: 1 })
  })

  it("are plotted as copper and written to KiCad as teardrop zones", () => {
    const fills = (p: Project) => analyzePcbOnce(p, getConnectivity(p)).zoneFills
    const regions = (p: Project) => (gerberCopper(p, "top", fills(p)).match(/G36/g) ?? []).length
    expect(regions(withDrops)).toBeGreaterThan(regions(blinker))
    const text = writeKicadBoard(withDrops).text
    expect((text.match(/\(attr \(teardrop \(type padvia\)\)\)/g) ?? []).length).toBe(made(withDrops).length)
  })
})

describe("the stored rule", () => {
  it("is read back as it was written, sizes repaired to the defaults", () => {
    const p = setPadTeardrops(setTeardropRules(built("mcu"), { pads: true, lengthRatio: 0.7, curved: true }), built("mcu").components[0].id, 1, false)
    const back = parseProjectFile(serializeProject(p), { id: p.id })
    expect(back.rules.teardrops).toEqual({ ...DEFAULT_TEARDROPS, vias: false, lengthRatio: 0.7 })
    expect(back.components[0].teardrops).toEqual({ "1": false })
    expect(normalizeRules({ teardrops: { pads: "yes", lengthRatio: -1, maxWidth: 3 } } as never).teardrops).toEqual({ ...DEFAULT_TEARDROPS, pads: false, vias: false, curved: false, maxWidth: 3 })
    expect(normalizeRules({ teardrops: 7 } as never).teardrops).toBeUndefined()
  })
})

describe("Sakura", () => {
  it("switches them on with set_design_rules, and reads them back as a count, not as zones", () => {
    const p = built("blinker")
    const out = runTool(p, "set_design_rules", { teardrops: true, teardrop_length: 0.6 })
    expect(out.isError).toBe(false)
    const n = made(out.project).length
    expect(n).toBeGreaterThan(0)
    expect(out.result).toContain(`${n} teardrops on the board`)
    expect(out.project.rules.teardrops).toMatchObject({ pads: true, vias: true, lengthRatio: 0.6 })
    const design = JSON.parse(runTool(out.project, "get_design", {}).result) as { design_rules_mm: { teardrops?: string }; zones?: { id: string }[] }
    expect(design.design_rules_mm.teardrops).toBe(`on pads and vias, 0.6 long, 1 wide: ${n} on the board`)
    expect(design.zones?.some((z) => z.id.startsWith("tear")) ?? false).toBe(false)
    expect(runTool(out.project, "set_design_rules", { teardrop_width: 5 }).isError).toBe(true)
    const off = runTool(out.project, "set_design_rules", { teardrops: false })
    expect(made(off.project)).toHaveLength(0)
    expect(off.result).toContain("teardrops off")
  })

  it("tells them from pours: no pour note for a track left dangling from a pad, and no teardrop named when a pour is removed", () => {
    const p = built("esp32-robot")
    // Part-routed: tracks that leave a pad and end nowhere yet, each with a teardrop of its net there.
    const part = settleEdit(p, { ...p, traces: p.traces.filter((_, i) => i % 2 === 0) })
    const out = runTool(part, "set_design_rules", { teardrops: true })
    expect(made(out.project).length).toBeGreaterThan(0)
    const noted = [...out.result.matchAll(/The (\S+) pour does not join/g)].map((m) => m[1])
    expect(noted.filter((net) => !out.project.zones.some((z) => z.net === net && !z.teardrop))).toEqual([])
    const removed = runTool(out.project, "set_pour", { net: "GND", layer: "top", remove: true })
    expect(removed.isError).toBe(false)
    expect(out.project.zones.some((z) => z.teardrop && z.net === "GND" && z.layer === "top")).toBe(true)
    expect(removed.result).not.toContain("tear")
  })

  it("keeps a board's own zones apart from them in get_design", () => {
    const p = on(built("blinker"))
    const zone: Zone = { id: "keep", net: "", layer: "top", outline: [polygonPath([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }])], keepout: { tracks: true } }
    const design = JSON.parse(runTool({ ...p, zones: [...p.zones, zone] }, "get_design", {}).result) as { zones?: { id: string }[] }
    const ids = design.zones?.map((z) => z.id) ?? []
    expect(ids).toContain("keep")
    expect(ids.some((id) => id.startsWith("tear"))).toBe(false)
  })
})
