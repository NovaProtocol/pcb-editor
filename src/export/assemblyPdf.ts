import type { Box } from "../lib/geometry"
import { TITLE_PROPERTIES, titleProperty } from "../model/paper"
import type { Project, Vec2 } from "../model/types"
import { assemblyDrawing, type AssemblyLabels, type AssemblyPart, type AssemblySide, type AssemblyView } from "./assembly"
import type { BomLine } from "./bom"
import { PdfWriter, PT_PER_MM, yieldToPage } from "./pdfDoc"
import type { PdfFace, PdfFaceLoader } from "./pdfFaces"

// The assembly drawing as a PDF (`assembly.ts` says what is on it): a page for each side with parts, at a scale a person can read and
// print (A4, else A3), with the board's outline, every part's outline and label, pin 1 and polarity marks, a legend, a title block (the
// project, its revision, the date, the side, the scale) and, when parts are labelled by BOM line, the lines on the page. Drawn with
// jsPDF's own lines and text through the shared writer (`pdfDoc.ts`), which needs no page, so the MCP server makes it too.

export interface AssemblyPdf {
  bytes: Uint8Array
  pages: number
  /** The sides drawn, a page each (and the pages the BOM lines continue on after them). */
  sides: AssemblySide[]
}

/** The papers tried, in mm, landscape and portrait: the first a board fits at 2:1 or larger, else at 1:1, else A3 at the scale it fits. */
const PAPERS = [
  { name: "A4", width: 297, height: 210 },
  { name: "A4", width: 210, height: 297 },
  { name: "A3", width: 420, height: 297 },
  { name: "A3", width: 297, height: 420 },
]

/** The scales a drawing is made at, largest first, and how the title block says each. */
const SCALES: [number, string][] = [
  [20, "20:1"],
  [10, "10:1"],
  [8, "8:1"],
  [5, "5:1"],
  [4, "4:1"],
  [3, "3:1"],
  [2.5, "5:2"],
  [2, "2:1"],
  [1.5, "3:2"],
  [1, "1:1"],
  [2 / 3, "2:3"],
  [0.5, "1:2"],
  [0.4, "1:2.5"],
  [0.25, "1:4"],
  [0.2, "1:5"],
  [0.1, "1:10"],
  [0.05, "1:20"],
]

/** The frame's margin from the paper's edge, the gap inside it, and the title block's size, in mm. */
const MARGIN = 10
const GAP = 6
const TITLE = { width: 128, height: 30 }
/** The width of the BOM lines' column beside the drawing, in mm. */
const TABLE_WIDTH = 112
const ROW = 3.8

const INK: [number, number, number] = [31, 29, 26]
const SOFT: [number, number, number] = [120, 116, 110]
const LINE: [number, number, number] = [175, 170, 163]
const MARK: [number, number, number] = [192, 38, 45]
/** The plus's pen in mm: as bold as the cathode band's thinnest, so neither of its strokes fades away at a viewer's zoom. */
const PLUS_PEN = 0.45

const pt = (mm: number) => mm * PT_PER_MM

interface Layout {
  paper: { name: string; width: number; height: number }
  scale: number
  scaleName: string
  /** Where the drawing goes on the paper, in mm from its top-left corner. */
  area: Box
  /** The BOM lines' column, when there is one. */
  table: Box | null
}

/**
 * The paper and scale for a view: the first paper that holds the drawing at 2:1 or larger (a small board's 0402s then have room for their
 * labels), else the first at 1:1, else A3 at the largest scale that fits.
 */
function layoutFor(view: AssemblyView, withTable: boolean): Layout {
  const w = Math.max(view.box.maxX - view.box.minX, 1)
  const h = Math.max(view.box.maxY - view.box.minY, 1)
  const fit = (paper: (typeof PAPERS)[number]) => {
    const inner = { minX: MARGIN + GAP, minY: MARGIN + GAP + 8, maxX: paper.width - MARGIN - GAP, maxY: paper.height - MARGIN - GAP - TITLE.height - 4 }
    const table = withTable ? { minX: inner.maxX - TABLE_WIDTH, minY: inner.minY, maxX: inner.maxX, maxY: inner.maxY } : null
    const area = table ? { ...inner, maxX: table.minX - GAP } : inner
    const most = Math.min((area.maxX - area.minX) / w, (area.maxY - area.minY) / h)
    const nice = SCALES.find(([s]) => s <= most + 1e-9)
    return { paper, area, table, most, scale: nice ? nice[0] : most, scaleName: nice ? nice[1] : `1:${Math.ceil(1 / most)}` }
  }
  const tried = PAPERS.map(fit)
  return tried.find((t) => t.scale >= 2) ?? tried.find((t) => t.scale >= 1) ?? tried.filter((t) => t.paper.name === "A3").sort((a, b) => b.scale - a.scale)[0]
}

/** The project's title block fields: its name, revision, company, author and the date it was saved (today, for one never saved). */
function titleFields(project: Project) {
  const saved = new Date(Number.isFinite(project.updatedAt) && project.updatedAt > 0 ? project.updatedAt : Date.now())
  return {
    title: project.name || "Untitled",
    revision: titleProperty(project, TITLE_PROPERTIES.revision.pattern)?.value ?? "",
    company: titleProperty(project, TITLE_PROPERTIES.company.pattern)?.value ?? "",
    drawnBy: titleProperty(project, TITLE_PROPERTIES.drawnBy.pattern)?.value ?? "",
    date: Number.isFinite(saved.getTime()) ? saved.toISOString().slice(0, 10) : "",
  }
}

const SIDE_NAME: Record<AssemblySide, string> = { top: "Top side", bottom: "Bottom side, seen from below (mirrored)" }

class Page {
  constructor(
    readonly pdf: PdfWriter,
    /** Board mm to paper mm. */
    readonly at: (p: Vec2) => Vec2,
  ) {}

  get doc() {
    return this.pdf.doc
  }

  pen(color: [number, number, number], widthMm: number, dash: number[] = []) {
    this.doc.setDrawColor(...color)
    this.doc.setLineWidth(pt(widthMm))
    this.doc.setLineDashPattern(
      dash.map((d) => pt(d)),
      0,
    )
    this.doc.setLineCap("round")
    this.doc.setLineJoin("round")
  }

  /** A polyline in paper mm. */
  path(points: Vec2[], closed: boolean, style: "S" | "F" | "FD" = "S") {
    if (points.length < 2) return
    const doc = this.doc
    doc.moveTo(pt(points[0].x), pt(points[0].y))
    for (let i = 1; i < points.length; i++) doc.lineTo(pt(points[i].x), pt(points[i].y))
    if (closed) doc.close()
    if (style === "S") doc.stroke()
    else if (style === "F") doc.fill()
    else doc.fillStroke()
  }

  line(a: Vec2, b: Vec2) {
    this.path([a, b], false)
  }

  text(s: string, x: number, y: number, face: PdfFace, sizeMm: number, o: { color?: [number, number, number]; align?: "left" | "center" | "right"; angle?: number; baseline?: "middle" | "alphabetic" | "top" } = {}) {
    this.pdf.setFace(face, pt(sizeMm))
    this.doc.setTextColor(...(o.color ?? INK))
    this.doc.text(s, pt(x), pt(y), { align: o.align ?? "left", baseline: o.baseline ?? "alphabetic", ...(o.angle ? { angle: o.angle } : {}) })
  }

  /** A text cut to a width in mm, with an ellipsis. */
  fit(s: string, face: PdfFace, sizeMm: number, width: number): string {
    if (this.pdf.textWidth(s, face, sizeMm) <= width) return s
    let lo = 0
    let hi = s.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (this.pdf.textWidth(`${s.slice(0, mid)}…`, face, sizeMm) <= width) lo = mid
      else hi = mid - 1
    }
    return `${s.slice(0, lo)}…`
  }
}

/** Half the width of a part's plus on paper, in mm: as large as the outline holds round it, never too small to read. */
function plusArm(part: AssemblyPart, scale: number): number {
  const p = part.plus
  if (!p) return 0
  const b = part.box
  const room = Math.min(p.x - b.minX, b.maxX - p.x, p.y - b.minY, b.maxY - p.y) * scale
  return Math.min(1.5, Math.max(0.6, room * 0.85))
}

/** The part of the outline's box a label goes in: all of it, less the end the plus is at, so the two never meet. */
function labelBox(part: AssemblyPart, scale: number): Box {
  const b = part.box
  const p = part.plus
  if (!p) return b
  const clear = (plusArm(part, scale) + 0.3) / scale
  const ends: [keyof Box, number][] = [
    ["minX", p.x - b.minX],
    ["maxX", b.maxX - p.x],
    ["minY", p.y - b.minY],
    ["maxY", b.maxY - p.y],
  ]
  const [side] = ends.sort((x, y) => x[1] - y[1])[0]
  const out = { ...b }
  if (side === "minX") out.minX = p.x + clear
  else if (side === "maxX") out.maxX = p.x - clear
  else if (side === "minY") out.minY = p.y + clear
  else out.maxY = p.y - clear
  // A part too small to give the plus its end keeps its whole box.
  return out.maxX - out.minX >= (b.maxX - b.minX) * 0.4 && out.maxY - out.minY >= (b.maxY - b.minY) * 0.4 ? out : b
}

/** A part's label, as large as its outline holds (across, or upward when that reads larger), never smaller than reads on paper. */
function label(page: Page, part: AssemblyPart, scale: number) {
  const face: PdfFace = "sans-bold"
  const em = Math.max(page.pdf.textWidth(part.label, face, 1), 0.3)
  const box = labelBox(part, scale)
  const w = (box.maxX - box.minX) * scale
  const h = (box.maxY - box.minY) * scale
  // The size that fits the box each way: the width of the text against one side, its cap height (0.72 em) against the other.
  const across = Math.min((w * 0.86) / em, (h * 0.62) / 0.72)
  const upward = Math.min((h * 0.86) / em, (w * 0.62) / 0.72)
  const clamp = (v: number) => Math.min(4.2, Math.max(1.8, v))
  // Turned only along a box taller than wide: a short label turned in a wide box reads wrong (a 9 on its side reads as a 6).
  const vertical = h > w && clamp(upward) > clamp(across) * 1.25
  const size = clamp(vertical ? upward : across)
  const c = page.at({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 })
  // Centred on the box from its start on the baseline, half its cap height below the middle: jsPDF's own centring and baseline shift
  // move along the page's axes, not a turned text's.
  const half = (em * size) / 2
  const drop = 0.36 * size
  const color = part.dnp ? SOFT : INK
  if (vertical) page.text(part.label, c.x + drop, c.y + half, face, size, { color, angle: 90 })
  else page.text(part.label, c.x - half, c.y + drop, face, size, { color })
}

function drawPart(page: Page, part: AssemblyPart, scale: number) {
  const doc = page.doc
  const color = part.dnp ? SOFT : INK
  page.pen(color, part.source === "box" ? 0.2 : 0.18, part.dnp ? [0.8, 0.6] : [])
  for (const l of part.outline) {
    const pts = l.points.map(page.at)
    if (l.fill && l.closed) {
      doc.setFillColor(...color)
      page.path(pts, true, "F")
    } else page.path(pts, l.closed)
  }
  if (part.dnp) {
    const a = page.at({ x: part.box.minX, y: part.box.minY })
    const b = page.at({ x: part.box.maxX, y: part.box.maxY })
    page.line(a, b)
    page.line({ x: a.x, y: b.y }, { x: b.x, y: a.y })
  }
  doc.setLineDashPattern([], 0)
  if (part.pin1) {
    const p = page.at(part.pin1)
    doc.setFillColor(...MARK)
    doc.circle(pt(p.x), pt(p.y), pt(Math.min(0.8, Math.max(0.5, 0.3 * scale))), "F")
  }
  if (part.cathode) {
    page.pen(MARK, Math.min(1, Math.max(0.45, 0.25 * scale)))
    doc.setLineCap("butt")
    page.line(page.at(part.cathode[0]), page.at(part.cathode[1]))
  }
  if (part.plus) {
    const p = page.at(part.plus)
    const r = plusArm(part, scale)
    page.pen(MARK, PLUS_PEN)
    page.line({ x: p.x - r, y: p.y }, { x: p.x + r, y: p.y })
    page.line({ x: p.x, y: p.y - r }, { x: p.x, y: p.y + r })
  }
  label(page, part, scale)
}

/** The frame, the side's name, the legend and the title block. */
function furniture(page: Page, paper: Layout["paper"], o: { project: Project; side: AssemblySide | null; heading: string; scaleName: string | null; page: number; pages: number; bom: boolean; parts: number }) {
  const doc = page.doc
  const f = titleFields(o.project)
  const frame = { minX: MARGIN, minY: MARGIN, maxX: paper.width - MARGIN, maxY: paper.height - MARGIN }
  page.pen(INK, 0.35)
  doc.rect(pt(frame.minX), pt(frame.minY), pt(frame.maxX - frame.minX), pt(frame.maxY - frame.minY), "S")
  page.text(o.heading, frame.minX + GAP, frame.minY + GAP + 3, "sans-bold", 5)
  if (o.side) page.text(`${o.parts} part${o.parts === 1 ? "" : "s"}${o.bom ? ", labelled by their line in the bill of materials" : ""}`, frame.minX + GAP, frame.minY + GAP + 8, "sans", 2.6, { color: SOFT })

  // The title block, against the frame's bottom-right corner, in rows of cells.
  const tb = { minX: frame.maxX - TITLE.width, minY: frame.maxY - TITLE.height, maxX: frame.maxX, maxY: frame.maxY }
  page.pen(INK, 0.25)
  doc.rect(pt(tb.minX), pt(tb.minY), pt(TITLE.width), pt(TITLE.height), "S")
  const rows = [tb.minY + 10, tb.minY + 17, tb.minY + 24]
  for (const y of rows) page.line({ x: tb.minX, y }, { x: tb.maxX, y })
  const cells = [tb.minX + 30, tb.minX + 62, tb.minX + 90]
  for (const x of cells) page.line({ x, y: rows[1] }, { x, y: rows[2] })
  const cell = (caption: string, value: string, x: number, y: number, width: number, size = 2.6, face: PdfFace = "sans") => {
    page.text(caption, x + 1.2, y + 2.2, "sans", 1.7, { color: SOFT })
    page.text(page.fit(value, face, size, width - 2.4), x + 1.2, y + 2.4 + size, face, size)
  }
  cell("Title", f.title, tb.minX, tb.minY, TITLE.width, 4, "sans-bold")
  cell("Drawing", o.side ? `Assembly drawing, ${SIDE_NAME[o.side].toLowerCase()}` : "Assembly drawing, bill of materials lines", tb.minX, rows[0], TITLE.width)
  cell("Revision", f.revision || "–", tb.minX, rows[1], cells[0] - tb.minX)
  cell("Date", f.date || "–", cells[0], rows[1], cells[1] - cells[0])
  cell("Scale", o.scaleName ?? "–", cells[1], rows[1], cells[2] - cells[1])
  cell("Page", `${o.page} of ${o.pages}`, cells[2], rows[1], tb.maxX - cells[2])
  const by = [f.company, f.drawnBy && `Drawn by ${f.drawnBy}`].filter(Boolean).join(" · ")
  page.text(page.fit(by || "Made with Cherry Blossom", "sans", 2.2, TITLE.width - 2.4), tb.minX + 1.2, rows[2] + 3.9, "sans", 2.2, { color: SOFT })

  if (!o.side) return
  // The legend, along the bottom of the frame left of the title block, in as many rows as that width takes (a portrait page has room for
  // two items a row), the last row at the bottom.
  const items: [(x: number, y: number) => void, string][] = [
    [
      (x, y) => {
        doc.setFillColor(...MARK)
        doc.circle(pt(x + 1.2), pt(y), pt(0.6), "F")
      },
      "Pin 1",
    ],
    [
      (x, y) => {
        page.pen(MARK, 0.7)
        doc.setLineCap("butt")
        page.line({ x: x + 1.2, y: y - 1.4 }, { x: x + 1.2, y: y + 1.4 })
      },
      "Cathode band",
    ],
    [
      (x, y) => {
        page.pen(MARK, PLUS_PEN)
        page.line({ x: x + 0.2, y }, { x: x + 2.2, y })
        page.line({ x: x + 1.2, y: y - 1 }, { x: x + 1.2, y: y + 1 })
      },
      "Positive",
    ],
    [
      (x, y) => {
        page.pen(SOFT, 0.18, [0.8, 0.6])
        doc.rect(pt(x), pt(y - 1.2), pt(2.4), pt(2.4), "S")
        doc.setLineDashPattern([], 0)
      },
      "Not fitted",
    ],
  ]
  const left = frame.minX + GAP
  const right = tb.minX - GAP
  const lines: { draw: (x: number, y: number) => void; text: string; x: number }[][] = [[]]
  let x = left
  for (const [draw, text] of items) {
    const width = 3.5 + page.pdf.textWidth(text, "sans", 2.4)
    if (x > left && x + width > right) {
      lines.push([])
      x = left
    }
    lines[lines.length - 1].push({ draw, text, x })
    x += width + 7
  }
  lines.forEach((row, i) => {
    const y = frame.maxY - 5 - (lines.length - 1 - i) * 4.5
    for (const it of row) {
      it.draw(it.x, y)
      page.text(it.text, it.x + 3.5, y + 0.9, "sans", 2.4)
    }
  })
}

/** The BOM lines' table in a box, from `rows[from]`; the index of the first row it had no room for. */
function table(page: Page, box: Box, rows: (BomLine & { line: number; here: string[] })[], from: number): number {
  const doc = page.doc
  const size = 2.15
  const cols = [
    { title: "#", width: 8 },
    { title: "Qty", width: 9 },
    { title: "Value", width: 28 },
    { title: "Footprint", width: 32 },
    { title: "On this side", width: box.maxX - box.minX - 77 },
  ]
  let y = box.minY
  page.text("Bill of materials lines", box.minX, y + 3, "sans-bold", 3)
  y += 6
  let x = box.minX
  for (const c of cols) {
    page.text(c.title, x + 1, y + 2.6, "sans-bold", size)
    x += c.width
  }
  y += ROW
  page.pen(INK, 0.2)
  page.line({ x: box.minX, y }, { x: box.maxX, y })
  let i = from
  for (; i < rows.length && y + ROW <= box.maxY; i++) {
    const r = rows[i]
    const cells = [String(r.line), String(r.refs.length), r.value || "–", r.footprint || "–", r.here.join(", ")]
    x = box.minX
    cells.forEach((text, j) => {
      page.text(page.fit(text, j === 0 ? "sans-bold" : "sans", size, cols[j].width - 2), x + 1, y + 2.7, j === 0 ? "sans-bold" : "sans", size)
      x += cols[j].width
    })
    y += ROW
    page.pen(LINE, 0.1)
    page.line({ x: box.minX, y }, { x: box.maxX, y })
  }
  doc.setLineDashPattern([], 0)
  return i
}

/**
 * The assembly drawing of the board as one PDF. `face` reads the Noto faces (`fetchPdfFace` in the browser, the files on a server). Parts
 * are labelled by reference, or with `labels: "bom"` by their line in the bill of materials, with the lines on the page.
 */
export async function assemblyPdf(project: Project, o: { face: PdfFaceLoader; labels?: AssemblyLabels }): Promise<AssemblyPdf> {
  const labels = o.labels ?? "reference"
  const drawing = assemblyDrawing(project, labels)
  const pdf = new PdfWriter(o.face, { title: `${project.name || "Board"}: assembly drawing`, subject: "Assembly drawing" })
  const bom = labels === "bom"
  // Each side's page, and the pages its BOM lines continue on: laid out first, so every page says how many there are.
  const plans = drawing.views.map((view) => {
    const layout = layoutFor(view, bom)
    const lines = new Map<number, string[]>()
    for (const p of view.parts) if (p.bomLine !== null) (lines.get(p.bomLine) ?? lines.set(p.bomLine, []).get(p.bomLine)!).push(p.ref)
    const rows = [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([line, here]) => ({ ...drawing.bom[line - 1], line, here }))
    const fits = (box: Box) => Math.max(1, Math.floor((box.maxY - box.minY - 6 - ROW) / ROW))
    let more = 0
    if (layout.table && rows.length > fits(layout.table)) {
      const full = { minX: MARGIN + GAP, minY: MARGIN + GAP + 8, maxX: layout.paper.width - MARGIN - GAP, maxY: layout.paper.height - MARGIN - GAP - TITLE.height - 4 }
      more = Math.ceil((rows.length - fits(layout.table)) / fits(full))
    }
    return { view, layout, rows, more }
  })
  const total = plans.reduce((n, p) => n + 1 + p.more, 0)
  let n = 0
  for (const { view, layout, rows, more } of plans) {
    const { paper, area, scale } = layout
    pdf.addPage(paper.width, paper.height)
    await pdf.useFaces(["sans", "sans-bold"])
    n++
    const cx = (view.box.minX + view.box.maxX) / 2
    const cy = (view.box.minY + view.box.maxY) / 2
    const ax = (area.minX + area.maxX) / 2
    const ay = (area.minY + area.maxY) / 2
    const page = new Page(pdf, (p) => ({ x: ax + (p.x - cx) * scale, y: ay - (p.y - cy) * scale }))
    const heading = view.side === "top" ? "TOP" : "BOTTOM"
    furniture(page, paper, { project, side: view.side, heading, scaleName: layout.scaleName, page: n, pages: total, bom, parts: view.parts.length })
    // The board: its edge and cutouts, then the parts over it.
    page.pen(INK, 0.35)
    for (const l of view.board.loops) page.path(l.map(page.at), true)
    for (const l of view.board.open) page.path(l.map(page.at), false)
    for (const part of view.parts) drawPart(page, part, scale)
    pdf.bookmark(view.side === "top" ? "Top side" : "Bottom side", n)
    let next = layout.table ? table(page, layout.table, rows, 0) : rows.length
    for (let k = 0; k < more && next < rows.length; k++) {
      pdf.addPage(paper.width, paper.height)
      n++
      const blank = new Page(pdf, (p) => p)
      furniture(blank, paper, { project, side: null, heading: `${heading}: BILL OF MATERIALS LINES, CONTINUED`, scaleName: null, page: n, pages: total, bom, parts: 0 })
      next = table(blank, { minX: MARGIN + GAP, minY: MARGIN + GAP + 8, maxX: paper.width - MARGIN - GAP, maxY: paper.height - MARGIN - GAP - TITLE.height - 4 }, rows, next)
    }
    await yieldToPage()
  }
  return { bytes: pdf.bytes(), pages: n, sides: drawing.views.map((v) => v.side) }
}
