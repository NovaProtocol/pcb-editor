import type { MeResponse } from "@cherryblossom/api-contract"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearHistory, runCopilot, type CopilotEvent } from "../src/ai/copilot"
import { connectManagedAi } from "../src/ai/managedAi"
import { createProject } from "../src/model/ops"
import { registerBrowserSimEngine } from "../src/sim/engine"
import { useAccount } from "../src/store/accountStore"
import { useProjectStore } from "../src/store/projectStore"
import { DEFAULT_SETTINGS } from "../src/store/settings"
import { useUi } from "../src/store/uiStore"
import { testSimEngine } from "./simEngine"

// Sakura checking its own circuit with `simulate`, with a scripted model (no model is called): the guide in its prompt asks
// for it, the tool answers with numbers, a value that is off is changed and simulated again.

const account: MeResponse = {
  user: { id: "user_1", email: "a@b.c", name: "A" },
  plan: { tier: "pro", name: "Pro", managedAi: true, allowedModels: ["vendor/large"] },
  limits: { maxTokensPerRequest: 64000, monthlyTokens: 4_000_000 },
  usage: { monthlyTokens: 0, monthResetsAt: null },
  credits: { available: true, balance: 0, balanceCents: 0, autoRefill: false, refilling: false },
}

const sse = (...chunks: object[]) =>
  new Response([...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`), "data: [DONE]\n\n"].join(""), { status: 200, headers: { "content-type": "text/event-stream" } })
const calls = (...tools: [name: string, input: object][]) => () =>
  sse(
    ...tools.map(([name, input], index) => ({ choices: [{ delta: { tool_calls: [{ index, id: `call_${name}_${index}`, function: { name, arguments: JSON.stringify(input) } }] } }] })),
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  )
const says = (text: string) => () => sse({ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] })

type Wire = { role: string; content: string | null; tool_call_id?: string }
let replies: (() => Response)[] = []
let sent: { messages: Wire[] }[] = []

beforeEach(() => {
  replies = []
  sent = []
  connectManagedAi({ getAccessToken: async () => "token-1", getDistinctId: () => "distinct-1" })
  useAccount.setState({ status: "idle", account: null, error: null })
  useUi.setState({ settings: { ...DEFAULT_SETTINGS } })
  // The page's engine, as `src/index.ts` registers it, here the tests' own.
  vi.stubGlobal("document", {})
  registerBrowserSimEngine(async () => testSimEngine)
  const realFetch = globalThis.fetch
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    // The engine loads its WebAssembly through fetch, from a data URL in its own code.
    if (!String(url).includes("/api/v1/")) return realFetch(url, init)
    if (String(url).endsWith("/api/v1/me")) return Response.json(account)
    sent.push(JSON.parse(String(init.body)) as { messages: Wire[] })
    const next = replies.shift()
    if (!next) throw new Error("the model was asked more than the script expected")
    return next()
  })
  const project = createProject("simulate loop")
  useProjectStore.getState().open(project)
  clearHistory(project.id)
})

afterEach(() => {
  vi.unstubAllGlobals()
  connectManagedAi(null)
})

describe("Sakura checking a circuit it built", () => {
  it("simulates the LED it wired, finds its current too high, changes the resistor and simulates again", async () => {
    replies = [
      calls(["add_component", { part_id: "resistor", props: { resistance: "100" }, x: 0, y: 0 }], ["add_component", { part_id: "led", props: { color: "red" }, x: 4, y: 0 }]),
      calls(["connect", { pins: ["R1.1"], net_name: "5V" }], ["connect", { pins: ["R1.2", "D1.A"] }], ["connect", { pins: ["D1.K"], net_name: "GND" }]),
      calls(["simulate", { analysis: "op" }]),
      // About 29 mA through a red LED rated 20 mA: 620 ohm brings it to about 4.8 mA.
      calls(["update_component", { ref: "R1", props: { resistance: "620" } }]),
      calls(["simulate", { analysis: "op" }]),
      says("R1 is 620 Ω: the LED runs at about 4.8 mA (it was 29 mA with 100 Ω, over its 20 mA rating)."),
    ]
    const events: CopilotEvent[] = []
    await runCopilot("add a red LED on 5V", { onEvent: (e) => events.push(e) })

    // The prompt asks for the check.
    const system = JSON.stringify(sent[0].messages.find((m) => m.role === "system")?.content)
    expect(system).toMatch(/Check the values with simulate before you report them/)
    // Each simulate answered in numbers: too much current, then about 4.8 mA.
    const results = sent.flatMap((s) => s.messages.filter((m) => m.role === "tool" && String(m.content).startsWith("Operating point")).map((m) => String(m.content)))
    const ledMilliamps = (text: string) => Number(/D1 ([\d.]+) mA/.exec(text)?.[1])
    expect(new Set(results).size).toBe(2)
    const [before, after] = [...new Set(results)]
    expect(ledMilliamps(before)).toBeGreaterThan(25)
    expect(ledMilliamps(after)).toBeGreaterThan(4.3)
    expect(ledMilliamps(after)).toBeLessThan(5.3)
    const sims = events.filter((e) => e.type === "tool_end" && e.name === "simulate")
    expect(sims.map((e) => e.type === "tool_end" && e.isError)).toEqual([false, false])
    expect(useProjectStore.getState().project!.components.find((c) => c.ref === "R1")!.props.resistance).toBe("620")
  })
})
