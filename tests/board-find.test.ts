import { describe, expect, it } from "vitest"
import { findIndex, findOnBoard, findTarget, type FindEntry } from "../src/editor/pcb/boardFind"
import { computeConnectivity } from "../src/model/connectivity"
import { analyzePcb } from "../src/model/pcb"
import type { Project } from "../src/model/types"
import { built } from "./built"

// Find on the board (⌘F, #430): what can be found, how a search ranks it, and where a jump goes.

const p = built("esp32-robot")
const sch = computeConnectivity(p)
const pcb = analyzePcb(p, sch)
const index = findIndex(p, sch, pcb.items)
const labels = (q: string, n = 6) => findOnBoard(index, q).slice(0, n).map((m) => `${m.entry.kind}:${m.entry.label}`)
const entry = (kind: FindEntry["kind"], label: string) => index.find((e) => e.kind === kind && e.label === label)!

describe("what can be found", () => {
  it("lists every placed part, every net with a pad on the board and every pad, once each", () => {
    const parts = index.filter((e) => e.kind === "part")
    expect(parts.length).toBe(p.components.filter((c) => c.pcb.placed).length)
    expect(index.filter((e) => e.kind === "net").map((e) => e.label)).toContain("GND")
    const pads = index.filter((e) => e.kind === "pad")
    expect(new Set(pads.map((e) => e.id)).size).toBe(pads.length)
    expect(pads.every((e) => /^pd:/.test(e.id))).toBe(true)
  })

  it("is in the order a search lists equal matches: parts, nets, pads, each as people sort them (R2 before R10)", () => {
    const kinds = index.map((e) => e.kind)
    expect(kinds.indexOf("net")).toBeGreaterThan(kinds.lastIndexOf("part"))
    expect(kinds.indexOf("pad")).toBeGreaterThan(kinds.lastIndexOf("net"))
    const refs = index.filter((e) => e.kind === "part" && /^R\d+$/.test(e.label)).map((e) => Number(e.label.slice(1)))
    expect(refs).toEqual([...refs].sort((a, b) => a - b))
  })

  it("is made once for a board, not for each search", () => {
    expect(findIndex(p, sch, pcb.items)).toBe(index)
    const moved: Project = { ...p, components: p.components.map((c, i) => (i === 0 ? { ...c, ref: "X99" } : c)) }
    const again = findIndex(moved, computeConnectivity(moved), analyzePcb(moved, computeConnectivity(moved)).items)
    expect(again).not.toBe(index)
    expect(again.some((e) => e.label === "X99")).toBe(true)
  })
})

describe("a search", () => {
  it("finds a designator whole first, then those it starts, and lights what matched", () => {
    const found = findOnBoard(index, "r1")
    expect(found[0].entry.label).toBe("R1")
    expect(found[0].lit).toEqual([0, 1])
    expect(labels("r1", 4)).toEqual(["part:R1", "part:R10", "part:R11", "part:R12"])
    // R1's pads after the parts it starts, and no R2.
    expect(labels("r1", 100)).toContain("pad:R1.1")
    expect(labels("r1", 100)).not.toContain("part:R2")
  })

  it("finds parts by their value, lit in the value", () => {
    const found = findOnBoard(index, "10K")
    expect(found.length).toBeGreaterThan(1)
    expect(found.every((m) => m.entry.kind === "part" && m.entry.detail.toLowerCase().includes("10k"))).toBe(true)
    expect(found[0].lit).toEqual([])
    expect(found[0].litDetail).toEqual([0, 1, 2])
  })

  it("finds a net by its name, the whole name before the pads whose pin bears it", () => {
    expect(labels("gnd", 1)).toEqual(["net:GND"])
    expect(labels("GND", 1)).toEqual(["net:GND"])
    expect(labels("i2c")).toEqual(["net:I2C_SCL", "net:I2C_SDA"])
    // The start of a word in a name before a match inside one.
    const scl = findOnBoard(index, "scl").map((m) => m.entry.label)
    expect(scl[0]).toBe("I2C_SCL")
  })

  it("finds a pad as REF.PAD and as REF.PIN by its pin's name", () => {
    expect(labels("u1.1", 1)).toEqual(["pad:U1.1"])
    const byPin = findOnBoard(index, "u1.3v3")
    expect(byPin[0].entry.label).toBe("U1.1")
    expect(byPin[0].litDetail.length).toBe(3)
  })

  it("finds nothing for nothing, and for what the board does not have", () => {
    expect(findOnBoard(index, "")).toEqual([])
    expect(findOnBoard(index, "   ")).toEqual([])
    expect(findOnBoard(index, "no such thing")).toEqual([])
  })
})

describe("a jump to a match", () => {
  it("frames a part round its courtyard and selects it, lighting no net", () => {
    const t = findTarget(p, pcb, entry("part", "U1"))!
    const u1 = p.components.find((c) => c.ref === "U1")!
    expect(t.select).toEqual([`c:${u1.id}`])
    expect(t.net).toBeNull()
    expect(t.box.minX).toBeLessThan(u1.pcb.x)
    expect(t.box.maxX).toBeGreaterThan(u1.pcb.x)
  })

  it("frames a pad close and selects it on its own", () => {
    const t = findTarget(p, pcb, entry("pad", "U1.1"))!
    expect(t.select).toEqual([entry("pad", "U1.1").id])
    expect(t.box.maxX - t.box.minX).toBeGreaterThanOrEqual(6)
    expect(t.box.maxX - t.box.minX).toBeLessThan(20)
  })

  it("frames a whole net and lights it, selecting nothing else", () => {
    const gnd = entry("net", "GND")
    const t = findTarget(p, pcb, gnd)!
    expect(t.net).toBe(gnd.id)
    expect(t.select).toEqual([])
    // Ground runs over most of the board.
    expect(t.box.maxX - t.box.minX).toBeGreaterThan(p.board.width * 0.5)
  })

  it("is nothing for a part an edit has taken away since", () => {
    const u1 = p.components.find((c) => c.ref === "U1")!
    const gone: Project = { ...p, components: p.components.filter((c) => c.id !== u1.id) }
    expect(findTarget(gone, analyzePcb(gone, computeConnectivity(gone)), entry("part", "U1"))).toBeNull()
  })
})

describe("on a big board", () => {
  it("searches thousands of entries in a few milliseconds", () => {
    // 15,000 entries, as CERN's Macbeth has (1,566 parts, 10,000 pads and its nets), searched a keystroke at a time.
    const big: FindEntry[] = Array.from({ length: 15_000 }, (_, i) => ({ kind: i < 1500 ? "part" : i < 4500 ? "net" : "pad", id: `x${i}`, label: `R${i}`, detail: "10k", keys: [`r${i}`, "10k"] }))
    const t0 = performance.now()
    for (const q of ["r", "r1", "r12", "r123", "10k", "zz"]) findOnBoard(big, q)
    expect((performance.now() - t0) / 6).toBeLessThan(25)
  })
})
