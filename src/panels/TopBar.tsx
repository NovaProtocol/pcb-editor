import { Eye, History, PanelBottom, PanelLeft, PanelRight, Redo2, Search, Undo2 } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { goHome } from "../App"
import { preloadBoard3D } from "../editor/three/View3D"
import { useEditorAccount } from "../store/account"
import { isShown, useDock } from "../store/dock"
import { stopFollowing, usePresence } from "../store/presence"
import { tipsApi } from "../store/tips"
import { agentBridgeCapability } from "../store/agentBridge"
import { projectApi, projectStorage, useProjectStore } from "../store/projectStore"
import { uiApi, useUi, type LeftPanel, type View } from "../store/uiStore"
import { IconButton, Kbd, TOP_BAR_BUTTON } from "../ui/controls"
import { Tooltip } from "../ui/Tooltip"
import { AccountMenu } from "./AccountMenu"
import { Collaborators, OfflinePill } from "./Collaborators"
import { CommandPalette } from "./CommandPalette"
import { ExportDialogHost } from "./ExportDialog"
import { SettingsMenu } from "./SettingsMenu"
import { ShareButton, ShareDialog } from "./ShareDialog"
import { MenuBar } from "./MenuBar"

/**
 * The way to have the board made: the Fabrication tab of the right panel, at its order. Never closes it: who presses Order wants to order. Shaped
 * as Share beside it, without its colour, which is the bar's one accent: white, its word dark, in both themes.
 */
function OrderButton() {
  return (
    <Tooltip label="Order" hint="Have the board made: what is left to check, the fabs' prices, and every file to download">
      <button onClick={() => uiApi().showOrder()} className={`${TOP_BAR_BUTTON} border border-black/10 bg-white text-[#1f1c18] transition-[filter] hover:brightness-95`}>
        Order
      </button>
    </Tooltip>
  )
}

/** The logo at the top bar's left end, where a click leads back to every project. The name beside it on a wide window. */
const BRAND = "flex h-8 shrink-0 items-center gap-1.5 px-1.5 text-[14px] font-[750] tracking-[-0.01em] text-ink"

function BrandMark() {
  return (
    <>
      <img src="/logo.svg" alt="" className="size-5" />
      <span className="hidden 2xl:inline">Cherry Blossom</span>
    </>
  )
}

/** What the left column showed when its switch put it away, so the switch brings that back: Sakura, or the panel the rail had there. */
let leftBefore: { copilot: boolean; panel: LeftPanel | null } = { copilot: false, panel: "project" }

/**
 * The three buttons that show or hide the side panels and the checks drawer, as a workstation's layout switches: the left column (the Project
 * panel, the parts library or Sakura), the checks under the canvas, and the right panel. Each is lit while what it shows is.
 */
function LayoutSwitches() {
  const leftShown = useUi((s) => s.copilotOpen || !!s.leftPanel)
  const checks = useUi((s) => s.checksOpen)
  const rightOpen = useUi((s) => s.rightOpen)
  const layout = useDock((s) => s.layout)
  const right = rightOpen && !!layout
  return (
    <div role="group" aria-label="Layout" className="flex shrink-0 items-center">
      <LayoutSwitch
        label={leftShown ? "Hide the left panel" : "Show the left panel"}
        hint={agentBridgeCapability() ? "The Project navigator or the parts library" : "The Project navigator, the parts library or Sakura"}
        on={leftShown}
        onClick={() => {
          const ui = uiApi()
          if (ui.copilotOpen || ui.leftPanel) {
            leftBefore = { copilot: ui.copilotOpen, panel: ui.leftPanel }
            ui.setCopilotOpen(false)
            ui.setLeftPanel(null)
          } else if (leftBefore.copilot) {
            ui.setLeftPanel(leftBefore.panel)
            ui.setCopilotOpen(true)
          } else ui.setLeftPanel(leftBefore.panel ?? "project")
        }}
      >
        <PanelLeft size={16} />
      </LayoutSwitch>
      <LayoutSwitch label={checks ? "Hide the checks" : "Show the checks"} hint="Errors, warnings and what is left to route" on={checks} onClick={() => uiApi().togglePanel("checks")}>
        <PanelBottom size={16} />
      </LayoutSwitch>
      <LayoutSwitch label={right ? "Hide the right panel" : "Show the right panel"} hint="Properties and Nets; Layers on the PCB" on={right} onClick={() => uiApi().setRightOpen(!right)}>
        <PanelRight size={16} />
      </LayoutSwitch>
    </div>
  )
}

/** One of the layout switches: a quiet icon, inked while what it shows is, never the filled look a tool takes. */
function LayoutSwitch({ label, hint, on, onClick, children }: { label: string; hint: string; on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip label={label} hint={hint}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={on}
        onClick={onClick}
        className={`inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-ctl)] transition-colors hover:bg-chrome-2 ${on ? "text-ink" : "text-ink-3 hover:text-ink-2"}`}
      >
        {children}
      </button>
    </Tooltip>
  )
}

/**
 * How far the top bar's left end folds to stay clear of the views: 0 not at all, 1 the menus into one button, 2 the project's name away too
 * (the Properties tab has it). A step when what it holds runs past its room, the project's name at its narrowest; a step back once the room
 * it needed then is back. Measured, not a window width, as the room turns on the right end too (Share, the people on the project).
 */
function useFold(left: RefObject<HTMLElement | null>) {
  const [fold, setFold] = useState(0)
  // The room each fold needed when it ran out.
  const need = useRef<number[]>([])
  const fit = useRef(() => {})
  fit.current = () => {
    const el = left.current
    if (!el) return
    if (fold < 2 && el.scrollWidth > el.clientWidth + 1) {
      need.current[fold] = el.scrollWidth
      setFold(fold + 1)
    } else if (fold > 0 && el.clientWidth >= need.current[fold - 1]) setFold(fold - 1)
  }
  // After every render too: the pill a viewer gets, or a renamed project, changes what the left end holds.
  useLayoutEffect(() => fit.current())
  useLayoutEffect(() => {
    const el = left.current
    if (!el || typeof ResizeObserver === "undefined") return
    const watch = new ResizeObserver(() => fit.current())
    watch.observe(el)
    return () => watch.disconnect()
  }, [left])
  return fold
}

export function TopBar() {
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
  const historyTab = useDock((s) => isShown(s.layout, "history"))
  // Lit while the right panel shows it: hidden, its tabs are kept but nothing of them is on screen.
  const historyShown = useUi((s) => s.rightOpen) && historyTab
  const exporting = useUi((s) => s.exportOpen)
  // Someone signed out, on a project open to anyone with its link, has no projects to go back to.
  const visitor = !!useEditorAccount()?.visitor
  const leftEnd = useRef<HTMLDivElement>(null)
  const fold = useFold(leftEnd)

  const onTips = viewer
    ? undefined
    : () => {
        // The tips are about the schematic, and a viewer can do none of it.
        uiApi().setView("schematic")
        tipsApi.start()
      }

  return (
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-1.5">
      <div ref={leftEnd} className="flex min-w-0 flex-1 items-center gap-1">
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
        <MenuBar folded={fold > 0} host={{ onShare: canShare ? () => setSharing(true) : undefined, onTips, visitor }} />
        <span className={`mx-1 h-4 w-px shrink-0 bg-line ${fold > 1 ? "hidden" : ""}`} />
        <input
          aria-label="Project name"
          readOnly={viewer}
          className={`h-7 min-w-[6ch] max-w-[240px] truncate rounded-[6px] [field-sizing:content] border border-transparent bg-transparent px-2 text-[13px] font-[600] text-ink outline-none ${fold > 1 ? "hidden" : ""} ${viewer ? "" : "hover:border-line focus:border-select focus:bg-surface"}`}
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
              <span className="hidden sm:inline">View only</span>
            </span>
          </Tooltip>
        )}
      </div>

      <ViewTabs
        value={view}
        onChange={(v) => {
          // Taking another view is taking the view back from whoever this tab follows.
          stopFollowing()
          setView(v)
        }}
      />

      {/* Never narrower than what it holds: in a narrow window the project's name gives way, not these, which would slide over the views. */}
      <div className="flex flex-1 items-center justify-end gap-1">
        <OfflinePill />
        <Collaborators />
        <Tooltip label="Search commands" hint="Every tool, layer, setting and action, by name">
          <button
            aria-label="Search commands"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={() => uiApi().setPaletteOpen(true)}
            className="flex h-7 shrink-0 items-center gap-2 rounded-[var(--radius-ctl)] border border-line bg-chrome/50 px-2 text-[12.5px] text-ink-3 transition-colors hover:bg-chrome hover:text-ink-2 sm:pl-2.5 sm:pr-1"
          >
            <Search size={14} />
            <span className="hidden pr-3 xl:inline">Search</span>
            {/* A phone has no keys to press it with. */}
            <span className="hidden sm:contents">
              <Kbd>⌘K</Kbd>
            </span>
          </button>
        </Tooltip>
        {BridgeTopBar && <BridgeTopBar />}
        {/* Below a tablet's width these wait in the menus: View for the panels, File for the history and the exports, Edit for undo. */}
        <div className="hidden md:contents">
          <span className="mx-1 h-4 w-px shrink-0 bg-line" />
          <LayoutSwitches />
          {hasHistory && (
            <>
              <span className="mx-1 h-4 w-px shrink-0 bg-line" />
              {/* A tab of the right panel, with the tools; lit while it shows. */}
              <IconButton label="Version history" hint="Every saved version, to look at, restore or fork" active={historyShown} onClick={() => uiApi().togglePanel("history")}>
                <History size={17} />
              </IconButton>
            </>
          )}
        </div>
        <div className="hidden md:contents">
          <span className="mx-1 h-4 w-px shrink-0 bg-line" />
          <IconButton label="Undo" shortcut="⌘Z" hint={together ? "Undoes your own changes, not other people's" : undefined} disabled={!canUndo || viewer} onClick={() => projectApi().undo()}>
            <Undo2 size={17} />
          </IconButton>
          <IconButton label="Redo" shortcut="⇧⌘Z" disabled={!canRedo || viewer} onClick={() => projectApi().redo()}>
            <Redo2 size={17} />
          </IconButton>
          <span className="mx-1 h-4 w-px bg-line" />
        </div>
        {/* Relative: the line saying what was exported hangs under this button. Drawn on a phone too, for File > Export's dialog. */}
        <div className="relative shrink-0">
          <span className="hidden md:contents">
            <OrderButton />
          </span>
          <ExportDialogHost open={exporting} onClose={() => uiApi().setExportOpen(false)} />
        </div>
        {/* On a phone, File > Share. */}
        {canShare && (
          <div className="hidden sm:contents">
            <ShareButton onClick={() => setSharing(true)} />
          </div>
        )}
        <SettingsMenu previews onShortcuts={() => uiApi().setShortcutsOpen(true)} onTips={onTips} />
        <AccountMenu />
      </div>
      {sharing && <ShareDialog onClose={() => setSharing(false)} />}
      <CommandPalette />
    </header>
  )
}

const VIEWS: [View, string][] = [
  ["schematic", "Schematic"],
  ["pcb", "PCB"],
  ["3d", "3D"],
]

/**
 * The views in a glass capsule in the middle of the top bar (`.glass-track`, `.glass-thumb` in index.css): a clear pill sits on the one shown
 * and slides to the next. The words keep one weight, so none of them moves as the pill does. With the room for it they are one width too:
 * the pill then only moves, never resizes, which the browser goes on drawing smoothly while the page is busy with the next canvas.
 */
function ViewTabs({ value, onChange }: { value: View; onChange: (v: View) => void }) {
  const track = useRef<HTMLDivElement>(null)
  // Where the shown view's word is. Measured before the first paint, so the pill starts in place.
  const [pill, setPill] = useState<{ x: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const el = track.current
    if (!el) return
    const measure = () => {
      const tab = el.querySelector<HTMLElement>('[aria-selected="true"]')
      if (tab) setPill({ x: tab.offsetLeft, width: tab.offsetWidth })
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    // The words change width once the font is in, and at a phone's width.
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [value])
  return (
    <div ref={track} role="tablist" aria-label="Views" className="glass-track relative isolate flex h-[30px] shrink-0 items-stretch rounded-full p-[2px]">
      {pill && <span aria-hidden data-view-pill className="glass-thumb absolute inset-y-[2px] left-0 -z-10 rounded-full will-change-transform" style={{ width: pill.width, transform: `translateX(${pill.x}px)` }} />}
      {VIEWS.map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="tab"
          aria-selected={v === value}
          onClick={() => onChange(v)}
          onPointerEnter={v === "3d" ? preloadBoard3D : undefined}
          onFocus={v === "3d" ? preloadBoard3D : undefined}
          className={`whitespace-nowrap rounded-full px-2.5 text-[12.5px] font-[550] sm:px-3.5 lg:w-[84px] lg:px-0 ${v === value ? "text-ink" : "text-ink-2 hover:text-ink"}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
