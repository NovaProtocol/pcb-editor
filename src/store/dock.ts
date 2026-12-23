import { create } from "zustand"
import type { View } from "./uiStore"

/**
 * The right panel: one strip of tabs, as a workstation's panels docked together. Inspect (what is selected, or the project with nothing
 * selected), then the views' own panels: Layers, Nets, Rules, Copper and Board on the PCB; Nets and Simulation on the schematic; Board and
 * Fabrication in 3D (Fabrication opens in any view, from Export in the top bar). A tab is
 * dragged along the strip to reorder it, closed by a middle click or from the +, and opened again from the + or the View menu. With every
 * tab closed the right panel is gone. The canvas, Sakura and the parts library are not in it: they keep their places (`pages/Editor.tsx`).
 *
 * Each view has a strip of its own, as a workstation keeps a layout per kind of document, and a tab closed on one is still open on the other.
 * The strips are this browser's, kept across projects (`DOCK_KEY`).
 */

export type DockTab = "inspect" | "layers" | "nets" | "rules" | "copper" | "board" | "fab" | "simulate" | "history"
/** Every tab, in the order a strip keeps them when they open: a tab opened again goes back to its place among the others. */
export const DOCK_TABS: DockTab[] = ["inspect", "layers", "nets", "rules", "copper", "board", "fab", "simulate", "history"]
const VIEWS: View[] = ["schematic", "pcb", "3d"]

/** A view's right panel: its tabs, left to right, and the one shown. */
export interface DockLayout {
  tabs: DockTab[]
  active: DockTab
}

const strip = (tabs: DockTab[], active = tabs[0]): DockLayout => ({ tabs, active })

/**
 * The right panel as a view first opens it. The PCB has what a board is worked with: its layers, its nets (with what is left to route), its
 * rules, its pours and the board itself. The schematic has its nets and the simulation behind them (a tab not shown runs nothing). The 3D
 * view, looked at rather than drawn on, opens on Fabrication: the board as it will be made, beside what it takes to have it made.
 */
export function defaultLayout(view: View = "schematic"): DockLayout {
  if (view === "pcb") return strip(["inspect", "layers", "nets", "rules", "copper", "board"])
  if (view === "3d") return strip(["inspect", "board", "fab"], "fab")
  return strip(["inspect", "nets", "simulate"])
}

// ---------- reading a strip ----------

export const hasTab = (layout: DockLayout | null, tab: DockTab) => !!layout?.tabs.includes(tab)

/** Shown: open and the strip's active tab. */
export const isShown = (layout: DockLayout | null, tab: DockTab) => layout?.active === tab

// ---------- changing a strip (pure; each returns a new strip, or null for an empty panel) ----------

export function removeTab(layout: DockLayout | null, tab: DockTab): DockLayout | null {
  if (!layout || !layout.tabs.includes(tab)) return layout
  const at = layout.tabs.indexOf(tab)
  const tabs = layout.tabs.filter((t) => t !== tab)
  if (!tabs.length) return null
  // Closing the shown tab shows its neighbour, as a browser's tabs do.
  return { tabs, active: layout.active === tab ? tabs[Math.min(at, tabs.length - 1)] : layout.active }
}

export function activate(layout: DockLayout | null, tab: DockTab): DockLayout | null {
  if (!layout || !layout.tabs.includes(tab) || layout.active === tab) return layout
  return { ...layout, active: tab }
}

/** Put `tab` before the tab at `index` (the end by default), from wherever it was in the strip, and show it. */
export function moveTab(layout: DockLayout | null, tab: DockTab, index?: number): DockLayout {
  const tabs = layout?.tabs ?? []
  // Within the strip: a reorder, counted before the tab leaves its place.
  let at = index ?? tabs.length
  const from = tabs.indexOf(tab)
  if (from >= 0 && from < at) at--
  const rest = tabs.filter((t) => t !== tab)
  rest.splice(Math.max(0, Math.min(at, rest.length)), 0, tab)
  return { tabs: rest, active: tab }
}

/** Show a tab: brought to the front if it is open, else opened in its place among the others (`DOCK_TABS`). */
export function openTab(layout: DockLayout | null, tab: DockTab): DockLayout {
  if (layout && hasTab(layout, tab)) return activate(layout, tab)!
  const rank = DOCK_TABS.indexOf(tab)
  const tabs = layout?.tabs ?? []
  const before = tabs.findIndex((t) => DOCK_TABS.indexOf(t) > rank)
  return moveTab(layout, tab, before < 0 ? tabs.length : before)
}

// ---------- reading a stored strip ----------

export function readLayout(raw: unknown): DockLayout | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.tabs)) return null
  const tabs = [...new Set(r.tabs.filter((t): t is DockTab => DOCK_TABS.includes(t as DockTab)))]
  if (!tabs.length) return null
  return { tabs, active: tabs.includes(r.active as DockTab) ? (r.active as DockTab) : tabs[0] }
}

// ---------- the store ----------

// A strip per view, each as `readLayout` reads it (null: every tab closed): every view opens once on its default strip. The classic layout's
// dock, of groups in rows and columns, keeps its own key (`store/classicDock.ts`), untouched, for whoever turns the workstation layout off.
const DOCK_KEY = "cherryblossom:editor:dock:strips"
const OLD_KEYS = ["cherryblossom:editor:dock:views"]

export type DockLayouts = Record<View, DockLayout | null>

export const defaultLayouts = (): DockLayouts => ({ schematic: defaultLayout("schematic"), pcb: defaultLayout("pcb"), "3d": defaultLayout("3d") })

/** Stored strips read back: a view missing from them opens on its default, one stored empty stays empty. */
export function readLayouts(raw: unknown): DockLayouts {
  const stored = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  return Object.fromEntries(VIEWS.map((v) => [v, v in stored ? readLayout(stored[v]) : defaultLayout(v)])) as DockLayouts
}

function load(): DockLayouts {
  try {
    for (const k of OLD_KEYS) localStorage.removeItem(k)
    const raw = localStorage.getItem(DOCK_KEY)
    if (raw) return readLayouts(JSON.parse(raw))
  } catch {
    // storage unavailable or unreadable: the default strips
  }
  return defaultLayouts()
}

function save(layouts: DockLayouts) {
  try {
    localStorage.setItem(DOCK_KEY, JSON.stringify(layouts))
  } catch {
    // storage unavailable; the strips last for this visit
  }
}

interface DockState {
  /** The view whose strip is shown: the editor's (`uiStore.ts` keeps it in step). */
  view: View
  /** Its strip, the one every change below makes a new one of. */
  layout: DockLayout | null
  layouts: DockLayouts
  /**
   * The tab Inspect was brought in front of by a selection (`peekInspect`), shown again once nothing is selected (`endPeek`): a track picked
   * while on Layers shows its properties, and Escape is back on Layers. Null once the user picks a tab themselves.
   */
  peekFrom: DockTab | null
  open: (tab: DockTab) => void
  close: (tab: DockTab) => void
  /** Show a tab: behind another, or not open at all. */
  reveal: (tab: DockTab) => void
  moveTo: (tab: DockTab, index?: number) => void
  /** The shown view's strip. */
  setLayout: (layout: DockLayout | null) => void
  /** Show a view's strip, as it was left there. */
  showView: (view: View) => void
  /** Every view's strip as the editor first opens it. */
  resetLayouts: () => void
  /** Bring Inspect in front for a selection, remembering the tab it covers. */
  peekInspect: () => void
  /** The selection gone: back to the tab Inspect covered, if it still does. */
  endPeek: () => void
}

export const useDock = create<DockState>((set, get) => {
  const commit = (layout: DockLayout | null, peekFrom: DockTab | null = null) => {
    if (layout === get().layout && peekFrom === get().peekFrom) return
    const layouts = { ...get().layouts, [get().view]: layout }
    if (layout !== get().layout) save(layouts)
    set({ layout, layouts, peekFrom })
  }
  const layouts = load()
  return {
    view: "schematic",
    layout: layouts.schematic,
    layouts,
    peekFrom: null,
    open: (tab) => commit(openTab(get().layout, tab)),
    close: (tab) => commit(removeTab(get().layout, tab)),
    reveal: (tab) => commit(openTab(get().layout, tab)),
    moveTo: (tab, index) => commit(moveTab(get().layout, tab, index)),
    setLayout: (layout) => commit(layout),
    showView: (view) => {
      if (view !== get().view) set({ view, layout: get().layouts[view], peekFrom: null })
    },
    resetLayouts: () => {
      const fresh = defaultLayouts()
      save(fresh)
      set({ layouts: fresh, layout: fresh[get().view], peekFrom: null })
    },
    peekInspect: () => {
      const { layout, peekFrom } = get()
      if (!layout || !hasTab(layout, "inspect") || layout.active === "inspect") return
      commit(activate(layout, "inspect"), peekFrom ?? layout.active)
    },
    endPeek: () => {
      const { layout, peekFrom } = get()
      if (!peekFrom) return
      commit(layout?.active === "inspect" && hasTab(layout, peekFrom) ? activate(layout, peekFrom) : layout)
    },
  }
})

export const dockApi = () => useDock.getState()
