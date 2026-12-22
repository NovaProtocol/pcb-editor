import { Activity, Check, History, ListChecks, Package, Plus, Rows2, Search, X } from "lucide-react"
import { createContext, Fragment, memo, useContext, useEffect, useRef, useState, type ComponentType, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { dockApi, DOCK_TABS, useDock, type DockGroup, type DockNode, type DockSplit, type DockTab, type DropZone } from "../store/classicDock"
import { IconButton, Kbd } from "../ui/controls"

/**
 * The classic layout's right panel (`store/classicDock.ts`) drawn: groups of tool panel tabs in rows and columns. A
 * tab is dragged by its title to another group's tabs, or onto a group to join it (its middle) or
 * to split it (an edge); the lines between groups are dragged to resize them.
 */

export const TAB_INFO: Record<DockTab, { title: string; icon: ReactNode; shortcut?: string }> = {
  inspect: { title: "Inspect", icon: <Search size={13} />, shortcut: "I" },
  parts: { title: "Parts", icon: <Package size={13} />, shortcut: "P" },
  checks: { title: "Rule checks", icon: <ListChecks size={13} /> },
  simulate: { title: "Simulation", icon: <Activity size={13} /> },
  history: { title: "Version history", icon: <History size={13} /> },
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

/** Every tool panel as a menu row, checked or not: the Tools menu's and a group's + menu's. */
export function TabMenuItems({ available, checked, onPick }: { available: (tab: DockTab) => boolean; checked: (tab: DockTab) => boolean; onPick: (tab: DockTab) => void }) {
  return DOCK_TABS.filter(available).map((t) => <MenuCheckRow key={t} {...TAB_INFO[t]} checked={checked(t)} onClick={() => onPick(t)} />)
}

const DOCK_MIME = "application/x-cherryblossom-dock-tab"

/** The smallest a group is dragged to, across and down. */
const MIN_W = 200
const MIN_H = 120

/** The line between two groups, across. */
const GUTTER = 1

/** The least a node can be across (`row`) or down: its groups at their smallest, side by side or stacked. */
export function minSize(node: DockNode, row: boolean): number {
  if (node.kind === "group") return row ? MIN_W : MIN_H
  const mins = node.children.map((c) => minSize(c, row))
  return (node.dir === "row") === row ? mins.reduce((a, b) => a + b, 0) + GUTTER * (mins.length - 1) : Math.max(...mins)
}

interface DockContext {
  Body: ComponentType<{ tab: DockTab }>
  available: (tab: DockTab) => boolean
}
const Ctx = createContext<DockContext | null>(null)

/** The right panel: its groups, or nothing with every tab closed. */
export function Dock({ Body, available }: DockContext) {
  const root = useDock((s) => s.root)
  const dragging = useDock((s) => !!s.dragging)
  // A drag ends wherever it is let go, even where nothing takes the tab, or over a tab that moved
  // away meanwhile and never hears its own dragend.
  useEffect(() => {
    if (!dragging) return
    const end = () => setTimeout(() => dockApi().setDragging(null))
    window.addEventListener("dragend", end)
    window.addEventListener("drop", end)
    return () => {
      window.removeEventListener("dragend", end)
      window.removeEventListener("drop", end)
    }
  }, [dragging])
  return (
    <Ctx.Provider value={{ Body, available }}>
      <div className="flex min-h-0 min-w-0 flex-1">{root && <NodeView node={root} />}</div>
    </Ctx.Provider>
  )
}

const NodeView = memo(function NodeView({ node }: { node: DockNode }) {
  return node.kind === "group" ? <GroupView group={node} /> : <SplitView split={node} />
})

function SplitView({ split }: { split: DockSplit }) {
  const row = split.dir === "row"
  const cells = useRef<(HTMLDivElement | null)[]>([])
  // The shares while a gutter is dragged; the dock keeps them once it is let go.
  const [live, setLive] = useState<number[] | null>(null)
  const sizes = live ?? split.sizes

  const startDrag = (i: number, e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const a = cells.current[i - 1]
    const b = cells.current[i]
    if (!a || !b) return
    const size = (el: HTMLElement) => (row ? el.getBoundingClientRect().width : el.getBoundingClientRect().height)
    const aPx = size(a)
    const pairPx = aPx + size(b)
    const pair = split.sizes[i - 1] + split.sizes[i]
    const minA = minSize(split.children[i - 1], row)
    const minB = minSize(split.children[i], row)
    const from = row ? e.clientX : e.clientY
    const grip = e.currentTarget
    grip.setPointerCapture(e.pointerId)
    let last = split.sizes
    const move = (ev: PointerEvent) => {
      const next = Math.min(pairPx - minB, Math.max(minA, aPx + (row ? ev.clientX : ev.clientY) - from))
      const share = (pair * next) / pairPx
      last = split.sizes.map((s, j) => (j === i - 1 ? share : j === i ? pair - share : s))
      setLive(last)
    }
    const up = () => {
      grip.removeEventListener("pointermove", move)
      grip.removeEventListener("pointerup", up)
      grip.removeEventListener("pointercancel", up)
      setLive(null)
      dockApi().resize(split.id, last)
    }
    grip.addEventListener("pointermove", move)
    grip.addEventListener("pointerup", up)
    grip.addEventListener("pointercancel", up)
  }

  return (
    <div className={`flex min-h-0 min-w-0 flex-1 ${row ? "flex-row" : "flex-col"}`}>
      {split.children.map((child, i) => (
        <Fragment key={child.id}>
          {i > 0 && (
            <div
              role="separator"
              aria-orientation={row ? "vertical" : "horizontal"}
              aria-label="Resize panels"
              onPointerDown={(e) => startDrag(i, e)}
              className={`group relative z-10 shrink-0 touch-none bg-line ${row ? "w-px cursor-col-resize" : "h-px cursor-row-resize"}`}
            >
              {/* A line a pixel wide, grabbed a few pixels either side of it. */}
              <div className={`absolute ${row ? "inset-y-0 -inset-x-[3px]" : "inset-x-0 -inset-y-[3px]"}`} />
              <div
                className={`absolute bg-select opacity-0 transition-opacity delay-75 group-hover:opacity-100 group-active:opacity-100 ${row ? "inset-y-0 left-1/2 w-[2px] -translate-x-1/2" : "inset-x-0 top-1/2 h-[2px] -translate-y-1/2"}`}
              />
            </div>
          )}
          {/* Inline: a share of the split is a number only the layout knows. No minimum from what is
              inside, or a panel's widest row (a strip of tabs, a long name) would hold the gutter back. */}
          <div ref={(el) => void (cells.current[i] = el)} className="flex min-h-0 min-w-0" style={{ flex: `${sizes[i]} 1 0px` }}>
            <NodeView node={child} />
          </div>
        </Fragment>
      ))}
    </div>
  )
}

function GroupView({ group }: { group: DockGroup }) {
  const ctx = useContext(Ctx)!
  const dragging = useDock((s) => s.dragging)
  const { Body } = ctx
  const shown = ctx.available(group.active)
  return (
    <section className="relative flex min-h-[120px] min-w-[200px] flex-1 flex-col overflow-hidden bg-surface">
      <TabStrip group={group} />
      <div role="tabpanel" aria-label={TAB_INFO[group.active].title} className="relative flex min-h-0 flex-1 flex-col">
        {shown ? <Body key={group.active} tab={group.active} /> : <p className="p-4 text-[12.5px] text-ink-3">{TAB_INFO[group.active].title} isn't available here.</p>}
        {dragging && <DropTarget group={group} tab={dragging} />}
      </div>
    </section>
  )
}

function TabStrip({ group }: { group: DockGroup }) {
  const ctx = useContext(Ctx)!
  const tabs = group.tabs.filter(ctx.available)
  // Where a dragged tab would go among these: before the tab at this index.
  const [dropAt, setDropAt] = useState<number | null>(null)
  // In a strip narrower than its tabs, the one shown is kept in view, as the group narrows too.
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = strip.current
    if (!el) return
    const reveal = () => {
      const t = el.querySelector<HTMLElement>("[role=tab][aria-selected=true]")
      if (!t) return
      if (t.offsetLeft < el.scrollLeft) el.scrollLeft = t.offsetLeft
      else if (t.offsetLeft + t.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = t.offsetLeft + t.offsetWidth - el.clientWidth
    }
    reveal()
    if (typeof ResizeObserver === "undefined") return
    const watch = new ResizeObserver(reveal)
    watch.observe(el)
    return () => watch.disconnect()
  }, [group.active])

  const over = (e: DragEvent, at: number) => {
    if (!dockApi().dragging) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = "move"
    if (at !== dropAt) setDropAt(at)
  }
  const drop = (e: DragEvent) => {
    const tab = dockApi().dragging
    if (!tab || dropAt === null) return
    e.preventDefault()
    e.stopPropagation()
    // Count past the tabs this group has and doesn't list (version history without storage that keeps one).
    const before = tabs[dropAt]
    dockApi().moveTo(tab, group.id, before ? group.tabs.indexOf(before) : group.tabs.length)
    setDropAt(null)
    dockApi().setDragging(null)
  }

  return (
    <div
      role="tablist"
      aria-label={`${TAB_INFO[group.active].title} group`}
      className="flex h-9 shrink-0 items-stretch border-b border-line bg-chrome"
      onDragOver={(e) => over(e, tabs.length)}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropAt(null)}
      onDrop={drop}
    >
      <div ref={strip} className="scroll-thin relative flex min-w-0 items-stretch overflow-x-auto">
        {tabs.map((t, i) => (
          <Tab
            key={t}
            tab={t}
            active={group.active === t}
            dropBefore={dropAt === i}
            onDragOver={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              over(e, e.clientX < r.left + r.width / 2 ? i : i + 1)
            }}
          />
        ))}
        {dropAt === tabs.length && <span className="my-1.5 w-[2px] shrink-0 rounded-full bg-select" />}
      </div>
      <AddTab group={group} />
      <div className="flex-1" />
      <span className="flex shrink-0 items-center pr-1">
        <IconButton
          label="Split down"
          hint="Move this tab to a new group below; or drag a tab to any edge"
          disabled={group.tabs.length < 2}
          className="!h-7 !w-7"
          onClick={() => dockApi().split(group.active, group.id, "bottom")}
        >
          <Rows2 size={14} />
        </IconButton>
      </span>
    </div>
  )
}

/**
 * The + after a group's tabs: every tool panel, a pick opening it in this group (brought here from
 * another group if it is in one). Drawn over the page, since a group clips what overflows it.
 */
function AddTab({ group }: { group: DockGroup }) {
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
    setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - MENU_W - 8)), top: r.bottom + 4 })
  }
  const pick = (tab: DockTab) => {
    setAt(null)
    if (!group.tabs.includes(tab)) dockApi().moveTo(tab, group.id)
    else dockApi().reveal(tab)
  }
  return (
    <span ref={anchor} className="flex shrink-0 items-center px-0.5">
      <IconButton label="Add a tab" hint="Open a panel in this group" aria-haspopup="menu" aria-expanded={!!at} className={`!h-7 !w-7 ${at ? "!bg-chrome-2 !text-ink" : ""}`} onClick={toggle}>
        <Plus size={15} />
      </IconButton>
      {at &&
        createPortal(
          // Inline: where the menu goes is the + button's place on the page, known only once it is drawn.
          <div ref={menu} role="menu" aria-label="Add a tab" className={`fixed origin-top-left ${MENU}`} style={{ left: at.left, top: at.top }}>
            <TabMenuItems available={ctx.available} checked={(t) => group.tabs.includes(t)} onPick={pick} />
          </div>,
          document.body,
        )}
    </span>
  )
}

function Tab({ tab, active, dropBefore, onDragOver }: { tab: DockTab; active: boolean; dropBefore: boolean; onDragOver: (e: DragEvent<HTMLDivElement>) => void }) {
  const info = TAB_INFO[tab]
  return (
    <div
      role="tab"
      aria-label={info.title}
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      draggable
      title={info.shortcut ? `${info.title} (${info.shortcut})` : info.title}
      onDragStart={(e) => {
        e.dataTransfer.setData(DOCK_MIME, tab)
        e.dataTransfer.effectAllowed = "move"
        // After the drag has begun: drawing every drop target under the pointer at once can cancel it.
        setTimeout(() => dockApi().setDragging(tab))
      }}
      onDragEnd={() => dockApi().setDragging(null)}
      onDragOver={onDragOver}
      onClick={() => dockApi().reveal(tab)}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && dockApi().reveal(tab)}
      // A middle click closes, as in a browser.
      onAuxClick={(e) => e.button === 1 && dockApi().close(tab)}
      className={`group/tab relative flex shrink-0 cursor-default select-none items-center gap-1.5 border-r border-line pl-3 pr-1 text-[12.5px] outline-none transition-colors focus-visible:bg-hover ${
        active ? "bg-surface font-[600] text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"
      }`}
    >
      {dropBefore && <span className="absolute inset-y-1.5 -left-px w-[2px] rounded-full bg-select" />}
      {active && <span className="absolute inset-x-0 -bottom-px h-px bg-surface" />}
      <span className={active ? "text-ink-2" : "text-ink-3"}>{info.icon}</span>
      <span className="whitespace-nowrap">{info.title}</span>
      <button
        type="button"
        aria-label={`Close ${info.title}`}
        tabIndex={-1}
        onClick={(e) => {
          e.stopPropagation()
          dockApi().close(tab)
        }}
        className={`ml-0.5 flex size-5 items-center justify-center rounded-[4px] text-ink-3 hover:bg-chrome-2 hover:text-ink ${active ? "" : "opacity-0 group-hover/tab:opacity-100"}`}
      >
        <X size={12} />
      </button>
    </div>
  )
}

/** Which part of a group a point over it is: an edge (its outer quarter), or the middle. */
function zoneAt(e: DragEvent, el: HTMLElement): DropZone {
  const r = el.getBoundingClientRect()
  const fx = (e.clientX - r.left) / r.width
  const fy = (e.clientY - r.top) / r.height
  const edges: [DropZone, number][] = [
    ["left", fx],
    ["right", 1 - fx],
    ["top", fy],
    ["bottom", 1 - fy],
  ]
  const [zone, d] = edges.reduce((a, b) => (b[1] < a[1] ? b : a))
  return d < 0.25 ? zone : "center"
}

const PREVIEW: Record<DropZone, string> = {
  center: "inset-1.5",
  left: "inset-y-1.5 left-1.5 w-[calc(50%_-_0.375rem)]",
  right: "inset-y-1.5 right-1.5 w-[calc(50%_-_0.375rem)]",
  top: "inset-x-1.5 top-1.5 h-[calc(50%_-_0.375rem)]",
  bottom: "inset-x-1.5 bottom-1.5 h-[calc(50%_-_0.375rem)]",
}

/** Over a group's body while a tab is dragged: where it would land, and the drop that puts it there. */
function DropTarget({ group, tab }: { group: DockGroup; tab: DockTab }) {
  const [zone, setZone] = useState<DropZone | null>(null)
  // A group's only tab dropped on its own group goes nowhere.
  const self = group.tabs.length === 1 && group.tabs[0] === tab
  return (
    <div
      className="absolute inset-0 z-50"
      onDragOver={(e) => {
        if (self) return
        e.preventDefault()
        e.dataTransfer.dropEffect = "move"
        const z = zoneAt(e, e.currentTarget)
        if (z !== zone) setZone(z)
      }}
      onDragLeave={() => setZone(null)}
      onDrop={(e) => {
        if (self || !zone) return
        e.preventDefault()
        // A tab dropped on its own group's middle stays where it is in the strip, shown.
        if (zone === "center") {
          if (group.tabs.includes(tab)) dockApi().reveal(tab)
          else dockApi().moveTo(tab, group.id)
        } else dockApi().split(tab, group.id, zone)
        dockApi().setDragging(null)
      }}
    >
      {zone && <div className={`pointer-events-none absolute rounded-[8px] border-2 border-select/70 bg-select/15 transition-all duration-100 ${PREVIEW[zone]}`} />}
    </div>
  )
}
