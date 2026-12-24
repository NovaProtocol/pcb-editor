import { useEffect, useRef } from "react"
import { stopCleanup } from "../editor/schematic/cleanupAction"
import { stopTidy } from "../editor/schematic/tidyAction"
import { sheetUses } from "../model/sheets"
import { clampLayer } from "../model/stack"
import { panelForKey } from "../panels/toolPanels"
import { useEditorAccount } from "../store/account"
import { stopZoneFills } from "../store/analysis"
import { agentBridgeCapability } from "../store/agentBridge"
import { startBoardLease } from "../store/boardLease"
import { useCopilot } from "../store/copilotStore"
import { followLeader, guestName, guestUserId, startPresence, stopFollowing, usePresence } from "../store/presence"
import { projectApi, projectStorage, useProjectStore } from "../store/projectStore"
import { uiApi, useUi, useWorkstation } from "../store/uiStore"
import { isTyping } from "../ui/keys"
import { ClassicEditor } from "./ClassicEditor"
import { Editor } from "./Editor"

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

/**
 * The open project's editor: what runs whatever its layout (presence, the keys that work everywhere, stopping a project's work with it), and
 * the layout the user is on: the workstation layout (`Editor`) while its preview is on (`useWorkstation`), else the classic one
 * (`ClassicEditor`). Turning the preview on or off swaps the layout and nothing else: a tidy running, the sheet shown and presence go on.
 */
export function EditorSession() {
  useCollaboration()
  const viewer = useProjectStore((s) => s.role === "viewer")
  const workstation = useWorkstation()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      // ⌃L (Control, on a Mac too) opens and closes Sakura from anywhere, its own composer included.
      // Not ⌘L: Safari keeps that for its address bar and never hands it to the page.
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
        e.preventDefault()
        const bridge = agentBridgeCapability()
        if (bridge) bridge.toggle()
        else useUi.getState().toggleCopilot()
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

  return workstation ? <Editor /> : <ClassicEditor />
}
