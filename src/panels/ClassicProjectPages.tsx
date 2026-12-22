import { CircuitBoard, FileText, Layers, PaintBucket, Ruler, Search, Waypoints, X, type LucideIcon } from "lucide-react"
import { useId, useRef, useState, type ReactNode } from "react"
import { copperLayers } from "../model/stack"
import type { Project } from "../model/types"
import { getConnectivity } from "../store/analysis"
import { uiApi, useUi, type ProjectPage } from "../store/uiStore"
import { scrollToTop } from "../ui/form"
import { Tooltip } from "../ui/Tooltip"
import { CLASSIC_PROJECT_PAGES, findSettings, settingCrumb, settingsIn, type SettingEntry } from "./projectSettingsIndex"

const ICONS: Record<ProjectPage, LucideIcon> = {
  overview: FileText,
  board: CircuitBoard,
  layers: Layers,
  rules: Ruler,
  copper: PaintBucket,
  nets: Waypoints,
}

/** What each page's tab says on hover, from what the project has. */
const HINTS: Record<ProjectPage, (n: number | undefined, schematic: boolean) => string> = {
  overview: (_, schematic) => (schematic ? "Name and description, this sheet's page and title block, properties and variants" : "Name, description, properties and variants"),
  board: () => "Manufacturer, size, finish, colours and mounting holes",
  layers: (n) => `${n} copper layers and the stackup`,
  rules: () => "Design rules, net classes and clearance rules",
  copper: (n) => `${n ? `${n} ${n === 1 ? "zone" : "zones"}` : "No pours yet"}, and the pours' defaults`,
  nets: (n) => `${n} ${n === 1 ? "net" : "nets"}, and their widths and classes`,
}

/**
 * The classic layout's project settings in pages (the Inspector with nothing selected): a bar of the pages and a search over every
 * setting, which stay at the top of the panel, and under them the page shown, or what the search finds. The workstation layout's are
 * tabs of their own (`ProjectPages`).
 */
export function ClassicProjectPages({ project, children }: { project: Project; children: ReactNode }) {
  const page = useUi((s) => s.projectPage)
  const view = useUi((s) => s.view)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  // A page or section opened from elsewhere (`openProjectPage`) shows in place of a search left in the box.
  const opened = `${page} ${useUi((s) => s.flashSection?.at ?? 0)}`
  const [seen, setSeen] = useState(opened)
  if (opened !== seen) {
    setSeen(opened)
    setQuery("")
  }
  const top = useRef<HTMLDivElement>(null)
  const listId = useId()
  const hits = query.trim() ? findSettings(query, settingsIn(view)) : null
  const counts: Partial<Record<ProjectPage, number>> = {
    layers: copperLayers(project.board).length,
    // Teardrops are the tracks' copper, not zones anyone drew: a routed board with them on has hundreds.
    copper: project.zones.filter((z) => !z.teardrop).length,
    nets: getConnectivity(project).nets.filter((n) => n.pins.length > 0).length,
  }
  const show = (p: ProjectPage) => {
    uiApi().setProjectPage(p)
    setQuery("")
    // With the bar stuck to the top, the new page starts at its top rather than at the old page's scroll.
    scrollToTop(top.current, { back: true })
  }
  const open = (e: SettingEntry) => {
    uiApi().openProjectPage(e.page, e.section)
    setQuery("")
  }
  const search = (q: string) => {
    setQuery(q)
    setActive(0)
  }
  return (
    <div>
      <div ref={top} />
      <div className="@container sticky top-0 z-10 border-b border-line bg-surface px-3 pb-2.5 pt-2.5">
        <div role="tablist" aria-label="Project settings" className="grid grid-cols-6 gap-0.5 rounded-[9px] bg-chrome-2 p-0.5">
          {CLASSIC_PROJECT_PAGES.map(({ id, label }) => {
            const Icon = ICONS[id]
            const selected = id === page && !hits
            const count = counts[id]
            return (
              <Tooltip key={id} label={label} hint={HINTS[id](count, view === "schematic")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-label={label}
                  onClick={() => show(id)}
                  className={`relative flex h-10 min-w-0 flex-col items-center justify-center gap-[3px] rounded-[7px] transition-colors @max-[280px]:h-8 ${
                    selected ? "bg-raised text-ink shadow-chip" : "text-ink-2 hover:bg-hover/60 hover:text-ink"
                  }`}
                >
                  <Icon size={15} strokeWidth={selected ? 2 : 1.75} className={selected ? "text-brand" : ""} />
                  <span className="max-w-full truncate px-0.5 text-[10.5px] font-medium leading-none @max-[280px]:hidden">{label}</span>
                  {count !== undefined && count > 0 && (
                    <span className={`absolute right-1 top-[3px] text-[9px] font-medium leading-none tabular-nums ${selected ? "text-ink-2" : "text-ink-3"}`}>{count}</span>
                  )}
                </button>
              </Tooltip>
            )
          })}
        </div>
        <label className="relative mt-2 block">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
          <input
            className="field h-7 pl-7 pr-7 text-[12.5px]"
            placeholder="Find a setting…"
            aria-label="Find a setting"
            role="combobox"
            aria-expanded={!!hits}
            aria-controls={listId}
            aria-activedescendant={hits?.length ? `${listId}-${Math.min(active, hits.length - 1)}` : undefined}
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (!query) e.currentTarget.blur()
                search("")
              }
              if (!hits?.length) return
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault()
                setActive((i) => (Math.min(i, hits.length - 1) + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length)
              }
              if (e.key === "Enter") open(hits[Math.min(active, hits.length - 1)])
            }}
          />
          {query && (
            <button type="button" aria-label="Clear search" className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-3 hover:text-ink" onClick={() => search("")}>
              <X size={13} />
            </button>
          )}
        </label>
      </div>
      {hits ? <Results id={listId} hits={hits} query={query} active={Math.min(active, hits.length - 1)} onHover={setActive} onOpen={open} /> : children}
    </div>
  )
}

function Results({ id, hits, query, active, onHover, onOpen }: { id: string; hits: SettingEntry[]; query: string; active: number; onHover: (i: number) => void; onOpen: (e: SettingEntry) => void }) {
  if (!hits.length) return <p className="px-4 py-3.5 text-[12.5px] text-ink-2">No setting matches “{query.trim()}”.</p>
  return (
    <ul id={id} role="listbox" aria-label="Settings found" className="space-y-px px-2 py-2">
      {hits.map((e, i) => {
        const Icon = ICONS[e.page]
        return (
          <li key={e.label} id={`${id}-${i}`} role="option" aria-selected={i === active}>
            <button
              type="button"
              tabIndex={-1}
              onPointerMove={() => i !== active && onHover(i)}
              onClick={() => onOpen(e)}
              className={`flex w-full items-center gap-2.5 rounded-[7px] px-2 py-1.5 text-left ${i === active ? "bg-chrome" : ""}`}
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] bg-chrome-2 text-ink-2">
                <Icon size={13} />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[13px] text-ink">{e.label}</span>
                <span className="block truncate text-[11.5px] text-ink-3">{settingCrumb(e)}</span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
