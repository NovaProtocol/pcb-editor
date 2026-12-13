import { getFunctionName } from "convex/server"
import type { ConvexReactClient } from "convex/react"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { ChangesEvent, ModelFileStore } from "../../src"
import { askPatiently, cloudAddress, tokenRetryDelayMs } from "../renderer/cloud/client"
import { copyFiles, filesNamedIn, keptName } from "../renderer/cloud/copies"
import { MAX_BATCH_TEXT_BYTES } from "../renderer/cloud/files"
import { cloudStorage } from "../renderer/cloud/storage"

/**
 * The account's projects as the app reaches them: the hosted app's backend, here a stand-in that answers each function
 * by name, as the real client does, and whose subscriptions are updated by hand.
 */
class FakeBackend {
  calls: { kind: string; name: string; args: Record<string, unknown> }[] = []
  handlers = new Map<string, (args: Record<string, unknown>) => unknown>()
  watches: { name: string; args: Record<string, unknown>; value: unknown; listeners: Set<() => void> }[] = []
  connected = true

  on(name: string, handler: (args: Record<string, unknown>) => unknown) {
    this.handlers.set(name, handler)
    return this
  }

  private run(kind: string, ref: unknown, args: Record<string, unknown>) {
    const name = getFunctionName(ref as never)
    this.calls.push({ kind, name, args })
    const handler = this.handlers.get(name)
    if (!handler) return Promise.reject(new Error(`Could not find public function for '${name}'`))
    return Promise.resolve().then(() => handler(args))
  }

  query = (ref: unknown, args: Record<string, unknown>) => this.run("query", ref, args)
  mutation = (ref: unknown, args: Record<string, unknown>) => this.run("mutation", ref, args)
  action = (ref: unknown, args: Record<string, unknown>) => this.run("action", ref, args)

  watchQuery = (ref: unknown, args: Record<string, unknown>) => {
    const watch = { name: getFunctionName(ref as never), args, value: undefined as unknown, listeners: new Set<() => void>() }
    this.watches.push(watch)
    return {
      localQueryResult: () => watch.value,
      onUpdate: (listener: () => void) => {
        watch.listeners.add(listener)
        return () => watch.listeners.delete(listener)
      },
    }
  }

  /** The newest subscription to `name`, answered with `value`. */
  answer(name: string, value: unknown) {
    const watch = this.watches.filter((w) => w.name === name && w.listeners.size).at(-1)
    if (!watch) throw new Error(`No live subscription to ${name}`)
    watch.value = value
    for (const listener of [...watch.listeners]) listener()
  }

  connectionState = () => ({ isWebSocketConnected: this.connected, hasEverConnected: true })
  subscribeToConnectionState = () => () => {}

  get client() {
    return this as unknown as ConvexReactClient
  }
}

const SITE = "https://www.trycherryblossom.com"
const doc = (project: object) => JSON.stringify({ version: 9, project })

afterEach(() => vi.unstubAllGlobals())

describe("the account's projects", () => {
  test("a project kept in its row loads whole, and one shared by link is put on the list", async () => {
    const backend = new FakeBackend()
      .on("designs:get", ({ id }) => ({ id, content: doc({ name: "Board" }), revision: 4, formatVersion: 9, role: "editor", createdAt: 1, updatedAt: 2 }))
      .on("sharing:visit", () => null)
    const storage = cloudStorage(backend.client, { siteUrl: SITE })
    const project = await storage.load("p1")
    expect(project).toEqual({ id: "p1", content: doc({ name: "Board" }), revision: 4, formatVersion: 9, role: "editor", createdAt: 1, updatedAt: 2 })
    expect(backend.calls.map((c) => c.name)).toEqual(["designs:get", "sharing:visit"])
  })

  test("a project kept as a file and a log loads as its file with the batches since applied", async () => {
    const backend = new FakeBackend()
      .on("designs:get", ({ id }) => ({ id, base: { revision: 2, text: doc({ name: "Old", components: [] }) }, revision: 4, formatVersion: 9, role: "owner", createdAt: 1, updatedAt: 2 }))
      .on("designs:changes", ({ after }) => ({
        ok: true,
        role: "owner",
        revision: 4,
        reset: false,
        batches: [
          { revision: 3, clientId: "c", batch: 1, userId: "u", changes: JSON.stringify([{ kind: "set", set: [[["name"], "New"]] }]) },
          { revision: 4, clientId: "c", batch: 2, userId: "u", changes: JSON.stringify([{ kind: "set", set: [[["description"], "d"]] }]) },
        ].filter((b) => b.revision > (after as number)),
      }))
    const storage = cloudStorage(backend.client, { siteUrl: SITE })
    const project = await storage.load("p1")
    expect(JSON.parse(project!.content)).toEqual({ version: 9, project: { name: "New", components: [], description: "d" } })
    expect(project!.revision).toBe(4)
    // The owner's own project is not a visit.
    expect(backend.calls.some((c) => c.name === "sharing:visit")).toBe(false)
  })

  test("a batch goes as text, and its refusal comes back as the editor's", async () => {
    const backend = new FakeBackend().on("designs:push", ({ batch }) => (batch === 1 ? { ok: true, revision: 5 } : { ok: false, reason: "forbidden", message: undefined }))
    const storage = cloudStorage(backend.client, { siteUrl: SITE })
    const batch = { clientId: "tab", batch: 1, changes: [{ kind: "set" as const, set: [[["name"], "X"]] as [string[], string][] }], formatVersion: 9, componentCount: 3 }
    expect(await storage.push("p1", batch)).toEqual({ ok: true, revision: 5 })
    expect(backend.calls[0].args).toEqual({ id: "p1", clientId: "tab", batch: 1, changes: JSON.stringify(batch.changes), formatVersion: 9, componentCount: 3 })
    expect(await storage.push("p1", { ...batch, batch: 2 })).toEqual({ ok: false, reason: "forbidden" })
  })

  test("a batch too large for a log row is uploaded first, once however often it is resent", async () => {
    const uploads: string[] = []
    vi.stubGlobal("fetch", async (url: string) => {
      uploads.push(url)
      return Response.json({ storageId: `kg${uploads.length}` })
    })
    let answers = 0
    const backend = new FakeBackend()
      .on("designs:uploadUrl", () => "https://example.convex.cloud/api/storage/upload?token=t")
      .on("designs:push", () => {
        // The first answer is lost on the way back: the copy sends the batch again.
        if (answers++ === 0) throw new Error("Connection lost")
        return { ok: true, revision: 9 }
      })
    const storage = cloudStorage(backend.client, { siteUrl: SITE })
    const huge = "x".repeat(MAX_BATCH_TEXT_BYTES + 10)
    const batch = { clientId: "tab", batch: 7, changes: [{ kind: "set" as const, set: [[["description"], huge]] as [string[], string][] }], formatVersion: 9, componentCount: 0 }
    await expect(storage.push("p1", batch)).rejects.toThrow("Connection lost")
    expect(await storage.push("p1", batch)).toEqual({ ok: true, revision: 9 })
    expect(uploads).toHaveLength(1)
    const pushes = backend.calls.filter((c) => c.name === "designs:push")
    expect(pushes.map((p) => p.args.changesFile)).toEqual(["kg1", "kg1"])
    expect(pushes[0].args.changes).toBeUndefined()
  })

  test("a create too large for the account says so", async () => {
    const backend = new FakeBackend().on("designs:create", () => ({ ok: false, reason: "too_large", message: "A project can be at most 50 MB." }))
    const storage = cloudStorage(backend.client, { siteUrl: SITE })
    await expect(storage.create({ name: "n", description: "", componentCount: 0, content: doc({}), formatVersion: 9 })).rejects.toThrow(
      "Couldn't save the project: it is too large to store in your account. A project can be at most 50 MB.",
    )
  })

  test("an open project follows the log page by page, and hears of a reset or of the project gone", async () => {
    const backend = new FakeBackend()
    const storage = cloudStorage(backend.client, { siteUrl: SITE })
    const events: ChangesEvent[] = []
    const stop = storage.watchChanges("p1", 3, (e) => events.push(e), (e) => {
      throw e
    })
    expect(backend.watches.at(-1)!.args).toEqual({ id: "p1", after: 3 })
    backend.answer("designs:changes", { ok: true, role: "editor", revision: 5, reset: false, batches: [
      { revision: 4, clientId: "other", batch: 1, userId: "bob", changes: "[]" },
      { revision: 5, clientId: "other", batch: 2, userId: "bob", changes: null },
    ] })
    await Promise.resolve()
    expect(events).toEqual([{ type: "batches", role: "editor", revision: 5, batches: [
      { revision: 4, clientId: "other", batch: 1, userId: "bob", changes: [] },
      { revision: 5, clientId: "other", batch: 2, userId: "bob", changes: null },
    ] }])
    // It follows on from the last batch it handed over.
    expect(backend.watches.at(-1)!.args).toEqual({ id: "p1", after: 5 })
    // A dip in the session is not the project gone.
    backend.answer("designs:changes", { ok: false, reason: "signed_out" })
    expect(events).toHaveLength(1)
    backend.answer("designs:changes", { ok: false, reason: "not_found" })
    expect(events.at(-1)).toEqual({ type: "gone" })
    stop()
  })

  test("the Share dialog's links are the website's, which open anywhere", () => {
    const storage = cloudStorage(new FakeBackend().client, { siteUrl: SITE })
    expect(storage.sharing!.inviteUrl("tok")).toBe(`${SITE}/invite/tok`)
    expect(storage.sharing!.projectUrl!("p1")).toBe(`${SITE}/app/p/p1`)
  })

  test("presence waits for its first answer, so no one already there seems to arrive", () => {
    const backend = new FakeBackend()
    const storage = cloudStorage(backend.client, { siteUrl: SITE })
    const heard: unknown[] = []
    storage.presence!.watch("p1", (peers) => heard.push(peers), () => {})
    expect(heard).toEqual([])
    backend.answer("presence:list", [])
    expect(heard).toEqual([[]])
  })
})

describe("the backend's session", () => {
  const account = (tokens: (string | null)[], signedIn = () => true) => {
    const asked: boolean[] = []
    return {
      asked,
      accessToken: async (force?: boolean) => {
        asked.push(!!force)
        return tokens.shift() ?? null
      },
      state: async () => ({ user: signedIn() ? { id: "u", email: "a@b.c", name: "", pictureUrl: null } : null, signingIn: false, siteUrl: SITE }),
    }
  }

  test("a token that doesn't come is asked for again while the account is signed in, renewed only the first time", async () => {
    const a = account([null, null, "t"])
    const waits: number[] = []
    expect(await askPatiently(a, true, async (ms) => (waits.push(ms), false))).toBe("t")
    expect(a.asked).toEqual([true, false, false])
    expect(waits).toEqual([tokenRetryDelayMs(0), tokenRetryDelayMs(1)])
  })

  test("signed out, there is no token to wait for", async () => {
    const a = account([null], () => false)
    expect(await askPatiently(a, false, async () => false)).toBeNull()
  })

  test("the backend's address comes from the hosted app, and the last one known serves a start with no connection", async () => {
    const kept = new Map<string, string>()
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) })
    expect(await cloudAddress(async () => Response.json({ convexUrl: "https://a-1.convex.cloud" }))).toBe("https://a-1.convex.cloud")
    expect(
      await cloudAddress(async () => {
        throw new TypeError("offline")
      }),
    ).toBe("https://a-1.convex.cloud")
    kept.clear()
    await expect(cloudAddress(async () => new Response("", { status: 404 }))).rejects.toThrow("Couldn't reach Cherry Blossom")
  })
})

describe("a copy between this computer and the account", () => {
  const MODEL = "a".repeat(64)
  const PICTURE = "b".repeat(64)
  const MISSING = "c".repeat(64)
  const content = JSON.stringify({
    components: [
      { ref: "U1", model3d: { source: "file", id: MODEL, name: "board", format: "step" } },
      { ref: "U2", model3d: { source: "kicad", id: "9.0/x.step", name: "x", format: "step" } },
    ],
    drawings: [
      { type: "image", file: PICTURE },
      { type: "image", file: MISSING },
    ],
  })
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]).buffer

  test("names the files the project keeps outside itself, and keeps each under a name that says its kind", () => {
    expect([...filesNamedIn(content)]).toEqual([
      [MODEL, { name: "board", format: "step" }],
      [PICTURE, { name: undefined, format: undefined }],
      [MISSING, { name: undefined, format: undefined }],
    ])
    expect(keptName({ name: "board.stp", format: "step" }, new ArrayBuffer(0))).toBe("board.stp")
    expect(keptName({ name: "board", format: "step" }, new ArrayBuffer(0))).toBe("board.step")
    expect(keptName({}, PNG)).toBe("file.png")
    expect(keptName({}, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer)).toBe("file.jpg")
  })

  test("takes the files along for the copy, and leaves what the first place doesn't have", async () => {
    const asked: string[] = []
    const kept: { name: string; projectId?: string }[] = []
    const from: ModelFileStore = {
      put: async () => "",
      get: async (id, _signal, projectId) => (asked.push(`${id.slice(0, 1)}@${projectId}`), id === MISSING ? null : PNG),
    }
    const to: ModelFileStore = {
      put: async ({ name }, _signal, projectId) => (kept.push({ name, projectId }), ""),
      get: async () => null,
    }
    await copyFiles(content, { store: from, projectId: "original" }, { store: to, projectId: "copy" })
    expect(asked).toEqual(["a@original", "b@original", "c@original"])
    expect(kept).toEqual([
      { name: "board.step", projectId: "copy" },
      { name: "file.png", projectId: "copy" },
    ])
  })
})
