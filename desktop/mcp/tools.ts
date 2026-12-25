import { DESIGN_GUIDE, EDITOR_GUIDE, LOOKING_GUIDE } from "../../src/ai/designGuide"
import { TOPIC_NAMES, TOPICS } from "../../src/ai/topicGuides"
import type { JsonSchema, ToolSpec } from "../../src/ai/toolKit"
import { TOOL_SPECS } from "../../src/ai/tools"
import { WEB_TOOL_NAMES } from "../../src/ai/webTools"

// The tools the desktop app's MCP server lists: Sakura's own, word for word, each taking the
// project it works on, beside a few about the projects folder itself. Sakura's that can't work
// here are left out rather than listed to fail: this app has no supplier lookups, no web of its own
// (the assistant has its own) and no version history yet.

/** A tool as MCP lists it (`tools/list`). */
export interface McpTool {
  name: string
  title: string
  description: string
  inputSchema: JsonSchema & { type: "object" }
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
}

const LEFT_OUT = new Set([
  ...WEB_TOOL_NAMES,
  // The user's editor only: the sheet it shows, and its undo stack.
  "show_sheet",
  "undo",
  // This server's own `read_guide` gives the topic guides Sakura's reads, and the general guides besides.
  "read_guide",
  // Supplier and parts-database lookups, which need the hosted app.
  "find_part",
  "get_part_data",
  "read_datasheet",
  "verify_parts",
  // Version history, which the desktop app doesn't keep yet.
  "save_version",
  "list_versions",
  "restore_version",
])

/** Sakura's tools that only read the project. */
export const READ_ONLY_TOOLS = new Set(["get_design", "get_wiring", "search_parts", "run_checks", "simulate", "look"])

/** Lookups in the built-in library, which need no project. */
export const PROJECTLESS_TOOLS = new Set(["search_parts"])

/** Tools that can delete what someone drew. */
const DESTRUCTIVE_TOOLS = new Set(["remove_component", "remove_wiring", "clear_routing", "edit_sheet", "edit_block", "edit_drawings", "pcb_text", "pcb_draw"])

/** A sentence added to a Sakura tool's description where a call here works differently. */
const NOTES: Record<string, string> = {
  tidy_schematic: "Here each call is a request of its own: give blocks, or whole_sheet on a sheet that was empty when the user asked. With neither it tidies nothing on a sheet that has parts.",
}

/**
 * Descriptions for tools whose hosted words offer supplier, parts-database or web capabilities this server and the
 * temporary web agent link don't have. Names, schemas and behavior stay the same; the hosted copilot keeps its own.
 */
const DESCRIPTIONS: Record<string, string> = {
  create_part:
    "Make a part the library doesn't have (an IC, sensor, regulator, connector, discrete...), store it in this project and return its part_id for add_component. Use it only when search_parts has nothing suitable. " +
    "This link has no part lookup, so the part-number and stored-part arguments can't be used: pass name, pins (numbered as on the datasheet, unused ones too) and a footprint or land from the datasheet; the part is marked unverified, so tell the user to check it. " +
    "from_memory true builds from your own pins and footprint when no datasheet is available, also marked unverified. as_given true builds the user's own pins and land when they ask for it their way.",
  set_3d_model:
    "Adjust a part's 3D model on its footprint: rotate (degrees about x, y, z, added to what it has) or offset_mm (millimetres, added), or remove true to take a custom model away. " +
    "This link has no web fetch or part lookup, so the link and part-number arguments can't be used: give the user a model link to add in the editor's Inspector instead. Check the result with look target 3d refs [ref].",
}

const PROJECT_ID: JsonSchema = { type: "string", description: "The project's id, from list_projects or create_project." }

const titleOf = (name: string) => {
  const words = name.replace(/_pcb\b/, "_PCB").split("_")
  return [words[0][0].toUpperCase() + words[0].slice(1), ...words.slice(1)].join(" ")
}

function tool(name: string, description: string, inputSchema: McpTool["inputSchema"], kind: { readOnly: boolean; destructive?: boolean }): McpTool {
  const title = titleOf(name)
  return {
    name,
    title,
    description,
    inputSchema,
    annotations: { title, readOnlyHint: kind.readOnly, destructiveHint: !!kind.destructive, idempotentHint: kind.readOnly, openWorldHint: false },
  }
}

/**
 * The guides `read_guide` gives, by topic: the same words Sakura's prompt is made of, then the topic guides
 * (`src/ai/topicGuides.ts`), what one kind of circuit or board needs, which Sakura reads with its own `read_guide`.
 */
export const GUIDES: Record<string, { about: string; text: string }> = {
  design: { about: "how designs, parts, nets, blocks and the schematic work here, and the standard a schematic is held to", text: DESIGN_GUIDE },
  looking: { about: "how to use look, and what its pictures and numbers show", text: LOOKING_GUIDE },
  editor: { about: "the editor the user sees: where things are and how to do them by hand", text: EDITOR_GUIDE },
  ...Object.fromEntries(TOPIC_NAMES.map((name) => [name, { about: TOPICS[name].summary, text: TOPICS[name].text }])),
}

/** What `export_files` makes, as the Export dialog names them. */
export const EXPORT_FORMATS = {
  fabrication: "fabrication files",
  bom: "bill of materials",
  pnp: "pick-and-place file",
  assembly: "assembly drawing",
  kicad: "KiCad project",
  altium: "Altium project",
  step: "STEP model",
  circuit_json: "Circuit JSON",
  project: "project file",
} as const
export type ExportFormat = keyof typeof EXPORT_FORMATS

/** The tools about the projects folder itself, and the ones only this server has. */
const OWN_TOOLS: McpTool[] = [
  tool(
    "read_guide",
    `Read Cherry Blossom's design guide before designing, laying out, routing or reviewing: the rules the editor's copilot and tools follow. A topic guide (${TOPIC_NAMES.join(", ")}) holds what one kind of circuit or board needs: read it before you design or lay one out (layout_pcb, create_part and add_component name the ones a design's parts call for). topic: ${Object.entries(GUIDES)
      .map(([k, g]) => `${k} (${g.about})`)
      .join("; ")}. Default design.`,
    { type: "object", properties: { topic: { type: "string", enum: Object.keys(GUIDES), description: "Which guide. Default design." } } },
    { readOnly: true },
  ),
  tool(
    "list_projects",
    "List the user's Cherry Blossom projects, newest first: id, name, parts, when it was last changed, and a link that opens it in the app.",
    { type: "object", properties: {} },
    { readOnly: true },
  ),
  tool(
    "create_project",
    "Create a project and return its id and a link that opens it in the app: an empty one for a new design, or with copy_of a whole copy of another project (to rework while the original stays as it is).",
    {
      type: "object",
      properties: {
        name: { type: "string", description: 'Project name, e.g. "USB-C LED driver". A copy without one is named after its original' },
        description: { type: "string", description: "One line on what the board is for" },
        copy_of: { type: "string", description: "A project's id (from list_projects) to copy instead of starting empty" },
      },
    },
    { readOnly: false },
  ),
  tool(
    "update_project",
    "Rename a project or change its description. Only the fields given change.",
    {
      type: "object",
      properties: { project_id: PROJECT_ID, name: { type: "string", description: "The project's new name" }, description: { type: "string", description: "One line on what the board is for" } },
      required: ["project_id"],
    },
    { readOnly: false },
  ),
  tool(
    "export_files",
    [
      "Export the project as a file, made as the editor's Export dialog makes it, into the user's Downloads folder; the answer gives its path. format:",
      "fabrication: Gerbers, drill files, the BOM, the pick-and-place file, an assembly drawing (PDF) and fabrication notes, in one .zip to upload to a board house.",
      "bom: the bill of materials (CSV). pnp: the pick-and-place file (CSV). Both also come back as text in the answer.",
      "assembly: the assembly drawing (PDF), a page per side with parts (the bottom seen from below): the board outline, part outlines and references, pin 1 and polarity marks, and a title block; bom_numbers labels parts by BOM line instead, with the lines listed.",
      "kicad: a KiCad project (.zip). altium: an Altium Designer project (.zip). Both are beta.",
      "step: the board and its parts as one STEP assembly. circuit_json: tscircuit's Circuit JSON. project: the Cherry Blossom project file.",
      "Exporting changes nothing in the project: parts not on the board yet are placed in the exported copy only.",
    ].join(" "),
    {
      type: "object",
      properties: {
        project_id: PROJECT_ID,
        format: { type: "string", enum: Object.keys(EXPORT_FORMATS), description: "What to export." },
        bom_numbers: { type: "boolean", description: "assembly: label each part with its line in the BOM, not its reference. Default false." },
      },
      required: ["project_id", "format"],
    },
    { readOnly: true },
  ),
  tool(
    "save_part_to_repository",
    "Save one of this project's own parts (a part made with create_part, imported from KiCad files, a Generic IC, or a repository part copied into the project) into the shared parts repository, with its pins, footprint, properties and 3D model. Every project on this server can then find and place it. Pass part_id and optional overrides; to attach a new model file, upload its bytes first with PUT /agent/<token>/models/<sha256> and pass model_id here. Returns the repository part's id.",
    {
      type: "object",
      properties: {
        project_id: PROJECT_ID,
        part_id: { type: "string", description: "The project part's id, from search_parts or create_part" },
        name: { type: "string", description: "New name, when changing it" },
        description: { type: "string", description: "New one-line description" },
        category: { type: "string", description: "New category (Passives, Diodes, Transistors, Power, ICs, Modules, Connectors, Electromechanical)" },
        ref_prefix: { type: "string", description: "New designator prefix, e.g. U, J, Q" },
        footprint: { type: "string", description: "New footprint name, when changing it" },
        props: { type: "object", description: "Properties to merge (mpn, manufacturer, datasheet, value...)", additionalProperties: { type: "string" } },
        keywords: { type: "array", items: { type: "string" }, description: "Search keywords, replacing the existing ones" },
        model_id: { type: "string", description: "SHA-256 of a model file already uploaded to /agent/<token>/models/<sha256>, to use as the part's model" },
        model_name: { type: "string", description: "Display name for the model file, e.g. \"ESP32 DevKit V1.glb\"" },
        model_format: { type: "string", enum: ["step", "obj", "wrl", "stl", "glb"], description: "Model file format, default glb" },
        model_offset: { type: "object", description: "Millimetres to move the model: {x, y, z}", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } } },
        model_rotation: { type: "object", description: "Degrees to turn the model: {x, y, z}", properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" } } },
        model_scale: { type: "number", description: "Millimetres per file unit (optional)" },
      },
      required: ["project_id", "part_id"],
    },
    { readOnly: false },
  ),
]

/** Sakura's tool with `project_id` added to its input. */
function projectTool(spec: ToolSpec): McpTool {
  const schema = spec.input_schema
  const projectless = PROJECTLESS_TOOLS.has(spec.name)
  return tool(
    spec.name,
    DESCRIPTIONS[spec.name] ?? (NOTES[spec.name] ? `${spec.description} ${NOTES[spec.name]}` : spec.description),
    {
      ...schema,
      properties: { project_id: projectless ? { ...PROJECT_ID, description: "The project's id; not needed for a lookup." } : PROJECT_ID, ...schema.properties },
      required: [...(projectless ? [] : ["project_id"]), ...(schema.required ?? [])],
    },
    { readOnly: READ_ONLY_TOOLS.has(spec.name), destructive: DESTRUCTIVE_TOOLS.has(spec.name) },
  )
}

export const OPEN_PROJECT_TOOL: McpTool = tool(
  "open_project",
  "Open an existing project in the live editor tab by project id or exact name. The editor switches to it and later tools act on that project; the temporary link stays active and read-only links stay read-only.",
  { type: "object", properties: { project: { type: "string", description: "Project id or exact name from list_projects." } }, required: ["project"] },
  { readOnly: true },
)

export const MCP_TOOLS: McpTool[] = [...OWN_TOOLS, ...TOOL_SPECS.filter((s) => !LEFT_OUT.has(s.name)).map(projectTool)]

export const mcpToolNames = new Set(MCP_TOOLS.map((t) => t.name))

/** Descriptions and extra tools the temporary web agent link uses; the desktop MCP server keeps MCP_TOOLS. */
const BRIDGE_DESCRIPTIONS: Record<string, string> = {
  list_projects: "List projects on this server, newest first: id, name, description, parts, updated and url. Use open_project to open one in the editor tab.",
  create_project:
    "Create a new blank project and open it in the live editor tab. The link stays alive and later tools act on the new project. Returns project_id, name and url. copy_of may name only the project currently open in the tab.",
  open_project:
    "Open an existing project in the live editor tab by id or exact name. The editor visibly switches to it and later tools act on that project; the link stays alive and read-only links stay read-only.",
}

export const AGENT_BRIDGE_TOOLS: McpTool[] = [...MCP_TOOLS.filter((t) => t.name !== "export_files"), OPEN_PROJECT_TOOL].map((t) =>
  BRIDGE_DESCRIPTIONS[t.name] ? { ...t, description: BRIDGE_DESCRIPTIONS[t.name] } : t,
)

export const agentBridgeToolNames = new Set(AGENT_BRIDGE_TOOLS.map((t) => t.name))
