import { round } from "../lib/geometry"
import { buildShape, defaultDrawWidth, type DrawTool } from "../editor/pcb/shapeEditing"
import { shapeLayerInfo } from "../model/shapeLayers"
import { addGraphic, moveGraphics, removeGraphics, updateGraphics } from "../model/shapeOps"
import { isClosedShape, shapeBox } from "../model/shapes"
import type { BoardGraphic, BoardShape, Project, Vec2 } from "../model/types"
import { fail, ok, type JsonSchema, type ToolInput, type ToolSpec } from "./toolKit"

// `pcb_draw`: lines, arcs, circles, rectangles and polygons on the board's silkscreen, fab and user layers, as the PCB editor's
// drawing tools make them (`Project.graphics`). An assistant had no way to redraw a polarity mark (a cathode band, a pin-1 dot)
// that a part's land lost (December 2026). Copper and the board's edge are left to the tools that check them (draw_trace, pours,
// set_board), and mask, paste and adhesive to the lands: a drawing there changes what is made, not what is printed.

/** The kinds of layer a drawing here may be on: printed or for people only, never what is made. */
const DRAWABLE = new Set(["silk", "fab", "user"])

const LAYER_HINT = "F.SilkS, B.SilkS, F.Fab, B.Fab, Dwgs.User, Cmts.User or User.1 to User.45"

/** A drawing's points, in mm in the board's frame. */
const POINT: JsonSchema = { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] }

const SHAPE: JsonSchema = {
  type: "object",
  properties: {
    type: { type: "string", enum: ["line", "arc", "circle", "rect", "polygon"] },
    points: {
      type: "array",
      items: POINT,
      description: "line: 2 or more (a segment between each two); arc: start, a point on it, end; rect: two opposite corners; polygon: 3 or more corners",
    },
    x: { type: "number", description: "circle: its centre" },
    y: { type: "number" },
    r: { type: "number", description: "circle: its radius" },
    layer: { type: "string", description: "Default F.SilkS" },
    width: { type: "number", description: "Stroke width in mm: 0.15 on silkscreen, 0.1 elsewhere by default" },
    fill: { type: "boolean", description: "circle, rect, polygon: filled solid (a pin-1 dot)" },
  },
  required: ["type"],
}

/** How many drawings `list` names before it only counts the rest. */
const LIST_CAP = 100

const pointsOf = (raw: unknown): Vec2[] | null => {
  if (!Array.isArray(raw)) return null
  const out: Vec2[] = []
  for (const p of raw) {
    const x = (p as { x?: unknown })?.x
    const y = (p as { y?: unknown })?.y
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null
    out.push({ x, y })
  }
  return out
}

const mm = (n: number) => round(n, 3)
const at = (p: Vec2) => `(${mm(p.x)}, ${mm(p.y)})`

/** A drawing in a few words: what it is, where, on which layer, and its id. */
export function describeGraphic(g: BoardGraphic): string {
  const where =
    g.type === "line"
      ? `from ${at(g.a)} to ${at(g.b)}`
      : g.type === "arc"
        ? `from ${at(g.start)} through ${at(g.mid)} to ${at(g.end)}`
        : g.type === "circle"
          ? `centre ${at(g.c)}, radius ${mm(g.r)}`
          : g.type === "rect"
            ? `corners ${at(g.a)} and ${at(g.b)}`
            : (() => {
                const b = shapeBox(g)
                return `within (${mm(b.minX)}, ${mm(b.minY)}) to (${mm(b.maxX)}, ${mm(b.maxY)})`
              })()
  return `${g.id}: ${g.type} ${where} on ${g.layer}, ${mm(g.width)} mm${g.fill ? ", filled" : ""}`
}

/**
 * The drawings a call asks for, each made as the PCB editor's tool would make it from its clicks, or why one can't be. The call's own
 * layer, width and fill stand for every shape that gives none: a call with layer "F.Fab" beside its shapes would otherwise print them.
 */
function shapesFrom(raw: unknown, defaults: ToolInput): { shapes: BoardShape[] } | { error: string } {
  if (!Array.isArray(raw) || !raw.length) return { error: "Give shapes to draw" }
  const shapes: BoardShape[] = []
  for (const [i, item] of raw.entries()) {
    const s = { layer: defaults.layer, width: defaults.width, fill: defaults.fill, ...(item ?? {}) } as ToolInput
    const name = `shapes[${i}]`
    const type = s.type as DrawTool
    if (!["line", "arc", "circle", "rect", "polygon"].includes(type)) return { error: `${name}: type is line, arc, circle, rect or polygon` }
    const layer = typeof s.layer === "string" && s.layer.trim() ? s.layer.trim() : "F.SilkS"
    const kind = shapeLayerInfo(layer)?.kind
    if (!kind || !DRAWABLE.has(kind)) {
      const why = kind === "copper" ? " (copper is drawn with draw_trace or a pour, which keep it clear of other nets)" : layer === "Edge.Cuts" ? " (the board's shape is set_board's outline and add_cutouts)" : ""
      return { error: `${name}: ${layer} is not a layer to draw on here${why}. Layers: ${LAYER_HINT}` }
    }
    const width = typeof s.width === "number" ? s.width : defaultDrawWidth(layer)
    if (!(width >= 0 && width <= 5)) return { error: `${name}: width is the stroke in mm, from 0 to 5` }
    let points: Vec2[]
    if (type === "circle") {
      const { x, y, r } = s
      if (typeof x !== "number" || typeof y !== "number" || typeof r !== "number" || !(r > 0)) return { error: `${name}: a circle takes x, y (its centre) and r (its radius, above 0)` }
      points = [{ x, y }, { x: x + r, y }]
    } else {
      const given = pointsOf(s.points)
      if (!given) return { error: `${name}: points is a list of {x, y} in mm` }
      points = given
    }
    if (points.some((p) => Math.abs(p.x) > 1000 || Math.abs(p.y) > 1000)) return { error: `${name}: a point is over 1000 mm out: coordinates are millimetres` }
    const style = { layer, width }
    if (type === "line") {
      if (points.length < 2) return { error: `${name}: a line takes 2 or more points` }
      for (let k = 1; k < points.length; k++) {
        const seg = buildShape("line", [points[k - 1], points[k]], style)
        if (!seg) return { error: `${name}: points ${k - 1} and ${k} are the same point` }
        shapes.push(seg)
      }
      continue
    }
    const shape = buildShape(type, points, style)
    if (!shape) {
      const need = { arc: "3 points that don't lie on a line", circle: "a radius above 0", rect: "two corners that differ in both x and y", polygon: "3 or more corners that don't lie on a line" }[type]
      return { error: `${name}: a ${type} needs ${need}` }
    }
    shapes.push(s.fill === true && isClosedShape(shape) ? { ...shape, fill: true } : shape)
  }
  return { shapes }
}

/** The board's drawings by id, or the ids it doesn't have. */
function graphicsByIds(project: Project, raw: unknown): { found: BoardGraphic[] } | { error: string } {
  const ids = (Array.isArray(raw) ? raw : []).flatMap((x) => (typeof x === "string" && x.trim() ? [x.trim().replace(/^g:/, "")] : []))
  if (!ids.length) return { error: "Give the drawings' ids (pcb_draw list true lists them)" }
  const byId = new Map((project.graphics ?? []).map((g) => [g.id, g]))
  const missing = ids.filter((id) => !byId.has(id))
  if (missing.length) return { error: `No board drawing ${missing.join(", ")}: pcb_draw list true lists them` }
  const found = [...new Set(ids)].map((id) => byId.get(id)!)
  const locked = found.filter((g) => !DRAWABLE.has(shapeLayerInfo(g.layer)?.kind ?? ""))
  if (locked.length) return { error: `${locked.map((g) => `${g.id} is on ${g.layer}`).join("; ")}: only drawings on the silkscreen, fab and user layers change here` }
  return { found }
}

export const pcbDrawTool: ToolSpec = {
  name: "pcb_draw",
  description:
    "Draw on the board, as the PCB editor's drawing tools do: lines, arcs, circles, rectangles and polygons on the silkscreen (F.SilkS by default, B.SilkS), the fab layers (F.Fab, B.Fab) or a user layer (Dwgs.User, Cmts.User, User.1...): a polarity mark (a cathode band, a filled pin-1 dot), a connector's outline, a box round a group, a logo's lines. Millimetres in the board's frame, y up, as place_parts. Drawings connect nothing: copper is draw_trace's and the pours', the board's shape set_board's. Several shapes in one call; the reply gives each one's id. With ids: remove true deletes those drawings, move_by shifts them, layer, width or fill changes them. list true lists the board's own drawings (id, shape, where, layer), of layer only if given.",
  input_schema: {
    type: "object",
    properties: {
      shapes: { type: "array", items: SHAPE, minItems: 1 },
      ids: { type: "array", items: { type: "string" }, description: "Drawings to change, move or remove, by the ids this tool gives" },
      remove: { type: "boolean" },
      move_by: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"], description: "With ids: mm to shift them by" },
      layer: { type: "string", description: "With shapes: for those that give none. With ids: the layer to move them to. With list: list this layer's only" },
      width: { type: "number", description: "With shapes: for those that give none. With ids: their stroke width in mm" },
      fill: { type: "boolean", description: "With shapes: for those that give none. With ids: fill closed shapes, or not" },
      list: { type: "boolean" },
    },
  },
  run(project, input) {
    const modes = [input.shapes !== undefined, input.ids !== undefined, input.list === true].filter(Boolean).length
    if (modes !== 1) return fail(project, "Give one of shapes (to draw), ids (to change, move or remove drawings) or list true")

    if (input.list === true) {
      const layer = typeof input.layer === "string" && input.layer.trim() ? input.layer.trim() : null
      const all = (project.graphics ?? []).filter((g) => !layer || g.layer === layer)
      if (!all.length) return ok(project, layer ? `The board has no drawings of its own on ${layer}.` : "The board has no drawings of its own (a part's drawings are in its land).", "Listed board drawings")
      const lines = all.slice(0, LIST_CAP).map(describeGraphic)
      if (all.length > LIST_CAP) lines.push(`and ${all.length - LIST_CAP} more: give layer to list one layer's.`)
      return ok(project, `The board's own drawings${layer ? ` on ${layer}` : ""} (${all.length}):\n${lines.join("\n")}`, `Listed ${all.length} board drawing(s)`)
    }

    if (input.ids !== undefined) {
      const picked = graphicsByIds(project, input.ids)
      if ("error" in picked) return fail(project, picked.error)
      const ids = picked.found.map((g) => g.id)
      if (input.remove === true) {
        if (input.move_by !== undefined || input.layer !== undefined || input.width !== undefined || input.fill !== undefined) return fail(project, "remove takes ids alone")
        return ok(removeGraphics(project, ids), `Removed ${ids.length} drawing(s): ${ids.join(", ")}.`, `Removed ${ids.length} board drawing(s)`)
      }
      let next = project
      const done: string[] = []
      if (input.layer !== undefined) {
        const layer = typeof input.layer === "string" ? input.layer.trim() : ""
        if (!DRAWABLE.has(shapeLayerInfo(layer)?.kind ?? "")) return fail(project, `${layer || "That"} is not a layer to draw on here. Layers: ${LAYER_HINT}`)
        next = updateGraphics(next, ids, { layer })
        done.push(`on ${layer}`)
      }
      if (input.width !== undefined) {
        const width = Number(input.width)
        if (!(width >= 0 && width <= 5)) return fail(project, "width is the stroke in mm, from 0 to 5")
        next = updateGraphics(next, ids, { width })
        done.push(`${mm(width)} mm wide`)
      }
      if (typeof input.fill === "boolean") {
        next = updateGraphics(next, ids, { fill: input.fill })
        done.push(input.fill ? "filled where closed" : "not filled")
      }
      if (input.move_by !== undefined) {
        const d = input.move_by as { x?: unknown; y?: unknown }
        if (typeof d.x !== "number" || typeof d.y !== "number" || !Number.isFinite(d.x) || !Number.isFinite(d.y)) return fail(project, "move_by is {x, y} in mm")
        next = moveGraphics(next, ids, d.x, d.y)
        done.push(`moved by (${mm(d.x)}, ${mm(d.y)})`)
      }
      if (!done.length) return fail(project, "With ids, give remove, move_by, layer, width or fill")
      const now = new Map((next.graphics ?? []).map((g) => [g.id, g]))
      return ok(next, `Changed ${ids.length} drawing(s), ${done.join(", ")}:\n${ids.map((id) => describeGraphic(now.get(id)!)).join("\n")}`, `Changed ${ids.length} board drawing(s)`)
    }

    const made = shapesFrom(input.shapes, input)
    if ("error" in made) return fail(project, `Nothing drawn: ${made.error}.`)
    let next = project
    const added: BoardGraphic[] = []
    for (const shape of made.shapes) {
      const r = addGraphic(next, shape)
      next = r.project
      added.push(r.graphic)
    }
    return ok(next, `Drew ${added.length} drawing(s):\n${added.map(describeGraphic).join("\n")}`, `Drew ${added.length} board drawing(s)`)
  },
}
