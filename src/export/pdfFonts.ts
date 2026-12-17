import type { PdfFace } from "./pdfFaces"

// The PDF faces in the browser: each TTF is an asset the bundler emits (the literal `new URL(..., import.meta.url)` is what it looks for,
// as `zoneFill.worker.ts` does for its WASM), fetched only when a PDF uses the face. Never imported by the MCP server, which reads the
// files from disk (`McpHost.pdfFaces`).

function faceUrl(face: PdfFace): URL {
  switch (face) {
    case "sans":
      return new URL("@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf", import.meta.url)
    case "sans-bold":
      return new URL("@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf", import.meta.url)
    case "sans-italic":
      return new URL("@expo-google-fonts/noto-sans/400Regular_Italic/NotoSans_400Regular_Italic.ttf", import.meta.url)
    case "sans-bold-italic":
      return new URL("@expo-google-fonts/noto-sans/700Bold_Italic/NotoSans_700Bold_Italic.ttf", import.meta.url)
    case "mono":
      return new URL("@expo-google-fonts/noto-sans-mono/400Regular/NotoSansMono_400Regular.ttf", import.meta.url)
    case "mono-bold":
      return new URL("@expo-google-fonts/noto-sans-mono/700Bold/NotoSansMono_700Bold.ttf", import.meta.url)
  }
}

const fetched = new Map<PdfFace, Promise<ArrayBuffer>>()

/** A face's TTF, fetched once per page load. */
export function fetchPdfFace(face: PdfFace): Promise<ArrayBuffer> {
  let hit = fetched.get(face)
  if (!hit) {
    hit = fetch(faceUrl(face)).then((r) => {
      if (!r.ok) throw new Error(`the PDF's font didn't load (${r.status})`)
      return r.arrayBuffer()
    })
    // A failed fetch is tried again next time rather than remembered.
    hit.catch(() => fetched.delete(face))
    fetched.set(face, hit)
  }
  return hit
}
