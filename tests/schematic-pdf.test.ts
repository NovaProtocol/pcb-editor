// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { schematicSvg } from "../src/ai/vision/schematicSvg"
import { PdfWriter, PT_PER_MM } from "../src/export/pdfDoc"
import { pagesPastEdge } from "../src/export/schematicPages"
import { adaptTexts, facesOf, schematicPdf } from "../src/export/schematicPdf"
import { blockFrames } from "../src/model/blocks"
import { EXAMPLES } from "../src/model/examples"
import { labelBox } from "../src/model/labels"
import { updateComponent } from "../src/model/ops"
import { paperBox, paperMm, paperOf } from "../src/model/paper"
import { setSheetPaper } from "../src/model/sheetOps"
import { sheetUses, sheetView } from "../src/model/sheets"
import type { Project } from "../src/model/types"
import { built } from "./built"
import { imp, S1, S2 } from "./kicad-sheets-fixtures"
import { diskFace, facesRead, readPdf, type ReadPage } from "./pdfRead"

// The schematic as a PDF (#286), read back as a viewer reads it: a page for each use of each sheet at its paper's size, and every word
// of the drawing there as text that a search finds, where the drawing put it.

beforeAll(() => {
  // jsdom lays nothing out: svg2pdf asks an element's box only to size what it doesn't draw here, and jsPDF's canvas has no context.
  Object.defineProperty(window.SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 0, height: 0 }) })
  Object.defineProperty(window.HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => null })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const strs = (page: ReadPage) => page.texts.map((t) => t.str)
const ptOf = (mm: number) => mm * PT_PER_MM

/** Every text of the print picture of a use's page, as svg2pdf will write it. */
function pictureTexts(project: Project, path: string): string[] {
  const use = sheetUses(project).find((u) => u.path === path)!
  const paper = paperOf(project, use.sheet)
  const mm = paperMm(paper)
  const svg = schematicSvg(sheetView(project, path), paperBox(paper), { width: Math.round(mm.width * 10), height: Math.round(mm.height * 10) }, null, project)
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml")
  return [...doc.getElementsByTagName("text")].map((t) => (t.textContent ?? "").replace(/[\n\r]/g, "").replace(/\t/g, " ").trim().replace(/ +/g, " ")).filter(Boolean)
}

describe("each shipped example", () => {
  for (const { id } of EXAMPLES) {
    it(`${id}: one page at its paper's size, with every word of the drawing as text`, async () => {
      const project = built(id)
      const out = await schematicPdf(project, { face: diskFace })
      expect(out.pages).toBe(1)
      expect(out.cut).toEqual([])
      const pdf = await readPdf(out.bytes)
      expect(pdf.count).toBe(1)
      const mm = paperMm(paperOf(project, sheetUses(project)[0].sheet))
      expect(pdf.pages[0].width).toBeCloseTo(ptOf(mm.width), 1)
      expect(pdf.pages[0].height).toBeCloseTo(ptOf(mm.height), 1)
      const text = pdf.pages[0].text
      const missing = pictureTexts(project, "").filter((t) => !text.includes(t))
      expect(missing).toEqual([])
      // A search finds every placed symbol's reference, the nets' names and the title block.
      for (const c of project.components.filter((c) => !c.ref.startsWith("#"))) expect(strs(pdf.pages[0]), c.ref).toContain(c.ref)
      expect(text).toContain(project.name)
      expect(text).toContain("Sheet 1 of 1")
      expect(pdf.outline).toEqual(["/"])
      expect(pdf.info).toMatchObject({ Title: project.name, Subject: "Schematic", Creator: "Cherry Blossom" })
    })
  }

  it("names the nets the drawing names: its labels and its power ports", async () => {
    const project = built("esp32-robot")
    const pdf = await readPdf((await schematicPdf(project, { face: diskFace })).bytes)
    for (const net of ["GND", "3V3", "5V", "VBAT", "I2C_SDA", "I2C_SCL", "MotorA_IN1", "IBUS_RX"]) expect(strs(pdf.pages[0]), net).toContain(net)
  })
})

describe("a project with sheets", () => {
  const two = [
    { uuid: S1, name: "Power", y: 60.96 },
    { uuid: S2, name: "Backup", y: 91.44 },
  ]

  /** The fixture's resistors print their reference on the page's corner, half off it, and their value on top: the reference on the symbol, the value hidden. */
  const sheets = (): Project => {
    const { project } = imp(two)
    return { ...project, components: project.components.map((c) => ({ ...c, fields: { ...c.fields, Reference: { x: 0, y: 0, angle: 0 as const }, Value: { ...c.fields!.Value!, hidden: true as const } } })) }
  }

  it("has a page for each use of each sheet, in the tree's order, each with its own references and title block", async () => {
    const project = sheets()
    const done: [number, number][] = []
    const out = await schematicPdf(project, { face: diskFace, onProgress: (d, t) => done.push([d, t]) })
    expect(out.pages).toBe(3)
    expect(done).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
      [3, 3],
    ])
    const pdf = await readPdf(out.bytes)
    expect(pdf.count).toBe(3)
    expect(pdf.outline).toEqual(["/", "/Power/", "/Backup/"])
    const [root, a, b] = pdf.pages
    // the root: its resistor, the two sheet symbols with their names and their pin
    expect(strs(root)).toContain("R1")
    expect(root.text).toContain("Power")
    expect(root.text).toContain("Backup")
    expect(strs(root)).toContain("VIN")
    expect(root.text).toContain("Sheet 1 of 3")
    // each use of the child sheet: the one sheet's drawing, with that use's reference
    expect(strs(a)).toContain("R2")
    expect(strs(a)).not.toContain("R3")
    expect(strs(a)).toContain("VIN")
    expect(a.text).toContain("Sheet 2 of 3")
    expect(a.text).toContain("Sheet: Power")
    expect(strs(b)).toContain("R3")
    expect(strs(b)).not.toContain("R2")
    expect(b.text).toContain("Sheet 3 of 3")
    expect(b.text).toContain("Sheet: Backup")
  })

  it("draws each sheet's page at its own size and orientation", async () => {
    const project = sheets()
    const [root, child] = sheetUses(project)
    let p = setSheetPaper(project, root.sheet, { size: "A4", portrait: true })
    p = setSheetPaper(p, child.sheet, { size: "A3", portrait: false })
    const pdf = await readPdf((await schematicPdf(p, { face: diskFace })).bytes)
    expect(pdf.pages.map((pg) => [Math.round(pg.width), Math.round(pg.height)])).toEqual([
      [595, 842],
      [1191, 842],
      [1191, 842],
    ])
  })
})

it("a drawing past the page's edge is cut there, and named", async () => {
  const project = built("blinker")
  const r1 = project.components.find((c) => c.ref === "R1")!
  const moved = updateComponent(project, r1.id, { sch: { x: 200, y: 0 } })
  expect(pagesPastEdge(project)).toEqual([])
  expect(pagesPastEdge(moved)).toEqual(["/"])
  const out = await schematicPdf(moved, { face: diskFace })
  expect(out.cut).toEqual(["/"])
  expect(out.pages).toBe(1)
})

it("keeps text in any script the faces hold, and reads only the faces the pages use", async () => {
  const project: Project = {
    ...built("blinker"),
    drawings: [
      { id: "t1", type: "text", x: 2, y: 2, text: "VΩ_μ 4.7kΩ ±5%", size: 0.2 },
      { id: "t2", type: "text", x: 2, y: 3, text: "mono", size: 0.2, mono: true },
    ],
  }
  facesRead.length = 0
  const pdf = await readPdf((await schematicPdf(project, { face: diskFace })).bytes)
  expect(pdf.pages[0].text).toContain("VΩ_μ 4.7kΩ ±5%")
  expect(strs(pdf.pages[0])).toContain("mono")
  const paper = paperOf(project, sheetUses(project)[0].sheet)
  const mm = paperMm(paper)
  const picture = new DOMParser().parseFromString(schematicSvg(project, paperBox(paper), { width: Math.round(mm.width * 10), height: Math.round(mm.height * 10) }), "image/svg+xml")
  expect([...facesRead].sort()).toEqual([...facesOf(picture.documentElement)].sort())
  expect(facesRead).toContain("mono")
})

it("draws a picture on the sheet as an image", async () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
  const project: Project = { ...built("blinker"), drawings: [{ id: "pic", type: "image", x: 2, y: 2, scale: 1, data: PNG }] }
  // svg2pdf sizes a picture by loading it as an <img>, which jsdom never does: an image that loads at once, as the browser's does.
  vi.stubGlobal(
    "Image",
    class {
      width = 1
      height = 1
      onload: (() => void) | null = null
      set src(_: string) {
        setTimeout(() => this.onload?.())
      }
    },
  )
  const pdf = await readPdf((await schematicPdf(project, { face: diskFace })).bytes)
  expect(pdf.pages[0].ops).toContain("paintImageXObject")
})

it("stops when asked", async () => {
  const stop = new AbortController()
  stop.abort()
  await expect(schematicPdf(built("blinker"), { face: diskFace, signal: stop.signal })).rejects.toThrow()
})

describe("the text's place", () => {
  it("sets a label's name in the middle of its flag and a block's title from its corner, where the sheet has them", async () => {
    const project = built("esp32-robot")
    const box = paperBox(paperOf(project, sheetUses(project)[0].sheet))
    // 36 pt to a sheet unit (12.7 mm), from the page's bottom-left corner, y up as the sheet's
    const toPage = (p: { x: number; y: number }) => ({ x: (p.x - box.minX) * 36, y: (p.y - box.minY) * 36 })
    const [page] = (await readPdf((await schematicPdf(project, { face: diskFace })).bytes)).pages
    const nearest = (str: string, at: { x: number; y: number }) => page.texts.filter((t) => t.str === str).sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y))[0]
    const HALF_MM = 0.5 * PT_PER_MM
    const label = project.labels.find((l) => l.rot === 0)!
    const b = labelBox(label)
    const flag = toPage({ x: (b.minX + 0.06 + b.maxX) / 2, y: label.y })
    const name = nearest(label.name, flag)
    expect(Math.abs(name.x + name.width / 2 - flag.x)).toBeLessThan(HALF_MM)
    // the middle of the text's em box (0.85 of its size above the baseline and 0.15 below) on the label's line
    expect(Math.abs(name.y + 0.35 * name.size - flag.y)).toBeLessThan(HALF_MM)
    const frame = blockFrames(project)[0]
    const corner = toPage(frame.title)
    const title = nearest(frame.name, corner)
    expect(Math.abs(title.x - corner.x)).toBeLessThan(HALF_MM)
    expect(Math.abs(title.y + 0.85 * title.size - corner.y)).toBeLessThan(HALF_MM)
  })

  /** One text drawn by the pipeline on a 100 mm page whose viewBox is in mm, y down, read back in mm from the top-left corner. */
  async function placed(attrs: string, value = "VIN") {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 100 100"><text x="50" y="40" font-size="4" font-family="system-ui, sans-serif" ${attrs}>${value}</text></svg>`
    const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement
    const pdf = new PdfWriter(diskFace, { title: "t", subject: "t" })
    pdf.addPage(100, 100)
    await pdf.useFaces(facesOf(root))
    adaptTexts(root, pdf)
    const { svg2pdf } = await import("svg2pdf.js")
    await svg2pdf(root, pdf.doc, { x: 0, y: 0, width: ptOf(100), height: ptOf(100) })
    const t = (await readPdf(pdf.bytes())).pages[0].texts[0]
    return { start: t.x / PT_PER_MM, end: (t.x + t.width) / PT_PER_MM, baseline: 100 - t.y / PT_PER_MM, size: t.size / PT_PER_MM, str: t.str }
  }

  it("centres a middle-anchored text on its x, and ends an end-anchored one there", async () => {
    const mid = await placed(`text-anchor="middle"`)
    expect((mid.start + mid.end) / 2).toBeCloseTo(50, 0)
    expect(mid.size).toBeCloseTo(4, 1)
    const end = await placed(`text-anchor="end"`)
    expect(end.end).toBeCloseTo(50, 0)
    const start = await placed(`text-anchor="start"`)
    expect(start.start).toBeCloseTo(50, 1)
  })

  it("sets a centred or hanging text's baseline where the renderer meant it, not on its alphabetic baseline", async () => {
    const alphabetic = await placed("")
    expect(alphabetic.baseline).toBeCloseTo(40, 1)
    // the middle of the letters at y: the baseline about a third of the size below
    const central = await placed(`dominant-baseline="central"`)
    expect(central.baseline - 40).toBeGreaterThan(0.25 * 4)
    expect(central.baseline - 40).toBeLessThan(0.45 * 4)
    // the top of the letters at y: the baseline most of the size below
    const top = await placed(`dominant-baseline="text-before-edge"`)
    expect(top.baseline - 40).toBeGreaterThan(0.7 * 4)
    // the bottom of the descenders at y: the baseline a little above
    const bottom = await placed(`dominant-baseline="text-after-edge"`)
    expect(bottom.baseline).toBeLessThan(40)
    expect(bottom.baseline).toBeGreaterThan(40 - 0.3 * 4)
  })

  /** Texts drawn by the pipeline on a 100 mm page whose viewBox is in mm, read back in mm from the top-left corner, with the page's operators. */
  async function drawn(body: string) {
    const root = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000" viewBox="0 0 100 100">${body}</svg>`, "image/svg+xml").documentElement
    const pdf = new PdfWriter(diskFace, { title: "t", subject: "t" })
    pdf.addPage(100, 100)
    await pdf.useFaces(facesOf(root))
    adaptTexts(root, pdf)
    const { svg2pdf } = await import("svg2pdf.js")
    await svg2pdf(root, pdf.doc, { x: 0, y: 0, width: ptOf(100), height: ptOf(100) })
    const [page] = (await readPdf(pdf.bytes())).pages
    // pdf.js puts a space between runs it reads apart: not a text of the drawing.
    return { ops: page.ops, texts: page.texts.filter((t) => t.str.trim()).map((t) => ({ str: t.str, start: t.x / PT_PER_MM, end: (t.x + t.width) / PT_PER_MM, baseline: 100 - t.y / PT_PER_MM, size: t.size / PT_PER_MM })) }
  }

  it("draws KiCad's markup as the canvas does: an overbar over its run, a subscript smaller and lower, and none of the braces", async () => {
    const over = await drawn(`<text x="50" y="40" font-size="4" font-family="ui-monospace, monospace" text-anchor="middle" dominant-baseline="central">~{RESET}</text>`)
    expect(over.texts.map((t) => t.str)).toEqual(["RESET"])
    // centred on its x as the whole text was, on the baseline the plain text would have, and a line drawn over it
    const [reset] = over.texts
    expect((reset.start + reset.end) / 2).toBeCloseTo(50, 0)
    const unmarked = await drawn(`<text x="50" y="40" font-size="4" font-family="ui-monospace, monospace" text-anchor="middle" dominant-baseline="central">RESET</text>`)
    const [plain] = unmarked.texts
    expect(reset.baseline).toBeCloseTo(plain.baseline, 1)
    expect(reset.start).toBeCloseTo(plain.start, 1)
    const paths = (ops: string[]) => ops.filter((o) => o === "constructPath").length
    expect(paths(over.ops)).toBe(paths(unmarked.ops) + 1)

    const sub = await drawn(`<text x="50" y="40" font-size="4" font-family="system-ui, sans-serif">V_{IN} out</text>`)
    expect(sub.texts.map((t) => t.str)).toEqual(["V", "IN", "out"])
    const [v, inn, out] = sub.texts
    expect(v.start).toBeCloseTo(50, 1)
    expect(inn.start).toBeCloseTo(v.end, 1)
    expect(inn.size).toBeCloseTo(v.size * 0.8, 1)
    expect(inn.baseline).toBeGreaterThan(v.baseline)
    // the space before the run after the subscript is kept as a gap
    expect(out.start).toBeGreaterThan(inn.end + 0.5)
    expect(out.baseline).toBeCloseTo(v.baseline, 1)
    expect(paths(sub.ops)).toBe(paths(unmarked.ops))

    const sup = await drawn(`<text x="50" y="40" font-size="4" font-family="system-ui, sans-serif">x^{2}</text>`)
    expect(sup.texts[1].str).toBe("2")
    expect(sup.texts[1].baseline).toBeLessThan(sup.texts[0].baseline)
  })

  it("draws a bold text in the bold face and a monospaced one in the mono face", async () => {
    const root = new DOMParser().parseFromString(
      `<svg xmlns="http://www.w3.org/2000/svg"><text font-weight="700">a</text><text font-family="ui-monospace, monospace">b</text><text font-style="italic">c</text><text> </text></svg>`,
      "image/svg+xml",
    ).documentElement
    expect([...facesOf(root)].sort()).toEqual(["mono", "sans-bold", "sans-italic"])
  })
})
