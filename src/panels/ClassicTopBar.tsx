import { Download, Eye, History, Redo2, Search, Undo2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { goHome } from "../App"
import { useEditorAccount } from "../store/account"
import { agentBridgeCapability } from "../store/agentBridge"
import { isShown, useDock } from "../store/classicDock"
import { stopFollowing, usePresence } from "../store/presence"
import { tipsApi } from "../store/tips"
import { projectApi, projectStorage, useProjectStore } from "../store/projectStore"
import { uiApi, useUi, type View } from "../store/uiStore"
import { IconButton, Kbd, Segmented } from "../ui/controls"
import { Tooltip } from "../ui/Tooltip"
import { AccountMenu } from "./AccountMenu"
import { Collaborators, OfflinePill } from "./Collaborators"
import { CommandPalette } from "./CommandPalette"
import { ExportDialogHost } from "./ExportDialog"
import { SettingsMenu } from "./SettingsMenu"
import { ShareButton, ShareDialog } from "./ShareDialog"
import { ToolsMenu } from "./ToolsMenu"

/** The logo and the name at the top bar's left end, where a click leads back to every project. */
const BRAND = "flex h-8 shrink-0 items-center gap-1.5 px-1.5 text-[15px] font-[750] tracking-[-0.01em] text-ink"

function BrandMark() {
  return (
    <>
      <img src="/logo.svg" alt="" className="size-5" />
      <span className="hidden lg:inline">Cherry Blossom</span>
    </>
  )
}

/** The classic layout's top bar (`pages/ClassicEditor.tsx`): the views as a segmented switch, Tools at the right. */
export function ClassicTopBar() {
  const BridgeTopBar = agentBridgeCapability()?.TopBar
  const name = useProjectStore((s) => s.project?.name ?? "")
  const canUndo = useProjectStore((s) => s.past.length > 0)
  const canRedo = useProjectStore((s) => s.future.length > 0)
  const view = useUi((s) => s.view)
  const setView = useUi((s) => s.setView)
  const viewer = useProjectStore((s) => s.role === "viewer")
  // Looking at an older version reads as a viewer, but the banner says so, and the project is not view only.
  const previewing = useProjectStore((s) => !!s.preview)
  const together = usePresence((s) => s.peers.length > 0)
  const [draft, setDraft] = useState(name)
  // Someone else's rename shows at once, except over a name the user is typing: theirs lands, then
  // the user's when they press Enter, as with any other value two people edit at once.
  const typing = useRef(false)
  // Whether a key was pressed in the field: a click in and out commits nothing, or the name it
  // showed when it was focused would land over someone else's rename made meanwhile.
  const typed = useRef(false)
  useEffect(() => {
    if (!typing.current) setDraft(name)
  }, [name])
  const [sharing, setSharing] = useState(false)
  const canShare = !!projectStorage()?.sharing
  const hasHistory = !!projectStorage()?.history
  const historyShown = useDock((s) => isShown(s.root, "history"))
  const exporting = useUi((s) => s.exportOpen)
  // Someone signed out, on a project open to anyone with its link, has no projects to go back to.
  const visitor = !!useEditorAccount()?.visitor

  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface px-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {visitor ? (
          <span className={BRAND}>
            <BrandMark />
          </span>
        ) : (
          <Tooltip label="All projects">
            <button aria-label="All projects" onClick={goHome} className={`${BRAND} rounded-[6px] hover:bg-chrome`}>
              <BrandMark />
            </button>
          </Tooltip>
        )}
        <span className="mx-1 h-4 w-px shrink-0 bg-line" />
        <input
          aria-label="Project name"
          readOnly={viewer}
          className={`h-8 min-w-[6ch] max-w-[260px] truncate rounded-[6px] [field-sizing:content] border border-transparent bg-transparent px-2 font-[600] text-ink outline-none ${viewer ? "" : "hover:border-line focus:border-select focus:bg-surface"}`}
          value={draft}
          onChange={(e) => {
            typed.current = true
            setDraft(e.target.value)
          }}
          onFocus={() => {
            typing.current = true
            typed.current = false
          }}
          onBlur={() => {
            typing.current = false
            const v = draft.trim()
            if (typed.current && v && v !== name) projectApi().commit((p) => ({ ...p, name: v, updatedAt: Date.now() }))
            else setDraft(name)
          }}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        {viewer && !previewing && (
          <Tooltip label="View only" hint={visitor ? (agentBridgeCapability() ? "You can look around, select, run checks and export. Editing is not available on this project." : "You can look around, select, run checks and export. Sign in to do more.") : "You can look around, select, run checks and export. Ask the owner for edit access to change it."}>
            <span className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-chrome-2 px-2 text-[11.5px] font-[600] text-ink-2">
              <Eye size={12} />
              View only
            </span>
          </Tooltip>
        )}
      </div>

      <Segmented<View>
        value={view}
        onChange={(v) => {
          // Taking another view is taking the view back from whoever this tab follows.
          stopFollowing()
          setView(v)
        }}
        options={[
          { value: "schematic", label: "Schematic" },
          { value: "pcb", label: "PCB" },
          { value: "3d", label: "3D" },
        ]}
      />

      {/* Never narrower than what it holds: in a narrow window the project's name gives way, not these, which would slide over the views. */}
      <div className="flex flex-1 items-center justify-end gap-1.5">
        <OfflinePill />
        <Collaborators />
        <ToolsMenu />
        <Tooltip label="Search commands" hint="Every tool, layer, setting and action, by name">
          <button
            aria-label="Search commands"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={() => uiApi().setPaletteOpen(true)}
            className="flex h-8 shrink-0 items-center gap-2 rounded-[var(--radius-ctl)] border border-line bg-chrome/50 pl-2.5 pr-1.5 text-[12.5px] text-ink-3 transition-colors hover:bg-chrome hover:text-ink-2"
          >
            <Search size={14} />
            <span className="hidden pr-3 xl:inline">Search</span>
            <Kbd>⌘K</Kbd>
          </button>
        </Tooltip>
        {BridgeTopBar && <BridgeTopBar />}
        {hasHistory && (
          // A tab of the right panel, with the tools; lit while it shows.
          <IconButton label="Version history" hint="Every saved version, to look at, restore or fork" active={historyShown} onClick={() => uiApi().togglePanel("history")}>
            <History size={17} />
          </IconButton>
        )}
        {/* Relative: the line saying what was exported hangs under this button. */}
        <div className="relative shrink-0">
          <IconButton label="Export" hint="Fabrication files, BOM, schematic PDF, KiCad, Altium, STEP and more" onClick={() => uiApi().setExportOpen(true)}>
            <Download size={17} />
          </IconButton>
          <ExportDialogHost open={exporting} onClose={() => uiApi().setExportOpen(false)} />
        </div>
        <span className="mx-1 h-4 w-px shrink-0 bg-line" />
        <IconButton label="Undo" shortcut="⌘Z" hint={together ? "Undoes your own changes, not other people's" : undefined} disabled={!canUndo || viewer} onClick={() => projectApi().undo()}>
          <Undo2 size={17} />
        </IconButton>
        <IconButton label="Redo" shortcut="⇧⌘Z" disabled={!canRedo || viewer} onClick={() => projectApi().redo()}>
          <Redo2 size={17} />
        </IconButton>
        <span className="mx-1 h-4 w-px bg-line" />
        {canShare && <ShareButton onClick={() => setSharing(true)} />}
        <SettingsMenu
          previews
          onShortcuts={() => uiApi().setShortcutsOpen(true)}
          // The tips are about the schematic, and a viewer can do none of it.
          onTips={
            viewer
              ? undefined
              : () => {
                  uiApi().setView("schematic")
                  tipsApi.start()
                }
          }
        />
        <AccountMenu />
      </div>
      {sharing && <ShareDialog onClose={() => setSharing(false)} />}
      <CommandPalette />
    </header>
  )
}
