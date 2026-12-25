import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import type { ProjectFolder } from "../../desktop/main/projects"
import { fileVersion, summaryOf } from "../../desktop/main/projects"
import { createProject } from "../../src/model/ops"
import { parseProjectFile, serializeProject, summarizeProject } from "../../src/model/projectFile"
import type { ProjectRecord } from "../../src/store/storage"
import type { DigiKeyService } from "./digikey"
import { callDigiKeyTool, DIGIKEY_TOOL_NAME_SET, DIGIKEY_TOOLS } from "./digikeyTools"

export const SERVER_NAME = "cherry-blossom"

export const INSTRUCTIONS = `These tools read and write the projects of a self-hosted Cherry Blossom web instance. Projects are project files stored on the server under DATA_DIR/projects. Call list_projects first to find an id, get_project to read a project's full file, create_project to start a new one, replace_project to save a full project file over an existing project, and delete_project to remove one. Each change is saved to disk immediately and any open web editor follows it. search_digikey_parts, get_digikey_part and read_digikey_datasheet read the server's cached DigiKey parts and datasheets.`

interface McpTool {
  name: string
  title: string
  description: string
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] }
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
}

function tool(
  name: string,
  description: string,
  inputSchema: McpTool["inputSchema"],
  kind: { readOnly: boolean; destructive?: boolean },
): McpTool {
  const title = name
    .split("_")
    .map((part, i) => (i === 0 ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ")
  return {
    name,
    title,
    description,
    inputSchema,
    annotations: {
      title,
      readOnlyHint: kind.readOnly,
      destructiveHint: !!kind.destructive,
      idempotentHint: kind.readOnly,
      openWorldHint: false,
    },
  }
}

const PROJECT_ID = { type: "string", description: "The project's id, from list_projects or create_project." }

export const MCP_TOOLS: McpTool[] = [
  tool(
    "list_projects",
    "List the projects on this server, newest first: id, name, description, part count and dates.",
    { type: "object", properties: {} },
    { readOnly: true },
  ),
  tool(
    "get_project",
    "Read one project's full project file and metadata by id.",
    { type: "object", properties: { id: PROJECT_ID }, required: ["id"] },
    { readOnly: true },
  ),
  tool(
    "create_project",
    "Create a project and return its id, revision and editor path. Without content it creates an empty project with the given name; with content it stores that full project file.",
    {
      type: "object",
      properties: {
        name: { type: "string", description: "Project name, e.g. \"USB-C LED driver\"" },
        description: { type: "string", description: "One line on what the board is for" },
        content: { type: "string", description: "Optional full project file JSON to create from instead of an empty project" },
      },
    },
    { readOnly: false },
  ),
  tool(
    "replace_project",
    "Save a full project file over an existing project. Give the project id and content (the full project file JSON). Uses the current revision unless baseRevision is given.",
    {
      type: "object",
      properties: {
        id: PROJECT_ID,
        content: { type: "string", description: "The full project file JSON to save" },
        baseRevision: { type: "number", description: "Optional revision the caller read; refuses a conflict if the project changed since" },
      },
      required: ["id", "content"],
    },
    { readOnly: false },
  ),
  tool(
    "delete_project",
    "Delete a project by id.",
    { type: "object", properties: { id: PROJECT_ID }, required: ["id"] },
    { readOnly: false, destructive: true },
  ),
]

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }

const text = (value: string, isError = false): ToolResult => ({
  content: [{ type: "text", text: value }],
  ...(isError && { isError: true }),
})

const failure = (message: string) => text(`Error: ${message}`, true)

function recordFromContent(content: string, fallbackName: string): ProjectRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error("content is not valid JSON.")
  }
  const summary = summaryOf(content, fallbackName)
  if (!summary) throw new Error("content is not a Cherry Blossom project file.")
  const project = parseProjectFile(parsed, { id: "pending" })
  const normalized = summarizeProject(project)
  return {
    name: summary.name || normalized.name,
    description: normalized.description,
    componentCount: normalized.componentCount,
    content,
    formatVersion: fileVersion(parsed),
  }
}

async function callTool(folder: ProjectFolder, name: string, args: Record<string, unknown>, digikey?: DigiKeyService): Promise<ToolResult> {
  if (DIGIKEY_TOOL_NAME_SET.has(name)) {
    const outcome = await callDigiKeyTool(digikey, name, args)
    return text(outcome.text, !!outcome.isError)
  }
  switch (name) {
    case "list_projects": {
      const projects = await folder.list()
      return text(JSON.stringify(projects))
    }
    case "get_project": {
      const id = typeof args.id === "string" ? args.id : ""
      if (!id) return failure("id is required.")
      const project = await folder.load(id)
      if (!project) return failure(`Project ${id} was not found.`)
      return text(JSON.stringify({ ...project, url: `/p/${project.id}` }))
    }
    case "create_project": {
      const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : "Untitled project"
      let record: ProjectRecord
      if (typeof args.content === "string" && args.content.trim()) {
        try {
          record = recordFromContent(args.content, name)
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error))
        }
      } else {
        const description = typeof args.description === "string" ? args.description : ""
        const project = createProject(name, description)
        const content = serializeProject(project)
        record = { ...summarizeProject(project), content, formatVersion: fileVersion(JSON.parse(content)) }
      }
      const created = await folder.create(record)
      return text(JSON.stringify({ id: created.id, revision: created.revision, url: `/p/${created.id}` }))
    }
    case "replace_project": {
      const id = typeof args.id === "string" ? args.id : ""
      const content = typeof args.content === "string" ? args.content : ""
      if (!id) return failure("id is required.")
      if (!content) return failure("content is required.")
      const existing = await folder.load(id)
      if (!existing) return failure(`Project ${id} was not found.`)
      let record: ProjectRecord
      try {
        record = recordFromContent(content, existing.id)
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error))
      }
      const baseRevision = typeof args.baseRevision === "number" ? args.baseRevision : existing.revision
      const outcome = await folder.replace(id, baseRevision, record)
      if (!outcome.ok) return failure(`Could not replace the project: ${outcome.reason}.`)
      return text(JSON.stringify({ id, revision: outcome.revision, url: `/p/${id}` }))
    }
    case "delete_project": {
      const id = typeof args.id === "string" ? args.id : ""
      if (!id) return failure("id is required.")
      const existing = await folder.load(id)
      if (!existing) return failure(`Project ${id} was not found.`)
      await folder.remove(id)
      return text(JSON.stringify({ ok: true, id }))
    }
    default:
      return failure(`Unknown tool ${name}. Call tools/list to see the tools.`)
  }
}

export function createMcpServer(folder: ProjectFolder, version: string, digikey?: DigiKeyService): Server {
  const server = new Server({ name: SERVER_NAME, title: "Cherry Blossom", version }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...MCP_TOOLS, ...DIGIKEY_TOOLS] }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const args = request.params.arguments && typeof request.params.arguments === "object" ? (request.params.arguments as Record<string, unknown>) : {}
    try {
      return await callTool(folder, request.params.name, args, digikey)
    } catch (error) {
      console.error("MCP tool failed", request.params.name, error)
      return failure(error instanceof Error ? error.message : String(error))
    }
  })
  return server
}
