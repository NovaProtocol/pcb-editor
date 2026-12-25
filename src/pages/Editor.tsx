import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { PcbEditor } from "../editor/pcb/PcbEditor"
import { SchematicEditor } from "../editor/schematic/SchematicEditor"
import { View3D } from "../editor/three/View3D"
import { CanvasNotice } from "../panels/CanvasNotice"
import { ImportedNote } from "../kicadImport/ImportedNote"
import { PcbToolbar, SchematicToolbar } from "../panels/CanvasToolbar"
import { ActivityRail } from "../panels/ActivityRail"
import { CheckCounter } from "../panels/ChecksPanel"
import { ChecksDrawer } from "../panels/ChecksDrawer"
import { LayersPanel } from "../panels/LayersPanel"
import { NetsPanel } from "../panels/NetsPanel"
import { ProjectPanel } from "../panels/ProjectPanel"
import { StatusBar } from "../panels/StatusBar"
import { TabBadge } from "../panels/TabBadges"
import { SimulationPanel } from "../panels/SimulationPanel"
import { CollabNotices } from "../panels/CollabNotices"
import { CopilotSkeleton } from "../panels/CopilotSkeleton"
import { FirstTips } from "../panels/FirstTips"
import { Dock } from "../panels/Dock"
import { FabricationPanel } from "../panels/FabricationPanel"
import { FollowFrame } from "../panels/Collaborators"
import { Inspector } from "../panels/Inspector"
import { SettingsPage } from "../panels/ProjectInspector"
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
import { TopBar } from "../panels/TopBar"
import { AGENT_UI, agentBridgeCapability } from "../store/agentBridge"
import { projectStorage, useProjectStore } from "../store/projectStore"
import { useDock, type DockTab } from "../store/dock"
import { COPILOT_WIDTH, PARTS_WIDTH, PROJECT_WIDTH, TOOLS_WIDTH } from "../store/settings"
import { useUi, type View } from "../store/uiStore"
import { afterPaint } from "../ui/AfterPaint"
import { ReadOnly } from "../ui/form"
import { LoadingNote } from "../ui/LoadingNote"
import { PanelResizer } from "../ui/PanelResizer"

// The copilot is only needed once its panel opens; loaded when it does (as the 3D view's three.js is, in `View3D`).
const CopilotPanel = lazy(() => import("../panels/CopilotPanel").then((m) => ({ default: m.CopilotPanel })))

/**
 * The view whose canvas is on screen. A picked tab and its panels show at once; the canvas before stays until the new one is drawn, a moment
 * later, and gives way to it in one frame: an empty canvas in between is a flash. 3D takes longer, and has a placeholder of its own (`View3D`)
 * to show at once.
 */
function useCanvasView(view: View): View {
  const [shown, setShown] = useState(view)
  if (view === "3d" && shown !== "3d") setShown("3d")
  useEffect(() => (view === shown ? undefined : afterPaint(() => setShown(view))), [view, shown])
  return shown
}

/** Over the canvas before, when a big design keeps the new one (`LoadingNote` waits before it shows). */
const CanvasLoading = ({ view }: { view: View }) => (
  <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center text-ink-2">
    <LoadingNote pill>{view === "pcb" ? "Loading the PCB" : "Loading the schematic"}</LoadingNote>
  </div>
)

/** Version history is a tab only where storage keeps one; Layers and Copper, the board's own, only on the PCB. */
const tabAvailable = (tab: DockTab, view: string) => (tab === "history" ? !!projectStorage()?.history : tab === "layers" || tab === "copper" ? view === "pcb" : true)

/**
 * The right panel: the tool panels as one strip of tabs (`store/dock.ts`, drawn by `panels/Dock.tsx`), docked at the canvas's right as a
 * workstation's are: the canvas ends where it begins. Each view has its own strip (Layers, Rules, Copper and Board on the PCB; Simulation on
 * the schematic; Fabrication in 3D). Opened from the View menu, I, the status bar, or Order or the clock in the top bar. As wide as its left edge is dragged (kept in this
 * browser's settings, `toolsWidth`); `max` is how wide it may go, so the canvas keeps its room.
 */
function ToolsPanel({ width, least, max, onResize, available }: { width: number; least: number; max: () => number; onResize: (w: number | null) => void; available: (tab: DockTab) => boolean }) {
  return (
    <div className="relative z-30 flex shrink-0 border-l border-line bg-surface" style={{ width }}>
      <Dock Body={TabBody} Badge={TabBadge} available={available} />
      <PanelResizer
        edge="left"
        label="Resize the right panel"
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

/** What each tab of the right panel holds. Memoised: the strip redraws while a tab is dragged, the panels needn't. */
const TabBody = memo(function TabBody({ tab }: { tab: DockTab }) {
  if (tab === "history") return <HistoryPanel />
  if (tab === "simulate") return <SimulationPanel />
  if (tab === "nets") return <NetsPanel />
  if (tab === "layers") return <LayersPanel />
  if (tab === "fab") return <FabricationPanel />
  return (
    <aside aria-label={toolTitle(tab)} className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Settings>{tab === "inspect" ? <Inspector /> : <SettingsTab page={tab} />}</Settings>
      </div>
    </aside>
  )
})

/** A viewer reads every value and changes none: each section disables its controls. */
function Settings({ children }: { children: ReactNode }) {
  const viewer = useProjectStore((s) => s.role === "viewer")
  return <ReadOnly.Provider value={viewer}>{children}</ReadOnly.Provider>
}

/** The Board, Rules and Copper tabs: those pages of the project's settings. */
function SettingsTab({ page }: { page: "board" | "rules" | "copper" }) {
  const project = useProjectStore((s) => s.project)
  return project ? <SettingsPage page={page} project={project} /> : null
}

/** The canvas keeps at least this much room between the left column and the right panel when either is dragged wider. */
const MIN_CANVAS = 360

/** However wide the side panels were saved, a narrow window still shows this much canvas between them. */
const CANVAS_PEEK = 160

/** What the left column can hold, each with its own width: as saved, the limits it is dragged within, and its edge's name. */
const LEFT = {
  agents: { limits: COPILOT_WIDTH, setting: "copilotWidth", resize: AGENT_UI.resize } as const,
  sakura: { limits: COPILOT_WIDTH, setting: "copilotWidth", resize: "Resize Sakura" } as const,
  project: { limits: PROJECT_WIDTH, setting: "projectWidth", resize: "Resize the Project panel" },
  parts: { limits: PARTS_WIDTH, setting: "partsWidth", resize: "Resize the parts library" },
} as const

/** The rail at the left edge (`ActivityRail`). */
const RAIL = 40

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

/** The left column's frame, docked beside the rail: a named landmark, or (`label` null) a plain column around a panel that names itself. */
function LeftColumn({ label, width, children }: { label: string | null; width: number; children: ReactNode }) {
  const className = "relative z-30 flex shrink-0 flex-col border-r border-line bg-surface"
  return label ? (
    <aside aria-label={label} className={className} style={{ width }}>
      {children}
    </aside>
  ) : (
    <div className={className} style={{ width }}>
      {children}
    </div>
  )
}

export function Editor() {
  const bridge = agentBridgeCapability()
  const AgentsPanel = bridge?.Panel
  const AgentsPill = bridge?.Pill
  const view = useUi((s) => s.view)
  const canvas = useCanvasView(view)
  const copilotOpen = useUi((s) => s.copilotOpen)
  const leftPanel = useUi((s) => s.leftPanel)
  const rightOpen = useUi((s) => s.rightOpen)
  // Whether the right panel has a tab (with every tab closed it is gone): a flag, so a tab shown doesn't draw the whole editor again.
  const dock = useDock((s) => !!s.layout) && rightOpen
  // The left column: Sakura while it is open, else the Project panel or the parts library, whichever the rail shows. Each has its own width:
  // the saved one, or where the pointer has it while its edge is dragged.
  const left = copilotOpen ? (bridge ? "agents" : "sakura") : leftPanel
  const savedLeft = useUi((s) => (left ? s.settings[LEFT[left].setting] : 0))
  const [leftDrag, setLeftDrag] = useState<number | null>(null)
  const leftWidth = leftDrag ?? savedLeft
  // The canvas, both panels and the rail: where the first-time tips keep their cards, and the room the panels share.
  const bodyRef = useRef<HTMLDivElement>(null)
  const bodyWidth = useDrawnWidth(bodyRef)
  // The right panel's width: the saved one, or where the pointer has it while its edge is dragged.
  const savedTools = useUi((s) => s.settings.toolsWidth)
  const [toolsDrag, setToolsDrag] = useState<number | null>(null)
  const leastTools = dock ? TOOLS_WIDTH.min : 0
  const toolsWidth = Math.max(leastTools, toolsDrag ?? savedTools)
  // Both panels as drawn: a width saved in a wider window gives way to the canvas, the left column first.
  const room = Math.max(0, bodyWidth - RAIL)
  const drawnTools = !dock ? 0 : bodyWidth ? Math.max(0, Math.min(toolsWidth, room - CANVAS_PEEK)) : toolsWidth
  const drawnLeft = !left ? 0 : bodyWidth ? Math.max(0, Math.min(leftWidth, room - drawnTools - CANVAS_PEEK)) : leftWidth
  const leftLimits = left ? LEFT[left].limits : PROJECT_WIDTH
  const available = useCallback((tab: DockTab) => tabAvailable(tab, view), [view])

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <SaveNotice />
      {/* Isolated, so the panels stay under the top bar's menus. Every panel docks to an edge: the canvas is the room between them. */}
      <div ref={bodyRef} className="relative isolate flex min-h-0 flex-1">
        <ActivityRail />
        {left && (
          // The library names itself ("Parts library"): its column is no landmark of its own around it.
          <LeftColumn label={left === "agents" ? AGENT_UI.panel : left === "sakura" ? "Sakura" : left === "project" ? "Project" : null} width={drawnLeft}>
            {left === "agents" && AgentsPanel ? (
              <AgentsPanel />
            ) : left === "sakura" ? (
              <Suspense fallback={<CopilotSkeleton />}>
                <CopilotPanel />
              </Suspense>
            ) : left === "project" ? (
              <ProjectPanel />
            ) : (
              <LibraryPanel />
            )}
            <PanelResizer
              key={left}
              label={LEFT[left].resize}
              width={drawnLeft}
              min={leftLimits.min}
              max={() => Math.min(leftLimits.max, room - drawnTools - MIN_CANVAS)}
              initial={leftLimits.initial}
              onResize={setLeftDrag}
              onDone={(w) => {
                setLeftDrag(null)
                useUi.getState().updateSettings({ [LEFT[left].setting]: w })
              }}
            />
          </LeftColumn>
        )}
        <div data-canvas-column className="flex min-w-0 flex-1 flex-col">
          <main className="relative isolate flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="relative min-h-0 flex-1 overflow-hidden">
              {/* The canvas before, until the next is drawn, takes no clicks: they are meant for the view just picked. */}
              <div className="contents" inert={canvas !== view}>
                {canvas === "schematic" && (
                  <>
                    <SchematicEditor />
                    <SchematicToolbar />
                  </>
                )}
                {canvas === "pcb" && (
                  <>
                    <PcbEditor />
                    <PcbToolbar />
                  </>
                )}
                {canvas === "3d" && <View3D />}
              </div>
              {canvas !== view && <CanvasLoading view={view} />}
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
            {canvas === "schematic" && <SheetTabs />}
          </main>
          <ChecksDrawer />
        </div>
        {dock && (
          <ToolsPanel
            width={drawnTools}
            least={leastTools}
            max={() => Math.min(Math.max(TOOLS_WIDTH.max, leastTools), room - drawnLeft - MIN_CANVAS)}
            onResize={setToolsDrag}
            available={available}
          />
        )}
        {/* Inside the isolated body, so the top bar's menus still open over a card. */}
        <FirstTips area={bodyRef} />
      </div>
      <StatusBar />
      <CheckCounter />
      <PartEditor />
      <ShortcutsDialog />
    </div>
  )
}
