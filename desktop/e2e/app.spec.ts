import { existsSync } from "node:fs"
import { readFile, readdir } from "node:fs/promises"
import path from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { expect, test, type Page } from "@playwright/test"
import { APP, ELECTRON, launch, type Desktop } from "./launch"

// The app as an assistant drives it, one app for the whole file: its tests follow each other, on
// the project the first one makes.

type Hook = {
  __cherryblossom: {
    projectApi: () => {
      project: { id: string; name: string; components: { ref: string }[] } | null
      commit: (fn: (p: { name: string }) => unknown) => void
    }
  }
}

let desktop: Desktop
let page: Page
let mcp: Client

const dirs = () => desktop.dirs

async function serverUrl(): Promise<string> {
  const file = path.join(dirs().user, "mcp.json")
  await expect.poll(async () => (existsSync(file) ? JSON.parse(await readFile(file, "utf8")).url : null), { timeout: 15_000 }).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
  return JSON.parse(await readFile(file, "utf8")).url as string
}

const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) => (result.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n")

test.beforeAll(async () => {
  desktop = await launch()
  page = desktop.page
  mcp = new Client({ name: "e2e", version: "1" })
  await mcp.connect(new StreamableHTTPClientTransport(new URL(await serverUrl())))
})

test.afterAll(async () => {
  await mcp?.close()
  await desktop?.close()
})

test("an assistant's project and edits show live in the app, and land in the projects folder", async () => {
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible()

  const created = textOf(await mcp.callTool({ name: "create_project", arguments: { name: "Desk lamp", description: "An LED and its resistor" } }))
  const id = created.match(/project_id (\S+)\)/)![1]
  // The dashboard lists it as soon as it is made.
  await expect(page.getByText("Desk lamp")).toBeVisible()
  await page.getByText("Desk lamp").click()
  await expect(page).toHaveURL(new RegExp(`/p/${id}$`))
  await page.waitForFunction(() => !!(window as unknown as Hook).__cherryblossom?.projectApi().project)

  const added = await mcp.callTool({ name: "add_component", arguments: { project_id: id, parts: [{ part_id: "resistor", ref: "R1" }, { part_id: "led", ref: "D1" }] } })
  expect(added.isError, textOf(added)).toBeFalsy()
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Hook).__cherryblossom.projectApi().project?.components.map((c) => c.ref).sort()))
    .toEqual(["D1", "R1"])

  const file = path.join(dirs().projects, `${id}.json`)
  const refs = async () => (JSON.parse(await readFile(file, "utf8")) as { project: { components: { ref: string }[] } }).project.components.map((c) => c.ref).sort()
  expect(await refs()).toEqual(["D1", "R1"])

  // An edit in the window lands in the file, and the assistant reads it.
  await page.evaluate(() => (window as unknown as Hook).__cherryblossom.projectApi().commit((p) => ({ ...p, name: "Desk lamp v2" })))
  await expect.poll(async () => JSON.parse(await readFile(file, "utf8")).project.name).toBe("Desk lamp v2")
  expect(textOf(await mcp.callTool({ name: "list_projects", arguments: {} }))).toContain("Desk lamp v2")
})

test("tools that need a page run in the hidden window: look draws a picture, the router routes, the simulator simulates", async () => {
  const [{ project_id: id }] = JSON.parse(textOf(await mcp.callTool({ name: "list_projects", arguments: {} }))).projects as { project_id: string }[]
  const wired = await mcp.callTool({ name: "connect", arguments: { project_id: id, pins: ["R1.2", "D1.1"] } })
  expect(wired.isError, textOf(wired)).toBeFalsy()
  const look = await mcp.callTool({ name: "look", arguments: { project_id: id, target: "schematic" } })
  expect(look.isError, textOf(look)).toBeFalsy()
  expect((look.content as { type: string; mimeType?: string }[]).some((c) => c.type === "image" && /^image\//.test(c.mimeType ?? ""))).toBe(true)

  const laid = await mcp.callTool({ name: "layout_pcb", arguments: { project_id: id } })
  expect(laid.isError, textOf(laid)).toBeFalsy()
  const routed = await mcp.callTool({ name: "route_pcb", arguments: { project_id: id } })
  expect(routed.isError, textOf(routed)).toBeFalsy()
  const traces = async () => (JSON.parse(await readFile(path.join(dirs().projects, `${id}.json`), "utf8")) as { project: { traces?: unknown[] } }).project.traces?.length ?? 0
  expect(await traces()).toBeGreaterThan(0)

  const exported = textOf(await mcp.callTool({ name: "export_files", arguments: { project_id: id, format: "fabrication" } }))
  expect(exported).toContain(dirs().downloads)
  expect((await readdir(dirs().downloads)).some((f) => f.endsWith(".zip"))).toBe(true)
  // The PDF's fonts load from the app's own pages: the assembly drawing goes in the zip, and comes on its own.
  expect(exported).not.toContain("assembly drawing isn't in it")
  const assembly = await mcp.callTool({ name: "export_files", arguments: { project_id: id, format: "assembly" } })
  expect(assembly.isError, textOf(assembly)).toBeFalsy()
  const pdf = (await readdir(dirs().downloads)).find((f) => f.endsWith(".assembly.pdf"))
  expect(pdf).toBeTruthy()
  expect((await readFile(path.join(dirs().downloads, pdf!))).subarray(0, 5).toString()).toBe("%PDF-")

  // simulate's ngspice runs in a worker of the hidden window, its WebAssembly from the app's own pages.
  for (const [pin, net] of [["R1.1", "5V"], ["D1.2", "GND"]]) {
    const powered = await mcp.callTool({ name: "connect", arguments: { project_id: id, pins: [pin], net_name: net } })
    expect(powered.isError, textOf(powered)).toBeFalsy()
  }
  const simulated = await mcp.callTool({ name: "simulate", arguments: { project_id: id, analysis: "op" } })
  expect(simulated.isError, textOf(simulated)).toBeFalsy()
  expect(textOf(simulated)).toMatch(/^Operating point/)
  expect(textOf(simulated)).toMatch(/D1 [\d.]+ [mµn]?A/)
})

test("the stdio bridge passes an assistant's calls on to the app", async () => {
  const bridge = new Client({ name: "e2e-stdio", version: "1" })
  await bridge.connect(
    new StdioClientTransport({
      command: ELECTRON,
      args: [path.join(APP, "out", "mcp-stdio.cjs"), "--port-file", path.join(dirs().user, "mcp.json")],
      env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: "1" },
      stderr: "ignore",
    }),
  )
  const { tools } = await bridge.listTools()
  expect(tools.map((t) => t.name)).toContain("list_projects")
  expect(textOf(await bridge.callTool({ name: "list_projects", arguments: {} }))).toContain("Desk lamp v2")
  await bridge.close()
})

