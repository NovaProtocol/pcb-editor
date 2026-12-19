// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { agentChoice, type AgentInfo } from "../src/ai/agents"
import { AgentPicker } from "../src/panels/AgentPicker"
import { DEFAULT_SETTINGS } from "../src/store/settings"
import { useUi } from "../src/store/uiStore"
import { stubLocalStorage } from "./kicad-import-helpers"

// The picker beside Send, where the host runs agents of the user's own (the desktop app): the agents
// down the side, the one looked at's models beside them.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const claude: AgentInfo = { id: "claude-code", name: "Claude Code", status: "ready", models: [{ id: "default", name: "Default" }, { id: "sonnet", name: "Sonnet" }] }
// An Agent Client Protocol agent names its models only in a session, so before its first it lists none.
const gemini: AgentInfo = { id: "gemini", name: "Gemini CLI", status: "ready", models: [], customModels: "A model's id" }

let root: Root
let host: HTMLElement
beforeEach(() => {
  stubLocalStorage()
  // jsdom lays nothing out.
  Element.prototype.scrollIntoView = () => {}
  useUi.setState({ settings: { ...DEFAULT_SETTINGS, agent: "claude-code" } })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const click = (el: Element | null | undefined) => act(() => void (el as HTMLElement).click())

describe("the agent picker", () => {
  it("picks an agent that lists no models yet, to run the model its own settings set", () => {
    act(() => root.render(<AgentPicker agents={[claude, gemini]} current={claude} disabled={false} />))
    click(host.querySelector("button[aria-haspopup='dialog']"))
    click([...host.querySelectorAll("[role='tab']")].find((t) => t.textContent?.includes("Gemini CLI")))
    const options = [...host.querySelectorAll("[role='option']")]
    expect(options.map((o) => o.textContent)).toEqual([expect.stringMatching(/^DefaultAs set in Gemini CLI/)])
    click(options[0])

    const { settings } = useUi.getState()
    expect(settings.agent).toBe("gemini")
    // No model named: the agent runs what its own settings say, with full access.
    expect(agentChoice(gemini, settings).request).toEqual({ access: "full" })

    act(() => root.render(<AgentPicker agents={[claude, gemini]} current={gemini} disabled={false} />))
    click(host.querySelector("button[aria-haspopup='dialog']"))
    expect(host.querySelector("[role='option'][aria-selected='true']")?.textContent).toMatch(/^Default/)
  })

  it("sets how freely each agent works, saying what each access lets it do", () => {
    const inFolder = { ...claude, folder: "~/.cherryblossom/chats" }
    act(() => root.render(<AgentPicker agents={[inFolder, gemini]} current={inFolder} disabled={false} />))
    const button = () => host.querySelector<HTMLButtonElement>("button[aria-label*='access:']")!
    expect(button().getAttribute("aria-label")).toBe("Claude Code's access: Full access")
    click(button())
    const items = () => [...host.querySelectorAll("[role='menuitemradio']")]
    expect(items().map((i) => [i.textContent, i.getAttribute("aria-checked")])).toEqual([
      [expect.stringMatching(/^Ask first.*unless Claude Code's own settings allow them/), "false"],
      [expect.stringMatching(/^Full accessDefaultNever asks/), "true"],
    ])
    expect(host.querySelector("[role='menu'] p")?.textContent).toBe("Each chat works in its own folder in ~/.cherryblossom/chats. Sakura's tools and the web never ask.")
    click(items()[0])
    expect(useUi.getState().settings.agentAccess).toEqual({ "claude-code": "ask" })
    expect(button().getAttribute("aria-label")).toBe("Claude Code's access: Ask first")

    // Another agent keeps its own.
    act(() => root.render(<AgentPicker agents={[inFolder, gemini]} current={gemini} disabled={false} />))
    click(button())
    expect(items()[1].getAttribute("aria-checked")).toBe("true")
    click(button())
    // Back to the default: nothing kept for it.
    act(() => root.render(<AgentPicker agents={[inFolder, gemini]} current={inFolder} disabled={false} />))
    click(button())
    click(items()[1])
    expect(useUi.getState().settings.agentAccess).toEqual({})
  })
})
