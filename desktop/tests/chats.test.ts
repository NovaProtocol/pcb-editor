import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { ChatSummary, ChatWrite } from "../../src/store/chats"
import { ChatStore } from "../main/chats"
import { migrate, MIGRATIONS, openState } from "../main/db"
import { desktopChats } from "../renderer/agents"
import type { DesktopChats } from "../shared/api"

let root: string
let file: string
const changed: string[] = []
// Windows won't delete a database that is still open, so every one a test opens is closed after it.
const handles: DatabaseSync[] = []
const track = (db: DatabaseSync) => (handles.push(db), db)
const open = (db = track(openState(file))) => ({ db, chats: new ChatStore(db, { changed: (project) => changed.push(project) }) })

const whole = (id: string, parts: string[], title = "add an LED", agent?: string): ChatWrite => ({
  id,
  title,
  createdAt: 1000,
  base: null,
  count: parts.length,
  parts: parts.map((content, index) => ({ index, content })),
  ...(agent && { agent }),
})

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "cb-chats-"))
  file = path.join(root, "state.sqlite")
  changed.length = 0
})

afterEach(async () => {
  for (const db of handles.splice(0)) if (db.isOpen) db.close()
  await rm(root, { recursive: true, force: true })
})

describe("the chats with the user's agents", () => {
  test("are there when the app opens again, newest first, each on its own project, with who it was carried on with", () => {
    const { db, chats } = open()
    const first = chats.save("p1", whole("chat-1", ["head", "first request"], "add an LED", "claude-code"))
    const second = chats.save("p1", whole("chat-2", ["head", "say hi"], "say hi", "codex"))
    chats.save("p2", whole("chat-3", ["head", "other"], "other"))
    expect(first.ok && second.ok).toBe(true)
    expect(changed).toEqual(["p1", "p1", "p2"])
    db.close()

    const again = open().chats
    expect(again.list("p1").map((c) => [c.title, c.agent])).toEqual([
      ["say hi", "codex"],
      ["add an LED", "claude-code"],
    ])
    expect(again.list("p2")).toEqual([expect.not.objectContaining({ agent: expect.anything() })])
    expect(again.load("p1", "chat-1")).toMatchObject({ id: "chat-1", title: "add an LED", createdAt: 1000, agent: "claude-code", parts: ["head", "first request"] })
    // Another project's chat isn't this one's.
    expect(again.load("p2", "chat-1")).toBeNull()
  })

  test("takes a save of the parts that changed on top of what it has, and turns one that is behind away", () => {
    const { chats } = open()
    const saved = chats.save("p1", whole("chat-1", ["head", "first", "gone"], "add an LED", "claude-code"))
    if (!saved.ok) throw new Error("not saved")
    // Carried on with Codex: who it is with follows, and a part past the count goes.
    const next = chats.save("p1", { id: "chat-1", title: "add an LED", createdAt: 1000, base: saved.updatedAt, count: 3, parts: [{ index: 1, content: "first, answered" }, { index: 2, content: "second" }], agent: "codex" })
    if (!next.ok) throw new Error("not saved")
    expect(next.updatedAt).toBeGreaterThan(saved.updatedAt)
    expect(chats.load("p1", "chat-1")).toMatchObject({ agent: "codex", parts: ["head", "first, answered", "second"] })
    const shorter = chats.save("p1", { id: "chat-1", title: "add an LED", createdAt: 1000, base: next.updatedAt, count: 2, parts: [{ index: 1, content: "first, again" }] })
    expect(shorter.ok).toBe(true)
    // A write that doesn't say who keeps who it was.
    expect(chats.load("p1", "chat-1")).toMatchObject({ agent: "codex", parts: ["head", "first, again"] })

    // Saved from where another window no longer is: that window writes the chat whole.
    expect(chats.save("p1", { ...whole("chat-1", ["x"]), base: saved.updatedAt, parts: [] })).toEqual({ ok: false, reason: "stale" })
    expect(chats.save("p1", { ...whole("chat-new", ["x"]), base: 1 })).toEqual({ ok: false, reason: "stale" })
    // Parts numbered wrong, a bad chat id or agent, a chat of another project, one too big.
    expect(chats.save("p1", { ...whole("chat-9", ["head"]), count: 2 })).toEqual({ ok: false, reason: "invalid" })
    expect(chats.save("p1", whole("../away", ["head"]))).toEqual({ ok: false, reason: "invalid" })
    expect(chats.save("p1", whole("chat-9", ["head"], "x", "Not An Agent!"))).toEqual({ ok: false, reason: "invalid" })
    expect(chats.save("p2", whole("chat-1", ["head"]))).toEqual({ ok: false, reason: "not_found" })
    expect(chats.save("p1", whole("chat-big", ["x".repeat(8_000_001)]))).toEqual({ ok: false, reason: "too_large" })
    // Written whole: what was there goes.
    const rewritten = chats.save("p1", whole("chat-1", ["only"]))
    expect(rewritten.ok).toBe(true)
    expect(chats.load("p1", "chat-1")!.parts).toEqual(["only"])
    expect(chats.list("p1").map((c) => c.id)).toEqual(["chat-1"])
  })

  test("lists the newest first even when saved within one millisecond", () => {
    const { chats } = open()
    vi.spyOn(Date, "now").mockReturnValue(5_000)
    try {
      for (const id of ["a", "b", "c"]) chats.save("p1", whole(id, ["head"]))
      expect(chats.list("p1").map((c) => c.id)).toEqual(["c", "b", "a"])
    } finally {
      vi.restoreAllMocks()
    }
  })

  test("deletes a chat, and all of a project's with it, and moves them with a project that moves", () => {
    const { chats } = open()
    chats.save("p1", whole("chat-1", ["head", "a"]))
    chats.save("p1", whole("chat-2", ["head"]))
    chats.save("p2", whole("chat-3", ["head"]))
    chats.remove("p2", "chat-1")
    expect(chats.list("p1")).toHaveLength(2)

    changed.length = 0
    chats.remove("p1", "chat-1")
    expect(chats.list("p1").map((c) => c.id)).toEqual(["chat-2"])
    expect(chats.load("p1", "chat-1")).toBeNull()
    chats.moveProject("p1", "cloud-1")
    expect(chats.list("p1")).toEqual([])
    expect(chats.load("cloud-1", "chat-2")).toMatchObject({ parts: ["head"] })
    chats.removeProject("cloud-1")
    expect(chats.list("cloud-1")).toEqual([])
    expect(changed).toEqual(["p1", "p1", "cloud-1", "cloud-1"])
    expect(open().chats.list("p2").map((c) => c.id)).toEqual(["chat-3"])
  })
})

describe("the app's state database", () => {
  test("runs each step once, in order, and refuses one a newer app wrote", () => {
    const db = new DatabaseSync(":memory:")
    const steps = ["CREATE TABLE a (x INTEGER)", "CREATE TABLE b (y INTEGER)"]
    migrate(db, steps.slice(0, 1))
    migrate(db, steps)
    migrate(db, steps)
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all().map((r) => r.name)).toEqual(["a", "b"])
    expect(() => migrate(db, steps.slice(0, 1))).toThrow(/newer version/)
    // A step that fails leaves nothing of itself.
    expect(() => migrate(db, [...steps, "CREATE TABLE c (z INTEGER); CREATE TABLE a (x INTEGER)"])).toThrow()
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 2 })
    expect(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'c'").get()).toEqual({ n: 0 })
  })

  test("leaves a database it can't read as it is, and keeps the chats in memory instead", async () => {
    const newer = new DatabaseSync(file)
    newer.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`)
    newer.close()
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const { chats } = open()
      expect(chats.save("p1", whole("chat-1", ["head"])).ok).toBe(true)
      expect(track(new DatabaseSync(file)).prepare("PRAGMA user_version").get()).toEqual({ user_version: MIGRATIONS.length + 1 })
      const broken = path.join(root, "broken.sqlite")
      await writeFile(broken, "not a database")
      expect(new ChatStore(track(openState(broken))).list("p1")).toEqual([])
      expect(error).toHaveBeenCalledTimes(2)
    } finally {
      error.mockRestore()
    }
  })
})

describe("the panel's chats in a window of the app", () => {
  test("follow every window's saves, the last list asked for being the one shown", async () => {
    let onChanged: () => void = () => {}
    const answers: ((list: ChatSummary[]) => void)[] = []
    const api: DesktopChats = {
      list: () => new Promise((resolve) => answers.push(resolve)),
      load: async () => null,
      save: async () => ({ ok: true, updatedAt: 1 }),
      remove: async () => {},
      onChanged: (_project, listener) => {
        onChanged = listener
        return () => (onChanged = () => {})
      },
    }
    const shown: string[][] = []
    const stop = desktopChats(api).watch("p1", (list) => shown.push((list ?? []).map((c) => c.id)), () => {})
    const chat = (id: string): ChatSummary => ({ id, title: id, createdAt: 1, updatedAt: 1 })
    answers[0]([chat("a")])
    await vi.waitFor(() => expect(shown).toEqual([["a"]]))

    // Two saves in quick succession: the first list comes back last, and is behind.
    onChanged()
    onChanged()
    answers[2]([chat("c"), chat("b"), chat("a")])
    answers[1]([chat("b"), chat("a")])
    await vi.waitFor(() => expect(shown).toEqual([["a"], ["c", "b", "a"]]))

    stop()
    onChanged()
    expect(answers).toHaveLength(3)
  })
})
