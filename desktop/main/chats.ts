import type { DatabaseSync } from "node:sqlite"
import { applyChatWrite, type ChatSaveOutcome, type ChatSummary, type ChatWrite, type StoredChat } from "../../src/store/chats"
import { reclaim, transaction } from "./db"

// The chats with the user's own agents, on any project, this computer's or the account's, so the AI panel's history is
// there when the app opens again (`AgentSource.chats`, `ChatSource` in `src/store/chats.ts`). Sakura's chats are the
// account's, kept with the project there. Each chat is a row of the state database (`db.ts`), with its project, who it
// is with, its title and dates, and the chat file's parts (`src/ai/chatFile.ts`) a row each, kept as they come and never
// read here. A save writes the parts that changed, in one transaction. The agent's own side of the conversation is the
// agent's, in its own storage, carried on through its session (`agents/manager.ts`).

/** Past what the editor ever writes (`MAX_CHAT_FILE_BYTES`, 2 MB), with room: anything bigger isn't a chat. */
const MAX_BYTES = 8_000_000
const MAX_TITLE = 200

export interface ChatStoreOptions {
  /** A project's chats changed: one was saved, deleted or moved. */
  changed?(project: string): void
}

const isChatId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id)
const isProjectId = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 1000
const isAgent = (agent: unknown): agent is string => typeof agent === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(agent)

interface Row {
  id: string
  project: string
  agent: string | null
  title: string
  created_at: number
  updated_at: number
}

const summaryOf = (row: Row): ChatSummary => ({ id: row.id, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at, ...(row.agent && { agent: row.agent }) })

export class ChatStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly options: ChatStoreOptions = {},
  ) {}

  /** A project's chats, newest first. */
  list(project: string): ChatSummary[] {
    if (!isProjectId(project)) return []
    const rows = this.db.prepare("SELECT * FROM chats WHERE project = ? ORDER BY updated_at DESC").all(project) as unknown as Row[]
    return rows.map(summaryOf)
  }

  /** One chat, or null when it is gone (or on another project). */
  load(project: string, chat: string): StoredChat | null {
    if (!isProjectId(project) || !isChatId(chat)) return null
    const row = this.row(chat)
    if (!row || row.project !== project) return null
    return { ...summaryOf(row), parts: this.parts(chat) }
  }

  /** A save, on top of what is stored at `write.base`, as `ChatSource.save` says. */
  save(project: string, write: ChatWrite): ChatSaveOutcome {
    if (!isProjectId(project) || !write || !isChatId(write.id) || typeof write.title !== "string" || typeof write.createdAt !== "number" || !Array.isArray(write.parts)) {
      return { ok: false, reason: "invalid" }
    }
    if (write.agent !== undefined && !isAgent(write.agent)) return { ok: false, reason: "invalid" }
    const outcome = transaction(this.db, (): ChatSaveOutcome => {
      const previous = this.row(write.id)
      if (previous && previous.project !== project) return { ok: false, reason: "not_found" }
      if (write.base !== null && previous?.updated_at !== write.base) return { ok: false, reason: "stale" }
      const parts = applyChatWrite(write.base !== null ? this.parts(write.id) : null, write)
      if (!parts) return { ok: false, reason: "invalid" }
      if (parts.reduce((n, part) => n + Buffer.byteLength(part), 0) > MAX_BYTES) return { ok: false, reason: "too_large" }
      // After every other save on the project, so the newest chat is first even within one millisecond.
      const { last } = this.db.prepare("SELECT max(updated_at) AS last FROM chats WHERE project = ?").get(project) as { last: number | null }
      const updatedAt = Math.max(Date.now(), (last ?? 0) + 1)
      this.db
        .prepare(
          `INSERT INTO chats (id, project, agent, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET agent = coalesce(excluded.agent, agent), title = excluded.title, updated_at = excluded.updated_at`,
        )
        .run(write.id, project, write.agent ?? null, write.title.slice(0, MAX_TITLE), write.createdAt, updatedAt)
      // Written whole: every part, in place of what was there. Else the parts it names, on top of the rest.
      if (write.base === null) this.db.prepare("DELETE FROM chat_parts WHERE chat = ?").run(write.id)
      else this.db.prepare("DELETE FROM chat_parts WHERE chat = ? AND idx >= ?").run(write.id, parts.length)
      const put = this.db.prepare("INSERT INTO chat_parts (chat, idx, content) VALUES (?, ?, ?) ON CONFLICT (chat, idx) DO UPDATE SET content = excluded.content")
      const written = write.base === null ? parts.map((content, index) => ({ index, content })) : write.parts
      for (const { index, content } of written) put.run(write.id, index, content)
      return { ok: true, updatedAt }
    })
    if (outcome.ok) this.options.changed?.(project)
    return outcome
  }

  remove(project: string, chat: string) {
    if (!isProjectId(project) || !isChatId(chat)) return
    const { changes } = this.db.prepare("DELETE FROM chats WHERE id = ? AND project = ?").run(chat, project)
    if (!changes) return
    reclaim(this.db)
    this.options.changed?.(project)
  }

  /** A project was deleted: its chats go with it. */
  removeProject(project: string) {
    if (!isProjectId(project)) return
    const { changes } = this.db.prepare("DELETE FROM chats WHERE project = ?").run(project)
    if (!changes) return
    reclaim(this.db)
    this.options.changed?.(project)
  }

  /** A project moved to another place under a new id (from this computer to the account): its chats follow it. */
  moveProject(from: string, to: string) {
    if (!isProjectId(from) || !isProjectId(to) || from === to) return
    const { changes } = this.db.prepare("UPDATE chats SET project = ? WHERE project = ?").run(to, from)
    if (!changes) return
    this.options.changed?.(from)
    this.options.changed?.(to)
  }

  private row(chat: string): Row | null {
    return (this.db.prepare("SELECT * FROM chats WHERE id = ?").get(chat) as unknown as Row | undefined) ?? null
  }

  private parts(chat: string): string[] {
    return (this.db.prepare("SELECT content FROM chat_parts WHERE chat = ? ORDER BY idx").all(chat) as { content: string }[]).map((p) => p.content)
  }
}
