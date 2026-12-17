import { readFileSync } from "node:fs"
import JSZip from "jszip"
import { describe, expect, it } from "vitest"
import { assemblyDrawing, type AssemblyPart, type AssemblyView } from "../src/export/assembly"
import { assemblyPdf } from "../src/export/assemblyPdf"
import { bomLines } from "../src/export/bom"
import { assemblyFileName, buildFabricationZip, fabricationAssembly } from "../src/export/bundle"
import { importKicadBoard } from "../src/model/kicad/board"
import { pcbPads, type WorldPad } from "../src/model/instances"
import { findPart } from "../src/model/library"
import { createProject } from "../src/model/ops"
import { parseProjectFile } from "../src/model/projectFile"
import { copperLayers } from "../src/model/stack"
import type { ComponentInstance, Project, Vec2 } from "../src/model/types"
import { built } from "./built"
import { board, footprint, pad } from "./kicad-board-fixtures"
import { diskFace, readPdf, type ReadPage } from "./pdfRead"

// The assembly drawing (#426), worked out (`assembly.ts`) and read back as a viewer reads it (`assemblyPdf.ts`): a page for each side
// with parts, the bottom seen from below, every part by reference or BOM line, and the marks that say which way round a part goes.

const blinker = () => built("blinker")
const BOTTOM = ["R1", "R2", "C2"]

/** The blinker with R1, R2 and C2 on the bottom. */
const twoSided = (): Project => ({ ...blinker(), components: blinker().components.map((c) => (BOTTOM.includes(c.ref) ? { ...c, pcb: { ...c.pcb, side: "bottom" as const } } : c)) })

const strs = (page: ReadPage) => page.texts.map((t) => t.str)
const centre = (p: AssemblyPart): Vec2 => ({ x: (p.box.minX + p.box.maxX) / 2, y: (p.box.minY + p.box.maxY) / 2 })
const partIn = (v: AssemblyView, ref: string) => v.parts.find((p) => p.ref === ref)!
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y)

/** The pads of a part's pin by name. */
function padsOf(project: Project, c: ComponentInstance, name: string): WorldPad[] {
  const pin = findPart(c.partId)!.pins.find((p) => p.name === name)!.number
  return pcbPads(c, copperLayers(project.board).length).filter((p) => p.pin === pin)
}

describe("the drawing of a board", () => {
  it("has the top alone when every part is on it, every placed part on the board with its outline and label", () => {
    const p = blinker()
    const d = assemblyDrawing(p)
    expect(d.views.map((v) => v.side)).toEqual(["top"])
    const refs = p.components.filter((c) => c.pcb.placed).map((c) => c.ref)
    expect(d.views[0].parts.map((x) => x.ref).sort()).toEqual([...refs].sort())
    for (const part of d.views[0].parts) {
      expect(part.label).toBe(part.ref)
      expect(part.outline.length).toBeGreaterThan(0)
      // the library's footprints draw no fabrication layer: the land's box
      expect(part.source).toBe("box")
    }
  })

  it("marks a diode's cathode beside its K pad, a polarised capacitor's plus beside its + pad, and pin 1 of a chip or a connector", () => {
    const p = blinker()
    const [top] = assemblyDrawing(p).views
    const byRef = (ref: string) => p.components.find((c) => c.ref === ref)!
    const d1 = partIn(top, "D1")
    expect(d1.cathode).toBeDefined()
    const band = { x: (d1.cathode![0].x + d1.cathode![1].x) / 2, y: (d1.cathode![0].y + d1.cathode![1].y) / 2 }
    expect(dist(band, padsOf(p, byRef("D1"), "K")[0])).toBeLessThan(dist(band, padsOf(p, byRef("D1"), "A")[0]))
    expect(d1.pin1).toBeUndefined()
    const c1 = partIn(top, "C1")
    expect(c1.plus).toBeDefined()
    const plusPad = padsOf(p, byRef("C1"), findPart(byRef("C1").partId)!.pins.find((x) => /^\+$|^POS/i.test(x.name))!.name)[0]
    const other = pcbPads(byRef("C1"), 2).find((x) => x.pin !== plusPad.pin)!
    expect(dist(c1.plus!, plusPad)).toBeLessThan(dist(c1.plus!, other))
    // the chip's pin 1 is its pad 1; the header's too; a resistor or a plain capacitor has none
    const u1 = byRef("U1")
    const one = pcbPads(u1, 2).find((x) => x.padNumber === "1")!
    expect(partIn(top, "U1").pin1).toEqual({ x: one.x, y: one.y })
    expect(partIn(top, "J1").pin1).toBeDefined()
    expect(partIn(top, "R1").pin1).toBeUndefined()
    expect(partIn(top, "C2").pin1).toBeUndefined()
    expect(partIn(top, "C2").plus).toBeUndefined()
  })

  it("puts a small polarised capacitor's plus inside its own outline, never on the part beside it", () => {
    // The robot's 10 µF C3 is a small part with C4 just past its plus pad: a plus outside C3 landed in C4's outline and read as C4's.
    const [top] = assemblyDrawing(built("esp32-robot")).views
    const marked = top.parts.filter((x) => x.plus)
    expect(marked.map((x) => x.ref).sort()).toEqual(["C1", "C2", "C3"])
    const inside = (b: AssemblyPart["box"], q: Vec2) => q.x >= b.minX && q.x <= b.maxX && q.y >= b.minY && q.y <= b.maxY
    for (const part of marked) {
      expect(inside(part.box, part.plus!), part.ref).toBe(true)
      expect(top.parts.filter((o) => o !== part && inside(o.box, part.plus!)).map((o) => o.ref), part.ref).toEqual([])
    }
  })

  it("marks no pin 1 on a part of one pad, a test point, which goes either way round", () => {
    const p = parseProjectFile(readFileSync(new URL("./fixtures/blog-boards/rp2040-dense-4layer.json", import.meta.url), "utf8"), { id: "p", createdAt: 0, updatedAt: 0 })
    const [top] = assemblyDrawing(p).views
    expect(partIn(top, "TP1").pin1).toBeUndefined()
    expect(partIn(top, "TP2").pin1).toBeUndefined()
    // a header and a chip keep theirs
    expect(partIn(top, "J2").pin1).toBeDefined()
    expect(partIn(top, "U1").pin1).toBeDefined()
  })

  it("has a view of each side with parts, the bottom mirrored as seen from below", () => {
    const p = twoSided()
    const d = assemblyDrawing(p)
    expect(d.views.map((v) => v.side)).toEqual(["top", "bottom"])
    const [top, bottom] = d.views
    expect(bottom.parts.map((x) => x.ref)).toEqual(["C2", "R1", "R2"])
    expect(top.parts.map((x) => x.ref)).not.toContain("R1")
    for (const ref of BOTTOM) {
      const c = p.components.find((x) => x.ref === ref)!
      expect(centre(partIn(bottom, ref)).x).toBeCloseTo(-c.pcb.x, 1)
      expect(centre(partIn(bottom, ref)).y).toBeCloseTo(c.pcb.y, 1)
    }
  })

  it("labels each part by its line in the bill of materials when asked, a part out of it by its reference", () => {
    const p: Project = { ...blinker(), components: blinker().components.map((c) => (c.ref === "R3" ? { ...c, flags: { ...c.flags, dnp: true as const } } : c)) }
    const lines = bomLines(p)
    const [top] = assemblyDrawing(p, "bom").views
    for (const part of top.parts) {
      if (part.ref === "R3") {
        expect(part.label).toBe("R3")
        expect(part.bomLine).toBeNull()
        expect(part.dnp).toBe(true)
        continue
      }
      const line = lines.findIndex((l) => l.refs.includes(part.ref)) + 1
      expect(line).toBeGreaterThan(0)
      expect(part.label).toBe(String(line))
      expect(part.bomLine).toBe(line)
    }
  })

  it("draws a part's fabrication drawing, else its courtyard drawing, and a bottom part's from its own side", () => {
    const rect = (layer: string, w: number) => `(fp_rect (start -${w} -0.5) (end ${w} 0.5) (stroke (width 0.1) (type solid)) (fill none) (layer "${layer}"))`
    const pads = [pad({ number: "1", at: "-0.8 0" }), pad({ number: "2", at: "0.8 0" })]
    const bpads = [pad({ number: "1", at: "-0.8 0", layers: '"B.Cu" "B.Paste" "B.Mask"' }), pad({ number: "2", at: "0.8 0", layers: '"B.Cu" "B.Paste" "B.Mask"' })]
    const text = board({
      body: [
        footprint({ ref: "R1", at: "5 5", pads, extra: `${rect("F.Fab", 1.2)} ${rect("F.CrtYd", 1.6)}` }),
        footprint({ ref: "R2", at: "10 5", pads, extra: rect("F.CrtYd", 1.6) }),
        footprint({ ref: "R3", at: "15 5", layer: "B.Cu", pads: bpads, extra: rect("B.Fab", 1.2) }),
      ],
    })
    const r = importKicadBoard(text, {})
    if (r.status !== "imported") throw new Error(r.message)
    const d = assemblyDrawing(r.project)
    expect(d.views.map((v) => v.side)).toEqual(["top", "bottom"])
    const r1 = partIn(d.views[0], "R1")
    expect(r1.source).toBe("fab")
    expect(r1.box.maxX - r1.box.minX).toBeCloseTo(2.4, 1)
    expect(partIn(d.views[0], "R2").source).toBe("courtyard")
    expect(partIn(d.views[1], "R3").source).toBe("fab")
  })
})

describe("the PDF", () => {
  it("is one page for a board with parts on the top alone, at the paper's size, with every reference and the title block", async () => {
    const p = blinker()
    const out = await assemblyPdf(p, { face: diskFace })
    expect(out.pages).toBe(1)
    expect(out.sides).toEqual(["top"])
    const pdf = await readPdf(out.bytes)
    expect(pdf.count).toBe(1)
    const [page] = pdf.pages
    expect([Math.round(page.width), Math.round(page.height)]).toEqual([842, 595])
    for (const c of p.components.filter((c) => c.pcb.placed)) expect(strs(page), c.ref).toContain(c.ref)
    expect(strs(page)).toContain("TOP")
    expect(page.text).toContain(p.name)
    expect(page.text).toContain("Assembly drawing, top side")
    expect(page.text).toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(page.text).toContain("1 of 1")
    expect(page.text).not.toContain("Bill of materials lines")
    expect(pdf.outline).toEqual(["Top side"])
    expect(pdf.info).toMatchObject({ Title: `${p.name}: assembly drawing`, Subject: "Assembly drawing", Creator: "Cherry Blossom" })
  })

  it("has a page for each side, the bottom's parts on its own page, left and right swapped", async () => {
    const p = twoSided()
    const out = await assemblyPdf(p, { face: diskFace })
    expect(out.sides).toEqual(["top", "bottom"])
    const pdf = await readPdf(out.bytes)
    expect(pdf.count).toBe(2)
    const [top, bottom] = pdf.pages
    expect(strs(top)).toContain("TOP")
    expect(strs(bottom)).toContain("BOTTOM")
    expect(bottom.text).toContain("seen from below")
    expect(bottom.text).toContain("2 of 2")
    for (const ref of BOTTOM) {
      expect(strs(bottom)).toContain(ref)
      expect(strs(top)).not.toContain(ref)
    }
    expect(strs(bottom)).not.toContain("U1")
    expect(pdf.outline).toEqual(["Top side", "Bottom side"])
    // the bottom's left and right are the board's right and left
    const at = (ref: string) => bottom.texts.find((t) => t.str === ref)!.x
    const [a, b] = BOTTOM.map((ref) => p.components.find((c) => c.ref === ref)!).sort((m, n) => m.pcb.x - n.pcb.x)
    expect(b.pcb.x - a.pcb.x).toBeGreaterThan(2)
    expect(at(a.ref)).toBeGreaterThan(at(b.ref))
  })

  it("numbers the parts by BOM line, with the lines listed on each side's page", async () => {
    const p = twoSided()
    const lines = bomLines(p)
    const pdf = await readPdf((await assemblyPdf(p, { face: diskFace, labels: "bom" })).bytes)
    const [top, bottom] = pdf.pages
    for (const page of [top, bottom]) {
      expect(page.text).toContain("Bill of materials lines")
      expect(page.text).toContain("labelled by their line in the bill of materials")
    }
    // on the bottom: the lines of R1, R2 and C2 (their numbers as labels and in the table), with their values and only those references
    for (const ref of BOTTOM) {
      const n = lines.findIndex((l) => l.refs.includes(ref)) + 1
      expect(strs(bottom)).toContain(String(n))
      expect(bottom.text).toContain(lines[n - 1].value)
    }
    // U1 is labelled with its line, and named only in the table
    const u1 = lines.findIndex((l) => l.refs.includes("U1")) + 1
    expect(strs(top).filter((s) => s === String(u1)).length).toBeGreaterThanOrEqual(2)
    expect(strs(top).filter((s) => s === "U1")).toHaveLength(1)
    const ref = await readPdf((await assemblyPdf(p, { face: diskFace })).bytes)
    expect(strs(ref.pages[0]).filter((s) => s === "U1")).toHaveLength(1)
    expect(ref.pages[0].text).not.toContain("Bill of materials lines")
  })

  it("turns a label only along a part taller than wide, never a short number on its side in a wide part", async () => {
    // The robot's 10k resistors all lying across: their line number 9, turned to be larger, read as a 6 on its side.
    const robot = built("esp32-robot")
    const p: Project = { ...robot, components: robot.components.map((c) => (c.ref.startsWith("R") ? { ...c, pcb: { ...c.pcb, rot: 0 } } : c)) }
    const [view] = assemblyDrawing(p, "bom").views
    const wide = (part: AssemblyPart) => part.box.maxX - part.box.minX > part.box.maxY - part.box.minY
    const line9 = view.parts.filter((x) => x.label === "9")
    expect(line9.length).toBeGreaterThan(1)
    expect(line9.every(wide)).toBe(true)
    const [top] = (await readPdf((await assemblyPdf(p, { face: diskFace, labels: "bom" })).bytes)).pages
    const nines = top.texts.filter((t) => t.str === "9")
    expect(nines.length).toBeGreaterThan(line9.length)
    expect(nines.filter((t) => t.vertical)).toEqual([])
    // a reference still turns along a part standing upright
    const [refs] = (await readPdf((await assemblyPdf(built("esp32-robot"), { face: diskFace })).bytes)).pages
    expect(refs.texts.find((t) => t.str === "R14")?.vertical).toBe(true)
  })

  it("continues a long table of BOM lines on pages of its own", async () => {
    // a hundred resistors of different values, each its own line, on a small board
    const base = blinker()
    const r1 = base.components.find((c) => c.ref === "R1")!
    const many = Array.from({ length: 100 }, (_, i) => ({ ...r1, id: `many${i}`, ref: `R${100 + i}`, props: { ...r1.props, mpn: `RES-${i + 1}` }, pcb: { ...r1.pcb, x: -15 + (i % 10) * 3, y: -9 + Math.floor(i / 10) * 2 } }))
    const p = { ...base, components: [...base.components, ...many] }
    const out = await assemblyPdf(p, { face: diskFace, labels: "bom" })
    expect(out.pages).toBeGreaterThan(1)
    const pdf = await readPdf(out.bytes)
    expect(pdf.pages[1].text).toContain("BILL OF MATERIALS LINES, CONTINUED")
    expect(pdf.pages[1].text).toContain(`${out.pages} of ${out.pages}`.replace(/^\d+/, "2"))
    const listed = pdf.pages.map((pg) => pg.text).join(" ")
    for (const c of many) expect(listed).toContain(c.ref)
  })

  it("draws a board with no parts on one page", async () => {
    const out = await assemblyPdf(createProject("empty"), { face: diskFace })
    expect(out.pages).toBe(1)
    expect(out.sides).toEqual(["top"])
    expect((await readPdf(out.bytes)).pages[0].text).toContain("0 parts")
  })
})

describe("the fabrication files", () => {
  it("hold the assembly drawing by reference, which their notes list", async () => {
    const p = blinker()
    const assembly = await fabricationAssembly(p, diskFace)
    expect(assembly.name).toBe(assemblyFileName(p))
    expect(assembly.name).toBe("555-led-blinker-assembly.pdf")
    const zip = await JSZip.loadAsync(await (await buildFabricationZip(p, { assembly })).arrayBuffer())
    expect(Object.keys(zip.files)).toContain(assembly.name)
    const notes = await zip.file("555-led-blinker-fabrication.txt")!.async("string")
    expect(notes).toContain(assembly.name)
    const pdf = await readPdf(await zip.file(assembly.name)!.async("uint8array"))
    expect(pdf.count).toBe(1)
    expect(strs(pdf.pages[0])).toContain("U1")
  })

  it("hold no drawing when none is given", async () => {
    const zip = await JSZip.loadAsync(await (await buildFabricationZip(blinker())).arrayBuffer())
    expect(Object.keys(zip.files).some((n) => n.endsWith(".pdf"))).toBe(false)
  })
})
