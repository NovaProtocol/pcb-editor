import type { McpTool } from "../../desktop/mcp/tools"
import { DigiKeyError, type DigiKeyService } from "./digikey"

export interface DigiKeyToolOutcome {
  text: string
  isError?: boolean
}

export const DIGIKEY_TOOL_NAMES = ["search_digikey_parts", "get_digikey_part", "read_digikey_datasheet"] as const

const titleOf = (name: string) =>
  name
    .split("_")
    .map((part, i) => (i === 0 ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ")

type ToolSchema = { type: "object"; properties: Record<string, unknown>; required?: string[] }

function tool(name: string, description: string, inputSchema: ToolSchema, readOnly: boolean, openWorld: boolean): McpTool {
  const title = titleOf(name)
  return {
    name,
    title,
    description,
    inputSchema: inputSchema as unknown as McpTool["inputSchema"],
    annotations: { title, readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: openWorld },
  }
}

export const DIGIKEY_TOOLS: McpTool[] = [
  tool(
    "search_digikey_parts",
    "Search the server's cached DigiKey catalogue for a part number, manufacturer part number or a few words. Repeated queries use the cache until recheck is true; concurrent identical searches share one DigiKey request.",
    {
      type: "object",
      properties: {
        query: { type: "string", description: "Part number, MPN, or a few words (1..200 chars)" },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Max results, default 10" },
        recheck: { type: "boolean", description: "Force one upstream DigiKey search; default false" },
      },
      required: ["query"],
    },
    true,
    true,
  ),
  tool(
    "get_digikey_part",
    "Read a cached DigiKey product by exact DigiKey part number, manufacturer part number or parts repository id, including package, footprint hint, dimensions, parameters, price breaks and cached datasheet path. Fetches once on a cache miss; recheck forces an upstream refresh.",
    {
      type: "object",
      properties: {
        partNumber: { type: "string", description: "DigiKey part number (exact)" },
        mpn: { type: "string", description: "Manufacturer part number; resolved via cached alias/search" },
        repositoryPartId: { type: "string", description: "A parts repository entry id; follows its digikey link" },
        recheck: { type: "boolean", description: "Force upstream product/details refresh; default false" },
      },
    },
    true,
    true,
  ),
  tool(
    "read_digikey_datasheet",
    "Extract text from a cached DigiKey datasheet PDF for a part, one page at a time. Reads only the cached PDF and never fetches upstream; use get_digikey_part or recheck first when no PDF is cached.",
    {
      type: "object",
      properties: {
        partNumber: { type: "string" },
        mpn: { type: "string" },
        repositoryPartId: { type: "string" },
        page: { type: "integer", minimum: 1, description: "1-based page; defaults to page 1" },
        maxChars: { type: "integer", minimum: 500, maximum: 20000, description: "Text cap, default 8000" },
      },
    },
    true,
    false,
  ),
]

export const DIGIKEY_TOOL_NAME_SET = new Set<string>(DIGIKEY_TOOL_NAMES)

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Run one server-side DigiKey tool and return MCP text content (or an error result). */
export async function callDigiKeyTool(
  service: DigiKeyService | undefined,
  name: string,
  args: Record<string, unknown>,
  options: { agentBasePath?: string } = {},
): Promise<DigiKeyToolOutcome> {
  if (!DIGIKEY_TOOL_NAME_SET.has(name)) return { text: `Unknown tool ${name}.`, isError: true }
  if (!service) return { text: "DigiKey isn't available on this server.", isError: true }
  try {
    switch (name) {
      case "search_digikey_parts": {
        const query = typeof args.query === "string" ? args.query : ""
        const limit = args.limit === undefined ? undefined : typeof args.limit === "number" ? args.limit : NaN
        if (args.limit !== undefined && (typeof args.limit !== "number" || !Number.isInteger(args.limit))) {
          throw new DigiKeyError(400, "invalid", "limit must be an integer from 1 to 25.")
        }
        if (args.recheck !== undefined && typeof args.recheck !== "boolean") throw new DigiKeyError(400, "invalid", "recheck must be a boolean.")
        const response = await service.search(query, { ...(limit !== undefined ? { limit } : {}), ...(args.recheck === true ? { recheck: true } : {}) })
        return { text: JSON.stringify(response) }
      }
      case "get_digikey_part": {
        const { response } = await service.resolveForTool(args)
        const product = service.productToolResult(response, options.agentBasePath)
        return { text: JSON.stringify(product) }
      }
      case "read_digikey_datasheet": {
        const result = await service.readDatasheet(args, { ...(options.agentBasePath ? { agentBasePath: options.agentBasePath } : {}) })
        return { text: JSON.stringify(result) }
      }
      default:
        return { text: `Unknown tool ${name}.`, isError: true }
    }
  } catch (error) {
    return { text: error instanceof DigiKeyError ? error.message : messageOf(error), isError: true }
  }
}
