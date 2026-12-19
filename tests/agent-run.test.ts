import { afterEach, describe, expect, it, vi } from "vitest"
import { agentTools, runAgent } from "../src/ai/agentRun"
import { agentChoice, agentModelKey, connectAgents, type AgentHandlers, type AgentInfo, type AgentPicks, type AgentRequest, type AgentSource } from "../src/ai/agents"
import { clearHistory, type CopilotEvent } from "../src/ai/copilot"
import { addComponent, createProject } from "../src/model/ops"
import { activeEntries, useCopilot, type Entry } from "../src/store/copilotStore"
import { connectProjectStorage, settleSaves, useProjectStore } from "../src/store/projectStore"
import { openStoredProject, projectRecord } from "../src/store/storage"
import { memoryStorage } from "./memoryStorage"

/**
 * A request to an agent of the user's own (the desktop app's Claude Code, Codex...): the agent runs
 * the conversation, and its calls to Sakura's tools run here as Sakura's do, on the open project,
 * each change one of Sakura's undo steps.
 */

const api = () => useProjectStore.getState()
const refs = () => api().project!.components.map((c) => c.ref)

async function setup() {
  const memory = memoryStorage()
  connectProjectStorage(memory.storage)
  const { id } = await memory.storage.create(projectRecord(addComponent(createProject("Blinky"), "resistor").project))
  const stored = (await memory.storage.load(id))!
  api().open(openStoredProject(stored), stored)
  clearHistory(id)
}

/** An agent that does what `script` says with the request it is given. */
function scripted(script: (request: AgentRequest, handlers: AgentHandlers) => Promise<void>) {
  const requests: AgentRequest[] = []
  const source: AgentSource = {
    watch: (listener) => {
      listener([{ id: "claude-code", name: "Claude Code", status: "ready", models: [] }])
      return () => {}
    },
    refresh: () => {},
    run: async (request, handlers) => {
      requests.push(request)
      await script(request, handlers)
    },
  }
  connectAgents(source)
  return requests
}

const text = (result: { content: { type: string; text?: string }[] }) => result.content.map((c) => c.text ?? "").join("")

afterEach(() => {
  connectAgents(null)
  api().close()
  connectProjectStorage(null)
})

describe("an agent's tools", () => {
  it("are Sakura's that work on this host: no web, supplier or version tools without them", () => {
    const names = agentTools().map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(["get_design", "add_component", "connect", "look", "route_pcb", "undo"]))
    for (const missing of ["web_search", "read_web_page", "find_part", "get_part_data", "verify_parts", "read_datasheet", "save_version", "restore_version"]) expect(names).not.toContain(missing)
    for (const tool of agentTools()) expect(tool.inputSchema.type).toBe("object")
  })
})

describe("a request to an agent", () => {
  it("runs its tool calls on the open project as Sakura's undo steps, and shows its words and its own tools", async () => {
    await setup()
    const answers: string[] = []
    const requests = scripted(async (_request, h) => {
      h.onEvent({ type: "text", delta: "Adding an LED." })
      answers.push(text(await h.callTool("add_component", { part_id: "led", ref: "D1" }, h.signal)))
      h.onEvent({ type: "tool_start", id: "w1", name: "WebSearch", label: 'Searching the web for "LED"' })
      h.onEvent({ type: "tool_end", id: "w1", summary: 'Searched the web for "LED"', isError: false })
      answers.push(text(await h.callTool("no_such_tool", {}, h.signal)))
      h.onEvent({ type: "text", delta: " Done." })
    })
    const events: CopilotEvent[] = []
    await runAgent("add an LED", { agent: "claude-code", model: "sonnet", effort: "high", fast: false, access: "full", signal: new AbortController().signal, onEvent: (e) => events.push(e), chat: "chat-1" })
    await settleSaves()

    expect(refs()).toEqual(["R1", "D1"])
    expect(api().past.at(-1)).toMatchObject({ by: "sakura" })
    expect(answers[0]).toMatch(/D1/)
    expect(answers[1]).toBe("Error: There is no tool no_such_tool here.")

    const [request] = requests
    expect(request).toMatchObject({ agent: "claude-code", model: "sonnet", effort: "high", fast: false, access: "full", chat: "chat-1", project: api().project!.id, content: [{ type: "text", text: "add an LED" }] })
    expect(request.instructions).toMatch(/^You are working inside Cherry Blossom/)
    expect(request.instructions).toMatch(/no supplier lookup/)
    expect(request.tools.map((t) => t.name)).toEqual(agentTools().map((t) => t.name))

    expect(events.map((e) => e.type)).toEqual(["text", "tool_start", "tool_end", "tool_start", "tool_end", "tool_start", "tool_end", "text", "done"])
    expect(events[2]).toMatchObject({ type: "tool_end", name: "add_component", isError: false, changed: true })
    expect(events[3]).toMatchObject({ type: "tool_start", id: "w1", name: "web_search", label: 'Searching the web for "LED"' })
    expect(events.at(-1)).toEqual({ type: "done", stopReason: null })

    // The user's Undo takes the agent's change back.
    api().undo()
    expect(refs()).toEqual(["R1"])
  })

  it("gives each tool call an id of its own, across requests in one chat", async () => {
    await setup()
    scripted(async (_request, h) => {
      await h.callTool("get_design", {}, h.signal)
      await h.callTool("get_design", { refs: ["R1"] }, h.signal)
    })
    const ids: string[] = []
    for (let i = 0; i < 2; i++)
      await runAgent("look", { agent: "claude-code", signal: new AbortController().signal, onEvent: (e) => void (e.type === "tool_start" && ids.push(e.id)), chat: "chat-ids" })
    expect(ids).toHaveLength(4)
    expect(new Set(ids).size).toBe(4)
  })

  it("runs nothing once stopped", async () => {
    await setup()
    const controller = new AbortController()
    const answers: string[] = []
    scripted(async (_request, h) => {
      controller.abort()
      answers.push(text(await h.callTool("add_component", { part_id: "led" }, h.signal)))
    })
    const events: CopilotEvent[] = []
    await runAgent("add an LED", { agent: "claude-code", signal: controller.signal, onEvent: (e) => events.push(e), chat: "chat-3" })
    expect(refs()).toEqual(["R1"])
    expect(answers[0]).toBe("Error: Stopped by the user before this ran.")
    expect(events.at(-1)).toEqual({ type: "done", stopReason: "aborted" })
  })
})

describe("an agent's own tools", () => {
  it("are asked of the user, and refused when nobody can answer or the request is stopped", async () => {
    await setup()
    const answers: string[] = []
    scripted(async (_request, h) => {
      answers.push(await h.ask({ title: "Run a command", detail: "ls" }, h.signal))
    })
    const asked: string[] = []
    await runAgent("list", { agent: "claude-code", signal: new AbortController().signal, onEvent: () => {}, chat: "chat-ask", ask: async (a) => (asked.push(a.title), "always") })
    // No one to ask: refused.
    await runAgent("list", { agent: "claude-code", signal: new AbortController().signal, onEvent: () => {}, chat: "chat-ask" })
    // Stopped while asking: refused, whatever comes after.
    const controller = new AbortController()
    await runAgent("list", { agent: "claude-code", signal: controller.signal, onEvent: () => {}, chat: "chat-ask", ask: async () => (controller.abort(), "allow") })
    expect(asked).toEqual(["Run a command"])
    expect(answers).toEqual(["always", "deny", "deny"])
  })

  it("wait in the panel for the user's word, which then reads as a step of the turn", async () => {
    await setup()
    const projectId = api().project!.id
    const answers: string[] = []
    const sent = scripted(async (_request, h) => {
      answers.push(await h.ask({ title: "Run a command", detail: "make flash", always: true }, h.signal))
      answers.push(await h.ask({ title: "Use github: create_issue" }, h.signal))
    })
    await Promise.resolve()
    useCopilot.getState().send(projectId, "flash it")
    const pending = () =>
      vi.waitFor(() => {
        const found = activeEntries(useCopilot.getState(), projectId)?.find((e): e is Extract<Entry, { kind: "ask" }> => e.kind === "ask")
        if (!found) throw new Error("Nothing asked yet.")
        return found
      })
    const first = await pending()
    expect(first).toMatchObject({ kind: "ask", agent: "Claude Code", title: "Run a command", detail: "make flash", always: true })
    useCopilot.getState().answerAsk(first.id, "always")
    const second = await pending()
    expect(second).toMatchObject({ title: "Use github: create_issue", always: false })
    // Stopped before an answer: the agent hears no.
    useCopilot.getState().stop()
    await vi.waitFor(() => expect(useCopilot.getState().runningProject).toBeNull())
    expect(answers).toEqual(["always", "deny"])
    // Nothing picked: full access.
    expect(sent[0].access).toBe("full")
    const steps = activeEntries(useCopilot.getState(), projectId)!.filter((e) => e.kind === "tool")
    expect(steps.map((e) => e.kind === "tool" && [e.label, e.status])).toEqual([
      ["Always allowed: Run a command", "ok"],
      ["Not answered: Use github: create_issue", "error"],
    ])
    useCopilot.getState().newChat(projectId)
  })
})

describe("what the user picked for an agent", () => {
  const levels = [
    { id: "low", name: "Low" },
    { id: "high", name: "High" },
  ]
  const claude: AgentInfo = {
    id: "claude-code",
    name: "Claude Code",
    status: "ready",
    customModels: "A model's name",
    models: [
      { id: "default", name: "Default", efforts: levels, fast: "Faster" },
      { id: "sonnet", name: "Sonnet 5.5", efforts: levels },
      { id: "luna", name: "Luna", efforts: levels, defaultEffort: "low" },
    ],
  }
  const picks = (p: Partial<AgentPicks>): AgentPicks => ({ agentModels: {}, agentEfforts: {}, agentFast: {}, agentCustomModels: {}, agentAccess: {}, ...p })

  it("is the agent's own default, sending nothing but its access, until something is picked", () => {
    expect(agentChoice(claude, picks({}))).toEqual({ model: claude.models[0], fast: false, access: "full", request: { fast: false, access: "full" } })
  })

  it("has full access unless asking first is picked for the agent", () => {
    expect(agentChoice(claude, picks({ agentAccess: { "claude-code": "ask" } })).request.access).toBe("ask")
    expect(agentChoice(claude, picks({ agentAccess: { codex: "ask" } })).access).toBe("full")
    // An access the app no longer has (working freely in the folder) is the default again.
    expect(agentChoice(claude, picks({ agentAccess: { "claude-code": "folder" as never } })).access).toBe("full")
    expect(agentChoice(claude, picks({ agentAccess: { "claude-code": "bypass" as never } })).access).toBe("full")
  })

  it("sends the model, the effort and fast mode picked, each where the model has it", () => {
    const fast = agentChoice(claude, picks({ agentEfforts: { [agentModelKey("claude-code", "default")]: "high" }, agentFast: { "claude-code": true } }))
    expect(fast).toMatchObject({ effort: { id: "high" }, fast: true, request: { effort: "high", fast: true } })
    // Sonnet has no fast mode: none is sent, whatever was picked for the agent.
    const sonnet = agentChoice(claude, picks({ agentModels: { "claude-code": "sonnet" }, agentFast: { "claude-code": true } }))
    expect(sonnet).toEqual({ model: claude.models[1], fast: null, access: "full", request: { model: "sonnet", access: "full" } })
  })

  it("shows a model's default effort without sending it, and drops an effort it no longer takes", () => {
    expect(agentChoice(claude, picks({ agentModels: { "claude-code": "luna" } }))).toMatchObject({ effort: { id: "low" }, request: { model: "luna" } })
    const gone = agentChoice(claude, picks({ agentModels: { "claude-code": "sonnet" }, agentEfforts: { [agentModelKey("claude-code", "sonnet")]: "max" } }))
    expect(gone.effort).toBeUndefined()
    expect(gone.request).toEqual({ model: "sonnet", access: "full" })
  })

  it("runs a model typed in by name, for an agent that takes one, and else its default", () => {
    const typed = picks({ agentModels: { "claude-code": "claude-opus-4-6" }, agentCustomModels: { "claude-code": ["claude-opus-4-6"] } })
    expect(agentChoice(claude, typed)).toEqual({ custom: "claude-opus-4-6", fast: null, access: "full", request: { model: "claude-opus-4-6", access: "full" } })
    expect(agentChoice({ ...claude, customModels: undefined }, typed).request).toEqual({ fast: false, access: "full" })
    // A model picked that the agent no longer lists, and the user didn't type: its default.
    expect(agentChoice(claude, picks({ agentModels: { "claude-code": "retired" } })).model?.id).toBe("default")
  })
})
