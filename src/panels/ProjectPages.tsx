import { CircuitBoard, FileText, Layers, PaintBucket, Ruler, Search, Spline, X, type LucideIcon } from "lucide-react"
import { useId, useState, type ReactNode } from "react"
import { uiApi, useUi, type ProjectPage } from "../store/uiStore"
import { findSettings, settingCrumb, settingsIn, type SettingEntry } from "./projectSettingsIndex"

const ICONS: Record<ProjectPage, LucideIcon> = {
  overview: FileText,
  board: CircuitBoard,
  layers: Layers,
  rules: Ruler,
  copper: PaintBucket,
  nets: Spline,
}

/**
 * The project, Inspect with nothing selected: a search over every setting of the project, which stays at the top of the panel, and under it
 * the Overview page, or what the search finds. A setting found opens its tab (Board, Layers, Rules, Copper, Nets) at its section.
 */
export function ProjectPages({ children }: { children: ReactNode }) {
  const view = useUi((s) => s.view)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const listId = useId()
  const hits = query.trim() ? findSettings(query, settingsIn(view)) : null
  const open = (e: SettingEntry) => {
    setQuery("")
    uiApi().openProjectPage(e.page, e.section)
  }
  const search = (q: string) => {
    setQuery(q)
    setActive(0)
  }
  return (
    <div>
      <div className="sticky top-0 z-10 border-b border-line bg-surface px-3 py-2.5">
        <label className="relative block">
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
