import { ChevronRight, CircleAlert, CircleCheck, TriangleAlert } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { create } from "zustand"
import { describeVerify, verifyProjectParts, withPartChecks } from "../ai/partTools"
import { lookupFailure, supplierParts } from "../ai/supplierParts"
import { unconnectedPinSeverity } from "../model/checkRules"
import type { SchematicConnectivity } from "../model/connectivity"
import { ignoreCheck, restoreCheck, splitIgnored, type ErcFinding } from "../model/erc"
import { needsCheck, partFindings } from "../model/partChecks"
import type { DrcViolation, PcbAnalysis } from "../model/pcb"
import type { Project } from "../model/types"
import { agentBridgeCapability } from "../store/agentBridge"
import { getConnectivity, getErc, getLiveAnalysis, peekPcbAnalysis, useConnectivity, useErc, useFillTick, usePcbAnalysis } from "../store/analysis"
import { projectApi, useProjectStore } from "../store/projectStore"
import { uiApi, useUi } from "../store/uiStore"
import { TrustActions } from "./PinoutTrust"

export interface CheckItem {
  id: string
  severity: "error" | "warning"
  message: string
  where: "schematic" | "pcb"
  at: { x: number; y: number } | null
  /** Every place with this same finding; the list shows one row and steps through them. */
  ats: { x: number; y: number }[]
  count: number
  /** Selection a click makes, e.g. ["c:<id>"] for the part an electrical check is about. */
  select?: string[]
  /** Set on electrical checks, which can be ignored (`Project.ignoredChecks`). */
  ignoreKey?: string
  /** Set on a finding about where a project part's pinout came from: the part it is about, which Fix pinout opens and I checked this marks. */
  trustPart?: string
}

/** An electrical check finding as a row of the list: a warning, unless a project from KiCad sets its rule to an error. */
const ercItem = (f: ErcFinding): CheckItem => ({
  id: `erc:${f.key}`,
  severity: f.severity ?? "warning",
  message: f.message,
  where: "schematic",
  at: f.at,
  ats: [f.at],
  count: 1,
  select: [...f.componentIds.map((id) => `c:${id}`), ...f.labelIds.map((id) => `l:${id}`)],
  ignoreKey: f.key,
})

/** Electrical check findings the user has ignored, as rows. */
export function useIgnoredChecks(): CheckItem[] {
  const ignoredKeys = useProjectStore((s) => s.project?.ignoredChecks)
  const erc = useErc()
  return useMemo(() => (erc ? splitIgnored(erc, ignoredKeys).ignored.map(ercItem) : []), [erc, ignoredKeys])
}

/**
 * Every finding of the checks, errors first: the schematic's (unconnected pins, electrical checks, where project parts came from) and, with
 * `pcb`, the board's. Without it (counted outside the PCB view, `useCheckCounts`) the board's are left out.
 */
export function checksOf(project: Project, conn: SchematicConnectivity, pcb: PcbAnalysis | null, erc: ErcFinding[]): CheckItem[] {
  const refOf = new Map(project.components.map((c) => [c.id, c.ref]))
  const items: CheckItem[] = []
  const byMessage = new Map<string, CheckItem>()
  const add = (item: Omit<CheckItem, "ats" | "count">) => {
    const key = `${item.severity}:${item.where}:${item.message}`
    const same = byMessage.get(key)
    if (same) {
      same.count++
      if (item.at) same.ats.push(item.at)
      return
    }
    const full = { ...item, ats: item.at ? [item.at] : [], count: 1 }
    byMessage.set(key, full)
    items.push(full)
  }
  // A pin left open is a warning here; on a project from KiCad it is what the project makes KiCad's `pin_not_connected`, and not listed when it ignores it.
  const openPin = unconnectedPinSeverity(project)
  for (const p of openPin ? conn.unconnectedPins : []) {
    add({
      id: `u${p.componentId}${p.pin}`,
      severity: openPin!,
      message: `${refOf.get(p.componentId)} pin ${p.pin} (${p.name}) isn't connected`,
      where: "schematic",
      at: p.pos,
    })
  }
  // One row each: their messages name the part, so there is nothing to group.
  for (const f of splitIgnored(erc, project.ignoredChecks).active) items.push(ercItem(f))
  // A big board's checks are made in the background: say so while they are, so no finding below is taken for one of the board as it is now.
  if (!pcb) {
    // Not analysed here (counting outside the PCB view): the board's findings are left out, not taken for none.
  } else if (pcb.opening) {
    items.push({ id: "checks-opening", severity: "warning", message: "The board is being checked in the background: its connections and checks show here in a few seconds.", where: "pcb", at: null, ats: [], count: 1 })
  } else if (pcb.checksPending) {
    items.push({ id: "checks-pending", severity: "warning", message: "The board checks are running in the background. Those below are of the board before your last edit and will update.", where: "pcb", at: null, ats: [], count: 1 })
  }
  // The pours of an edit are being filled again: say so, so no finding below is taken for one of the new fill.
  if (pcb?.zonesPending) {
    items.push({ id: "pours-pending", severity: "warning", message: "Copper pours are being refilled. The board checks below are of the last fill and will update.", where: "pcb", at: null, ats: [], count: 1 })
  }
  // Pours with no fill yet join nothing, so the connections of their nets are left out until they are filled: say which.
  if (pcb?.connectionsPending?.length) {
    const names = pcb.connectionsPending.map((id) => conn.nets.find((n) => n.id === id)?.name ?? id)
    const named = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ")
    items.push({ id: "connections-pending", severity: "warning", message: `Copper pours are being filled. Unrouted connections on ${named} are counted once they are.`, where: "pcb", at: null, ats: [], count: 1 })
  }
  const unrouted = pcb?.violations.filter((v) => v.kind === "unrouted") ?? []
  if (unrouted.length) {
    items.push({
      id: "unrouted",
      severity: unrouted[0].severity,
      message: `${unrouted.length} ${unrouted.length === 1 ? "connection is" : "connections are"} not routed yet`,
      where: "pcb",
      at: unrouted[0].at,
      ats: unrouted.map((v) => v.at),
      count: 1,
    })
  }
  for (const v of pcb?.violations.filter((x: DrcViolation) => x.kind !== "unrouted") ?? []) {
    add({ id: v.id, severity: v.severity, message: v.message, where: "pcb", at: v.at })
  }
  // Project parts: where their pinout and land came from, and whether a supplier contradicts
  // them. First among their severity: one unverified part outweighs its unconnected pins.
  const bridge = !!agentBridgeCapability()
  const parts: CheckItem[] = partFindings(project).map((f) => {
    const message = bridge ? f.message.replace(/\bSakura\b/g, "The editor") : f.message
    const ats = project.components.filter((c) => f.componentIds.includes(c.id)).map((c) => ({ x: c.sch.x, y: c.sch.y }))
    return { id: `part:${f.partId}:${message}`, severity: f.severity, message, where: "schematic", at: ats[0] ?? null, ats, count: 1, ...(f.trust && { trustPart: f.partId }) }
  })
  return [...parts, ...items].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1))
}

export function useChecks(): CheckItem[] {
  const project = useProjectStore((s) => s.project)
  const conn = useConnectivity()
  const pcb = usePcbAnalysis()
  const erc = useErc()
  return useMemo(() => (project && conn && pcb && erc ? checksOf(project, conn, pcb, erc) : []), [project, conn, pcb, erc])
}

export interface CheckCounts {
  errors: number
  warnings: number
  /** Connections left to route, or null where the board's analysis isn't known yet. */
  unrouted: number | null
  /** The board's findings are counted in (`false`: of the schematic alone, the board not analysed yet). */
  board: boolean
}

/** How long after the last edit the counts outside the checks list are made again: typing a value doesn't count problems at every key. */
const COUNT_SETTLE_MS = 300

const useCounts = create<{ counts: CheckCounts | null }>(() => ({ counts: null }))
const setCounts = (counts: CheckCounts | null) => useCounts.setState({ counts })

/**
 * The problems the checks find, counted for what shows them while the list is closed or elsewhere: the checks drawer's header, the status bar
 * and the Project panel. Made by `CheckCounter`, once for all of them.
 */
export const useCheckCounts = (): CheckCounts | null => useCounts((s) => s.counts)

/**
 * Counts the checks' findings for `useCheckCounts`: the same findings the list shows, a moment after the last edit settles, on the page's idle
 * time. Outside the PCB view the board isn't analysed for them (that held the page 0.2 to 0.6 s an edit on a board of a hundred parts): its
 * findings are of the last analysis the views made, and none until the PCB has been opened. Mounted once, by the editor.
 */
export function CheckCounter() {
  const project = useProjectStore((s) => s.project)
  const view = useUi((s) => s.view)
  const tick = useFillTick((s) => s.tick)
  useEffect(() => {
    if (!project) return setCounts(null)
    let idle = 0
    const run = () => {
      const pcb = view === "pcb" ? getLiveAnalysis(project) : peekPcbAnalysis(project)
      const checks = checksOf(project, getConnectivity(project), pcb, getErc(project))
      // A big board's analysis while it opens has no connections or checks yet: nothing is known of them, rather than none left.
      const known = pcb && !pcb.opening ? pcb : null
      const unrouted = known ? known.violations.filter((v) => v.kind === "unrouted").length : null
      setCounts({ ...checkTotals(checks), unrouted, board: !!known })
    }
    const timer = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(run, { timeout: 1000 })
      else run()
    }, COUNT_SETTLE_MS)
    return () => {
      window.clearTimeout(timer)
      if (idle && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle)
    }
  }, [project, view, tick])
  return null
}

/** Parts made from memory and never checked: what the "Check against supplier data" button checks. */
const uncheckedParts = (project: Project | null) =>
  (project?.parts ?? []).filter((s) => needsCheck(s) && project!.components.some((c) => c.partId === s.id))

/** Check the project's unverified parts against supplier data and record the results, as one undoable edit. */
function VerifyParts() {
  const project = useProjectStore((s) => s.project)
  // A viewer can't record what a check finds, and each check spends their own lookups.
  const viewer = useProjectStore((s) => s.role === "viewer")
  const [state, setState] = useState<{ busy: boolean; note: string | null }>({ busy: false, note: null })
  const source = supplierParts()
  const pending = uncheckedParts(project)
  if (!source || !project || !pending.length || viewer) return state.note ? <p className="border-b border-line px-4 py-2 text-[12px] text-ink-2">{state.note}</p> : null
  const run = async () => {
    setState({ busy: true, note: null })
    try {
      const outcome = await verifyProjectParts(project, source, { only: pending.map((s) => s.id) })
      const open = useProjectStore.getState().project
      if (!open || open.id !== project.id) return setState({ busy: false, note: null })
      const { results } = outcome
      if (results.size) useProjectStore.getState().commit((p) => withPartChecks(p, results))
      const bad = [...results.values()].filter((r) => r.verdict === "contradicted").length
      // Lookups that failed are said so, with counts: "Checked 0" would read as nothing to check.
      setState({ busy: false, note: `${describeVerify(outcome).replace(/^Checked (\d+)/, "Checked $1 against supplier data")}${bad ? ` ${bad} contradicted.` : ""}` })
    } catch (e) {
      setState({ busy: false, note: lookupFailure(e) })
    }
  }
  return (
    <div className="border-b border-line px-4 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12.5px] text-ink-2">
          {pending.length} part{pending.length === 1 ? " isn't" : "s aren't"} checked against a supplier yet.
        </p>
        <button className="shrink-0 rounded-md bg-chrome-2 px-2.5 py-1 text-[12px] text-ink hover:bg-chrome disabled:opacity-60" disabled={state.busy} onClick={() => void run()}>
          {state.busy ? "Checking…" : "Check against supplier data"}
        </button>
      </div>
      {state.note && <p className="mt-1.5 text-[12px] text-ink-2">{state.note}</p>}
    </div>
  )
}

/** Problems a list of checks adds up to, counting each place a grouped finding occurs. */
export const checkTotals = (checks: CheckItem[]) => {
  const errors = checks.reduce((n, c) => n + (c.severity === "error" ? c.count : 0), 0)
  return { errors, warnings: checks.reduce((n, c) => n + c.count, 0) - errors }
}

/**
 * The checks' findings, each a row that goes to where it is. `dense` is the drawer under the canvas (`ChecksDrawer`): a table of one line a
 * finding (severity, where, what, how many places), as a workstation's messages list.
 */
export function ChecksPanel({ dense = false }: { dense?: boolean }) {
  const checks = useChecks()
  const ignored = useIgnoredChecks()
  const viewer = useProjectStore((s) => s.role === "viewer")
  const parts = useProjectStore((s) => s.project?.parts)
  const partsById = useMemo(() => new Map((parts ?? []).map((p) => [p.id, p])), [parts])
  const { errors } = checkTotals(checks)
  // Which occurrence of each grouped finding the next click goes to.
  const [step, setStep] = useState<Record<string, number>>({})
  const [showIgnored, setShowIgnored] = useState(false)
  const jump = (c: CheckItem) => {
    const i = (step[c.id] ?? 0) % c.ats.length
    const at = c.ats[i]
    // Focus first: a change of view drops the selection, so select after it.
    if (at) uiApi().focus(c.where, at.x, at.y)
    if (c.select) uiApi().select(c.select)
    setStep({ ...step, [c.id]: i + 1 })
  }
  const ignoredList = ignored.length > 0 && (
    <section className="border-b border-line">
      <h3>
        <button
          type="button"
          aria-expanded={showIgnored}
          onClick={() => setShowIgnored(!showIgnored)}
          className="flex w-full items-center gap-1.5 px-4 py-2.5 text-left text-[12px] text-ink-2 hover:text-ink"
        >
          <ChevronRight size={12} className={`shrink-0 text-ink-3 transition-transform ${showIgnored ? "rotate-90" : ""}`} />
          <span className="flex-1">Ignored</span>
          <span className="mono text-[11px] text-ink-3">{ignored.length}</span>
        </button>
      </h3>
      {showIgnored && (
        <ul>
          {ignored.map((c) => (
            <li key={c.id} className="flex items-start gap-2 border-t border-chrome-2 px-4 py-2 pl-[30px]">
              <button type="button" className="min-w-0 flex-1 text-left text-[12.5px] text-ink-3 hover:text-ink-2" onClick={() => jump(c)}>
                {c.message}
              </button>
              <button
                type="button"
                className="shrink-0 rounded px-1.5 py-0.5 text-[11.5px] text-ink-2 hover:bg-chrome-2 hover:text-ink"
                onClick={() => projectApi().commit((p) => restoreCheck(p, c.ignoreKey!))}
              >
                Restore
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
  if (!checks.length && dense) {
    return (
      <div>
        <p className="flex items-center gap-2 px-3 py-2.5 text-[12.5px] text-ink-2">
          <CircleCheck size={14} className="shrink-0 text-ok" />
          <span>
            <span className="font-[600] text-ink">No problems found.</span> Every pin is connected, every net is routed and the board meets its design rules.
          </span>
        </p>
        {ignoredList}
      </div>
    )
  }
  if (!checks.length) {
    return (
      <div>
        <div className="flex flex-col items-center px-6 py-12 text-center">
          <CircleCheck size={28} className="text-ok" />
          <p className="mt-3 font-[600] text-ink">No problems found</p>
          <p className="mt-1 text-[12.5px] text-ink-2">Every pin is connected, every net is routed and the board meets its design rules.</p>
        </div>
        {ignoredList}
      </div>
    )
  }
  if (dense) {
    return (
      <div>
        <VerifyParts />
        <table className="w-full table-fixed border-collapse text-left text-[12.5px]">
          <thead className="sticky top-0 z-[1] bg-surface text-[11.5px] text-ink-3">
            <tr className="h-7 border-b border-line">
              <th scope="col" className="w-8 font-normal">
                <span className="sr-only">Severity</span>
              </th>
              <th scope="col" className="w-[92px] font-normal">Where</th>
              <th scope="col" className="font-normal">
                {errors ? `${errors} ${errors === 1 ? "error blocks" : "errors block"} fabrication` : "No errors"} · select a row to go to it
              </th>
              <th scope="col" className="w-[72px] pr-3 text-right font-normal">Places</th>
              <th scope="col" className="w-[84px] font-normal">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {checks.map((c) => (
              // The whole row takes a click; its message is the button, for the keyboard and a screen reader.
              <tr
                key={c.id}
                onClick={() => c.ats.length && jump(c)}
                className={`border-b border-chrome-2 align-top focus-within:bg-select-soft ${c.ats.length ? "cursor-pointer hover:bg-chrome" : ""}`}
              >
                <td className="py-1.5 pl-3">
                  {c.severity === "error" ? <CircleAlert size={14} className="mt-px text-danger" aria-label="Error" /> : <TriangleAlert size={14} className="mt-px text-warn" aria-label="Warning" />}
                </td>
                <td className="py-1.5 text-ink-2">{c.where === "pcb" ? "PCB" : "Schematic"}</td>
                <td className="py-1.5 pr-3 text-ink">
                  <button
                    type="button"
                    disabled={!c.ats.length}
                    onClick={(e) => {
                      e.stopPropagation()
                      jump(c)
                    }}
                    className="w-full text-left outline-none disabled:cursor-default"
                  >
                    {c.message}
                    {c.count > 1 && <span className="sr-only"> · {c.count} places, select to step through them</span>}
                  </button>
                  {/* A part's pinout nobody checked: the part editor's pins, or the user's word for it (issue #230). */}
                  {c.trustPart && !viewer && partsById.get(c.trustPart) && (
                    <div className="pt-1" onClick={(e) => e.stopPropagation()}>
                      <TrustActions spec={partsById.get(c.trustPart)!} quiet onFix={() => uiApi().openPartEditor(c.trustPart!, { tab: "pins" })} />
                    </div>
                  )}
                </td>
                <td className="mono py-1.5 pr-3 text-right text-ink-2">{c.count > 1 ? c.count : ""}</td>
                <td className="py-1 pr-2 text-right">
                  {c.ignoreKey && (
                    <button
                      type="button"
                      title="Stop warning about this. It stays under Ignored, where you can restore it."
                      className="rounded px-1.5 py-0.5 text-[11.5px] text-ink-3 hover:bg-chrome-2 hover:text-ink"
                      onClick={(e) => {
                        e.stopPropagation()
                        projectApi().commit((p) => ignoreCheck(p, c.ignoreKey!))
                      }}
                    >
                      Ignore
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {ignoredList}
      </div>
    )
  }
  return (
    <div>
      <VerifyParts />
      <p className="border-b border-line px-4 py-3 text-[12.5px] text-ink-2">
        {errors ? `${errors} ${errors === 1 ? "error blocks" : "errors block"} fabrication. ` : "No errors. "}
        Select an item to jump to it.
      </p>
      <ul>
        {checks.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start border-b border-chrome-2 hover:bg-chrome">
            <button
              className="flex min-w-0 flex-1 items-start gap-2.5 px-4 py-2.5 text-left disabled:cursor-default"
              disabled={!c.ats.length}
              onClick={() => jump(c)}
            >
              {c.severity === "error" ? <CircleAlert size={15} className="mt-0.5 shrink-0 text-danger" /> : <TriangleAlert size={15} className="mt-0.5 shrink-0 text-warn" />}
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] text-ink">{c.message}</span>
                <span className="block text-[11.5px] text-ink-3">
                  {c.where === "pcb" ? "PCB" : "Schematic"}
                  {c.count > 1 && ` · ${c.count} places, select to step through them`}
                </span>
              </span>
              {c.count > 1 && <span className="mono mt-0.5 shrink-0 rounded-full bg-chrome-2 px-1.5 text-[11px] text-ink-2">{c.count}</span>}
            </button>
            {c.ignoreKey && (
              <button
                type="button"
                title="Stop warning about this. It stays under Ignored, where you can restore it."
                className="mr-3 mt-2 shrink-0 rounded px-1.5 py-0.5 text-[11.5px] text-ink-3 hover:bg-chrome-2 hover:text-ink"
                onClick={() => projectApi().commit((p) => ignoreCheck(p, c.ignoreKey!))}
              >
                Ignore
              </button>
            )}
            {/* A part's pinout nobody checked: the part editor's pins, or the user's word for it (issue #230). */}
            {c.trustPart && !viewer && partsById.get(c.trustPart) && (
              <div className="-mt-1 w-full pb-2.5 pl-[38px] pr-4">
                <TrustActions spec={partsById.get(c.trustPart)!} quiet onFix={() => uiApi().openPartEditor(c.trustPart!, { tab: "pins" })} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {ignoredList}
    </div>
  )
}
