import type { MeResponse } from "@cherryblossom/api-contract"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CHAT_FILE_FORMAT, chatTitle, parseChat, serializeChat, TRIMMED_RESULT, UNFINISHED_RESULT, type ChatConversation } from "../src/ai/chatFile"
import { chatHistory } from "../src/ai/agentRun"
import type { Attachment } from "../src/ai/attachments"
import { connectAgents, useAgents, type AgentInfo, type AgentRequest } from "../src/ai/agents"
import { clearHistory } from "../src/ai/copilot"
import { connectManagedAi, type ChatMessage } from "../src/ai/managedAi"
import { OMITTED } from "../src/ai/vision/messages"
import { createProject } from "../src/model/ops"
import { useAccount } from "../src/store/accountStore"
import { memoryChats, type ChatSource, type ChatWrite } from "../src/store/chats"
import { activeEntries, askCopilot, chatSaves, CHECKPOINT_MS, takeSakuraHandover, useCopilot, type Entry } from "../src/store/copilotStore"
import { connectProjectStorage, useProjectStore } from "../src/store/projectStore"
import type { ProjectStorage } from "../src/store/storage"
import { DEFAULT_SETTINGS } from "../src/store/settings"
import { useUi } from "../src/store/uiStore"

/**
 * Sakura's chats: several per project, kept (here in the page, the harness's way; the website's in the account), listed
 * newest first, and carried on later with what the model was told, as files the editor writes (`ai/chatFile.ts`).
 */

const user = (text: string, id = 1): Entry => ({ kind: "user", id, text })
const conversation = (messages: ChatMessage[]): ChatConversation => ({ id: "trace-1", messages })
const picture = "data:image/png;base64," + "A".repeat(4000)

const head = (conversationId = "x", version = 1) => JSON.stringify({ format: CHAT_FILE_FORMAT, version, conversationId })
const bytes = (parts: string[]) => parts.reduce((n, part) => n + new TextEncoder().encode(part).byteLength, 0)

describe("the chat file", () => {
  it("is a header and a part per request, leaves the pictures and all but each request's last reasoning out, and reads back what it wrote", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "add an LED" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "look", arguments: "{}" } }], reasoning_details: [{ type: "reasoning.text", text: "old" }] },
      { role: "tool", tool_call_id: "c1", content: "Looked." },
      { role: "user", content: [{ type: "text", text: "The picture." }, { type: "image_url", image_url: { url: picture } }, { type: "image_url", image_url: { url: picture } }] },
      { role: "assistant", content: "Done.", reasoning_details: [{ type: "reasoning.text", text: "first's last" }] },
      { role: "user", content: "thanks" },
      { role: "assistant", content: "Welcome.", reasoning_details: [{ type: "reasoning.text", text: "second's last" }] },
    ]
    const entries: Entry[] = [
      user("add an LED"),
      { kind: "tool", id: 2, toolId: "c1", label: "Looked", status: "ok", changed: false },
      { kind: "assistant", id: 3, text: "Done." },
      user("thanks", 4),
      { kind: "assistant", id: 5, text: "Welcome." },
    ]
    const parts = serializeChat(entries, conversation(messages))
    expect(parts).toHaveLength(3)
    expect(parts.join("")).not.toContain("base64")
    expect(JSON.parse(parts[0])).toEqual({ format: CHAT_FILE_FORMAT, version: 1, conversationId: "trace-1" })
    // Entry ids are the tab's own, and stay out of the file.
    expect(JSON.parse(parts[2])).toEqual({ entries: entries.slice(3).map(({ id: _, ...e }) => e), messages: messages.slice(5) })

    const read = parseChat(parts)!
    expect(read.entries).toEqual(entries)
    expect(read.conversation.id).toBe("trace-1")
    expect(read.conversation.messages[1]).not.toHaveProperty("reasoning_details")
    expect(read.conversation.messages[3]).toEqual({ role: "user", content: [{ type: "text", text: "The picture." }, { type: "text", text: OMITTED }] })
    expect(read.conversation.messages[4]).toMatchObject({ reasoning_details: [{ text: "first's last" }] })
    expect(read.conversation.messages[6]).toMatchObject({ reasoning_details: [{ text: "second's last" }] })
    // The tab's own copy keeps its pictures.
    expect(JSON.stringify(messages)).toContain("base64")
    // Read back and written again, it is the same parts: a chat opened later sends nothing it didn't change.
    expect(serializeChat(read.entries, read.conversation)).toEqual(parts)
  })

  it("leaves a request's part as it was when the next one starts", () => {
    const first: ChatMessage[] = [
      { role: "user", content: "add an LED" },
      { role: "assistant", content: "Added D1.", reasoning_details: [{ type: "reasoning.text", text: "thinking" }] },
    ]
    const before = serializeChat([user("add an LED"), { kind: "assistant", id: 2, text: "Added D1." }], conversation(first))
    const after = serializeChat(
      [user("add an LED"), { kind: "assistant", id: 2, text: "Added D1." }, user("now a resistor", 3)],
      conversation([...first, { role: "user", content: "now a resistor" }]),
    )
    expect(after.slice(0, 2)).toEqual(before)
    expect(after).toHaveLength(3)
  })

  it("gives a call still running when it was saved a result, so a chat kept mid-request carries on", () => {
    const call = (id: string) => ({ id, type: "function" as const, function: { name: "route_pcb", arguments: "{}" } })
    const messages: ChatMessage[] = [
      { role: "user", content: "route it" },
      { role: "assistant", content: null, tool_calls: [call("c1"), call("c2"), call("c3")] },
      { role: "tool", tool_call_id: "c1", content: "Routed 12 of 14." },
    ]
    const read = parseChat(serializeChat([user("route it")], conversation(messages)))!
    expect(read.conversation.messages.slice(2)).toEqual([
      { role: "tool", tool_call_id: "c1", content: "Routed 12 of 14." },
      { role: "tool", tool_call_id: "c2", content: UNFINISHED_RESULT },
      { role: "tool", tool_call_id: "c3", content: UNFINISHED_RESULT },
    ])
    // The tab's own conversation is the request as it stands: its results come as its calls end.
    expect(messages).toHaveLength(3)
  })

  it("fits a long chat: the oldest tool results go first, then the oldest requests, every call keeps its result, and no part moves", () => {
    const request = (n: number): ChatMessage[] => [
      { role: "user", content: `request ${n}` },
      { role: "assistant", content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: "get_design", arguments: "{}" } }] },
      { role: "tool", tool_call_id: `c${n}`, content: `design ${n} `.repeat(2000) },
      { role: "assistant", content: `Answer ${n}.` },
    ]
    const messages = [1, 2, 3, 4].flatMap(request)
    const entries = [1, 2, 3, 4].map((n) => user(`request ${n}`, n))
    const full = serializeChat(entries, conversation(messages), Infinity)

    // Room for two results of four: the two oldest are shortened, and nothing else changes.
    const fitted = serializeChat(entries, conversation(messages), bytes(full) - 30_000)
    expect(bytes(fitted)).toBeLessThanOrEqual(bytes(full) - 30_000)
    const two = parseChat(fitted)!
    const results = two.conversation.messages.filter((m) => m.role === "tool").map((m) => m.content)
    expect(results.map((r) => r === TRIMMED_RESULT)).toEqual([true, true, false, false])
    expect(two.entries).toHaveLength(4)
    expect(fitted.slice(3)).toEqual(full.slice(3))

    // Room for less than the requests themselves: the oldest leave what the model is told, whole, starting at a request.
    const tight = serializeChat(entries, conversation(messages), 1_200)
    expect(bytes(tight)).toBeLessThanOrEqual(1_200)
    expect(tight).toHaveLength(full.length)
    const kept = parseChat(tight)!.conversation.messages
    expect(kept[0]).toEqual({ role: "user", content: expect.stringMatching(/^request \d$/) })
    expect(kept.length).toBeLessThan(messages.length)
    const calls = kept.flatMap((m) => (m.role === "assistant" ? (m.tool_calls ?? []).map((c) => c.id) : []))
    const answered = new Set(kept.flatMap((m) => (m.role === "tool" ? [m.tool_call_id] : [])))
    expect(calls.every((id) => answered.has(id))).toBe(true)
  })

  it("reads nothing but a chat file of its version or older, and what was under way when it was written is over", () => {
    expect(parseChat([])).toBeNull()
    expect(parseChat(["not json"])).toBeNull()
    expect(parseChat([JSON.stringify({ format: "cherryblossom.project", version: 1 })])).toBeNull()
    expect(parseChat([head("x", 99)])).toBeNull()
    expect(parseChat([head(), "{}"])).toBeNull()
    expect(parseChat([head(), "not json"])).toBeNull()
    const read = parseChat([
      head(),
      JSON.stringify({
        entries: [
          { kind: "tool", id: 1, toolId: "c1", label: "Routing", status: "running", changed: false },
          { kind: "plan", id: 2, plan: { blocks: [], left: [] }, status: "applying" },
        ],
        messages: [],
      }),
      JSON.stringify({ entries: [{ kind: "plan", id: 3, plan: { blocks: [], left: [] }, status: "pending" }, { kind: "mystery", id: 4 }], messages: [] }),
    ])!
    expect(read.entries.map((e) => ("status" in e ? e.status : e.kind))).toEqual(["error", "cancelled", "pending"])
  })

  it("reads a limit notice saved before the offer named its plan as the plan it meant", () => {
    const notice = (upgrade: unknown) => ({ kind: "error", text: "Limit reached.", offer: { upgrade, buyCredits: true } })
    const read = parseChat([head(), JSON.stringify({ entries: [notice(true), notice(false), notice("Max")], messages: [] })])!
    expect(read.entries.map((e) => e.kind === "error" && e.offer?.upgrade)).toEqual(["Ultra", null, "Max"])
  })

  it("says who the chat was last carried on with, where the host runs the user's own agents", () => {
    const parts = serializeChat([user("add an LED")], { ...conversation([]), agent: "opencode" })
    expect(JSON.parse(parts[0])).toEqual({ format: CHAT_FILE_FORMAT, version: 1, conversationId: "trace-1", agent: "opencode" })
    expect(parseChat(parts)!.conversation.agent).toBe("opencode")
    expect(parseChat(serializeChat([user("add an LED")], conversation([])))!.conversation).not.toHaveProperty("agent")
  })

  it("is titled by its first request, on one line", () => {
    expect(chatTitle([])).toBe("New chat")
    expect(chatTitle([{ kind: "assistant", id: 1, text: "Hi" }, user("  add a\n3.3 V  regulator ", 2)])).toBe("add a 3.3 V regulator")
    const long = chatTitle([user("x".repeat(200))])
    expect(long).toHaveLength(80)
    expect(long.endsWith("…")).toBe(true)
  })
})

const account: MeResponse = {
  user: { id: "user_1", email: "a@b.c", name: "A" },
  plan: { tier: "pro", name: "Pro", managedAi: true, allowedModels: ["vendor/large"] },
  limits: { maxTokensPerRequest: 64000, monthlyTokens: 4_000_000 },
  usage: { monthlyTokens: 0, monthResetsAt: null },
  credits: { available: true, balance: 0, balanceCents: 0, autoRefill: false, refilling: false },
}

const sse = (...chunks: object[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } })

const reply = (text: string) =>
  new Response(
    [{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n",
    { status: 200, headers: { "content-type": "text/event-stream" } },
  )

interface Sent {
  messages: { role: string; content: unknown }[]
  trace: string
}

let sent: Sent[] = []
let replies: string[] = []
let projectId = ""
let unwatch = () => {}
/** Where the chats are kept, as the website's account would keep them, and every save sent to it. */
let source: ChatSource
let writes: ChatWrite[] = []

const store = () => useCopilot.getState()
const shown = () => (activeEntries(store(), projectId) ?? []).map((e) => (e.kind === "user" || e.kind === "assistant" ? `${e.kind}: ${e.text}` : e.kind))
const listed = () => (store().chats[projectId] ?? []).map((c) => c.title)

/** Send a message to the chat shown, and wait for Sakura's answer and the chat's save. */
async function ask(text: string, answer: string) {
  replies.push(answer)
  store().send(projectId, text)
  await vi.waitFor(() => expect(store().runningProject).toBeNull())
  await chatSaves()
}

/** A new tab: nothing of the chats in memory, only what storage has. */
function reloadTab() {
  for (const id of Object.keys(store().threads)) clearHistory(id)
  useCopilot.setState({ threads: {}, active: {} })
}

beforeEach(() => {
  sent = []
  replies = []
  connectManagedAi({ getAccessToken: async () => "token-1" })
  useAccount.setState({ status: "ready", account, error: null })
  useUi.setState({ settings: { ...DEFAULT_SETTINGS } })
  useCopilot.setState({ threads: {}, active: {}, chats: {}, opening: null, runningProject: null, runningChat: null, controller: null, cleanup: null })
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body)) as { messages: Sent["messages"] }
    sent.push({ messages: body.messages, trace: (init.headers as Record<string, string>)["x-trace-id"] })
    const next = replies.shift()
    if (next === undefined) throw new Error("unexpected request")
    return reply(next)
  })
  const project = createProject("chats")
  useProjectStore.getState().open(project)
  projectId = project.id
  source = memoryChats()
  writes = []
  const recorded: ChatSource = { ...source, save: (id, chat) => (writes.push(chat), source.save(id, chat)) }
  connectProjectStorage({ chats: recorded } as unknown as ProjectStorage)
  unwatch = store().watchChats(projectId)
})

afterEach(() => {
  unwatch()
  connectProjectStorage(null)
  vi.unstubAllGlobals()
  connectManagedAi(null)
})

describe("Sakura's chats", () => {
  it("keeps every chat of a project, newest first, and carries an old one on with what the model was told", async () => {
    await ask("add an LED", "Added D1.")
    expect(listed()).toEqual(["add an LED"])
    const ledTrace = sent[0].trace

    store().newChat(projectId)
    expect(shown()).toEqual([])
    await ask("say hi", "Hi.")
    // A new chat is a new conversation: the model hears nothing of the first.
    expect(sent[1].messages.map((m) => m.content)).not.toContain("add an LED")
    expect(sent[1].trace).not.toBe(ledTrace)
    expect(listed()).toEqual(["say hi", "add an LED"])

    reloadTab()
    const led = store().chats[projectId]!.find((c) => c.title === "add an LED")!
    expect(await store().openChat(projectId, led.id)).toBeNull()
    expect(shown()).toEqual(["user: add an LED", "assistant: Added D1."])

    await ask("now a resistor", "Added R1.")
    expect(sent[2].messages.map((m) => [m.role, m.content])).toEqual([
      ["system", expect.anything()],
      ["user", "add an LED"],
      ["assistant", "Added D1."],
      ["user", "now a resistor"],
    ])
    // The same conversation as before: one trace, and the provider's cache key.
    expect(sent[2].trace).toBe(ledTrace)
    expect(listed()).toEqual(["add an LED", "say hi"])
    expect(shown()).toEqual(["user: add an LED", "assistant: Added D1.", "user: now a resistor", "assistant: Added R1."])
  })

  it("lists a chat from its first message, and leaves a new chat nothing was said in unlisted", async () => {
    replies.push("Thinking it over.")
    store().send(projectId, "route the board")
    // Listed before Sakura answers.
    await vi.waitFor(() => expect(listed()).toEqual(["route the board"]))
    await vi.waitFor(() => expect(store().runningProject).toBeNull())
    await chatSaves()
    const chats = Object.keys(store().threads).length
    store().newChat(projectId)
    store().newChat(projectId)
    expect(listed()).toEqual(["route the board"])
    expect(Object.keys(store().threads)).toHaveLength(chats)
  })

  it("shows another chat while one runs, and keeps the answer in the chat it was asked in", async () => {
    await ask("first", "One.")
    const first = store().active[projectId]
    store().newChat(projectId)
    let answer: (r: Response) => void = () => {}
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
      sent.push({ messages: JSON.parse(String(init.body)).messages, trace: "" })
      return new Promise<Response>((resolve) => (answer = resolve))
    })
    store().send(projectId, "second")
    const second = store().active[projectId]
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(await store().openChat(projectId, first)).toBeNull()
    // The running chat can't be deleted from under it.
    await store().deleteChat(projectId, second)
    expect(store().threads[second]).toBeDefined()
    answer(reply("Two."))
    await vi.waitFor(() => expect(store().runningProject).toBeNull())
    await chatSaves()
    expect(shown()).toEqual(["user: first", "assistant: One."])
    expect(store().threads[second].entries.map((e) => e.kind === "assistant" && e.text).filter(Boolean)).toEqual(["Two."])
  })

  it("saves a long request as it goes, so a tab closed midway keeps what Sakura did", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const turns: ((r: Response) => void)[] = []
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
        sent.push({ messages: JSON.parse(String(init.body)).messages, trace: "" })
        return new Promise<Response>((resolve) => turns.push(resolve))
      })
      const lookAround = (id: string) =>
        sse(
          { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name: "get_design", arguments: "{}" } }] } }] },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        )
      store().send(projectId, "route the board")
      const chatId = store().active[projectId]
      await vi.waitFor(() => expect(turns).toHaveLength(1))
      await chatSaves()
      const saves = writes.length
      // A first round soon after: not saved again.
      turns[0](lookAround("c1"))
      await vi.waitFor(() => expect(turns).toHaveLength(2))
      await chatSaves()
      expect(writes).toHaveLength(saves)
      // A round past the checkpoint's time: saved as it stands, the request's own part alone.
      vi.setSystemTime(Date.now() + CHECKPOINT_MS)
      turns[1](lookAround("c2"))
      await vi.waitFor(() => expect(turns).toHaveLength(3))
      await chatSaves()
      expect(writes).toHaveLength(saves + 1)
      expect(writes.at(-1)!.parts.map((p) => p.index)).toEqual([1])
      expect(store().runningChat).toBe(chatId)

      // The tab is gone: storage has the request so far, a conversation the model takes.
      const kept = parseChat((await source.load(projectId, chatId))!.parts)!
      expect(kept.entries.map((e) => e.kind)).toEqual(["user", "tool", "tool"])
      const roles = kept.conversation.messages.map((m) => m.role)
      expect(roles).toEqual(["user", "assistant", "tool", "assistant", "tool"])
      turns[2](reply("Done."))
      await vi.waitFor(() => expect(store().runningProject).toBeNull())
      await chatSaves()
    } finally {
      vi.useRealTimers()
    }
  })

  it("takes a message in a new chat while another chat is still being read", async () => {
    await ask("add an LED", "Added D1.")
    const led = store().active[projectId]
    reloadTab()
    // Storage is slow to give the chat back: the user starts a new chat meanwhile.
    let release: () => void = () => {}
    const slow: ChatSource = { ...source, load: (id, chatId) => new Promise((resolve) => (release = () => resolve(source.load(id, chatId)))) }
    connectProjectStorage({ chats: slow } as unknown as ProjectStorage)
    const opened = store().openChat(projectId, led)
    expect(store().opening).toBe(led)
    store().newChat(projectId)
    await ask("say hi", "Hi.")
    expect(shown()).toEqual(["user: say hi", "assistant: Hi."])
    release()
    expect(await opened).toBeNull()
    expect(store().opening).toBeNull()
    // The chat read late is kept, and the one shown stays shown.
    expect(store().threads[led].entries.map((e) => e.kind)).toEqual(["user", "assistant"])
    expect(shown()).toEqual(["user: say hi", "assistant: Hi."])
  })

  it("deletes a chat for good, and says so when it is opened from an old list", async () => {
    await ask("add an LED", "Added D1.")
    const chatId = store().active[projectId]
    const list = store().chats[projectId]!
    await store().deleteChat(projectId, chatId)
    expect(listed()).toEqual([])
    expect(store().active[projectId]).toBeUndefined()
    expect(shown()).toEqual([])

    useCopilot.setState((s) => ({ chats: { ...s.chats, [projectId]: list } }))
    expect(await store().openChat(projectId, chatId)).toBe("That chat is gone.")
    expect(store().active[projectId]).toBeUndefined()
    expect(store().opening).toBeNull()
  })

  it("saves what changed: the request added and its answer, never the requests before", async () => {
    await ask("add an LED", "Added D1.")
    // A new chat is written whole: its header and its first request.
    expect(writes.map((w) => [w.base === null, w.count, w.parts.map((p) => p.index)])).toEqual([
      [true, 2, [0, 1]],
      [false, 2, [1]],
    ])
    writes = []
    await ask("now a resistor", "Added R1.")
    await ask("and a capacitor", "Added C1.")
    expect(writes.map((w) => [w.base === null, w.count, w.parts.map((p) => p.index)])).toEqual([
      [false, 3, [2]],
      [false, 3, [2]],
      [false, 4, [3]],
      [false, 4, [3]],
    ])
    const chatId = store().active[projectId]
    expect((await source.load(projectId, chatId))!.parts).toEqual(store().threads[chatId].stored)

    // Opened again in a new tab and carried on: still only the request added.
    reloadTab()
    writes = []
    expect(await store().openChat(projectId, chatId)).toBeNull()
    await ask("and a diode", "Added D2.")
    expect(writes.map((w) => w.parts.map((p) => p.index))).toEqual([[4], [4]])
    const stored = (await source.load(projectId, chatId))!
    expect(parseChat(stored.parts)!.entries.filter((e) => e.kind === "user").map((e) => e.kind === "user" && e.text)).toEqual([
      "add an LED",
      "now a resistor",
      "and a capacitor",
      "and a diode",
    ])
  })

  it("writes a chat whole when it was carried on elsewhere since this tab saved it: the last write wins", async () => {
    await ask("add an LED", "Added D1.")
    const chatId = store().active[projectId]
    // Another tab or device writes the chat meanwhile.
    const elsewhere = serializeChat([user("something else")], conversation([{ role: "user", content: "something else" }]))
    expect(await source.save(projectId, { id: chatId, title: "something else", createdAt: 0, base: null, count: 2, parts: elsewhere.map((content, index) => ({ index, content })) })).toMatchObject({ ok: true })
    writes = []
    await ask("now a resistor", "Added R1.")
    // Refused as stale, then written whole, then carried on from there.
    expect(writes.map((w) => [w.base === null, w.parts.map((p) => p.index)])).toEqual([
      [false, [2]],
      [true, [0, 1, 2]],
      [false, [2]],
    ])
    const stored = (await source.load(projectId, chatId))!
    expect(stored.parts).toEqual(store().threads[chatId].stored)
    expect(parseChat(stored.parts)!.entries.map((e) => e.kind === "user" && e.text).filter(Boolean)).toEqual(["add an LED", "now a resistor"])
  })
})

describe("a chat with an agent of the user's own", () => {
  afterEach(() => connectAgents(null))

  it("is kept with the agent it was carried on with, and opened again goes on with that agent's session", async () => {
    const requests: AgentRequest[] = []
    connectAgents({
      watch: (listener) => {
        listener([
          { id: "claude-code", name: "Claude Code", status: "ready", models: [] },
          { id: "opencode", name: "OpenCode", status: "ready", models: [] },
        ])
        return () => {}
      },
      refresh: () => {},
      run: async (request, handlers) => {
        requests.push(request)
        handlers.onEvent({ type: "text", delta: "Done." })
      },
    })
    await vi.waitFor(() => expect(useAgents.getState().agents).toHaveLength(2))
    useUi.getState().updateSettings({ agent: "claude-code" })
    store().send(projectId, "add an LED")
    await vi.waitFor(() => expect(store().runningProject).toBeNull())
    await chatSaves()
    const chatId = store().active[projectId]
    expect(JSON.parse((await source.load(projectId, chatId))!.parts[0])).toMatchObject({ agent: "claude-code" })

    // The app opened again, another agent picked meanwhile.
    reloadTab()
    useUi.getState().updateSettings({ agent: "opencode" })
    expect(await store().openChat(projectId, chatId)).toBeNull()
    expect(shown()).toEqual(["user: add an LED", "assistant: Done."])
    expect(useUi.getState().settings.agent).toBe("claude-code")
    store().send(projectId, "and a resistor")
    await vi.waitFor(() => expect(store().runningProject).toBeNull())
    expect(requests.map((r) => [r.agent, r.chat])).toEqual([
      ["claude-code", chatId],
      ["claude-code", chatId],
    ])

    // A Sakura chat picks Sakura again; one whose agent is gone leaves the pick as it is.
    store().newChat(projectId)
    useUi.getState().updateSettings({ agent: "sakura" })
    replies.push("Hi.")
    store().send(projectId, "say hi")
    await vi.waitFor(() => expect(store().runningProject).toBeNull())
    const sakuraChat = store().active[projectId]
    useUi.getState().updateSettings({ agent: "opencode" })
    await store().openChat(projectId, sakuraChat)
    expect(useUi.getState().settings.agent).toBe("sakura")
    useCopilot.setState((s) => ({ threads: { ...s.threads, [chatId]: { ...s.threads[chatId], agent: "goose" } } }))
    await store().openChat(projectId, chatId)
    expect(useUi.getState().settings.agent).toBe("sakura")
  })

  /** The user's agents, as the desktop app has them: Claude Code and OpenCode, with their chats kept apart from Sakura's. */
  function withAgents(agentChats: ChatSource | undefined) {
    const requests: AgentRequest[] = []
    const agents: AgentInfo[] = [
      { id: "claude-code", name: "Claude Code", status: "ready", models: [] },
      { id: "opencode", name: "OpenCode", status: "ready", models: [] },
    ]
    connectAgents({
      watch: (listener) => (listener(agents), () => {}),
      refresh: () => {},
      run: async (request, handlers) => {
        requests.push(request)
        handlers.onEvent({ type: "text", delta: `Done by ${request.agent}.` })
      },
      ...(agentChats && { chats: agentChats }),
    })
    // The panel follows both stores from here on.
    unwatch()
    unwatch = store().watchChats(projectId)
    return requests
  }

  async function sendTo(agent: string, text: string) {
    useUi.getState().updateSettings({ agent })
    store().send(projectId, text)
    await vi.waitFor(() => expect(store().runningProject).toBeNull())
    await chatSaves()
  }

  it("is kept where the agents run, Sakura's with the project, and the panel lists both, newest first", async () => {
    const agentChats = memoryChats()
    withAgents(agentChats)
    await vi.waitFor(() => expect(useAgents.getState().agents).toHaveLength(2))
    await sendTo("claude-code", "add an LED")
    const agentChat = store().active[projectId]
    expect(await agentChats.load(projectId, agentChat)).toMatchObject({ agent: "claude-code" })
    expect(await source.load(projectId, agentChat)).toBeNull()

    // Sakura picked: her request starts a chat of hers, kept with the project.
    replies.push("Hi.")
    await sendTo("sakura", "say hi")
    const sakuraChat = store().active[projectId]
    expect(sakuraChat).not.toBe(agentChat)
    expect(await source.load(projectId, sakuraChat)).not.toBeNull()
    expect(await agentChats.load(projectId, sakuraChat)).toBeNull()
    await vi.waitFor(() => expect(listed()).toEqual(["say hi", "add an LED"]))
    expect(store().chats[projectId]!.map((c) => c.agent)).toEqual(["sakura", "claude-code"])

    // Each opens from where it is kept, and goes from there.
    reloadTab()
    expect(await store().openChat(projectId, agentChat)).toBeNull()
    expect(shown()).toEqual(["user: add an LED", "assistant: Done by claude-code."])
    expect(useUi.getState().settings.agent).toBe("claude-code")
    expect(await store().openChat(projectId, sakuraChat)).toBeNull()
    expect(shown()).toEqual(["user: say hi", "assistant: Hi."])
    await store().deleteChat(projectId, agentChat)
    expect(await agentChats.load(projectId, agentChat)).toBeNull()
    await vi.waitFor(() => expect(listed()).toEqual(["say hi"]))
  })

  it("goes on with another agent, which is told what it missed, and never mixes Sakura in", async () => {
    const requests = withAgents(memoryChats())
    await vi.waitFor(() => expect(useAgents.getState().agents).toHaveLength(2))
    await sendTo("claude-code", "add an LED")
    const chatId = store().active[projectId]
    await sendTo("opencode", "make it blue")
    expect(store().active[projectId]).toBe(chatId)
    expect(requests.map((r) => [r.agent, r.chat, r.history])).toEqual([
      ["claude-code", chatId, undefined],
      ["opencode", chatId, ["User: add an LED\nAssistant: Done by claude-code."]],
    ])
    // Sakura can't carry an agent's chat on: hers is a new one, and back to an agent is a new one again.
    replies.push("Hi.")
    await sendTo("sakura", "say hi")
    const sakuraChat = store().active[projectId]
    expect(sakuraChat).not.toBe(chatId)
    await sendTo("claude-code", "and a resistor")
    expect(store().active[projectId]).not.toBe(sakuraChat)
    expect(requests[2].history).toBeUndefined()
    // Picking the other side shows a new chat at once; the same side keeps the chat shown.
    const agentChat = store().active[projectId]
    store().picked(projectId, "opencode")
    expect(store().active[projectId]).toBe(agentChat)
    store().picked(projectId, "sakura")
    expect(store().active[projectId]).toBeUndefined()
  })

  it("never goes on in a chat that doesn't say who it is with, which is Sakura's (the website's), and opening one picks her", async () => {
    const agentChats = memoryChats()
    const requests = withAgents(agentChats)
    await vi.waitFor(() => expect(useAgents.getState().agents).toHaveLength(2))
    // A chat the website kept with the project: its header names nobody.
    const parts = serializeChat([user("add an LED"), { kind: "assistant", id: 2, text: "Added D1." }], conversation([]))
    const saved = await source.save(projectId, { id: "website-chat", title: "add an LED", createdAt: 1, base: null, count: parts.length, parts: parts.map((content, index) => ({ index, content })) })
    expect(saved.ok).toBe(true)
    useUi.getState().updateSettings({ agent: "claude-code" })
    expect(await store().openChat(projectId, "website-chat")).toBeNull()
    expect(useUi.getState().settings.agent).toBe("sakura")

    // The agent picked again: its request is a new chat, kept with the agents; Sakura's stays as it was.
    await sendTo("claude-code", "and a resistor")
    const agentChat = store().active[projectId]
    expect(agentChat).not.toBe("website-chat")
    expect(requests.map((r) => r.chat)).toEqual([agentChat])
    expect(await agentChats.load(projectId, "website-chat")).toBeNull()
    expect((await source.load(projectId, "website-chat"))!.parts).toEqual(parts)
    // Listed once each, from where each is kept.
    await vi.waitFor(() => expect(store().chats[projectId]!.map((c) => c.id).sort()).toEqual([agentChat, "website-chat"].sort()))
  })

  it("waits for the agents still being looked for before a request asked from elsewhere goes, never to Sakura in their place", async () => {
    const requests: AgentRequest[] = []
    let found: (agents: AgentInfo[]) => void = () => {}
    connectAgents({
      watch: (listener) => ((found = listener), () => {}),
      refresh: () => {},
      run: async (request, handlers) => {
        requests.push(request)
        handlers.onEvent({ type: "text", delta: "Added J1." })
      },
    })
    useUi.getState().updateSettings({ agent: "claude-code" })
    expect(askCopilot("add a USB-C connector")).toBe(true)
    expect(store().runningProject).toBeNull()
    expect(sent).toEqual([])
    found([{ id: "claude-code", name: "Claude Code", status: "ready", models: [] }])
    await vi.waitFor(() => expect(requests.map((r) => r.agent)).toEqual(["claude-code"]))
    expect(sent).toEqual([])
  })

  it("is told as the panel recorded it: what was asked and attached, said back, done and refused", () => {
    expect(
      chatHistory([
        { kind: "assistant", id: 1, text: "orphan" },
        { kind: "user", id: 2, text: "add an LED", attachments: [{ name: "spec.pdf", kind: "pdf" }] },
        { kind: "tool", id: 3, toolId: "t", label: "Added D1", status: "ok", changed: true },
        { kind: "tool", id: 4, toolId: "u", label: "Routed", status: "error", changed: false },
        { kind: "assistant", id: 5, text: "Done." },
        { kind: "user", id: 6, text: "x".repeat(5_000) },
        { kind: "error", id: 7, text: "The agent stopped." },
      ]),
    ).toEqual(["User: add an LED [attached: spec.pdf]\n- Added D1\n- Routed (failed)\nAssistant: Done.", `User: ${"x".repeat(4_000)}…\nError: The agent stopped.`])
  })
})

describe("Sakura on a project kept where her chats aren't", () => {
  let kept: Map<string, string>
  let assign: ReturnType<typeof vi.fn>
  beforeEach(() => {
    kept = new Map()
    assign = vi.fn()
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) })
    vi.stubGlobal("window", { location: { assign } })
  })

  it("moves the project to the account first, and asks her there, with the request that moved it", async () => {
    const moved = createProject("chats, moved")
    const moveToAccount = vi.fn(async () => ({ id: moved.id, address: `/cloud/p/${moved.id}` }))
    connectProjectStorage({ moveToAccount } as unknown as ProjectStorage)
    store().send(projectId, "add an LED")
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`/cloud/p/${moved.id}`))
    expect(moveToAccount).toHaveBeenCalledWith(projectId, expect.objectContaining({ name: "chats", content: expect.any(String) }))
    // Nothing was asked of Sakura here: the chat shows the move, and the request waits for the page there.
    expect(sent).toEqual([])
    expect(shown()).toEqual(["user: add an LED", "tool"])

    // The project's page in the account: a new page, with nothing running.
    reloadTab()
    useCopilot.setState({ runningProject: null, runningChat: null, activity: null })
    connectProjectStorage(null)
    useProjectStore.getState().open(moved)
    connectProjectStorage({ chats: source } as unknown as ProjectStorage)
    unwatch()
    unwatch = store().watchChats(moved.id)
    replies.push("Added D1.")
    expect(takeSakuraHandover(projectId)).toBe(false)
    expect(takeSakuraHandover(moved.id)).toBe(true)
    await vi.waitFor(() => expect(store().runningProject).toBeNull())
    await chatSaves()
    expect(sent[0].messages.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("add an LED") })
    expect((store().chats[moved.id] ?? []).map((c) => c.title)).toEqual(["add an LED"])
    // Once only.
    expect(takeSakuraHandover(moved.id)).toBe(false)
  })

  it("leaves the project where it is for an account that can't use Sakura, whose refusal says why", async () => {
    const moveToAccount = vi.fn()
    connectProjectStorage({ moveToAccount } as unknown as ProjectStorage)
    useAccount.setState({ status: "ready", account: { ...account, plan: { tier: "free", name: "Free", managedAi: false, allowedModels: [] } }, error: null })
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { type: "plan_required", message: "Sakura is on Pro." } }), { status: 403, headers: { "content-type": "application/json" } }))
    store().send(projectId, "add an LED")
    await vi.waitFor(() => expect(store().runningProject).toBeNull())
    expect(moveToAccount).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
    expect(activeEntries(store(), projectId)!.at(-1)).toMatchObject({ kind: "error" })
  })

  it("goes to the copy once the project moved, with the words alone when the request is too big to carry", async () => {
    const moved = createProject("chats, moved")
    connectProjectStorage({ moveToAccount: async () => ({ id: moved.id, address: `/cloud/p/${moved.id}` }) } as unknown as ProjectStorage)
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (v.length > 1_000) throw new DOMException("Full", "QuotaExceededError")
        kept.set(k, v)
      },
      removeItem: (k: string) => void kept.delete(k),
    })
    const picture = { name: "board.png", kind: "image", image: { mediaType: "image/png", base64: "A".repeat(4_000) } } as unknown as Attachment
    store().send(projectId, "add an LED", [picture])
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`/cloud/p/${moved.id}`))
    expect(JSON.parse(kept.get("cherryblossom:sakura-handover")!)).toEqual({ project: moved.id, text: "add an LED", attachments: [] })
    expect(activeEntries(store(), projectId)!.some((e) => e.kind === "error")).toBe(false)
  })

  it("says why when the move fails, and leaves the project where it was", async () => {
    connectProjectStorage({ moveToAccount: async () => Promise.reject(new Error("You're offline.")) } as unknown as ProjectStorage)
    store().send(projectId, "add an LED")
    await vi.waitFor(() => expect(store().runningProject).toBeNull())
    expect(assign).not.toHaveBeenCalled()
    expect(kept.size).toBe(0)
    const last = activeEntries(store(), projectId)!.at(-1)
    expect(last).toMatchObject({ kind: "error", text: expect.stringContaining("You're offline.") })
  })
})
