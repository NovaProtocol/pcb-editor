import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { getDocumentProxy } from "unpdf"
import { PDF_FACES, type PdfFace, type PdfFaceLoader } from "../src/export/pdfFaces"

// The PDF exports' tests: the Noto faces read from disk (the browser fetches them by URL, `pdfFonts.ts`), and a PDF read back with pdf.js
// (unpdf) as a viewer reads it: its pages' sizes, their text with where each piece sits, its bookmarks and its properties.

const require = createRequire(import.meta.url)

export const facesRead: PdfFace[] = []

/** The faces as files, each read noted in `facesRead`. */
export const diskFace: PdfFaceLoader = async (face) => {
  facesRead.push(face)
  return readFileSync(require.resolve(PDF_FACES[face].file))
}

export interface PdfText {
  str: string
  /** The text's start on its baseline, in points from the page's bottom-left corner. */
  x: number
  y: number
  width: number
  /** The text's height in points (its font size, through its transform), and its direction. */
  size: number
  vertical: boolean
}

export interface ReadPage {
  width: number
  height: number
  texts: PdfText[]
  /** Every text of the page, joined by spaces. */
  text: string
  /** pdf.js's operators on the page, by name. */
  ops: string[]
}

export async function readPdf(bytes: Uint8Array) {
  // pdf.js takes the buffer over: a copy, so the caller's bytes stay readable.
  const pdf = await getDocumentProxy(bytes.slice())
  const { OPS } = await import("unpdf/pdfjs").catch(() => ({ OPS: {} as Record<string, number> }))
  const names = new Map(Object.entries(OPS).map(([k, v]) => [v as number, k]))
  const pages: ReadPage[] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const view = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const texts: PdfText[] = []
    for (const item of content.items) {
      if (!("str" in item) || !item.str) continue
      const [a, b, , , e, f] = item.transform as number[]
      texts.push({ str: item.str, x: e, y: f, width: item.width, size: Math.hypot(a, b), vertical: Math.abs(b) > Math.abs(a) })
    }
    const list = await page.getOperatorList()
    pages.push({ width: view.width, height: view.height, texts, text: texts.map((t) => t.str).join(" "), ops: list.fnArray.map((op) => names.get(op) ?? String(op)) })
  }
  const outline = ((await pdf.getOutline()) ?? []).map((o) => o.title)
  const info = (await pdf.getMetadata()).info as Record<string, unknown>
  return { pages, outline, info, count: pdf.numPages }
}
