import type { ImportOptions, KicadImportResult } from "../model/kicad/board/import"
import type { Project } from "../model/types"
import type { KicadProjectResult } from "../model/kicad/project/import"
import type { SchematicImportResult } from "../model/kicad/schematic/import"
import type { KeptFile } from "../model/kicad/board/images"
import { ForeignReadError, type ConvertedDesign, type ForeignConverter } from "../model/foreign/types"
import { detectFormat, pickAltium, pickEagle, readInput, readOnce } from "./foreign"
import { FORMAT_NAMES, isLfsPointer, type DesignFormat } from "./formats"
import { baseName, dirName, expand, ImportInputError, junkReason, kindOf, MAX_FILE_BYTES, pick, withNamedSheets, type ExpandResult, type InputFile, type ProjectFiles } from "./pick"
import type { StartRequest, WorkerEvent } from "./protocol"
import { emptyContext, generatorLabel, stoppedSummary, summarize, type EntryLine, type FileContext, type ImportResult } from "./summary"

// One import job, start to finish: open the zips, pick the board, read it, run the importer and
// summarize. It runs in the worker (`worker.ts`) and, where the browser has no workers, on the page.
// It never throws: a file that cannot be imported is a summary with its reason, and anything that
// breaks unexpectedly is one with a sentence for the user and no stack.

export interface BoardImporter {
  importKicadBoard(input: Uint8Array, options?: ImportOptions): KicadImportResult
}

/** A file read: its name, its path in what the user gave (which sheets of a hierarchy are found by), and its bytes. */
export interface ReadFile {
  name: string
  path: string
  bytes: Uint8Array
}

/** The files a project import is given, read: the board and what sits beside it, or a schematic and the sheets beside it when there is no board. */
export interface ProjectBytes {
  /** The board's bytes; null when only a schematic was given. */
  board: Uint8Array | null
  boardPath: string | null
  projectFile: ReadFile | null
  schematics: ReadFile[]
  rules: ReadFile | null
  libraries: ReadFile[]
}

/** The schematic and project importer: a board with its schematic, a board alone, or a schematic alone, in the shape the report screen reads. */
export type ProjectImporter = (files: ProjectBytes, options: ImportOptions) => ImportResult | Promise<ImportResult>

/**
 * The importers are loaded when a job starts, not before, so their code (the board reader and the
 * 279 KB table of KiCad's stock 3D models) is in a chunk of its own and not in the page's bundle.
 */
const loadBoardImporter = (): Promise<BoardImporter> => import("../model/kicad/board")

/** KiCad's stroke font, and its CJK glyphs when the file has a character from them (a UTF-8 lead byte of U+3000 and up, or a UTF-16 file). */
async function loadKicadFontFor(bytes: Uint8Array) {
  const { loadKicadFont } = await import("../lib/kicadFont/load")
  const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)
  await loadKicadFont({ cjk: utf16 || bytes.some((b) => b >= 0xe3 && b <= 0xef) })
}

/** The project importer's result as the report screen reads it: a board with its schematic is a project; a board with no schematic among the files is the board's. */
export function fromProjectResult(r: KicadProjectResult): ImportResult {
  if (r.status === "imported") return { status: "imported", project: r.project, report: r.report, bytes: r.bytes, board: r.board, kind: r.tree ? "project" : "board", ...(r.files?.length ? { files: r.files } : {}) }
  return { status: "refused", reason: r.reason, message: r.message, report: r.report, needs: r.needs, board: null, kind: "project" }
}

/** The schematic importer's result as the report screen reads it; there is no board, so the file's own stamp and release are said. */
export function fromSchematicResult(r: SchematicImportResult): ImportResult {
  const root = r.tree?.files.get(r.tree.root)?.schematic
  const file = { stamp: root?.version ?? null, era: root?.era ?? null, generator: root ? generatorLabel(root.generator, root.generatorVersion) : null }
  if (r.status === "imported") return { status: "imported", project: r.project, report: r.report, bytes: r.bytes, file, kind: "schematic", ...(r.build.pictures.length ? { files: r.build.pictures } : {}) }
  return { status: "refused", reason: r.reason, message: r.message, report: r.report, needs: r.needs, file, kind: "schematic" }
}

/** Runs the real importers on the files: a board and its schematic through the project importer, a schematic alone through the schematic importer. */
async function importFiles(f: ProjectBytes, options: ImportOptions): Promise<ImportResult> {
  const [project, schematic] = await Promise.all([import("../model/kicad/project"), import("../model/kicad/schematic")])
  const beside = [f.projectFile, ...f.schematics, f.rules, ...f.libraries].flatMap((x) => (x ? [{ path: x.path, data: x.bytes }] : []))
  if (f.board && f.boardPath) {
    // A footprint that is nothing but text is given the box of its ink, which takes KiCad's glyphs: they are loaded for the board's text first.
    await loadKicadFontFor(f.board)
    return fromProjectResult(project.importKicadProject([{ path: f.boardPath, data: f.board }, ...beside], options))
  }
  const picked = project.pickProjectFiles(beside)
  if (!picked.root) return fromSchematicResult(schematic.importKicadSchematic({ files: new Map(), root: "schematic.kicad_sch" }, options))
  return fromSchematicResult(schematic.importKicadSchematic({ files: picked.sheets, root: picked.root.path }, options))
}

/**
 * Where the schematic and project importer plugs in: the importers (and with them the schematic reader and the 279 KB table
 * of stock 3D models) are loaded when a job that has a schematic or a project file starts.
 */
const loadProjectImporter: (() => Promise<ProjectImporter>) | null = async () => importFiles

/** The files that are KiCad 5's: the importers read KiCad 6 and later. */
const legacy = (f: InputFile) => ["legacy-schematic", "legacy-project"].includes(kindOf(f.path))

/** The converter of Altium's or EAGLE's files to KiCad's, each in a chunk of its own that only an import of that tool's files loads. */
const loadConverter = async (format: Exclude<DesignFormat, "kicad">): Promise<ForeignConverter> =>
  format === "altium" ? (await import("../model/altium")).convertAltium : (await import("../model/eagle")).convertEagle

export interface EngineOptions {
  loadBoardImporter?: () => Promise<BoardImporter>
  loadProjectImporter?: (() => Promise<ProjectImporter>) | null
  /** The converter of another tool's files; tests give their own. */
  loadConverter?: (format: Exclude<DesignFormat, "kicad">) => Promise<ForeignConverter>
  /** Passed to the importer: tests raise the built extensions with it. */
  importOptions?: ImportOptions
  /** The largest file read; tests lower it. */
  readLimit?: number
}

const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`

const wrap = (e: StartRequest["files"][number]): InputFile => ({ path: e.path || e.file.name, size: e.file.size, read: async () => new Uint8Array(await e.file.arrayBuffer()) })

/** A name for the new project: the KiCad project's, or the board's. */
export function projectName(files: ProjectFiles): string {
  const stem = (f: InputFile) => baseName(f.path).replace(/\.[^.]+$/, "")
  const first = files.projectFile ?? files.board ?? files.schematics[0]
  return (first ? stem(first) : "") || (files.board ? "Imported KiCad board" : "Imported KiCad schematic")
}

export async function runImport(req: StartRequest, post: (e: WorkerEvent) => void, options: EngineOptions = {}): Promise<void> {
  const { id } = req
  const done = (outcome: Extract<WorkerEvent, { type: "done" }>["outcome"]) => post({ type: "done", id, outcome })
  try {
    post({ type: "progress", id, phase: "reading" })
    const unpacked = await expand(req.files.map(wrap), options.readLimit)
    const all = unpacked.files.map(readOnce)
    const pointers = await lfsPointers(all)
    const present = all.filter((f) => !pointers.includes(f))
    const detected = await detectFormat(present, req.format)
    // Pointers stop the import when they are the design's own files, or when they are all there is. Another tool's files kept in Git LFS beside a
    // design (a project moved from Altium that keeps its old documents) are set aside, and the design imports as it would without them.
    const own = pointers.filter((f) => pointerOf(detected.format, f))
    const stopOn = own.length ? own : present.some(isDesignFile) ? [] : pointers
    if (stopOn.length) {
      // The report says the tool the pointers are of, when their names say it (Altium's documents); a `.brd` or `.sch` could be KiCad's or EAGLE's.
      const pointerFormat = detected.format !== "kicad" ? detected.format : (req.format ?? (stopOn.some((f) => kindOf(f.path).startsWith("altium-")) ? "altium" : undefined))
      return done({ project: null, summary: stoppedSummary("unreadable", lfsMessage(stopOn), { ...emptyContext(), ignored: unpacked.ignored }, null, pointerFormat) })
    }
    const expanded: ExpandResult = { ...unpacked, files: present, ignored: [...unpacked.ignored, ...pointers.map((f) => ({ path: f.path, why: "a Git LFS pointer, not the file itself" }))] }
    if (detected.format !== "kicad") {
      post({ type: "progress", id, phase: "reading", format: detected.format })
      return await runForeign(req, expanded, detected, post, options)
    }
    if (req.format && req.format !== "kicad") post({ type: "progress", id, phase: "reading", format: "kicad" })
    const picked = pick(expanded, req.choice)
    const ignored = picked.ignored
    if (picked.kind === "none") {
      const bad = expanded.badZips.length > 0 && expanded.files.length === 0
      return done({ project: null, summary: stoppedSummary(bad ? "bad-input" : "no-board", picked.why, { ...emptyContext(), ignored }) })
    }
    if (picked.kind === "choose") return post({ type: "choose", id, boards: picked.boards })

    const files = await withNamedSheets(picked.files, expanded.files, ignored)
    const context: FileContext = { used: files.board ? [baseName(files.board.path)] : [], notRead: [], ignored, boardBytes: 0 }
    const size = (f: InputFile) => f.size !== null && f.size > MAX_FILE_BYTES
    const tooBig = [files.board, ...files.schematics].find((f) => f && size(f))
    if (tooBig) {
      return done({ project: null, summary: stoppedSummary("bad-input", `${baseName(tooBig.path)} is ${mb(tooBig.size!)}, and this import reads files up to ${mb(MAX_FILE_BYTES)}.`, context) })
    }
    const bytes = files.board ? await files.board.read() : null
    context.boardBytes = bytes?.length ?? 0
    if (files.board && bytes) {
      const head = (n: number) => new TextDecoder().decode(bytes.subarray(0, n))
      if (kindOf(files.board.path) === "legacy-board" && !/^\s*PCBNEW-BOARD/i.test(head(200))) {
        // A `.brd` is KiCad's own only when it says so; EAGLE and other programs use the extension too.
        const eagle = /<eagle|<\?xml/i.test(head(400))
        return done({ project: null, summary: stoppedSummary("unreadable", eagle ? "This is an EAGLE board. Import it on its own, or choose EAGLE in the Import menu." : "This .brd file is not a KiCad board, so it cannot be imported.", context) })
      }
    }

    // KiCad 4 and 5's schematic and project files (`.sch`, `.pro`) are read when they are the project's schematic: there is no `.kicad_sch` beside them.
    // Beside a `.kicad_sch` they are an older copy, and the newer one is read. A rules file, a project file or a schematic means the project import.
    const load = options.loadProjectImporter === undefined ? loadProjectImporter : options.loadProjectImporter
    const useLegacy = !!load && files.schematics.some(legacy) && !files.schematics.some((f) => !legacy(f))
    const projectFile = files.projectFile && (useLegacy || !legacy(files.projectFile)) ? files.projectFile : null
    const schematics = files.schematics.filter((f) => useLegacy || !legacy(f))
    const rules = files.rules
    const newer = files.schematics.some((f) => !legacy(f))
    for (const f of [files.projectFile, ...files.schematics].filter((x): x is InputFile => !!x && legacy(x) && !useLegacy)) {
      const why = newer ? "an older KiCad 5 copy; the project's KiCad 6 or later schematic beside it is read" : kindOf(f.path) === "legacy-project" && !files.schematics.length ? "a KiCad 5 project file is read with its schematic, and there is no schematic here" : "the schematic importer is not available here"
      context.notRead.push({ file: baseName(f.path), why })
    }
    const hasProject = !!(projectFile || schematics.length || rules)
    const projectImporter = (hasProject || !files.board) && load ? await load() : null
    // The bar's pace (`progress.tsx`): the size of what building reads, the board, and a project's file, schematics, rules and libraries when a project is read.
    const buildBytes = context.boardBytes + sizeOf(projectImporter ? [projectFile, ...schematics, rules, ...files.libraries] : [])
    post({ type: "progress", id, phase: "building", ...(buildBytes ? { bytes: buildBytes } : {}) })
    // The 3D model files the board's footprints name among the files given (a project's `3d models/` folder): the 3D view draws them, from the file store.
    const { boardModels } = await import("../export/keep/pack")
    const models = files.board && bytes ? await boardModels(expanded.files, files.board.path, bytes) : null
    const importOptions: ImportOptions = { ...options.importOptions, name: projectName(files), ...(models?.given.size ? { models: models.given } : {}) }
    let result: ImportResult
    let projectBytes: ReadFile[] = []
    if (projectImporter) {
      const read = async (f: InputFile): Promise<ReadFile> => ({ name: baseName(f.path), path: f.path, bytes: await f.read() })
      const project: ProjectBytes = {
        board: bytes,
        boardPath: files.board?.path ?? null,
        projectFile: projectFile ? await read(projectFile) : null,
        schematics: await Promise.all(schematics.map(read)),
        rules: rules ? await read(rules) : null,
        libraries: await Promise.all(files.libraries.map(read)),
      }
      result = await projectImporter(project, importOptions)
      if (useLegacy && result.status !== "imported" && bytes) {
        // A KiCad 5 schematic that cannot be read (most often a symbol its project's libraries do not have) leaves the board, which comes in alone with a
        // schematic drawn from its connections, as it did before KiCad 5 schematics were read. What the board alone says is the answer, refusal included.
        const why = result.message.split(/(?<=\.)\s/)[0]
        const importer = await (options.loadBoardImporter ?? loadBoardImporter)()
        await loadKicadFontFor(bytes)
        result = importer.importKicadBoard(bytes, importOptions)
        // A `.sch` that is not KiCad's (EAGLE uses the extension too) is said as such.
        const kicad5 = project.schematics.some((s) => /^\s*EESchema Schematic File/.test(new TextDecoder("latin1").decode(s.bytes.subarray(0, 120)).replace(/^﻿|^ï»¿/, "")))
        const because = kicad5 ? `the KiCad 5 schematic could not be read, so the board came in alone: ${why}` : "this is not a KiCad schematic, so the board came in alone"
        for (const f of [project.projectFile, ...project.schematics]) if (f) context.notRead.push({ file: f.name, why: because })
        context.notRead.push(...notReadBeside(files))
      } else {
        projectBytes = [project.projectFile, ...project.schematics, project.rules, ...project.libraries].flatMap((f) => (f ? [f] : []))
        context.used.push(...[project.projectFile, ...project.schematics, project.rules].flatMap((f) => (f ? [f.name] : [])))
        // S12: a library is read only for a symbol the schematic's own cache lacks, which is the report's to say; the files are used.
        context.used.push(...project.libraries.map((f) => f.name))
        if (!files.board && project.projectFile) context.notRead.push({ file: project.projectFile.name, why: "its net classes and rules belong to the board; they are read when the board comes with it" })
        if (!files.board && project.rules) context.notRead.push({ file: project.rules.name, why: "its rules belong to the board; they are read when the board comes with it" })
      }
    } else if (!bytes) {
      return done({ project: null, summary: stoppedSummary("no-board", "A schematic alone cannot be imported here: the schematic importer is not available.", context) })
    } else {
      const importer = await (options.loadBoardImporter ?? loadBoardImporter)()
      // A footprint that is nothing but text is given the box of its ink, which takes KiCad's glyphs: they are loaded for the board's text first.
      await loadKicadFontFor(bytes)
      result = importer.importKicadBoard(bytes, importOptions)
      context.notRead.push(...notReadBeside(files))
    }
    // The user's own files are kept with the project, so the export can write back only what the user changes (`export/keep/`).
    // The rest of the board's folder goes with it though the importer does not read it (the library tables, the project's footprint library, its 3D
    // models, KiCad's local settings), so the export gives the folder back whole.
    const extras = files.board ? await folderExtras(expanded.files, files.board.path, [files.board.path, ...projectBytes.map((p) => p.path)]) : []
    const kept = result.status === "imported" && files.board && bytes ? await keepOriginals(result, importOptions, { board: { path: files.board.path, data: bytes }, beside: [...projectBytes, ...extras] }) : null
    const summary = summarize(result, context)
    // With the user's own files kept, the export patches them and nothing of KiCad 10's is lost: the lines that say a board written whole leaves it out (`exportLimits.ts`) are set aside.
    const wholeBoard = kept ? summary.changed.filter((l) => l.code.endsWith("-not-exported")) : []
    if (kept) summary.changed = summary.changed.filter((l) => !wholeBoard.includes(l))
    if (kept) summary.notes.push(kept.note)
    else if (result.status === "imported" && files.board && bytes) summary.notes.push({ code: "originals-not-kept", object: "Your original KiCad files could not be kept", why: "They are larger than a project keeps beside it, so an export writes every file from the project." })
    const project = result.status === "imported" ? (kept ? kept.project : result.project) : null
    // Only the model files a part holds go to the file store, once each.
    const held = new Set(project?.models?.flatMap((m) => (m.model.source === "file" ? [m.model.id] : [])) ?? [])
    const modelFiles = (models?.files ?? []).filter((f) => held.delete(f.id)).map((f) => ({ id: f.id, name: f.name, bytes: f.data }))
    const saved = result.status === "imported" ? [...(result.files ?? []), ...(kept ? [kept.file] : []), ...modelFiles] : []
    done({ summary, project, ...(saved.length ? { files: saved } : {}), ...(wholeBoard.length ? { wholeBoard } : {}) })
  } catch (e) {
    // A file that unpacks past the limit (its size field said less, or nothing) is said in plain words.
    if (e instanceof ImportInputError) return done({ project: null, summary: stoppedSummary("bad-input", e.message) })
    // The first line of the error's message only, never a stack, and only in the download: the
    // user gets a plain sentence and a next step.
    const why = (e instanceof Error ? e.message.split("\n")[0].trim().slice(0, 200) : "") || "an unknown error"
    done({ project: null, summary: stoppedSummary("failed", "The import stopped before it finished. Nothing was saved. Reload and try again; if it keeps happening, download this report and contact us at trycherryblossom.com/contact.", emptyContext(), why) })
  }
}

/** The design files given (a board, a schematic, a project, a library) that are Git LFS pointers, not the files: such a pointer is under 1 KB. */
async function lfsPointers(files: InputFile[]): Promise<InputFile[]> {
  const out: InputFile[] = []
  for (const f of files) {
    const kind = kindOf(f.path)
    if (kind === "other" || kind === "zip" || junkReason(f.path) || (f.size !== null && f.size > 1024)) continue
    let head: Uint8Array
    try {
      head = await f.read()
    } catch {
      continue
    }
    if (isLfsPointer(head)) out.push(f)
  }
  return out
}

/** Whether a pointer stands for one of `format`'s files: `.brd` and `.sch` are KiCad's or EAGLE's, and a pointer does not say which. */
function pointerOf(format: DesignFormat, f: InputFile): boolean {
  const kind = kindOf(f.path)
  if (format === "altium") return kind.startsWith("altium-")
  if (format === "eagle") return kind === "legacy-board" || kind === "legacy-schematic"
  return !kind.startsWith("altium-")
}

/** A design file of any tool (a board, a schematic, a project, rules, a library), not a zip or a file the tools leave beside one. */
const isDesignFile = (f: InputFile) => !["other", "zip"].includes(kindOf(f.path)) && !junkReason(f.path)

/** Why a download of pointers cannot be imported, and how to get the files. */
function lfsMessage(pointers: InputFile[]): string {
  const first = baseName(pointers[0].path)
  if (pointers.length === 1)
    return `${first} is a Git LFS pointer, not the file itself: the repository keeps the file in Git LFS, and a download of it without LFS (such as GitHub's Download ZIP) holds only the pointer. Clone the repository with Git LFS installed, or download the file from its page on the repository's site, and import it.`
  const more = pointers.length - 1
  return `${first} and ${more} more ${more === 1 ? "file" : "files"} are Git LFS pointers, not the files themselves: the repository keeps these files in Git LFS, and a download of it without LFS (such as GitHub's Download ZIP) holds only their pointers. Clone the repository with Git LFS installed, or download each file from its page on the repository's site, and import them.`
}

/** What the kept files beside the KiCad ones may weigh, unpacked: half of what the kept zip holds, so the KiCad files always fit. */
const EXTRAS_BYTES = 18 * 1024 * 1024
/** Files the importer reads, or would choose among: one the import did not read stays out, so reading the kept files again picks the same ones. */
const DESIGN_FILE = /\.(kicad_pcb|kicad_sch|kicad_pro|kicad_dru|kicad_sym|sch|pro|lib|dcm|brd)$/i
/** Backups, lock files and caches KiCad leaves in a folder, and a computer's own files: not the project. */
const NOT_PROJECT = /(^|\/)(__MACOSX|[^/]*-backups)\/|(^|\/)(\._[^/]*|\.DS_Store|~[^/]*|_autosave-[^/]*|[^/]*\.lck|[^/]*-bak|fp-info-cache)$/i
/** Which of them first, when not all fit: what KiCad opens the project with, then the footprints and 3D models its board names. */
const RANK: [RegExp, number][] = [
  [/(^|\/)(fp|sym)-lib-table$/i, 0],
  [/\.(kicad_prl|kicad_wks|kicad_mod)$/i, 1],
  [/\.(step|stp|wrl|stl|glb|obj)$/i, 2],
]

/** The files under the board's folder the import did not read, read and smallest first within their rank, up to `EXTRAS_BYTES`. */
async function folderExtras(all: InputFile[], boardPath: string, taken: string[]): Promise<ReadFile[]> {
  const root = dirName(boardPath)
  const skip = new Set(taken)
  const rank = (path: string) => RANK.find(([re]) => re.test(path))?.[1] ?? 3
  const candidates = all
    .filter((f) => !skip.has(f.path) && (root ? f.path.startsWith(`${root}/`) : true) && !DESIGN_FILE.test(f.path) && !NOT_PROJECT.test(f.path))
    .sort((a, b) => rank(a.path) - rank(b.path) || (a.size ?? Infinity) - (b.size ?? Infinity))
  const out: ReadFile[] = []
  let total = 0
  for (const f of candidates) {
    if (f.size !== null && total + f.size > EXTRAS_BYTES) continue
    const bytes = await f.read()
    if (total + bytes.length > EXTRAS_BYTES) continue
    total += bytes.length
    out.push({ name: baseName(f.path), path: f.path, bytes })
  }
  return out
}

/**
 * The files the import was given, kept as one zip beside the project: the project's record of them, the file to put in the host's file store,
 * and the line for the report. Nothing is kept when the zip would be larger than the store takes (the project is imported all the same, and the report says so).
 */
async function keepOriginals(
  result: Extract<ImportResult, { status: "imported" }>,
  importOptions: ImportOptions,
  given: { board: { path: string; data: Uint8Array }; beside: ReadFile[] },
): Promise<{ project: Project; file: KeptFile; note: { code: string; object: string; why: string } } | null> {
  // `pack.ts`, not `original.ts`: this runs in the import's worker, and `original.ts` reaches the project store, which needs a page.
  const { packOriginal, contentHash, MAX_ORIGINAL_BYTES } = await import("../export/keep/pack")
  const list = [given.board, ...given.beside.map((f) => ({ path: f.path, data: f.bytes }))]
  const total = list.reduce((n, f) => n + f.data.length, 0)
  if (total > MAX_ORIGINAL_BYTES * 4) return null
  const packed = await packOriginal(list)
  if (packed.bytes.length > MAX_ORIGINAL_BYTES) return null
  const original = { file: packed.id, size: packed.bytes.length, content: await contentHash(result.project), ...(importOptions.name !== undefined ? { name: importOptions.name } : {}), ...(importOptions.source !== undefined ? { source: importOptions.source } : {}) }
  return {
    project: { ...result.project, kicad: { ...result.project.kicad, original } },
    file: { id: packed.id, name: "kicad-original.zip", bytes: packed.bytes },
    note: { code: "originals-kept", object: "Your original KiCad files are kept", why: "export writes back only what you change." },
  }
}

/** The files beside a board that the board importer alone does not read, each with its reason: it runs when there is no schematic or project file to read, or no project importer. */
function notReadBeside(files: ProjectFiles): { file: string; why: string }[] {
  const out: { file: string; why: string }[] = []
  for (const f of [files.projectFile, ...files.schematics]) {
    if (!f || legacy(f)) continue
    const project = kindOf(f.path).includes("project")
    out.push({ file: baseName(f.path), why: project ? "the project file's rules and settings are not read here" : "the board was imported without its schematic" })
  }
  if (files.rules) out.push({ file: baseName(files.rules.path), why: "custom design rules are not read here" })
  for (const f of files.libraries) out.push({ file: baseName(f.path), why: "symbol libraries are not read without a schematic" })
  return out
}

/**
 * The report's lines about the KiCad files themselves, which a user who gave Altium or EAGLE files never had: the fill they stored (they store
 * none), where KiCad keeps its rules, settings a converted project file has that the editor has no place for, and how KiCad's links were made.
 */
// The converters say how a hatched pour came across in their tool's words, so the line on how the editor hatches a KiCad file's pours is not said.
const INTERMEDIATE = new Set(["zones-refilled", "zones-unfilled", "zones-fill-dropped", "rules-in-project-file", "rules-not-brought", "footprint-links", "layers-switched-on", "plot-layers-not-carried", "zones-hatched"])
const own = (l: EntryLine) => !INTERMEDIATE.has(l.code)
/** And the few that name KiCad in passing, in words that hold whatever tool the design came from. */
const REWORDED: Record<string, (why: string) => string> = {
  "unconnected-pins-marked": (why) => why.replace(/^KiCad puts no net on these pads, which is how a pin left unconnected looks\./, "Nothing connects to these pads."),
  "zones-in-parts": (why) => why.replace(", as KiCad's do,", ","),
  "rules-from-project-file": (why) => why.replace("Brought in from the project file (.kicad_pro):", "Brought in from the design's rules:"),
  "lone-labels-accepted": (why) => why.replace(/In KiCad that is how a net with one pad looks \(.*?by hand\), /, "That is how a net with one pad looks in the design, "),
  "footprint-without-symbol": (why) => why.replace(/ The export writes the schematic with a generated symbol .*$/, ""),
  "symbol-footprint-flags-differ": (why) => why.replace(/^The symbol and the footprint disagree about a flag that this file's KiCad copies from the symbol to the footprint; the symbol's is kept, as KiCad would after updating the board from the schematic:/, "The schematic and the board disagree about a flag; the schematic's is kept:"),
}
const reword = (l: EntryLine): EntryLine => (REWORDED[l.code] ? { ...l, why: REWORDED[l.code](l.why) } : l)

/** What the project keeps of the KiCad files a converter wrote: nothing. They were the way in, not the user's files, so the project carries none of KiCad's own (`Project.kicad`, the file's version) and says the tool it came from. */
function fromForeign(project: Project): Project {
  const { kicad: _intermediate, ...rest } = project
  const properties = (project.properties ?? []).filter((p) => p.key !== "KiCad file version")
  return { ...rest, properties: properties.length ? properties : undefined }
}

/** The size of `files` in bytes, for the bar's pace; a file whose source does not say (a zip entry without a size field) counts as none. */
const sizeOf = (files: (InputFile | null)[]) => files.reduce((n, f) => n + (f?.size ?? 0), 0)

/**
 * An import of Altium's or EAGLE's files: pick the design among the files, convert it to KiCad files, and read those with the KiCad importer, as
 * a KiCad project of the same parts would be read. A schematic that will not come in leaves the board, which comes in alone with a schematic
 * drawn from its connections. The report names the user's files and the converter's notes; the KiCad files are never shown, kept or counted.
 */
async function runForeign(req: StartRequest, expanded: ExpandResult, detected: Awaited<ReturnType<typeof detectFormat>>, post: (e: WorkerEvent) => void, options: EngineOptions): Promise<void> {
  const { id } = req
  const format = detected.format as Exclude<DesignFormat, "kicad">
  const done = (outcome: Extract<WorkerEvent, { type: "done" }>["outcome"]) => post({ type: "done", id, outcome })
  const ignoredByExpand = [...expanded.ignored, ...expanded.badZips.map((z) => ({ path: z.path, why: `a zip that could not be opened. ${z.why}` }))]
  const picked = format === "altium" ? await pickAltium(expanded.files, ignoredByExpand, req.choice) : pickEagle(expanded.files, detected, ignoredByExpand, req.choice)
  if (picked.kind === "none") return done({ project: null, summary: stoppedSummary("no-board", picked.why, { ...emptyContext(), ignored: picked.ignored }, null, format) })
  if (picked.kind === "choose") return post({ type: "choose", id, boards: picked.boards })

  const given = [picked.files.board, picked.files.project, ...picked.files.schematics].filter((f): f is InputFile => !!f)
  const context: FileContext = { used: given.map((f) => baseName(f.path)), notRead: [], ignored: picked.ignored, boardBytes: picked.files.board?.size ?? 0 }
  const tooBig = given.find((f) => f.size !== null && f.size > MAX_FILE_BYTES)
  if (tooBig) return done({ project: null, summary: stoppedSummary("bad-input", `${baseName(tooBig.path)} is ${mb(tooBig.size!)}, and this import reads files up to ${mb(MAX_FILE_BYTES)}.`, context, null, format) })
  const input = await readInput(picked.files)
  context.boardBytes = input.board?.bytes.length ?? 0

  // The bar's pace (`progress.tsx`), as for KiCad's files: the board as read, and the size of the files beside it.
  const buildBytes = context.boardBytes + sizeOf([picked.files.project, ...picked.files.schematics])
  post({ type: "progress", id, phase: "building", format, ...(buildBytes ? { bytes: buildBytes } : {}) })
  const convert = await (options.loadConverter ?? loadConverter)(format)
  let design: ConvertedDesign
  try {
    design = convert(input)
  } catch (e) {
    if (e instanceof ForeignReadError) return done({ project: null, summary: stoppedSummary("unreadable", e.message, context, null, format) })
    throw e
  }
  if (!design.board && !design.schematics.length) {
    return done({ project: null, summary: stoppedSummary("no-board", `There is no board and no schematic in these ${FORMAT_NAMES[format]} files that could be read.`, context, null, format) })
  }

  const encode = (text: string) => new TextEncoder().encode(text)
  const bytes: ProjectBytes = {
    board: design.board ? encode(design.board.text) : null,
    boardPath: design.board?.path ?? null,
    projectFile: design.board && design.project ? { name: baseName(design.project.path), path: design.project.path, bytes: encode(design.project.text) } : null,
    schematics: design.schematics.map((f) => ({ name: baseName(f.path), path: f.path, bytes: encode(f.text) })),
    rules: null,
    libraries: [],
  }
  const importer = await (options.loadProjectImporter ?? loadProjectImporter ?? (async () => importFiles))()
  const importOptions: ImportOptions = { ...options.importOptions, name: picked.name, source: design.generator ?? FORMAT_NAMES[format] }
  let result = await importer(bytes, importOptions)
  const lines: EntryLine[] = design.notes.map((n) => ({ code: "converted", object: n.object, why: n.why, ...(n.count !== undefined ? { count: n.count } : {}) }))
  if (result.status !== "imported" && bytes.board && bytes.schematics.length) {
    const why = result.message.split(/(?<=\.)\s/)[0]
    const alone = await importer({ ...bytes, schematics: [] }, importOptions)
    if (alone.status === "imported") {
      result = alone
      for (const f of input.schematics) context.notRead.push({ file: baseName(f.path), why: `the schematic could not be brought in, so the board came in with a schematic drawn from its connections: ${why}` })
    }
  }
  const summary = summarize(result, context)
  // What the report counts of the file is the KiCad file's, which the user never had: the counts go, and the notes are the converter's and the importer's.
  summary.format = format
  summary.stamp = null
  summary.era = null
  summary.generator = design.generator
  summary.accounted = null
  summary.notNeeded = []
  summary.notBrought = [...lines, ...summary.notBrought.filter(own).map(reword)]
  summary.changed = summary.changed.filter(own).map(reword)
  summary.notes = summary.notes.filter(own).map(reword)
  const project = result.status === "imported" ? fromForeign(result.project) : null
  const files = result.status === "imported" ? (result.files ?? []) : []
  done({ summary, project, ...(files.length ? { files } : {}) })
}
