import { beforeEach, describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { arrayPlaces, boardClip, boxMiddle, duplicateSpot, pasteOnBoard, placeSelection, type BoardClip } from "../src/model/boardCopy"
import { computeConnectivity, pinKey } from "../src/model/connectivity"
import { pcbCourtyard, pcbPads } from "../src/model/instances"
import { addComponent, addTrace, addVia, connectPins, createProject, labelPin } from "../src/model/ops"
import { drawingOnPage } from "../src/model/paper"
import { analyzePcb, derivedCopperNets } from "../src/model/pcb"
import type { Project } from "../src/model/types"
import { copyBoardSelection, duplicateBoardSelection, hasBoardClip, layOutOtherChannels, makeArray, openArrayDialog, pasteBoardClip } from "../src/editor/pcb/boardClipboard"
import { copyChannelLayout, selectedChannel } from "../src/model/channelLayout"
import { useProjectStore } from "../src/store/projectStore"
import { uiApi } from "../src/store/uiStore"
import { built } from "./built"

const byRef = (p: Project, ref: string) => p.components.find((c) => c.ref === ref)!
const netOf = (p: Project, ref: string, pin: string): string | null => {
  const conn = computeConnectivity(p)
  const id = conn.pinNet.get(pinKey(byRef(p, ref).id, pin))
  return conn.nets.find((n) => n.id === id)?.name ?? null
}
const pinsOn = (p: Project, net: string) => {
  const conn = computeConnectivity(p)
  const n = conn.nets.find((x) => x.name === net)
  return (n?.pins ?? []).map((q) => `${p.components.find((c) => c.id === q.componentId)!.ref}.${q.pin}`).sort()
}
const pad = (p: Project, ref: string, pin: string) => {
  const q = pcbPads(byRef(p, ref)).find((x) => x.pin === pin)!
  return { x: q.x, y: q.y }
}
const copperNet = (p: Project, traceId: string) => {
  const conn = computeConnectivity(p)
  const id = derivedCopperNets(p, conn).traceNet.get(traceId)
  return conn.nets.find((n) => n.id === id)?.name ?? id ?? null
}
const ok = (res: ReturnType<typeof pasteOnBoard>) => {
  if (!res.ok) throw new Error(res.message)
  return res
}
const made = (_p: Project, sel: string[], prefix: string) => sel.filter((s) => s.startsWith(`${prefix}:`)).map((s) => s.slice(prefix.length + 1))

/** A root sheet with a sheet CH used twice, each use with a resistor and a capacitor. */
function channels(): Project {
  let p = createProject("channels")
  p = runTool(p, "add_sheet", { name: "CH" }).project
  p = runTool(p, "add_component", { part_id: "resistor", sheet: "CH", x: 0, y: 0 }).project
  p = runTool(p, "add_component", { part_id: "capacitor", sheet: "CH", x: 5, y: 0 }).project
  p = runTool(p, "add_sheet", { reuse: "CH", name: "CH2" }).project
  return placedAll(p)
}

/** Every part on the board, in a row. */
const placedAll = (p: Project): Project => ({ ...p, components: p.components.map((c, i) => ({ ...c, pcb: { ...c.pcb, x: i * 5, y: 0, placed: true } })) })

/** The blinker's LED (R1 into D1) with the track between them. */
function ledBlock(p: Project): { sel: string[]; trace: string } {
  const r1 = byRef(p, "R1")
  const d1 = byRef(p, "D1")
  const inner = netOf(p, "D1", "1")!
  const trace = p.traces.find((t) => copperNet(p, t.id) === inner)!
  return { sel: [`c:${r1.id}`, `c:${d1.id}`, `t:${trace.id}`], trace: trace.id }
}

describe("pasteOnBoard: parts are new parts of the schematic", () => {
  it("duplicates a routed LED: fresh references on the schematic, the inner net its own, the supply and the driving label kept", () => {
    const p = built("blinker")
    const { sel } = ledBlock(p)
    const clip = boardClip(p, sel)!
    const res = ok(pasteOnBoard(p, clip, [{ dx: 0, dy: 7 }]))
    const q = res.project
    const [r, d] = made(q, res.selection, "c").map((id) => q.components.find((c) => c.id === id)!)
    expect([r.ref, d.ref]).toEqual(["R4", "D2"])
    // On the board where the place says, turned as the original.
    expect(r.pcb).toMatchObject({ x: byRef(p, "R1").pcb.x, y: byRef(p, "R1").pcb.y + 7, rot: byRef(p, "R1").pcb.rot, placed: true })
    // On the schematic beside the original, not on top of anything.
    expect(r.sch).not.toEqual(byRef(p, "R1").sch)
    // The net between R1 and D1 only joins copied pins: the copies get a net of their own, with nothing of the original's on it.
    const inner = netOf(q, "D2", "1")!
    expect(inner).not.toBe(netOf(p, "D1", "1"))
    expect(pinsOn(q, inner)).toEqual(["D2.1", "R4.2"])
    expect(pinsOn(q, netOf(p, "D1", "1")!)).toEqual(["D1.1", "R1.2"])
    // A net named on the schematic that reaches past the copy is joined: the timer's output label and ground.
    expect(netOf(q, "R4", "1")).toBe("U1_OUT")
    expect(netOf(q, "D2", "2")).toBe("GND")
    // The LED's block comes back as a block of the copies.
    expect(q.blocks!.filter((b) => b.components.includes(r.id) && b.components.includes(d.id))).toHaveLength(1)
    // The copied track lands on the copies' net, joins nothing else, and is selected.
    const [t] = made(q, res.selection, "t")
    expect(copperNet(q, t)).toBe(inner)
    expect(res.notes).toEqual([])
  })

  it("renames a label of a net that only joins copied pins, and joins a labelled net that reaches past the copy", () => {
    let p = createProject("labels")
    for (const [i, x] of [0, 10, 20].entries()) p = addComponent(p, "resistor", { sch: { x: x * 0.5, y: 0 }, pcb: { x, y: 0, rot: 0, side: "top", placed: true }, ref: `R${i + 1}` }).project
    const ref = (r: string, pin: string) => ({ componentId: byRef(p, r).id, pin })
    p = labelPin(p, ref("R1", "2"), "MID")
    p = labelPin(p, ref("R2", "1"), "MID")
    p = labelPin(p, ref("R1", "1"), "VIN")
    p = labelPin(p, ref("R3", "1"), "VIN")
    expect(pinsOn(p, "MID")).toEqual(["R1.2", "R2.1"])
    const clip = boardClip(p, [`c:${byRef(p, "R1").id}`, `c:${byRef(p, "R2").id}`])!
    const q = ok(pasteOnBoard(p, clip, [{ dx: 0, dy: 10 }])).project
    expect(pinsOn(q, "MID")).toEqual(["R1.2", "R2.1"])
    expect(pinsOn(q, "MID_2")).toEqual(["R4.2", "R5.1"])
    expect(pinsOn(q, "VIN")).toEqual(["R1.1", "R3.1", "R4.1"])
    // A second paste takes the next free name.
    const again = ok(pasteOnBoard(q, clip, [{ dx: 0, dy: 20 }])).project
    expect(pinsOn(again, "MID_3")).toEqual(["R6.2", "R7.1"])
  })

  it("leaves a pin wired past the copy open and its copper out; ground drawn on another part's port is joined with a port of its own", () => {
    let p = createProject("wired")
    p = addComponent(p, "resistor", { sch: { x: 0, y: 0 }, pcb: { x: 0, y: 0, rot: 0, side: "top", placed: true }, ref: "R1" }).project
    p = addComponent(p, "resistor", { sch: { x: 0, y: -2 }, pcb: { x: 10, y: 0, rot: 0, side: "top", placed: true }, ref: "R2" }).project
    const ref = (r: string, pin: string) => ({ componentId: byRef(p, r).id, pin })
    // R1.1 is wired to R2.1 alone (no name), and R1.2 to R2.2, which a ground port names.
    p = connectPins(p, ref("R1", "1"), ref("R2", "1"))
    p = connectPins(p, ref("R1", "2"), ref("R2", "2"))
    p = runTool(p, "connect", { pins: ["R2.2"], net_name: "GND" }).project
    expect(netOf(p, "R1", "2")).toBe("GND")
    const wired = netOf(p, "R1", "1")!
    p = addTrace(p, { layer: "top", width: 0.25, points: [pad(p, "R1", "1"), { x: pad(p, "R1", "1").x, y: 3 }] }).project
    p = addTrace(p, { layer: "top", width: 0.25, points: [pad(p, "R1", "2"), { x: pad(p, "R1", "2").x, y: -3 }] }).project
    const [unnamed, ground] = p.traces
    expect(copperNet(p, unnamed.id)).toBe(wired)
    const clip = boardClip(p, [`c:${byRef(p, "R1").id}`, `t:${unnamed.id}`, `t:${ground.id}`])!
    const res = ok(pasteOnBoard(p, clip, [{ dx: 0, dy: 8 }]))
    const q = res.project
    expect(netOf(q, "R3", "1")).toBeNull()
    expect(netOf(q, "R3", "2")).toBe("GND")
    // The net R1 and R2 share is as it was: the copy joined nothing nobody drew.
    expect(pinsOn(q, wired)).toEqual(["R1.1", "R2.1"])
    expect(made(q, res.selection, "t")).toHaveLength(1)
    expect(copperNet(q, made(q, res.selection, "t")[0])).toBe("GND")
    expect(res.notes).toEqual([
      "R3.1 is left unconnected: on the schematic, its net reaches the rest of the circuit by wires only, and a copy isn't wired in. Wire it on the schematic if it should join. The track on its net was left out.",
    ])
  })

  it("says which pins it left unconnected when no copper was copied with them", () => {
    // D1 alone: its anode is wired to R1 alone, a net with no name, so D2's anode is left open; its cathode is on GND, which is joined.
    const p = built("blinker")
    const res = ok(pasteOnBoard(p, boardClip(p, [`c:${byRef(p, "D1").id}`])!, [{ dx: 0, dy: 7 }]))
    expect(netOf(res.project, "D2", "1")).toBeNull()
    expect(netOf(res.project, "D2", "2")).toBe("GND")
    expect(res.notes).toEqual([expect.stringMatching(/^D2\.1 is left unconnected: .* by wires only/)])
    // Several copies list a few pins and count the rest.
    const row = ok(pasteOnBoard(p, boardClip(p, [`c:${byRef(p, "D1").id}`])!, arrayPlaces({ kind: "grid", columns: 1, rows: 5, pitch: { x: 0, y: -4 } }, { x: 0, y: 0 })))
    expect(row.notes).toEqual([expect.stringMatching(/^D2\.1, D3\.1, D4\.1 and 1 more pins are left unconnected: .* their nets reach/)])
  })

  it("keeps the copies on the sheet's page", () => {
    // The LED copied three times: the room beside it fills up, and the copies after it go on the page, never past its frame.
    let p: Project = built("blinker")
    for (let i = 0; i < 3; i++) p = ok(pasteOnBoard(p, boardClip(p, ledBlock(p).sel)!, [{ dx: 0, dy: 7 + i * 4 }])).project
    expect(p.components.filter((c) => c.partId === "led")).toHaveLength(4)
    expect(drawingOnPage(p)).toBe(true)
  })

  it("keeps the nets of copper copied without parts, a zone's and a stitching via's included", () => {
    const p = built("blinker")
    const vcc = p.traces.find((t) => copperNet(p, t.id) === "VCC")!
    const stitch = p.vias.find((v) => v.net === "GND")!
    let withZone = p
    withZone = { ...withZone, zones: [...withZone.zones, { id: "z_test", net: "VCC", layer: "top", outline: [{ closed: true, segs: [{ kind: "line", a: { x: 0, y: 0 }, b: { x: 3, y: 0 } }, { kind: "line", a: { x: 3, y: 0 }, b: { x: 3, y: 3 } }, { kind: "line", a: { x: 3, y: 3 }, b: { x: 0, y: 3 } }, { kind: "line", a: { x: 0, y: 3 }, b: { x: 0, y: 0 } }] }] }] }
    const clip = boardClip(withZone, [`t:${vcc.id}`, `v:${stitch.id}`, "z:z_test"])!
    expect(clip.parts).toEqual([])
    const res = ok(pasteOnBoard(withZone, clip, [{ dx: 1, dy: 1 }]))
    const q = res.project
    expect(q.components).toHaveLength(p.components.length)
    const [v] = made(q, res.selection, "v").map((id) => q.vias.find((x) => x.id === id)!)
    expect(v).toMatchObject({ net: "GND", x: stitch.x + 1, y: stitch.y + 1 })
    const [z] = made(q, res.selection, "z").map((id) => q.zones.find((x) => x.id === id)!)
    expect(z.net).toBe("VCC")
    expect(z.outline![0].segs[0]).toEqual({ kind: "line", a: { x: 1, y: 1 }, b: { x: 4, y: 1 } })
    const [t] = made(q, res.selection, "t").map((id) => q.traces.find((x) => x.id === id)!)
    expect(t.points[0]).toEqual({ x: vcc.points[0].x + 1, y: vcc.points[0].y + 1 })
  })

  it("puts a KiCad board's named copper of a net of the copy's own on the copy's net", () => {
    let p = createProject("named copper")
    p = addComponent(p, "resistor", { sch: { x: 0, y: 0 }, pcb: { x: 0, y: 0, rot: 0, side: "top", placed: true }, ref: "R1" }).project
    p = addComponent(p, "resistor", { sch: { x: 3, y: 0 }, pcb: { x: 6, y: 0, rot: 0, side: "top", placed: true }, ref: "R2" }).project
    p = connectPins(p, { componentId: byRef(p, "R1").id, pin: "2" }, { componentId: byRef(p, "R2").id, pin: "1" })
    const inner = netOf(p, "R1", "2")!
    p = addTrace(p, { layer: "top", width: 0.25, points: [pad(p, "R1", "2"), pad(p, "R2", "1")], net: inner }).project
    p = addVia(p, { x: 3, y: 0 }).project
    p = { ...p, vias: p.vias.map((v) => ({ ...v, routedNet: inner })) }
    const sel = [`c:${byRef(p, "R1").id}`, `c:${byRef(p, "R2").id}`, `t:${p.traces[0].id}`, `v:${p.vias[0].id}`]
    const res = ok(pasteOnBoard(p, boardClip(p, sel)!, [{ dx: 0, dy: 6 }]))
    const q = res.project
    const copyNet = netOf(q, "R3", "2")!
    expect(copyNet).not.toBe(inner)
    expect(q.traces.find((t) => t.id === made(q, res.selection, "t")[0])!.net).toBe(copyNet)
    expect(q.vias.find((v) => v.id === made(q, res.selection, "v")[0])!.routedNet).toBe(copyNet)
  })

  it("refuses parts of a sheet used more than once, which the sheet holds for every use", () => {
    const p = channels()
    const part = p.components.find((c) => c.inst && c.partId === "resistor")!
    const res = pasteOnBoard(p, boardClip(p, [`c:${part.id}`])!, [{ dx: 1, dy: 1 }])
    expect(res.ok).toBe(false)
  })

  it("pastes a part of a sheet used once on that sheet, with a reference no other sheet has", () => {
    let p = createProject("sheet")
    p = runTool(p, "add_component", { part_id: "resistor", x: 0, y: 0 }).project
    p = runTool(p, "add_sheet", { name: "POWER" }).project
    p = runTool(p, "add_component", { part_id: "resistor", sheet: "POWER", x: 0, y: 0 }).project
    p = placedAll(p)
    const inner = p.components.find((c) => c.inst)!
    const res = ok(pasteOnBoard(p, boardClip(p, [`c:${inner.id}`])!, [{ dx: 5, dy: 0 }]))
    const copy = res.project.components.find((c) => c.id === made(res.project, res.selection, "c")[0])!
    expect(copy.inst).toBe(inner.inst)
    expect(new Set(res.project.components.map((c) => c.ref)).size).toBe(res.project.components.length)
  })
})

/** A sheet CH used three times: R1 into C1 on a net of each use's own, R1's other end on GND; the first use laid out and routed. */
function routedChannels(): Project {
  let p = createProject("channels")
  p = runTool(p, "add_sheet", { name: "CH" }).project
  p = runTool(p, "add_component", { part_id: "resistor", sheet: "CH", x: 0, y: 0 }).project
  p = runTool(p, "add_component", { part_id: "capacitor", sheet: "CH", x: 5, y: 0 }).project
  p = runTool(p, "connect", { sheet: "CH", pins: ["R1.2", "C1.1"] }).project
  p = runTool(p, "connect", { sheet: "CH", pins: ["R1.1"], net_name: "GND" }).project
  p = runTool(p, "connect", { sheet: "CH", pins: ["C1.2"], net_name: "GND" }).project
  p = runTool(p, "add_sheet", { reuse: "CH", name: "CH2" }).project
  p = runTool(p, "add_sheet", { reuse: "CH", name: "CH3" }).project
  p = placedAll(p)
  const physical = p.components.filter((c) => c.inst && (c.partId === "resistor" || c.partId === "capacitor"))
  // The first use: the capacitor turned under the resistor. The others: in a row far off, as a layout would leave them.
  const first = physical.filter((c) => c.inst === physical[0].inst)
  p = {
    ...p,
    components: p.components.map((c) => {
      if (!first.includes(c)) return c
      return c.partId === "resistor" ? { ...c, pcb: { ...c.pcb, x: 0, y: 0, rot: 0 } } : { ...c, pcb: { ...c.pcb, x: 1, y: -3, rot: 270 } }
    }),
  }
  const r = first.find((c) => c.partId === "resistor")!.ref
  const c = first.find((c) => c.partId === "capacitor")!.ref
  p = addTrace(p, { layer: "top", width: 0.25, points: [pad(p, r, "2"), { x: pad(p, c, "1").x, y: pad(p, r, "2").y }, pad(p, c, "1")] }).project
  return p
}

describe("copyChannelLayout", () => {
  it("lays every other use out as the selected one, routing on each use's own net, by the symbol the parts are copies of", () => {
    const p = routedChannels()
    const src = p.components.filter((c) => c.inst && c.pcb.x <= 1 && c.pcb.y <= 0 && c.pcb.y >= -3 && (c.partId === "resistor" || c.partId === "capacitor"))
    expect(src).toHaveLength(2)
    const sel = src.map((c) => `c:${c.id}`)
    const ch = selectedChannel(p, sel)!
    expect(ch.others).toHaveLength(2)
    const res = copyChannelLayout(p, sel, 0.25)
    if (!res.ok) throw new Error(res.message)
    expect(res.uses).toBe(2)
    expect(res.notes).toEqual([])
    const q = res.project
    const conn = computeConnectivity(q)
    const srcR = src.find((c) => c.partId === "resistor")!
    const srcC = src.find((c) => c.partId === "capacitor")!
    const srcInner = conn.pinNet.get(pinKey(srcR.id, "2"))
    const innerNets = new Set<string>()
    for (const use of ch.others) {
      const r = q.components.find((c) => c.inst === use && c.partId === "resistor")!
      const c = q.components.find((c) => c.inst === use && c.partId === "capacitor")!
      // Placed alike: the same offsets and turns as the selected use.
      expect(round2(c.pcb.x - r.pcb.x)).toBe(round2(srcC.pcb.x - srcR.pcb.x))
      expect(round2(c.pcb.y - r.pcb.y)).toBe(round2(srcC.pcb.y - srcR.pcb.y))
      expect([r.pcb.rot, c.pcb.rot]).toEqual([srcR.pcb.rot, srcC.pcb.rot])
      // Routed alike, on this use's own net: the copied track reaches its pads and no other use's.
      const inner = conn.pinNet.get(pinKey(r.id, "2"))!
      expect(inner).not.toBe(srcInner)
      innerNets.add(inner)
      const nets = derivedCopperNets(q, conn).traceNet
      expect(q.traces.filter((t) => nets.get(t.id) === inner)).toHaveLength(1)
    }
    expect(innerNets.size).toBe(2)
    expect(made(q, res.selection, "t")).toHaveLength(2)
  })

  it("takes up a use's old routing where its parts were before laying it out again", () => {
    let p = routedChannels()
    const src = p.components.filter((c) => c.inst && c.pcb.x <= 1 && c.pcb.y <= 0 && c.pcb.y >= -3 && (c.partId === "resistor" || c.partId === "capacitor"))
    const sel = src.map((c) => `c:${c.id}`)
    const once = copyChannelLayout(p, sel, 0.25)
    if (!once.ok) throw new Error(once.message)
    p = once.project
    const twice = copyChannelLayout(p, sel, 0.25)
    if (!twice.ok) throw new Error(twice.message)
    expect(twice.project.traces.length).toBe(p.traces.length)
  })

  it("takes up the copper that led to another use's parts where they were, on its own nets and on ground", () => {
    let p = routedChannels()
    const src = p.components.filter((c) => c.inst && c.pcb.x <= 1 && c.pcb.y <= 0 && c.pcb.y >= -3 && (c.partId === "resistor" || c.partId === "capacitor"))
    const kept = p.traces[0].id
    const other = p.components.find((c) => c.inst && c.inst !== src[0].inst && c.partId === "resistor")!
    const otherC = p.components.find((c) => c.inst === other.inst && c.partId === "capacitor")!
    // Its resistor's ground pad down to a via, and its capacitor's own net out to a test point that is no part's: both far outside its parts' box.
    const g = pad(p, other.ref, "1")
    p = addTrace(p, { layer: "top", width: 0.25, points: [g, { x: g.x, y: g.y - 6 }] }).project
    p = addVia(p, { x: g.x, y: g.y - 6 }).project
    const o = pad(p, otherC.ref, "1")
    p = addTrace(p, { layer: "top", width: 0.25, points: [o, { x: o.x, y: o.y + 8 }] }).project
    const stubs = p.traces.slice(-2).map((t) => t.id)
    const via = p.vias[p.vias.length - 1].id
    expect(stubs.map((id) => copperNet(p, id))).toEqual(["GND", netOf(p, otherC.ref, "1")])
    const res = copyChannelLayout(p, src.map((c) => `c:${c.id}`), 0.25)
    if (!res.ok) throw new Error(res.message)
    const q = res.project
    expect(q.traces.filter((t) => stubs.includes(t.id))).toEqual([])
    expect(q.vias.filter((v) => v.id === via)).toEqual([])
    // The selected use's routing stays, and each other use gets its copy.
    expect(q.traces.some((t) => t.id === kept)).toBe(true)
    expect(made(q, res.selection, "t")).toHaveLength(2)
  })

  it("leaves no short and no copper leading nowhere where the other uses' parts land over their old routing", () => {
    // Three LED channels laid out and routed together, packed: the other uses land across each other's old tracks.
    let p = createProject("leds")
    const run = (tool: string, input: Record<string, unknown>) => {
      const r = runTool(p, tool, input)
      if (r.isError) throw new Error(r.result)
      p = r.project
    }
    run("add_component", { part_id: "header_1x4", x: -20, y: 0 })
    run("add_sheet", { name: "CH" })
    run("add_component", { part_id: "resistor", sheet: "CH", x: 0, y: 0 })
    run("add_component", { part_id: "led", sheet: "CH", x: 6, y: 0 })
    run("add_component", { part_id: "capacitor", sheet: "CH", x: 0, y: -6 })
    run("connect", { pins: ["R1.2", "D1.1"], sheet: "CH" })
    run("connect", { pins: ["R1.1", "C1.1"], sheet: "CH" })
    run("connect", { pins: ["D1.2", "C1.2"], net_name: "GND", sheet: "CH" })
    run("add_hier_label", { sheet: "CH", name: "IN", pins: ["R1.1"] })
    run("add_sheet", { reuse: "CH", name: "CH2" })
    run("add_sheet", { reuse: "CH", name: "CH3" })
    for (const [i, sheet] of ["CH", "CH2", "CH3"].entries()) run("wire_sheet_pin", { sheet, pin: "IN", to: [`J1.${i + 1}`], net_name: `IN${i + 1}` })
    run("connect", { pins: ["J1.4"], net_name: "GND" })
    run("set_board", { width: 60, height: 40 })
    run("layout_pcb", {})
    run("route_pcb", {})
    const kinds = (q: Project) => analyzePcb(q, computeConnectivity(q)).violations.map((v) => v.kind)
    expect(kinds(p).filter((k) => k === "short" || k === "dangling-track")).toEqual([])
    const first = p.components.filter((c) => c.inst === byRef(p, "R1").inst && !c.ref.startsWith("#"))
    expect(first.map((c) => c.ref).sort()).toEqual(["C1", "D1", "R1"])
    const res = copyChannelLayout(p, first.map((c) => `c:${c.id}`), 0.25)
    if (!res.ok) throw new Error(res.message)
    expect(res.uses).toBe(2)
    expect(kinds(res.project).filter((k) => k === "short" || k === "dangling-track" || k === "dangling-via")).toEqual([])
    // Each copied track is on its use's own net.
    const nets = derivedCopperNets(res.project, computeConnectivity(res.project)).traceNet
    for (const id of made(res.project, res.selection, "t")) expect(nets.get(id)).toBeTruthy()
  })

  it("refuses parts of a sheet used once, or of the root", () => {
    const p = built("blinker")
    expect(selectedChannel(p, [`c:${byRef(p, "R1").id}`])).toBeNull()
    expect(copyChannelLayout(p, [`c:${byRef(p, "R1").id}`], 0.25).ok).toBe(false)
  })
})

const round2 = (n: number) => Math.round(n * 100) / 100

describe("duplicateSpot", () => {
  it("puts ⌘D's copy beside the original where no other part is, on the board", () => {
    const p = built("blinker")
    const c = boardClip(p, ledBlock(p).sel)!
    const d = duplicateSpot(p, c, 0.25)
    expect(Math.abs(d.x % 0.25) + Math.abs(d.y % 0.25)).toBe(0)
    const m = { minX: c.box.minX + d.x, minY: c.box.minY + d.y, maxX: c.box.maxX + d.x, maxY: c.box.maxY + d.y }
    const others = p.components.filter((q) => q.pcb.placed && !c.parts.includes(q.id)).map(pcbCourtyard).filter((q) => q !== null)
    expect(others.some((q) => m.minX < q.maxX && q.minX < m.maxX && m.minY < q.maxY && q.minY < m.maxY)).toBe(false)
    const board = { minX: p.board.x - p.board.width / 2, maxX: p.board.x + p.board.width / 2, minY: p.board.y - p.board.height / 2, maxY: p.board.y + p.board.height / 2 }
    expect(m.minX >= board.minX && m.maxX <= board.maxX && m.minY >= board.minY && m.maxY <= board.maxY).toBe(true)
  })

  it("goes right first when there is room", () => {
    const p = placedAll(runTool(createProject("one"), "add_component", { part_id: "resistor", x: 0, y: 0 }).project)
    const r = p.components[0]
    const c = boardClip(p, [`c:${r.id}`])!
    expect(duplicateSpot(p, c, 0.25)).toEqual({ x: expect.any(Number), y: 0 })
    expect(duplicateSpot(p, c, 0.25).x).toBeGreaterThan(0)
  })
})

describe("arrays", () => {
  it("places a grid: columns to the right, rows down, the original first", () => {
    const places = arrayPlaces({ kind: "grid", columns: 3, rows: 2, pitch: { x: 5, y: 4 } }, { x: 0, y: 0 })
    expect(places).toEqual([
      { dx: 5, dy: 0 },
      { dx: 10, dy: 0 },
      { dx: 0, dy: -4 },
      { dx: 5, dy: -4 },
      { dx: 10, dy: -4 },
    ])
  })

  it("places a circle, turning each copy as it goes round, or carrying it round square", () => {
    const turned = arrayPlaces({ kind: "circle", count: 4, centre: { x: 0, y: -10 }, angle: 90, turn: true }, { x: 0, y: 0 })
    expect(turned.map((p) => p.turn)).toEqual([90, 180, 270])
    const square = arrayPlaces({ kind: "circle", count: 4, centre: { x: 0, y: -10 }, angle: 90, turn: false }, { x: 0, y: 0 })
    expect(square).toEqual([
      { dx: -10, dy: -10 },
      { dx: 0, dy: -20 },
      { dx: 10, dy: -10 },
    ])
  })

  it("repeats a routed LED on a row: one new part each with its own inner net, the track on it, turned with the copy on a circle", () => {
    const p = built("blinker")
    const { sel } = ledBlock(p)
    const clip = boardClip(p, sel)!
    const row = ok(pasteOnBoard(p, clip, arrayPlaces({ kind: "grid", columns: 1, rows: 4, pitch: { x: 0, y: -4 } }, boxMiddle(clip.box))))
    const q = row.project
    const leds = made(q, row.selection, "c").map((id) => q.components.find((c) => c.id === id)!).filter((c) => c.partId === "led")
    expect(leds.map((c) => c.ref)).toEqual(["D2", "D3", "D4"])
    expect(leds.map((c) => c.pcb.y)).toEqual([4.4, 8.4, 12.4])
    const inner = new Set(leds.map((c) => netOf(q, c.ref, "1")))
    expect(inner.size).toBe(3)
    for (const t of made(q, row.selection, "t")) expect(inner.has(copperNet(q, t))).toBe(true)
    // Round a circle the parts turn with their places.
    const mid = boxMiddle(clip.box)
    const ring = ok(pasteOnBoard(p, clip, arrayPlaces({ kind: "circle", count: 4, centre: { x: mid.x, y: mid.y - 20 }, angle: 90, turn: true }, mid))).project
    const d = ring.components.filter((c) => c.partId === "led" && c.ref !== "D1")
    expect(d.map((c) => c.pcb.rot)).toEqual([90, 180, 270].map((k) => (byRef(p, "D1").pcb.rot + k) % 360))
  })
})

describe("placeSelection", () => {
  it("moves and turns what a paste made, zones and all", () => {
    const p = built("blinker")
    const clip: BoardClip = boardClip(p, ledBlock(p).sel)!
    const res = ok(pasteOnBoard(p, clip, [{ dx: 0, dy: 7 }]))
    const moved = placeSelection(res.project, res.selection, { dx: 2, dy: 0 })
    const id = made(moved, res.selection, "c")[0]
    expect(moved.components.find((c) => c.id === id)!.pcb.x).toBe(res.project.components.find((c) => c.id === id)!.pcb.x + 2)
  })
})

describe("in the editor", () => {
  beforeEach(() => {
    useProjectStore.getState().open(built("blinker"))
    uiApi().clearSelection()
  })

  it("⌘D is one undo step, and the copy is selected", () => {
    const before = useProjectStore.getState().project!
    uiApi().select(ledBlock(before).sel)
    expect(duplicateBoardSelection(0.25)).toBe(true)
    const after = useProjectStore.getState().project!
    expect(after.components.length).toBe(before.components.length + 3)
    expect(made(after, uiApi().selection, "c")).toHaveLength(2)
    useProjectStore.getState().undo()
    const back = useProjectStore.getState().project!
    expect(back.components.map((c) => c.ref)).toEqual(before.components.map((c) => c.ref))
    expect(back.traces.length).toBe(before.traces.length)
  })

  it("⌘V follows the pointer and drops on a click as one undo step", () => {
    const before = useProjectStore.getState().project!
    uiApi().select(ledBlock(before).sel)
    expect(copyBoardSelection()).toBe(true)
    const store = useProjectStore.getState()
    const pasted = pasteBoardClip(before, { x: 0, y: 9 }, 0.25)!
    store.beginTransient()
    store.setTransient(() => pasted.project)
    for (const dx of [1, 2, 3]) useProjectStore.getState().setTransient(() => placeSelection(pasted.project, pasted.selection, { dx, dy: 0 }))
    useProjectStore.getState().endTransient()
    expect(useProjectStore.getState().project!.components.length).toBe(before.components.length + 3)
    useProjectStore.getState().undo()
    expect(useProjectStore.getState().project!.components.length).toBe(before.components.length)
  })

  it("laying the other channels out is one undo step", () => {
    const p = routedChannels()
    useProjectStore.getState().open(p)
    const src = p.components.filter((c) => c.inst && c.pcb.x <= 1 && c.pcb.y <= 0 && c.pcb.y >= -3 && (c.partId === "resistor" || c.partId === "capacitor"))
    uiApi().select(src.map((c) => `c:${c.id}`))
    expect(layOutOtherChannels(0.25)).toBe(true)
    expect(useProjectStore.getState().project!.traces.length).toBe(p.traces.length + 2)
    useProjectStore.getState().undo()
    expect(useProjectStore.getState().project!.traces.length).toBe(p.traces.length)
  })

  it("pastes nothing into another project", () => {
    const before = useProjectStore.getState().project!
    uiApi().select(ledBlock(before).sel)
    expect(copyBoardSelection()).toBe(true)
    expect(hasBoardClip()).toBe(true)
    const other = { ...built("blinker"), id: "another" }
    useProjectStore.getState().open(other)
    expect(hasBoardClip()).toBe(false)
    expect(pasteBoardClip(other, { x: 0, y: 9 }, 0.25)).toBeNull()
  })

  it("an array is one undo step", () => {
    const before = useProjectStore.getState().project!
    uiApi().select(ledBlock(before).sel)
    expect(openArrayDialog()).toBe(true)
    expect(makeArray({ kind: "grid", columns: 1, rows: 4, pitch: { x: 0, y: -4 } })).toBe(true)
    expect(useProjectStore.getState().project!.components.length).toBe(before.components.length + 9)
    useProjectStore.getState().undo()
    expect(useProjectStore.getState().project!.components.length).toBe(before.components.length)
  })
})
