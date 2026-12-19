import { create } from "zustand"
import { applySession, CLEANUP_APPLY_PROMPT, CLEANUP_PROMPT, CLEANUP_REQUEST, checkPlan, loosePartRefs, planningSession, type ProposedPlan } from "../ai/cleanupAi"
import { chatTitle, parseChat, serializeChat } from "../ai/chatFile"
import { clearHistory, conversationOf, restoreConversation, runCopilot, type CopilotEvent } from "../ai/copilot"
import { agentChoice, agentSource, chosenAgent, SAKURA_AGENT, useAgents, type AgentAnswer, type AgentAsk } from "../ai/agents"
import { chatHistory, runAgent } from "../ai/agentRun"
import type { FailureKind } from "../ai/managedAi"
import { attachmentInfo, type Attachment, type AttachmentInfo } from "../ai/attachments"
import { copilotAccess, useAccount, type LimitOffer } from "./accountStore"
import { openCleanup } from "../editor/schematic/cleanupAction"
import { hasParts } from "../model/cleanup"
import { announceTidy } from "../editor/schematic/tidyAction"
import { toolActivityLabel, toolPhase } from "../ai/tools"
import { acquireBoard, type BoardLease } from "./boardLease"
import { memoryChats, type ChatSource, type ChatSummary } from "./chats"
import { projectStorage, settleSaves, useProjectStore } from "./projectStore"
import { projectRecord } from "./storage"
import { useUi } from "./uiStore"

export type Entry =
  | { kind: "user"; id: number; text: string; attachments?: AttachmentInfo[] }
  | { kind: "assistant"; id: number; text: string }
  /** `name`: the tool's, for the icons of a folded turn; chats stored before it have none. */
  | { kind: "tool"; id: number; toolId: string; name?: string; label: string; status: "running" | "ok" | "error"; changed: boolean }
  /** `offer`: what a plan limit's refusal offered when it happened (the next plan up, credits). */
  | { kind: "error"; id: number; text: string; failure?: FailureKind; offer?: LimitOffer }
  /** The blocks Clean up with AI proposes, waiting for the user's word. */
  | { kind: "plan"; id: number; plan: ProposedPlan; status: PlanStatus }
  /**
   * One of an agent's own tools waiting for the user's word (`AgentAsk`), as the agent would ask in a terminal. Only
   * while it waits: answered, it is a tool line that says what was decided, and a chat read back leaves a waiting one out.
   */
  | { kind: "ask"; id: number; agent: string; title: string; detail?: string; always: boolean }

/** Where a plan is: waiting, being applied, done, turned down, or out of date (the sheet or the conversation moved on). */
export type PlanStatus = "pending" | "applying" | "applied" | "cancelled" | "stale"

/** A chat opened in this tab: what the panel shows of it, and how it stands with storage. */
export interface ChatThread {
  projectId: string
  entries: Entry[]
  createdAt: number
  /** Storage's `updatedAt` for the chat as this tab has it; null until it is first stored. */
  savedAt: number | null
  /** The chat file's parts as storage has them at `savedAt`: what the next save leaves out. Null until it is first stored. */
  stored: string[] | null
  /** Who it was last carried on with, where the host runs the user's own agents (`ChatConversation.agent`): opening it picks them again. */
  agent?: string
}

interface CopilotState {
  /** The chats opened in this tab, by chat id. */
  threads: Record<string, ChatThread>
  /** The chat each project's panel shows, by project id. None is a new chat, made by its first message. */
  active: Record<string, string>
  /** The user's chats on each project, newest first, as storage lists them (`watchChats`), Sakura's and the agents' together; null while loading. */
  chats: Record<string, ChatSummary[] | null>
  /** A chat being read from storage to be shown. */
  opening: string | null
  runningProject: string | null
  /** The chat the running request belongs to: its events land there whichever chat is shown. */
  runningChat: string | null
  /** What Sakura is doing in a word or two while it runs ("Routing", "Thinking"): what collaborators see beside this user. Null when idle. */
  activity: string | null
  controller: AbortController | null
  /** Text to start a project's composer with, once: a request handed over from the website's hero. */
  seeds: Record<string, string>
  seed: (projectId: string, text: string) => void
  /** Clear a project's seed once its composer has it. */
  takeSeed: (projectId: string) => void
  /** Which step of Clean up with AI is running, if one is. */
  cleanup: "planning" | "applying" | null
  send: (projectId: string, text: string, attachments?: Attachment[]) => void
  /** Clean up with AI: Sakura proposes blocks and the panel asks for the user's word (`applyPlan`). */
  startCleanup: (projectId: string) => void
  /** The user confirmed a plan: group, tidy the whole sheet, report. */
  applyPlan: (projectId: string, entryId: number) => void
  cancelPlan: (projectId: string, entryId: number) => void
  /** The user's word on an agent's question (an `ask` entry). */
  answerAsk: (entryId: number, answer: AgentAnswer) => void
  stop: () => void
  /** Show a new chat on a project. The one shown before stays in the history. */
  newChat: (projectId: string) => void
  /**
   * The user picked who answers on a project (`Settings.agent`): a chat with the other side, Sakura's or the agents',
   * gives way to a new one, as neither carries the other's on (`chatFor`).
   */
  picked: (projectId: string, agent: string) => void
  /** Show one of a project's chats, read from storage unless this tab has it. Says why when it can't. */
  openChat: (projectId: string, chatId: string) => Promise<string | null>
  /** `folder`: the chat's folder, which the user's agents worked in, goes to the Trash too (`AgentSource.forget`). */
  deleteChat: (projectId: string, chatId: string, options?: { folder?: boolean }) => Promise<void>
  /** Follow the list of a project's chats while the panel shows it. */
  watchChats: (projectId: string) => () => void
}

let nextEntryId = 1

/** The agents' questions waiting for the user, by entry id: each settles with the user's word. */
const asking = new Map<number, (answer: AgentAnswer | null) => void>()

/** Where chats are kept when the host keeps none (the harness, the tests): this page, until it closes. */
const pageChats = memoryChats()

/** Who a chat is with is one of the user's own agents, not Sakura. */
const byAgent = (agent: string | undefined): boolean => !!agent && agent !== SAKURA_AGENT

/**
 * Where a chat is kept, by who it is with: Sakura's with the project (`ProjectStorage.chats`), the user's agents' where
 * those run (`AgentSource.chats`), or with Sakura's where the host keeps them nowhere else.
 */
const projectChats = (): ChatSource => projectStorage()?.chats ?? pageChats
const chatSource = (agent: string | undefined): ChatSource => (byAgent(agent) && agentSource()?.chats) || projectChats()

/** Every store that keeps chats on a project, each once. */
const chatSources = (): ChatSource[] => [...new Set([projectChats(), agentSource()?.chats].filter((s): s is ChatSource => !!s))]

/**
 * Sakura's chats are kept with the project, so where storage keeps none but can move the project to the account
 * (`ProjectStorage.moveToAccount`: the desktop app's own projects), she is asked about it there.
 */
const sakuraMoves = (): boolean => {
  const storage = projectStorage()
  return !!storage && !storage.chats && !!storage.moveToAccount
}

/** A request for Sakura carried over to a project's page in the account, once it moved there for her (`moveForSakura`). */
const HANDOVER_KEY = "cherryblossom:sakura-handover"
type Handover = { project: string } & ({ text: string; attachments: Attachment[] } | { cleanup: true })

const without = <T,>(record: Record<string, T>, key: string): Record<string, T> => {
  if (!(key in record)) return record
  const { [key]: _, ...rest } = record
  return rest
}

/** What a project's panel shows: the entries of its active chat. */
export function activeEntries(state: Pick<CopilotState, "active" | "threads">, projectId: string): Entry[] | undefined {
  const chatId = state.active[projectId]
  return chatId ? state.threads[chatId]?.entries : undefined
}

/** Saves of each chat, one after another, so an older one never lands last. */
const saving = new Map<string, Promise<void>>()

/**
 * While Sakura works, the chat is saved again at the first tool call to end this long after its last save: a request
 * can run for minutes, editing the project as it goes, and a tab closed or crashed meanwhile would otherwise keep only
 * the message that started it. Each such save rewrites the request's own part alone.
 */
export const CHECKPOINT_MS = 15_000

/** When each chat was last saved, for `CHECKPOINT_MS`. */
const lastSaved = new Map<string, number>()

/** Every chat save under way, for the tests. */
export const chatSaves = () => Promise.all(saving.values())

/** A plan still waiting when something else is said is out of date: it was made for a conversation that has moved on. */
const staleAll = (entries: Entry[]): Entry[] => entries.map((e) => (e.kind === "plan" && e.status === "pending" ? { ...e, status: "stale" } : e))

export const useCopilot = create<CopilotState>((set, get) => {
  const update = (chatId: string, fn: (entries: Entry[]) => Entry[]) =>
    set((s) => {
      const thread = s.threads[chatId]
      return thread ? { threads: { ...s.threads, [chatId]: { ...thread, entries: fn(thread.entries) } } } : {}
    })

  /** The chat a project's panel shows, made now when it shows a new one. */
  const ensureChat = (projectId: string): string => {
    const shown = get().active[projectId]
    if (shown && get().threads[shown]) return shown
    const chatId = crypto.randomUUID()
    set((s) => ({
      active: { ...s.active, [projectId]: chatId },
      threads: { ...s.threads, [chatId]: { projectId, entries: [], createdAt: Date.now(), savedAt: null, stored: null } },
    }))
    return chatId
  }

  /** Whether the chat a project's panel shows is still being read: nothing is sent to it until it is. Another chat being read meanwhile doesn't hold the one shown up. */
  const openingShown = (projectId: string) => {
    const { opening, active } = get()
    return opening !== null && active[projectId] === opening
  }

  /**
   * The chat a request goes in, made now when the panel shows a new one, as carried on with `by` (where the host runs
   * agents of the user's own). Sakura's chats are kept with the project and the agents' where they run, so neither
   * carries on the other's: a request to the other side starts a new chat, the one shown staying in the history.
   */
  const chatFor = (projectId: string, by: string | undefined): string => {
    const shown = get().active[projectId]
    const thread = shown ? get().threads[shown] : undefined
    // A chat that doesn't say who it is with is Sakura's (one the website started): an agent's request never goes in it.
    if (by && thread?.entries.length && byAgent(thread.agent) !== byAgent(by)) set((s) => ({ active: without(s.active, projectId) }))
    const chatId = ensureChat(projectId)
    if (by) set((s) => ({ threads: { ...s.threads, [chatId]: { ...s.threads[chatId], agent: by } } }))
    return chatId
  }

  /**
   * Sakura asked about a project whose storage keeps no chats of hers (`sakuraMoves`): the project moves to the account
   * first, and the request goes with it to the project's page there (`takeSakuraHandover`), where her chats are kept.
   * The chat shows the move until the page goes; one that fails says why, and the project stays where it was. An
   * account that can't use Sakura (signed out, or a plan without her) keeps the project here: `here` asks her in place,
   * and her refusal says what to do.
   */
  const moveForSakura = async (projectId: string, chatId: string, request: { text: string; attachments: Attachment[] } | { cleanup: true }, here: () => void) => {
    set({ runningProject: projectId, runningChat: chatId, controller: null, activity: "Moving to the account" })
    const me = await useAccount.getState().load()
    if (!me || copilotAccess(me) !== "ready") {
      set({ runningProject: null, runningChat: null, controller: null, activity: null })
      return here()
    }
    const line = nextEntryId++
    const label = "Moving this project to your account, where Sakura works on it"
    update(chatId, (entries) => [...entries, { kind: "tool", id: line, toolId: `move-${line}`, label, status: "running", changed: false }])
    let moved: { id: string; address: string }
    try {
      // What reaches the account is the project as storage has it: every edit made so far first.
      await settleSaves()
      const open = useProjectStore.getState().project
      if (open?.id !== projectId) throw new Error("The project isn't open here any more.")
      moved = await projectStorage()!.moveToAccount!(projectId, projectRecord(open))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      update(chatId, (entries) => [
        ...entries.map((e): Entry => (e.id === line && e.kind === "tool" ? { ...e, status: "error", label: "Couldn't move this project to your account" } : e)),
        { kind: "error", id: nextEntryId++, text: `Sakura works on projects in your account, and this one couldn't move there: ${message}` },
      ])
      set({ runningProject: null, runningChat: null, controller: null, activity: null })
      return
    }
    // Moved: the page goes to the copy whatever comes of the request it carries, as the project here is on its way to
    // the Trash. One too big to keep for the next page (its attachments) goes with its words alone.
    const handover: Handover = { project: moved.id, ...request }
    try {
      sessionStorage.setItem(HANDOVER_KEY, JSON.stringify(handover))
    } catch {
      if ("text" in request) {
        try {
          sessionStorage.setItem(HANDOVER_KEY, JSON.stringify({ project: moved.id, text: request.text, attachments: [] } satisfies Handover))
        } catch {
          // Nothing carried: the project is there all the same.
        }
      }
    }
    await settleSaves()
    window.location.assign(moved.address)
  }

  /**
   * A chat opened again picks who it was last carried on with, when they are still here: its next message goes on in
   * the same session with the same agent (`AgentManager` keeps one per chat and agent), as it would have before.
   */
  const pickAgentOf = (chatId: string) => {
    const thread = get().threads[chatId]
    if (!thread || !agentSource()) return
    // One that doesn't say is Sakura's (the website's chats).
    const agent = thread.agent ?? SAKURA_AGENT
    // Still being looked for (the app just opened): picked anyway, as the pick falls back to a ready agent (`chosenAgent`).
    const { agents } = useAgents.getState()
    const here = agent === SAKURA_AGENT || !agents || agents.some((a) => a.id === agent)
    const { settings, updateSettings } = useUi.getState()
    if (here && settings.agent !== agent) updateSettings({ agent })
  }

  /** The chat that holds an entry: entry ids are this tab's, never reused. */
  const chatWith = (entryId: number) => Object.keys(get().threads).find((id) => get().threads[id].entries.some((e) => e.id === entryId)) ?? null

  /**
   * Store a chat as it is now, once it has a request in it: the parts of its file that changed since storage last had
   * it, which carrying a chat on keeps to the request added. The whole chat when this tab doesn't know what storage has,
   * or storage has moved on (`stale`). Best effort: a chat that doesn't store stays in this tab.
   */
  const persist = (chatId: string): Promise<void> => {
    lastSaved.set(chatId, Date.now())
    const write = async () => {
      const thread = get().threads[chatId]
      if (!thread || !thread.entries.some((e) => e.kind === "user")) return
      const parts = serializeChat(thread.entries, { ...(conversationOf(chatId) ?? { id: chatId, messages: [] }), ...(thread.agent && { agent: thread.agent }) })
      const had = thread.savedAt !== null ? thread.stored : null
      if (had && had.length === parts.length && parts.every((part, i) => part === had[i])) return
      const save = (base: number | null, under: string[]) =>
        chatSource(thread.agent).save(thread.projectId, {
          id: chatId,
          title: chatTitle(thread.entries),
          createdAt: thread.createdAt,
          base,
          count: parts.length,
          parts: parts.flatMap((content, index) => (content === under[index] ? [] : [{ index, content }])),
          ...(thread.agent && { agent: thread.agent }),
        })
      let outcome = had ? await save(thread.savedAt, had) : await save(null, [])
      if (!outcome.ok && outcome.reason === "stale" && had) outcome = await save(null, [])
      if (!outcome.ok) return
      const { updatedAt } = outcome
      set((s) => (s.threads[chatId] ? { threads: { ...s.threads, [chatId]: { ...s.threads[chatId], savedAt: updatedAt, stored: parts } } } : {}))
    }
    const next = (saving.get(chatId) ?? Promise.resolve()).then(write).catch(() => {})
    saving.set(chatId, next)
    void next.then(() => saving.get(chatId) === next && saving.delete(chatId))
    return next
  }

  const apply = (chatId: string, e: CopilotEvent) => {
    switch (e.type) {
      case "text":
        update(chatId, (entries) => {
          const last = entries[entries.length - 1]
          if (last?.kind === "assistant") return [...entries.slice(0, -1), { ...last, text: last.text + e.delta }]
          return [...entries, { kind: "assistant", id: nextEntryId++, text: e.delta }]
        })
        break
      case "tool_start":
        update(chatId, (entries) => [
          ...entries,
          { kind: "tool", id: nextEntryId++, toolId: e.id, name: e.name, label: e.label ?? toolActivityLabel(e.name, e.input), status: "running", changed: false },
        ])
        set({ activity: toolPhase(e.name) })
        break
      case "tool_end":
        update(chatId, (entries) =>
          entries.map((x) =>
            x.kind === "tool" && x.toolId === e.id
              ? { ...x, label: e.summary, status: e.isError ? "error" : "ok", changed: e.changed }
              : x,
          ),
        )
        set({ activity: "Thinking" })
        if (Date.now() - (lastSaved.get(chatId) ?? 0) >= CHECKPOINT_MS) void persist(chatId)
        break
      case "error":
        update(chatId, (entries) => [...entries, { kind: "error", id: nextEntryId++, text: e.message, failure: e.kind, ...(e.offer && { offer: e.offer }) }])
        break
      case "done":
        set({ runningProject: null, runningChat: null, controller: null, activity: null })
        void persist(chatId)
        break
    }
  }

  /**
   * Ask the user whether one of an agent's own tools may run: a card in the chat until they answer, or the agent stops
   * waiting (`signal`, read as "deny"). Either way the card becomes a tool line that says what came of it.
   */
  const askUser = (chatId: string, agent: string, question: AgentAsk, signal: AbortSignal): Promise<AgentAnswer> =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve("deny")
      const id = nextEntryId++
      const title = question.title.trim() || "Use a tool"
      update(chatId, (entries) => [...entries, { kind: "ask", id, agent, title, ...(question.detail?.trim() && { detail: question.detail.trim() }), always: !!question.always }])
      set({ activity: "Asking" })
      const settle = (answer: AgentAnswer | null) => {
        if (!asking.has(id)) return
        asking.delete(id)
        signal.removeEventListener("abort", withdrawn)
        const label = answer === "allow" ? `Allowed: ${title}` : answer === "always" ? `Always allowed: ${title}` : answer === "deny" ? `Not allowed: ${title}` : `Not answered: ${title}`
        update(chatId, (entries) =>
          entries.map((e): Entry => (e.kind === "ask" && e.id === id ? { kind: "tool", id, toolId: `ask-${id}`, label, status: answer === "allow" || answer === "always" ? "ok" : "error", changed: false } : e)),
        )
        if (get().runningChat === chatId) set({ activity: "Thinking" })
        resolve(answer ?? "deny")
      }
      const withdrawn = () => settle(null)
      asking.set(id, settle)
      signal.addEventListener("abort", withdrawn, { once: true })
    })

  return {
    threads: {},
    active: {},
    chats: {},
    opening: null,
    runningProject: null,
    runningChat: null,
    activity: null,
    controller: null,
    seeds: {},
    cleanup: null,
    seed: (projectId, text) => set((s) => ({ seeds: { ...s.seeds, [projectId]: text } })),
    takeSeed: (projectId) => {
      if (!(projectId in get().seeds)) return
      set((s) => ({ seeds: Object.fromEntries(Object.entries(s.seeds).filter(([id]) => id !== projectId)) }))
    },
    send: (projectId, text, attachments = []) => {
      if (get().runningProject || openingShown(projectId)) return
      // An agent of the user's own when one is picked (the desktop app), else Sakura on managed AI.
      const { settings } = useUi.getState()
      const agent = chosenAgent(settings.agent, useAgents.getState().agents)
      const chatId = chatFor(projectId, agentSource() ? (agent?.id ?? SAKURA_AGENT) : undefined)
      const controller = new AbortController()
      const user: Entry = { kind: "user", id: nextEntryId++, text, ...(attachments.length && { attachments: attachments.map(attachmentInfo) }) }
      const before = get().threads[chatId].entries
      set((s) => ({ threads: { ...s.threads, [chatId]: { ...s.threads[chatId], entries: [...staleAll(before), user] } } }))
      const run = () => {
        set({ runningProject: projectId, runningChat: chatId, controller, activity: "Thinking" })
        // Listed at once, under its first request, and kept should the tab close before Sakura is done.
        void persist(chatId)
        const onEvent = (e: CopilotEvent) => apply(chatId, e)
        if (agent) {
          const ask = (question: AgentAsk, signal: AbortSignal) => askUser(chatId, agent.name, question, signal)
          void runAgent(text, { agent: agent.id, ...agentChoice(agent, settings).request, signal: controller.signal, onEvent, chat: chatId, history: chatHistory(before), attachments, ask })
        } else void runCopilot(text, { signal: controller.signal, onEvent, chat: chatId, attachments })
      }
      if (!agent && sakuraMoves()) return void moveForSakura(projectId, chatId, { text, attachments }, run)
      run()
    },
    startCleanup: (projectId) => {
      if (get().runningProject || openingShown(projectId)) return
      // Sakura's, whichever agent is picked.
      const chatId = chatFor(projectId, agentSource() ? SAKURA_AGENT : undefined)
      const open = useProjectStore.getState().project
      if (open?.id === projectId && !loosePartRefs(open).length) {
        // Nothing to propose. With parts, all in blocks already, the free flow's own question is asked
        // (tidy the sheet?); with none there is nothing to do.
        const parts = hasParts(open)
        update(chatId, (entries) => [
          ...staleAll(entries),
          { kind: "user", id: nextEntryId++, text: CLEANUP_REQUEST },
          {
            kind: "assistant",
            id: nextEntryId++,
            text: parts
              ? "Every part is already in a block, so there is nothing to group. The toolbar asks whether to tidy the sheet."
              : "There are no parts on the sheet yet, so there is nothing to clean up.",
          },
        ])
        if (parts) openCleanup()
        void persist(chatId)
        return
      }
      update(chatId, (entries) => [...staleAll(entries), { kind: "user", id: nextEntryId++, text: CLEANUP_REQUEST }])
      const run = () => {
        const controller = new AbortController()
        const session = planningSession()
        set({ runningProject: projectId, runningChat: chatId, controller, cleanup: "planning", activity: "Planning blocks" })
        void persist(chatId)
        void runCopilot(CLEANUP_PROMPT, { signal: controller.signal, onEvent: (e) => apply(chatId, e), tools: session.tools, chat: chatId }).then(() => {
          const plan = session.plan()
          if (plan && !controller.signal.aborted) update(chatId, (entries) => [...entries, { kind: "plan", id: nextEntryId++, plan, status: "pending" }])
          set({ cleanup: null })
          void persist(chatId)
        })
      }
      if (sakuraMoves()) return void moveForSakura(projectId, chatId, { cleanup: true }, run)
      run()
    },
    applyPlan: (projectId, entryId) => {
      if (get().runningProject) return
      const chatId = chatWith(entryId)
      const entry = chatId ? get().threads[chatId].entries.find((e) => e.kind === "plan" && e.id === entryId) : undefined
      const project = useProjectStore.getState().project
      // A chat being read again from storage is replaced when it comes, run and all.
      if (!chatId || get().opening === chatId || entry?.kind !== "plan" || entry.status !== "pending" || project?.id !== projectId) return
      const setStatus = (status: PlanStatus) =>
        update(chatId, (entries) => entries.map((e) => (e.kind === "plan" && e.id === entryId ? { ...e, status } : e)))
      // The sheet may have been edited since the plan was made: it is checked again before anything runs.
      const checked = checkPlan(project, { blocks: entry.plan.blocks.map((b) => ({ name: b.name, refs: b.refs })) })
      if (!("plan" in checked) || checked.plan.blocks.length !== entry.plan.blocks.length) {
        setStatus("stale")
        update(chatId, (entries) => [...entries, { kind: "error", id: nextEntryId++, text: "The sheet changed since this plan was made. Run Clean up with AI again." }])
        void persist(chatId)
        return
      }
      const controller = new AbortController()
      const session = applySession(entry.plan)
      let failed = false
      setStatus("applying")
      const applyId = nextEntryId
      update(chatId, (entries) => [...entries, { kind: "user", id: nextEntryId++, text: "Apply the plan" }])
      set({ runningProject: projectId, runningChat: chatId, controller, cleanup: "applying", activity: "Tidying" })
      // Tidying the whole sheet is a whole-board action: held under the board lease from here to the end.
      const begin = (lease: BoardLease) => {
        if (!lease.ok) {
          setStatus("cancelled")
          update(chatId, (entries) => [...entries, { kind: "error", id: nextEntryId++, text: lease.message }])
          set({ runningProject: null, runningChat: null, controller: null, cleanup: null, activity: null })
          void persist(chatId)
          return
        }
        void runCopilot(CLEANUP_APPLY_PROMPT, {
          signal: controller.signal,
          onEvent: (e) => {
            if (e.type === "error") failed = true
            apply(chatId, e)
          },
          tools: session.tools,
          chat: chatId,
        }).then(() => {
          setStatus(failed || controller.signal.aborted ? "cancelled" : "applied")
          // Nothing was kept, so the chat must not say it was: Sakura's report is dropped (the panel's line says what happened) and her steps show as not kept.
          if (failed || controller.signal.aborted) {
            update(chatId, (entries) =>
              entries.flatMap((e): Entry[] =>
                e.id <= applyId ? [e] : e.kind === "assistant" ? [] : e.kind === "tool" ? [{ ...e, status: "error", changed: false, label: `Not kept: ${e.label}` }] : [e],
              ),
            )
          }
          set({ cleanup: null })
          void persist(chatId)
          // The sheet is new: the toolbar says so and the view shows all of it.
          const now = useProjectStore.getState().project
          if (now && !failed && !controller.signal.aborted && now !== project) {
            announceTidy({ project: now, changed: true, ok: true, message: "Cleaned up with Sakura.", renamed: {}, dropped: [], loose: { wires: 0, labels: 0, ports: 0 }, problems: [] })
          }
        }).finally(lease.release)
      }
      const leased = acquireBoard("cleanup", true)
      if (leased instanceof Promise) void leased.then(begin)
      else begin(leased)
    },
    cancelPlan: (_projectId, entryId) => {
      const chatId = chatWith(entryId)
      if (!chatId || get().opening === chatId) return
      update(chatId, (entries) => entries.map((e) => (e.kind === "plan" && e.id === entryId && e.status === "pending" ? { ...e, status: "cancelled" } : e)))
      void persist(chatId)
    },
    answerAsk: (entryId, answer) => asking.get(entryId)?.(answer),
    stop: () => get().controller?.abort(),
    newChat: (projectId) => {
      const shown = get().active[projectId]
      // A chat nothing was said in is never listed: it goes rather than lingering in the tab.
      const unused = shown && !get().threads[shown]?.entries.length && get().runningChat !== shown
      set((s) => ({ active: without(s.active, projectId), threads: unused ? without(s.threads, shown) : s.threads }))
    },
    picked: (projectId, agent) => {
      const shown = get().active[projectId]
      const thread = shown ? get().threads[shown] : undefined
      if (thread?.entries.length && byAgent(thread.agent) !== byAgent(agent)) get().newChat(projectId)
    },
    openChat: async (projectId, chatId) => {
      const have = get().threads[chatId]
      const listed = get().chats[projectId]?.find((c) => c.id === chatId)
      // Carried on in another tab or on another device since this tab last had it: read again, unless it runs here.
      const behind = !!have && !!listed && have.savedAt !== null && listed.updatedAt > have.savedAt && get().runningChat !== chatId
      if (have && !behind) {
        set((s) => ({ active: { ...s.active, [projectId]: chatId } }))
        pickAgentOf(chatId)
        return null
      }
      set((s) => ({ active: { ...s.active, [projectId]: chatId }, opening: chatId }))
      const done = (thread: ChatThread | null) =>
        set((s) => ({
          opening: s.opening === chatId ? null : s.opening,
          threads: thread ? { ...s.threads, [chatId]: thread } : s.threads,
          // Not opened: the panel goes back to a new chat, unless another was picked meanwhile.
          active: !thread && s.active[projectId] === chatId && !s.threads[chatId] ? without(s.active, projectId) : s.active,
        }))
      try {
        const stored = await loadChat(projectId, chatId, have?.agent ?? listed?.agent)
        const contents = stored && parseChat(stored.parts)
        if (!stored || !contents) {
          done(null)
          return stored ? "This chat can't be read here. Reload the page to get the latest editor." : "That chat is gone."
        }
        restoreConversation(chatId, contents.conversation)
        // Numbered again: entry ids are this tab's own.
        const entries = contents.entries.map((e) => ({ ...e, id: nextEntryId++ }))
        const agent = contents.conversation.agent ?? stored.agent
        done({ projectId, entries, createdAt: stored.createdAt, savedAt: stored.updatedAt, stored: stored.parts, ...(agent && { agent }) })
        if (get().active[projectId] === chatId) pickAgentOf(chatId)
        return null
      } catch {
        done(null)
        return "Couldn't open that chat. Check the connection and try again."
      }
    },
    deleteChat: async (projectId, chatId, options) => {
      if (get().runningChat === chatId) return
      const source = chatSource(get().threads[chatId]?.agent ?? get().chats[projectId]?.find((c) => c.id === chatId)?.agent)
      clearHistory(chatId)
      agentSource()?.forget?.(chatId, { folder: !!options?.folder })
      lastSaved.delete(chatId)
      set((s) => ({
        threads: without(s.threads, chatId),
        active: s.active[projectId] === chatId ? without(s.active, projectId) : s.active,
        chats: { ...s.chats, [projectId]: s.chats[projectId]?.filter((c) => c.id !== chatId) ?? null },
      }))
      // A save under way would bring it back.
      await saving.get(chatId)
      await source.remove(projectId, chatId)
    },
    watchChats: (projectId) => {
      // Each store's list, Sakura's and the agents', the newest first together once each has answered.
      const sources = chatSources()
      const lists: (ChatSummary[] | null)[] = sources.map(() => null)
      const emit = () => {
        if (lists.some((list) => list === null)) return set((s) => ({ chats: { ...s.chats, [projectId]: null } }))
        const chats = (lists as ChatSummary[][]).flat().sort((a, b) => b.updatedAt - a.updatedAt)
        set((s) => ({ chats: { ...s.chats, [projectId]: chats } }))
      }
      const stops = sources.map((source, i) =>
        source.watch(
          projectId,
          (chats) => {
            lists[i] = chats
            emit()
          },
          // That store's list stays as it was; the chats in this tab work regardless.
          () => {
            lists[i] = lists[i] ?? []
            emit()
          },
        ),
      )
      return () => stops.forEach((stop) => stop())
    },
  }
})

/** A chat from the store that keeps chats with `agent`, or from another, should it be there instead. */
async function loadChat(projectId: string, chatId: string, agent: string | undefined) {
  const first = chatSource(agent)
  const found = await first.load(projectId, chatId)
  if (found) return found
  for (const other of chatSources()) {
    if (other === first) continue
    const there = await other.load(projectId, chatId)
    if (there) return there
  }
  return null
}

/**
 * A request for Sakura handed over by the page that moved this project to the account for her (`moveForSakura`): sent
 * once the project is open here, in the panel. False when there is none for this project.
 */
export function takeSakuraHandover(projectId: string): boolean {
  let handover: Handover | null = null
  try {
    const kept = sessionStorage.getItem(HANDOVER_KEY)
    handover = kept ? (JSON.parse(kept) as Handover) : null
  } catch {
    return false
  }
  if (handover?.project !== projectId) return false
  sessionStorage.removeItem(HANDOVER_KEY)
  useUi.getState().setCopilotOpen(true)
  if (agentSource() && useUi.getState().settings.agent !== SAKURA_AGENT) useUi.getState().updateSettings({ agent: SAKURA_AGENT })
  const { send, startCleanup } = useCopilot.getState()
  if ("cleanup" in handover) startCleanup(projectId)
  else send(projectId, handover.text, handover.attachments)
  return true
}

/** Show the copilot and send it a request for the open project. False when it is busy. */
export function askCopilot(text: string): boolean {
  const projectId = useProjectStore.getState().project?.id
  const { runningProject, opening, active } = useCopilot.getState()
  if (!projectId || runningProject || (opening !== null && active[projectId] === opening)) return false
  useUi.getState().setCopilotOpen(true)
  // The user's agents still being looked for (the app just opened), one of them picked: sent once they are found, to
  // the one picked, never to Sakura in its place (which would move a project of the computer's to the account).
  if (agentSource() && useAgents.getState().agents === null && useUi.getState().settings.agent !== SAKURA_AGENT) {
    const off = useAgents.subscribe((s) => {
      if (s.agents === null) return
      off()
      if (useProjectStore.getState().project?.id === projectId) useCopilot.getState().send(projectId, text)
    })
    return true
  }
  useCopilot.getState().send(projectId, text)
  return true
}
