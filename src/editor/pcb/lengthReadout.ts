import type { SchematicConnectivity } from "../../model/connectivity"
import { lengthStatuses, type NetLengthStatus } from "../../model/lengthTargets"
import { netLengths, type NetLength } from "../../model/netLengths"
import type { Project } from "../../model/types"

export { standingWords, targetWords } from "../../model/lengthTargets"

// #433: the lengths the views show (the Nets page, the Inspector, the tune tool's and the route's hint line), made once for the analysis shown.

export interface BoardLengths {
  /** Every net with copper, by name. */
  lengths: Map<string, NetLength>
  /** The nets of classes with length targets, against them. */
  statuses: Map<string, NetLengthStatus>
}

/** The analysis's nets of tracks and vias: what the lengths are read from. */
interface Nets {
  traceNet: ReadonlyMap<string, string | null>
  viaNet: ReadonlyMap<string, string | null>
}

let kept: { project: Project; traceNet: Nets["traceNet"]; value: BoardLengths } | null = null

/** The board's lengths for the analysis shown; the same answer for the same project and analysis (selecting one track after another asks again and again). */
export function boardLengths(project: Project, conn: SchematicConnectivity, a: Nets): BoardLengths {
  if (kept?.project !== project || kept.traceNet !== a.traceNet) {
    const lengths = new Map(netLengths(project, conn, a.traceNet, a.viaNet).map((n) => [n.net, n]))
    kept = { project, traceNet: a.traceNet, value: { lengths, statuses: lengthStatuses(project, conn, lengths) } }
  }
  return kept.value
}
