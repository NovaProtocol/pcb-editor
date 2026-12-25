import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  agentBridgeToolAllowed,
  agentLink,
  agentPrompt,
  bridgeStateOnActivity,
  bridgeStateOnCreated,
  bridgeStateOnEnded,
  bridgeStateOnProjectChanged,
  bridgeStateOnStart,
  bridgeStatusLabel,
  executeAgentTool,
  initialAgentBridgeState,
  networkFailure,
  normalizeCallToolResult,
  openAgents,
  resetAgentBridgeForTests,
  scopeAgentToolArgs,
  scopedCallHost,
  useAgentBridge,
} from "../web/agentBridge"
import { addComponent, createProject } from "../src/model/ops"
import { setLookRenderer, type Board3dView, type LookImage, type LookRenderer } from "../src/ai/vision/encode"
import { projectApi } from "../src/store/projectStore"
import { MCP_TOOLS } from "../desktop/mcp/tools"
import { projectRecord, type OutgoingBatch, type ProjectRecord, type ProjectStorage, type StoredProject } from "../src/store/storage"
import { serializeProject } from "../src/model/projectFile"
import type { Project } from "../src/model/types"

// The temporary agent link, client side: capability checks, scoped arguments, session state,
// and running the editor's own project tools through a one-project host.

const PICTURE: LookImage = { mediaType: "image/png", base64: Buffer.from("bridge-picture").toString("base64"), width: 320, height: 240, bytes: 14 }

interface DrawCall {
  kind: "svg" | "3d"
  svg?: string
  view?: Board3dView
}

let draws: DrawCall[] = []
const fakeRenderer: LookRenderer = {
  async svg(svg, size) {
    draws.push({ kind: "svg", svg })
    return { ...PICTURE, width: size.width, height: size.height }
  },
  async board3d(_project, view, size) {
    draws.push({ kind: "3d", view })
    return { ...PICTURE, width: size.width, height: size.height }
  },
}

beforeEach(() => {
  draws = []
  setLookRenderer(fakeRenderer)
})
afterEach(() => setLookRenderer(undefined))

/** One project in memory, as the page's server storage holds it. */
function storedBoard(id = "p-1", name = "Agent Board") {
  let project = createProject(name)
  let revision = 1
  let content = serializeProject(project)
  const pushes: { id: string; batch: OutgoingBatch }[] = []
  const replaces: { id: string; baseRevision: number; record: ProjectRecord }[] = []
  const stored = (): StoredProject => ({
    id,
    content,
    revision,
    formatVersion: projectRecord(project).formatVersion,
    role: "owner",
    createdAt: 1_000,
    updatedAt: 2_000,
  })
  const storage = {
    location: "folder" as const,
    watchList: () => () => {},
    load: async (wanted: string) => (wanted === id ? stored() : null),
    create: async () => {
      throw new Error("create is not available on the temporary link")
    },
    push: async (wanted: string, batch: OutgoingBatch) => {
      pushes.push({ id: wanted, batch })
      if (wanted !== id) return { ok: false as const, reason: "forbidden" as const }
      revision += 1
      return { ok: true as const, revision }
    },
    replace: async (wanted: string, baseRevision: number, record: ProjectRecord) => {
      replaces.push({ id: wanted, baseRevision, record })
      if (wanted !== id) return { ok: false as const, reason: "forbidden" as const }
      if (baseRevision !== revision) return { ok: false as const, reason: "conflict" as const }
      content = record.content
      revision += 1
      return { ok: true as const, revision }
    },
    watchChanges: () => () => {},
    remove: async () => {},
  } satisfies Pick<ProjectStorage, "location" | "watchList" | "load" | "create" | "push" | "replace" | "watchChanges" | "remove">
  return { id, storage: storage as unknown as ProjectStorage, pushes, replaces, setProject: (next: Project) => { project = next; content = serializeProject(next) } }
}

describe("temporary agent capability", () => {
  it("allows project tools including read_guide, and excludes admin and export tools", () => {
    for (const name of ["look", "get_design", "get_wiring", "search_parts", "run_checks", "simulate", "add_component", "update_project", "read_guide"]) {
      expect(agentBridgeToolAllowed(name), name).toBe(true)
    }
    for (const name of ["list_projects", "create_project", "delete_project", "export_files"]) {
      expect(agentBridgeToolAllowed(name), name).toBe(false)
    }
    expect(agentBridgeToolAllowed("not_a_tool")).toBe(false)
  })

  it("forces project_id to the bound project and refuses another or a bad shape", () => {
    expect(scopeAgentToolArgs("look", { target: "schematic" }, "p-1")).toEqual({
      ok: true,
      args: { target: "schematic", project_id: "p-1" },
    })
    expect(scopeAgentToolArgs("update_project", { name: "Renamed" }, "p-1")).toEqual({
      ok: true,
      args: { name: "Renamed", project_id: "p-1" },
    })
    expect(scopeAgentToolArgs("read_guide", { topic: "design" }, "p-1")).toEqual({
      ok: true,
      args: { topic: "design", project_id: "p-1" },
    })
    expect(scopeAgentToolArgs("get_design", { project_id: "p-2" }, "p-1")).toEqual({
      ok: false,
      status: 403,
      error: "This link is bound to project p-1 and cannot access another project.",
    })
    expect(scopeAgentToolArgs("get_design", [], "p-1")).toEqual({ ok: false, status: 400, error: "Tool arguments must be a JSON object." })
    expect(scopeAgentToolArgs("list_projects", {}, "p-1")).toMatchObject({ ok: false, status: 403 })
    expect(scopeAgentToolArgs("nope", {}, "p-1")).toMatchObject({ ok: false, status: 404 })
  })

  it("refuses mutating tools on a read-only link and allows the read tools and read_guide", () => {
    for (const name of ["get_design", "get_wiring", "search_parts", "run_checks", "simulate", "look", "read_guide"]) {
      expect(scopeAgentToolArgs(name, {}, "p-1", true), name).toMatchObject({ ok: true })
    }
    for (const name of ["add_component", "update_project", "connect", "layout_pcb", "remove_component"]) {
      expect(scopeAgentToolArgs(name, {}, "p-1", true), name).toMatchObject({ ok: false, status: 403, error: expect.stringMatching(/read-only/) })
    }
  })

  it("makes a host that cannot list, create or write another project, or export", () => {
    const board = storedBoard()
    const host = scopedCallHost(board.id, board.storage, "https://example.test/")
    expect("saveExport" in host).toBe(false)
    expect(host.projectUrl(board.id)).toBe("https://example.test/p/p-1")
    return (async () => {
      expect((await host.projects.list()).map((p) => p.id)).toEqual([board.id])
      expect(await host.projects.load("p-2")).toBeNull()
      expect((await host.projects.load(board.id))?.id).toBe(board.id)
      await expect(host.projects.create({ name: "New", description: "", componentCount: 0, content: "{}", formatVersion: 1 })).rejects.toThrow(/limited to the open project/)
      expect(await host.projects.push("p-2", { clientId: "c", batch: 1, changes: [], formatVersion: 1, componentCount: 0 })).toEqual({ ok: false, reason: "forbidden" })
      expect(await host.projects.replace("p-2", 1, { name: "New", description: "", componentCount: 0, content: "{}", formatVersion: 1 })).toEqual({ ok: false, reason: "forbidden" })
      expect(board.pushes).toHaveLength(0)
      expect(board.replaces).toHaveLength(0)
      const readOnlyHost = scopedCallHost(board.id, board.storage, "https://example.test/", true)
      expect(await readOnlyHost.projects.push(board.id, { clientId: "c", batch: 2, changes: [], formatVersion: 1, componentCount: 0 })).toEqual({ ok: false, reason: "forbidden" })
      expect(await readOnlyHost.projects.replace(board.id, 1, { name: "New", description: "", componentCount: 0, content: "{}", formatVersion: 1 })).toEqual({ ok: false, reason: "forbidden" })
      expect(board.pushes).toHaveLength(0)
      expect(board.replaces).toHaveLength(0)
    })()
  })

  it("normalizes tool text and image content", () => {
    expect(normalizeCallToolResult({ content: [{ type: "text", text: "one" }, { type: "text", text: "two" }, { type: "image", data: "abc", mimeType: "image/png" }] })).toEqual({
      result: "one\ntwo",
      images: [{ mediaType: "image/png", base64: "abc" }],
    })
    expect(normalizeCallToolResult({ content: [{ type: "text", text: "bad" }], isError: true })).toEqual({ result: "bad", isError: true })
  })
})

describe("self-hosted agent link copy", () => {
  it("lists neutral tool descriptions and self-hosted guides without hosted claims", async () => {
    const hostedClaim = /Sakura|LCSC|supplier|parts database|\bPro\b|\bsign[ -]?in\b|\baccount\b|\bupgrade\b|\bcredits?\b|\bFree plan\b/i
    for (const tool of MCP_TOOLS) expect(tool.description, tool.name).not.toMatch(hostedClaim)
    const noConnect = MCP_TOOLS.find((t) => t.name === "set_no_connect")!
    expect(noConnect.description).toContain("Checks stop reporting them")
    expect(noConnect.description).not.toContain("Checks stops")
    const board = storedBoard()
    for (const topic of ["design", "editor", "power", "carrier-boards"]) {
      const out = await executeAgentTool({ projectId: board.id, name: "read_guide", args: { topic }, storage: board.storage })
      expect(out.isError, out.result).toBeUndefined()
      expect(out.result, topic).not.toMatch(hostedClaim)
      expect(out.result, topic).not.toMatch(/read_datasheet|web_search|read_web_page/)
    }
    const design = await executeAgentTool({ projectId: board.id, name: "read_guide", args: { topic: "design" }, storage: board.storage })
    expect(design.result).toContain("built-in library")
    expect(design.result).toContain("Generic IC")
    expect(design.result).toContain("Import KiCad")
    expect(design.result).toMatch(/from memory/)
  })
})

describe("temporary agent session state", () => {
  it("moves from starting to active to ended and drops the token on end", () => {
    const project = { id: "p-1", name: "Agent Board", description: "One board" }
    const started = bridgeStateOnStart(project)
    expect(started).toMatchObject({ phase: "starting", projectId: "p-1", projectName: "Agent Board", session: null })
    expect(bridgeStatusLabel(started)).toBe("Starting…")

    const created = bridgeStateOnCreated(
      started,
      { id: "s-1", token: "tok", path: "/agent/tok", project, readOnly: true, expiresAt: 5_000, ttlMs: 40_000 },
      "https://example.test/",
      1_000,
    )
    expect(created.phase).toBe("active")
    expect(created.session).toMatchObject({ id: "s-1", token: "tok", link: "https://example.test/agent/tok", projectId: "p-1", readOnly: true })
    expect(created.session?.expiresAt).toBe(5_000)
    expect(bridgeStatusLabel(created)).toBe("Waiting for an agent")

    const working = bridgeStateOnActivity(created, { agentCalls: 3, pendingRequests: 1 }, 9_000, 2_000)
    expect(working.session?.expiresAt).toBe(9_000)
    expect(working.session?.readOnly).toBe(true)
    expect(working.activity).toMatchObject({ agentCalls: 3, pendingRequests: 1 })
    expect(bridgeStatusLabel(working)).toBe("Agent working…")
    const connected = bridgeStateOnActivity(created, { agentCalls: 3, pendingRequests: 0 }, 9_000, 2_000)
    expect(bridgeStatusLabel(connected)).toBe("Connected")

    const ended = bridgeStateOnEnded(working, "stopped", "Sharing was stopped.")
    expect(ended).toMatchObject({ phase: "ended", session: null, endReason: "stopped", error: "Sharing was stopped." })
    expect(ended.activity.pendingRequests).toBe(0)
    expect(bridgeStatusLabel(ended)).toBe("Ended")
    const failed = bridgeStateOnEnded(working, "error", "Offline")
    expect(failed).toMatchObject({ phase: "error", session: null, error: "Offline" })
    expect(bridgeStatusLabel(failed)).toBe("Couldn't start")
  })

  it("resets state for another project and keeps it when the same project stays open", () => {
    const project = { id: "p-1", name: "Agent Board", description: "" }
    const created = bridgeStateOnCreated(
      bridgeStateOnStart(project),
      { id: "s-1", token: "tok", path: "/agent/tok", project, expiresAt: 5_000, ttlMs: 40_000 },
      "https://example.test",
      1_000,
    )
    expect(bridgeStateOnProjectChanged(created, { id: "p-1", name: "Renamed" })).toBe(created)
    const other = bridgeStateOnProjectChanged(created, { id: "p-2", name: "Other" })
    expect(other).toMatchObject({ phase: "idle", projectId: "p-2", projectName: "Other", session: null })
    expect(other.session).toBeNull()
    expect(bridgeStateOnProjectChanged(created, null)).toMatchObject({ phase: "idle", projectId: null, session: null })
    expect(initialAgentBridgeState().phase).toBe("idle")
  })

  it("sends readOnly for a viewer project and keeps it through polling", async () => {
    resetAgentBridgeForTests()
    const project = createProject("Read only board")
    projectApi().open(project, { revision: 1, role: "viewer" })
    const calls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      const expiresAt = Date.now() + 40_000
      if (String(url) === "/api/agent/sessions" && init?.method === "POST") {
        return Response.json({
          id: "s-ro",
          token: "tok-ro",
          path: "/agent/tok-ro",
          project: { id: project.id, name: project.name, description: "" },
          readOnly: true,
          expiresAt,
          ttlMs: 40_000,
        })
      }
      if (String(url).includes("/requests")) {
        return Response.json({
          status: "active",
          requests: [],
          readOnly: true,
          expiresAt,
          ttlMs: 40_000,
          activity: { agentCalls: 0, lastAgentCallAt: null, lastClientPollAt: Date.now(), lastHeartbeatAt: null, lastToolAt: null, pendingRequests: 0 },
        })
      }
      if (String(url).includes("/heartbeat")) return Response.json({ status: "active", readOnly: true, expiresAt, ttlMs: 40_000, activity: {} })
      if (String(url).includes("/revoke")) return Response.json({ ok: true })
      return Response.json({})
    })
    try {
      openAgents()
      await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("active"))
      const post = calls.find((c) => c.url === "/api/agent/sessions")
      expect(post).toBeTruthy()
      expect(JSON.parse(String(post!.init?.body))).toEqual({ projectId: project.id, readOnly: true })
      expect(useAgentBridge.getState().session?.readOnly).toBe(true)
      await vi.waitFor(() => expect(useAgentBridge.getState().activity.lastClientPollAt).not.toBeNull())
      expect(useAgentBridge.getState().session?.readOnly).toBe(true)
    } finally {
      resetAgentBridgeForTests()
      vi.unstubAllGlobals()
      projectApi().close()
    }
  })

  it("maps browser network failures to an actionable message with raw detail secondary", () => {
    expect(networkFailure(new TypeError("Failed to fetch"))).toEqual({
      message: "Couldn't reach the server. Check that it is running and try again.",
      detail: "Failed to fetch",
    })
    expect(networkFailure(new TypeError("NetworkError when attempting to fetch resource."))).toMatchObject({
      message: "Couldn't reach the server. Check that it is running and try again.",
      detail: "NetworkError when attempting to fetch resource.",
    })
    expect(networkFailure(new Error("Something else"))).toEqual({ message: "Something else", detail: null })
  })

  it("shows a human message when starting sharing cannot reach the server", async () => {
    resetAgentBridgeForTests()
    const project = createProject("Offline board")
    projectApi().open(project, { revision: 1, role: "owner" })
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch")
    })
    try {
      openAgents()
      await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("error"))
      expect(useAgentBridge.getState().error).toBe("Couldn't reach the server. Check that it is running and try again.")
      expect(useAgentBridge.getState().errorDetail).toBe("Failed to fetch")
    } finally {
      resetAgentBridgeForTests()
      vi.unstubAllGlobals()
      projectApi().close()
    }
  })

  it("surfaces the real ended reason from a poll response", async () => {
    const cases: Array<{ status: number; reason: string; error: string }> = [
      { status: 410, reason: "expired", error: "The temporary link expired." },
      { status: 410, reason: "revoked", error: "The temporary link was revoked." },
      { status: 410, reason: "replaced", error: "Sharing was replaced by a newer link." },
      { status: 404, reason: "restarted", error: "The server restarted, so the temporary link ended." },
    ]
    for (const item of cases) {
      resetAgentBridgeForTests()
      const project = createProject(`Reason ${item.reason}`)
      projectApi().open(project, { revision: 1, role: "owner" })
      vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (String(url) === "/api/agent/sessions" && init?.method === "POST") {
          return Response.json({
            id: "s-reason",
            token: "tok-reason",
            path: "/agent/tok-reason",
            project: { id: project.id, name: project.name, description: "" },
            expiresAt: Date.now() + 40_000,
            ttlMs: 40_000,
          })
        }
        if (String(url).includes("/requests")) return Response.json({ error: "This session has ended.", reason: item.reason }, { status: item.status })
        if (String(url).includes("/heartbeat")) return Response.json({ ok: true })
        if (String(url).includes("/revoke")) return Response.json({ ok: true })
        return Response.json({})
      })
      try {
        openAgents()
        await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("ended"))
        expect(useAgentBridge.getState().endReason).toBe(item.reason)
        expect(useAgentBridge.getState().error).toBe(item.error)
      } finally {
        resetAgentBridgeForTests()
        vi.unstubAllGlobals()
        projectApi().close()
      }
    }
  })

  it("surfaces the real ended reason from a heartbeat response", async () => {
    resetAgentBridgeForTests()
    const project = createProject("Heartbeat reason board")
    projectApi().open(project, { revision: 1, role: "owner" })
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/agent/sessions" && init?.method === "POST") {
        return Response.json({
          id: "s-heart",
          token: "tok-heart",
          path: "/agent/tok-heart",
          project: { id: project.id, name: project.name, description: "" },
          expiresAt: Date.now() + 40_000,
          ttlMs: 250,
        })
      }
      if (String(url).includes("/requests")) {
        return Response.json({
          status: "active",
          requests: [],
          readOnly: false,
          expiresAt: Date.now() + 40_000,
          ttlMs: 250,
          activity: { agentCalls: 0, lastAgentCallAt: null, lastClientPollAt: Date.now(), lastHeartbeatAt: null, lastToolAt: null, pendingRequests: 0 },
        })
      }
      if (String(url).includes("/heartbeat")) return Response.json({ error: "This session was replaced.", reason: "replaced" }, { status: 410 })
      if (String(url).includes("/revoke")) return Response.json({ ok: true })
      return Response.json({})
    })
    try {
      openAgents()
      await vi.waitFor(() => expect(useAgentBridge.getState().phase).toBe("ended"), { timeout: 4000 })
      expect(useAgentBridge.getState().endReason).toBe("replaced")
      expect(useAgentBridge.getState().error).toBe("Sharing was replaced by a newer link.")
    } finally {
      resetAgentBridgeForTests()
      vi.unstubAllGlobals()
      projectApi().close()
    }
  })

  it("builds the link and a short prompt naming the project and temporary scope", () => {
    expect(agentLink("https://example.test/", "tok")).toBe("https://example.test/agent/tok")
    expect(agentLink("https://example.test", "tok")).toBe("https://example.test/agent/tok")
    const prompt = agentPrompt("Agent Board", "https://example.test/agent/tok")
    expect(prompt).toContain("https://example.test/agent/tok")
    expect(prompt).toContain('"Agent Board"')
    expect(prompt).toMatch(/temporary/)
  })
})

describe("the editor's tools behind the temporary link", () => {
  it("draws pictures for look (schematic, PCB and 3D) and returns them as relayable images", async () => {
    const board = storedBoard()
    const schematic = await executeAgentTool({ projectId: board.id, name: "look", args: { target: "schematic" }, storage: board.storage })
    expect(schematic.isError).toBeUndefined()
    expect(schematic.result).toContain("schematic")
    expect(schematic.images).toHaveLength(1)
    expect(schematic.images?.[0]).toMatchObject({ mediaType: "image/png", base64: PICTURE.base64 })
    expect(draws[0]).toMatchObject({ kind: "svg" })
    expect(draws[0].svg).toContain("<svg")

    const pcb = await executeAgentTool({ projectId: board.id, name: "look", args: { target: "pcb" }, storage: board.storage })
    expect(pcb.isError).toBeUndefined()
    expect(pcb.images).toHaveLength(1)
    expect(pcb.result).toContain("PCB")
    expect(draws.filter((d) => d.kind === "svg")).toHaveLength(2)

    const placed = addComponent(createProject("Agent Board"), "resistor", { sch: { x: 0, y: 0, rot: 0 }, pcb: { x: 0, y: 0, rot: 0 } })
    const withPart: Project = {
      ...placed.project,
      components: placed.project.components.map((c) => (c.id === placed.component.id ? { ...c, pcb: { ...c.pcb, x: 0, y: 0, placed: true } } : c)),
    }
    const board3d = storedBoard()
    board3d.setProject(withPart)
    const three = await executeAgentTool({ projectId: board3d.id, name: "look", args: { target: "3d", side: "top" }, storage: board3d.storage })
    expect(three.isError).toBeUndefined()
    expect(three.images).toHaveLength(1)
    expect(three.result).toContain("3D")
    expect(draws.at(-1)).toMatchObject({ kind: "3d", view: "top" })
  })

  it("runs design, wiring, parts and checks tools on the bound project with project_id filled in", async () => {
    const board = storedBoard()
    const design = await executeAgentTool({ projectId: board.id, name: "get_design", args: {}, storage: board.storage })
    expect(design.isError).toBeUndefined()
    expect(design.result).toContain("Agent Board")
    const wiring = await executeAgentTool({ projectId: board.id, name: "get_wiring", args: {}, storage: board.storage })
    expect(wiring.isError).toBeUndefined()
    expect(wiring.result.length).toBeGreaterThan(0)
    const parts = await executeAgentTool({ projectId: board.id, name: "search_parts", args: { query: "resistor" }, storage: board.storage })
    expect(parts.isError).toBeUndefined()
    expect(parts.result.toLowerCase()).toContain("resistor")
    const checks = await executeAgentTool({ projectId: board.id, name: "run_checks", args: {}, storage: board.storage })
    expect(checks.isError).toBeUndefined()
    expect(checks.result.length).toBeGreaterThan(0)
    const guide = await executeAgentTool({ projectId: board.id, name: "read_guide", args: { topic: "design" }, storage: board.storage })
    expect(guide.isError).toBeUndefined()
    expect(guide.result).toMatch(/How designs work here/)
  })

  it("runs read tools and read_guide on a read-only link, and refuses edits and mutations", async () => {
    const board = storedBoard()
    const design = await executeAgentTool({ projectId: board.id, name: "get_design", args: {}, readOnly: true, storage: board.storage })
    expect(design.isError).toBeUndefined()
    const guide = await executeAgentTool({ projectId: board.id, name: "read_guide", args: { topic: "design" }, readOnly: true, storage: board.storage })
    expect(guide.isError).toBeUndefined()
    const added = await executeAgentTool({ projectId: board.id, name: "add_component", args: { part_id: "resistor" }, readOnly: true, storage: board.storage })
    expect(added.isError).toBe(true)
    expect(added.result).toMatch(/read-only/)
    const renamed = await executeAgentTool({ projectId: board.id, name: "update_project", args: { name: "Nope" }, readOnly: true, storage: board.storage })
    expect(renamed.isError).toBe(true)
    expect(renamed.result).toMatch(/read-only/)
    expect(board.pushes).toHaveLength(0)
    expect(board.replaces).toHaveLength(0)
  })

  it("edits the bound project and refuses another project or an admin tool", async () => {
    const board = storedBoard()
    const added = await executeAgentTool({ projectId: board.id, name: "add_component", args: { part_id: "resistor", x: 0, y: 0 }, storage: board.storage })
    expect(added.isError, added.result).toBeUndefined()
    expect(added.result).toMatch(/R1|resistor/i)
    expect(board.pushes).toHaveLength(1)
    expect(board.pushes[0].id).toBe(board.id)
    expect(board.pushes[0].batch.changes.length).toBeGreaterThan(0)

    const wrong = await executeAgentTool({ projectId: board.id, name: "get_design", args: { project_id: "p-2" }, storage: board.storage })
    expect(wrong.isError).toBe(true)
    expect(wrong.result).toContain("bound to project p-1")
    const admin = await executeAgentTool({ projectId: board.id, name: "list_projects", args: {}, storage: board.storage })
    expect(admin.isError).toBe(true)
    expect(admin.result).toContain("not available")
    const exported = await executeAgentTool({ projectId: board.id, name: "export_files", args: { format: "gerber" }, storage: board.storage })
    expect(exported.isError).toBe(true)
    expect(board.pushes).toHaveLength(1)
    expect(board.replaces).toHaveLength(0)
  })
})
