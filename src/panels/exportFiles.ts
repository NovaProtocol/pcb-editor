import { buildFabricationZip, downloadBlob, downloadProjectFile, downloadText, fabricationAssembly, projectFileName } from "../export/bundle"
import { circuitJsonFile } from "../export/circuitJson"
import { outlineWarning } from "../export/outlineGuard"
import { bomCsv } from "../export/bom"
import type { PdfFace } from "../export/pdfFaces"
import { pnpCsv } from "../export/pnp"
import type { ModelProgress } from "../export/placedModels"
import { naturalCompare } from "../lib/natural"
import { autoPlacePcb } from "../model/ops"
import { onBoard } from "../model/partFlags"
import { resolvedComponents } from "../model/ruleAreas"
import type { Project } from "../model/types"
import { getPcbAnalysis } from "../store/analysis"
import { loadBomPricing } from "../store/digikey"
import { projectApi } from "../store/projectStore"
import type { ExportFormat, ExportModelSettings } from "../store/settings"

// Making and downloading the files the Export dialog lists (`ExportDialog.tsx`), and the words and the placed project it shares with the
// Fabrication panel (`FabricationPanel.tsx`). What each export writes is `src/export`.

/**
 * Exports need every part on the board; place stragglers first so nothing lands at the origin. A
 * viewer can't place them in the project, so their export places them in the copy it writes.
 */
export function placedProject(): Project {
  const p = projectApi().project!
  if (resolvedComponents(p).some((c) => !c.pcb.placed && onBoard(c))) {
    if (projectApi().role === "viewer") return autoPlacePcb(p)
    projectApi().commit((x) => autoPlacePcb(x))
  }
  return projectApi().project!
}

/** "J1, R3 and U2", or the first few and how many more. */
export function listRefs(refs: string[], most = 6): string {
  const sorted = [...refs].sort(naturalCompare)
  if (sorted.length <= most) return sorted.length > 1 ? `${sorted.slice(0, -1).join(", ")} and ${sorted[sorted.length - 1]}` : sorted.join("")
  return `${sorted.slice(0, most).join(", ")} and ${sorted.length - most} more`
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export { loadBomPricing } from "../store/digikey"

/** The PDF faces, fetched with the font module when a PDF is first made. */
const pdfFace = async (face: PdfFace) => (await import("../export/pdfFonts")).fetchPdfFace(face)

/** Make and download one export of the open project; resolves to the line said after it. */
export async function exportFormat(
  format: ExportFormat,
  models: ExportModelSettings,
  o: { onProgress: (p: ModelProgress) => void; onStatus: (text: string | null) => void; signal: AbortSignal; assemblyBom: boolean },
): Promise<string> {
  if (format === "schematic-pdf") {
    // The schematic as it is: nothing is placed on the board for it, so a viewer's export and an editor's change nothing.
    const p = projectApi().project!
    // The PDF writer, its SVG reader and the fonts are fetched when a PDF is first asked for.
    const { schematicPdf } = await import("../export/schematicPdf")
    const { bytes, pages, cut } = await schematicPdf(p, { face: pdfFace, signal: o.signal, onProgress: (done, total) => o.onStatus(done < total ? `Drawing page ${done + 1} of ${total}` : null) })
    o.signal.throwIfAborted()
    downloadBlob(new Blob([bytes as BlobPart], { type: "application/pdf" }), projectFileName(p, "schematic.pdf"))
    const said = `Exported the schematic as a PDF of ${plural(pages, "page")}.`
    return cut.length ? `${said} Cut off at the page's edge: ${cut.join(", ")}. Fit their pages in the Inspector.` : said
  }
  const p = placedProject()
  const reader = async () => (await import("../editor/three/files/library")).browserModelReader
  switch (format) {
    case "fabrication": {
      // The assembly drawing goes in with the files; a font that doesn't load leaves it out rather than the whole export.
      let assembly: Awaited<ReturnType<typeof fabricationAssembly>> | null = null
      let missed: string | null = null
      try {
        o.onStatus("Drawing the assembly drawing…")
        assembly = await fabricationAssembly(p, pdfFace)
      } catch (e) {
        missed = e instanceof Error ? e.message : String(e)
      } finally {
        o.onStatus(null)
      }
      const bom = bomCsv(p, await loadBomPricing(p))
      const blob = await buildFabricationZip(p, { assembly, bom })
      o.signal.throwIfAborted()
      downloadBlob(blob, projectFileName(p, "zip"))
      const warning = outlineWarning(p)
      const analysis = getPcbAnalysis(p)
      const errors = analysis.violations.filter((v) => v.severity === "error" && v.kind !== "unrouted").length
      const unrouted = analysis.ratsnest.length
      // A drawing left out is said whatever else is.
      const without = missed ? ` The assembly drawing isn't in it: ${missed}.` : ""
      if (warning) return `Exported, but: ${warning}${without}`
      if (errors || unrouted) return `Exported with ${[errors && plural(errors, "DRC error"), unrouted && plural(unrouted, "unrouted connection")].filter(Boolean).join(" and ")}. Check before ordering.${without}`
      if (missed) return `Exported Gerbers, drill file, BOM and pick-and-place, without the assembly drawing: ${missed}.`
      return "Exported Gerbers, drill file, BOM, pick-and-place and the assembly drawing."
    }
    case "assembly": {
      const { assemblyPdf } = await import("../export/assemblyPdf")
      const { bytes, sides } = await assemblyPdf(p, { face: pdfFace, labels: o.assemblyBom ? "bom" : "reference" })
      o.signal.throwIfAborted()
      downloadBlob(new Blob([bytes as BlobPart], { type: "application/pdf" }), projectFileName(p, "assembly.pdf"))
      const which = sides.length === 2 ? "the top and the bottom" : `the ${sides[0] ?? "top"}`
      return `Exported the assembly drawing of ${which}${o.assemblyBom ? ", parts numbered by BOM line" : ""}.`
    }
    case "bom":
      downloadText(bomCsv(p, await loadBomPricing(p)), projectFileName(p, "bom.csv"), "text/csv")
      return "Exported the bill of materials."
    case "pnp":
      downloadText(pnpCsv(p), projectFileName(p, "pnp.csv"), "text/csv")
      return "Exported the pick-and-place file."
    case "circuit-json":
      downloadText(circuitJsonFile(p).text, projectFileName(p, "circuit.json"), "application/json")
      return "Exported Circuit JSON, which tscircuit and its tools read."
    case "kicad": {
      // The KiCad writer is a few megabytes of its own, fetched when it is first asked for.
      const { kicadZip } = await import("../export/kicad")
      const options = models.kicad ? { models: { reader: await reader(), copyLibrary: models.kicadLibrary, onProgress: o.onProgress, signal: o.signal } } : {}
      const { blob } = await kicadZip(p, options)
      o.signal.throwIfAborted()
      downloadBlob(blob, projectFileName(p, "kicad.zip"))
      return models.kicad ? "Exported a KiCad project with its 3D models." : "Exported a KiCad project: schematic, board and project file."
    }
    case "altium": {
      const { altiumZip } = await import("../export/altium")
      const options = models.altium ? { models: { reader: await reader(), onProgress: o.onProgress, signal: o.signal } } : {}
      const { blob } = await altiumZip(p, options)
      o.signal.throwIfAborted()
      downloadBlob(blob, projectFileName(p, "altium.zip"))
      return models.altium ? "Exported an Altium project with its 3D models." : "Exported an Altium project: schematic, board and project file."
    }
    case "step": {
      // The STEP writer and the model files it reads are fetched when it is first asked for.
      const { stepFile } = await import("../export/step3d")
      const { text } = await stepFile(p, await reader(), { onProgress: o.onProgress, signal: o.signal })
      o.signal.throwIfAborted()
      downloadText(text, projectFileName(p, "step"), "model/step")
      return "Exported the board and its parts as a STEP assembly."
    }
    case "project":
      downloadProjectFile(projectApi().project!)
      return "Exported the project file."
  }
}
