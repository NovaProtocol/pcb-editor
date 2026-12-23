import { Activity, Check, CircuitBoard, Factory, History, Layers, ListChecks, Package, PaintBucket, Plus, Ruler, Search, Spline } from "lucide-react"
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type DragEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { dockApi, DOCK_TABS, useDock, type DockLayout, type DockTab } from "../store/dock"
import type { ToolPanelName } from "../store/settings"
import { IconButton, Kbd } from "../ui/controls"

/**
 * The right panel (`store/dock.ts`) drawn: a strip of tool panel tabs, named, over the one shown, as a workstation's docked panels. A tab is
 * dragged along the strip to reorder it, closed by a middle click; the + shows or hides any of them. Where the strip is too narrow for every
 * name, the tabs behind the shown one keep only their icons.
 */

export const TAB_INFO: Record<DockTab, { title: string; icon: ReactNode; shortcut?: string; about: string }> = {
  inspect: { title: "Properties", icon: <Search size={13} />, shortcut: "I", about: "What is selected; with nothing selected, the project" },
  layers: { title: "Layers", icon: <Layers size={13} />, about: "Layers shown and worked on, the stackup and impedance" },
  nets: { title: "Nets", icon: <Spline size={13} />, about: "Every net: its pins, what is left to route, its length and its settings" },
  rules: { title: "Rules", icon: <Ruler size={13} />, about: "Design rules, net classes, clearance rules and differential pairs" },
  copper: { title: "Copper", icon: <PaintBucket size={13} />, about: "Pours and planes, their defaults, and teardrops" },
  board: { title: "Board", icon: <CircuitBoard size={13} />, about: "Manufacturer, size, outline, finish, colours and mounting holes" },
  fab: { title: "Fabrication", icon: <Factory size={13} />, about: "Whether the board is ready, ordering it, and every file to export" },
  simulate: { title: "Simulation", icon: <Activity size={13} />, about: "SPICE runs of the schematic" },
  history: { title: "Version history", icon: <History size={13} />, about: "Saved versions of the project" },
}

/** Every tool panel: the right panel's tabs, Parts (the library in the left column) and Rule checks, the drawer under the canvas. */
export const PANEL_INFO: Record<ToolPanelName, { title: string; icon: ReactNode; shortcut?: string }> = {
  ...TAB_INFO,
  parts: { title: "Parts", icon: <Package size={13} />, shortcut: "P" },
  checks: { title: "Rule checks", icon: <ListChecks size={13} /> },
}

export const MENU_ROW = "flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13px] text-ink hover:bg-chrome"
export const MENU = "z-50 w-[232px] animate-pop-in rounded-[10px] border border-line bg-surface p-1 shadow-menu"
const MENU_W = 232

/** A panel as a menu row, checked while it is open, with the key that shows or hides it. */
export function MenuCheckRow({ title, icon, shortcut, checked, onClick }: { title: string; icon: ReactNode; shortcut?: string; checked: boolean; onClick: () => void }) {
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={checked} aria-keyshortcuts={shortcut?.replace("⌃", "Control+")} onClick={onClick} className={MENU_ROW}>
      <span className="text-ink-2">{icon}</span>
      <span className="flex-1">{title}</span>
      {/* The key is said by aria-keyshortcuts, so the row's name is the panel's alone ("Parts", not "PartsP"). */}
      {shortcut && (
        <span aria-hidden className="flex">
          <Kbd>{shortcut}</Kbd>
        </span>
      )}
      <Check size={14} className={`shrink-0 text-ink ${checked ? "" : "invisible"}`} />
    </button>
  )
}

/** Every tab the view can have as a menu row, checked while it is open: the + menu's. */
export function TabMenuItems({ available, checked, onPick }: { available: (tab: DockTab) => boolean; checked: (tab: DockTab) => boolean; onPick: (tab: DockTab) => void }) {
  return DOCK_TABS.filter(available).map((t) => <MenuCheckRow key={t} {...TAB_INFO[t]} checked={checked(t)} onClick={() => onPick(t)} />)
}

const DOCK_MIME = "application/x-cherryblossom-dock-tab"

interface DockContext {
  Body: ComponentType<{ tab: DockTab }>
  /** What a tab says of its panel in the strip, beside its title (`panels/TabBadges.tsx`). */
  Badge?: ComponentType<{ tab: DockTab }>
  available: (tab: DockTab) => boolean
}
const Ctx = createContext<DockContext | null>(null)

/** The tab a strip shows: its active one, or where that isn't available in this view (Layers off the PCB) the first that is. */
const shownTab = (layout: DockLayout, available: (tab: DockTab) => boolean) => (available(layout.active) ? layout.active : (layout.tabs.find(available) ?? layout.active))

/** The right panel: its strip and the tab shown, or nothing with every tab closed. */
export function Dock({ Body, Badge, available }: DockContext) {
  const layout = useDock((s) => s.layout)
  if (!layout) return null
  const tab = shownTab(layout, available)
  const shown = available(tab)
  return (
    <Ctx.Provider value={{ Body, Badge, available }}>
      <section className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface">
        <TabStrip layout={layout} current={tab} />
        <div role="tabpanel" aria-label={TAB_INFO[tab].title} className="relative flex min-h-0 flex-1 flex-col">
          {shown ? <Body key={tab} tab={tab} /> : <p className="p-4 text-[12.5px] text-ink-3">{TAB_INFO[tab].title} is on the PCB. Open the PCB to use it.</p>}
        </div>
      </section>
    </Ctx.Provider>
  )
}

function TabStrip({ layout, current }: { layout: DockLayout; current: DockTab }) {
  const ctx = useContext(Ctx)!
  const tabs = layout.tabs.filter(ctx.available)
  // The tab being dragged along the strip, and where it would go: before the tab at this index.
  const [dragging, setDragging] = useState<DockTab | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const row = useRef<HTMLDivElement>(null)

  // Every name while they fit; past that, the tabs behind the shown one keep their icons. The strip's width with every name is taken while
  // they show, and every name comes back once the strip is that wide again.
  const [compact, setCompact] = useState(false)
  const full = useRef(0)
  const names = tabs.join()
  useLayoutEffect(() => setCompact(false), [names])
  useLayoutEffect(() => {
    const el = strip.current
    const inner = row.current
    if (!el || !inner || typeof ResizeObserver === "undefined") return
    const fit = () => {
      if (!compact) {
        if (inner.scrollWidth > el.clientWidth + 1) {
          full.current = inner.scrollWidth
          setCompact(true)
        }
      } else if (el.clientWidth >= full.current) setCompact(false)
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    watch.observe(inner)
    return () => watch.disconnect()
  }, [compact, names])

  // In a strip narrower than its tabs even so, the one shown is kept in view.
  useEffect(() => {
    const el = strip.current
    const t = el?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")
    if (!el || !t) return
    if (t.offsetLeft < el.scrollLeft) el.scrollLeft = t.offsetLeft
    else if (t.offsetLeft + t.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = t.offsetLeft + t.offsetWidth - el.clientWidth
  }, [current, compact])

  const over = (e: DragEvent, at: number) => {
    if (!dragging) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = "move"
    if (at !== dropAt) setDropAt(at)
  }
  const end = () => {
    setDragging(null)
    setDropAt(null)
  }
  const drop = (e: DragEvent) => {
    if (!dragging || dropAt === null) return end()
    e.preventDefault()
    e.stopPropagation()
    // Counted among every tab of the strip, those this view doesn't list too (version history without storage that keeps one).
    const before = tabs[dropAt]
    dockApi().moveTo(dragging, before ? layout.tabs.indexOf(before) : layout.tabs.length)
    end()
  }

  return (
    <div
      role="tablist"
      aria-label="Tool panels"
      className="flex h-9 shrink-0 items-stretch border-b border-line bg-surface pl-0.5"
      onDragOver={(e) => over(e, tabs.length)}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropAt(null)}
      onDrop={drop}
    >
      <div ref={strip} className="scroll-none relative flex min-w-0 flex-1 items-stretch overflow-x-auto">
        <div ref={row} className="flex w-max items-stretch">
          {tabs.map((t, i) => (
            <Tab
              key={t}
              tab={t}
              active={current === t}
              compact={compact && current !== t}
              dropBefore={dropAt === i && dragging !== t && tabs[i - 1] !== dragging}
              onDragStart={() => setDragging(t)}
              onDragEnd={end}
              onDragOver={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                over(e, e.clientX < r.left + r.width / 2 ? i : i + 1)
              }}
            />
          ))}
          {dropAt === tabs.length && tabs[tabs.length - 1] !== dragging && <span className="my-1.5 w-[2px] shrink-0 rounded-full bg-select" />}
        </div>
      </div>
      <AddTab layout={layout} />
    </div>
  )
}

/** The + after the tabs: every tab this view can have, a pick showing it (opened in its place if it was closed). Drawn over the page. */
function AddTab({ layout }: { layout: DockLayout }) {
  const ctx = useContext(Ctx)!
  const anchor = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  useEffect(() => {
    if (!at) return
    const close = () => setAt(null)
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node
      if (!menu.current?.contains(t) && !anchor.current?.contains(t)) close()
    }
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close()
    window.addEventListener("pointerdown", onDown)
    window.addEventListener("keydown", onKey)
    window.addEventListener("resize", close)
    return () => {
      window.removeEventListener("pointerdown", onDown)
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("resize", close)
    }
  }, [at])
  const toggle = () => {
    if (at || !anchor.current) return setAt(null)
    const r = anchor.current.getBoundingClientRect()
    setAt({ left: Math.max(8, Math.min(r.right - MENU_W, window.innerWidth - MENU_W - 8)), top: r.bottom + 4 })
  }
  const pick = (tab: DockTab) => {
    setAt(null)
    // A tab open and picked again closes, as the menu's tick says it would.
    if (layout.tabs.includes(tab) && layout.active === tab) dockApi().close(tab)
    else dockApi().reveal(tab)
  }
  return (
    <span ref={anchor} className="ml-auto flex shrink-0 items-center pr-1">
      <IconButton label="Add a tab" hint="Show or hide a panel here" aria-haspopup="menu" aria-expanded={!!at} className={`!h-6 !w-6 ${at ? "!bg-chrome-2 !text-ink" : ""}`} onClick={toggle}>
        <Plus size={14} />
      </IconButton>
      {at &&
        createPortal(
          // Inline: where the menu goes is the + button's place on the page, known only once it is drawn.
          <div ref={menu} role="menu" aria-label="Add a tab" className={`fixed origin-top-right ${MENU}`} style={{ left: at.left, top: at.top }}>
            <TabMenuItems available={ctx.available} checked={(t) => layout.tabs.includes(t)} onPick={pick} />
          </div>,
          document.body,
        )}
    </span>
  )
}

function Tab({
  tab,
  active,
  compact,
  dropBefore,
  onDragStart,
  onDragEnd,
  onDragOver,
}: {
  tab: DockTab
  active: boolean
  /** Its icon alone: the strip is too narrow for every name. */
  compact: boolean
  dropBefore: boolean
  onDragStart: () => void
  onDragEnd: () => void
  onDragOver: (e: DragEvent<HTMLDivElement>) => void
}) {
  const info = TAB_INFO[tab]
  const { Badge } = useContext(Ctx)!
  return (
    <div
      role="tab"
      aria-label={info.title}
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      draggable
      title={`${info.title}${info.shortcut ? ` (${info.shortcut})` : ""}: ${info.about}`}
      onDragStart={(e) => {
        e.dataTransfer.setData(DOCK_MIME, tab)
        e.dataTransfer.effectAllowed = "move"
        onDragStart()
      }}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onClick={() => dockApi().reveal(tab)}
      onKeyDown={(e) => {
        const handled = ["Enter", " ", "ArrowRight", "ArrowLeft", "Delete", "Backspace"].includes(e.key)
        if (!handled) return
        // The key is the tab's: the canvases listen on the window, where Delete or Backspace would also delete what is selected.
        e.preventDefault()
        e.stopPropagation()
        if (e.key === "Enter" || e.key === " ") dockApi().reveal(tab)
        // The arrows go along the strip, as tabs do; Delete closes the tab.
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          const all = [...(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>("[role=tab]") ?? [])]
          const next = all[(all.indexOf(e.currentTarget) + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length]
          next?.focus()
          next?.click()
        }
        if (e.key === "Delete" || e.key === "Backspace") dockApi().close(tab)
      }}
      // A middle click closes, as in a browser.
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onAuxClick={(e) => e.button === 1 && dockApi().close(tab)}
      className={`group/tab relative flex shrink-0 cursor-default select-none items-center gap-1 rounded-t-[6px] px-[7px] text-[12px] outline-none transition-colors focus-visible:bg-hover ${
        active ? "font-[600] text-ink" : "font-medium text-ink-2 hover:bg-chrome/70 hover:text-ink"
      }`}
    >
      {dropBefore && <span className="absolute inset-y-1.5 -left-px w-[2px] rounded-full bg-select" />}
      {/* The shown tab is underlined in the brand's colour, as a workstation's panel tabs mark theirs. */}
      {active && <span className="absolute inset-x-1.5 -bottom-px h-[2px] rounded-full bg-brand" />}
      {compact ? <span className="text-ink-3 group-hover/tab:text-ink-2">{info.icon}</span> : <span className="whitespace-nowrap">{info.title}</span>}
      {Badge && <Badge tab={tab} />}
    </div>
  )
}
