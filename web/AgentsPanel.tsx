import { Check, Copy, Link2, LoaderCircle, Unplug, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useProjectStore } from "../src/store/projectStore"
import { useUi } from "../src/store/uiStore"
import { Button, IconButton } from "../src/ui/controls"
import { Tooltip } from "../src/ui/Tooltip"
import {
  AGENT_UI,
  agentPrompt,
  agentBridgeProjectChanged,
  bridgeStatusLabel,
  closeAgents,
  disableAgents,
  enableAgents,
  panelMounted,
  regenerateAgents,
  toggleAgents,
  useAgentBridge,
  type AgentBridgeState,
} from "./agentBridge"

const ago = (at: number): string => {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (seconds < 5) return "just now"
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  return `${hours}h ago`
}

function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      return navigator.clipboard.writeText(text).then(
        () => true,
        () => fallbackCopy(text),
      )
    } catch {
      return Promise.resolve(fallbackCopy(text))
    }
  }
  return Promise.resolve(fallbackCopy(text))
}

function fallbackCopy(text: string): boolean {
  if (typeof document === "undefined") return false
  const area = document.createElement("textarea")
  try {
    area.value = text
    area.setAttribute("readonly", "")
    area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;"
    document.body.appendChild(area)
    area.select()
    return document.execCommand("copy")
  } catch {
    return false
  } finally {
    area.remove()
  }
}

function statusDot(state: AgentBridgeState): string {
  if (state.phase === "error") return "bg-danger"
  if (state.phase === "ended") return "bg-ink-2"
  if (state.phase === "idle") return "bg-ink-3"
  if (state.activity.pendingRequests > 0) return "animate-pulse bg-brand"
  if (state.activity.agentCalls > 0) return "bg-ok"
  return "bg-ink-3"
}

function endedMessage(state: AgentBridgeState): string {
  switch (state.endReason) {
    case "stopped":
      return "Sharing was stopped."
    case "expired":
      return "The link expired."
    case "project-changed":
      return "The project changed, so the old link ended."
    case "pagehide":
      return "The page was left, so the temporary link ended."
    case "revoked":
      return "The link was revoked."
    case "replaced":
      return "The link was replaced by a newer link."
    case "restarted":
      return "The server restarted."
    default:
      return "The link ended."
  }
}

/**
 * The web host's Agents panel: a quiet, human-first control for one persistent link saved on the
 * server. It stays valid across tab close, reload and server restarts until regenerated or revoked;
 * project tools run while an editor tab is open. No model, credits or plan wording.
 */
export function AgentsPanel() {
  const state = useAgentBridge()
  const project = useProjectStore((s) => s.project)
  const viewer = useProjectStore((s) => s.role === "viewer")
  const [feedback, setFeedback] = useState<{ kind: "copied" | "error"; what: "link" | "prompt" } | null>(null)
  const linkRef = useRef<HTMLInputElement>(null)

  useEffect(() => panelMounted(), [])
  useEffect(() => {
    agentBridgeProjectChanged(project?.id ?? null)
  }, [project?.id, project?.name, project?.description])

  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(null), feedback.kind === "error" ? 5000 : 1800)
    return () => clearTimeout(timer)
  }, [feedback])

  const session = state.session
  const active = state.phase === "active" && session
  const status = bridgeStatusLabel(state)
  const copied = feedback?.kind === "copied" ? feedback.what : null
  const readOnly = viewer || session?.readOnly === true
  const prompt = session ? agentPrompt(project?.name ?? null, session.link) : ""
  const lastActivity = Math.max(state.activity.lastAgentCallAt ?? 0, state.activity.lastToolAt ?? 0)

  const copy = async (what: "link" | "prompt", text: string) => {
    if (await copyText(text)) {
      setFeedback({ kind: "copied", what })
      return
    }
    setFeedback({ kind: "error", what })
    const field = linkRef.current
    if (field) {
      field.focus()
      field.select()
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <PanelHeader />
      <div className="scroll-thin min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3.5 py-3 text-[12.5px] leading-[1.55] text-ink-2">
        <div className="flex items-center gap-2">
          <span aria-hidden data-testid="agent-status-dot" className={`size-2 shrink-0 rounded-full ${statusDot(state)}`} />
          <span role="status" className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink">
            {status}
          </span>
        </div>

        {state.phase === "idle" && (
          <div className="mt-3">
            <p className="break-words [overflow-wrap:anywhere]">
              Give an agent a persistent link to Cherry Blossom. The link can list projects, open an existing project or create
              a new blank project live; switching projects keeps it active and only the currently open project is shared.
            </p>
            {viewer && (
              <p className="mt-2 break-words rounded-[8px] border border-line bg-chrome px-2.5 py-2 text-[11.5px] leading-snug text-ink-2">
                <span className="font-medium text-ink">View only:</span> the open project is read-only for you, so the link is
                read-only: it can list projects and run read-only tools, but cannot edit it or open/create another project.
              </p>
            )}
            <Button variant="primary" className="mt-3 w-full justify-center" onClick={enableAgents}>
              {AGENT_UI.enable}
            </Button>
            <p className="mt-2.5 text-[11.5px] leading-snug text-ink-3">
              Saved on the server and valid across tab close, reload and restarts until you regenerate or revoke it. Project tools
              run while an editor tab is open.
            </p>
          </div>
        )}

        {state.phase === "starting" && (
          <div className="mt-3 flex items-center gap-2 text-ink-2">
            <LoaderCircle size={14} className="animate-spin" />
            <span>Creating a persistent link…</span>
          </div>
        )}

        {active && session && (
          <>
            <p className="mt-2 break-words [overflow-wrap:anywhere] text-[12px] text-ink-3">
              {project ? (
                <>
                  The agent follows this editor tab and acts on whichever project is open;{" "}
                  <span className="break-words font-medium text-ink-2 [overflow-wrap:anywhere]">{project.name}</span> is open now.
                  It can list, open or create projects live in this tab, and switching projects keeps it active.
                </>
              ) : (
                "No project is open right now; the link follows this editor tab and the agent can list projects, open an existing one or create a new blank project live."
              )}
            </p>
            {readOnly && (
              <p className="mt-2 break-words rounded-[8px] border border-line bg-chrome px-2.5 py-2 text-[11.5px] leading-snug text-ink-2">
                <span className="font-medium text-ink">View only:</span> this link can list projects and run read-only tools; it
                cannot edit it or open/create another project.
              </p>
            )}
            <div className="mt-3">
              <label htmlFor="agent-bridge-link" className="block text-[11.5px] text-ink-3">
                {AGENT_UI.linkLabel}
              </label>
              <div className="mt-1 flex items-center gap-1.5">
                <input
                  ref={linkRef}
                  id="agent-bridge-link"
                  readOnly
                  autoComplete="off"
                  spellCheck={false}
                  value={session.link}
                  onFocus={(e) => e.currentTarget.select()}
                  aria-label={AGENT_UI.linkAria}
                  aria-describedby="agent-copy-status"
                  className="field mono h-8 min-w-0 flex-1 px-2 text-[11px] text-ink"
                />
                <Button variant="plain" className="shrink-0 px-2.5" onClick={() => void copy("link", session.link)}>
                  {copied === "link" ? <Check size={13} /> : <Copy size={13} />}
                  {copied === "link" ? AGENT_UI.copied : AGENT_UI.copyLink}
                </Button>
              </div>
              <Button variant="plain" className="mt-1.5 w-full justify-center" onClick={() => void copy("prompt", prompt)}>
                {copied === "prompt" ? <Check size={13} /> : <Copy size={13} />}
                {copied === "prompt" ? AGENT_UI.copied : AGENT_UI.copyPrompt}
              </Button>
              <details className="mt-1.5 rounded-[8px] border border-line bg-chrome/60 px-2.5 py-2 text-[11.5px] leading-snug text-ink-2">
                <summary className="cursor-pointer select-none font-medium text-ink-2">{AGENT_UI.promptPreview}</summary>
                <pre className="mt-1.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-sans text-[11.5px] leading-snug text-ink-2">{prompt}</pre>
              </details>
              <p
                id="agent-copy-status"
                role="status"
                aria-live="polite"
                className={`mt-1.5 min-h-[1.1rem] break-words text-[11.5px] leading-snug ${feedback?.kind === "error" ? "text-danger" : "text-ink-3"}`}
              >
                {feedback?.kind === "error"
                  ? feedback.what === "link"
                    ? "Couldn't copy. Select the link and copy it."
                    : "Couldn't copy the prompt. Select the link and copy it instead."
                  : feedback?.kind === "copied"
                    ? feedback.what === "link"
                      ? "Link copied."
                      : "Prompt copied."
                    : ""}
              </p>
            </div>
            <div className="mt-3 border-t border-line pt-2.5 text-[11.5px] leading-snug text-ink-3">
              <p>
                {state.requestsHandled === 0 ? "No agent requests yet" : `${state.requestsHandled} request${state.requestsHandled === 1 ? "" : "s"} handled`}
                {lastActivity > 0 && ` · Last activity ${ago(lastActivity)}`}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={disableAgents}
                  className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-ctl)] border border-line px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-chrome hover:text-ink"
                >
                  <Unplug size={13} />
                  {AGENT_UI.stop}
                </button>
                <button
                  type="button"
                  onClick={regenerateAgents}
                  className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-ctl)] border border-line px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:bg-chrome hover:text-ink"
                >
                  <Link2 size={13} />
                  {AGENT_UI.regenerate}
                </button>
              </div>
            </div>
            <p className="mt-2.5 text-[11px] leading-snug text-ink-3">
              Stays valid when you close this popover, close or reload the tab, and across server restarts. It ends only when
              you revoke or regenerate it; project tools run while an editor tab is open.
            </p>
          </>
        )}

        {state.phase === "ended" && (
          <div className="mt-3">
            <p className="text-ink-2">{endedMessage(state)}</p>
            <Button variant="plain" className="mt-2.5 w-full justify-center" onClick={enableAgents}>
              {AGENT_UI.enable}
            </Button>
            <p className="mt-2.5 break-words [overflow-wrap:anywhere] text-[11.5px] leading-snug text-ink-3">
              A new persistent link will work across projects in this editor tab
              {project ? (
                <>
                  ;{" "}
                  <span className="break-words font-medium text-ink-2 [overflow-wrap:anywhere]">{project.name}</span> is open now.
                </>
              ) : (
                "."
              )}
              {viewer ? " It will be view only." : ""}
            </p>
          </div>
        )}

        {state.phase === "error" && (
          <div className="mt-3">
            <p role="alert" className="break-words [overflow-wrap:anywhere] text-danger">
              {state.error ?? "The link couldn't be created."}
            </p>
            {state.errorDetail && (
              <p className="mt-1 break-words [overflow-wrap:anywhere] text-[11px] leading-snug text-ink-3">{state.errorDetail}</p>
            )}
            <Button variant="plain" className="mt-2.5 w-full justify-center" onClick={enableAgents}>
              {AGENT_UI.enable}
            </Button>
            <Button variant="plain" className="mt-1.5 w-full justify-center" onClick={regenerateAgents}>
              {AGENT_UI.regenerate}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

function PanelHeader() {
  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line pl-3.5 pr-1.5">
      <h2 className="min-w-0 flex-1 truncate text-[13px] font-[650] text-ink">{AGENT_UI.panel}</h2>
      <IconButton label={AGENT_UI.close} shortcut="⌃L" onClick={closeAgents}>
        <X size={14} />
      </IconButton>
    </header>
  )
}

/** The top bar's Agents control and its anchored popover, shown only on the web host's agent bridge. */
export function AgentsTopBar() {
  const state = useAgentBridge()
  const open = useUi((s) => s.agentsOpen)
  const active = state.phase === "active" && !!state.session
  const starting = state.phase === "starting"
  const busy = active || starting
  return (
    <div className="relative shrink-0">
      <Tooltip
        label={active ? `${AGENT_UI.panel}, ${AGENT_UI.sharing.toLowerCase()}` : AGENT_UI.panel}
        hint={active ? "A persistent link is active; it stays valid until revoked" : AGENT_UI.hint}
        shortcut="⌃L"
      >
        <button
          type="button"
          aria-label={active ? `${AGENT_UI.panel}, ${AGENT_UI.sharing.toLowerCase()}` : AGENT_UI.panel}
          aria-pressed={open}
          aria-expanded={open}
          aria-controls="agents-topbar-panel"
          data-tip="agents"
          data-sharing={active || undefined}
          onClick={() => toggleAgents()}
          className={`flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-ctl)] border px-2 text-[12.5px] transition-colors ${open || busy ? "border-line bg-surface text-ink shadow-chip" : "border-line bg-chrome/50 text-ink-2 hover:bg-chrome hover:text-ink"}`}
        >
          <Link2 size={14} className={active ? "text-brand" : "text-ink-2"} />
          <span className="font-medium">{AGENT_UI.panel}</span>
          {active && <span className="hidden text-[11.5px] text-ink-3 xl:inline">{AGENT_UI.sharing}</span>}
          {busy && (
            <span
              aria-hidden
              data-testid="agent-topbar-state"
              className={`size-2 shrink-0 rounded-full ${active ? statusDot(state) : "animate-pulse bg-brand"}`}
            />
          )}
        </button>
      </Tooltip>
      {open && (
        <div
          id="agents-topbar-panel"
          role="dialog"
          aria-label={AGENT_UI.panel}
          data-agent-panel
          className="absolute right-0 top-[calc(100%+6px)] z-50 flex max-h-[min(440px,70vh)] w-[360px] max-w-[calc(100vw-16px)] animate-pop-in flex-col overflow-hidden rounded-[10px] border border-line bg-surface shadow-menu"
        >
          <AgentsPanel />
        </div>
      )}
    </div>
  )
}
