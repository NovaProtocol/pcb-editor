import { bomLines } from "../export/bom"
import { jlcpcbPartNumber } from "../export/jlcpcb"
import { outlineWarning } from "../export/outlineGuard"
import { naturalCompare } from "../lib/natural"
import type { SchematicConnectivity } from "../model/connectivity"
import { onBoard } from "../model/partFlags"
import { resolvedComponents } from "../model/ruleAreas"
import type { ComponentInstance, Project } from "../model/types"
import { getLiveAnalysis } from "../store/analysis"

// What stands between the board and a fab, worked out once for the Export dialog and the Fabrication panel.

export interface BoardReadiness {
  /** What a fab can't cut of the outline as it is drawn, or null. */
  warning: string | null
  /** The board's DRC errors and warnings, and the connections left to route; null while they are being worked out. */
  checks: { errors: number; warnings: number; unrouted: number } | null
}

/**
 * The board's outline, errors and open connections. Of the views' analysis, not `getPcbAnalysis`: that one fills every pour on the page's thread,
 * and the dialog waited for it before it showed (110 s on an 8-layer board of 715 parts opened on its schematic, the page frozen meanwhile). Pours
 * with no fill yet are filled in the worker, and a big board is checked there; until then `checks` is null. Read again on each `useFillTick`.
 */
export function boardReadiness(project: Project): BoardReadiness {
  const warning = outlineWarning(project)
  const analysis = getLiveAnalysis(project)
  if (analysis.opening || analysis.checksPending || analysis.zonesPending || analysis.connectionsPending?.length) return { warning, checks: null }
  // Unrouted connections are counted on their own (a project from KiCad makes them errors, as KiCad's unconnected_items is one).
  const found = analysis.violations.filter((v) => v.kind !== "unrouted")
  const errors = found.filter((v) => v.severity === "error").length
  return { warning, checks: { errors, warnings: found.length - errors, unrouted: analysis.ratsnest.length } }
}

/** The parts that go on the board and aren't placed on it yet. An export places them. */
export const unplacedParts = (project: Project): ComponentInstance[] => resolvedComponents(project).filter((c) => !c.pcb.placed && onBoard(c))

/** The connections the placed parts need, routed or not: a net with n placed pins needs n - 1. */
export function connectionsNeeded(conn: SchematicConnectivity, placed: ReadonlySet<string>): number {
  let connections = 0
  for (const n of conn.nets) {
    const pins = new Set(n.pins.filter((p) => placed.has(p.componentId)).map((p) => `${p.componentId}:${p.pin}`))
    connections += Math.max(0, pins.size - 1)
  }
  return connections
}

/**
 * The parts of the bill of materials, and those an assembler can't order from it: with neither a manufacturer's part number (the MPN column) nor
 * an LCSC one. By designator.
 */
export function partNumbers(project: Project): { total: number; missing: ComponentInstance[] } {
  const byRef = new Map<string, ComponentInstance>()
  for (const c of project.components) if (!byRef.has(c.ref)) byRef.set(c.ref, c)
  let total = 0
  const missing: ComponentInstance[] = []
  for (const line of bomLines(project)) {
    total += line.refs.length
    if (line.mpn.trim()) continue
    for (const ref of line.refs) {
      const c = byRef.get(ref)
      if (c && !jlcpcbPartNumber(project, c)) missing.push(c)
    }
  }
  return { total, missing: missing.sort((a, b) => naturalCompare(a.ref, b.ref)) }
}
