import { lazy, memo, Suspense, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react"
import { PcbEditor } from "../editor/pcb/PcbEditor"
import { SchematicEditor } from "../editor/schematic/SchematicEditor"
import { CanvasNotice } from "../panels/CanvasNotice"
import { ImportedNote } from "../kicadImport/ImportedNote"
import { PcbToolbar, SchematicToolbar } from "../panels/CanvasToolbar"
import { ChecksPanel } from "../panels/ChecksPanel"
import { SimulationPanel } from "../panels/SimulationPanel"
import { CollabNotices } from "../panels/CollabNotices"
import { CopilotSkeleton } from "../panels/CopilotSkeleton"
import { FirstTips } from "../panels/FirstTips"
import { Dock, minSize } from "../panels/ClassicDock"
import { FollowFrame } from "../panels/Collaborators"
import { Inspector } from "../panels/Inspector"
import { HistoryPanel } from "../panels/HistoryPanel"
import { LibraryPanel } from "../panels/LibraryPanel"
import { PartEditor } from "../panels/PartEditor"
import { PreviewBanner } from "../panels/PreviewBanner"
import { SakuraPill } from "../panels/SakuraPill"
import { SaveNotice } from "../panels/SaveNotice"
import { SheetTabs } from "../panels/SheetTabs"
import { ShortcutsDialog } from "../panels/ShortcutsDialog"
import { ViaFenceDialog } from "../panels/ViaFenceDialog"
import { toolTitle } from "../panels/toolPanels"
import { ClassicTopBar } from "../panels/ClassicTopBar"
import { AGENT_UI, agentBridgeCapability } from "../store/agentBridge"
import { projectStorage, useProjectStore } from "../store/projectStore"
import { useDock, type DockTab } from "../store/classicDock"
import { COPILOT_WIDTH, TOOLS_WIDTH } from "../store/settings"
import { useUi } from "../store/uiStore"
import { ReadOnly } from "../ui/form"
import { AT_RIGHT } from "../ui/canvasInset"
import { PanelResizer } from "../ui/PanelResizer"
import { PcbGridStatus } from "../editor/pcb/PcbContextMenu"

// three.js is large, and the copilot is only needed once its panel opens; load each when it does.
const Board3D = lazy(() => import("../editor/three/Board3D").then((m) => ({ default: m.Board3D })))
const CopilotPanel = lazy(() => import("../panels/CopilotPanel").then((m) => ({ default: m.CopilotPanel })))

/** The 3D view while three.js arrives. A word, not a skeleton: there is no layout to stand in for, only the board to come. */
const Loading3D = () => <div className="flex h-full items-center justify-center text-[12.5px] text-ink-3">Loading…</div>

/** The classic layout's status: the pointer's place and, on the PCB, the grid and the layer worked on, floating at the canvas's bottom right. */
function StatusBar() {
  const cursor = useUi((s) => s.cursor)
  const view = useUi((s) => s.view)
  const layer = useUi((s) => s.activeLayer)
  if (view === "3d") return null
  const unit = view === "pcb" ? "mm" : ""
  return (
    <div className={`mono pointer-events-none absolute bottom-3 ${AT_RIGHT} z-10 flex gap-3 rounded-[8px] bg-surface/90 px-2.5 py-1 text-[11.5px] text-ink-2 shadow-float`}>
      <span>
        {cursor ? `${cursor.x.toFixed(view === "pcb" ? 2 : 1)}, ${cursor.y.toFixed(view === "pcb" ? 2 : 1)} ${unit}` : " "}
      </span>
      {view === "pcb" ? <PcbGridStatus classicLayer={layer} /> : <span>grid 0.1</span>}
    </div>
  )
}

/** Version history is a tab only where storage keeps one. */
const tabAvailable = (tab: DockTab) => tab !== "history" || !!projectStorage()?.history

/**
 * The right panel: the tool panels as tabs of a dock (`store/classicDock.ts`, drawn by `panels/ClassicDock.tsx`),
 * opened from the top bar (Tools, or the clock beside it). It lies over the canvas's right side, as
 * Sakura lies over its left, so opening or closing it moves nothing on the canvas (the 3D board
 * included). As wide as its left edge is dragged (kept in this browser's settings, `toolsWidth`), and
 * never narrower than its groups side by side; `max` is how wide it may go, so the canvas keeps its room.
 */
function ToolsPanel({ width, least, max, onResize }: { width: number; least: number; max: () => number; onResize: (w: number | null) => void }) {
  return (
    <div className="absolute inset-y-0 right-0 z-40 flex border-l border-line bg-surface shadow-float" style={{ width }}>
      <Dock Body={TabBody} available={tabAvailable} />
      <PanelResizer
        edge="left"
        label="Resize tool panels"
        width={width}
        min={least}
        max={max}
        initial={TOOLS_WIDTH.initial}
        onResize={onResize}
        onDone={(w) => {
          onResize(null)
          useUi.getState().updateSettings({ toolsWidth: w })
        }}
      />
    </div>
  )
}

/** What each tab of the right panel holds. Memoised: the dock redraws while a tab is dragged, the panels needn't. */
const TabBody = memo(function TabBody({ tab }: { tab: DockTab }) {
  const viewer = useProjectStore((s) => s.role === "viewer")
  if (tab === "parts") return <LibraryPanel />
  if (tab === "history") return <HistoryPanel />
  if (tab === "simulate") return <SimulationPanel />
  return (
    <aside aria-label={toolTitle(tab)} className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {/* A viewer reads every value and changes none: each section disables its controls. */}
        {tab === "inspect" ? (
          <ReadOnly.Provider value={viewer}>
            <Inspector />
          </ReadOnly.Provider>
        ) : (
          <ChecksPanel />
        )}
      </div>
    </aside>
  )
})

/** The canvas keeps at least this much room between Sakura and the right panel when either is dragged wider. */
const MIN_CANVAS = 360

/** However wide Sakura's panel was saved, a narrow canvas still shows this much beside it. */
const CANVAS_PEEK = 120

/** The width an element is drawn at, following it as the window or the panels beside it change. */
function useDrawnWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [ref])
  return width
}

/**
 * The classic layout, every user's until they turn the workstation layout's preview on (`EditorSession`): the top bar with its Tools menu,
 * Sakura over the canvas's left side and the right panel's dock over its right, so opening either moves nothing on the canvas.
 */
export function ClassicEditor() {
  const bridge = agentBridgeCapability()
  const AgentsPanel = bridge?.Panel
  const AgentsPill = bridge?.Pill
  const panelLabel = bridge ? AGENT_UI.panel : "Sakura"
  const resizeLabel = bridge ? AGENT_UI.resize : "Resize Sakura"
  const view = useUi((s) => s.view)
  const copilotOpen = useUi((s) => s.copilotOpen)
  // Whether the right panel has a tab (with every tab closed it is gone), and the least it can be
  // across, its groups side by side at their smallest: numbers, so a tab shown or a group resized
  // doesn't draw the whole editor again.
  const dock = useDock((s) => !!s.root)
  const dockLeast = useDock((s) => (s.root ? minSize(s.root, true) : 0))
  // Sakura's width: the saved one, or where the pointer has it while its edge is dragged.
  const savedWidth = useUi((s) => s.settings.copilotWidth)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const copilotWidth = dragWidth ?? savedWidth
  const mainRef = useRef<HTMLElement>(null)
  // The canvas and both panels: where the first-time tips keep their cards.
  const bodyRef = useRef<HTMLDivElement>(null)
  const mainWidth = useDrawnWidth(mainRef)
  // The right panel's width: the saved one, or where the pointer has it while its edge is dragged,
  // never narrower than its groups side by side at their smallest.
  const savedTools = useUi((s) => s.settings.toolsWidth)
  const [toolsDrag, setToolsDrag] = useState<number | null>(null)
  const leastTools = dock ? Math.max(TOOLS_WIDTH.min, dockLeast) : 0
  const toolsWidth = Math.max(leastTools, toolsDrag ?? savedTools)
  // Both panels as drawn: a width saved in a wider window gives way to the canvas, Sakura first.
  const drawnTools = !dock ? 0 : mainWidth ? Math.max(0, Math.min(toolsWidth, mainWidth - CANVAS_PEEK)) : toolsWidth
  const drawnCopilot = mainWidth ? Math.max(0, Math.min(copilotWidth, mainWidth - drawnTools - CANVAS_PEEK)) : copilotWidth
  // How much of the canvas each panel lies over: chrome anchored at the canvas's sides or centre is
  // placed between them (`ui/canvasInset.ts`), and a fit or a jump frames the room left.
  const inset = copilotOpen ? drawnCopilot : 0
  const insetRight = drawnTools
  const canvasWidth = () => mainRef.current?.clientWidth ?? 0

  return (
    <div className="flex h-full flex-col">
      <ClassicTopBar />
      <SaveNotice />
      {/* Isolated, so the panels over the canvas stay under the top bar's menus. */}
      <div ref={bodyRef} className="relative isolate flex min-h-0 flex-1">
        <main
          ref={mainRef}
          className="relative isolate flex min-w-0 flex-1 flex-col overflow-hidden"
          style={{ "--canvas-inset": `${inset}px`, "--canvas-inset-right": `${insetRight}px` } as CSSProperties}
        >
          {/* Sakura lies over the canvas's left side rather than beside it, so opening it moves nothing on the canvas; the right panel does the same on the right. */}
          {copilotOpen && (
            <aside
              aria-label={panelLabel}
              className="absolute inset-y-0 left-0 z-40 flex flex-col border-r border-line bg-surface shadow-float"
              style={{ width: drawnCopilot }}
            >
              {bridge && AgentsPanel ? (
                <AgentsPanel />
              ) : (
                <Suspense fallback={<CopilotSkeleton />}>
                  <CopilotPanel />
                </Suspense>
              )}
              <PanelResizer
                label={resizeLabel}
                width={drawnCopilot}
                min={COPILOT_WIDTH.min}
                max={() => Math.min(COPILOT_WIDTH.max, canvasWidth() - insetRight - MIN_CANVAS)}
                initial={COPILOT_WIDTH.initial}
                onResize={setDragWidth}
                onDone={(w) => {
                  setDragWidth(null)
                  useUi.getState().updateSettings({ copilotWidth: w })
                }}
              />
            </aside>
          )}
          <div className="relative min-h-0 flex-1 overflow-hidden">
            {view === "schematic" && (
              <>
                <SchematicEditor />
                <SchematicToolbar />
              </>
            )}
            {view === "pcb" && (
              <>
                <PcbEditor />
                <PcbToolbar />
              </>
            )}
            {view === "3d" && (
              <div className="absolute inset-0">
                <Suspense fallback={<Loading3D />}>
                  <Board3D />
                </Suspense>
              </div>
            )}
            <StatusBar />
            <FollowFrame />
            <CollabNotices />
            <CanvasNotice />
            {view === "pcb" && <ViaFenceDialog />}
            <ImportedNote />
            <PreviewBanner />
            {!copilotOpen && (
              <div className="pointer-events-none absolute bottom-3 left-3 z-10">
                {AgentsPill ? <AgentsPill /> : <SakuraPill />}
              </div>
            )}
          </div>
          {/* A project with sheets below Main: the sheets as tabs under the schematic, which open and close the tree (⌘B) too. */}
          {view === "schematic" && <SheetTabs />}
        </main>
        {/* The right panel lies over the canvas's right side, as Sakura over its left. */}
        {dock && (
          <ToolsPanel
            width={drawnTools}
            least={leastTools}
            max={() => Math.min(Math.max(TOOLS_WIDTH.max, leastTools), canvasWidth() - inset - MIN_CANVAS)}
            onResize={setToolsDrag}
          />
        )}
        {/* Inside the isolated body, so the top bar's menus still open over a card. */}
        <FirstTips area={bodyRef} />
      </div>
      <PartEditor />
      <ShortcutsDialog />
    </div>
  )
}
