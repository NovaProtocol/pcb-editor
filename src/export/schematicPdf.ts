import { svg2pdf } from "svg2pdf.js"
import { schematicSvg } from "../ai/vision/schematicSvg"
import { parseMarkup, TEXT_RULES } from "../lib/kicadText"
import { paperBox, paperMm, paperOf } from "../model/paper"
import { sheetUses, sheetView } from "../model/sheets"
import type { Project } from "../model/types"
import { pictureFiles, preloadImages } from "../store/imageFiles"
import { PdfWriter, PT_PER_MM, yieldToPage } from "./pdfDoc"
import { PDF_FACES, pdfFaceOf, type PdfFace, type PdfFaceLoader } from "./pdfFaces"
import { reachesPastPage } from "./schematicPages"

// The schematic as a PDF, as Altium's Smart PDF and KiCad's plot make one: every use of every sheet a page, in the tree's order, at its
// paper size and orientation, with its border, zones and title block. Each page is the one schematic renderer's picture (`schematicSvg`,
// what `look` draws) as a print, its text set right for svg2pdf (below), and drawn into the shared writer (`pdfDoc.ts`) as vectors with
// its text kept as text, so a reviewer can select it and search it for a reference or a net. Browser only: svg2pdf reads a DOM.

export interface SchematicPdf {
  bytes: Uint8Array
  pages: number
  /** The uses (KiCad's human path) whose drawing reaches past the page's edge, where the PDF ends as KiCad's plot does. */
  cut: string[]
}

/** `dominant-baseline`, which svg2pdf ignores, as the `alignment-baseline` it reads. */
const BASELINE: Record<string, string> = { "text-after-edge": "bottom", "text-before-edge": "top", central: "middle", middle: "middle" }

/** The text as svg2pdf will draw it (`transformXmlSpace`): newlines gone, tabs as spaces, trimmed, runs of spaces as one. */
const collapse = (s: string) => s.replace(/[\n\r]/g, "").replace(/\t/g, " ").trim().replace(/ +/g, " ")

/** The face a text of the renderer is set in: Noto Sans Mono for the monospaced family, weight 600 and over bold, italic on sans only. */
function faceOfText(t: Element): PdfFace {
  const weight = t.getAttribute("font-weight") ?? ""
  return pdfFaceOf({
    mono: /monospace/.test(t.getAttribute("font-family") ?? ""),
    bold: weight === "bold" || weight === "bolder" || Number(weight) >= 600,
    italic: t.getAttribute("font-style") === "italic",
  })
}

const textsOf = (svg: Element) => [...svg.getElementsByTagName("text")].filter((t) => collapse(t.textContent ?? ""))

/**
 * Where jsPDF puts the alphabetic baseline for each `alignment-baseline`, in font sizes below the text's point (jsPDF's `text`, whose line
 * height factor is 1.15): what a text split into runs (`markupRuns`) is placed by, since its runs are drawn on the alphabetic baseline.
 */
const BASELINE_DROP: Record<string, number> = { bottom: -0.15, top: 0.85, middle: 0.35 }

/** Noto's cap height, in font sizes: KiCad sizes its sub and superscript shifts by the glyph's height, which is the cap height here. */
const CAP = 0.714

type MarkupRun = { text: string; script: "sub" | "sup" | null; over: boolean }

/** KiCad's text markup as runs: `~{RESET}` overlined, `V_{IN}` and `x^{2}` smaller and shifted, nested as KiCad nests them (`parseMarkup`). */
function markupRuns(text: string): MarkupRun[] {
  const out: MarkupRun[] = []
  const walk = (node: ReturnType<typeof parseMarkup>, script: MarkupRun["script"], over: boolean) => {
    if (node.type === "text") {
      if (node.text) out.push({ text: node.text, script, over })
      return
    }
    const s = node.type === "sub" || node.type === "sup" ? node.type : script
    for (const child of node.children) walk(child, s, over || node.type === "over")
  }
  walk(parseMarkup(text), null, false)
  return out
}

const SVG_NS = "http://www.w3.org/2000/svg"

/**
 * A text with KiCad markup drawn as the canvas draws it (`WorldText`'s `markup`), which svg2pdf can't: each run is a text of its own on the
 * alphabetic baseline, placed by jsPDF's widths, a sub or superscript at KiCad's size and shift, and an overbar a line over its run.
 */
function splitMarkup(t: Element, runs: MarkupRun[], face: PdfFace, size: number, baseline: string | undefined, anchor: string | null, pdf: PdfWriter): void {
  const parent = t.parentNode
  if (!parent) return
  const sized = runs.map((r) => {
    const s = r.script ? size * TEXT_RULES.superSubSize : size
    const lead = r.text.length - r.text.trimStart().length
    return { ...r, size: s, width: pdf.textWidth(r.text, face, s), lead: lead ? pdf.textWidth(r.text.slice(0, lead), face, s) : 0 }
  })
  const total = sized.reduce((w, r) => w + r.width, 0)
  const x0 = (Number.parseFloat(t.getAttribute("x") ?? "0") || 0) - (anchor === "middle" ? total / 2 : anchor === "end" ? total : 0)
  const y0 = (Number.parseFloat(t.getAttribute("y") ?? "0") || 0) + (BASELINE_DROP[baseline ?? ""] ?? 0) * size
  const fill = t.getAttribute("fill") ?? "#000"
  const transform = t.getAttribute("transform")
  let x = x0
  for (const r of sized) {
    const shift = r.script ? r.size * CAP * (r.script === "sub" ? TEXT_RULES.subscriptShift : TEXT_RULES.superscriptShift) : 0
    const piece = r.text.trim()
    if (piece) {
      const run = t.cloneNode(false) as Element
      run.removeAttribute("alignment-baseline")
      run.setAttribute("text-anchor", "start")
      run.setAttribute("x", String(x + r.lead))
      run.setAttribute("y", String(y0 + shift))
      run.setAttribute("font-size", String(r.size))
      run.textContent = piece
      parent.insertBefore(run, t)
    }
    if (r.over && r.width > 0) {
      // Over the capitals, a little clear of them, trimmed at the ends as KiCad trims its own.
      const bar = t.ownerDocument.createElementNS(SVG_NS, "line")
      const y = y0 + shift - r.size * 0.86
      const trim = size * 0.04
      bar.setAttribute("x1", String(x + trim))
      bar.setAttribute("x2", String(x + r.width - trim))
      bar.setAttribute("y1", String(y))
      bar.setAttribute("y2", String(y))
      bar.setAttribute("stroke", fill)
      bar.setAttribute("stroke-width", String(size * 0.07))
      if (transform) bar.setAttribute("transform", transform)
      parent.insertBefore(bar, t)
    }
    x += r.width
  }
  parent.removeChild(t)
}

/**
 * Put a page's text the way svg2pdf.js (2.9) draws it right. It reads `alignment-baseline` and not `dominant-baseline`, which every text of
 * the renderer sets, so without this all of it would drop onto its alphabetic baseline; and it measures `text-anchor` offsets with the
 * browser's font for the `font-family` string, not the face the PDF embeds. So each text gets the embedded face's family, weight and
 * style, its baseline as `alignment-baseline`, and a centred or end-anchored text starts where it should, by the width jsPDF measures in
 * that face. The text's own `transform` carries that shift through its rotation. KiCad's markup (`~{RESET}`, `V_{IN}`) is drawn, not
 * printed as written (`splitMarkup`).
 */
export function adaptTexts(svg: Element, pdf: PdfWriter): void {
  for (const t of textsOf(svg)) {
    const face = faceOfText(t)
    const f = PDF_FACES[face]
    const content = collapse(t.textContent ?? "")
    t.textContent = content
    t.setAttribute("font-family", f.family)
    t.setAttribute("font-weight", f.style.startsWith("bold") ? "bold" : "normal")
    t.setAttribute("font-style", f.style.endsWith("italic") ? "italic" : "normal")
    const baseline = BASELINE[t.getAttribute("dominant-baseline") ?? ""]
    t.removeAttribute("dominant-baseline")
    const runs = /[~_^]\{/.test(content) ? markupRuns(content) : null
    if (runs && runs.some((r) => r.script || r.over)) {
      const size = Number.parseFloat(t.getAttribute("font-size") ?? "")
      if (Number.isFinite(size)) {
        splitMarkup(t, runs, face, size, baseline, t.getAttribute("text-anchor"), pdf)
        continue
      }
    }
    if (baseline) t.setAttribute("alignment-baseline", baseline)
    const anchor = t.getAttribute("text-anchor")
    if (anchor === "middle" || anchor === "end") {
      const size = Number.parseFloat(t.getAttribute("font-size") ?? "")
      const width = Number.isFinite(size) ? pdf.textWidth(content, face, size) : 0
      const x = Number.parseFloat(t.getAttribute("x") ?? "0") || 0
      t.setAttribute("x", String(x - (anchor === "middle" ? width / 2 : width)))
    }
    t.setAttribute("text-anchor", "start")
  }
}

/** The faces a page's text uses, so only those are fetched and embedded. */
export const facesOf = (svg: Element): Set<PdfFace> => new Set(textsOf(svg).map(faceOfText))

/**
 * The whole schematic as one PDF. `face` reads the Noto faces (`fetchPdfFace` in the browser); only the faces the pages use are read. A
 * page at a time: its SVG is drawn and let go before the next, and the page is given back to the browser between pages, with `onProgress`.
 */
export async function schematicPdf(project: Project, o: { face: PdfFaceLoader; onProgress?: (done: number, total: number) => void; signal?: AbortSignal }): Promise<SchematicPdf> {
  // A sheet's pictures in the file store are read first, or each is drawn as an empty frame.
  if (pictureFiles(project).length) await preloadImages(project)
  const uses = sheetUses(project)
  const pdf = new PdfWriter(o.face, { title: project.name || "Schematic", subject: "Schematic" })
  const parser = new DOMParser()
  const cut: string[] = []
  for (const [i, use] of uses.entries()) {
    o.signal?.throwIfAborted()
    o.onProgress?.(i, uses.length)
    const view = sheetView(project, use.path)
    const paper = paperOf(project, use.sheet)
    const mm = paperMm(paper)
    if (reachesPastPage(view, use.sheet)) cut.push(use.human)
    // A tenth of a millimetre a pixel: the renderer's screen minimum line widths (1.4 px) fall below the drawing's own.
    const svg = schematicSvg(view, paperBox(paper), { width: Math.round(mm.width * 10), height: Math.round(mm.height * 10) }, null, project)
    const doc = parser.parseFromString(svg, "image/svg+xml")
    const root = doc.documentElement
    if (root.nodeName !== "svg" || doc.getElementsByTagName("parsererror").length) throw new Error(`the page of ${use.human} couldn't be read`)
    pdf.addPage(mm.width, mm.height)
    await pdf.useFaces(facesOf(root))
    adaptTexts(root, pdf)
    await svg2pdf(root, pdf.doc, { x: 0, y: 0, width: mm.width * PT_PER_MM, height: mm.height * PT_PER_MM })
    pdf.bookmark(use.human, i + 1)
    await yieldToPage()
  }
  o.onProgress?.(uses.length, uses.length)
  return { bytes: pdf.bytes(), pages: uses.length, cut }
}
