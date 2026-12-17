import { jsPDF } from "jspdf"
import { PDF_FACES, type PdfFace, type PdfFaceLoader } from "./pdfFaces"

// The one PDF writer the exports share (the schematic, `schematicPdf.ts`, and the assembly drawing, `assemblyPdf.ts`): jsPDF (MIT),
// with the Noto faces embedded as they are first used (`pdfFaces.ts`), pages of their own sizes in points, bookmarks and the document's
// properties. Only the exports import it, and they are fetched with `import()` when one is asked for, so jsPDF never weighs on the editor.

export const PT_PER_MM = 72 / 25.4

/** A face's file as the base64 jsPDF's virtual file system takes. */
function base64(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  let s = ""
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** jsPDF's internal font record, which `getStringUnitWidth` measures with. */
type JsPdfFont = { fontName: string; fontStyle: string }

export class PdfWriter {
  private pdf: jsPDF | null = null
  private loaded = new Map<PdfFace, Promise<void>>()
  pages = 0

  constructor(
    private readonly load: PdfFaceLoader,
    private readonly meta: { title: string; subject: string },
  ) {}

  /** The jsPDF document; there is one once the first page is added. */
  get doc(): jsPDF {
    if (!this.pdf) throw new Error("the PDF has no page yet")
    return this.pdf
  }

  /** A new page `width` × `height` mm, standing or lying as its sides say. */
  addPage(widthMm: number, heightMm: number): void {
    const w = widthMm * PT_PER_MM
    const h = heightMm * PT_PER_MM
    const orientation = w > h ? "landscape" : "portrait"
    if (!this.pdf) {
      // Compressed, and only the fonts a page uses written; five decimals of a point or of a sheet unit is far below what prints.
      this.pdf = new jsPDF({ unit: "pt", format: [w, h], orientation, compress: true, putOnlyUsedFonts: true, floatPrecision: 5 })
      this.pdf.setProperties({ title: this.meta.title, subject: this.meta.subject, creator: "Cherry Blossom" })
    } else this.pdf.addPage([w, h], orientation)
    this.pages++
  }

  /** Embed the faces not embedded yet, each read once. Before any text in them is measured or drawn. */
  async useFaces(faces: Iterable<PdfFace>): Promise<void> {
    const doc = this.doc
    await Promise.all(
      [...new Set(faces)].map((face) => {
        let hit = this.loaded.get(face)
        if (!hit) {
          hit = this.load(face).then((bytes) => {
            const f = PDF_FACES[face]
            const file = `${f.family}-${f.style}.ttf`
            doc.addFileToVFS(file, base64(bytes))
            doc.addFont(file, f.family, f.style, "Identity-H")
          })
          this.loaded.set(face, hit)
        }
        return hit
      }),
    )
  }

  /** The font jsPDF draws a face with. */
  font(face: PdfFace): JsPdfFont {
    const f = PDF_FACES[face]
    return (this.doc.internal as unknown as { getFont(name: string, style: string): JsPdfFont }).getFont(f.family, f.style)
  }

  /** A text's width in the units of `size`, as jsPDF lays it out in that face: the advance widths, no kerning. */
  textWidth(text: string, face: PdfFace, size: number): number {
    return this.doc.getStringUnitWidth(text, { font: this.font(face), fontSize: size }) * size
  }

  /** Select a face and size for the next `doc.text`. */
  setFace(face: PdfFace, sizePt: number): void {
    const f = PDF_FACES[face]
    this.doc.setFont(f.family, f.style)
    this.doc.setFontSize(sizePt)
  }

  /** A bookmark to a page (from 1). */
  bookmark(title: string, page: number): void {
    this.doc.outline.add(null, title, { pageNumber: page })
  }

  bytes(): Uint8Array {
    return new Uint8Array(this.doc.output("arraybuffer"))
  }
}

/** Let the page paint and the progress show between pages, so a long export never freezes the tab. */
export const yieldToPage = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
