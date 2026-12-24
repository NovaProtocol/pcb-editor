import { Check, Download, Keyboard, LayoutPanelLeft, Lightbulb, Loader2, MessageSquareText, Monitor, Moon, RefreshCw, RotateCw, Settings, Sun, SunMoon, TriangleAlert } from "lucide-react"
import { useRef, useState, type ReactNode } from "react"
import { useAppUpdates, type AppUpdates } from "../store/appUpdates"
import { useTheme, type ThemePref } from "../store/themeStore"
import { uiApi, useWorkstation } from "../store/uiStore"
import { IconButton, Kbd, useDismiss } from "../ui/controls"
import { Tooltip } from "../ui/Tooltip"
import { useFeedbackForm } from "./FeedbackForm"

const THEMES: { pref: ThemePref; name: string; icon: ReactNode }[] = [
  { pref: "system", name: "System", icon: <Monitor size={14} /> },
  { pref: "light", name: "Light", icon: <Sun size={14} /> },
  { pref: "dark", name: "Dark", icon: <Moon size={14} /> },
]

const ROW = "flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13px] text-ink hover:bg-chrome"

/**
 * The gear at the top bar's right: the theme (System, Light or Dark), the editor's previews (in the editor, which passes
 * `previews`), Keyboard shortcuts and Show tips (in the editor, which passes `onShortcuts` and `onTips`) and Send feedback (where the host
 * takes it), whose form opens under the gear. In an installed app (the host's `updates`), the version and Check for updates last, and once an
 * update is found, a pill beside the gear: Restart to update, or Update available where the app can't install it itself.
 */
export function SettingsMenu({ onShortcuts, onTips, previews = false }: { onShortcuts?: () => void; onTips?: () => void; previews?: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref, open, () => setOpen(false))
  const pref = useTheme((s) => s.pref)
  const setPref = useTheme((s) => s.setPref)
  const feedback = useFeedbackForm(ref)
  const updates = useAppUpdates()
  return (
    <div ref={ref} className="relative flex items-center gap-1.5">
      {updates && <UpdatePill updates={updates} />}
      <IconButton label="Settings" aria-haspopup="menu" aria-expanded={open} className={open ? "bg-chrome-2 text-ink" : ""} onClick={() => setOpen(!open)}>
        <Settings size={17} />
      </IconButton>
      {open && (
        <div role="menu" aria-label="Settings" className="absolute right-0 top-10 z-30 w-[200px] origin-top-right animate-pop-in rounded-[10px] border border-line bg-surface p-1 shadow-menu">
          {/* One line: the three choices side by side, so a click shows the change while the menu stays open. */}
          <div role="group" aria-label="Theme" className="flex h-9 items-center justify-between gap-2 pl-2.5 pr-1">
            <span aria-hidden className="flex items-center gap-2.5 text-[13px] text-ink">
              <span className="text-ink-2">
                <SunMoon size={15} />
              </span>
              Theme
            </span>
            <div className="inline-flex rounded-[8px] bg-chrome-2 p-0.5">
              {THEMES.map((t) => (
                <Tooltip key={t.pref} label={t.name}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-label={t.name}
                    aria-checked={pref === t.pref}
                    onClick={() => setPref(t.pref)}
                    className={`flex h-6 w-7 items-center justify-center rounded-[6px] transition-colors ${pref === t.pref ? "bg-raised text-ink shadow-chip" : "text-ink-2 hover:text-ink"}`}
                  >
                    {t.icon}
                  </button>
                </Tooltip>
              ))}
            </div>
          </div>
          {previews && <PreviewRows onPicked={() => setOpen(false)} />}
          {(onShortcuts || onTips || feedback.available) && <div role="separator" className="mx-1 my-1 h-px bg-line" />}
          {onShortcuts && (
            <button
              type="button"
              role="menuitem"
              aria-keyshortcuts="?"
              onClick={() => {
                setOpen(false)
                onShortcuts()
              }}
              className={ROW}
            >
              <span className="text-ink-2">
                <Keyboard size={15} />
              </span>
              <span className="flex-1">Keyboard shortcuts</span>
              <span aria-hidden className="flex">
                <Kbd>?</Kbd>
              </span>
            </button>
          )}
          {onTips && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                onTips()
              }}
              className={ROW}
            >
              <span className="text-ink-2">
                <Lightbulb size={15} />
              </span>
              <span className="flex-1">Show tips</span>
            </button>
          )}
          {feedback.available && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                feedback.show()
              }}
              className={ROW}
            >
              <span className="text-ink-2">
                <MessageSquareText size={15} />
              </span>
              <span className="flex-1">Send feedback</span>
            </button>
          )}
          {updates && (
            <>
              <div role="separator" className="mx-1 my-1 h-px bg-line" />
              <UpdateRow updates={updates} onPicked={() => setOpen(false)} />
            </>
          )}
        </div>
      )}
      {feedback.form}
    </div>
  )
}

/**
 * The editor's layouts: the workstation layout, as "New layout", on by default, and the classic layout when it is turned off. Turned on or
 * off, the layout changes at once (the menu closes with the top bar it was in) and stays so in this app.
 */
function PreviewRows({ onPicked }: { onPicked: () => void }) {
  const on = useWorkstation()
  return (
    <>
      <div role="separator" className="mx-1 my-1 h-px bg-line" />
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={on}
        aria-label="New layout"
        title={on ? "Back to the classic layout" : "Menus, panels docked beside the canvas, a Project navigator, a checks drawer and a status bar"}
        onClick={() => {
          uiApi().setWorkstation(!on)
          onPicked()
        }}
        className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-ink hover:bg-chrome"
      >
        <span className="text-ink-2">
          <LayoutPanelLeft size={15} />
        </span>
        <span className="min-w-0 flex-1 text-[13px] leading-5">New layout</span>
        {/* Drawn as the Inspector's switches are; the row is the control. */}
        <span aria-hidden className={`relative inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full transition-colors ${on ? "bg-select" : "bg-chrome-2 shadow-[inset_0_0_0_1px_var(--color-line)]"}`}>
          <span className={`absolute h-[14px] w-[14px] rounded-full bg-white shadow-chip transition-transform ${on ? "translate-x-[14px]" : "translate-x-[2px]"}`} />
        </span>
      </button>
    </>
  )
}

/**
 * The menu's last row: what the app's updates are doing, and the one thing to do next. A check keeps the menu open, to
 * show how it went; a restart or a download closes it.
 */
function UpdateRow({ updates, onPicked }: { updates: AppUpdates; onPicked: () => void }) {
  const { status, version } = updates
  const running = `Version ${version}`
  const row = (icon: ReactNode, label: string, detail: string, act?: () => void, strong = false) => (
    <button
      type="button"
      role="menuitem"
      aria-disabled={!act}
      onClick={act}
      className={`flex w-full items-start gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left ${act ? (strong ? "bg-ink text-surface hover:bg-ink/85" : "text-ink hover:bg-chrome") : "cursor-default text-ink"}`}
    >
      <span className={`mt-px ${strong ? "" : "text-ink-2"}`}>{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[13px] leading-5">{label}</span>
        <span className={`text-[11.5px] leading-4 ${strong ? "text-surface/75" : "text-ink-2"}`}>{detail}</span>
      </span>
    </button>
  )
  const spin = <Loader2 size={15} className="animate-spin" />
  switch (status.kind) {
    case "off":
      return row(<RefreshCw size={15} />, running, status.note)
    case "checking":
      return row(spin, "Checking for updates…", running)
    case "current":
      return row(<Check size={15} />, "Up to date", `${running}. Check again`, updates.check)
    case "failed":
      return row(<TriangleAlert size={15} />, "Check for updates", status.message, updates.check)
    case "downloading":
      // At 100% a Mac still checks the download's signature before it can install it.
      return row(
        spin,
        status.percent === null ? "Downloading update…" : status.percent >= 100 ? "Preparing update…" : `Downloading update… ${Math.floor(status.percent)}%`,
        `Version ${status.version}`,
      )
    case "ready":
      return row(
        <RotateCw size={15} />,
        "Restart to update",
        `Version ${status.version} is ready`,
        () => {
          onPicked()
          updates.restart()
        },
        true,
      )
    case "restarting":
      return row(spin, "Restarting to update…", `Version ${status.version} opens by itself`)
    case "available":
      return row(<Download size={15} />, "Download update", `Version ${status.version} is out`, () => {
        onPicked()
        updates.download()
      })
    default:
      return row(<RefreshCw size={15} />, "Check for updates", running, updates.check)
  }
}

/** Beside the gear once an update is found, as it would otherwise wait unseen until the app quits. */
function UpdatePill({ updates }: { updates: AppUpdates }) {
  const { status } = updates
  // The window stays a moment while the work is saved: the click is answered at once.
  if (status.kind === "restarting")
    return (
      <span role="status" className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-chrome-2 px-2.5 text-[12px] font-medium text-ink-2">
        <Loader2 size={13} className="animate-spin" />
        Restarting…
      </span>
    )
  if (status.kind !== "ready" && status.kind !== "available") return null
  const ready = status.kind === "ready"
  return (
    <Tooltip
      label={ready ? `Cherry Blossom ${status.version} is downloaded` : `Cherry Blossom ${status.version} is out`}
      hint={ready ? "Restarts to install it; your work is saved first" : "Download it to install it in place of this one"}
    >
      <button
        type="button"
        onClick={ready ? updates.restart : updates.download}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-ink px-2.5 text-[12px] font-medium text-surface transition-colors hover:bg-ink/85"
      >
        {ready ? <RotateCw size={13} /> : <Download size={13} />}
        {ready ? "Restart to update" : "Update available"}
      </button>
    </Tooltip>
  )
}
