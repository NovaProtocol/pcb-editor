import { designNotes } from "../../src/ai/designGuide"
import type { ToolContext } from "../../src/ai/toolKit"
import { executeTool } from "../../src/ai/tools"
import { newLookBudget } from "../../src/ai/vision/limits"
import { uid } from "../../src/lib/id"
import { registerProjectParts } from "../../src/model/customParts"
import { autoPlacePcb, createProject } from "../../src/model/ops"
import { onBoard } from "../../src/model/partFlags"
import { PROJECT_FILE_VERSION, serializeProject, summarizeProject } from "../../src/model/projectFile"
import { resolvedComponents } from "../../src/model/ruleAreas"
import { inScope } from "../../src/model/scope"
import { settleEdit } from "../../src/model/settleEdit"
import type { Project } from "../../src/model/types"
import type { PdfFace } from "../../src/export/pdfFaces"
import { projectChanges } from "../../src/store/changes"
import {
  openStoredProject,
  projectRecord,
  type OutgoingBatch,
  type ProjectRecord,
  type PushOutcome,
  type PushRefusal,
  type SaveOutcome,
  type StoredProject,
  type StoredProjectSummary,
} from "../../src/store/storage"
import { EXPORT_FORMATS, GUIDES, mcpToolNames, PROJECTLESS_TOOLS, READ_ONLY_TOOLS, type ExportFormat } from "./tools"

// One tool call from an assistant, made as an open window would make it: the project is read from
// the projects folder, the tool runs on it (`executeTool`, Sakura's), the edit is settled as the
// editor settles one, and what changed goes back as one batch of changes. The folder applies it and
// every open window follows, so the user sees the assistant's edit land live. Nothing is kept
// between calls: each starts from the project as it is stored then.
//
// It runs in the app's hidden tools window, where `look` draws on a page as Sakura's does, and in
// Node for the tests. The host must carry scopes (`useScopeStorage`): each call registers the
// project's own parts and land patterns in a scope of its own.

export type McpContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }

/** What a tool call answers (MCP's `CallToolResult`). */
export type McpToolResult = { content: McpContent[]; isError?: boolean }

/** The projects folder, as a call reaches it. */
export interface CallProjects {
  list(): Promise<StoredProjectSummary[]>
  load(id: string): Promise<StoredProject | null>
  create(record: ProjectRecord): Promise<{ id: string }>
  push(id: string, batch: OutgoingBatch): Promise<PushOutcome>
  replace(id: string, baseRevision: number, record: ProjectRecord): Promise<SaveOutcome>
}

export interface CallHost {
  projects: CallProjects
  /** The link that opens a project in the app. */
  projectUrl(id: string): string
  /** Write an export where the user finds it, and answer its path. Absent, `export_files` is refused. */
  saveExport?(name: string, bytes: Uint8Array): Promise<string>
}

const text = (t: string, isError = false): McpToolResult => ({ content: [{ type: "text", text: t }], ...(isError && { isError: true }) })
const failure = (t: string) => text(`Error: ${t}`, true)

const REFUSED: Record<PushRefusal, string> = {
  not_found: "The project was deleted while this ran, so the change was not saved.",
  forbidden: "The project can't be edited, so the change was not saved.",
  outdated: "The project was saved by a newer version of Cherry Blossom than this app, so the change was not saved. Ask the user to update the app.",
  conflict: "The project changed while this ran, so the change was not saved. Call the tool again.",
  too_large: "The change would make the project too large, so it was not saved.",
  invalid: "The change could not be saved. Call the tool again.",
}

const MAX_NAME = 120
const MAX_DESCRIPTION = 500

const stringArg = (input: Record<string, unknown>, key: string, max: number): string | undefined =>
  typeof input[key] === "string" ? (input[key] as string).trim().slice(0, max) : undefined

/** Run one tool call. Never throws for anything the assistant did; a fault of the app (the folder unreachable) rejects. */
export function callTool(host: CallHost, name: string, args: unknown, signal?: AbortSignal): Promise<McpToolResult> {
  const input = (args && typeof args === "object" && !Array.isArray(args) ? args : {}) as Record<string, unknown>
  return inScope(() => dispatch(host, name, input, signal))
}

async function dispatch(host: CallHost, name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolResult> {
  if (!mcpToolNames.has(name)) return failure(`Unknown tool ${name}. Call tools/list to see the tools.`)
  switch (name) {
    case "read_guide":
      return readGuide(input)
    case "list_projects":
      return listProjects(host)
    case "create_project":
      return newProject(host, input)
    case "update_project":
      return updateProject(host, input)
    case "export_files":
      return exportFiles(host, input, signal)
    default:
      return projectTool(host, name, input, signal)
  }
}

function readGuide(input: Record<string, unknown>): McpToolResult {
  // `guide` is what Sakura's own read_guide calls it, which the design guide's words may lead an assistant to send.
  const asked = input.topic ?? input.guide
  const topic = typeof asked === "string" && asked ? asked : "design"
  const guide = Object.hasOwn(GUIDES, topic) ? GUIDES[topic] : null
  if (!guide) return failure(`topic is one of ${Object.keys(GUIDES).join(", ")}.`)
  return text(guide.text)
}

async function listProjects(host: CallHost): Promise<McpToolResult> {
  const projects = await host.projects.list()
  if (!projects.length) return text("The user has no projects yet. Make one with create_project.")
  const rows = projects.map((p) => ({
    project_id: p.id,
    name: p.name,
    ...(p.description && { description: p.description }),
    parts: p.componentCount,
    updated: new Date(p.updatedAt).toISOString(),
    url: host.projectUrl(p.id),
  }))
  return text(JSON.stringify({ projects: rows }))
}

async function newProject(host: CallHost, input: Record<string, unknown>): Promise<McpToolResult> {
  const name = stringArg(input, "name", MAX_NAME) ?? ""
  const description = stringArg(input, "description", MAX_DESCRIPTION)
  const source = stringArg(input, "copy_of", 200)
  if (source) {
    const read = await open(host, source)
    if (!("project" in read)) return read
    const original = read.project
    const copyName = name || `${original.name} copy`.slice(0, MAX_NAME)
    const { id } = await host.projects.create(projectRecord({ ...original, name: copyName, ...(description !== undefined && { description }) }))
    return text(`Copied "${original.name}" into a new project, "${copyName}" (project_id ${id}). The original is unchanged. Use the new project_id from now on. The user can open it at ${host.projectUrl(id)}.`)
  }
  if (!name) return failure("Give the project a name.")
  const { id } = await host.projects.create(projectRecord(createProject(name, description ?? "")))
  return text(`Created "${name}" (project_id ${id}), empty on a 50x40 mm board. The user can open it at ${host.projectUrl(id)}.`)
}

async function updateProject(host: CallHost, input: Record<string, unknown>): Promise<McpToolResult> {
  const projectId = stringArg(input, "project_id", 200)
  if (!projectId) return failure("project_id is required. Call list_projects first.")
  const name = stringArg(input, "name", MAX_NAME)
  const description = stringArg(input, "description", MAX_DESCRIPTION)
  if (name === undefined && description === undefined) return failure("Give what to change: name or description.")
  if (name === "") return failure("A project's name can't be empty.")
  const read = await open(host, projectId)
  if (!("project" in read)) return read
  const { stored, project } = read
  const next: Project = { ...project, ...(name !== undefined && { name }), ...(description !== undefined && { description }) }
  if (next.name === project.name && (next.description ?? "") === (project.description ?? "")) return text(`Nothing changed: "${project.name}" already reads so.`)
  const refused = await save(host, projectId, stored, project, next)
  if (refused) return failure(refused)
  return text(`Updated "${next.name}". Open it at ${host.projectUrl(projectId)}.`)
}

/** The project a call names, read and opened, its own parts registered; or why it can't be. */
async function open(host: CallHost, projectId: string): Promise<{ stored: StoredProject; project: Project } | McpToolResult> {
  const stored = await host.projects.load(projectId)
  if (!stored) return failure(`There is no project ${projectId}. Call list_projects to see the user's projects and their ids.`)
  if ((stored.formatVersion ?? PROJECT_FILE_VERSION) > PROJECT_FILE_VERSION) return failure(REFUSED.outdated)
  let project: Project
  try {
    project = openStoredProject(stored)
  } catch (e) {
    return failure(`The project's file couldn't be read (${e instanceof Error ? e.message : String(e)}). Ask the user to open it in the app.`)
  }
  registerProjectParts(project)
  return { stored, project }
}

async function projectTool(host: CallHost, name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolResult> {
  const { project_id: projectId, ...toolInput } = input
  const named = typeof projectId === "string" && projectId.trim() ? projectId.trim() : null
  if (!named) {
    if (!PROJECTLESS_TOOLS.has(name)) return failure("project_id is required. Call list_projects or create_project first.")
    const blank = createProject("lookup", "")
    const outcome = await executeTool(blank, () => blank, name, toolInput, { parts: null, signal, standalone: true, selection: () => [], start: blank })
    return text(outcome.result, outcome.isError)
  }
  const read = await open(host, named)
  if (!("project" in read)) return read
  const { stored, project } = read
  const ctx: ToolContext = { parts: null, web: null, signal, looks: newLookBudget(), selection: () => [], start: project, standalone: true }
  const outcome = await executeTool(project, () => project, name, toolInput, ctx)
  const result = name === "get_design" && !outcome.isError ? withNotes(outcome.result, project) : outcome.result
  const content: McpContent[] = [{ type: "text", text: result }, ...(outcome.images ?? []).map((i) => ({ type: "image" as const, data: i.base64, mimeType: i.mediaType }))]
  if (outcome.isError || outcome.project === project || READ_ONLY_TOOLS.has(name)) return { content, ...(outcome.isError && { isError: true }) }
  const refused = await save(host, named, stored, project, settleEdit(project, outcome.project))
  if (refused) return failure(refused)
  return { content }
}

/** A get_design result with what this design needs to know beyond the guide (KiCad's net names, units, sheets). */
function withNotes(result: string, project: Project): string {
  const notes = designNotes(project)
  return notes.length ? `${result}\n\nNotes on this design:\n${notes.join("\n\n")}` : result
}

/** Save an edit as one batch of what changed, or whole when the file is in an older format; a string says why it wasn't saved. */
async function save(host: CallHost, id: string, stored: StoredProject, before: Project, after: Project): Promise<string | null> {
  const changes = projectChanges(before, after)
  if (!changes.length) return null
  if ((stored.formatVersion ?? PROJECT_FILE_VERSION) < PROJECT_FILE_VERSION) {
    const whole = await host.projects.replace(id, stored.revision, projectRecord(after))
    return whole.ok ? null : REFUSED[whole.reason]
  }
  const pushed = await host.projects.push(id, {
    clientId: uid("mcp"),
    batch: 1,
    changes,
    formatVersion: PROJECT_FILE_VERSION,
    componentCount: summarizeProject(after).componentCount,
  })
  return pushed.ok ? null : REFUSED[pushed.reason]
}

const FORMAT_WORDS: Record<string, ExportFormat> = {
  gerber: "fabrication",
  gerbers: "fabrication",
  fab: "fabrication",
  manufacturing: "fabrication",
  assembly_drawing: "assembly",
  assembly_pdf: "assembly",
  pick_and_place: "pnp",
  cpl: "pnp",
  bill_of_materials: "bom",
  kicad_project: "kicad",
  altium_project: "altium",
  "3d": "step",
  json: "project",
}

const sizeOf = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`)
const INLINE_CSV_CHARS = 20_000

async function exportFiles(host: CallHost, input: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolResult> {
  const projectId = stringArg(input, "project_id", 200)
  if (!projectId) return failure("project_id is required. Call list_projects first.")
  const asked = typeof input.format === "string" ? input.format.trim().toLowerCase().replace(/[\s-]+/g, "_") : ""
  const format = FORMAT_WORDS[asked] ?? asked
  if (!Object.hasOwn(EXPORT_FORMATS, format)) return failure(`format is one of ${Object.keys(EXPORT_FORMATS).join(", ")}.`)
  if (!host.saveExport) return failure("Files can't be saved from here.")
  const read = await open(host, projectId)
  if (!("project" in read)) return read
  const source = read.project
  // As the Export dialog does, parts not yet on the board are placed first: here in the exported copy only.
  const placed = format !== "project" && resolvedComponents(source).some((c) => !c.pcb.placed && onBoard(c))
  const project = placed ? autoPlacePcb(source) : source
  let made: { name: string; bytes: Uint8Array; text?: string; notes: string[] }
  try {
    made = await exportProject(project, format as ExportFormat, { bomNumbers: input.bom_numbers === true }, signal)
  } catch (e) {
    if (signal?.aborted || e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError) throw e
    return failure(`The ${EXPORT_FORMATS[format as ExportFormat]} couldn't be made: ${e instanceof Error ? e.message : String(e)}`)
  }
  const file = await host.saveExport(made.name, made.bytes)
  const lines = [`Exported "${source.name}" as its ${EXPORT_FORMATS[format as ExportFormat]}: ${file} (${sizeOf(made.bytes.byteLength)}).`]
  if (placed) lines.push("Parts not on the board yet were placed in the exported copy only.")
  if (made.notes.length) lines.push("", "Notes:", ...made.notes.map((n) => `- ${n}`))
  if (made.text !== undefined && made.text.length <= INLINE_CSV_CHARS) lines.push("", "The file:", "```csv", made.text.trimEnd(), "```")
  return text(lines.join("\n"))
}

const encode = (s: string) => new TextEncoder().encode(s)
const blobBytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer())

/** The PDF faces, fetched with the font module when a PDF is first made (this runs in the app's tool window, as the Export dialog does). */
const pdfFace = async (face: PdfFace) => (await import("../../src/export/pdfFonts")).fetchPdfFace(face)

/** One export of a project, as the Export dialog makes it; the writers load only when asked for. */
async function exportProject(
  project: Project,
  format: ExportFormat,
  o: { bomNumbers: boolean },
  signal?: AbortSignal,
): Promise<{ name: string; bytes: Uint8Array; text?: string; notes: string[] }> {
  const { projectFileName } = await import("../../src/export/bundle")
  switch (format) {
    case "fabrication": {
      const { buildFabricationZip, fabricationAssembly } = await import("../../src/export/bundle")
      const { outlineWarning } = await import("../../src/export/outlineGuard")
      const { getPcbAnalysis } = await import("../../src/store/analysis")
      // The assembly drawing goes in with the files; a font that doesn't load leaves it out rather than the whole export.
      let assembly: Awaited<ReturnType<typeof fabricationAssembly>> | null = null
      let missed: string | null = null
      try {
        assembly = await fabricationAssembly(project, pdfFace)
      } catch (e) {
        missed = e instanceof Error ? e.message : String(e)
      }
      const bytes = await blobBytes(await buildFabricationZip(project, { assembly }))
      const analysis = getPcbAnalysis(project)
      const errors = analysis.violations.filter((v) => v.severity === "error" && v.kind !== "unrouted").length
      const unrouted = analysis.ratsnest.length
      const warning = outlineWarning(project)
      const notes = [
        ...(warning ? [warning] : []),
        ...(errors ? [`${errors} DRC error${errors === 1 ? "" : "s"}: fix before ordering (run_checks).`] : []),
        ...(unrouted ? [`${unrouted} unrouted connection${unrouted === 1 ? "" : "s"}: route before ordering.`] : []),
        ...(missed ? [`The assembly drawing isn't in it: ${missed}.`] : []),
      ]
      return { name: projectFileName(project, "zip"), bytes, notes }
    }
    case "assembly": {
      const { assemblyPdf } = await import("../../src/export/assemblyPdf")
      const out = await assemblyPdf(project, { face: pdfFace, labels: o.bomNumbers ? "bom" : "reference" })
      const sides = out.sides.length === 2 ? "the top and the bottom" : `the ${out.sides[0] ?? "top"} only (the other side has no parts)`
      return { name: projectFileName(project, "assembly.pdf"), bytes: out.bytes, notes: [`${out.pages} page${out.pages === 1 ? "" : "s"}: ${sides}.`] }
    }
    case "bom": {
      const { bomCsv } = await import("../../src/export/bom")
      const csv = bomCsv(project)
      return { name: projectFileName(project, "bom.csv"), bytes: encode(csv), text: csv, notes: [] }
    }
    case "pnp": {
      const { pnpCsv } = await import("../../src/export/pnp")
      const csv = pnpCsv(project)
      return { name: projectFileName(project, "pnp.csv"), bytes: encode(csv), text: csv, notes: [] }
    }
    case "kicad": {
      const { kicadZip } = await import("../../src/export/kicad")
      const { blob, notes } = await kicadZip(project)
      return { name: projectFileName(project, "kicad.zip"), bytes: await blobBytes(blob), notes }
    }
    case "altium": {
      const { altiumZip } = await import("../../src/export/altium")
      const { blob, notes } = await altiumZip(project)
      return { name: projectFileName(project, "altium.zip"), bytes: await blobBytes(blob), notes }
    }
    case "step": {
      const { stepFile } = await import("../../src/export/step3d")
      const { browserModelReader } = await import("../../src/editor/three/files/library")
      const { text: step, notes } = await stepFile(project, browserModelReader, { signal })
      return { name: projectFileName(project, "step"), bytes: encode(step), notes }
    }
    case "circuit_json": {
      const { circuitJsonFile } = await import("../../src/export/circuitJson")
      const { text: json, notes } = circuitJsonFile(project)
      return { name: projectFileName(project, "circuit.json"), bytes: encode(json), notes }
    }
    case "project":
      return { name: projectFileName(project, "json"), bytes: encode(serializeProject(project, { pretty: true })), notes: [] }
  }
}
