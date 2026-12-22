import { ArrowDown, ArrowUp, CircleCheck, CircleDashed, Crosshair, Eye, EyeOff, Search, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { findTarget } from "../editor/pcb/boardFind"
import type { BoardLengths } from "../editor/pcb/lengthReadout"
import { naturalCompare } from "../lib/natural"
import { classIndex, classNameOf, hasNetClasses } from "../model/netClasses"
import { netLooks, setNetRatsnest, showAllRatsnest } from "../model/netColors"
import type { Net, Project } from "../model/types"
import { getConnectivity, getLiveAnalysis, useConnectivity, usePcbAnalysis } from "../store/analysis"
import { projectApi, useProjectStore } from "../store/projectStore"
import { uiApi, useUi } from "../store/uiStore"
import { NetLengthCell, useBoardLengths } from "./LengthPanels"
import { NetFields } from "./ProjectInspector"

/**
 * The Nets tab of the right panel: every net of the design in one list, as a workstation's net panel. Its colour, class, pins and, on the
 * PCB, the connections still to route and its length; an eye hides its ratsnest. A row lights its net on the schematic or the board, and the
 * lit net's settings (colour, class, trace width, how Tidy draws it) open under the list; a double-click, or the target, frames it on the
 * board. The arrow keys go through the rows, lighting each.
 */

type SortKey = "name" | "pins" | "open" | "length"

/** Where the list stops: past it, the filter finds the rest. A board of thousands of nets keeps its panel quick. */
const LIST_LIMIT = 600

/** What the board says of each net: connections left to route and lengths. Absent off the PCB, where the board isn't analysed for it. */
interface BoardFacts {
  open: Map<string, number>
  lengths: BoardLengths | null
}

/** A design rule change from the list, dated as the project's settings date theirs. */
const commitRules = (fn: (p: Project) => Project["rules"]) => projectApi().commit((p) => ({ ...p, rules: fn(p), updatedAt: Date.now() }))

export function NetsPanel() {
  const view = useUi((s) => s.view)
  return view === "pcb" ? <BoardNets /> : <NetList facts={null} />
}

function BoardNets() {
  const project = useProjectStore((s) => s.project)
  const pcb = usePcbAnalysis()
  const lengths = useBoardLengths(project!)
  const open = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of pcb?.ratsnest ?? []) m.set(r.netId, (m.get(r.netId) ?? 0) + 1)
    return m
  }, [pcb])
  const facts = useMemo(() => (pcb && !pcb.opening ? { open, lengths } : null), [pcb, open, lengths])
  return <NetList facts={facts} />
}

/** Frame a net's copper on the board, lit. */
function frameNet(p: Project, net: Net) {
  const target = findTarget(p, getLiveAnalysis(p), { kind: "net", id: net.id, label: net.name, detail: "", keys: [] })
  const ui = uiApi()
  if (!target) return ui.showNotice(`${net.name} has no copper on the board yet`)
  const b = target.box
  ui.focus("pcb", (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, b, true)
  ui.setHighlightNet(net.id)
}

function NetList({ facts }: { facts: BoardFacts | null }) {
  const project = useProjectStore((s) => s.project)
  const viewer = useProjectStore((s) => s.role === "viewer")
  const conn = useConnectivity()
  const highlight = useUi((s) => s.highlightNet)
  const view = useUi((s) => s.view)
  const [query, setQuery] = useState("")
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: "name", down: false })
  const list = useRef<HTMLDivElement>(null)

  const nets = useMemo(() => (conn ? conn.nets.filter((n) => n.pins.length > 0) : []), [conn])
  const rules = project?.rules
  const classed = !!rules && hasNetClasses(rules)
  const classes = useMemo(() => (rules && classed ? classIndex(rules) : null), [rules, classed])
  const looks = useMemo(() => (rules ? netLooks(rules) : null), [rules])
  const lengthOf = (n: Net) => facts?.lengths?.lengths.get(n.name)?.total

  const q = query.trim().toLowerCase()
  const shown = useMemo(() => {
    const kept = q ? nets.filter((n) => n.name.toLowerCase().includes(q) || (classed && rules && classNameOf(rules, n.name).toLowerCase().includes(q))) : nets
    const by = (n: Net): number | string =>
      sort.key === "pins" ? n.pins.length : sort.key === "open" ? (facts?.open.get(n.id) ?? 0) : sort.key === "length" ? (facts?.lengths?.lengths.get(n.name)?.total ?? -1) : n.name
    const sorted = [...kept].sort((a, b) => {
      const x = by(a)
      const y = by(b)
      const d = typeof x === "number" && typeof y === "number" ? x - y : naturalCompare(String(x), String(y))
      return (sort.down ? -d : d) || naturalCompare(a.name, b.name)
    })
    return sorted
  }, [nets, q, sort, facts, classed, rules])
  // A net lit anywhere else (Find, the board's Highlight net, the Inspector) is brought into view in the list, as a workstation's net panel
  // follows the canvas. Only the list scrolls: the page and the focus stay. Once a net lit: an edit after the user scrolled away leaves the list.
  const scrolledTo = useRef<string | null>(null)
  useEffect(() => {
    if (!highlight) scrolledTo.current = null
    if (!highlight || scrolledTo.current === highlight) return
    const el = list.current
    const row = el ? [...el.querySelectorAll<HTMLElement>("[data-net-row]")].find((r) => r.dataset.netRow === highlight) : undefined
    if (!el || !row) return
    scrolledTo.current = highlight
    const top = row.offsetTop - el.offsetTop
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + row.offsetHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + row.offsetHeight - el.clientHeight
  }, [highlight, shown])
  if (!project || !conn) return null

  const lit = nets.find((n) => n.id === highlight) ?? null
  const totalOpen = facts ? [...facts.open.values()].reduce((a, b) => a + b, 0) : 0
  const hidden = looks?.any ? nets.filter((n) => !looks.ratsnestShown(n.name)).length : 0

  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, down: !s.down } : { key, down: key !== "name" }))
  const header = (key: SortKey, label: string, className: string) => (
    <button type="button" onClick={() => sortBy(key)} aria-label={`Sort by ${label.toLowerCase()}`} className={`flex items-center gap-0.5 hover:text-ink ${className}`}>
      {label}
      {sort.key === key && (sort.down ? <ArrowDown size={10} /> : <ArrowUp size={10} />)}
    </button>
  )

  // Up and down go through the rows, lighting each, as a list of nets in a workstation does.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-net-row]") ?? [])]
    const at = rows.indexOf(document.activeElement as HTMLButtonElement)
    const to = rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]
    if (!to) return
    e.preventDefault()
    to.focus()
    uiApi().setHighlightNet(to.dataset.netRow ?? null)
  }

  return (
    <aside aria-label="Nets" className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-line p-1.5">
        <label className="relative flex min-w-0 flex-1 items-center">
          <Search size={13} className="pointer-events-none absolute left-2 text-ink-3" />
          <input
            aria-label="Filter nets"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && query && (e.stopPropagation(), setQuery(""))}
            placeholder={classed ? "Filter by net or class" : "Filter nets"}
            className="h-7 w-full rounded-[6px] border border-line bg-field pl-7 pr-7 text-[12.5px] text-ink outline-none placeholder:text-ink-3 focus:border-select"
          />
          {query && (
            <button type="button" aria-label="Clear the filter" onClick={() => setQuery("")} className="absolute right-1 flex h-5 w-5 items-center justify-center rounded text-ink-3 hover:text-ink">
              <X size={12} />
            </button>
          )}
        </label>
        <span className="mono shrink-0 pr-1 text-[11px] text-ink-3" title={facts ? `${totalOpen} connection${totalOpen === 1 ? "" : "s"} still to route` : undefined}>
          {q ? `${shown.length}/${nets.length}` : nets.length}
        </span>
      </div>
      <div className="flex h-6 shrink-0 items-center gap-2 border-b border-line px-2.5 text-[11px] text-ink-3">
        <span className="w-2.5 shrink-0" />
        {header("name", "Net", "min-w-0 flex-1")}
        {classed && <span className="w-[64px] shrink-0">Class</span>}
        {header("pins", "Pins", "w-8 shrink-0 justify-end")}
        {facts && header("open", "Open", "w-10 shrink-0 justify-end")}
        {facts?.lengths && header("length", "Length", "w-[76px] shrink-0 justify-end")}
      </div>
      {nets.length === 0 ? (
        <p className="p-4 text-[12.5px] text-ink-2">Wire pins together in the schematic to create nets.</p>
      ) : (
        <div ref={list} role="list" aria-label="Net list" onKeyDown={onKey} className="scroll-thin min-h-0 flex-1 overflow-y-auto py-0.5">
          {shown.slice(0, LIST_LIMIT).map((n) => {
            const color = looks?.colorOf(n.name)
            const open = facts?.open.get(n.id) ?? 0
            const on = n.id === highlight
            const ratsnest = looks?.ratsnestShown(n.name) ?? true
            // A net its class hides is shown again from the class (or from the net's own fields, once lit).
            const byClass = !ratsnest && !rules?.hiddenRatsnest?.includes(n.name)
            return (
              <div key={n.id} role="listitem" className={`group/net flex h-6 items-center ${on ? "bg-select-soft" : "hover:bg-chrome"}`}>
                <button
                  type="button"
                  data-net-row={n.id}
                  aria-current={on || undefined}
                  title={view === "pcb" ? `${n.name}: click to light it, double-click to frame it on the board` : `${n.name}: click to light it`}
                  onClick={() => uiApi().setHighlightNet(on ? null : n.id)}
                  onDoubleClick={() => view === "pcb" && frameNet(project, n)}
                  className="flex h-full min-w-0 flex-1 items-center gap-2 pl-2.5 text-left text-[12.5px] outline-none focus-visible:bg-chrome"
                >
                  <span className="flex w-2.5 shrink-0 justify-center">{color ? <span className="h-2 w-2 rounded-full" style={{ background: color }} data-net-color={color} aria-hidden /> : null}</span>
                  <span className="mono min-w-0 flex-1 truncate text-ink">{n.name}</span>
                  {classed && <span className="w-[64px] shrink-0 truncate text-[11.5px] text-ink-3">{classes?.classOf(n.name) ? classNameOf(rules!, n.name) : ""}</span>}
                  <span className="mono w-8 shrink-0 text-right text-[11.5px] text-ink-2">{n.pins.length}</span>
                  {facts && (
                    <span className="flex w-10 shrink-0 justify-end">
                      {open ? (
                        <span className="mono flex items-center gap-0.5 text-[11.5px] text-warn" aria-label={`${open} to route`}>
                          <CircleDashed size={10} />
                          {open}
                        </span>
                      ) : n.pins.length > 1 ? (
                        <CircleCheck size={12} className="text-ok" aria-label="Routed" />
                      ) : null}
                    </span>
                  )}
                  {facts?.lengths && <NetLengthCell length={lengthOf(n)} status={facts.lengths.statuses.get(n.name)} />}
                </button>
                <button
                  type="button"
                  aria-label={`${ratsnest ? "Hide" : "Show"} the ratsnest of ${n.name}`}
                  aria-pressed={!ratsnest}
                  title={byClass ? `Hidden with its class ${classNameOf(rules!, n.name)}` : ratsnest ? "Hide its ratsnest" : "Show its ratsnest"}
                  disabled={byClass || viewer}
                  onClick={() => commitRules((p) => setNetRatsnest(p.rules, n.name, !ratsnest))}
                  className={`mx-1 flex size-5 shrink-0 items-center justify-center rounded-[5px] text-ink-3 hover:bg-chrome-2 hover:text-ink disabled:opacity-60 ${ratsnest ? "opacity-0 focus-visible:opacity-100 group-hover/net:opacity-100" : ""}`}
                >
                  {ratsnest ? <Eye size={12} /> : <EyeOff size={12} />}
                </button>
              </div>
            )
          })}
          {shown.length > LIST_LIMIT && <p className="px-2.5 py-1.5 text-[11.5px] text-ink-3">{shown.length - LIST_LIMIT} more: filter to find one</p>}
          {q && !shown.length && <p className="px-2.5 py-1.5 text-[12px] text-ink-3">No net matches</p>}
        </div>
      )}
      {hidden > 0 && (
        <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-t border-line px-2.5 text-[11.5px] text-ink-3">
          <span>
            {hidden} {hidden === 1 ? "net's" : "nets'"} ratsnest hidden
          </span>
          <button type="button" disabled={viewer} className="font-medium text-brand hover:underline disabled:opacity-60" onClick={() => commitRules((p) => showAllRatsnest(p.rules))}>
            Show all
          </button>
        </div>
      )}
      {lit ? <LitNet project={project} net={lit} facts={facts} viewer={viewer} /> : nets.length > 0 && <p className="shrink-0 border-t border-line px-2.5 py-1.5 text-[11.5px] text-ink-3">Click a net for its colour, class and trace width.</p>}
    </aside>
  )
}

/** Under the list, the lit net: what it joins, the way to its copper, and its own settings. */
function LitNet({ project, net, facts, viewer }: { project: Project; net: Net; facts: BoardFacts | null; viewer: boolean }) {
  const view = useUi((s) => s.view)
  const refs = useMemo(() => {
    const byId = new Map(project.components.map((c) => [c.id, c.ref]))
    return [...new Set(net.pins.map((p) => byId.get(p.componentId)).filter((r): r is string => !!r))].sort(naturalCompare)
  }, [project, net])
  const open = facts?.open.get(net.id) ?? 0
  const action = (label: string, icon: ReactNode, run: () => void) => (
    <button type="button" onClick={run} className="flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-[12px] text-ink-2 hover:bg-chrome-2 hover:text-ink">
      {icon}
      {label}
    </button>
  )
  return (
    <div className="scroll-thin max-h-[55%] shrink-0 overflow-y-auto border-t border-line bg-chrome/40 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <span className="mono min-w-0 flex-1 truncate text-[12.5px] font-[600] text-ink">{net.name}</span>
        <button type="button" aria-label="Stop lighting the net" onClick={() => uiApi().setHighlightNet(null)} className="flex h-5 w-5 items-center justify-center rounded text-ink-3 hover:text-ink">
          <X size={12} />
        </button>
      </div>
      <p className="mt-0.5 line-clamp-2 text-[11.5px] text-ink-2" title={refs.join(", ")}>
        {net.pins.length} pin{net.pins.length === 1 ? "" : "s"} on {refs.length > 8 ? `${refs.slice(0, 8).join(", ")} and ${refs.length - 8} more` : refs.join(", ")}
        {facts && (open ? ` · ${open} to route` : " · routed")}
      </p>
      {view === "pcb" && (
        <div className="-ml-1.5 mt-1 flex flex-wrap items-center gap-0.5">
          {action("Frame on board", <Crosshair size={12} />, () => frameNet(projectApi().project ?? project, getConnectivity(project).nets.find((n) => n.id === net.id) ?? net))}
        </div>
      )}
      {/* Its settings, as the project's: a viewer reads them and changes none. */}
      <fieldset disabled={viewer} aria-label={`${net.name} settings`} className="mt-2 min-w-0 space-y-2.5 border-t border-line pt-2.5">
        <NetFields project={project} net={net} />
      </fieldset>
    </div>
  )
}
