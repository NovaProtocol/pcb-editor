import { AlertTriangle, ArrowUpRight, Boxes, Check, Copy, CornerDownRight, History, Loader2, LogIn, MessageSquare, RefreshCw, Search, ShieldQuestionMark, Sparkles, SquarePen, Trash2, X } from "lucide-react"
import { Fragment, useEffect, useRef, useState, type DragEvent, type FocusEvent, type ReactNode } from "react"
import { agentSource, chosenAgent, SAKURA_AGENT, useAgents, type AgentInfo, type ChatFolder } from "../ai/agents"
import { managedAiHost, type FailureKind } from "../ai/managedAi"
import { copilotAccess, useAccount, type CopilotAccess, type LimitOffer } from "../store/accountStore"
import type { ChatSummary } from "../store/chats"
import { activeEntries, useCopilot, type Entry } from "../store/copilotStore"
import { useProjectStore } from "../store/projectStore"
import { useUi, useWorkstation } from "../store/uiStore"
import { Button, IconButton, useDismiss } from "../ui/controls"
import { AgentLogo, AgentPicker } from "./AgentPicker"
import { AssistantChip } from "./AssistantChip"
import { ChatBones, ChatListBones } from "./CopilotSkeleton"
import { AttachmentChip, carriesFiles, Composer, useAttachments } from "./Composer"
import { ago } from "./assistantActivity"
import { ProOffer } from "./ProOffer"
import { SuggestionCards } from "./SuggestionCards"
import type { Suggestion } from "./suggestions"
import { ToolSteps } from "./ToolSteps"
import { chatRows } from "./chatRows"
import { UsageMenu } from "./UsageMenu"

/**
 * Why Sakura can't run here, if it can't: no session, a plan without the copilot, a project shared to view, an agent picked
 * that isn't ready, or the host still looking for the agents.
 */
type Gate = "signin" | "viewer" | "agent" | "looking" | Exclude<CopilotAccess, "ready"> | null

export function CopilotPanel() {
  const projectId = useProjectStore((s) => s.project?.id ?? null)
  const workstation = useWorkstation()
  const status = useAccount((s) => s.status)
  const account = useAccount((s) => s.account)
  const entries = useCopilot((s) => (projectId ? activeEntries(s, projectId) : undefined)) ?? EMPTY
  const activeChat = useCopilot((s) => (projectId ? s.active[projectId] : undefined)) ?? null
  const runningProject = useCopilot((s) => s.runningProject)
  const runningChat = useCopilot((s) => s.runningChat)
  const opening = useCopilot((s) => s.opening !== null && s.opening === activeChat)
  const { send, stop, newChat, openChat } = useCopilot.getState()
  // Agents of the user's own, where the host runs them (the desktop app): the one picked answers instead of Sakura on managed AI.
  const agents = useAgents((s) => s.agents)
  const picked = useUi((s) => s.settings.agent)
  const agent = chosenAgent(picked, agents)
  const hostAgents = !!agentSource() && !!agents?.length
  // The host is still finding them (the first seconds after the app opens): the panel waits for them, not for a sign-in to Sakura.
  const looking = !!agentSource() && agents === null && picked !== SAKURA_AGENT
  const [historyOpen, setHistoryOpen] = useState(false)
  // Why a chat didn't open, until another is picked.
  const [notice, setNotice] = useState<string | null>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  useDismiss(historyRef, historyOpen, () => setHistoryOpen(false))
  // A request handed over from the website's hero starts in the composer, for the user to send.
  const [draft, setDraft] = useState(() => (projectId ? (useCopilot.getState().seeds[projectId] ?? "") : ""))
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const pickerRef = useRef<HTMLInputElement>(null)
  const files = useAttachments()
  // A depth, since entering a child fires dragleave on its parent.
  const [dragDepth, setDragDepth] = useState(0)

  useEffect(() => {
    void useAccount.getState().load()
  }, [])

  useEffect(() => {
    if (projectId) useCopilot.getState().takeSeed(projectId)
  }, [projectId])

  useEffect(() => {
    if (projectId) return useCopilot.getState().watchChats(projectId)
  }, [projectId])

  const access = account ? copilotAccess(account) : null
  const viewer = useProjectStore((s) => s.role === "viewer")
  const gate: Gate = agent
    ? viewer
      ? "viewer"
      : agent.status !== "ready"
        ? "agent"
        : null
    : looking
      ? "looking"
      : status === "signedOut"
        ? "signin"
        : access && access !== "ready"
          ? access
          : viewer
            ? "viewer"
            : null
  // What stops Sakura outright, with a notice and the composer off: signed out, viewing, or a plan Sakura isn't
  // enabled on. Free isn't one: its panel is Pro's, and a send opens the Pro offer over the composer, never a request.
  const blocked = gate === "upgrade" ? null : gate
  const composerOff = !!blocked
  // The sends the offer answers; 0 is closed.
  const [offer, setOffer] = useState(0)
  const offerOpen = gate === "upgrade" && offer > 0
  const composerRef = useRef<HTMLDivElement>(null)
  useDismiss(composerRef, offerOpen, () => setOffer(0))

  // The panel mounts only when it is asked for (its pill, ⌃L, a hand-off, Clean up with AI), so the
  // next thing is to type. The account may have been asked before the session was there (Clean up
  // asks it too), so a composer that opens disabled takes the focus once it is enabled, unless the
  // user has put it elsewhere.
  const focus = useRef<"mount" | "waiting" | "done">("mount")
  useEffect(() => {
    if (focus.current === "done") return
    if (composerOff) {
      focus.current = "waiting"
      return
    }
    const elsewhere = focus.current === "waiting" && document.activeElement !== document.body
    focus.current = "done"
    if (!elsewhere) inputRef.current?.focus()
  }, [composerOff])
  const ready = !!account && access === "ready"
  const planGated = !agent && !looking && (access === "upgrade" || access === "unavailable")
  const running = runningProject !== null

  const runningHere = runningChat !== null && runningChat === activeChat
  const last = entries[entries.length - 1]
  const limitOffered = last?.kind === "error" && !!last.offer

  // "Upgrade to Pro", "Upgrade to Ultra" (or Max) and "Buy credits" open in a new tab: coming back to this
  // one should find the plan or credits bought, and the picker with the models a plan adds.
  useEffect(() => {
    if (!planGated && !limitOffered) return
    const refresh = () => void useAccount.getState().load(true)
    window.addEventListener("focus", refresh)
    return () => window.removeEventListener("focus", refresh)
  }, [planGated, limitOffered])
  const waiting = runningHere && (!last || last.kind === "user" || (last.kind === "tool" && last.status !== "running"))

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [entries, waiting])

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${Math.max(40, Math.min(el.scrollHeight, 160))}px`
  }, [draft])

  if (!projectId) {
    return <div className="flex h-full items-center justify-center p-6 text-ink-3">Open a project to use Sakura.</div>
  }

  const submit = (text = draft) => {
    const trimmed = text.trim()
    if ((!trimmed && !files.ready.length) || files.reading || running || opening) return
    // The draft stays (a suggestion becomes it), to send once the plan has Sakura.
    if (gate === "upgrade") {
      setDraft(text)
      return setOffer((n) => n + 1)
    }
    if (gate) return
    send(projectId, trimmed, files.ready)
    setDraft("")
    files.clear()
  }

  // Each pick and new chat counts, so a chat that fails to open after another was picked says nothing over that one.
  const picks = useRef(0)
  const pick = (chatId: string) => {
    setHistoryOpen(false)
    setNotice(null)
    const n = ++picks.current
    void openChat(projectId, chatId).then((why) => {
      if (n === picks.current) setNotice(why)
    })
  }

  const startNew = () => {
    picks.current++
    setNotice(null)
    newChat(projectId)
    inputRef.current?.focus()
  }

  const takesFiles = !composerOff && !opening
  const drag = {
    onDragEnter: (e: DragEvent) => {
      if (!carriesFiles(e.dataTransfer)) return
      e.preventDefault()
      setDragDepth((d) => d + 1)
    },
    onDragOver: (e: DragEvent) => {
      if (!carriesFiles(e.dataTransfer)) return
      // Otherwise the browser opens the file in place of the editor.
      e.preventDefault()
      e.dataTransfer.dropEffect = takesFiles ? "copy" : "none"
    },
    onDragLeave: (e: DragEvent) => {
      if (carriesFiles(e.dataTransfer)) setDragDepth((d) => Math.max(0, d - 1))
    },
    onDrop: (e: DragEvent) => {
      if (!carriesFiles(e.dataTransfer)) return
      e.preventDefault()
      setDragDepth(0)
      if (!takesFiles) return
      files.add([...e.dataTransfer.files])
      inputRef.current?.focus()
    },
  }
  const placeholder =
    gate === "agent" && agent
      ? `${agent.name} isn't ready yet`
      : gate === "looking"
        ? "Looking for your agents…"
        : gate === "signin"
          ? "Sign in to use Sakura"
          : gate === "viewer"
            ? "View only: Sakura works on projects you can edit"
            : gate === "unavailable"
              ? "Not included in your plan"
              : entries.length
                ? "Ask a follow-up"
                : "Describe a circuit or a change"

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-surface" {...drag}>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line pl-3.5 pr-1.5">
        <h2 className="text-[13px] font-[650] text-ink">Sakura</h2>
        <div className="ml-auto flex items-center">
          <IconButton label="New chat" disabled={!entries.length && !opening} onClick={startNew}>
            <SquarePen size={15} />
          </IconButton>
          {/* Not positioned: the list opens across the panel, under its header. */}
          <div ref={historyRef}>
            <IconButton label="Chat history" active={historyOpen} aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
              <History size={15} />
            </IconButton>
            {historyOpen && <ChatHistory projectId={projectId} activeChat={activeChat} onPick={pick} />}
          </div>
          {account && !agent && !looking && <UsageMenu account={account} disabled={!ready} />}
          {/* The classic layout's Sakura lies over the canvas and closes here; the workstation's closes from its button on the rail. */}
          {!workstation && (
            <IconButton label="Close Sakura" shortcut="⌃L" onClick={() => useUi.getState().setCopilotOpen(false)}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      </div>

      <div ref={scrollRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {notice && (
          <div role="alert" className="mb-2.5 flex items-start gap-1.5 rounded-[var(--radius-ctl)] bg-danger-soft px-2.5 py-2 text-[12px] text-danger">
            <AlertTriangle size={13} className="mt-px shrink-0" />
            <span className="min-w-0 break-words">{notice}</span>
          </div>
        )}
        {opening && entries.length === 0 ? (
          <ChatBones />
        ) : entries.length === 0 ? (
          <EmptyState
            agent={agent}
            gate={blocked}
            unreachable={status === "error"}
            onPick={(s) => submit(s.prompt)}
            onAttach={(s) => {
              // The prompt is about the files: it waits in the composer for them, the paperclip's picker open.
              setDraft((d) => (d.trim() ? d : s.prompt))
              pickerRef.current?.click()
            }}
            recent={<RecentChats projectId={projectId} onPick={pick} onAll={() => setHistoryOpen(true)} />}
          />
        ) : (
          <div className="flex flex-col gap-2.5">
            {chatRows(entries, runningHere).map((row) =>
              row.kind === "entry" ? (
                <EntryView key={row.entry.id} entry={row.entry} projectId={projectId} busy={running} />
              ) : (
                <ToolSteps key={`steps-${row.entries[0].id}`} entries={row.entries}>
                  {row.entries.map((entry) => (
                    <EntryView key={entry.id} entry={entry} projectId={projectId} busy={running} />
                  ))}
                </ToolSteps>
              ),
            )}
            {waiting && (
              <div className="flex items-center gap-2 text-[12px] text-ink-3" aria-live="polite">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />
                Thinking
              </div>
            )}
            {/* A plan Sakura was turned off on mid-conversation says why under the thread; Free's offer comes on a send. */}
            {(planGated || blocked === "agent") && blocked && !running && <GateNotice gate={blocked} agent={agent} />}
          </div>
        )}
      </div>

      <div ref={composerRef} className="relative flex shrink-0 flex-col gap-2 px-3 pb-2.5 pt-2">
        {offerOpen && <ProOffer sends={offer} onClose={() => setOffer(0)} />}
        <AssistantChip projectId={projectId} />
        {files.notice && (
          <p role="status" className="px-1 text-[11.5px] text-danger">
            {files.notice}
          </p>
        )}
        <Composer
          draft={draft}
          onDraft={setDraft}
          inputRef={inputRef}
          pickerRef={pickerRef}
          files={files}
          placeholder={placeholder}
          disabled={composerOff || opening}
          dragging={dragDepth > 0}
          running={running}
          runningHere={runningHere}
          onSubmit={() => submit()}
          onStop={stop}
          models={!agent && account && (ready || access === "upgrade") ? account.plan.allowedModels : null}
          picker={hostAgents && agents ? <AgentPicker agents={agents} current={agent} disabled={running} /> : null}
        />
        {running && !runningHere && (
          <p className="px-1 text-[11px] text-ink-3">{runningProject === projectId ? "Sakura is busy in another chat." : "Sakura is busy in another project."}</p>
        )}
      </div>
    </div>
  )
}

const EMPTY: Entry[] = []

/**
 * The project's chats, newest first, to pick one to read again or carry on. A chat is deleted on a second press,
 * which asks too whether its folder goes to the Trash, when the user's agents left something in one.
 */
export function ChatHistory({ projectId, activeChat, onPick }: { projectId: string; activeChat: string | null; onPick: (chatId: string) => void }) {
  const chats = useCopilot((s) => s.chats[projectId]) ?? null
  const runningChat = useCopilot((s) => s.runningChat)
  const [query, setQuery] = useState("")
  const [confirming, setConfirming] = useState<string | null>(null)
  const [folder, setFolder] = useState<(ChatFolder & { chat: string }) | null>(null)
  const [trashFolder, setTrashFolder] = useState(true)
  const confirm = (chat: string) => {
    setConfirming(chat)
    setFolder(null)
    setTrashFolder(true)
    agentSource()
      ?.chatFolder?.(chat)
      .then(
        (found) => found && found.items > 0 && setFolder({ ...found, chat }),
        () => {},
      )
  }
  /** The folder of the chat being deleted, to ask about. */
  const askedFor = (chat: string) => (confirming === chat && folder?.chat === chat ? folder : null)
  // Focus gone from the chat's Delete and its folder's box: not deleted.
  const leave = (e: FocusEvent<HTMLElement>) => {
    if (!e.currentTarget.closest("li")?.contains(e.relatedTarget as Node | null)) setConfirming(null)
  }
  const words = query.trim().toLowerCase()
  const shown = chats?.filter((c) => c.title.toLowerCase().includes(words)) ?? []
  const now = Date.now()
  return (
    <div
      role="dialog"
      aria-label="Chat history"
      className="absolute inset-x-2 top-11 z-30 flex max-h-[min(440px,70vh)] flex-col overflow-hidden rounded-[10px] border border-line bg-surface shadow-menu"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-2.5">
        <Search size={13} className="shrink-0 text-ink-3" />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search chats"
          aria-label="Search chats"
          className="h-9 min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink-3"
        />
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-1">
        {chats === null ? (
          <ChatListBones />
        ) : shown.length === 0 ? (
          <p className="px-2 py-3 text-[12px] text-ink-3">{words ? "No chat matches." : "No chats yet. What you ask Sakura in this project is kept here."}</p>
        ) : (
          <ul aria-label="Chats">
            {shown.map((chat) => (
              <li key={chat.id} className={`group flex flex-wrap items-center rounded-[6px] pr-1 ${chat.id === activeChat ? "bg-chrome" : "hover:bg-chrome"}`}>
                <button
                  onClick={() => onPick(chat.id)}
                  aria-current={chat.id === activeChat || undefined}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
                >
                  <ChatIcon running={chat.id === runningChat} agent={chat.agent} />
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{chat.title}</span>
                  <span className="shrink-0 text-[11px] text-ink-3">{ago(chat.updatedAt, now)}</span>
                </button>
                {chat.id !== runningChat &&
                  (confirming === chat.id ? (
                    <button
                      autoFocus
                      onClick={() => {
                        setConfirming(null)
                        void useCopilot.getState().deleteChat(projectId, chat.id, { folder: !!askedFor(chat.id) && trashFolder })
                      }}
                      onBlur={leave}
                      className="h-6 shrink-0 rounded-[5px] px-1.5 text-[11.5px] font-medium text-danger hover:bg-danger-soft"
                    >
                      Delete
                    </button>
                  ) : (
                    <button
                      onClick={() => confirm(chat.id)}
                      aria-label="Delete chat"
                      title="Delete chat"
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-ink-3 opacity-0 hover:bg-chrome-2 hover:text-ink focus:opacity-100 group-hover:opacity-100"
                    >
                      <Trash2 size={13} />
                    </button>
                  ))}
                {askedFor(chat.id) && <FolderToTrash folder={askedFor(chat.id)!} checked={trashFolder} onChange={setTrashFolder} onBlur={leave} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

/** Whether a chat being deleted takes its folder to the Trash, pressed without taking the focus from its Delete. */
function FolderToTrash({ folder, checked, onChange, onBlur }: { folder: ChatFolder; checked: boolean; onChange: (checked: boolean) => void; onBlur: (e: FocusEvent<HTMLElement>) => void }) {
  return (
    <label title={folder.path} onMouseDown={(e) => e.preventDefault()} className="flex basis-full items-center gap-1.5 pb-1.5 pl-[29px] text-[11.5px] text-ink-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} onBlur={onBlur} className="accent-select" />
      Also move its folder to the Trash
      <span className="text-ink-3">
        ({folder.items} {folder.items === 1 ? "item" : "items"})
      </span>
    </label>
  )
}

/** A chat's icon: running, or who it is with where the host runs the user's own agents (a chat that doesn't say is Sakura's). */
const ChatIcon = ({ running, agent }: { running: boolean; agent?: string }) =>
  running ? (
    <Loader2 size={13} className="shrink-0 animate-spin text-ink-3" />
  ) : agentSource() ? (
    <AgentLogo id={agent ?? SAKURA_AGENT} />
  ) : (
    <MessageSquare size={13} className="shrink-0 text-ink-3" />
  )

const RECENT = 3

/** The newest chats under a new one's welcome, to carry one on in a click. */
function RecentChats({ projectId, onPick, onAll }: { projectId: string; onPick: (chatId: string) => void; onAll: () => void }) {
  const chats: ChatSummary[] = useCopilot((s) => s.chats[projectId]) ?? EMPTY_CHATS
  const runningChat = useCopilot((s) => s.runningChat)
  if (!chats.length) return null
  const now = Date.now()
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <span className="text-[12px] text-ink-3">Recent chats</span>
        {chats.length > RECENT && (
          <button onClick={onAll} className="text-[12px] text-ink-3 hover:text-ink">
            View all ({chats.length})
          </button>
        )}
      </div>
      {chats.slice(0, RECENT).map((chat) => (
        <button
          key={chat.id}
          onClick={() => onPick(chat.id)}
          className="flex items-center gap-2 rounded-[var(--radius-ctl)] px-2 py-1.5 text-left transition-colors hover:bg-chrome"
        >
          <ChatIcon running={chat.id === runningChat} agent={chat.agent} />
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{chat.title}</span>
          <span className="shrink-0 text-[11px] text-ink-3">{ago(chat.updatedAt, now)}</span>
        </button>
      ))}
    </div>
  )
}

const EMPTY_CHATS: ChatSummary[] = []

const signIn = () => managedAiHost()?.signIn?.()

function LinkButton({ href, quiet, children }: { href: string | undefined; quiet?: boolean; children: ReactNode }) {
  if (!href) return null
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={
        quiet
          ? "inline-flex h-7 items-center gap-1 rounded-full border border-brand/40 px-3 text-[12px] font-medium text-ink transition-colors hover:bg-brand-soft"
          : "inline-flex h-7 items-center gap-1 rounded-full bg-brand px-3 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
      }
    >
      {children}
      <ArrowUpRight size={13} />
    </a>
  )
}

function Notice({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-[var(--radius-panel)] border border-brand/25 bg-brand-soft/50 p-3">
      <div className="flex items-center gap-2 font-medium">
        <Sparkles size={15} className="shrink-0 text-brand" />
        {title}
      </div>
      <p className="mt-1 text-[12px] text-ink-2">{children}</p>
      {action && <div className="mt-2.5">{action}</div>}
    </div>
  )
}

/** An agent picked that can't run yet: what it needs, and a way to look again once it has it. */
function AgentNotice({ agent }: { agent: AgentInfo }) {
  const [copied, setCopied] = useState(false)
  const title = agent.status === "missing" ? `Install ${agent.name}` : agent.status === "signed_out" ? `Sign in to ${agent.name}` : `${agent.name} isn't working`
  const fallback =
    agent.status === "missing"
      ? `${agent.name} isn't installed on this computer. Install it, sign in with your own account, then look again.`
      : agent.status === "signed_out"
        ? `Open ${agent.name} in a terminal and sign in with your own account, then look again.`
        : `${agent.name} couldn't be started.`
  const command = agent.status === "missing" ? agent.installCommand : undefined
  return (
    <Notice
      title={title}
      action={
        <div className="flex flex-col gap-2">
          {command && (
            <div className="flex items-center gap-1 rounded-[var(--radius-ctl)] border border-line bg-field py-1 pl-2 pr-1">
              <code className="mono min-w-0 flex-1 truncate text-[11.5px] text-ink">{command}</code>
              <IconButton
                label={copied ? "Copied" : "Copy the command"}
                onClick={() => void navigator.clipboard?.writeText(command).then(() => setCopied(true), () => setCopied(false))}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </IconButton>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => agentSource()?.refresh()}>
              <RefreshCw size={13} />
              Look again
            </Button>
            {agent.status === "missing" && <LinkButton href={agent.installUrl} quiet>How to install</LinkButton>}
          </div>
        </div>
      }
    >
      {agent.detail ?? fallback}
    </Notice>
  )
}

function GateNotice({ gate, agent }: { gate: Exclude<Gate, null | "upgrade">; agent?: AgentInfo | null }) {
  const host = managedAiHost()
  if (gate === "agent") return agent ? <AgentNotice agent={agent} /> : null
  if (gate === "looking") {
    return (
      <Notice title="Looking for your agents">
        <span className="inline-flex items-center gap-1.5">
          <Loader2 size={12} className="shrink-0 animate-spin" aria-hidden />
          Finding the coding agents on this computer.
        </span>
      </Notice>
    )
  }
  if (gate === "viewer") {
    return <Notice title="This project is shared with you to view">Sakura changes the board, so it works on projects you can edit. Ask the owner for edit access.</Notice>
  }
  if (gate === "signin") {
    return (
      <Notice
        title="Sign in to use Sakura"
        action={
          host?.signIn && (
            <Button variant="primary" onClick={signIn}>
              <LogIn size={14} />
              Sign in
            </Button>
          )
        }
      >
        Sakura runs on your Cherry Blossom plan.
      </Notice>
    )
  }
  return <Notice title="Sakura isn't enabled for your account yet">Your boards are still here to edit by hand and export.</Notice>
}

function EmptyState({
  agent,
  gate,
  unreachable,
  onPick,
  onAttach,
  recent,
}: {
  agent: AgentInfo | null
  gate: Exclude<Gate, "upgrade">
  unreachable: boolean
  onPick: (s: Suggestion) => void
  onAttach: (s: Suggestion) => void
  recent: ReactNode
}) {
  return (
    <div className="flex flex-col gap-4 pt-2">
      {agent ? (
        <div>
          <h2 className="flex items-center gap-1.5 text-[15px] font-semibold">
            <AgentLogo id={agent.id} />
            Design with {agent.name}
          </h2>
          <p className="mt-1 text-ink-2">
            Describe a circuit or a change. {agent.name} works on this board with Sakura's tools, on your own plan: it picks parts, places them, wires them up
            and routes the board, and every change can be undone.
          </p>
        </div>
      ) : (
        <div>
          <h2 className="text-[15px] font-semibold">Design with Sakura</h2>
          <p className="mt-1 text-ink-2">
            Describe a circuit or a change. Sakura picks parts, creates the ones the library doesn't have, places them and wires them up.
          </p>
        </div>
      )}
      {gate && <GateNotice gate={gate} agent={agent} />}
      {recent}
      {!gate && !agent && unreachable && (
        <div className="flex items-center gap-2 rounded-[var(--radius-ctl)] bg-danger-soft px-2.5 py-2 text-[12px] text-danger">
          <AlertTriangle size={13} className="shrink-0" />
          <span>Couldn't load your plan.</span>
          <button className="ml-auto font-medium underline underline-offset-2" onClick={() => void useAccount.getState().load(true)}>
            Retry
          </button>
        </div>
      )}
      {!gate && <SuggestionCards onPick={onPick} onAttach={onAttach} />}
    </div>
  )
}

/**
 * A request refused on the plan's monthly allowance, with the ways past it: the next plan up
 * (Ultra for a Pro user, Max for an Ultra one), credits for anyone whose plan can buy them. Both are the host's pages; credits are bought
 * there, beside the line that says what buying agrees to, never from here.
 */
function LimitNotice({ text, offer }: { text: string; offer: LimitOffer }) {
  const host = managedAiHost()
  const { upgrade, buyCredits } = offer
  const next = buyCredits
    ? upgrade
      ? `Upgrade to ${upgrade} for a larger allowance, or buy credits to keep working past it. Auto-refill can keep them topped up.`
      : "Buy credits to keep working past it. Auto-refill can keep them topped up."
    : `Upgrade to ${upgrade} for a larger allowance.`
  return (
    <Notice
      title="You've reached your plan's AI limit"
      action={
        <div className="flex flex-wrap gap-2">
          {upgrade && <LinkButton href={host?.upgradeUrl}>Upgrade to {upgrade}</LinkButton>}
          {buyCredits && (
            <LinkButton href={host?.accountUrl} quiet={!!upgrade}>
              Buy credits
            </LinkButton>
          )}
        </div>
      }
    >
      {text} {next}
    </Notice>
  )
}

function FailureAction({ failure }: { failure?: FailureKind }) {
  const host = managedAiHost()
  if (failure === "signin" && host?.signIn) {
    return (
      <button className="ml-auto shrink-0 font-medium underline underline-offset-2" onClick={signIn}>
        Sign in
      </button>
    )
  }
  const href = failure === "plan" ? host?.upgradeUrl : failure === "limit" ? host?.accountUrl : undefined
  if (!href) return null
  return (
    <a href={href} target="_blank" rel="noreferrer" className="ml-auto shrink-0 font-medium underline underline-offset-2">
      {failure === "plan" ? "See plans" : "Manage usage"}
    </a>
  )
}

/** The blocks Clean up with AI proposes: shown whole, with the user's word asked before anything on the sheet changes. */
function PlanCard({ entry, projectId, busy }: { entry: Extract<Entry, { kind: "plan" }>; projectId: string; busy: boolean }) {
  const { plan, status } = entry
  const parts = plan.blocks.reduce((n, b) => n + b.refs.length, 0)
  return (
    <div className="rounded-[var(--radius-panel)] border border-brand/25 bg-brand-soft/40 p-3" aria-label="Proposed blocks">
      <div className="flex items-center gap-2 font-medium">
        <Boxes size={15} className="shrink-0 text-brand" />
        {plan.blocks.length} blocks for {parts} parts
      </div>
      <ul className="mt-2 flex flex-col gap-1.5">
        {plan.blocks.map((b) => (
          <li key={b.name} className="text-[12px] leading-[1.35]">
            <span className="font-semibold text-ink">{b.name}</span>
            {b.existing && <span className="text-ink-3"> (adds to your block)</span>}
            <span className="mono block text-ink-2">{b.refs.join(" ")}</span>
          </li>
        ))}
      </ul>
      {plan.left.length > 0 && (
        <p className="mt-2 text-[12px] text-ink-3">
          {plan.left.length} {plan.left.length === 1 ? "part is" : "parts are"} not in the plan and go to OTHER: <span className="mono">{plan.left.join(" ")}</span>
        </p>
      )}
      <p className="mt-2 text-[12px] text-ink-3">Parts already in a block stay in it. Connections never change, and one undo brings everything back.</p>
      <div className="mt-2.5 flex items-center gap-2">
        {status === "pending" ? (
          <>
            <Button variant="primary" disabled={busy} onClick={() => useCopilot.getState().applyPlan(projectId, entry.id)}>
              Apply
            </Button>
            <Button disabled={busy} onClick={() => useCopilot.getState().cancelPlan(projectId, entry.id)}>
              Cancel
            </Button>
          </>
        ) : (
          <span className="text-[12px] font-medium text-ink-2">
            {status === "applying" ? "Applying..." : status === "applied" ? "Applied" : status === "cancelled" ? "Not applied" : "Out of date"}
          </span>
        )}
      </div>
    </div>
  )
}

/** One of an agent's own tools waiting for the user's word, as the agent would ask in a terminal. */
function AskCard({ entry }: { entry: Extract<Entry, { kind: "ask" }> }) {
  const answer = (word: "allow" | "always" | "deny") => useCopilot.getState().answerAsk(entry.id, word)
  return (
    <div className="rounded-[var(--radius-panel)] border border-brand/25 bg-brand-soft/40 p-3" aria-label={`${entry.agent} asks first`}>
      <div className="text-[11.5px] text-ink-3">{entry.agent} asks first</div>
      <div className="mt-1 flex items-start gap-2 font-medium">
        <ShieldQuestionMark size={15} className="mt-px shrink-0 text-brand" />
        <span className="min-w-0 break-words">{entry.title}</span>
      </div>
      {entry.detail && <pre className="mono mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-ctl)] bg-chrome px-2 py-1.5 text-[11.5px] leading-[1.4] text-ink-2">{entry.detail}</pre>}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => answer("allow")}>
          Allow
        </Button>
        {entry.always && <Button onClick={() => answer("always")}>Always allow</Button>}
        <Button onClick={() => answer("deny")}>Deny</Button>
      </div>
    </div>
  )
}

function EntryView({ entry, projectId, busy }: { entry: Entry; projectId: string; busy: boolean }) {
  switch (entry.kind) {
    case "plan":
      return <PlanCard entry={entry} projectId={projectId} busy={busy} />
    case "ask":
      return <AskCard entry={entry} />
    case "user":
      return (
        <div className="ml-6 flex flex-col items-end gap-1.5 self-end">
          {entry.attachments?.length ? (
            <div className="flex flex-wrap justify-end gap-1.5" aria-label="Attached files">
              {entry.attachments.map((file, i) => (
                <AttachmentChip key={i} file={file} />
              ))}
            </div>
          ) : null}
          {entry.text && <div className="whitespace-pre-wrap rounded-[10px] bg-chrome px-3 py-2 text-ink">{entry.text}</div>}
        </div>
      )
    case "assistant":
      return <RichText text={entry.text} />
    case "tool":
      return (
        <div className="flex items-start gap-1.5 text-[12px] leading-[1.35] text-ink-2">
          <span className="mt-px shrink-0">
            {entry.status === "running" ? (
              <Loader2 size={13} className="animate-spin text-ink-3" />
            ) : entry.status === "error" ? (
              <AlertTriangle size={13} className="text-warn" />
            ) : entry.changed ? (
              <Check size={13} className="text-ok" />
            ) : (
              <CornerDownRight size={13} className="text-ink-3" />
            )}
          </span>
          <span className={entry.status === "error" ? "text-warn" : entry.changed ? "text-ink" : ""}>{entry.label}</span>
        </div>
      )
    case "error":
      if (entry.offer) return <LimitNotice text={entry.text} offer={entry.offer} />
      return (
        <div className="flex items-start gap-1.5 rounded-[var(--radius-ctl)] bg-danger-soft px-2.5 py-2 text-[12px] text-danger">
          <AlertTriangle size={13} className="mt-px shrink-0" />
          <span className="min-w-0 break-words">{entry.text}</span>
          <FailureAction failure={entry.failure} />
        </div>
      )
  }
}

/** Minimal formatting for assistant replies: paragraphs, bullet/numbered lists, `code`, **bold**. */
function RichText({ text }: { text: string }) {
  const blocks = text.trim().split(/\n{2,}/)
  return (
    <div className="flex flex-col gap-2 text-ink">
      {blocks.map((block, i) => {
        const lines = block.split("\n").filter((l) => l.trim())
        const bullet = /^\s*[-*•]\s+/
        const numbered = /^\s*\d+[.)]\s+/
        if (lines.length && lines.every((l) => bullet.test(l))) {
          return (
            <ul key={i} className="ml-4 list-disc space-y-0.5 marker:text-ink-3">
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(bullet, ""))}</li>
              ))}
            </ul>
          )
        }
        if (lines.length && lines.every((l) => numbered.test(l))) {
          return (
            <ol key={i} className="ml-4 list-decimal space-y-0.5 marker:text-ink-3">
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(numbered, ""))}</li>
              ))}
            </ol>
          )
        }
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l.replace(/^#+\s+/, ""))}
              </Fragment>
            ))}
          </p>
        )
      })}
    </div>
  )
}

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={i} className="mono rounded-[4px] bg-chrome px-1 py-px text-[12px]">
          {part.slice(1, -1)}
        </code>
      )
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      )
    }
    return part
  })
}
