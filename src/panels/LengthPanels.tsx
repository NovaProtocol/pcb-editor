import { useMemo } from "react"
import { boardLengths, standingWords, targetWords, type BoardLengths } from "../editor/pcb/lengthReadout"
import { offTarget, type NetLengthStatus } from "../model/lengthTargets"
import { setClassLength, type LengthField } from "../model/netClasses"
import { formatLength } from "../model/rules"
import type { DesignRules, NetClass, Project } from "../model/types"
import { getConnectivity, getLiveAnalysis, usePcbAnalysis } from "../store/analysis"
import { projectApi, useProjectStore } from "../store/projectStore"
import { LengthInput, RuleGroup, RuleRow, useLengthUnit } from "../ui/form"

// #433: net lengths on the project pages: a column of the Nets page, and a class's length targets on the Net classes page.

/**
 * The board's lengths for the analysis shown; null while a big board's connections are still being found. During a drag or a route, the board's as it
 * began (`transientBase`): every frame of one is a new project, and the lengths go through the whole board.
 */
export function useBoardLengths(project: Project): BoardLengths | null {
  const base = useProjectStore((s) => s.transientBase)
  const pcb = usePcbAnalysis()
  return useMemo(() => {
    const p = base ?? project
    const a = base ? getLiveAnalysis(base) : pcb
    return a && !a.opening ? boardLengths(p, getConnectivity(p), a) : null
  }, [project, pcb, base])
}

/** A net's length in the Nets page's list, and for a net with a length target how far it is off it, as the Inspector and Checks say (red when out of it). */
export function NetLengthCell({ length, status }: { length: number | undefined; status: NetLengthStatus | undefined }) {
  const unit = useLengthUnit()
  if (length === undefined) return <span className="mono w-[76px] text-right text-[11.5px]">-</span>
  const delta = status ? offTarget(status) : null
  const off = !!status?.problem
  return (
    <span
      className={`mono flex w-[76px] flex-col items-end whitespace-nowrap text-right text-[11.5px] leading-tight ${off ? "text-danger" : ""}`}
      title={status ? `${standingWords(status)}; target ${targetWords(status)}` : "Tracks, vias and what the pads' packages add"}
      aria-label={`Length of the net${off ? ", off its target" : ""}`}
    >
      {formatLength(length, unit, true)}
      {delta !== null && Math.abs(delta) >= 0.0005 && (
        <span className="text-[10.5px]">
          {delta > 0 ? "+" : "−"}
          {formatLength(Math.abs(delta), unit)}
        </span>
      )}
    </span>
  )
}

const LENGTH_ROWS: { field: LengthField; label: string; hint: string }[] = [
  { field: "minLength", label: "Shortest", hint: "The least a net of the class may be: tracks, vias and what its pads' packages add. Checks says when one is shorter" },
  { field: "maxLength", label: "Longest", hint: "The most a net of the class may be. Checks says when one is longer" },
  { field: "matchTolerance", label: "Match within", hint: "Every net of the class within this of the class's longest net (a bus, or the two nets of a pair). The tune tool tunes them to it" },
]

/** A class's length targets: what Checks compares its nets with, and what the tune tool tunes them to. */
export function ClassLengthRules({ cls }: { cls: NetClass }) {
  const commit = (fn: (r: DesignRules) => DesignRules) => projectApi().commit((p) => ({ ...p, rules: fn(p.rules), updatedAt: Date.now() }))
  return (
    <RuleGroup title="Length">
      {LENGTH_ROWS.map((f) => (
        <RuleRow key={f.field} label={f.label} hint={f.hint}>
          <LengthInput
            ariaLabel={`${cls.name} ${f.label} length`}
            min={0}
            optional
            placeholder="None"
            value={cls[f.field] ?? null}
            onCommit={(v) => commit((r) => setClassLength(r, cls.name, f.field, v === null ? undefined : v))}
          />
        </RuleRow>
      ))}
    </RuleGroup>
  )
}
