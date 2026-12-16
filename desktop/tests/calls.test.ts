import { AsyncLocalStorage } from "node:async_hooks"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { useScopeStorageOnce, type Scope } from "../../src/model/scope"
import { callTool, type CallHost, type McpToolResult } from "../mcp/calls"
import { MCP_TOOLS } from "../mcp/tools"
import { TOPIC_NAMES, TOPICS } from "../../src/ai/topicGuides"
import { ProjectFolder } from "../main/projects"

useScopeStorageOnce(() => new AsyncLocalStorage<Scope>())

let root: string
let folder: ProjectFolder
let host: CallHost
const exported: { name: string; bytes: Uint8Array }[] = []

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "cb-calls-"))
  folder = await ProjectFolder.open(path.join(root, "Projects"), { indexFile: path.join(root, "index.json") })
  host = {
    projects: folder,
    projectUrl: (id) => `cherryblossom://p/${id}`,
    saveExport: async (name, bytes) => {
      exported.push({ name, bytes })
      return path.join(root, "Downloads", name)
    },
  }
})

afterAll(async () => {
  folder.close()
  await rm(root, { recursive: true, force: true })
})

const textOf = (r: McpToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")
const call = (name: string, args: Record<string, unknown> = {}) => callTool(host, name, args)

describe("the tools an assistant gets", () => {
  test("lists Sakura's tools that work offline, each taking the project", () => {
    const names = MCP_TOOLS.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(["read_guide", "list_projects", "create_project", "export_files", "get_design", "add_component", "connect", "route_pcb", "look"]))
    for (const gone of ["web_search", "read_web_page", "undo", "show_sheet", "find_part", "read_datasheet", "save_version"]) expect(names).not.toContain(gone)
    const add = MCP_TOOLS.find((t) => t.name === "add_component")!
    expect(add.inputSchema.required).toContain("project_id")
    expect(MCP_TOOLS.find((t) => t.name === "search_parts")!.inputSchema.required ?? []).not.toContain("project_id")
    expect(new Set(names).size).toBe(names.length)
  })

  test("reads the design guide, and the topic guides Sakura reads", async () => {
    expect(textOf(await call("read_guide"))).toMatch(/How designs work here/)
    expect((await call("read_guide", { topic: "nope" })).isError).toBe(true)
    expect(textOf(await call("read_guide", { topic: "mains-and-relays" }))).toBe(TOPICS["mains-and-relays"].text)
    expect(textOf(await call("read_guide", { guide: "power" }))).toBe(TOPICS.power.text)
    const readGuide = MCP_TOOLS.find((t) => t.name === "read_guide")!
    expect(readGuide.inputSchema.properties?.topic).toMatchObject({ enum: expect.arrayContaining(["design", ...TOPIC_NAMES]) })
  })

  test("lists the hand copper tools", () => {
    const tools = new Map(MCP_TOOLS.map((t) => [t.name, t]))
    expect(tools.get("place_vias")!.annotations.readOnlyHint).toBe(false)
    expect(tools.get("move_via")!.inputSchema.required).toEqual(["project_id", "id"])
  })

  test("lists pcb_draw as one that can delete, and look with a sheet", () => {
    const tools = new Map(MCP_TOOLS.map((t) => [t.name, t]))
    expect(tools.get("pcb_draw")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    expect(tools.get("look")!.inputSchema.properties!.sheet).toBeDefined()
  })

  test("builds a board on a project in the folder, saving each edit to its file", async () => {
    expect(textOf(await call("list_projects"))).toMatch(/no projects yet/)
    const created = textOf(await call("create_project", { name: "LED board", description: "A resistor and an LED" }))
    const id = created.match(/project_id (\S+)\)/)![1]
    expect(created).toContain(`cherryblossom://p/${id}`)

    const added = await call("add_component", { project_id: id, part_id: "resistor", ref: "R1" })
    expect(added.isError, textOf(added)).toBeFalsy()
    await call("add_component", { project_id: id, part_id: "led", ref: "D1" })
    const wired = await call("connect", { project_id: id, pins: ["R1.2", "D1.1"] })
    expect(wired.isError, textOf(wired)).toBeFalsy()

    const design = textOf(await call("get_design", { project_id: id }))
    expect(design).toMatch(/R1/)
    expect(design).toMatch(/D1/)
    const file = JSON.parse(await readFile(folder.fileOf(id), "utf8"))
    expect(file.project.components.map((c: { ref: string }) => c.ref).sort()).toEqual(["D1", "R1"])
    expect((await folder.load(id))!.revision).toBeGreaterThan(1)
    expect(JSON.parse(textOf(await call("list_projects"))).projects).toMatchObject([{ project_id: id, name: "LED board", parts: 2 }])
  })

  test("copies, renames and exports a project", async () => {
    const [{ id }] = await folder.list()
    const copied = textOf(await call("create_project", { copy_of: id }))
    expect(copied).toMatch(/into a new project, "LED board copy"/)
    const copyId = copied.match(/project_id (\S+)\)/)![1]
    expect(textOf(await call("update_project", { project_id: copyId, name: "LED board v2" }))).toMatch(/Updated "LED board v2"/)
    expect((await folder.list()).map((p) => p.name).sort()).toEqual(["LED board", "LED board v2"])

    const bom = textOf(await call("export_files", { project_id: id, format: "bom" }))
    expect(bom).toMatch(/led-board\.bom\.csv/)
    expect(bom).toMatch(/```csv/)
    const project = await call("export_files", { project_id: id, format: "json" })
    expect(textOf(project)).toMatch(/project file/)
    expect(JSON.parse(new TextDecoder().decode(exported.at(-1)!.bytes)).project.name).toBe("LED board")
    expect((await call("export_files", { project_id: id, format: "pdf" })).isError).toBe(true)
  })

  test("answers what it can't do as errors, never by throwing", async () => {
    expect(textOf(await call("nope"))).toMatch(/Unknown tool/)
    expect(textOf(await call("get_design"))).toMatch(/project_id is required/)
    expect(textOf(await call("get_design", { project_id: "p_missing" }))).toMatch(/no project p_missing/)
    const lookup = await call("search_parts", { query: "resistor" })
    expect(lookup.isError).toBeFalsy()
  })
})
