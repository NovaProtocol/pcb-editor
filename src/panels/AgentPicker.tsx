import { Bot, Brain, Check, ChevronDown, Copy, Plus, Rabbit, RefreshCw, Search, ShieldOff, ShieldQuestionMark, Sparkles, X, type LucideIcon } from "lucide-react"
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { AGENT_ACCESS, agentChoice, agentModelKey, agentSource, DEFAULT_AGENT_ACCESS, SAKURA_AGENT, type AgentAccess, type AgentChoice, type AgentInfo, type AgentModel } from "../ai/agents"
import { agentBridgeCapability } from "../store/agentBridge"
import { useCopilot } from "../store/copilotStore"
import { useProjectStore } from "../store/projectStore"
import { useUi } from "../store/uiStore"
import { useDismiss } from "../ui/controls"
import { onMenuKeyDown } from "../ui/menuKeys"
import { Tooltip } from "../ui/Tooltip"
import { ClaudeLogo, CursorLogo, OpenAiLogo } from "./assistantLogos"

// Who answers in Sakura's panel, where the host runs agents of the user's own (the desktop app), as
// T3 Code and Conductor pick them: the agents found on the computer down the side, the picked one's
// models beside them (every model it lists, searched, grouped by maker and age, and any other it
// takes by name), and Sakura on Cherry Blossom's managed AI. Beside it, what is set on the model
// (its reasoning effort and fast mode, where it has them), and how freely the agent works
// (`AgentAccess`), as Codex and Claude Code pick their permission modes.

/** An agent's mark: its maker's, where the editor has it. */
export function AgentLogo({ id }: { id: string }): ReactNode {
  if (id.startsWith("claude")) return <ClaudeLogo />
  if (id.startsWith("codex")) return <OpenAiLogo />
  if (id.startsWith("cursor")) return <CursorLogo />
  if (id === SAKURA_AGENT) return <Sparkles size={13} className="shrink-0 text-brand" aria-hidden />
  return <Bot size={13} className="shrink-0 text-ink-2" aria-hidden />
}

const STATUS: Record<AgentInfo["status"], string> = { ready: "Ready", missing: "Not installed", signed_out: "Not signed in", error: "Not working" }

/** At most this many models typed in are kept per agent. */
const CUSTOM_KEPT = 12
const NONE: string[] = []

/** What the picker's button says the agent runs: the model, or the agent where it runs its own default. */
function choiceLabel(agent: AgentInfo, choice: AgentChoice): string {
  if (choice.custom) return choice.custom
  if (!choice.model || choice.model.name === "Default" || agent.status !== "ready") return agent.name
  return choice.model.name
}

export function AgentPicker({ agents, current, disabled }: { agents: AgentInfo[]; current: AgentInfo | null; disabled: boolean }) {
  const settings = useUi((s) => s.settings)
  const choice = current ? agentChoice(current, settings) : null
  if (agentBridgeCapability()) return null
  return (
    <>
      {current?.status === "ready" && choice ? <AccessMenu agent={current} access={choice.access} disabled={disabled} /> : null}
      <ModelMenu agents={agents} current={current} choice={choice} disabled={disabled} />
      {current?.status === "ready" && choice?.model && (choice.model.efforts?.length || choice.model.fast) ? (
        <TraitsMenu agent={current} model={choice.model} choice={choice} disabled={disabled} />
      ) : null}
    </>
  )
}

/** A row of the model list: a heading, a model, or a name typed in to use as one. */
type Row = { kind: "heading"; label: string } | { kind: "model"; model: AgentModel; custom?: boolean } | { kind: "use"; name: string }

const matches = (words: string[], ...fields: (string | undefined)[]) => {
  const hay = fields.filter(Boolean).join(" ").toLowerCase()
  return words.every((w) => hay.includes(w))
}

/**
 * The row that picks an agent which lists no models (yet: an Agent Client Protocol agent names them only in a session),
 * to run the model its own settings set. Picked, the request names no model (`agentChoice`).
 */
const OWN_DEFAULT = "default"
const ownDefault = (agent: AgentInfo): AgentModel => ({ id: OWN_DEFAULT, name: "Default", description: `As set in ${agent.name}` })

/** The agent's models as the list shows them for a search: current ones (by maker, where it has several), older ones, then the user's own. */
function modelRows(agent: AgentInfo, custom: string[], query: string): Row[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const listed = agent.models.length ? agent.models : [ownDefault(agent)]
  const found = listed.filter((m) => matches(words, m.name, m.id, m.description, m.group))
  const rows: Row[] = []
  const grouped = found.some((m) => m.group)
  // Models whose name is what was typed before those that only say it ("Opus 5.5" before Default, "Opus 5.5 · ...").
  if (words.length && !grouped) found.sort((a, b) => Number(!matches(words, a.name, a.id)) - Number(!matches(words, b.name, b.id)))
  const current = found.filter((m) => !m.legacy)
  let heading: string | undefined
  for (const model of current) {
    if (grouped && model.group !== heading) {
      heading = model.group
      if (heading) rows.push({ kind: "heading", label: heading })
    }
    rows.push({ kind: "model", model })
  }
  const older = found.filter((m) => m.legacy)
  if (older.length) rows.push({ kind: "heading", label: "Older models" }, ...older.map((model): Row => ({ kind: "model", model })))
  const own = agent.customModels ? custom.filter((name) => matches(words, name) && !agent.models.some((m) => m.id === name)) : []
  if (own.length) rows.push({ kind: "heading", label: "Your models" }, ...own.map((name): Row => ({ kind: "model", model: { id: name, name }, custom: true })))
  const typed = query.trim()
  if (agent.customModels && typed && !listed.some((m) => m.id === typed) && !own.includes(typed)) rows.push({ kind: "use", name: typed })
  return rows
}

function ModelMenu({ agents, current, choice, disabled }: { agents: AgentInfo[]; current: AgentInfo | null; choice: AgentChoice | null; disabled: boolean }) {
  const settings = useUi((s) => s.settings)
  const [open, setOpen] = useState(false)
  /** The agent whose models are shown: the one picked, until another is looked at. */
  const [shown, setShown] = useState<string>(SAKURA_AGENT)
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const sidebar = useRef<HTMLDivElement>(null)
  const id = useId()
  useDismiss(ref, open, () => setOpen(false))

  const agent = agents.find((a) => a.id === shown) ?? null
  const custom = (agent && settings.agentCustomModels[agent.id]) || NONE
  const rows = useMemo(() => (agent?.status === "ready" ? modelRows(agent, custom, query) : []), [agent, custom, query])
  const picks = rows.flatMap((r, i) => (r.kind === "heading" ? [] : [i]))
  const own = agent && agent.id === current?.id ? choice : agent ? agentChoice(agent, settings) : null
  // An agent that lists no models runs its own default when it is the one in use.
  const pickedId = own?.custom ?? own?.model?.id ?? (agent && !agent.models.length && agent.id === current?.id ? OWN_DEFAULT : undefined)

  useEffect(() => {
    if (!open) return
    setShown(current?.id ?? SAKURA_AGENT)
    setQuery("")
    // Installed or signed in since the panel last looked.
    if (agents.some((a) => a.status !== "ready")) agentSource()?.refresh()
  }, [open])
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  // A new list starts on the model picked in it, else its first.
  useEffect(() => {
    if (!open) return
    const at = query ? -1 : rows.findIndex((r) => r.kind === "model" && r.model.id === pickedId)
    setActive(at >= 0 ? at : (picks[0] ?? 0))
  }, [open, shown, query, rows.length])
  useEffect(() => {
    if (!open) return
    document.getElementById(`${id}-row-${active}`)?.scrollIntoView({ block: "nearest" })
  }, [open, active, id])
  useEffect(() => {
    if (open && agent?.status === "ready") search.current?.focus()
  }, [open, shown])

  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  const update = useUi.getState().updateSettings
  // Sakura's chats and the agents' are kept apart: picking the other side shows a new chat.
  const side = (agent: string) => {
    const projectId = useProjectStore.getState().project?.id
    if (projectId) useCopilot.getState().picked(projectId, agent)
  }
  const pickSakura = () => {
    update({ agent: SAKURA_AGENT })
    side(SAKURA_AGENT)
    close()
  }
  const pickModel = (a: AgentInfo, model: string, typed = false) => {
    const list = settings.agentCustomModels[a.id] ?? []
    side(a.id)
    update({
      agent: a.id,
      agentModels: { ...settings.agentModels, [a.id]: model },
      ...(typed && { agentCustomModels: { ...settings.agentCustomModels, [a.id]: [model, ...list.filter((m) => m !== model)].slice(0, CUSTOM_KEPT) } }),
    })
    close()
  }
  const forget = (a: AgentInfo, model: string) => {
    const { [a.id]: picked, ...others } = settings.agentModels
    update({
      agentCustomModels: { ...settings.agentCustomModels, [a.id]: (settings.agentCustomModels[a.id] ?? []).filter((m) => m !== model) },
      ...(picked === model && { agentModels: others }),
    })
    search.current?.focus()
  }
  const choose = (row: Row | undefined) => {
    if (!agent || !row || row.kind === "heading") return
    if (row.kind === "use") pickModel(agent, row.name, true)
    else pickModel(agent, row.model.id)
  }
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const at = picks.indexOf(active)
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      if (!picks.length) return
      setActive(picks[(at + (e.key === "ArrowDown" ? 1 : -1) + picks.length) % picks.length])
    } else if (e.key === "Enter") {
      e.preventDefault()
      choose(rows[active])
    } else if (e.key === "Escape") {
      e.preventDefault()
      if (!query) return close()
      // Clears the search, and leaves the window open.
      e.stopPropagation()
      setQuery("")
    }
  }
  const onSidebarKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    e.preventDefault()
    const tabs = [...(sidebar.current?.querySelectorAll<HTMLElement>("[role='tab']") ?? [])]
    const at = tabs.indexOf(document.activeElement as HTMLElement)
    tabs[(at + (e.key === "ArrowDown" ? 1 : -1) + tabs.length) % tabs.length]?.focus()
  }

  const label = current && choice ? choiceLabel(current, choice) : "Sakura"
  const title = current && choice ? `${current.name}${choice.custom || (choice.model && choice.model.name !== "Default") ? ` · ${label}` : ""}` : "Sakura"
  return (
    // Not `relative`: the window anchors to the message box.
    <div ref={ref} className="min-w-0">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        title={title}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !open) {
            e.preventDefault()
            setOpen(true)
          }
        }}
        className={`flex h-[26px] min-w-0 max-w-full items-center gap-[5px] rounded-[6px] px-2 text-[12px] font-medium text-ink transition-colors disabled:opacity-50 ${
          open ? "bg-chrome-2" : "hover:bg-chrome-2"
        }`}
      >
        <span className="sr-only">Agent: {current?.name ?? "Sakura"}, model: </span>
        <AgentLogo id={current?.id ?? SAKURA_AGENT} />
        <span className="truncate">{label}</span>
        <ChevronDown size={11} aria-hidden className={`shrink-0 text-ink-2 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Agent and model"
          className="absolute bottom-[calc(100%+6px)] left-0 z-30 flex h-[min(440px,62vh)] w-[480px] max-w-[calc(100vw-16px)] origin-bottom-left animate-pop-in overflow-hidden rounded-[10px] border border-line bg-surface shadow-menu"
        >
          <div className="flex w-[152px] shrink-0 flex-col border-r border-line bg-chrome/40">
            <div className="flex items-center justify-between px-2.5 pb-1 pt-2">
              <span className="text-[11px] font-medium text-ink-3">Your agents</span>
              <button
                type="button"
                onClick={() => agentSource()?.refresh()}
                aria-label="Look for agents again"
                title="Look again"
                className="inline-flex size-5 items-center justify-center rounded-[5px] text-ink-3 outline-none hover:bg-chrome-2 hover:text-ink focus-visible:bg-chrome-2"
              >
                <RefreshCw size={11} aria-hidden />
              </button>
            </div>
            <div ref={sidebar} role="tablist" aria-orientation="vertical" aria-label="Agents" onKeyDown={onSidebarKey} className="scroll-thin flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-1 pb-1">
              {agents.map((a) => {
                const on = a.id === shown
                return (
                  <button
                    key={a.id}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    aria-controls={`${id}-panel`}
                    tabIndex={on ? 0 : -1}
                    onClick={() => setShown(a.id)}
                    className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-select ${on ? "bg-surface shadow-chip" : "hover:bg-chrome-2"}`}
                  >
                    <AgentLogo id={a.id} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[12.5px] font-medium text-ink">{a.name}</span>
                      <span className={`truncate text-[11px] leading-snug ${a.status === "ready" ? "text-ink-3" : "text-warn"}`}>
                        {a.id === current?.id ? "In use" : STATUS[a.status]}
                      </span>
                    </span>
                  </button>
                )
              })}
              <div className="mx-1.5 my-1 h-px bg-line" />
              <button
                type="button"
                role="tab"
                aria-selected={!current}
                tabIndex={shown === SAKURA_AGENT ? 0 : -1}
                onClick={pickSakura}
                title="Cherry Blossom's own copilot, on a Cherry Blossom plan"
                className={`flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-select ${!current ? "bg-surface shadow-chip" : "hover:bg-chrome-2"}`}
              >
                <AgentLogo id={SAKURA_AGENT} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[12.5px] font-medium text-ink">Sakura</span>
                  <span className="truncate text-[11px] leading-snug text-ink-3">{current ? "On a Cherry Blossom plan" : "In use"}</span>
                </span>
              </button>
            </div>
          </div>
          <div id={`${id}-panel`} role="tabpanel" className="flex min-w-0 flex-1 flex-col">
            {!agent ? (
              <p className="p-3 text-[12px] leading-snug text-ink-2">Sakura is Cherry Blossom&apos;s own copilot, on a Cherry Blossom plan. Pick her on the left; her model is picked beside Send.</p>
            ) : agent.status !== "ready" ? (
              <AgentStatus agent={agent} />
            ) : (
              <>
                <div className="flex items-center gap-1.5 border-b border-line px-2.5">
                  <Search size={13} className="shrink-0 text-ink-3" aria-hidden />
                  <input
                    ref={search}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={onSearchKey}
                    role="combobox"
                    aria-expanded
                    aria-controls={`${id}-list`}
                    aria-activedescendant={rows[active] && rows[active].kind !== "heading" ? `${id}-row-${active}` : undefined}
                    aria-label={`Search ${agent.name}'s models`}
                    placeholder={agent.customModels ? `Search ${agent.name}'s models, or type a name` : `Search ${agent.name}'s models`}
                    spellCheck={false}
                    autoComplete="off"
                    className="h-9 min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink-3"
                  />
                  {query && (
                    <button type="button" onClick={() => setQuery("")} aria-label="Clear the search" className="inline-flex size-5 items-center justify-center rounded-[5px] text-ink-3 hover:bg-chrome-2 hover:text-ink">
                      <X size={12} aria-hidden />
                    </button>
                  )}
                </div>
                <div ref={list} id={`${id}-list`} role="listbox" aria-label={`${agent.name}'s models`} className="scroll-thin min-h-0 flex-1 overflow-y-auto p-1">
                  {rows.map((row, i) => {
                    if (row.kind === "heading") {
                      return (
                        <div key={`h-${row.label}-${i}`} role="presentation" className="sticky top-[-4px] z-10 bg-surface px-2 pb-0.5 pt-2 text-[11px] font-medium text-ink-3">
                          {row.label}
                        </div>
                      )
                    }
                    const rowId = `${id}-row-${i}`
                    const hot = i === active
                    if (row.kind === "use") {
                      return (
                        <div
                          key="use"
                          id={rowId}
                          role="option"
                          aria-selected={false}
                          onMouseMove={() => setActive(i)}
                          onClick={() => choose(row)}
                          className={`flex h-[30px] cursor-default items-center gap-2 rounded-[6px] px-2 text-[12.5px] text-ink ${hot ? "bg-chrome" : ""}`}
                        >
                          <Plus size={13} className="shrink-0 text-ink-2" aria-hidden />
                          <span className="min-w-0 truncate">
                            Use <span className="mono font-medium">{row.name}</span>
                          </span>
                          <span className="ml-auto shrink-0 text-[11px] text-ink-3">Enter</span>
                        </div>
                      )
                    }
                    const { model } = row
                    const picked = model.id === pickedId
                    return (
                      <div
                        key={`${row.custom ? "c" : "m"}-${model.id}`}
                        id={rowId}
                        role="option"
                        aria-selected={picked}
                        title={[model.name, model.description, model.id !== model.name ? model.id : undefined].filter(Boolean).join("\n")}
                        onMouseMove={() => setActive(i)}
                        onClick={() => choose(row)}
                        className={`group flex h-[30px] cursor-default items-center gap-2 rounded-[6px] px-2 ${hot ? "bg-chrome" : ""}`}
                      >
                        <span className={`max-w-[62%] shrink-0 truncate text-[12.5px] text-ink ${picked ? "font-medium" : ""} ${row.custom ? "mono" : ""}`}>{model.name}</span>
                        <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink-3">{model.description}</span>
                        {model.efforts?.length ? <Brain size={12} className="shrink-0 text-ink-3" role="img" aria-label="Reasoning effort to set" /> : null}
                        {model.fast ? <Rabbit size={12} className="shrink-0 text-ink-3" role="img" aria-label="Has a fast mode" /> : null}
                        {row.custom && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              forget(agent, model.id)
                            }}
                            aria-label={`Forget ${model.name}`}
                            className="hidden size-5 shrink-0 items-center justify-center rounded-[5px] text-ink-3 hover:bg-chrome-2 hover:text-ink group-hover:inline-flex"
                          >
                            <X size={12} aria-hidden />
                          </button>
                        )}
                        <Check size={13} aria-hidden className={`shrink-0 text-ink ${picked ? "" : "invisible"}`} />
                      </div>
                    )
                  })}
                  {agent.models.length > 0 && query && !rows.length && <p className="px-2 py-1.5 text-[11.5px] text-ink-3">No model matches “{query.trim()}”.</p>}
                  {!agent.models.length && !query && (
                    <p className="px-2 py-1.5 text-[11.5px] leading-snug text-ink-3">
                      {agent.name} runs the model set in its own settings.
                      {agent.customModels ? " Type a model's name above to run another." : ""} Its models are listed here once it has answered a message.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1.5 border-t border-line px-2.5 py-1.5 text-[11px] leading-snug text-ink-3">
                  <span className="min-w-0 flex-1 truncate" title={agent.detail}>
                    {agent.detail ?? "Ready"}
                  </span>
                  <span className="shrink-0">On your own plan</span>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** An agent that can't run yet, in the picker: what it needs. */
function AgentStatus({ agent }: { agent: AgentInfo }) {
  const [copied, setCopied] = useState(false)
  const command = agent.status === "missing" ? agent.installCommand : undefined
  return (
    <div className="flex flex-col gap-2 p-3">
      <span className="text-[13px] font-medium text-ink">{agent.status === "missing" ? `Install ${agent.name}` : agent.status === "signed_out" ? `Sign in to ${agent.name}` : `${agent.name} isn't working`}</span>
      <p className="text-[12px] leading-snug text-ink-2">
        {agent.detail ?? (agent.status === "missing" ? `${agent.name} isn't installed on this computer. Install it, sign in with your own account, then look again.` : `${agent.name} couldn't be started.`)}
      </p>
      {command && (
        <div className="flex items-center gap-1 rounded-[var(--radius-ctl)] border border-line bg-field py-1 pl-2 pr-1">
          <code className="mono min-w-0 flex-1 truncate text-[11.5px] text-ink">{command}</code>
          <button
            type="button"
            aria-label={copied ? "Copied" : "Copy the command"}
            onClick={() => void navigator.clipboard?.writeText(command).then(() => setCopied(true), () => setCopied(false))}
            className="inline-flex size-6 items-center justify-center rounded-[5px] text-ink-2 hover:bg-chrome-2 hover:text-ink"
          >
            {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[12px]">
        <button type="button" onClick={() => agentSource()?.refresh()} className="inline-flex items-center gap-1 font-medium text-ink hover:underline">
          <RefreshCw size={12} aria-hidden />
          Look again
        </button>
        {agent.status === "missing" && agent.installUrl && (
          <a href={agent.installUrl} target="_blank" rel="noreferrer" className="text-ink-2 hover:text-ink hover:underline">
            How to install
          </a>
        )}
      </div>
    </div>
  )
}

/** What is set on the model the agent runs: its reasoning effort and fast mode. */
function TraitsMenu({ agent, model, choice, disabled }: { agent: AgentInfo; model: AgentModel; choice: AgentChoice; disabled: boolean }) {
  const settings = useUi((s) => s.settings)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useDismiss(ref, open, () => setOpen(false))
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>("[aria-checked='true']")?.focus()
  }, [open])
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  const update = useUi.getState().updateSettings
  const key = agentModelKey(agent.id, model.id)
  const efforts = model.efforts ?? []
  const picked = settings.agentEfforts[key]
  const setEffort = (effort: string | null) => {
    const { [key]: _, ...others } = settings.agentEfforts
    update({ agentEfforts: effort ? { ...others, [key]: effort } : others })
  }
  const setFast = (on: boolean) => update({ agentFast: { ...settings.agentFast, [agent.id]: on } })
  const row = "flex w-full items-start gap-2 rounded-[6px] px-2 py-1.5 text-left outline-none hover:bg-chrome focus-visible:bg-chrome"
  return (
    <div ref={ref} className="shrink-0">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !open) {
            e.preventDefault()
            setOpen(true)
          }
        }}
        title={[choice.effort ? `Effort: ${choice.effort.name}` : efforts.length ? "Effort: the model's own" : "", choice.fast ? "Fast mode on" : ""].filter(Boolean).join(" · ")}
        className={`flex h-[26px] min-w-0 max-w-full items-center gap-[4px] rounded-[6px] px-1.5 text-[12px] text-ink-2 transition-colors disabled:opacity-50 ${open ? "bg-chrome-2 text-ink" : "hover:bg-chrome-2 hover:text-ink"}`}
      >
        <span className="sr-only">Model settings: </span>
        {efforts.length > 0 && (
          <>
            <Brain size={12} className="shrink-0" aria-hidden />
            <span className="truncate">{choice.effort?.name ?? "Auto"}</span>
          </>
        )}
        {choice.fast && <Rabbit size={12} className="shrink-0 text-ink" role="img" aria-label="Fast mode on" />}
        {!efforts.length && !choice.fast && <span className="truncate">Speed</span>}
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={`${model.name} settings`}
          onKeyDown={(e) => onMenuKeyDown(e, menu.current, close)}
          className="absolute bottom-[calc(100%+6px)] right-1.5 z-30 flex max-h-[min(460px,66vh)] w-[272px] max-w-[calc(100%-12px)] origin-bottom-right animate-pop-in flex-col overflow-y-auto rounded-[10px] border border-line bg-surface p-1 shadow-menu"
        >
          {efforts.length > 0 && (
            <>
              <span className="px-2 pb-0.5 pt-1 text-[11px] font-medium text-ink-3">Reasoning effort</span>
              {!model.defaultEffort && (
                <button type="button" role="menuitemradio" aria-checked={!picked || !efforts.some((e) => e.id === picked)} onClick={() => setEffort(null)} className={row}>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-[12.5px] text-ink">Auto</span>
                    <span className="text-[11.5px] leading-snug text-ink-3">{agent.name} picks, as it does on its own.</span>
                  </span>
                  <Check size={13} aria-hidden className={`mt-0.5 shrink-0 text-ink ${!picked || !efforts.some((e) => e.id === picked) ? "" : "invisible"}`} />
                </button>
              )}
              {efforts.map((e) => {
                const on = e.id === choice.effort?.id
                return (
                  <button key={e.id} type="button" role="menuitemradio" aria-checked={on} onClick={() => setEffort(e.id === model.defaultEffort ? null : e.id)} className={row}>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-center gap-1.5 text-[12.5px] text-ink">
                        {e.name}
                        {e.id === model.defaultEffort && <span className="rounded-full bg-chrome-2 px-1.5 py-px text-[10.5px] text-ink-2">Default</span>}
                      </span>
                      {e.description && <span className="text-[11.5px] leading-snug text-ink-3">{e.description}</span>}
                    </span>
                    <Check size={13} aria-hidden className={`mt-0.5 shrink-0 text-ink ${on ? "" : "invisible"}`} />
                  </button>
                )
              })}
            </>
          )}
          {model.fast && (
            <>
              {efforts.length > 0 && <div role="separator" className="mx-1 my-1 h-px bg-line" />}
              <button type="button" role="menuitemcheckbox" aria-checked={!!choice.fast} onClick={() => setFast(!choice.fast)} className={row}>
                <Rabbit size={13} className="mt-0.5 shrink-0 text-ink-2" aria-hidden />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-[12.5px] text-ink">Fast mode</span>
                  <span className="text-[11.5px] leading-snug text-ink-3">{model.fast}</span>
                </span>
                <span aria-hidden className={`relative mt-0.5 h-4 w-7 shrink-0 rounded-full transition-colors ${choice.fast ? "bg-ink" : "bg-chrome-2"}`}>
                  <span className={`absolute top-0.5 size-3 rounded-full bg-surface shadow-chip transition-[left] ${choice.fast ? "left-[14px]" : "left-0.5"}`} />
                </span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

const ACCESS_ICONS: Record<AgentAccess, LucideIcon> = { ask: ShieldQuestionMark, full: ShieldOff }
const ACCESS_NAMES: Record<AgentAccess, string> = { ask: "Ask first", full: "Full access" }

/** What an access lets the agent do without asking, for the user picking it. */
function accessHint(access: AgentAccess, agent: AgentInfo): string {
  if (access === "ask") return `Asks before it changes files or runs commands, unless ${agent.name}'s own settings allow them.`
  return "Never asks. It can change anything on your computer and use all of your tools. Only for an agent you trust."
}

/** How freely the agent works, picked per agent. */
function AccessMenu({ agent, access, disabled }: { agent: AgentInfo; access: AgentAccess; disabled: boolean }) {
  const settings = useUi((s) => s.settings)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useDismiss(ref, open, () => setOpen(false))
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>("[aria-checked='true']")?.focus()
  }, [open])
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  const pick = (next: AgentAccess) => {
    const { [agent.id]: _, ...others } = settings.agentAccess
    useUi.getState().updateSettings({ agentAccess: next === DEFAULT_AGENT_ACCESS ? others : { ...others, [agent.id]: next } })
    close()
  }
  const Icon = ACCESS_ICONS[access]
  const row = "flex w-full items-start gap-2 rounded-[6px] px-2 py-1.5 text-left outline-none hover:bg-chrome focus-visible:bg-chrome"
  return (
    <div ref={ref} className="shrink-0">
      <Tooltip label={ACCESS_NAMES[access]} hint={accessHint(access, agent)}>
        <button
          ref={trigger}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${agent.name}'s access: ${ACCESS_NAMES[access]}`}
          disabled={disabled}
          onClick={() => setOpen(!open)}
          onKeyDown={(e) => {
            if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !open) {
              e.preventDefault()
              setOpen(true)
            }
          }}
          className={`inline-flex size-[26px] items-center justify-center rounded-[6px] transition-colors disabled:opacity-50 text-ink-2 hover:text-ink ${open ? "bg-chrome-2" : "hover:bg-chrome-2"}`}
        >
          <Icon size={14} aria-hidden />
        </button>
      </Tooltip>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={`${agent.name}'s access`}
          onKeyDown={(e) => onMenuKeyDown(e, menu.current, close)}
          className="absolute bottom-[calc(100%+6px)] right-1.5 z-30 flex max-h-[min(460px,66vh)] w-[292px] max-w-[calc(100%-12px)] origin-bottom-right animate-pop-in flex-col overflow-y-auto rounded-[10px] border border-line bg-surface p-1 shadow-menu"
        >
          <span className="px-2 pb-0.5 pt-1 text-[11px] font-medium text-ink-3">What {agent.name} does without asking</span>
          {AGENT_ACCESS.map((a) => {
            const on = a === access
            const ItemIcon = ACCESS_ICONS[a]
            return (
              <button key={a} type="button" role="menuitemradio" aria-checked={on} onClick={() => pick(a)} className={row}>
                <ItemIcon size={13} className={`mt-0.5 shrink-0 ${a === "full" ? "text-warn" : "text-ink-2"}`} aria-hidden />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-1.5 text-[12.5px] text-ink">
                    {ACCESS_NAMES[a]}
                    {a === DEFAULT_AGENT_ACCESS && <span className="rounded-full bg-chrome-2 px-1.5 py-px text-[10.5px] text-ink-2">Default</span>}
                  </span>
                  <span className="text-[11.5px] leading-snug text-ink-3 [overflow-wrap:anywhere]">{accessHint(a, agent)}</span>
                </span>
                <Check size={13} aria-hidden className={`mt-0.5 shrink-0 text-ink ${on ? "" : "invisible"}`} />
              </button>
            )
          })}
          <div role="separator" className="mx-1 my-1 h-px bg-line" />
          <p className="px-2 pb-1 pt-0.5 text-[11px] leading-snug text-ink-3 [overflow-wrap:anywhere]">
            Each chat works in its own folder{agent.folder && <> in <span className="mono text-ink-2">{agent.folder}</span></>}. Sakura&apos;s tools and the web never ask.
          </p>
        </div>
      )}
    </div>
  )
}
