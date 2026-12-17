// The faces the PDF exports set their text in: Noto Sans and Noto Sans Mono (SIL OFL 1.1), from the TTF files of
// `@expo-google-fonts/noto-sans` and `@expo-google-fonts/noto-sans-mono`. A PDF's standard fonts encode only WinAnsi, so Ω, Greek μ and
// Cyrillic would come out garbled; jsPDF subsets an embedded TrueType face instead and writes its ToUnicode map, so the file stays small
// and its text can be searched. Plain data, imported by the writer (`pdfDoc.ts`), the browser's loader (`pdfFonts.ts`) and the MCP
// server's (`apps/website/src/app/api/mcp/pdf-faces.ts`) alike.

export type PdfFace = "sans" | "sans-bold" | "sans-italic" | "sans-bold-italic" | "mono" | "mono-bold"

/** The family a face is registered under in jsPDF, and its style there. */
export const PDF_FACES: Record<PdfFace, { family: "NotoSans" | "NotoSansMono"; style: "normal" | "bold" | "italic" | "bolditalic"; file: string }> = {
  sans: { family: "NotoSans", style: "normal", file: "@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf" },
  "sans-bold": { family: "NotoSans", style: "bold", file: "@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf" },
  "sans-italic": { family: "NotoSans", style: "italic", file: "@expo-google-fonts/noto-sans/400Regular_Italic/NotoSans_400Regular_Italic.ttf" },
  "sans-bold-italic": { family: "NotoSans", style: "bolditalic", file: "@expo-google-fonts/noto-sans/700Bold_Italic/NotoSans_700Bold_Italic.ttf" },
  mono: { family: "NotoSansMono", style: "normal", file: "@expo-google-fonts/noto-sans-mono/400Regular/NotoSansMono_400Regular.ttf" },
  "mono-bold": { family: "NotoSansMono", style: "bold", file: "@expo-google-fonts/noto-sans-mono/700Bold/NotoSansMono_700Bold.ttf" },
}

export const PDF_FACE_NAMES = Object.keys(PDF_FACES) as PdfFace[]

/** Reads a face's TTF file: fetched by URL in the browser (`fetchPdfFace`), read from disk on a server or in a test. */
export type PdfFaceLoader = (face: PdfFace) => Promise<ArrayBuffer | Uint8Array>

/** The face of a text: mono or sans, bold or not, italic on sans only (Noto Sans Mono has no italic). */
export function pdfFaceOf(o: { mono?: boolean; bold?: boolean; italic?: boolean }): PdfFace {
  if (o.mono) return o.bold ? "mono-bold" : "mono"
  return o.bold ? (o.italic ? "sans-bold-italic" : "sans-bold") : o.italic ? "sans-italic" : "sans"
}
