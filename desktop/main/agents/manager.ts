import { mkdirSync, readFileSync } from "node:fs"
import { mkdir, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises"
import type { DatabaseSync } from "node:sqlite"
import os from "node:os"
import path from "node:path"
import { AGENT_ACCESS, type AgentAccess, type AgentAnswer, type AgentAsk, type AgentEvent, type AgentInfo, type AgentModel, type AgentRequest, type AgentToolResult, type ChatFolder } from "../../../src/ai/agents"
import { acpAgents } from "./acp"
import { AgentBridge } from "./bridge"
import { claudeCode } from "./claudeCode"
import { codex } from "./codex"
import { transaction } from "../db"
import { agentEnv, findCommand } from "./env"
import { withHandoff } from "./handoff"
import type { AgentDriver, AgentRun } from "./types"

// The agents the app runs for the editor's chat panel: which are on this computer, and one request
// to one of them at a time per window's turn. A request's tool calls come back to the window that
// asked (`io.callTool`) and run there; its events and its questions to the user (`io.ask`) go back
// the same way. Each chat works in a folder of its own that the user can find and open, in
// `~/.cherryblossom/chats`, named for the day and the first message an agent got in it
// ("2026-12-16-a-blinky-board-1f3a9c2e") and made then (`chat_folders` in the state database, `db.ts`, with the chat's
// project). Agents work there as freely as the user picked (`AgentAccess`): each driver sets that with the agent's own
// permission modes, and on full access the app allows whatever it would still ask. Each chat keeps its own session with
// each agent (`agent_sessions`), which keeps the agent's side of it in the agent's own storage, so a chat carries on
// where it was; with how much of the chat the agent has seen, so that one that missed some of it (a new session, or
// another agent carried the chat on meanwhile) is told it first (`handoff.ts`). Forgetting a chat forgets them; its
// folder goes to the Trash if the user says so when deleting the chat (an empty one simply goes), and otherwise stays,
// with what the agents made in it. Deleting a project forgets its chats the same way. An agent that names its models
// only in a session (the Agent Client Protocol's) has them kept from its last one (`models.json`), for the picker.

export const DRIVERS: AgentDriver[] = [claudeCode, codex, ...acpAgents]

export interface TurnIo {
  emit(event: AgentEvent): void
  callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<AgentToolResult>
  /** Ask the user in the window that asked; "deny" when `signal` aborts first. */
  ask(ask: AgentAsk, signal: AbortSignal): Promise<AgentAnswer>
}

/** A chat id as a folder name. */
const folder = (chat: string) => chat.replace(/[^\w-]/g, "_").slice(0, 100) || "chat"

/** The first words of a message, for a folder's name: "Make me a blinky board!" is "make-me-a-blinky-board". Letters outside a to z are left out. */
export function folderWords(text: string, most = 5, longest = 40): string {
  const words: string[] = []
  for (const word of text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z0-9]+/)) {
    if (!word) continue
    if (!words.length && word.length > longest) return word.slice(0, longest)
    if ([...words, word].join("-").length > longest) break
    words.push(word)
    if (words.length === most) break
  }
  return words.join("-")
}

/** A chat's folder's name: the day (`now`, on the user's clock), its first message's words and the end of its id. */
export function chatFolderName(chat: string, text: string, now: Date): string {
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-")
  const id = chat.toLowerCase().replace(/[^a-z0-9]/g, "").slice(-8)
  return [day, folderWords(text), id].filter(Boolean).join("-")
}

/** Finder's own file in a folder the user opened: nothing an agent left. */
const FINDER_FILE = ".DS_Store"

/** What is in a folder, Finder's own file aside; null when it is gone, or not a folder. */
async function contents(folder: string): Promise<string[] | null> {
  try {
    return (await readdir(folder)).filter((name) => name !== FINDER_FILE)
  } catch {
    return null
  }
}

/** A path as the user would type it in a terminal, the home folder as `~`. */
function shown(file: string) {
  const home = os.homedir()
  return file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file
}

/** A name kept for a chat's folder, which is only ever a folder right in the agents' one. */
const isFolderName = (name: unknown): name is string => typeof name === "string" && !!name && name === path.basename(name) && name !== "." && name !== ".."

/** A chat's folder as kept (`chat_folders`): its name, and the project the chat is on. */
interface KeptFolder {
  name: string
  project: string
}

/** The request as the page sent it, or why it can't run. */
export function checkRequest(value: unknown): AgentRequest | string {
  const r = value as Partial<AgentRequest> | null
  if (!r || typeof r !== "object") return "No request."
  if (typeof r.agent !== "string" || !DRIVERS.some((d) => d.id === r.agent)) return "Unknown agent."
  if (typeof r.chat !== "string" || !r.chat) return "No chat."
  if (typeof r.project !== "string" || !r.project) return "No project."
  if (r.model !== undefined && typeof r.model !== "string") return "Bad model."
  if (r.effort !== undefined && typeof r.effort !== "string") return "Bad effort."
  if (r.fast !== undefined && typeof r.fast !== "boolean") return "Bad fast mode."
  if (r.access !== undefined && !AGENT_ACCESS.includes(r.access as AgentAccess)) return "Bad access."
  if (typeof r.instructions !== "string") return "No instructions."
  if (r.history !== undefined && !(Array.isArray(r.history) && r.history.every((h) => typeof h === "string"))) return "Bad history."
  if (!Array.isArray(r.content) || !r.content.every((c) => (c?.type === "text" && typeof c.text === "string") || (c?.type === "image" && typeof c.base64 === "string" && (c.mediaType === "image/png" || c.mediaType === "image/jpeg"))))
    return "Bad message."
  if (!Array.isArray(r.tools) || !r.tools.every((t) => typeof t?.name === "string" && typeof t.description === "string" && t.inputSchema?.type === "object")) return "Bad tools."
  return r as AgentRequest
}

export class AgentManager {
  private bridge = new AgentBridge()
  private agents: AgentInfo[] | null = null
  /** The agents as detected, before the models their sessions named are added. */
  private detected: AgentInfo[] | null = null
  private detecting: Promise<AgentInfo[]> | null = null
  private listeners = new Set<(agents: AgentInfo[]) => void>()
  private turns = new Map<string, AbortController>()
  /** Chats whose folder is being made, so a second request waits for the same one. */
  private making = new Map<string, Promise<string>>()
  /** Models agents reported in their sessions, by agent. */
  private learned: Record<string, AgentModel[]>
  private saving = Promise.resolve()
  private clearing = Promise.resolve()
  private readonly root: string

  /**
   * `folder`: where the chats' folders are, in which agents work, for files they make for the user
   * (the project lives in the editor); `trash` moves a deleted chat's there, when the user says so.
   * `db`: the state database (`db.ts`), where each chat's sessions and folder are kept. The app's own
   * files for the agents are kept in `userData`.
   */
  constructor(private readonly options: { userData: string; db: DatabaseSync; folder: string; trash: (file: string) => Promise<void>; appVersion: string; stdioScript: string; electron: string }) {
    this.root = path.join(options.userData, "agents")
    mkdirSync(this.root, { recursive: true })
    this.learned = this.readJson<Record<string, AgentModel[]>>("models.json")
  }

  private get db() {
    return this.options.db
  }

  private readJson<T extends object>(name: string): T {
    try {
      const value = JSON.parse(readFileSync(path.join(this.root, name), "utf8")) as unknown
      return value && typeof value === "object" && !Array.isArray(value) ? (value as T) : ({} as T)
    } catch {
      return {} as T
    }
  }

  private saveJson(name: string, value: unknown) {
    const text = JSON.stringify(value)
    const file = path.join(this.root, name)
    this.saving = this.saving
      .then(async () => {
        await writeFile(`${file}.tmp`, text)
        await rename(`${file}.tmp`, file)
      })
      .catch((error: unknown) => console.error(`Couldn't save the agents' ${name}`, error))
  }

  /** Once what is being saved is on disk. */
  saved(): Promise<void> {
    return this.saving
  }

  /** An agent's models as its last session named them, which the picker then lists. */
  private setModels(agent: string, models: AgentModel[]) {
    if (JSON.stringify(this.learned[agent]) === JSON.stringify(models)) return
    this.learned[agent] = models
    this.saveJson("models.json", this.learned)
    if (!this.detected) return
    this.agents = this.withLearned(this.detected)
    for (const listener of this.listeners) listener(this.agents)
  }

  /** The agents, with the models their sessions named for those that list none themselves. */
  private withLearned(agents: AgentInfo[]): AgentInfo[] {
    return agents.map((a) => {
      const learned = this.learned[a.id]
      return a.status === "ready" && !a.models.length && Array.isArray(learned) && learned.length ? { ...a, models: learned } : a
    })
  }

  /** The agent's session for a chat, and how many of the chat's requests it has seen; null for none. */
  private sessionOf(chat: string, agent: string): { session: string; seen: number } | null {
    return (this.db.prepare("SELECT session, seen FROM agent_sessions WHERE chat = ? AND agent = ?").get(chat, agent) as { session: string; seen: number } | undefined) ?? null
  }

  /** Keep the agent's session for a chat, having seen `seen` of its requests; null: it has none to carry on. */
  private setSession(chat: string, agent: string, id: string | null, seen: number) {
    if (id)
      this.db
        .prepare("INSERT INTO agent_sessions (chat, agent, session, seen) VALUES (?, ?, ?, ?) ON CONFLICT (chat, agent) DO UPDATE SET session = excluded.session, seen = excluded.seen")
        .run(chat, agent, id, seen)
    else this.db.prepare("DELETE FROM agent_sessions WHERE chat = ? AND agent = ?").run(chat, agent)
  }

  /**
   * A request's session with `agent`: the one the chat has to carry on, what to send the agent (the message, after what
   * it missed of the chat: `handoff.ts`) and how to keep the session it then has, with how much of the chat it has seen.
   */
  turn(request: AgentRequest, agent: string): Pick<AgentRun, "session" | "prompt" | "setSession"> {
    const history = request.history ?? []
    const kept = this.sessionOf(request.chat, agent)
    // How many of the chat's requests the agent has seen, this one included once it is sent.
    let seen = kept?.seen ?? 0
    return {
      session: kept?.session ?? null,
      prompt: (fresh) => {
        const missed = fresh ? history : history.slice(Math.min(kept?.seen ?? history.length, history.length))
        seen = history.length + 1
        this.db.prepare("UPDATE agent_sessions SET seen = ? WHERE chat = ? AND agent = ?").run(seen, request.chat, agent)
        return withHandoff(request.content, missed, fresh)
      },
      setSession: (id) => this.setSession(request.chat, agent, id, seen),
    }
  }

  /** The chat's folder as kept; null when none was made, or what is kept isn't a folder right in the agents' one. */
  private keptFolder(chat: string): KeptFolder | null {
    const kept = this.db.prepare("SELECT name, project FROM chat_folders WHERE chat = ?").get(chat) as KeptFolder | undefined
    return kept && isFolderName(kept.name) ? kept : null
  }

  /**
   * The chat's own folder, made the first time an agent works in it and named after `text`, the
   * message it got then, and kept with the chat's `project`. Made again, with the same name, if the
   * user moved it away.
   */
  async chatFolder(chat: string, project: string, text: string, now = new Date()): Promise<string> {
    const kept = this.keptFolder(chat)
    if (kept) {
      const folder = path.join(this.options.folder, kept.name)
      await mkdir(folder, { recursive: true })
      return folder
    }
    const making = this.making.get(chat)
    if (making) return making
    const make = (async () => {
      await mkdir(this.options.folder, { recursive: true })
      const name = chatFolderName(chat, text, now)
      // Made without `recursive`, so a folder already there (the user's, or another chat's) is never taken.
      for (let n = 1; n <= 100; n++) {
        const candidate = n === 1 ? name : `${name}-${n}`
        try {
          await mkdir(path.join(this.options.folder, candidate))
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") continue
          throw error
        }
        this.db.prepare("INSERT INTO chat_folders (chat, project, name) VALUES (?, ?, ?) ON CONFLICT (chat) DO UPDATE SET project = excluded.project, name = excluded.name").run(chat, project, candidate)
        return path.join(this.options.folder, candidate)
      }
      throw new Error(`Couldn't make a folder for the chat in ${shown(this.options.folder)}: every name for it is taken.`)
    })().finally(() => this.making.delete(chat))
    this.making.set(chat, make)
    return make
  }

  onChanged(listener: (agents: AgentInfo[]) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** The agents on this computer, found once and again on `refresh`. Agents most people don't have are listed only when installed. */
  list(refresh = false): Promise<AgentInfo[]> {
    if (this.agents && !refresh) return Promise.resolve(this.agents)
    if (this.detecting && !refresh) return this.detecting
    const detecting = (async () => {
      const env = await agentEnv(refresh)
      const found = await Promise.all(
        DRIVERS.map((driver) =>
          // Looked for from the app's own folder: the agents' is made only when one first runs.
          driver.detect(findCommand(driver.command, env), env, this.root).catch((error: unknown): AgentInfo => ({ id: driver.id, name: driver.name, status: "error", detail: String((error as Error)?.message ?? error), models: [] })),
        ),
      )
      return found.filter((info, i) => !(DRIVERS[i].optional && info.status === "missing")).map((info) => ({ ...info, folder: shown(this.options.folder) }))
    })()
    const listed = detecting.then((agents) => this.withLearned(agents))
    this.detecting = listed
    void detecting.then((agents) => {
      if (this.detecting !== listed) return
      this.detecting = null
      this.detected = agents
      this.agents = this.withLearned(agents)
      for (const listener of this.listeners) listener(this.agents)
    })
    return listed
  }

  /** One request, until the agent is done, fails or is stopped. Never throws: failures are `error` events. */
  async run(turn: string, value: unknown, io: TurnIo): Promise<void> {
    const request = checkRequest(value)
    if (typeof request === "string") return io.emit({ type: "error", message: request })
    const driver = DRIVERS.find((d) => d.id === request.agent)!
    const controller = new AbortController()
    this.turns.get(turn)?.abort()
    this.turns.set(turn, controller)
    const { signal } = controller
    let closeBridge = () => {}
    try {
      const env = await agentEnv()
      const command = findCommand(driver.command, env)
      if (!command) return io.emit({ type: "error", message: `${driver.name} isn't installed on this computer, or isn't on your PATH. Install it, then look again.` })
      const files = path.join(this.root, "chats", folder(request.chat), driver.id)
      await mkdir(files, { recursive: true })
      const cwd = await this.chatFolder(request.chat, request.project, request.content.find((c) => c.type === "text")?.text ?? "")
      const opened = await this.bridge.open({
        tools: () => request.tools,
        call: (name, args, callSignal) => {
          // A call outlives neither the turn nor the agent's own wait for it.
          const both = AbortSignal.any([signal, callSignal])
          return io.callTool(name, args, both)
        },
      })
      closeBridge = opened.close
      await driver.run({
        request,
        command,
        env,
        cwd,
        files,
        mcpUrl: opened.url,
        mcpStdio: { command: this.options.electron, args: [this.options.stdioScript], env: { ELECTRON_RUN_AS_NODE: "1", CB_AGENT_MCP_URL: opened.url } },
        ...this.turn(request, driver.id),
        setModels: (models) => this.setModels(driver.id, models),
        signal,
        emit: (event) => {
          if (!signal.aborted || event.type === "tool_end") io.emit(event)
        },
        ask: async (ask, askSignal) => {
          const both = AbortSignal.any([signal, askSignal])
          if (both.aborted) return "deny"
          // The user gave it full access: nothing is asked.
          if (request.access === "full") return "allow"
          const answer = await io.ask(ask, both)
          return both.aborted ? "deny" : answer
        },
        appVersion: this.options.appVersion,
      })
    } catch (error) {
      if (!signal.aborted) io.emit({ type: "error", message: `${driver.name}: ${(error as Error)?.message ?? String(error)}` })
    } finally {
      closeBridge()
      if (this.turns.get(turn) === controller) this.turns.delete(turn)
    }
  }

  stop(turn: string) {
    this.turns.get(turn)?.abort()
  }

  /** The chat's own folder, when agents worked in one and it is still there. */
  async folderOf(chat: string): Promise<ChatFolder | null> {
    const kept = this.keptFolder(chat)
    if (!kept) return null
    const folder = path.join(this.options.folder, kept.name)
    const items = await contents(folder)
    return items && { path: shown(folder), items: items.length }
  }

  /** The chats on a project that agents worked in. */
  private chatsOf(project: string): string[] {
    return (this.db.prepare("SELECT chat FROM chat_folders WHERE project = ?").all(project) as { chat: string }[]).map((r) => r.chat)
  }

  /** The folders of a project's chats that agents left something in. */
  async projectFolders(project: string): Promise<ChatFolder[]> {
    const found = await Promise.all(this.chatsOf(project).map((chat) => this.folderOf(chat)))
    return found.filter((folder): folder is ChatFolder => !!folder && folder.items > 0)
  }

  /** A project was deleted: each of its chats is forgotten, their folders going to the Trash when `folders` (`forget`). */
  forgetProject(project: string, options: { folders?: boolean } = {}) {
    if (typeof project !== "string" || !project) return
    for (const chat of this.chatsOf(project)) this.forget(chat, { folder: !!options.folders })
  }

  /** A project moved to another place under a new id: its chats' folders are kept with it. */
  moveProject(from: string, to: string) {
    if (typeof from !== "string" || !from || typeof to !== "string" || !to) return
    this.db.prepare("UPDATE chat_folders SET project = ? WHERE project = ?").run(to, from)
  }

  /**
   * A chat was deleted: its sessions with the agents and the app's files for it go. Its folder goes to the Trash
   * when the user said so (`folder`), and simply goes when the agents left nothing in it; otherwise it stays, with
   * what they made, which is the user's.
   */
  forget(chat: string, options: { folder?: boolean } = {}) {
    if (typeof chat !== "string" || !chat) return
    const kept = this.keptFolder(chat)
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM agent_sessions WHERE chat = ?").run(chat)
      this.db.prepare("DELETE FROM chat_folders WHERE chat = ?").run(chat)
    })
    if (kept) this.clearing = this.clearing.then(() => this.clearFolder(path.join(this.options.folder, kept.name), !!options.folder))
    void rm(path.join(this.root, "chats", folder(chat)), { recursive: true, force: true })
  }

  /** A deleted chat's folder: gone when nothing is in it, else to the Trash when `trash`. */
  private async clearFolder(chatFolder: string, trash: boolean) {
    try {
      const items = await contents(chatFolder)
      if (items?.length === 0) {
        await rm(path.join(chatFolder, FINDER_FILE), { force: true })
        // Not `recursive`: a file put there meanwhile keeps it.
        await rmdir(chatFolder)
      } else if (items && trash) await this.options.trash(chatFolder)
    } catch (error) {
      console.error("Couldn't clear a deleted chat's folder", error)
    }
  }

  /** Once the folders of the chats deleted so far are cleared. */
  cleared(): Promise<void> {
    return this.clearing
  }

  close() {
    for (const controller of this.turns.values()) controller.abort()
    this.turns.clear()
    for (const driver of DRIVERS) driver.close?.()
    this.bridge.close()
  }
}
