import { round, type Box } from "../lib/geometry"
import { kicadRulesShown } from "../model/kicadJoin"
import { addLabel } from "../model/ops"
import { moveDrawing, updateDrawings } from "../model/drawings"
import { PAPER_SIZES, USER_PAPER_RANGE, drawingOnPage, innerBox, isPortrait, paperMm, paperName, paperOf, sheetDrawingBox, titleBlockBox } from "../model/paper"
import { packOntoSmallerPage } from "../model/blockMoves"
import { blockFrames } from "../model/blocks"
import { dragSelection } from "../model/schematicEdit"
import {
  addMissingPins,
  addSheet,
  addSheetPin,
  addSheetUse,
  fitSheetPaper,
  freeSheetSpot,
  moveSheetSymbols,
  removalNote,
  removeSheetPin,
  removeSheetSymbols,
  resizeSheetSymbol,
  setSheetPaper,
  setSheetSymbol,
  sheetEditProblems,
  type PaperPatch,
} from "../model/sheetOps"
import { ROOT_SHEET, isHierarchical, mergeSheetView, sheetUses, sheetView, syncCopies, useAt, type SheetUse } from "../model/sheets"
import type { LabelShape, Project, SheetPaper, SheetSymbol, Vec2 } from "../model/types"
import { getConnectivity } from "../store/analysis"
import { fail, ok, type JsonSchema, type ToolContext, type ToolInput, type ToolOutcome, type ToolSpec } from "./toolKit"

// S1 and Sakura: `get_design`, `connect` and `tidy_schematic` take an optional sheet. A project with sheets is read and edited one use of a
// sheet at a time (a view, `model/sheets.ts`); a project with one sheet has no sheet to name, and the tools work as they always did.

/** The input every sheet-aware tool has: a sheet by its name or path. */
export const SHEET_PROPERTY = { type: "string", description: "Sheet name or path, e.g. Power or /Power/ (projects with sheets only)" } as const

/** The same input, for the tools that build on a sheet (`add_component`, `group_parts`, `edit_block`, `draw`): the sheets are explained once, in `SHEETS_NOTE`. */
export const SHEET_ARG = { type: "string", description: "Sheet name or path (default: the sheet shown)" } as const

const norm = (s: string) => s.trim().toLowerCase().replace(/^\/+|\/+$/g, "")

/** The sheets a project has, for a message: `/` for the root, then `/Power/`. */
export const sheetList = (project: Project) =>
  sheetUses(project)
    .map((u) => u.human)
    .join(", ")

/** The use of a sheet a person means by a name: its path of names (`Power`, `/Power/Reg/`), its id path, or `root` or its own name (`Main`) for the first. */
export function resolveSheet(project: Project, text: string): { use: SheetUse } | { error: string } {
  const uses = sheetUses(project)
  const want = norm(text)
  const hits = uses.filter((u) => norm(u.human) === want || norm(u.name) === want || (want !== "" && u.path === `/${want}`))
  const root = uses[0]
  if (!hits.length && (want === "" || want === "root" || want === norm(root.name))) hits.push(root)
  if (hits.length === 1) return { use: hits[0] }
  if (!hits.length) return { error: `No sheet ${text}. This project's sheets: ${sheetList(project)}` }
  return { error: `Several sheets are called ${text}: ${hits.map((h) => h.human).join(", ")}. Give the path.` }
}

/**
 * Runs a tool on the sheet it is given, as that sheet alone, and puts the result back in the project (with the other uses of a reused sheet
 * made alike). With no sheet, `infer` may find it from the input (the sheet of the pins a connection names); with no way to tell, it runs on
 * the sheet the editor shows, else the root, and its answer says which: a project with sheets was refused for want of one (#298).
 */
export function onSheet(
  spec: ToolSpec,
  project: Project,
  input: ToolInput,
  prepared: unknown,
  ctx: ToolContext,
  infer?: (project: Project) => string | { error: string } | undefined,
): ToolOutcome {
  const given = typeof input.sheet === "string" ? input.sheet.trim() : ""
  if (!isHierarchical(project)) {
    if (given && "error" in resolveSheet(project, given)) return fail(project, `This project has one sheet, so there is no sheet called ${given}.`)
    return spec.run(project, input, prepared, ctx)
  }
  let path: string
  let defaulted = ""
  if (given) {
    const r = resolveSheet(project, given)
    if ("error" in r) return fail(project, r.error)
    path = r.use.path
  } else {
    const found = infer?.(project)
    if (typeof found === "object") return fail(project, found.error)
    if (found === undefined) {
      const r = shownUse(project, ctx)
      if ("error" in r) return fail(project, r.error)
      path = r.use.path
      defaulted = ctx.sheet
        ? `No sheet given, so this was on ${r.use.human}, the sheet shown in the editor.`
        : `No sheet given, so this was on the root sheet (${r.use.human}). This project's sheets: ${sheetList(project)}; give sheet for another.`
    } else path = found
  }
  const view = sheetView(project, path)
  const start = ctx.start && isHierarchical(ctx.start) ? sheetView(ctx.start, path) : ctx.start
  const ran = spec.run(view, input, prepared, { ...ctx, ...(start ? { start } : {}) })
  // A JSON answer stays JSON; a sentence says which sheet it was on when none was given.
  const out = defaulted && !/^\s*[[{]/.test(ran.result) ? { ...ran, result: `${ran.result} ${defaulted}` } : ran
  if (out.project === view) return { ...out, project }
  return { ...out, project: syncCopies(mergeSheetView(project, view, out.project), path) }
}

// ---------- Sakura builds sheets ----------
//
// The tools below do what the editor's Sheet tool and the sheet inspectors do, through the same functions (`model/sheetOps.ts`), one undo step each:
// a refusal returns the project it was given, so nothing is half made. Two of them place labels with `connect`, so they are made from it:
// `tools.ts` defines it, and imports this file.

const GRID = 0.1
const onGrid = (v: number) => round(Math.round(v / GRID) * GRID, 4)
const SIDES = ["left", "right", "top", "bottom"] as const
const SHAPES = ["input", "output", "bidirectional", "tri_state", "passive"] as const
type Side = (typeof SIDES)[number]
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
const text = (v: unknown) => (typeof v === "string" ? v.trim() : undefined)
const isRoot = (u: SheetUse) => u.symbol === null

/** The sheet a tool means, by its name or path; with none given, the one the editor shows (the root where nothing shows one). */
function sheetArg(project: Project, given: unknown, ctx: ToolContext | undefined): { use: SheetUse } | { error: string } {
  const name = text(given)
  if (name) return resolveSheet(project, name)
  return shownUse(project, ctx)
}

/** The sheet the editor shows, or an error when it is a sheet that no longer exists: a write must not fall back to the root without saying so. */
export function shownUse(project: Project, ctx: ToolContext | undefined): { use: SheetUse } | { error: string } {
  const path = ctx?.sheet?.shown() ?? ""
  const use = useAt(project, path)
  if (path && use.path !== path) return { error: `The sheet shown in the editor (${path}) no longer exists, so nothing was written to the root sheet by mistake. Say which sheet with sheet, or call show_sheet first. Sheets: ${sheetList(project)}` }
  return { use }
}

/** A sheet symbol's use: the root has none, so it can't be renamed, moved or deleted. */
function symbolArg(project: Project, input: ToolInput): { use: SheetUse; sym: SheetSymbol } | { error: string } {
  const given = text(input.sheet)
  if (!given) return { error: `Say which sheet with sheet. This project's sheets: ${sheetList(project)}` }
  const r = resolveSheet(project, given)
  if ("error" in r) return r
  if (isRoot(r.use)) return { error: `${given} is the root sheet: it is not drawn as a sheet symbol on another sheet, so it has none to change.` }
  return { use: r.use, sym: r.use.symbol! }
}

const nameTaken = (project: Project, parentSheet: string, name: string, except?: string) =>
  (project.sheetSymbols ?? []).some((s) => s.sheet === parentSheet && s.id !== except && s.name.trim().toLowerCase() === name.trim().toLowerCase())


const sheetProp: JsonSchema = { type: "string", description: "Sheet name or path, e.g. /Power/" }

const addSheetTool: ToolSpec = {
  name: "add_sheet",
  description:
    "Add a sheet: a symbol on a parent sheet plus the empty sheet it stands for. reuse (an existing sheet's name) adds another use of that sheet instead, with its own references. A sheet can't hold itself; names are unique per parent. x, y, w, h: box lower-left corner and size, default free space.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string" },
      parent: { type: "string", description: "Default the sheet shown" },
      reuse: { type: "string" },
      x: { type: "number" },
      y: { type: "number" },
      w: { type: "number" },
      h: { type: "number" },
    },
  },
  run: (project, input, _prepared, ctx) => {
    const name = text(input.name)
    const parentR = sheetArg(project, input.parent, ctx)
    if ("error" in parentR) return fail(project, parentR.error)
    const parent = parentR.use
    const w = num(input.w) ?? 10
    const h = num(input.h) ?? 8
    if (w < GRID * 4 || h < GRID * 2) return fail(project, "The sheet's w and h are too small to draw: use at least 0.4 by 0.2, and 8 by 6 or more to fit pins.")
    if (name !== undefined && !name) return fail(project, "name is empty")
    if (name && nameTaken(project, parent.sheet, name)) return fail(project, `${parent.human} already has a sheet called ${name}. Names are unique on a sheet: pick another.`)
    const spot = freeSheetSpot(project, parent.path)
    const x = num(input.x) ?? spot.x
    const y = num(input.y) ?? spot.y
    const box = { minX: x, minY: y, maxX: x + w, maxY: y + h }
    let made: { project: Project; symbol: SheetSymbol }
    const reuse = text(input.reuse)
    if (reuse) {
      const r = resolveSheet(project, reuse)
      if ("error" in r) return fail(project, r.error)
      if (isRoot(r.use)) return fail(project, "The root sheet can't be used again.")
      const again = addSheetUse(project, parent.path, r.use.sheet, box, name)
      if (!again) return fail(project, `${r.use.human} can't go on ${parent.human}: a sheet can't hold itself, directly or through the sheets inside it.`)
      made = again
    } else {
      made = addSheet(project, parent.path, box, name)
    }
    const next = made.project
    const use = useAt(next, `${parent.path}/${made.symbol.id}`)
    const what = reuse ? `another use of ${reuse}` : "a new empty sheet"
    return ok(
      next,
      `Added ${made.symbol.name} on ${parent.human}: ${what}, ${use.human}, box x ${made.symbol.x} y ${made.symbol.y}, ${made.symbol.w} by ${made.symbol.h}. Fill it with add_component, connect and group_parts (sheet "${use.human}").`,
      `Added sheet ${made.symbol.name}`,
    )
  },
}

// ---------- the page ----------

/** A box for a model, to two decimals: rounded inwards for what the drawing stays inside, outwards for what it stays clear of, so a point within the numbers is on the page. */
function boxReport(b: Box, inwards: boolean) {
  const lo = (v: number) => (inwards ? Math.ceil(v * 100 - 1e-6) : Math.floor(v * 100 + 1e-6)) / 100
  const hi = (v: number) => (inwards ? Math.floor(v * 100 + 1e-6) : Math.ceil(v * 100 - 1e-6)) / 100
  return { min_x: lo(b.minX), min_y: lo(b.minY), max_x: hi(b.maxX), max_y: hi(b.maxY) }
}

/** A sheet's page as `get_design` and `edit_sheet` report it: the size as `edit_sheet` takes it, the orientation, and in sheet units what a drawing stays inside and the title block it stays clear of. */
export function pageReport(paper: SheetPaper) {
  const mm = paperMm(paper)
  return {
    ...(paper.size === "User" ? { size: "custom", width_mm: round(mm.width, 1), height_mm: round(mm.height, 1) } : { size: paper.size }),
    orientation: isPortrait(paper) ? "portrait" : "landscape",
    inside: boxReport(innerBox(paper), true),
    title_block: boxReport(titleBlockBox(paper), false),
  }
}

/** The sizes `edit_sheet` takes: KiCad's named ones, and `custom` for KiCad's `User`. */
const PAGE_SIZES = [...PAPER_SIZES.filter((s) => s !== "User"), "custom"]
const PAGE_KEYS = ["page_size", "page_width_mm", "page_height_mm", "orientation", "fit_page"]
/** What `edit_sheet` changes about the symbol a sheet is drawn as on its parent, which the root has none of. */
const SYMBOL_KEYS = ["name", "x", "y", "w", "h", "add_pins", "remove_pins", "delete"]

/** The page of the sheet a use shows changed as `edit_sheet` asks: size and orientation first, then fitted to the drawing within that family. */
function editPage(project: Project, use: SheetUse, input: ToolInput): { project: Project; done: string[] } | { error: string } {
  const was = paperOf(project, use.sheet)
  const size = text(input.page_size)
  const custom = size === "custom" || (size === undefined && was.size === "User")
  const width = num(input.page_width_mm)
  const height = num(input.page_height_mm)
  const portrait = input.orientation === undefined ? undefined : input.orientation === "portrait"
  if ((width !== undefined || height !== undefined) && !custom) return { error: "page_width_mm and page_height_mm are for a custom page: give page_size custom with both." }
  if (size === "custom" && was.size !== "User" && (width === undefined || height === undefined)) return { error: "A custom page needs both page_width_mm and page_height_mm." }
  const { min, max } = USER_PAPER_RANGE
  for (const [key, v] of [["page_width_mm", width], ["page_height_mm", height]] as const) {
    if (v !== undefined && (v < min || v > max)) return { error: `${key} must be between ${min} and ${max} mm.` }
  }
  const patch: PaperPatch = {}
  if (size !== undefined) patch.size = custom ? "User" : (size as PaperPatch["size"])
  if (portrait !== undefined) patch.portrait = portrait
  // A custom page given both sides and an orientation is turned to it: KiCad's custom page has no orientation but its sides.
  if (width !== undefined && height !== undefined && portrait !== undefined && height > width !== portrait) [patch.width, patch.height] = [height, width]
  else [patch.width, patch.height] = [width, height]
  const done: string[] = []
  let next = project
  if (Object.values(patch).some((v) => v !== undefined)) {
    next = setSheetPaper(project, use.sheet, patch)
    const paper = paperOf(next, use.sheet)
    done.push(`page ${paperName(paper)} ${isPortrait(paper) ? "portrait" : "landscape"}`)
  }
  if (input.fit_page === true) {
    if (!sheetDrawingBox(sheetView(next, use.path))) done.push("the sheet is empty, so the page was not fitted")
    else {
      const asDrawn = fitSheetPaper(next, use.path)
      const packed = packOntoSmallerPage(next, use.path)
      next = packed && "project" in packed ? packed.project : asDrawn
      const size = paperName(paperOf(next, use.sheet))
      done.push(
        packed && "project" in packed
          ? `the blocks packed onto ${size} in the order they are read (as drawn they needed ${paperName(paperOf(asDrawn, use.sheet))}), the page placed around them; frames now: ${blockFrames(sheetView(next, use.path)).map((f) => `${f.name} x ${f.box.minX} to ${f.box.maxX}, y ${f.box.minY} to ${f.box.maxY}`).join("; ")}`
          : // Why the blocks stayed where they are, so the fix is the right one (a part to group, not a block to split).
            `page fitted to the drawing: ${size}${packed ? ` (the blocks were not packed onto a smaller page: ${packed.why})` : ""}`,
      )
    }
  }
  return { project: next, done }
}

/**
 * Everything drawn on the sheet a use shows, moved by `by` together: parts and ports, wires, labels, drawings (junctions, texts,
 * pictures) and the sheets drawn on it, so block frames follow their parts. Nothing is left behind to stretch, so no net can change; the
 * move is checked as a drag of all of it is, all the same. An assistant fitting a drawing to a smaller page grouped the whole sheet into
 * a block for `edit_block move_by`, and ungrouped it again.
 */
function moveAll(project: Project, use: SheetUse, by: Vec2): { project: Project } | { error: string } {
  const view = sheetView(project, use.path)
  const picked = { components: view.components.map((c) => c.id), labels: view.labels.map((l) => l.id), wires: view.wires.map((w) => w.id) }
  const moved = dragSelection(view, picked, by, { conn: getConnectivity })
  if (!moved.ok) return { error: moved.message }
  let next = updateDrawings(moved.project, (view.drawings ?? []).map((d) => d.id), (d) => moveDrawing(d, by))
  // The sheets drawn here move as they are, without `moveSheetSymbols` pulling the wires at their pins, which have moved already.
  const digits = kicadRulesShown(next) ? 6 : 4
  const shift = <T extends Vec2>(p: T): T => ({ ...p, x: round(p.x + by.x, digits), y: round(p.y + by.y, digits) })
  if (next.sheetSymbols?.some((s) => s.sheet === use.sheet)) next = { ...next, sheetSymbols: next.sheetSymbols.map((s) => (s.sheet === use.sheet ? { ...shift(s), pins: s.pins.map(shift) } : s)) }
  return { project: syncCopies(mergeSheetView(project, view, next), use.path) }
}

const editSheetTool: ToolSpec = {
  name: "edit_sheet",
  description:
    "Change a sheet's page (any sheet, the root included): page_size, orientation, page_width_mm and page_height_mm (custom only), fit_page (the smallest page of its family that holds the drawing; above A4 or US Letter, the blocks are first packed, whole and in reading order, onto the smallest page they fit). move_all moves everything drawn on the sheet together, e.g. to centre it on its page; no connection changes. Or change a sheet symbol: rename, move (x, y lower-left), resize (w, h), add_pins, remove_pins, or delete. Deleting the last use of a sheet deletes its contents; undo restores. A refused call changes nothing.",
  input_schema: {
    type: "object",
    properties: {
      sheet: { type: "string", description: "Sheet name or path, e.g. /Power/ (default the sheet shown; required for the symbol)" },
      page_size: { type: "string", enum: PAGE_SIZES },
      page_width_mm: { type: "number" },
      page_height_mm: { type: "number" },
      orientation: { type: "string", enum: ["landscape", "portrait"] },
      fit_page: { type: "boolean" },
      move_all: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"], description: "Move by x, y units (y up, 0.1 grid)" },
      name: { type: "string" },
      x: { type: "number" },
      y: { type: "number" },
      w: { type: "number" },
      h: { type: "number" },
      add_pins: {
        type: "array",
        items: { type: "object", properties: { name: { type: "string" }, shape: { type: "string", enum: [...SHAPES] }, side: { type: "string", enum: [...SIDES] } }, required: ["name"] },
        description: "Only for pins whose label comes later; else add_hier_label. Default bidirectional",
      },
      remove_pins: { type: "array", items: { type: "string" } },
      delete: { type: "boolean" },
    },
  },
  run: (project, input, _prepared, ctx) => {
    const forSymbol = SYMBOL_KEYS.some((k) => input[k] !== undefined)
    // The page is any sheet's, the root's included; the symbol only a sheet drawn on another has.
    const r: { use: SheetUse; sym?: SheetSymbol } | { error: string } = forSymbol ? symbolArg(project, input) : sheetArg(project, input.sheet, ctx)
    if ("error" in r) return fail(project, r.error)
    const { use, sym } = r
    let next = project
    const done: string[] = []
    if (sym) {
      if (input.delete === true) {
        const others = Object.keys(input).filter((k) => k !== "sheet" && k !== "delete")
        if (others.length) return fail(project, `Delete can't be combined with ${others.join(", ")}: say one or the other.`)
        const gone = removeSheetSymbols(project, [sym.id])
        return ok(gone, removalNote(project, [sym.id]) ?? `Deleted the sheet ${sym.name}.`, `Deleted sheet ${sym.name}`)
      }
      const name = text(input.name)
      if (name !== undefined) {
        if (!name) return fail(project, "name is empty")
        if (nameTaken(project, sym.sheet, name, sym.id)) return fail(project, `${useAt(project, use.parent ?? "").human} already has a sheet called ${name}. Names are unique on a sheet: pick another.`)
        next = setSheetSymbol(next, sym.id, { name })
        done.push(`renamed to ${name}`)
      }
      const w = num(input.w)
      const h = num(input.h)
      if ((w !== undefined && w < GRID * 4) || (h !== undefined && h < GRID * 2)) return fail(project, "The sheet's w and h are too small: use at least 0.4 by 0.2.")
      if (w !== undefined || h !== undefined) {
        next = resizeSheetSymbol(next, sym.id, w ?? sym.w, h ?? sym.h)
        done.push(`resized to ${w ?? sym.w} by ${h ?? sym.h}`)
      }
      const x = num(input.x)
      const y = num(input.y)
      if (x !== undefined || y !== undefined) {
        const to = { x: onGrid(x ?? sym.x), y: onGrid(y ?? sym.y) }
        // S11: on a sheet joined by KiCad's rules the symbol may be off the grid, and it lands on the grid point asked for to six digits.
        const digits = kicadRulesShown(next) ? 6 : 4
        next = moveSheetSymbols(next, [sym.id], { x: round(to.x - sym.x, digits), y: round(to.y - sym.y, digits) })
        done.push(`moved to x ${to.x}, y ${to.y}`)
      }
      // The wires follow the pins of a sheet that is resized or moved; what that still cannot keep (a wire that would run onto another net) is refused, with nothing changed.
      if (w !== undefined || h !== undefined || x !== undefined || y !== undefined) {
        const problems = sheetEditProblems(project, next, sym.sheet, getConnectivity)
        if (problems.length) {
          const shown = problems.slice(0, 3).join("; ") + (problems.length > 3 ? `; and ${problems.length - 3} more` : "")
          return fail(project, `Didn't ${w !== undefined || h !== undefined ? "resize" : "move"} the sheet ${sym.name}: ${shown}. Nothing was changed. Resize or move it where the wires at its pins can follow, or delete those wires first.`)
        }
      }
      const have = () => next.sheetSymbols!.find((s) => s.id === sym.id)!
      for (const n of (input.remove_pins as string[] | undefined) ?? []) {
        const pin = have().pins.find((p) => p.name.trim() === n.trim())
        if (!pin) return fail(project, `${sym.name} has no pin ${n}. Its pins: ${have().pins.map((p) => p.name).join(", ") || "none"}`)
        next = removeSheetPin(next, sym.id, pin.id)
        done.push(`pin ${n} removed`)
      }
      for (const spec of (input.add_pins as { name: string; shape?: LabelShape; side?: Side }[] | undefined) ?? []) {
        const pinName = spec.name.trim()
        if (!pinName) return fail(project, "A pin needs a name")
        if (have().pins.some((p) => p.name.trim() === pinName)) return fail(project, `${sym.name} already has a pin ${pinName}.`)
        const shape = spec.shape ?? "bidirectional"
        next = addSheetPin(next, sym.id, pinName, shape, spec.side ?? (shape === "output" ? "right" : "left"))
        done.push(`pin ${pinName} added`)
      }
    }
    // Moved before the page changes, so a page fitted in the same call is fitted to where the drawing went.
    const moveBy = input.move_all as { x?: unknown; y?: unknown } | undefined
    if (moveBy !== undefined) {
      const x = num(moveBy?.x)
      const y = num(moveBy?.y)
      if (x === undefined || y === undefined) return fail(project, "move_all needs x and y, in schematic units.")
      const by = { x: onGrid(x), y: onGrid(y) }
      if (!by.x && !by.y) done.push("not moved: move_all rounds to the 0.1 grid, and that is no move")
      else if (!sheetDrawingBox(sheetView(next, use.path))) done.push("the sheet is empty, so nothing was moved")
      else {
        const moved = moveAll(next, use, by)
        if ("error" in moved) return fail(project, `Didn't move the drawing: ${moved.error}`)
        next = moved.project
        done.push(`moved everything drawn on it by (${by.x}, ${by.y})`)
      }
    }
    const forPage = PAGE_KEYS.some((k) => input[k] !== undefined)
    if (forPage) {
      const page = editPage(next, use, input)
      if ("error" in page) return fail(project, page.error)
      next = page.project
      done.push(...page.done)
    }
    if (!done.length) return fail(project, "Nothing to change: give page_size, orientation, page_width_mm, page_height_mm, fit_page, move_all, name, x, y, w, h, add_pins, remove_pins or delete.")
    // Whether the drawing is on its page now, which is what moving it is for, and where it is when it isn't.
    let placed = ""
    if (moveBy !== undefined) {
      const view = sheetView(next, use.path)
      const box = sheetDrawingBox(view)
      if (box) placed = drawingOnPage(view) ? " The drawing is inside the page border and clear of the title block." : ` The drawing (x ${round(box.minX, 2)} to ${round(box.maxX, 2)}, y ${round(box.minY, 2)} to ${round(box.maxY, 2)}) is not all inside the page border and clear of the title block.`
    }
    // The page as it now is, in get_design's terms, so the next placement can keep inside it without reading the design again.
    const page = forPage || moveBy !== undefined ? ` Page: ${JSON.stringify(pageReport(paperOf(next, use.sheet)))}` : ""
    return ok(next, `${use.name}: ${done.join(", ")}.${placed}${page}`, `Changed sheet ${use.name}`)
  },
}

/** The two tools that place labels with `connect`: a net leaving a sheet, and a sheet pin wired to the parts beside its symbol. */
export function sheetWiringTools(connect: ToolSpec): ToolSpec[] {
  const addHierLabel: ToolSpec = {
    name: "add_hier_label",
    description:
    "Make a net leave a sheet: connect the pins with a hierarchical label of this name on that sheet, and add the matching pin to each sheet symbol that stands for it. Then wire_sheet_pin on the parent.",
    input_schema: {
      type: "object",
      properties: {
        sheet: sheetProp,
        name: { type: "string" },
        pins: { type: "array", items: { type: "string" }, minItems: 1 },
        shape: { type: "string", enum: [...SHAPES] },
      },
      required: ["sheet", "name", "pins"],
    },
    run: (project, input, prepared, ctx = {}) => {
      if (!isHierarchical(project)) return fail(project, "This project has no sheets yet. Make one with add_sheet first.")
      const r = sheetArg(project, input.sheet, ctx)
      if ("error" in r) return fail(project, r.error)
      const use = r.use
      if (isRoot(use)) return fail(project, "The root sheet has no sheet above it to leave: put hierarchical labels on a sheet made with add_sheet.")
      const name = String(input.name).trim()
      if (!name) return fail(project, "name is empty")
      const shape = (text(input.shape) as LabelShape | undefined) ?? "bidirectional"
      const already = project.labels.some((l) => l.kind === "hierarchical" && (l.sheet ?? ROOT_SHEET) === use.sheet && l.name.trim() === name)
      const out = onSheet(connect, project, { pins: input.pins, net_name: name, sheet: use.human }, prepared, ctx)
      if (out.isError) return out
      let next = out.project
      const known = new Set(project.labels.map((l) => l.id))
      const fresh = next.labels.filter((l) => !known.has(l.id) && l.name.trim() === name)
      if (!already) {
        if (!fresh.length) return fail(project, `Those pins are already on a net, and no label of ${name} was placed. Pick pins that are not connected yet.`)
        next = { ...next, labels: next.labels.map((l) => (l.id === fresh[0].id ? { ...l, kind: "hierarchical" as const, shape } : l)) }
      }
      let pins = 0
      for (const sym of next.sheetSymbols ?? []) {
        if (sym.child !== use.sheet) continue
        const before = sym.pins.length
        next = addMissingPins(next, sym.id)
        pins += next.sheetSymbols!.find((s) => s.id === sym.id)!.pins.length - before
      }
      const note = already ? `${name} already has a hierarchical label on ${use.human}, so the pins joined it` : `${name} is a hierarchical label on ${use.human}`
      return ok(next, `${out.result} ${note}; ${pins} sheet pin${pins === 1 ? "" : "s"} added to the sheet's symbols.`, `Hierarchical label ${name} on ${use.human}`)
    },
  }

  const wireSheetPin: ToolSpec = {
    name: "wire_sheet_pin",
    description:
      "Wire a sheet pin to parts on the sheet its symbol is on, as connect does: the pin's name is the net, or net_name.",
    input_schema: {
      type: "object",
      properties: {
        sheet: sheetProp,
        pin: { type: "string" },
        to: { type: "array", items: { type: "string" }, minItems: 1 },
        net_name: { type: "string" },
      },
      required: ["sheet", "pin", "to"],
    },
    run: (project, input, prepared, ctx = {}) => {
      const r = symbolArg(project, input)
      if ("error" in r) return fail(project, r.error)
      const { use, sym } = r
      const pinName = String(input.pin).trim()
      const pin = sym.pins.find((p) => p.name.trim() === pinName)
      if (!pin) return fail(project, `${sym.name} has no pin ${pinName}. Its pins: ${sym.pins.map((p) => p.name).join(", ") || "none"}. Make the pin with add_hier_label on the net inside the sheet (it adds the sheet pin and the label); edit_sheet add_pins is only for pins whose label comes later.`)
      const net = text(input.net_name) || pinName
      const parent = useAt(project, use.parent ?? "")
      const out = onSheet(connect, project, { pins: input.to, net_name: net, sheet: parent.human }, prepared, ctx)
      if (out.isError) return out
      let next = out.project
      const placed = next.labels.some((l) => (l.sheet ?? ROOT_SHEET) === sym.sheet && l.name.trim() === net && Math.abs(l.x - pin.x) < 1e-4 && Math.abs(l.y - pin.y) < 1e-4)
      if (!placed) {
        const made = addLabel(next, net, pin, pin.rot)
        next = { ...made.project, labels: made.project.labels.map((l) => (l.id === made.label.id && sym.sheet !== ROOT_SHEET ? { ...l, sheet: sym.sheet } : l)) }
      }
      return ok(next, `${out.result} Sheet pin ${pinName} of ${sym.name} is on ${net}.`, `Wired sheet pin ${pinName} of ${sym.name}`)
    },
  }

  return [addHierLabel, wireSheetPin]
}

const showSheetTool: ToolSpec = {
  name: "show_sheet",
  description: "Show a sheet in the editor, or \"up\" for the sheet above. Changes only what the user sees.",
  input_schema: { type: "object", properties: { sheet: { type: "string", description: "Sheet or \"up\"" } }, required: ["sheet"] },
  run: (project, input, _prepared, ctx) => {
    if (!ctx?.sheet) return fail(project, "No schematic is open to show a sheet in.")
    const want = String(input.sheet).trim()
    const shownR = want.toLowerCase() === "up" ? shownUse(project, ctx) : { use: useAt(project, ctx.sheet.shown()) }
    if ("error" in shownR) return fail(project, shownR.error)
    const shown = shownR.use
    let target: SheetUse
    if (want.toLowerCase() === "up") {
      if (shown.parent === null) return fail(project, `${shown.human} is the root sheet: there is no sheet above it.`)
      target = useAt(project, shown.parent)
    } else {
      const r = resolveSheet(project, want)
      if ("error" in r) return fail(project, r.error)
      target = r.use
    }
    if (target.path !== shown.path) ctx.sheet.show(target.path)
    return ok(project, `Showing ${target.human}.`, `Showing sheet ${target.human}`)
  },
}

export const sheetEditTools: ToolSpec[] = [addSheetTool, editSheetTool, showSheetTool]
