import { Box as BoxIcon, ChevronRight, CircleCheck, CircleDashed, Component, Cpu, FileText, History, Layers3, ListTree, Package, Rotate3d, Search, Settings2, SquareStack, TriangleAlert, X } from "lucide-react"
import { useMemo, useState, type ReactNode } from "react"
import { emptyBox, expandBox, type Box } from "../lib/geometry"
import { naturalCompare } from "../lib/natural"
import { isPhysical, pcbCourtyard, schematicBounds, valueText } from "../model/instances"
import { findPart } from "../model/library"
import { onBoard } from "../model/partFlags"
import { resolvedComponents } from "../model/ruleAreas"
import { sheetUses } from "../model/sheets"
import type { ComponentInstance, Project } from "../model/types"
import { revealComponent } from "../editor/schematic/sheetActions"
import { projectStorage, useProjectStore } from "../store/projectStore"
import type { ExportFormat } from "../store/settings"
import { uiApi, useTabShown, useUi } from "../store/uiStore"
import { useCheckCounts } from "./ChecksPanel"
import { FORMATS } from "./ExportDialog"

/**
 * The Project panel: the navigator in the left column, as a workstation's project tree. The schematic's sheets, the blocks on them, the board
 * and its setup, every component by designator, the outputs (the fabrication files open the Fabrication panel, each other Export on that file)
 * and the version history. A row goes to what it
 * names: a sheet opens, a block or a component is selected and framed on the schematic or the board, whichever is shown. The filter finds a
 * sheet, a block or a designator by name or value.
 */

const ROW = "group flex h-6 w-full min-w-0 items-center gap-1.5 rounded-[5px] pr-2 text-left text-[12.5px] outline-none focus-visible:bg-select-soft"

/** A row of the tree: an icon, its name, and what it counts or says at its end. `depth` indents it under its section. */
function Row({ depth = 1, icon, label, detail, current, title, onClick }: { depth?: number; icon?: ReactNode; label: ReactNode; detail?: ReactNode; current?: boolean; title?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      title={title}
      aria-current={current || undefined}
      onClick={onClick}
      style={{ paddingLeft: 6 + depth * 14 }}
      className={`${ROW} ${current ? "bg-chrome-2 font-[600] text-ink" : "text-ink hover:bg-chrome"}`}
    >
      {icon && <span className="flex w-3.5 shrink-0 justify-center text-ink-3">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {detail !== undefined && <span className="mono shrink-0 text-[11px] text-ink-3">{detail}</span>}
    </button>
  )
}

/** A section of the tree: a header that folds it, with a count or a state at its end. Folded for the session (`ui.folded`). */
function Section({ id, icon, title, detail, children, depth = 0, forceOpen = false }: { id: string; icon: ReactNode; title: string; detail?: ReactNode; children: ReactNode; depth?: number; forceOpen?: boolean }) {
  const folded = useUi((s) => !!s.folded[`nav-${id}`]) && !forceOpen
  return (
    <div role="group" aria-label={title}>
      <button
        type="button"
        aria-expanded={!folded}
        onClick={() => uiApi().toggleFolded(`nav-${id}`)}
        style={{ paddingLeft: 4 + depth * 14 }}
        className={`${ROW} font-[600] text-ink hover:bg-chrome`}
      >
        <ChevronRight size={12} className={`shrink-0 text-ink-3 transition-transform ${folded ? "" : "rotate-90"}`} />
        <span className="flex w-3.5 shrink-0 justify-center text-ink-2">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {detail !== undefined && <span className="mono shrink-0 text-[11px] font-normal text-ink-3">{detail}</span>}
      </button>
      {!folded && children}
    </div>
  )
}

/** A component's designator letters: R for R12, LED for LED3, # for what has none. */
const prefixOf = (ref: string) => ref.match(/^[A-Za-z_]+/)?.[0]?.toUpperCase() ?? "#"

const boxCentre = (b: Box) => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 })

/** Frame and select components on the board; a note where none of them is placed. */
export function revealOnBoard(comps: ComponentInstance[], select: string[]) {
  const box = emptyBox()
  for (const c of comps) {
    const b = c.pcb.placed ? pcbCourtyard(c) : null
    if (b) expandBox(expandBox(box, { x: b.minX, y: b.minY }), { x: b.maxX, y: b.maxY })
  }
  const ui = uiApi()
  if (!Number.isFinite(box.minX)) {
    ui.setView("pcb")
    ui.showNotice(comps.length === 1 ? `${comps[0].ref} isn't placed on the board yet` : "None of these parts is placed on the board yet")
    return
  }
  const pad = Math.max(2, Math.max(box.maxX - box.minX, box.maxY - box.minY) * 0.6)
  const framed = { minX: box.minX - pad, minY: box.minY - pad, maxX: box.maxX + pad, maxY: box.maxY + pad }
  const at = boxCentre(framed)
  // Focus first: a change of view drops the selection.
  ui.focus("pcb", at.x, at.y, framed, true)
  ui.select(select)
}

/** Frame a block on the schematic, selected: its sheet, then the view on its parts. */
function revealBlock(project: Project, blockId: string) {
  const block = project.blocks?.find((b) => b.id === blockId)
  if (!block) return
  const comps = project.components.filter((c) => block.components.includes(c.id))
  const ui = uiApi()
  if (ui.view === "pcb") return revealOnBoard(comps, comps.map((c) => `c:${c.id}`))
  const box = emptyBox()
  for (const c of comps) {
    const b = schematicBounds(c)
    expandBox(expandBox(box, { x: b.minX, y: b.minY }), { x: b.maxX, y: b.maxY })
  }
  ui.setSheet(block.inst ?? "")
  if (Number.isFinite(box.minX)) {
    const at = boxCentre(box)
    ui.focus("schematic", at.x, at.y, box)
  } else ui.setView("schematic")
  ui.select([`b:${block.id}`])
}

/** Show a component where the user is: selected and framed on the board in the PCB view, else on its sheet. */
function goToComponent(c: ComponentInstance) {
  if (uiApi().view === "pcb") revealOnBoard([c], [`c:${c.id}`])
  else revealComponent(c)
}

/** The output rows, in the order the Export dialog lists them, each with the icon of what it makes. */
const OUTPUT_ICON: Partial<Record<ExportFormat, ReactNode>> = {
  fabrication: <Package size={13} />,
  step: <Rotate3d size={13} />,
  "schematic-pdf": <FileText size={13} />,
}

export function ProjectPanel() {
  const project = useProjectStore((s) => s.project)
  const view = useUi((s) => s.view)
  const sheet = useUi((s) => s.sheet)
  const counts = useCheckCounts()
  const fabTab = useTabShown("fab")
  const fabShown = useUi((s) => s.rightOpen) && fabTab
  const [query, setQuery] = useState("")
  // The designator groups opened (R, C, U…): folded until opened, so a board of 1,500 parts lists a few dozen rows.
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set())
  const q = query.trim().toLowerCase()

  const uses = useMemo(() => (project ? sheetUses(project) : []), [project])
  // One row a designator: a part of several units is one component on the board. Power ports and flags are symbols, not parts.
  // Made again when the parts or their definitions change (`findPart` reads the project's own beside the library), not on every edit.
  const instances = project?.components
  const partDefs = project?.parts
  const components = useMemo(() => {
    if (!instances) return []
    const seen = new Set<string>()
    const out: { c: ComponentInstance; value: string }[] = []
    for (const c of instances) {
      if (seen.has(c.ref) || !isPhysical(findPart(c.partId))) continue
      seen.add(c.ref)
      out.push({ c, value: valueText(c, findPart(c.partId)) })
    }
    return out.sort((a, b) => naturalCompare(a.c.ref, b.c.ref))
  }, [instances, partDefs])
  const groups = useMemo(() => {
    const by = new Map<string, typeof components>()
    for (const row of components) {
      const k = prefixOf(row.c.ref)
      const group = by.get(k)
      if (group) group.push(row)
      else by.set(k, [row])
    }
    return [...by.entries()].sort(([a], [b]) => naturalCompare(a, b))
  }, [components])
  if (!project) return null

  const blocks = (project.blocks ?? []).filter((b) => b.components.length > 0)
  const sheetName = (inst: string | undefined) => uses.find((u) => u.path === (inst ?? ""))?.name ?? "Main"
  const matches = (...texts: string[]) => !q || texts.some((t) => t.toLowerCase().includes(q))
  const shownUses = uses.filter((u) => matches(u.name))
  const shownBlocks = blocks.filter((b) => matches(b.name))
  const shownComponents = q ? components.filter((r) => matches(r.c.ref, r.value)) : []
  const unrouted = counts?.unrouted
  // As the Overview counts them: the parts on the board, and how many of them are placed.
  const boardParts = resolvedComponents(project).filter(onBoard)
  const placed = boardParts.filter((c) => c.pcb.placed).length
  const toggleGroup = (k: string) =>
    setOpenGroups((s) => {
      const next = new Set(s)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  const componentRow = ({ c, value }: { c: ComponentInstance; value: string }, depth: number) => (
    <Row
      key={c.id}
      depth={depth}
      label={
        <>
          <span className="mono">{c.ref}</span>
          {value && <span className="ml-2 text-ink-3">{value}</span>}
        </>
      }
      title={`${c.ref}${value ? ` ${value}` : ""}: select it ${view === "pcb" ? "on the board" : "on the schematic"}`}
      onClick={() => goToComponent(c)}
    />
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line pl-3.5 pr-1.5">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-[650] text-ink" title={project.name}>
          Project
        </h2>
      </div>
      <div className="shrink-0 border-b border-line p-1.5">
        <label className="relative flex items-center">
          <Search size={13} className="pointer-events-none absolute left-2 text-ink-3" />
          <input
            aria-label="Filter the project"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && query && (e.stopPropagation(), setQuery(""))}
            placeholder="Filter sheets, blocks, parts"
            className="h-7 w-full rounded-[6px] border border-line bg-field pl-7 pr-7 text-[12.5px] text-ink outline-none placeholder:text-ink-3 focus:border-select"
          />
          {query && (
            <button type="button" aria-label="Clear the filter" onClick={() => setQuery("")} className="absolute right-1 flex h-5 w-5 items-center justify-center rounded text-ink-3 hover:text-ink">
              <X size={12} />
            </button>
          )}
        </label>
      </div>
      <nav aria-label="Project tree" className="scroll-thin min-h-0 flex-1 overflow-y-auto px-1 py-1.5">
        <div className="mb-1 truncate px-2 pb-1 text-[11.5px] text-ink-3" title={project.name}>
          {project.name}
        </div>

        <Section id="schematic" icon={<FileText size={13} />} title="Schematic" detail={uses.length > 1 ? uses.length : undefined} forceOpen={!!q}>
          {shownUses.map((u) => (
            <Row
              key={u.path}
              depth={1 + u.depth}
              icon={<FileText size={12} />}
              label={u.name}
              detail={uses.length > 1 ? u.page : undefined}
              current={view === "schematic" && sheet === u.path}
              title={`Open ${u.name}`}
              onClick={() => {
                const ui = uiApi()
                ui.setView("schematic")
                ui.setSheet(u.path)
              }}
            />
          ))}
          {q && !shownUses.length && <Empty />}
        </Section>

        {blocks.length > 0 && (
          <Section id="blocks" icon={<SquareStack size={13} />} title="Blocks" detail={blocks.length} forceOpen={!!q}>
            {shownBlocks.map((b) => (
              <Row
                key={b.id}
                icon={<BoxIcon size={12} />}
                label={b.name}
                detail={uses.length > 1 ? sheetName(b.inst) : b.components.length}
                title={`${b.name}: ${b.components.length} part${b.components.length === 1 ? "" : "s"}. Select it`}
                onClick={() => revealBlock(project, b.id)}
              />
            ))}
            {q && !shownBlocks.length && <Empty />}
          </Section>
        )}

        {!q && (
          <Section id="board" icon={<Cpu size={13} />} title="Board">
            <Row
              icon={<Layers3 size={12} />}
              label="PCB"
              current={view === "pcb"}
              detail={
                unrouted === null || unrouted === undefined ? undefined : unrouted ? (
                  <span className="flex items-center gap-1 text-warn">
                    <CircleDashed size={11} />
                    {unrouted} open
                  </span>
                ) : (
                  <CircleCheck size={12} className="text-ok" aria-label="Routed" />
                )
              }
              title={unrouted ? `${unrouted} connection${unrouted === 1 ? "" : "s"} still to route` : "Open the board"}
              onClick={() => uiApi().setView("pcb")}
            />
            <Row icon={<Rotate3d size={12} />} label="3D view" current={view === "3d"} onClick={() => uiApi().setView("3d")} />
            <Row icon={<Settings2 size={12} />} label="Board setup" detail={placed === boardParts.length ? undefined : `${placed}/${boardParts.length}`} title="Size, outline, thickness, finish, fab; parts placed of all" onClick={() => uiApi().openProjectPage("board")} />
            <Row icon={<Layers3 size={12} />} label="Layers and stackup" onClick={() => uiApi().openProjectPage("layers")} />
            <Row icon={<ListTree size={12} />} label="Design rules" onClick={() => uiApi().openProjectPage("rules")} />
          </Section>
        )}

        <Section id="components" icon={<Component size={13} />} title="Components" detail={components.length} forceOpen={!!q}>
          {q
            ? shownComponents.length
              ? shownComponents.slice(0, 400).map((r) => componentRow(r, 1))
              : <Empty />
            : groups.map(([k, rows]) => (
                <div key={k} role="group" aria-label={`${k} parts`}>
                  <button type="button" aria-expanded={openGroups.has(k)} onClick={() => toggleGroup(k)} style={{ paddingLeft: 20 }} className={`${ROW} text-ink hover:bg-chrome`}>
                    <ChevronRight size={11} className={`shrink-0 text-ink-3 transition-transform ${openGroups.has(k) ? "rotate-90" : ""}`} />
                    <span className="mono min-w-0 flex-1 truncate">{k}</span>
                    <span className="mono shrink-0 text-[11px] text-ink-3">{rows.length}</span>
                  </button>
                  {openGroups.has(k) && rows.map((r) => componentRow(r, 2))}
                </div>
              ))}
        </Section>

        {!q && (
          <Section id="outputs" icon={<Package size={13} />} title="Outputs">
            {FORMATS.filter((f) => f.id !== "circuit-json").map((f) => (
              <Row key={f.id} icon={OUTPUT_ICON[f.id] ?? <FileText size={12} />} label={f.title} title={f.short} current={f.id === "fabrication" && fabShown} onClick={() => (f.id === "fabrication" ? uiApi().openPanel("fab") : uiApi().openExport(f.id))} />
            ))}
          </Section>
        )}

        {!q && projectStorage()?.history && (
          <Section id="versions" icon={<History size={13} />} title="Versions">
            <Row icon={<History size={12} />} label="Version history" onClick={() => uiApi().openPanel("history")} />
          </Section>
        )}

        {!q && counts && (counts.errors > 0 || counts.warnings > 0) && (
          <button type="button" onClick={() => uiApi().openPanel("checks")} className="mx-1 mt-2 flex w-[calc(100%-0.5rem)] items-center gap-1.5 rounded-[6px] border border-line px-2 py-1.5 text-left text-[12px] text-ink-2 hover:bg-chrome">
            <TriangleAlert size={13} className={counts.errors ? "text-danger" : "text-warn"} />
            <span className="flex-1">
              {counts.errors ? `${counts.errors} error${counts.errors === 1 ? "" : "s"}` : ""}
              {counts.errors && counts.warnings ? ", " : ""}
              {counts.warnings ? `${counts.warnings} warning${counts.warnings === 1 ? "" : "s"}` : ""}
            </span>
            <span className="text-ink-3">Rule checks</span>
          </button>
        )}
      </nav>
    </div>
  )
}

const Empty = () => <p className="py-1 pl-8 text-[12px] text-ink-3">Nothing matches</p>
