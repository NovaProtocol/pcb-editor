import { paperBox, paperOf, sheetDrawingBox } from "../model/paper"
import { sheetUses, sheetView } from "../model/sheets"
import type { Project } from "../model/types"

// What the schematic's PDF will be, without the PDF writer: a page for every use of every sheet, and the ones whose drawing reaches past
// their page's edge, where the PDF cuts it off as KiCad's plot does. The Export dialog says it before the export; `schematicPdf.ts` after.

const EPS = 1e-6

/** Whether the sheet a view shows has something drawn past its page's edge. */
export function reachesPastPage(view: Project, sheet: string): boolean {
  const drawn = sheetDrawingBox(view)
  const page = paperBox(paperOf(view, sheet))
  return !!drawn && (drawn.minX < page.minX - EPS || drawn.maxX > page.maxX + EPS || drawn.minY < page.minY - EPS || drawn.maxY > page.maxY + EPS)
}

/** The uses (KiCad's human path, `/Power/`) whose drawing reaches past the page's edge. */
export const pagesPastEdge = (project: Project): string[] => sheetUses(project).flatMap((u) => (reachesPastPage(sheetView(project, u.path), u.sheet) ? [u.human] : []))
