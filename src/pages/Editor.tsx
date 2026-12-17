import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react"
import { PcbEditor } from "../editor/pcb/PcbEditor"
import { SchematicEditor } from "../editor/schematic/SchematicEditor"
import { stopCleanup } from "../editor/schematic/cleanupAction"
import { stopTidy } from "../editor/schematic/tidyAction"
import { stopZoneFills } from "../store/analysis"
import { isTyping } from "../ui/keys"
import { CanvasNotice } from "../panels/CanvasNotice"
import { ImportedNote } from "../kicadImport/ImportedNote"
import { PcbToolbar, SchematicToolbar } from "../panels/CanvasToolbar"
import { ChecksPanel } from "../panels/ChecksPanel"
import { CollabNotices } from "../panels/CollabNotices"
import { CopilotSkeleton } from "../panels/CopilotSkeleton"
import { FirstTips } from "../panels/FirstTips"
import { Dock, minSize } from "../panels/Dock"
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
import { panelForKey, toolTitle } from "../panels/ToolsMenu"
import { TopBar } from "../panels/TopBar"
import { useEditorAccount } from "../store/account"
import { startBoardLease } from "../store/boardLease"
import { useCopilot } from "../store/copilotStore"
import { followLeader, guestName, guestUserId, startPresence, stopFollowing, usePresence } from "../store/presence"
import { projectApi, projectStorage, useProjectStore } from "../store/projectStore"
import { sheetUses } from "../model/sheets"
import { clampLayer } from "../model/stack"
import { useDock, type DockTab } from "../store/dock"
import { COPILOT_WIDTH, TOOLS_WIDTH } from "../store/settings"
import { uiApi, useUi } from "../store/uiStore"
import { ReadOnly } from "../ui/form"
import { AT_RIGHT } from "../ui/canvasInset"
import { PanelResizer } from "../ui/PanelResizer"
import { PcbGridStatus } from "../editor/pcb/PcbContextMenu"

// three.js is large, and the copilot is only needed once its panel opens; load each when it does.
const Board3D = lazy(() => import("../editor/three/Board3D").then((m) => ({ default: m.Board3D })))
const CopilotPanel = lazy(() => import("../panels/CopilotPanel").then((m) => ({ default: m.CopilotPanel })))

/** The 3D view while three.js arrives. A word, not a skeleton: there is no layout to stand in for, only the board to come. */
const Loading3D = () => <div className="flex h-full items-center justify-center text-[12.5px] text-ink-3">Loading…</div>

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
      {view === "pcb" ? <PcbGridStatus layer={layer} /> : <span>grid 0.1</span>}
    </div>
  )
}

/**
 * Be on the open project with everyone else who has it open: say what this tab is doing, draw
 * them (`store/presence.ts`), and mirror whoever the user follows.
 */
function useCollaboration() {
  const account = useEditorAccount()
  const accountRef = useRef(account)
  accountRef.current = account
  const projectId = useProjectStore((s) => s.project?.id)
  const sessionId = useProjectStore((s) => s.sessionId)
  const userId = account ? (account.user?.id ?? null) : guestUserId()
  useEffect(() => {
    const source = projectStorage()?.presence
    if (!projectId || !sessionId || !source) return
    const me = () => {
      const user = accountRef.current?.user
      return user ? { name: user.name || user.email, pictureUrl: user.pictureUrl ?? undefined } : { name: guestName() }
    }
    return startPresence(projectId, sessionId, source, me, userId)
  }, [projectId, sessionId, userId])
  // Who holds the board lease (a whole-board action running in some tab), and this tab's way to take it.
  useEffect(() => {
    const source = projectStorage()?.locks
    if (!projectId || !sessionId || !source) return
    return startBoardLease(projectId, sessionId, source, () => ({ name: accountRef.current?.user?.name || accountRef.current?.user?.email || guestName() }), userId)
  }, [projectId, sessionId, userId])
  useEffect(followLeader, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && usePresence.getState().following) stopFollowing()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
}

/** Version history is a tab only where storage keeps one. */
const tabAvailable = (tab: DockTab) => tab !== "history" || !!projectStorage()?.history

/**
 * The right panel: the tool panels as tabs of a dock (`store/dock.ts`, drawn by `panels/Dock.tsx`),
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

export function Editor() {
  useCollaboration()
  const view = useUi((s) => s.view)
  const copilotOpen = useUi((s) => s.copilotOpen)
  const viewer = useProjectStore((s) => s.role === "viewer")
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      // ⌃L (Control, on a Mac too) opens and closes Sakura from anywhere, its own composer included.
      // Not ⌘L: Safari keeps that for its address bar and never hands it to the page.
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
        e.preventDefault()
        useUi.getState().toggleCopilot()
        return
      }
      // ⌘B opens and closes the menu of sheets, when the project has sheets, going to the schematic for it.
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        const p = projectApi().project
        if (p && sheetUses(p).length > 1) {
          e.preventDefault()
          const ui = useUi.getState()
          ui.setView("schematic")
          ui.setSheetMenu(!ui.sheetMenuOpen)
        }
        return
      }
      if (isTyping(e)) return
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault()
        if (e.shiftKey) projectApi().redo()
        else projectApi().undo()
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault()
        projectApi().redo()
      } else if (!mod && !e.altKey && e.key === "?") {
        e.preventDefault()
        useUi.getState().setShortcutsOpen(true)
      } else if (!mod && !e.altKey && !e.shiftKey && panelForKey(e.key.toLowerCase())) {
        // I and P show or hide Inspect and Parts; ⇧P is a drawing tool on both canvases.
        e.preventDefault()
        useUi.getState().togglePanel(panelForKey(e.key.toLowerCase())!)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  // The active copper layer is one the board has: a project switch, a smaller layer count or an undo of a layer add would leave it on a layer that is gone.
  useEffect(() => {
    const fit = () => {
      const p = projectApi().project
      const ui = useUi.getState()
      if (p && clampLayer(p.board, ui.activeLayer) !== ui.activeLayer) ui.setActiveLayer(clampLayer(p.board, ui.activeLayer))
    }
    fit()
    return useProjectStore.subscribe(fit)
  }, [])

  // A tidy still running in its worker stops with the editor, and the worker with it.
  useEffect(() => stopTidy, [])
  useEffect(() => stopZoneFills, [])
  useEffect(() => stopCleanup, [])
  // Made a viewer while working: put down the drawing tools and stop what would only be refused.
  useEffect(() => {
    if (!viewer) return
    const ui = useUi.getState()
    ui.setSchTool("select")
    ui.setPcbTool("select")
    ui.stopPlacing()
    useCopilot.getState().stop()
    stopTidy()
    stopCleanup()
  }, [viewer])

  // A project opens on its root sheet, with no other project's part open in the part editor.
  const projectId = useProjectStore((s) => s.project?.id)
  useEffect(() => {
    uiApi().setSheet("")
    uiApi().openPartEditor(null)
  }, [projectId])

  return (
    <div className="flex h-full flex-col">
      <TopBar />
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
              aria-label="Sakura"
              className="absolute inset-y-0 left-0 z-40 flex flex-col border-r border-line bg-surface shadow-float"
              style={{ width: drawnCopilot }}
            >
              <Suspense fallback={<CopilotSkeleton />}>
                <CopilotPanel />
              </Suspense>
              <PanelResizer
                label="Resize Sakura"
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
                <SakuraPill />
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
