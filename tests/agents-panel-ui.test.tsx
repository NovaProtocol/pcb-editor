// @vitest-environment jsdom
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createProject } from "../src/model/ops"
import { projectApi } from "../src/store/projectStore"
import { useUi } from "../src/store/uiStore"
import { AgentsPanel, AgentsTopBar } from "../web/AgentsPanel"
import { AGENT_UI, agentPrompt, initialAgentBridgeState, resetAgentBridgeForTests, useAgentBridge, type AgentBridgeSession } from "../web/agentBridge"

// The temporary Agents panel: read-only scope is visible, copy feedback is announced and actionable,
// and no link or token remains visible once sharing ends.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const mount = (ui: ReactElement) => act(() => root.render(ui))
const text = () => document.body.textContent ?? ""
const button = (name: string | RegExp) => [...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")))
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const status = (id: string) => document.getElementById(id)
const sessionFor = (_projectId: string, link: string, readOnly: boolean): AgentBridgeSession => ({
  id: "s-1",
  token: link.split("/").pop() ?? "tok",
  link,
  readOnly,
  persistent: true,
  expiresAt: Date.now() + 40_000,
  ttlMs: 40_000,
  startedAt: Date.now(),
})

const openProject = (role: "owner" | "viewer", name = "Shared board") => {
  const project = createProject(name)
  projectApi().open(project, { revision: 1, role })
  return project
}

const activeState = (projectId: string, projectName: string, session: AgentBridgeSession) => ({
  ...initialAgentBridgeState(),
  phase: "active" as const,
  projectId,
  projectName,
  session,
  activity: { ...initialAgentBridgeState().activity, agentCalls: 1 },
})

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  resetAgentBridgeForTests()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetAgentBridgeForTests()
  projectApi().close()
  vi.restoreAllMocks()
})

describe("the Agents panel", () => {
  it("shows a view-only note before sharing and on an active read-only link", () => {
    const project = openProject("viewer", "Viewer board")
    mount(<AgentsPanel />)
    expect(text()).toContain("View only:")
    expect(text()).toContain("cannot edit it or open/create another project")
    expect(button("Enable agents")).toBeTruthy()

    projectApi().open(project, { revision: 1, role: "owner" })
    const link = `${window.location.origin}/agent/secret-token`
    useAgentBridge.getState().setState(activeState(project.id, project.name, sessionFor(project.id, link, true)))
    mount(<AgentsPanel />)
    expect(text()).toContain("View only:")
    expect(text()).toContain("cannot edit it or open/create another project")
    expect(button("Revoke link")).toBeTruthy()
    expect(button("Copy link")).toBeTruthy()
  })

  it("describes a tab-scoped link that lists, opens and creates projects and survives project switches", () => {
    const project = openProject("owner", "Tab board")
    mount(<AgentsPanel />)
    expect(text()).toContain("list projects")
    expect(text()).toContain("open an existing project")
    expect(text()).toContain("create a new blank project")
    expect(text()).toContain("switching projects keeps it")
    expect(text()).not.toMatch(/switching project ends|ends the link\. Closing this panel, switching/)
    expect(AGENT_UI.hint).toContain("editor tab")

    const link = `${window.location.origin}/agent/secret-token`
    useAgentBridge.getState().setState(activeState(project.id, project.name, sessionFor(project.id, link, false)))
    mount(<AgentsPanel />)
    expect(text()).toContain("follows this editor tab")
    expect(text()).toContain("switching projects keeps it")
    expect(text()).not.toMatch(/Ends when you close this panel, stop sharing, switch project/)
    expect(text()).toContain("Stays valid when you close this popover")
    expect(text()).toContain("close or reload the tab")
    expect(text()).toContain("ends only when you revoke or regenerate it")
    expect(text()).not.toContain("Ends when you stop sharing")

    useAgentBridge.getState().setState({
      ...activeState(project.id, project.name, sessionFor(project.id, link, false)),
      phase: "ended",
      session: null,
      endReason: "stopped",
    })
    mount(<AgentsPanel />)
    expect(text()).toContain("will work across projects in this editor tab")
  })

  it("offers Enable agents with no project open for the tab-scoped link", () => {
    projectApi().close()
    mount(<AgentsPanel />)
    expect(text()).toContain("list projects")
    expect(text()).toContain("create a new blank project")
    expect(button("Enable agents")).toBeTruthy()
    const link = `${window.location.origin}/agent/secret-token`
    useAgentBridge.getState().setState({ ...activeState("", "", sessionFor("", link, false)), projectId: null, projectName: "" })
    mount(<AgentsPanel />)
    expect(text()).toContain("No project is open right now")
  })

  it("keeps the active link visible while the panel stays open across a project switch", () => {
    const projectA = openProject("owner", "Board A")
    const link = `${window.location.origin}/agent/secret-token`
    useAgentBridge.getState().setState(activeState(projectA.id, projectA.name, sessionFor(projectA.id, link, false)))
    mount(<AgentsPanel />)
    expect(text()).toContain("Board A")
    const projectB = openProject("owner", "Board B")
    mount(<AgentsPanel />)
    expect(useAgentBridge.getState().phase).toBe("active")
    expect(useAgentBridge.getState().session?.id).toBe("s-1")
    expect(useAgentBridge.getState().projectId).toBe(projectB.id)
    expect(text()).toContain("Board B")
    expect((document.getElementById("agent-bridge-link") as HTMLInputElement | null)?.value).toBe(link)
  })

  it("announces link and prompt copy success, then a visible actionable failure that selects the link", async () => {
    const project = openProject("owner")
    const link = `${window.location.origin}/agent/secret-token`
    useAgentBridge.getState().setState(activeState(project.id, project.name, sessionFor(project.id, link, false)))
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } })
    mount(<AgentsPanel />)
    const line = status("agent-copy-status")
    expect(line?.getAttribute("role")).toBe("status")
    expect(line?.getAttribute("aria-live")).toBe("polite")

    click(button("Copy link"))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith(link)
    expect(line?.textContent).toBe("Link copied.")
    expect(button("Copied")).toBeTruthy()

    click(button("Copy prompt"))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("Read the instructions at"))
    expect(line?.textContent).toBe("Prompt copied.")

    writeText.mockRejectedValue(new Error("blocked"))
    const execCommand = vi.fn(() => false)
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand })
    click(button(/Copy link|Copied/))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    const input = document.getElementById("agent-bridge-link") as HTMLInputElement
    expect(line?.textContent).toBe("Couldn't copy. Select the link and copy it.")
    expect(execCommand).toHaveBeenCalledWith("copy")
    expect(document.activeElement).toBe(input)
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(link.length)

    click(button(/Copy prompt|Copied/))
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(line?.textContent).toBe("Couldn't copy the prompt. Select the link and copy it instead.")
    expect(document.activeElement).toBe(input)
  })

  it("shows the prompt that Copy prompt copies and keeps copy status in an aria-live line", () => {
    const project = openProject("owner", "Prompt board")
    const link = `${window.location.origin}/agent/secret-token`
    useAgentBridge.getState().setState(activeState(project.id, project.name, sessionFor(project.id, link, false)))
    mount(<AgentsPanel />)
    const summary = [...document.querySelectorAll("summary")].find((el) => el.textContent === AGENT_UI.promptPreview)
    expect(summary).toBeTruthy()
    const prompt = agentPrompt(project.name, link)
    const pre = summary!.parentElement?.querySelector("pre")
    expect(pre?.textContent).toBe(prompt)
    expect(pre?.className).toContain("[overflow-wrap:anywhere]")
    expect(status("agent-copy-status")?.getAttribute("aria-live")).toBe("polite")
  })

  it("uses one vocabulary and consistent aria labels for the panel and top-bar control", () => {
    const project = openProject("owner")
    mount(<AgentsTopBar />)
    const trigger = document.querySelector('button[aria-label="Agents"]')
    expect(trigger).toBeTruthy()
    expect(trigger?.getAttribute("aria-expanded")).toBe("false")
    expect(trigger?.getAttribute("data-tip")).toBe("agents")
    expect(document.getElementById("agents-topbar-panel")).toBeNull()
    expect(button("Enable agents")).toBeUndefined()

    act(() => useUi.getState().setAgentsOpen(true))
    mount(<AgentsTopBar />)
    expect(document.getElementById("agents-topbar-panel")?.getAttribute("role")).toBe("dialog")
    expect(document.querySelector("h2")?.textContent).toBe(AGENT_UI.panel)
    expect(document.querySelector('button[aria-label="Close Agents"]')).toBeTruthy()
    expect(button("Enable agents")).toBeTruthy()

    const link = `${window.location.origin}/agent/secret-token`
    useAgentBridge.getState().setState(activeState(project.id, project.name, sessionFor(project.id, link, false)))
    mount(<AgentsTopBar />)
    expect(document.querySelector('button[aria-label="Close Agents"]')).toBeTruthy()
    expect(button("Copy link")).toBeTruthy()
    expect(button("Copy prompt")).toBeTruthy()
    expect(button("Revoke link")).toBeTruthy()
    expect(document.querySelector('button[aria-label="Agents, sharing"]')?.getAttribute("data-sharing")).toBe("true")
    expect(document.querySelector('[data-testid="agent-topbar-state"]')).toBeTruthy()
  })

  it("wraps long unbroken project names in active and ended prose and scrolls only vertically", () => {
    const longName = "Project-" + "x".repeat(160)
    const project = openProject("owner", longName)
    const link = `${window.location.origin}/agent/secret-token`
    useAgentBridge.getState().setState(activeState(project.id, project.name, sessionFor(project.id, link, false)))
    mount(<AgentsPanel />)
    const scroller = document.querySelector(".scroll-thin")
    expect(scroller?.className).toContain("overflow-x-hidden")
    expect(scroller?.className).toContain("overflow-y-auto")
    const activeLines = [...document.querySelectorAll("p")].filter((p) => p.textContent?.includes(longName))
    expect(activeLines.length).toBeGreaterThan(0)
    for (const line of activeLines) expect(line.className).toContain("[overflow-wrap:anywhere]")

    useAgentBridge.getState().setState({
      ...activeState(project.id, project.name, sessionFor(project.id, link, false)),
      phase: "ended",
      session: null,
      endReason: "stopped",
    })
    mount(<AgentsPanel />)
    const endedLines = [...document.querySelectorAll("p")].filter((p) => p.textContent?.includes(longName))
    expect(endedLines.length).toBeGreaterThan(0)
    for (const line of endedLines) expect(line.className).toContain("[overflow-wrap:anywhere]")
  })

  it("shows a danger status dot for errors and a distinct tone for ended", () => {
    const project = openProject("owner")
    const base = activeState(project.id, project.name, sessionFor(project.id, `${window.location.origin}/agent/tok`, false))
    useAgentBridge.getState().setState({ ...base, phase: "error", session: null, error: "Couldn't start", errorDetail: "Failed to fetch" })
    mount(<AgentsPanel />)
    expect(document.querySelector('[data-testid="agent-status-dot"]')?.className).toContain("bg-danger")
    expect(text()).toContain("Failed to fetch")

    useAgentBridge.getState().setState({ ...base, phase: "ended", session: null, endReason: "stopped" })
    mount(<AgentsPanel />)
    const endedDot = document.querySelector('[data-testid="agent-status-dot"]')?.className
    expect(endedDot).toContain("bg-ink-2")
    expect(endedDot).not.toContain("bg-danger")

    useAgentBridge.getState().setState({ ...base, phase: "idle", session: null })
    mount(<AgentsPanel />)
    expect(document.querySelector('[data-testid="agent-status-dot"]')?.className).toContain("bg-ink-3")
  })

  it("names every end reason rather than calling them all expired", () => {
    const project = openProject("owner")
    const base = activeState(project.id, project.name, sessionFor(project.id, `${window.location.origin}/agent/tok`, false))
    const cases: Array<[string, string]> = [
      ["expired", "The link expired."],
      ["revoked", "The link was revoked."],
      ["replaced", "The link was replaced by a newer link."],
      ["restarted", "The server restarted."],
      ["stopped", "Sharing was stopped."],
    ]
    for (const [endReason, expected] of cases) {
      useAgentBridge.getState().setState({ ...base, phase: "ended", session: null, endReason: endReason as never })
      mount(<AgentsPanel />)
      expect(text()).toContain(expected)
    }
  })

  it("does not show the link or token after sharing ends", () => {
    const project = openProject("owner")
    const link = `${window.location.origin}/agent/secret-token`
    useAgentBridge.getState().setState({
      ...activeState(project.id, project.name, sessionFor(project.id, link, false)),
      phase: "ended",
      session: null,
      endReason: "stopped",
    })
    mount(<AgentsPanel />)
    expect(text()).toContain("Sharing was stopped.")
    expect(text()).not.toContain("secret-token")
    expect(text()).not.toContain("/agent/")
    expect(document.getElementById("agent-bridge-link")).toBeNull()
    expect(button("Enable agents")).toBeTruthy()
  })
})
