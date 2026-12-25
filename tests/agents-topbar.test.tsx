// @vitest-environment jsdom
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createProject } from "../src/model/ops"
import { ActivityRail } from "../src/panels/ActivityRail"
import { ClassicTopBar } from "../src/panels/ClassicTopBar"
import { MenuBar } from "../src/panels/MenuBar"
import { TopBar } from "../src/panels/TopBar"
import { connectAgentBridge, type AgentBridgeCapability } from "../src/store/agentBridge"
import { projectApi } from "../src/store/projectStore"
import { useUi } from "../src/store/uiStore"
import { EditorSession } from "../src/pages/EditorSession"
import { Dashboard } from "../src/pages/Dashboard"
import { fakeStorage, stubLocalStorage } from "./kicad-import-helpers"
import { AgentsPanel, AgentsTopBar } from "../web/AgentsPanel"
import { createWebAgentBridge, resetAgentBridgeForTests, useAgentBridge } from "../web/agentBridge"

// The web host's temporary agent link lives in the top bar: a control with link icon and
// sharing state over a top-bar anchored popover, never the left column or ActivityRail.
// Desktop keeps Sakura in the left rail and has no Agents top-bar control.

vi.mock("../src/pages/Editor", () => ({ Editor: () => <div data-testid="editor" /> }))
vi.mock("../src/pages/ClassicEditor", () => ({ ClassicEditor: () => <div data-testid="classic-editor" /> }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const mount = (ui: ReactElement) => act(() => root.render(ui))
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const buttons = () => [...document.querySelectorAll("button")]
const byLabel = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const railLabels = () => [...document.querySelectorAll('nav[aria-label="Left panels"] button')].map((b) => b.getAttribute("aria-label"))
const bridgeStub = (): AgentBridgeCapability => ({ Panel: AgentsPanel, TopBar: AgentsTopBar, open: () => {}, toggle: () => {} })

interface FakeAgentServer {
  posts: number
  revoked: string[]
  heartbeats: Record<string, unknown>[]
  creates: Record<string, unknown>[]
}

function fakeAgentServer(): FakeAgentServer {
  const server: FakeAgentServer = { posts: 0, revoked: [], heartbeats: [], creates: [] }
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = String(input)
    const now = Date.now()
    if (url === "/api/agent/sessions" && init?.method === "POST") {
      server.posts += 1
      server.creates.push(JSON.parse(String(init.body ?? "{}")))
      return Response.json({
        id: `s-${server.posts}`,
        token: `tok-${server.posts}`,
        path: `/agent/tok-${server.posts}`,
        project: { id: projectApi().project?.id, name: projectApi().project?.name ?? "", description: "" },
        expiresAt: now + 40_000,
        ttlMs: 40_000,
      })
    }
    if (url.includes("/requests")) {
      return Response.json({
        status: "active",
        requests: [],
        readOnly: false,
        expiresAt: now + 40_000,
        ttlMs: 40_000,
        activity: { agentCalls: 0, lastAgentCallAt: null, lastClientPollAt: now, lastHeartbeatAt: null, lastToolAt: null, pendingRequests: 0 },
      })
    }
    if (url.includes("/heartbeat")) {
      server.heartbeats.push(JSON.parse(String(init?.body ?? "{}")))
      return Response.json({ status: "active", readOnly: false, expiresAt: now + 40_000, ttlMs: 40_000, activity: {} })
    }
    if (url.includes("/revoke")) {
      server.revoked.push(url)
      return Response.json({ ok: true })
    }
    return Response.json({})
  })
  return server
}

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  connectAgentBridge(null)
  resetAgentBridgeForTests()
  useUi.getState().setLeftPanel("project")
  useUi.getState().setCopilotOpen(false)
  useUi.getState().setLeftPanel("project")
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetAgentBridgeForTests()
  connectAgentBridge(null)
  vi.unstubAllGlobals()
  useUi.getState().setLeftPanel(null)
  useUi.getState().setCopilotOpen(false)
  projectApi().close()
  vi.restoreAllMocks()
})

describe("Agents in the top bar", () => {
  it("shows the Agents control on the home page only on the bridge and starts a tab link with no project open", async () => {
    stubLocalStorage()
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} })
    const storage = fakeStorage({ location: "server" }).storage
    projectApi().close()
    connectAgentBridge(null)
    mount(<Dashboard storage={storage} />)
    expect(byLabel("Agents")).toBeNull()

    const server = fakeAgentServer()
    connectAgentBridge(createWebAgentBridge({ Panel: AgentsPanel, TopBar: AgentsTopBar }))
    mount(<Dashboard storage={storage} />)
    const trigger = byLabel("Agents")
    expect(trigger).toBeTruthy()
    expect(trigger?.closest("header")).toBeTruthy()
    expect(railLabels()).toEqual([])
    click(trigger)
    await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("active"))
    expect(server.posts).toBe(1)
    expect(server.creates[0]).toMatchObject({ projectId: null })
    expect(document.getElementById("agents-topbar-panel")).toBeTruthy()
    expect(document.body.textContent).toContain("No project is open right now")
  })

  it("removes the Agents/Link button from the left ActivityRail on the bridge while desktop keeps Sakura", () => {
    connectAgentBridge(bridgeStub())
    mount(<ActivityRail />)
    expect(railLabels()).toEqual(["Project", "Parts"])
    expect(byLabel("Agents")).toBeNull()
    expect(byLabel("Sakura")).toBeNull()

    connectAgentBridge(null)
    mount(<ActivityRail />)
    expect(railLabels()).toEqual(["Sakura", "Project", "Parts"])
  })

  it("shows the Agents control and anchored popover in both top bars only on the bridge", async () => {
    const project = createProject("Top bar board")
    projectApi().open(project, { revision: 1, role: "owner" })
    const server = fakeAgentServer()

    connectAgentBridge(null)
    mount(<TopBar />)
    expect(byLabel("Agents")).toBeNull()
    mount(<ClassicTopBar />)
    expect(byLabel("Agents")).toBeNull()

    connectAgentBridge(createWebAgentBridge({ Panel: AgentsPanel, TopBar: AgentsTopBar }))
    useUi.getState().setLeftPanel("parts")
    mount(<ClassicTopBar />)
    let trigger = byLabel("Agents")
    expect(trigger).toBeTruthy()
    expect(trigger?.getAttribute("data-tip")).toBe("agents")
    expect(trigger?.textContent).toContain("Agents")
    expect(trigger?.querySelector("svg")).toBeTruthy()
    click(trigger)
    await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("active"))
    expect(byLabel("Agents, sharing")).toBeTruthy()
    expect(byLabel("Agents, sharing")?.getAttribute("data-sharing")).toBe("true")
    expect(document.querySelector('[data-testid="agent-topbar-state"]')).toBeTruthy()
    expect(document.querySelector("#agents-topbar-panel")?.getAttribute("role")).toBe("dialog")

    mount(<TopBar />)
    trigger = byLabel("Agents, sharing")
    expect(trigger).toBeTruthy()
    expect(trigger?.getAttribute("aria-expanded")).toBe("true")
    expect(document.querySelector("#agents-topbar-panel")).toBeTruthy()
    // Opening it never takes or changes the left column.
    expect(useUi.getState().copilotOpen).toBe(false)
    expect(useUi.getState().leftPanel).toBe("parts")
    expect(server.posts).toBe(1)
  })

  it("toggles the top-bar popover with the trigger and explicit close ends sharing", async () => {
    const project = createProject("Toggle board")
    projectApi().open(project, { revision: 1, role: "owner" })
    const server = fakeAgentServer()
    connectAgentBridge(createWebAgentBridge({ Panel: AgentsPanel, TopBar: AgentsTopBar }))
    mount(<TopBar />)

    click(byLabel("Agents"))
    await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("active"))
    expect(useUi.getState().agentsOpen).toBe(true)

    // Second trigger click closes the popover and ends the link.
    click(byLabel("Agents, sharing"))
    expect(useUi.getState().agentsOpen).toBe(false)
    expect(useAgentBridge.getState()).toMatchObject({ phase: "idle", session: null })
    expect(document.getElementById("agents-topbar-panel")).toBeNull()
    await vi.waitFor(() => expect(server.revoked.length).toBeGreaterThan(0))

    // Reopen and close via the panel's close button.
    click(byLabel("Agents"))
    await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("active"))
    click(byLabel("Close Agents"))
    expect(useUi.getState().agentsOpen).toBe(false)
    expect(useAgentBridge.getState()).toMatchObject({ phase: "idle", session: null })
    await vi.waitFor(() => expect(server.revoked.length).toBeGreaterThan(1))

    // Reopen and stop sharing: the popover stays open, the link ends.
    click(byLabel("Agents"))
    await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("active"))
    click(buttons().find((b) => b.textContent?.trim() === "Stop sharing"))
    expect(useUi.getState().agentsOpen).toBe(true)
    expect(useAgentBridge.getState()).toMatchObject({ phase: "ended", endReason: "stopped", session: null })
    expect(document.body.textContent).toContain("Sharing was stopped.")
    expect(byLabel("Agents")).toBeTruthy()
  })

  it("keeps the link and popover across a project switch and remount without a new session", async () => {
    const first = createProject("First board")
    const second = createProject("Second board")
    projectApi().open(first, { revision: 1, role: "owner" })
    const server = fakeAgentServer()
    connectAgentBridge(createWebAgentBridge({ Panel: AgentsPanel, TopBar: AgentsTopBar }))
    useUi.getState().setLeftPanel("parts")
    mount(<AgentsTopBar />)

    click(byLabel("Agents"))
    await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("active"))
    const sessionId = useAgentBridge.getState().session?.id
    const link = useAgentBridge.getState().session?.link
    expect(sessionId).toBe("s-1")

    projectApi().open(second, { revision: 1, role: "owner" })
    await vi.waitFor(() => expect(server.heartbeats.some((b) => (b.project as { id?: string } | null)?.id === second.id)).toBe(true))
    expect(useAgentBridge.getState()).toMatchObject({ phase: "active", projectId: second.id, projectName: "Second board" })

    // An editor remount after a route change, as a project switch without a page refresh does.
    act(() => root.unmount())
    root = createRoot(host)
    mount(<AgentsTopBar />)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(useUi.getState().agentsOpen).toBe(true)
    expect(document.getElementById("agents-topbar-panel")).toBeTruthy()
    expect((document.getElementById("agent-bridge-link") as HTMLInputElement).value).toBe(link)
    expect(useAgentBridge.getState()).toMatchObject({ phase: "active", projectId: second.id, projectName: "Second board" })
    expect(useAgentBridge.getState().session?.id).toBe(sessionId)
    expect(server.posts).toBe(1)
    expect(server.revoked).toEqual([])
    expect(document.body.textContent).toContain("Second board")
    expect(useUi.getState().copilotOpen).toBe(false)
    expect(useUi.getState().leftPanel).toBe("parts")
  })

  it("shows the read-only state in the top-bar panel for a viewer project", () => {
    const project = createProject("Viewer board")
    projectApi().open(project, { revision: 1, role: "viewer" })
    fakeAgentServer()
    connectAgentBridge(createWebAgentBridge({ Panel: AgentsPanel, TopBar: AgentsTopBar }))
    useUi.getState().setAgentsOpen(true)
    mount(<AgentsTopBar />)
    expect(document.body.textContent).toContain("View only:")
    expect(document.body.textContent).toContain("cannot edit it or open/create another project")
  })

  it("opens and closes the top-bar popover from the View menu", async () => {
    const project = createProject("Menu board")
    projectApi().open(project, { revision: 1, role: "owner" })
    fakeAgentServer()
    connectAgentBridge(createWebAgentBridge({ Panel: AgentsPanel, TopBar: AgentsTopBar }))
    mount(
      <>
        <TopBar />
        <MenuBar host={{ visitor: false }} />
      </>,
    )
    const viewMenu = buttons().find((b) => b.textContent === "View" && b.getAttribute("role") === "menuitem")!
    click(viewMenu)
    const agentsItem = () => [...document.querySelectorAll('[role="menu"] [role="menuitemcheckbox"]')].find((b) => b.textContent?.includes("Agents")) as HTMLButtonElement | undefined
    expect(agentsItem()?.getAttribute("aria-checked")).toBe("false")
    click(agentsItem())
    await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("active"))
    expect(useUi.getState().agentsOpen).toBe(true)
    expect(document.getElementById("agents-topbar-panel")).toBeTruthy()
    click(viewMenu)
    expect(agentsItem()?.getAttribute("aria-checked")).toBe("true")
    click(agentsItem())
    expect(useUi.getState().agentsOpen).toBe(false)
    expect(document.getElementById("agents-topbar-panel")).toBeNull()
  })

  it("toggles the top-bar popover with Ctrl+L", async () => {
    const project = createProject("Shortcut board")
    projectApi().open(project, { revision: 1, role: "owner" })
    fakeAgentServer()
    connectAgentBridge(createWebAgentBridge({ Panel: AgentsPanel, TopBar: AgentsTopBar }))
    mount(<EditorSession />)
    const press = () =>
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "l", ctrlKey: true, bubbles: true, cancelable: true }))
      })
    press()
    await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("active"))
    expect(useUi.getState().agentsOpen).toBe(true)
    expect(useUi.getState().copilotOpen).toBe(false)
    press()
    expect(useUi.getState().agentsOpen).toBe(false)
    expect(useAgentBridge.getState().session).toBeNull()
  })
})
