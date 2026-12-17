import { boxesOverlap, closestPointOnSegment, normalizeAngle, pointInBox, pointSegmentDistance, polylineSegments, round, samePoint, segmentCrossesBox, segmentSegmentDistance, type Box } from "../lib/geometry"
import { uid } from "../lib/id"
import { neckDown, padNeck, routeConnection, type RoutedConnection } from "../model/autoroute"
import { resolvedComponents } from "../model/ruleAreas"
import { besideText, boardObstacles, exitCorridors, lockedBeside, type Obstacle } from "../model/autoplace"
import { boxOnBoard, outlineGeometry } from "../model/outline"
import { mountingHoles } from "../model/board"
import { pinKey } from "../model/connectivity"
import { padGap } from "../model/decoupling"
import { isPhysical, pcbCourtyard, pcbPads, slotEnds, type WorldPad } from "../model/instances"
import { findPart } from "../model/library"
import {
  addNetClass,
  assignNet,
  classIndex,
  classValues,
  classValuesOfClass,
  DEFAULT_CLASS_NAME,
  defaultClassName,
  findClearanceRule,
  removeClearanceRule,
  removeNetClass,
  setClassField,
  setClassLength,
  setClassPatterns,
  setClearanceRule,
  type ClassField,
  type LengthField,
} from "../model/netClasses"
import { hasLengthRule, lengthStatuses, standingWords } from "../model/lengthTargets"
import { DEFAULT_TUNE_SETTINGS, tuneNet } from "../model/lengthTuning"
import { netLengths } from "../model/netLengths"
import { addTrace, addVia, netTraceWidth, resolvePinSpec, updateComponent } from "../model/ops"
import { pourMissNote } from "../model/pourReach"
import { copperCount, copperLayers, viaBetween, viaLayers } from "../model/stack"
import { addBoardText, removeBoardTexts, resetPartTexts, updateBoardTexts, updatePartText, withDesignatorText } from "../model/textOps"
import { isTextLayer, partTextWorld, textLayerKind } from "../model/texts"
import { getDesignators } from "../model/silk"
import { defaultTextStyle } from "../editor/pcb/textEditing"
import { copperOn, removeCopper } from "../model/boardCopper"
import { pruneDangling } from "../model/danglingCopper"
import { holeCentre } from "../model/padDistance"
import { analyzePcb, copperTouches, pointPadDistance, segmentPadDistance, shortOf } from "../model/pcb"
import { areaNames, areasOfPart, nearestInAreas, partInAreas } from "../model/placementAreas"
import { findNearSpot, inflateBox, type NearAnchor } from "../model/placeNear"
import { fillTester, type FillPolygon } from "../model/pour"
import { matchCapability } from "../model/rules"
import type { ClearanceRule, ComponentInstance, CopperLayer, PcbSide, Project, Vec2, Via } from "../model/types"
import { getConnectivity, getPcbAnalysis } from "../store/analysis"
import type { JsonSchema, ToolOutcome } from "./tools"
import { onBoard } from "../model/partFlags"
import { addViaFence, fenceDefaults, fencesInTheWay, planViaFence, removeViaFence, skippedSentence, type FenceAlong, type FenceSides } from "../model/viaFence"

// The copilot's PCB hands: put, turn, flip and lock parts, set a net's trace width, clear copper.
// Kept apart from tools.ts, which wires these in with `...pcbToolSpecs`; this file imports only
// types from it, so the two don't depend on each other at run time.

interface PcbToolSpec {
  name: string
  description: string
  input_schema: JsonSchema & { type: "object" }
  run: (project: Project, input: Record<string, unknown>) => ToolOutcome
}

const ok = (project: Project, result: string, summary: string): ToolOutcome => ({ project, result, summary, isError: false })
const fail = (project: Project, message: string): ToolOutcome => ({ project, result: `Error: ${message}`, summary: message, isError: true })

/** The part with this reference: of the symbols of a part with several units, the one that is on the board. */
const findByRef = (project: Project, ref: unknown) => {
  if (typeof ref !== "string") return undefined
  const same = project.components.filter((c) => c.ref.toLowerCase() === ref.trim().toLowerCase())
  return same.find((c) => !findPart(c.partId)?.unitOf) ?? same[0]
}

const mm = (n: number) => n.toFixed(2)
/** A gap in mm: two decimals, three when it is tiny so a near miss doesn't read as "0.00". */
const gapMm = (n: number) => (n > 0 && n < 0.005 ? n.toFixed(3) : n.toFixed(2))
/** A width as written: 0.8, 1, 0.125. */
const len = (n: number) => String(Number(n.toFixed(3)))
/**
 * A gap short of a clearance: to the decimals that show it short (`shortOf`), and how much is missing. Two decimals printed 0.197 as
 * "comes 0.20 mm from (clearance 0.2)" 12 times in a month, and the median refused gap was 0.168 mm against 0.2 (December 2026).
 */
const shortGap = (gap: number, clearance: number) => {
  const missing = clearance - gap
  let k = 3
  while (k < 6 && !(Number(missing.toFixed(k)) > 0)) k++
  return { gap: shortOf(gap, clearance), missing: missing.toFixed(k) }
}

/** Courtyard to the courtyards around it when a part is put beside a pin (mm). */
const SPACING = 0.25
/**
 * How far from the pin a part is looked for (mm, pad centre from pad centre): close first, then out to FAR_REACH, short of
 * the gap asked and saying so. Only 6 mm left a 6.3 mm capacitor beside a TO-220 with nowhere to go, and agents with
 * "no clear spot" and nothing to act on (November 2026).
 */
const NEAR_REACH = 6
const FAR_REACH = 15
const DEFAULT_MAX_GAP = 1

// ---------- Copper that a move leaves behind ----------

/**
 * Unlocked routed copper, whatever net, that touches or crowds one of these parts' pads where they now
 * stand: a trace or via of another net, or any via sitting in a pad. Copper the move leaves behind
 * that would short or break clearance, and no longer reaches the pads it was routed to anyway.
 */
function conflictingCopper(before: Project, now: Project, refs: string[]) {
  const sch = getConnectivity(now)
  const analysis = getPcbAnalysis(before)
  // two nets keep the larger of their classes' clearances (a board with no classes: the rules' one), or a clearance rule's for them or the pad's part
  const classes = classIndex(now.rules)
  const netNames = new Map(sch.nets.map((n) => [n.id, n.name]))
  const clearanceBetween = (a: string | null, b: string | null, part: string) => classes.pair(a ? (netNames.get(a) ?? null) : null, b ? (netNames.get(b) ?? null) : null, null, part)
  const parts = now.components.filter((c) => refs.includes(c.ref) && c.pcb.placed)
  const pads = parts.flatMap((c) => pcbPads(c).map((pad) => ({ pad, net: pad.pin ? sch.pinNet.get(pinKey(c.id, pad.pin)) ?? null : null })))
  const traces = new Set<string>()
  const vias = new Set<string>()
  const stitching = new Set<string>()
  for (const t of now.traces) {
    if (t.locked) continue
    const net = analysis.traceNet.get(t.id) ?? null
    for (const { pad, net: padNet } of pads) {
      if (!pad.layers.includes(t.layer) || (net !== null && net === padNet)) continue
      const clearance = clearanceBetween(net, padNet, pad.componentId)
      if (t.points.slice(1).some((p, i) => segmentPadDistance(t.points[i], p, pad) - t.width / 2 < clearance - 1e-6)) traces.add(t.id)
    }
  }
  // A pour's stitching via (one with a net of its own) counts too, apart: skipped, a part moved over the grid stood its pads on the
  // vias, and run_checks found vias inside pads and a tenth of a millimetre from other nets' pins.
  for (const v of now.vias) {
    if (v.locked) continue
    const net = analysis.viaNet.get(v.id) ?? null
    for (const { pad, net: padNet } of pads) {
      const d = pointPadDistance(v, pad) - v.diameter / 2
      const clearance = clearanceBetween(net, padNet, pad.componentId)
      if (d < -1e-6 || (d < clearance - 1e-6 && (net === null || net !== padNet))) (v.net ? stitching : vias).add(v.id)
    }
  }
  return { traces, vias, stitching }
}

/** Errors the checks report that these kinds add up to, as text, with how many of each. */
function errorCounts(project: Project, kinds: readonly string[]) {
  const counts = new Map<string, number>()
  for (const v of getPcbAnalysis(project).violations) {
    if (v.severity !== "error" || !kinds.includes(v.kind)) continue
    const key = `${v.kind}|${v.message}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}
/** Messages of the errors in `after` beyond those in `before`. */
function newErrors(before: Map<string, number>, after: Map<string, number>) {
  const out: string[] = []
  for (const [key, n] of after) if (n > (before.get(key) ?? 0)) out.push(key.slice(key.indexOf("|") + 1))
  return out
}

// ---------- place_parts ----------

const DIRECTIONS = ["left", "right", "above", "below"] as const
type Direction = (typeof DIRECTIONS)[number]

interface PlacementItem {
  ref: string
  x?: number
  y?: number
  dx?: number
  dy?: number
  near?: string
  pin?: string
  direction?: Direction
  max_gap_mm?: number
  rotation?: number
  side?: PcbSide
  lock?: boolean
}

/** Check kinds a move must not make worse. */
const CHECKED = ["short", "clearance", "via-in-pad"] as const

const pinName = (c: ComponentInstance, pin: string) => {
  const n = findPart(c.partId)?.pins.find((p) => p.number === pin)?.name
  return `${c.ref}.${n && n !== pin ? n : pin}`
}

const boardBox = (p: Project): Box => ({
  minX: p.board.x - p.board.width / 2,
  maxX: p.board.x + p.board.width / 2,
  minY: p.board.y - p.board.height / 2,
  maxY: p.board.y + p.board.height / 2,
})

/**
 * Problems a part standing where it is has: sticking out, or on a mounting hole. Over another part is the overlap check's to say,
 * once every part has moved (`Checks now report`), by the turned courtyard: the box around a part at 72 degrees overlapped
 * neighbours the part did not, and the call said so where Checks did not.
 */
function standingProblems(project: Project, c: ComponentInstance): string[] {
  const box = pcbCourtyard(c)
  if (!box) return []
  const out: string[] = []
  const board = boardBox(project)
  const shape = outlineGeometry(project.board)
  if (box.minX < board.minX || box.maxX > board.maxX || box.minY < board.minY || box.maxY > board.maxY || (shape && !boxOnBoard(shape, box))) out.push("sticks out of the board outline")
  for (const h of mountingHoles(project.board)) {
    const r = h.diameter / 2
    if (boxesOverlap(box, { minX: h.x - r, maxX: h.x + r, minY: h.y - r, maxY: h.y + r })) out.push("covers a mounting hole")
  }
  return out
}

/** Whether the overlap check has the part over another, as Checks reports it (by the turned courtyard). */
const overlapsAnother = (project: Project, c: ComponentInstance) =>
  getPcbAnalysis(project).violations.some((v) => v.kind === "overlap" && !!v.items?.includes(`c:${c.id}`))

const sideIsBlocked = (o: ComponentInstance, side: PcbSide) => o.pcb.side === side || pcbPads(o).some((p) => p.layers.length > 1)

/**
 * The nearest place for a part, as it is turned and on its side, where its courtyard is clear of the others' (by SPACING), of holes and
 * keepouts and inside the board: rings of 0.25 mm out to FAR_REACH from where it is. Routed copper doesn't count: a move leaves it behind.
 */
function nearestClear(project: Project, c: ComponentInstance): Vec2 | null {
  const box = pcbCourtyard(c)
  if (!box) return null
  const blocked = [
    ...resolvedComponents(project)
      .filter((o) => o.id !== c.id && o.pcb.placed && onBoard(o) && sideIsBlocked(o, c.pcb.side))
      .flatMap((o) => {
        const b = pcbCourtyard(o)
        return b ? [inflateBox(b, SPACING)] : []
      }),
    ...boardObstacles({ ...project, traces: [], vias: [] }),
  ]
  const edge = Math.max(project.rules.edgeClearance, 0.3)
  const board = boardBox(project)
  const step = 0.25
  for (let r = 0; r <= FAR_REACH / step; r++) {
    const ring: Vec2[] = []
    for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) if (Math.max(Math.abs(i), Math.abs(j)) === r) ring.push({ x: i * step, y: j * step })
    ring.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
    for (const d of ring) {
      const at = { minX: box.minX + d.x, maxX: box.maxX + d.x, minY: box.minY + d.y, maxY: box.maxY + d.y }
      if (at.minX < board.minX + edge || at.maxX > board.maxX - edge || at.minY < board.minY + edge || at.maxY > board.maxY - edge) continue
      if (blocked.some((b) => overlapsStrictly(at, b))) continue
      return { x: round(c.pcb.x + d.x, 2), y: round(c.pcb.y + d.y, 2) }
    }
  }
  return null
}

const placePartsTool: PcbToolSpec = {
  name: "place_parts",
  description: `Move, turn, flip and lock parts on the PCB, one or many in one call (one undo step). It changes the PCB only; update_component's x and y move the schematic. Board coordinates are millimetres with y up; get_design gives each part's PCB position and the board's centre.

Per part, give one of:
- near: a pin like "U1.VIN" (or a part, "U1") to put it beside. It lands in the nearest clear spot, turned whichever way keeps its pin closest, on that part's side, clear of courtyards, holes and fine-pitch pin exits. Its other pins that share a net with pads of that part (a capacitor's ground pin and the chip's ground pin) are kept close too. pin names which of this part's pins should touch it; max_gap_mm (default 1) is the pad-to-pad gap you want, direction (left, right, above, below) which side of the pin to prefer. It looks up to 15 mm out; a spot short of max_gap_mm is reported with what stands closer, or with the gap as close as the two parts' courtyards allow.
- x and y: absolute position of the part's origin. No clearance search; problems are reported.
- dx and dy: move by that much from where it is.
- or none of those, with rotation (degrees counter-clockwise, any angle), side (top, bottom) or lock alone.

lock: true keeps a part where it is when layout_pcb relayout_all or the user's Re-pack lays out the other parts: lock the parts whose place you or the user chose (a connector on an edge, a chip, a power stage) before either. false releases it. A lock binds automatic layout only: this tool and the user's hand still move a locked part, and it stays locked. A part a placement area holds is kept inside it (moved to the nearest spot, and said). List parts others are placed near first: each entry sees the ones before it. Existing traces are kept as they are, like dragging a part in the editor, and the result says how many ended on the old pad positions; clear_traces: true removes those unlocked ones, and route_pcb routes them again. The result gives where each part landed and the pad gap to the pin it was put beside.`,
  input_schema: {
    type: "object",
    properties: {
      placements: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          properties: {
            ref: { type: "string", description: "Designator of the part to move, e.g. \"C1\"" },
            near: { type: "string", description: "Pin to put the part beside, \"U1.VIN\" or \"U1.8\"; a bare ref puts it beside that part" },
            pin: { type: "string", description: "Which pin of this part should touch near; defaults to the pin on the same net" },
            direction: { type: "string", enum: [...DIRECTIONS], description: "Which side of near to prefer" },
            max_gap_mm: { type: "number", description: "Pad-to-pad gap wanted, default 1" },
            x: { type: "number", description: "Absolute board X in mm" },
            y: { type: "number", description: "Absolute board Y in mm, up is positive" },
            dx: { type: "number", description: "Move right by this many mm" },
            dy: { type: "number", description: "Move up by this many mm" },
            rotation: { type: "number", description: "Degrees counter-clockwise, any angle" },
            side: { type: "string", enum: ["top", "bottom"] },
            lock: { type: "boolean", description: "true keeps the part where it is through layout_pcb relayout_all and Re-pack, false releases it" },
          },
          required: ["ref"],
        },
      },
      clear_traces: { type: "boolean", description: "Also remove the unlocked traces and vias that touched the moved parts' old pads" },
    },
    required: ["placements"],
  },
  run: (project, input) => {
    const items = (input.placements as PlacementItem[]).map((it) => (typeof it.rotation === "number" && Number.isFinite(it.rotation) ? { ...it, rotation: normalizeAngle(it.rotation) } : it))
    const clearTraces = input.clear_traces === true
    let next = project
    const lines: string[] = []
    const refused: string[] = []
    const moved: string[] = []
    /** Parts this call put where the input said (x, y or dx, dy), by id: the ones a clear spot is offered for when they land on another. */
    const byHand = new Set<string>()
    /** Parts this call moved that are not locked, which a relayout would move again. */
    const unlocked: string[] = []
    /** Parts this call placed or locked that are locked, by id: what a part beside one of them would leave behind in a relayout. */
    const lockedHere = new Set<string>()
    const stale = { lockedTraces: 0, lockedVias: 0 }
    const staleTraces = new Set<string>()
    const staleVias = new Set<string>()
    const removedTraces = new Set<string>()
    const removedVias = new Set<string>()

    for (const item of items) {
      const c = findByRef(next, item.ref)
      const part = c && findPart(c.partId)
      if (!c || !part) {
        refused.push(`${String(item.ref)}: no such component`)
        continue
      }
      if (item.rotation !== undefined && (typeof item.rotation !== "number" || !Number.isFinite(item.rotation))) {
        refused.push(`${c.ref}: rotation must be a number of degrees, counter-clockwise (got ${String(item.rotation)})`)
        continue
      }
      if (!isPhysical(part) || !c.footprint) {
        refused.push(`${c.ref}: has no footprint, so it is not on the PCB`)
        continue
      }
      if (!onBoard(resolvedComponents(next).find((x) => x.id === c.id) ?? c)) {
        refused.push(`${c.ref} is not on the board (on_board false)`)
        continue
      }
      const modes = [item.near !== undefined, item.x !== undefined || item.y !== undefined, item.dx !== undefined || item.dy !== undefined].filter(Boolean).length
      if (modes > 1) {
        refused.push(`${c.ref}: give one of near, x and y, or dx and dy`)
        continue
      }
      // A lock keeps a part out of automatic layout only: a move asked for here moves it, and it stays locked unless the entry says lock: false.
      const wantsMove = modes > 0 || (item.rotation !== undefined && item.rotation !== c.pcb.rot) || (item.side !== undefined && item.side !== c.pcb.side)
      if (!wantsMove && item.lock === undefined) {
        refused.push(`${c.ref}: nothing to change; give near, x and y, dx and dy, rotation, side or lock`)
        continue
      }
      if (!c.pcb.placed && item.near === undefined && !(item.x !== undefined && item.y !== undefined)) {
        refused.push(`${c.ref}: is not on the PCB yet; give near, or both x and y, or run layout_pcb first`)
        continue
      }

      // Copper as it stands now, before this part moves.
      const attached = copperOn(next, [c])
      let pos = { x: c.pcb.x, y: c.pcb.y, rot: c.pcb.rot, side: c.pcb.side }
      const notes: string[] = []

      if (item.near !== undefined) {
        const found = placeNear(next, c, item, attached)
        if ("error" in found) {
          refused.push(`${c.ref}: ${found.error}`)
          continue
        }
        pos = found.pos
        notes.push(...found.notes)
      } else if (item.x !== undefined || item.y !== undefined) {
        pos = { ...pos, x: item.x ?? c.pcb.x, y: item.y ?? c.pcb.y, rot: item.rotation ?? c.pcb.rot, side: item.side ?? c.pcb.side }
        byHand.add(c.id)
      } else if (item.dx !== undefined || item.dy !== undefined) {
        pos = { ...pos, x: c.pcb.x + (item.dx ?? 0), y: c.pcb.y + (item.dy ?? 0), rot: item.rotation ?? c.pcb.rot, side: item.side ?? c.pcb.side }
        byHand.add(c.id)
      } else {
        pos = { ...pos, rot: item.rotation ?? c.pcb.rot, side: item.side ?? c.pcb.side }
      }

      // X20: a part a placement area holds stays inside it: a spot outside is moved to the nearest one inside, and said; one that cannot fit is refused.
      const moves = pos.x !== c.pcb.x || pos.y !== c.pcb.y || pos.rot !== c.pcb.rot || pos.side !== c.pcb.side
      const held = moves ? areasOfPart(next, c, undefined, pos.side) : []
      if (held.length && !partInAreas(c, held, pos)) {
        const fit = nearestInAreas(c, held, pos)
        if (!fit) {
          refused.push(`${c.ref}: it does not fit inside ${areaNames(held)}; make the area bigger (set_pour with its id)`)
          continue
        }
        notes.push(`kept inside ${areaNames(held)}: (${mm(pos.x)}, ${mm(pos.y)}) is outside it, so it is at (${mm(fit.x)}, ${mm(fit.y)})`)
        pos = { ...pos, x: fit.x, y: fit.y }
      }

      const lock = item.lock === undefined ? c.pcb.locked : item.lock || undefined
      next = updateComponent(next, c.id, { pcb: { x: round(pos.x, 2), y: round(pos.y, 2), rot: pos.rot, side: pos.side, placed: true, locked: lock } })
      const now = next.components.find((x) => x.id === c.id)!
      moved.push(c.ref)
      if (wantsMove && !lock) unlocked.push(c.ref)
      if (lock) lockedHere.add(c.id)

      const movedAway = pos.x !== c.pcb.x || pos.y !== c.pcb.y || pos.rot !== c.pcb.rot || pos.side !== c.pcb.side || !c.pcb.placed
      if (movedAway) {
        const free = attached.traces.filter((t) => !t.locked)
        const freeVias = attached.vias.filter((v) => !v.locked)
        if (clearTraces) {
          free.forEach((t) => removedTraces.add(t.id))
          freeVias.forEach((v) => removedVias.add(v.id))
        } else {
          free.forEach((t) => staleTraces.add(t.id))
          freeVias.forEach((v) => staleVias.add(v.id))
        }
        stale.lockedTraces += attached.traces.length - free.length
        stale.lockedVias += attached.vias.length - freeVias.length
      }
      notes.push(...standingProblems(next, now))
      const where = `(${mm(now.pcb.x)}, ${mm(now.pcb.y)}) rot ${now.pcb.rot} ${now.pcb.side}`
      lines.push(`${c.ref}: ${where}${lock ? ", locked" : ""}${notes.length ? `; ${notes.join("; ")}` : ""}`)
    }

    if (!moved.length) return fail(project, `Nothing was changed. ${refused.join(" ")}`)
    if (clearTraces && (removedTraces.size || removedVias.size)) next = removeCopper(next, removedTraces, removedVias)
    // Unlocked copper the move left standing where a moved pad now is would short or crowd it, and
    // no longer reaches the pads it was routed to: remove it instead of leaving a short.
    const bad = conflictingCopper(project, next, moved)
    // The stitching vias the moved pads now stand on go too; their net is said, so the grid can be laid again around the parts.
    const stitchNets = [...new Set(project.vias.filter((v) => bad.stitching.has(v.id)).map((v) => v.net!))]
    if (bad.traces.size || bad.vias.size || bad.stitching.size) next = removeCopper(next, bad.traces, new Set([...bad.vias, ...bad.stitching]))
    const gone = (ids: Set<string>, now: { id: string }[]) => [...ids].filter((id) => now.some((x) => x.id === id)).length
    const staleLeft = { traces: gone(staleTraces, next.traces), vias: gone(staleVias, next.vias) }
    const tail: string[] = []
    const conflictTraces = [...bad.traces].filter((id) => !removedTraces.has(id)).length
    const conflictVias = [...bad.vias].filter((id) => !removedVias.has(id)).length
    // One summary of the unlocked copper: what the move removed, and what it left that no longer reaches its pad.
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
    const copperText = (traces: number, vias: number) => [traces ? plural(traces, "trace") : "", vias ? plural(vias, "via") : ""].filter(Boolean).join(" and ")
    const removed = { traces: removedTraces.size + conflictTraces, vias: removedVias.size + conflictVias }
    const left = clearTraces ? { traces: 0, vias: 0 } : staleLeft
    const summary: string[] = []
    if (removed.traces || removed.vias) summary.push(`removed ${copperText(removed.traces, removed.vias)} that touched the old pads or would have shorted`)
    if (left.traces || left.vias) summary.push(`left ${copperText(left.traces, left.vias)} that no longer ${left.traces + left.vias === 1 ? "reaches its" : "reach their"} pad (run route_pcb or clear_traces)`)
    if (summary.length) tail.push(`${summary.join("; ").replace(/^./, (ch) => ch.toUpperCase())}.`)
    if (bad.stitching.size) {
      tail.push(
        `Removed ${plural(bad.stitching.size, "stitching via")} of ${stitchNets.join(", ")} that the moved pads stood on or crowded; set_pour with stitch true lays ${stitchNets.length === 1 ? "that net's" : "each net's"} grid again around the parts.`,
      )
    }
    if (stale.lockedTraces || stale.lockedVias) {
      tail.push(`${stale.lockedTraces} locked trace(s) and ${stale.lockedVias} locked via(s) touched the old pads and stay; they no longer reach the moved parts.`)
    }
    // Whatever the move leaves wrong is reported with its numbers; a short is refused, since nothing may leave one silently.
    const fresh = newErrors(errorCounts(project, CHECKED), errorCounts(next, CHECKED))
    // A short that copper makes goes away with the copper; one that stays is two pads on each other, which the
    // overlap check below reports. Only the first is refused.
    const bare = errorCounts({ ...next, traces: [], vias: [] }, CHECKED)
    const shorts = fresh.filter((m) => m.startsWith("Short") && !bare.has(`short|${m}`))
    if (shorts.length) {
      return fail(
        project,
        `Nothing was changed: the move would leave ${shorts.slice(0, 4).join("; ")}, from locked copper or the pads themselves. clear_routing that copper (include_locked for locked copper), pick another spot, or use another rotation. ${refused.length ? `Not changed: ${refused.join("; ")}` : ""}`.trim(),
      )
    }
    const after = getPcbAnalysis(next).violations.filter(
      (v) => (v.kind === "overlap" || v.kind === "outside-board") && moved.some((r) => v.message.split(" ").includes(r)),
    )
    const reported = [...new Set([...fresh, ...after.map((v) => v.message)])]
    if (reported.length) tail.push(`Checks now report: ${reported.slice(0, 6).join("; ")}.`)
    // Half of the moves by coordinates in Sakura's chats left a part over another or off the board (759 of 1,506, November 2026), and the
    // model then guessed again: where the nearest clear spot is, as update_component says on the schematic.
    const spots = next.components
      .filter((c) => byHand.has(c.id) && (overlapsAnother(next, c) || standingProblems(next, c).length))
      .slice(0, 6)
      .flatMap((c) => {
        const at = nearestClear(next, c)
        return at ? [`${c.ref} (${mm(at.x)}, ${mm(at.y)})`] : []
      })
    if (spots.length) tail.push(`Nearest clear spot at the same rotation and side: ${spots.join(", ")}.`)
    // A model that placed parts by hand and then re-laid out the board lost them all: say, where it is decided, what a relayout would move.
    if (unlocked.length) {
      const list = unlocked.length > 8 ? `${unlocked.slice(0, 8).join(", ")} and ${unlocked.length - 8} more` : unlocked.join(", ")
      tail.push(`Not locked: ${list}; layout_pcb relayout_all and Re-pack would move ${unlocked.length === 1 ? "it" : "them"}. lock: true keeps the ones whose place matters.`)
    }
    // A part locked at another part's pin stays when a relayout moves that part away from it: models locked a regulator's capacitors and
    // not the regulator, and the relayout left one 16 mm from its pin. Say so while it is being decided.
    const beside = lockedHere.size ? lockedBeside(next, lockedHere) : []
    if (beside.length) {
      const hosts = [...new Set(beside.map((b) => b.beside))]
      const them = hosts.length === 1 ? hosts[0] : "them"
      tail.push(`${besideText(beside)}: layout_pcb relayout_all and Re-pack would move ${them} away. Lock ${them} too (lock: true) to keep them together.`)
    }
    const refusedText = refused.length ? `\nNot changed: ${refused.join("; ")}` : ""
    return ok(next, `${lines.join("\n")}${tail.length ? `\n${tail.join(" ")}` : ""}${refusedText}`, `Placed ${moved.join(", ")} on the PCB${refused.length ? ` (${refused.length} refused)` : ""}`)
  },
}

/** A box `place_parts near` keeps out of, with what it is, and the part it belongs to when it is one's. */
type Blocker = Obstacle & { of?: string }

const overlapsStrictly = (a: Box, b: Box) => a.minX < b.maxX - 1e-9 && a.maxX > b.minX + 1e-9 && a.minY < b.maxY - 1e-9 && a.maxY > b.minY + 1e-9
const inside = (a: Box, keepIn: Box | null) => !keepIn || (a.minX >= keepIn.minX - 1e-9 && a.maxX <= keepIn.maxX + 1e-9 && a.minY >= keepIn.minY - 1e-9 && a.maxY <= keepIn.maxY + 1e-9)

/** "R5, C3, a trace and the board edge" */
const inWords = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0])

/** Resolve "U1.VIN" or "U1" to a placed part and the pads on it that count. */
function placeNear(
  project: Project,
  c: ComponentInstance,
  item: PlacementItem,
  attached: ReturnType<typeof copperOn>,
): { pos: { x: number; y: number; rot: number; side: PcbSide }; notes: string[] } | { error: string } {
  const spec = String(item.near).trim()
  const dot = spec.indexOf(".")
  const target = findByRef(project, dot < 0 ? spec : spec.slice(0, dot))
  if (!target) return { error: `near "${spec}": no component ${dot < 0 ? spec : spec.slice(0, dot)}` }
  if (target.id === c.id) return { error: "can't be put beside itself" }
  const targetPart = findPart(target.partId)
  if (!isPhysical(targetPart) || !target.pcb.placed) return { error: `${target.ref} is not on the PCB yet, so there is nothing to be beside; run layout_pcb or place it first` }
  const sch = getConnectivity(project)
  const netOf = (id: string, pin: string) => sch.pinNet.get(pinKey(id, pin))
  let targetPin: string | null = null
  if (dot >= 0) {
    const ref = resolvePinSpec(project, spec)
    if (!ref || ref.componentId !== target.id) {
      return { error: `near "${spec}": ${target.ref} ${targetPart!.pins.length ? `has pins ${targetPart!.pins.map((p) => (p.name === p.number ? p.number : `${p.number}/${p.name}`)).join(", ")}` : "has no pins"}` }
    }
    targetPin = ref.pin
  }
  const part = findPart(c.partId)!
  const targetPads = pcbPads(target).filter((p) => p.pin !== null)
  const primaryPads = targetPin ? targetPads.filter((p) => p.pin === targetPin) : targetPads
  if (!primaryPads.length) return { error: `${target.ref} has no pad for ${spec}` }

  // The pin of this part that should touch: named, else the one on the same net, else the first.
  let ownPin: string | undefined
  if (item.pin !== undefined) {
    const ref = resolvePinSpec(project, `${c.ref}.${item.pin}`)
    if (!ref) return { error: `pin "${item.pin}": ${c.ref} ${part.pins.length ? `has pins ${part.pins.map((p) => (p.name === p.number ? p.number : `${p.number}/${p.name}`)).join(", ")}` : "has no pins"}` }
    ownPin = ref.pin
  } else {
    const wanted = new Set(primaryPads.map((p) => (p.pin ? netOf(target.id, p.pin) : undefined)).filter((n): n is string => !!n))
    ownPin = part.pins.find((p) => {
      const n = netOf(c.id, p.number)
      return !!n && wanted.has(n)
    })?.number
    ownPin ??= part.pins[0]?.number
  }
  if (!ownPin) return { error: "has no pins" }

  const anchors: NearAnchor[] = [{ pin: ownPin, targets: primaryPads, weight: 1 }]
  // Its other pins on nets the target has pads on stay close too.
  for (const p of part.pins) {
    if (p.number === ownPin) continue
    const net = netOf(c.id, p.number)
    if (!net || net === netOf(c.id, ownPin)) continue
    const same = targetPads.filter((t) => t.pin && netOf(target.id, t.pin) === net)
    if (same.length) anchors.push({ pin: p.number, targets: same, weight: 0.5 })
  }

  const side: PcbSide = item.side ?? target.pcb.side
  // Courtyards that stand where this part would, on its side or through the board, and copper that stays.
  const dropped = new Set(attached.traces.map((t) => t.id))
  const droppedVias = new Set(attached.vias.map((v) => v.id))
  const obstacles = boardObstacles({
    ...project,
    traces: project.traces.filter((t) => !dropped.has(t.id) || t.locked),
    vias: project.vias.filter((v) => !droppedVias.has(v.id) || v.locked),
  })
  // Each blocker says what it is, so a spot short of the gap asked can name what is in the way; `of` marks the pin's own part.
  const others: Blocker[] = resolvedComponents(project)
    .filter((o) => o.id !== c.id && o.pcb.placed && onBoard(o) && sideIsBlocked(o, side))
    .flatMap((o) => {
      const b = pcbCourtyard(o)
      return b ? [{ ...inflateBox(b, SPACING), what: o.ref, of: o.id }] : []
    })
  const exempt = new Set(anchors.map((a) => netOf(c.id, a.pin)).filter((n): n is string => !!n))
  const corridors: Blocker[] = exitCorridors(target, (pin) => netOf(target.id, pin), exempt).map((b) => ({ ...b, of: target.id }))
  const edge = Math.max(project.rules.edgeClearance, 0.3)
  const board = boardBox(project)
  const keepIn = { minX: board.minX + edge, maxX: board.maxX - edge, minY: board.minY + edge, maxY: board.maxY - edge }
  const centre = { x: primaryPads.reduce((s, p) => s + p.x, 0) / primaryPads.length, y: primaryPads.reduce((s, p) => s + p.y, 0) / primaryPads.length }
  const direction = item.direction
  const penalty = direction
    ? (at: { x: number; y: number }) => {
        const wrong =
          (direction === "left" && at.x > centre.x) || (direction === "right" && at.x < centre.x) || (direction === "above" && at.y < centre.y) || (direction === "below" && at.y > centre.y)
        return wrong ? 3 : 0
      }
    : undefined

  const blocked: Blocker[] = [...others, ...corridors, ...obstacles]
  const search = { side, rotations: item.rotation === undefined ? undefined : [item.rotation], keepIn, penalty }
  // Close first; when nothing is clear that close, the nearest clear spot farther out, said to be short of the gap asked.
  const spot = findNearSpot(c, anchors, { ...search, blocked, reach: NEAR_REACH }) ?? findNearSpot(c, anchors, { ...search, blocked, reach: FAR_REACH })
  // Where it would go with only the pin's own part in the way (its courtyard and the room its pins need to leave), and
  // what stands there: what to move to get closer, or nothing, when the two parts' courtyards are what keep them apart.
  const inTheWay = () => {
    const own = blocked.filter((b) => b.of === target.id)
    const limit = findNearSpot(c, anchors, { ...search, keepIn: null, blocked: own, reach: FAR_REACH })
    if (!limit) return null
    const names = [...new Set(blocked.filter((b) => b.of !== target.id && overlapsStrictly(limit.box, b)).map((b) => b.what))]
    if (!names.includes("the board edge") && !inside(limit.box, keepIn)) names.push("the board edge")
    return { gap: limit.gaps[0], names }
  }
  const moveThem = (names: string[]) => {
    const parts = names.filter((n) => !/^(a|the) /.test(n))
    const ways = [
      parts.length ? `move ${parts.length === 1 ? parts[0] : "those parts"} (place_parts)` : "",
      names.some((n) => n === "a trace" || n === "a via") ? "take up that copper (clear_routing)" : "",
    ].filter(Boolean)
    return `${ways.length ? `${ways.join(" or ")}, or ` : ""}try the other side${names.includes("the board edge") ? "; a bigger board only if its size is yours to choose or the user has said it may change" : ""}`
  }
  if (!spot) {
    const w = inTheWay()
    return {
      error: w?.names.length
        ? `no clear spot within ${FAR_REACH} mm of ${spec}: at ${gapMm(w.gap)} mm it would stand on ${inWords(w.names)}. To get it there, ${moveThem(w.names)}`
        : `no clear spot within ${FAR_REACH} mm of ${spec}: the courtyards, holes, copper and pin exits around it are in the way. Move something aside first or try the other side; a bigger board only if its size is yours to choose or the user has said it may change`,
    }
  }

  let placed: ComponentInstance = { ...c, pcb: { ...c.pcb, x: spot.x, y: spot.y, rot: spot.rot, side: spot.side, placed: true } }
  const notes: string[] = []
  const gapsOf = (part: ComponentInstance, a: NearAnchor) => {
    let best: { gap: number; pad: WorldPad } | null = null
    for (const p of pcbPads(part).filter((x) => x.pin === a.pin)) for (const t of a.targets as WorldPad[]) if (!best || padGap(p, t) < best.gap) best = { gap: padGap(p, t), pad: t }
    return best
  }
  const cost = (part: ComponentInstance) => anchors.reduce((sum, a) => sum + a.weight * (gapsOf(part, a)?.gap ?? Infinity), 0)
  // Already as close as the search can get, and standing clear: stay put rather than shuffle to a worse spot
  // (copper that stays can make the search's best spot worse than where the part already is). A part over
  // another is not clear, however close it is: on the pin's own pad it is as close as can be.
  if (
    c.pcb.placed &&
    c.pcb.side === side &&
    !direction &&
    (item.rotation === undefined || item.rotation === c.pcb.rot) &&
    cost(c) <= cost(placed) + 1e-6 &&
    !standingProblems(project, c).length &&
    !overlapsAnother(project, c)
  ) {
    placed = c
  }
  const gapTo = (a: NearAnchor) => gapsOf(placed, a)
  const pieces = anchors.flatMap((a) => {
    const g = gapTo(a)
    return g ? [`${gapMm(g.gap)} mm from ${pinName(target, g.pad.pin!)} (${pinName(placed, a.pin)})`] : []
  })
  notes.push(pieces.join(", "))
  if (placed === c) notes.push("already as close as it can get, so it stays")
  const wanted = item.max_gap_mm ?? DEFAULT_MAX_GAP
  const first = gapTo(anchors[0])
  if (first && first.gap > wanted + 1e-6) {
    const w = inTheWay()
    const short = `NOT within the ${len(wanted)} mm asked`
    if (w && w.gap > wanted + 1e-6 && w.gap >= first.gap - 0.05) {
      // Agents asked again and again for 1 mm between a TO-220's pin and a 6.3 mm capacitor's, which their courtyards never allow.
      notes.push(`${short}: ${gapMm(first.gap)} mm is as close as ${c.ref} gets to ${spec} beside ${target.ref} (its courtyard and the room its pins need to leave), so no move gets it closer`)
    } else if (w?.names.length) {
      notes.push(`${short}; the closest clear spot is ${gapMm(first.gap)} mm away. At ${gapMm(Math.max(w.gap, 0))} mm it would stand on ${inWords(w.names)}: ${moveThem(w.names)}`)
    } else {
      notes.push(`${short}; the closest clear spot is ${gapMm(first.gap)} mm away, so move what is in the way or pick another side`)
    }
  }
  return { pos: { x: placed.pcb.x, y: placed.pcb.y, rot: placed.pcb.rot, side: placed.pcb.side }, notes }
}

// ---------- set_net_width ----------

const MAX_WIDTH = 10

const setNetWidthTool: PcbToolSpec = {
  name: "set_net_width",
  description:
    "Set the trace width of nets, in millimetres: the Inspector's net list does the same. Use it for supply and power-stage nets (VIN, SW, VOUT, GND) before route_pcb; the autorouter and hand routing use it for new traces on that net. A pad narrower than the width is left by a short neck as wide as the pad; a connection with no room for the width at all goes in narrower, and route_pcb says which. Widths below the design rules' minimum trace width are refused. Existing traces keep their width: clear_routing the net, then route_pcb. widths maps net names to widths; reset lists nets to return to the default width.",
  input_schema: {
    type: "object",
    properties: {
      widths: { type: "object", description: "Net name to trace width in mm, e.g. {\"VIN\": 0.8, \"SW\": 1}", additionalProperties: { type: "number" } },
      reset: { type: "array", items: { type: "string" }, description: "Nets that go back to the default trace width" },
    },
  },
  run: (project, input) => {
    const widths = (input.widths ?? {}) as Record<string, number>
    const reset = (input.reset ?? []) as string[]
    if (!Object.keys(widths).length && !reset.length) return fail(project, "Give widths (net name to mm) or reset (net names)")
    const conn = getConnectivity(project)
    const named = conn.nets.filter((n) => n.pins.length > 0)
    const find = (name: string) => named.find((n) => n.name === name)
    const hint = (name: string) => {
      const near = named.filter((n) => n.name.toLowerCase() === name.toLowerCase() || n.name.toLowerCase().includes(name.toLowerCase())).slice(0, 3)
      return near.length ? ` Did you mean ${near.map((n) => n.name).join(", ")}?` : ` Nets: ${named.filter((n) => n.named).map((n) => n.name).slice(0, 12).join(", ") || "none named yet"}.`
    }
    const rules = project.rules
    const cap = matchCapability(rules)
    const problems: string[] = []
    for (const [name, w] of Object.entries(widths)) {
      if (!find(name)) problems.push(`no net named ${name}.${hint(name)}`)
      else if (!(w >= rules.minTraceWidth - 1e-9)) {
        problems.push(
          `${name}: ${w} mm is below the ${len(rules.minTraceWidth)} mm minimum trace width of the design rules (${cap ? `${cap.name} class` : "custom rules"}). Use ${len(rules.minTraceWidth)} mm or more, or change the fab class with set_design_rules`,
        )
      } else if (w > MAX_WIDTH) problems.push(`${name}: ${w} mm is wider than ${MAX_WIDTH} mm`)
    }
    for (const name of reset) if (!find(name) && rules.netWidths?.[name] === undefined) problems.push(`no net named ${name}.${hint(name)}`)
    if (problems.length) return fail(project, `Nothing was changed. ${problems.join(" ")}`)

    const netWidths = { ...rules.netWidths }
    const lines: string[] = []
    const analysis = getPcbAnalysis(project)
    const widthOf = (net: string) => netTraceWidth(rules, net)
    for (const [name, w] of Object.entries(widths)) {
      const width = round(w, 4)
      const before = widthOf(name)
      netWidths[name] = width
      const id = find(name)!.id
      const traces = project.traces.filter((t) => analysis.traceNet.get(t.id) === id && Math.abs(t.width - width) > 1e-6)
      const pads = project.components
        .flatMap((c) => (c.pcb.placed ? pcbPads(c) : []))
        .filter((p) => p.pin && !p.holeDiameter && conn.pinNet.get(pinKey(p.componentId, p.pin)) === id)
      const narrow = pads.filter((p) => Math.min(p.width, p.height) < width - 1e-6)
      const notes: string[] = []
      if (narrow.length) notes.push(`${narrow.length} pad(s) are narrower, down to ${mm(Math.min(...narrow.map((p) => Math.min(p.width, p.height))))} mm; traces into them neck down to the pad's width at the pad`)
      if (traces.length) notes.push(`${traces.length} existing trace(s) keep their width; clear_routing this net and run route_pcb to use the new one`)
      lines.push(`${name}: ${len(width)} mm (was ${len(before)}${rules.netWidths?.[name] === undefined ? ", the default" : ""})${notes.length ? `; ${notes.join("; ")}` : ""}`)
    }
    for (const name of reset) {
      if (name in widths) continue
      if (rules.netWidths?.[name] === undefined) {
        lines.push(`${name}: already at the default ${len(rules.traceWidth)} mm`)
        continue
      }
      delete netWidths[name]
      const fallback = netTraceWidth({ ...rules, netWidths: undefined }, name)
      lines.push(fallback === rules.traceWidth ? `${name}: back to the default ${len(rules.traceWidth)} mm` : `${name}: back to the width of its net class, ${len(fallback)} mm`)
    }
    const changed = Object.keys(widths).length + reset.filter((n) => !(n in widths) && rules.netWidths?.[n] !== undefined).length
    if (!changed) return ok(project, lines.join("\n"), "No net widths changed")
    const next = { ...project, updatedAt: Date.now(), rules: { ...rules, netWidths } }
    return ok(next, `${lines.join("\n")}\nRe-routing stays with route_pcb.`, `Set trace width on ${Object.keys(widths).concat(reset.filter((n) => !(n in widths))).join(", ")}`)
  },
}

// ---------- clear_routing ----------

const clearRoutingTool: PcbToolSpec = {
  name: "clear_routing",
  description:
    "Delete copper: traces and vias that are not pour stitching. With no arguments, every unlocked one. nets limits it to those nets, refs to copper touching those parts' pads. Locked copper stays unless include_locked is true. Use it before route_pcb after moving parts or changing a net's width, so the traces are made again. Blind, buried and micro vias stay (the router makes through vias only). ids (a trace's or via's id, as draw_trace and refusals give them) or at (x, y in mm: the vias there and the traces through it, whole) delete just those, locked or not. Unlocked copper this leaves leading nowhere goes too.",
  input_schema: {
    type: "object",
    properties: {
      nets: { type: "array", items: { type: "string" } },
      refs: { type: "array", items: { type: "string" } },
      include_locked: { type: "boolean" },
      ids: { type: "array", items: { type: "string" } },
      at: { type: "array", items: { type: "number" } },
    },
  },
  run: (project, input) => {
    // One trace or via, by id or by where it is: users asked to delete one via, and Sakura said it couldn't, about 15 times in a month.
    const picked = Array.isArray(input.ids) && input.ids.length ? input.ids.map(String) : null
    const point = Array.isArray(input.at) && input.at.length === 2 && input.at.every((n) => typeof n === "number") ? { x: input.at[0] as number, y: input.at[1] as number } : null
    if (input.at !== undefined && !point) return fail(project, "at needs x and y, e.g. [12.5, -3]")
    if (picked || point) {
      const traceIds = new Set<string>()
      const viaIds = new Set<string>()
      if (picked) {
        const unknown = picked.filter((id) => !project.traces.some((t) => t.id === id) && !project.vias.some((v) => v.id === id))
        if (unknown.length) return fail(project, `No trace or via with id ${unknown.join(", ")}`)
        for (const id of picked) (project.traces.some((t) => t.id === id) ? traceIds : viaIds).add(id)
      }
      if (point) {
        for (const v of project.vias) if (Math.hypot(v.x - point.x, v.y - point.y) <= v.diameter / 2 + 0.05) viaIds.add(v.id)
        const reaches = (a: Vec2, b: Vec2, half: number) => {
          const q = closestPointOnSegment(point, a, b)
          return Math.hypot(q.x - point.x, q.y - point.y) <= half + 0.05
        }
        for (const t of project.traces) if (polylineSegments(t.points).some(([a, b]) => reaches(a, b, t.width / 2))) traceIds.add(t.id)
        if (!traceIds.size && !viaIds.size) return fail(project, `No trace or via at (${point.x}, ${point.y})`)
      }
      const pruned = pruneLeftDangling(project, traceIds, viaIds, removeCopper(project, traceIds, viaIds))
      return ok(pruned.project, `Removed ${traceIds.size} trace(s) and ${viaIds.size} via(s) (${[...traceIds, ...viaIds].join(", ")}).${pruned.note}`, `Removed ${traceIds.size + viaIds.size} piece(s) of copper`)
    }
    const nets = (input.nets ?? []) as string[]
    const refs = (input.refs ?? []) as string[]
    const conn = getConnectivity(project)
    const analysis = getPcbAnalysis(project)
    const ids = new Set<string>()
    for (const name of nets) {
      const net = conn.nets.find((n) => n.name === name && n.pins.length > 0)
      if (!net) return fail(project, `No net named ${name}`)
      ids.add(net.id)
    }
    const parts: ComponentInstance[] = []
    for (const ref of refs) {
      const c = findByRef(project, ref)
      if (!c) return fail(project, `No component ${ref}`)
      parts.push(c)
    }
    const onParts = parts.length ? copperOn(project, parts) : null
    const wanted = <T extends { id: string }>(item: T, netOf: Map<string, string | null>, touching: T[] | undefined) => {
      if (!nets.length && !refs.length) return true
      return (nets.length > 0 && ids.has(netOf.get(item.id) ?? "")) || (touching?.some((t) => t.id === item.id) ?? false)
    }
    const includeLocked = input.include_locked === true
    // The router remakes traces on every layer and through vias; a blind, buried or micro via is the user's, and so is a via fence's.
    const traces = project.traces.filter((t) => wanted(t, analysis.traceNet, onParts?.traces) && (includeLocked || !t.locked))
    const vias = project.vias.filter((v) => !v.net && !v.fence && v.kind === undefined && wanted(v, analysis.viaNet, onParts?.vias) && (includeLocked || !v.locked))
    const lockedKept = includeLocked ? 0 : project.traces.filter((t) => t.locked && wanted(t, analysis.traceNet, onParts?.traces)).length
    if (!traces.length && !vias.length) {
      return ok(project, `There is no ${includeLocked ? "" : "unlocked "}copper to clear${nets.length || refs.length ? " there" : ""}.`, "No copper to clear")
    }
    const traceIds = new Set(traces.map((t) => t.id))
    const viaIds = new Set(vias.map((v) => v.id))
    const pruned = pruneLeftDangling(project, traceIds, viaIds, removeCopper(project, traceIds, viaIds))
    const kept = lockedKept ? ` ${lockedKept} locked trace(s) stay.` : ""
    return ok(pruned.project, `Removed ${traces.length} trace(s) and ${vias.length} via(s).${pruned.note}${kept} Pour stitching vias stay. route_pcb routes the connections again.`, `Cleared ${traces.length} traces and ${vias.length} vias`)
  },
}

/**
 * After `clear_routing` took copper up: the unlocked copper of the same nets that it left leading nowhere, taken up too (`pruneDangling`), and a
 * sentence that says what went. Taking a trace by `at` or `ids`, or the copper on a part's pads, left the rest of its branch behind as stubs and
 * vias on one layer, which KiCad's DRC reported as dangling after Sakura's own checks had passed. Only copper that touched what was taken, and what
 * that frees in turn, is looked at; locked copper, stitching vias and copper of other nets stay.
 */
function pruneLeftDangling(before: Project, traceIds: Set<string>, viaIds: Set<string>, after: Project): { project: Project; note: string } {
  if (!traceIds.size && !viaIds.size) return { project: after, note: "" }
  const was = getPcbAnalysis(before)
  const left = new Set(after.vias.map((v) => v.id))
  // The vias the removal took with it (a via a removed trace ended on and nothing else reaches) count as removed.
  const removed = new Set([...[...traceIds].map((id) => `t:${id}`), ...before.vias.filter((v) => !left.has(v.id)).map((v) => `v:${v.id}`)])
  const nets = new Set<string | null>([...traceIds].map((id) => was.traceNet.get(id) ?? null))
  for (const v of before.vias) if (!left.has(v.id)) nets.add(was.viaNet.get(v.id) ?? null)
  const touched = copperTouches(was)
  const from = new Set<string>()
  const owner = (i: number) => {
    const it = was.items[i]
    return it.kind === "segment" ? `t:${it.traceId}` : it.kind === "via" ? `v:${it.viaId}` : null
  }
  for (const id of traceIds) for (const s of touched.traces.get(id)?.segs ?? []) for (const i of s.touch) from.add(owner(i) ?? "")
  for (const o of removed) if (o.startsWith("v:")) for (const i of touched.vias.get(o.slice(2))?.touch.keys() ?? []) from.add(owner(i) ?? "")
  for (const o of [...from]) if (!o || removed.has(o)) from.delete(o)
  if (!from.size) return { project: after, note: "" }
  const traceOf = new Map(after.traces.map((t) => [t.id, t]))
  const viaOf = new Map(after.vias.map((v) => [v.id, v]))
  const may = (o: string) => {
    const id = o.slice(2)
    if (o.startsWith("t:")) {
      const t = traceOf.get(id)
      return !!t && !t.locked && nets.has(was.traceNet.get(id) ?? null)
    }
    const v = viaOf.get(id)
    return !!v && !v.locked && !v.net && !v.fence && nets.has(was.viaNet.get(id) ?? null)
  }
  // The pours as they were: what the removal changes of them does not change what leads nowhere, and filling them again is the slow part.
  const pruned = pruneDangling(after, analyzePcb(after, getConnectivity(after), { fills: was.zoneFills }), may, from)
  const list = (ids: string[]) => (ids.length > 8 ? `${ids.slice(0, 8).join(", ")} and ${ids.length - 8} more` : ids.join(", "))
  const said: string[] = []
  if (pruned.traces.length || pruned.vias.length) said.push(`took up ${pruned.traces.length} trace(s) and ${pruned.vias.length} via(s) it left leading nowhere (${list([...pruned.traces, ...pruned.vias])})`)
  if (pruned.shortened.length) said.push(`cut back ${pruned.shortened.length} trace(s) to where they still touch their net (${list(pruned.shortened)})`)
  return { project: pruned.project, note: said.length ? ` Also ${said.join(", and ")}.` : "" }
}

// ---------- set_net_class ----------

/** The sizes a class sets through the tool, with the range each takes in mm. */
const CLASS_SIZES: [string, ClassField, number, number][] = [
  ["clearance", "clearance", 0, 10],
  ["trace_width", "traceWidth", 0.05, 10],
  ["via_diameter", "viaDiameter", 0.2, 5],
  ["via_drill", "viaDrill", 0.1, 3],
  // #436: a differential pair's track width and gap, and the most of it that may run uncoupled (checked).
  ["diff_pair_width", "diffPairWidth", 0.05, 10],
  ["diff_pair_gap", "diffPairGap", 0.05, 10],
  ["max_uncoupled", "diffPairMaxUncoupled", 0, 1000],
]

/** #433: the length targets a class sets through the tool (mm): its nets' least and most length, and how close to its longest net they match. */
const CLASS_LENGTHS: [string, LengthField][] = [
  ["min_length", "minLength"],
  ["max_length", "maxLength"],
  ["match_tolerance", "matchTolerance"],
]

/** The class's nets' lengths against its targets, and with `tune` its short nets meandered to them (`tuneNet`, one edit with the rest): the board and what to say. */
function classLengths(project: Project, cls: string, members: string[], tune: boolean): { project: Project; said: string } {
  const own = project.rules.netClasses?.find((c) => c.name === cls)
  if (!own || !hasLengthRule(own)) return { project, said: tune ? " The class sets no length (min_length, max_length or match_tolerance), so nothing was tuned." : "" }
  const read = (q: Project) => {
    const a = getPcbAnalysis(q)
    const conn = getConnectivity(q)
    return { a, conn, statuses: lengthStatuses(q, conn, new Map(netLengths(q, conn, a.traceNet, a.viaNet).map((l) => [l.net, l]))) }
  }
  let p = project
  const tuned: string[] = []
  if (tune) {
    const first = read(p).statuses
    for (const net of members) {
      const st = first.get(net)
      if (!st?.length || (st.problem !== "short" && st.problem !== "match")) continue
      const { a, conn } = read(p)
      const r = tuneNet({ project: p, conn, items: a.items, traceNet: a.traceNet, viaNet: a.viaNet }, net, DEFAULT_TUNE_SETTINGS)
      if (r.status !== "none") p = r.project
      tuned.push(sentence(r.message))
    }
    if (!tuned.length) tuned.push("No routed net of the class was short of its target, so nothing was tuned.")
  }
  const now = read(p).statuses
  const rows = members.flatMap((n) => {
    const x = now.get(n)
    return x ? [`${x.net} ${x.length ? `${round(x.length.total, 2)} mm` : "not routed"}${x.length && x.problem ? ` (${standingWords(x)})` : ""}`] : []
  })
  return { project: p, said: `${tuned.length ? ` Tuned: ${tuned.join(" ")}` : ""}${rows.length ? ` Lengths: ${rows.join(", ")}.` : ""}` }
}

/** The named nets with pins, and a sentence that points to the near ones for a name that is not one of them. */
function netNames(project: Project) {
  const named = getConnectivity(project).nets.filter((n) => n.pins.length > 0)
  const has = (name: string) => named.some((n) => n.name === name)
  const hint = (name: string) => {
    const near = named.filter((n) => n.name.toLowerCase().includes(name.toLowerCase())).slice(0, 3)
    return near.length ? ` Did you mean ${near.map((n) => n.name).join(", ")}?` : ` Nets: ${named.filter((n) => n.named).map((n) => n.name).slice(0, 12).join(", ") || "none named yet"}.`
  }
  return { named, has, hint }
}

/** Check errors of these kinds an edit brought that the board did not have, as their messages: what a hand edit by a tool may not leave behind. */
const errorsAdded = (before: Project, after: Project, kinds: readonly string[]) => newErrors(errorCounts(before, kinds), errorCounts(after, kinds))

/** The errors that copper put down by hand may not bring: anything that shorts, crowds or leaves the board. */
const COPPER_ERRORS = ["short", "clearance", "edge-clearance", "outside-board", "hole-clearance", "keepout", "via-in-pad", "trace-width"]
/** And a via put down by hand: its drill, ring and kind within the rules too. */
const VIA_ERRORS = [...COPPER_ERRORS, "drill", "annular-ring", "via-size"]

/** A check's message as a sentence. */
const sentence = (m: string) => (/[.!?]$/.test(m.trim()) ? m.trim() : `${m.trim()}.`)

const setNetClassTool: PcbToolSpec = {
  name: "set_net_class",
  description:
    "Make, change or remove a net class: nets with their own clearance to every other net, trace width and via size, as KiCad's. Two nets keep the larger of their classes' clearances, so a Mains class at 2.5 mm holds its nets 2.5 mm from the rest while those keep the board's. Routing, pours and checks follow it: clear_routing and route_pcb its nets after a change of size. A size left out is Default's (the design rules); a width from set_net_width wins. Differential pairs (USB_DP/USB_DN, D+/D-, found by name): diff_pair_width and diff_pair_gap size a pair, its two nets keep the gap not the clearance, and Checks hold it to the gap and to max_uncoupled mm uncoupled. route_pcb routes each net of a pair on its own at diff_pair_width, not side by side. Lengths: min_length, max_length and match_tolerance are what run_checks holds each net of the class to (its tracks, vias and the pads' package lengths; match: within the tolerance of the class's longest net, for a bus). tune true then meanders the routed nets that fall short up to their target (the longest of the class when it matches), on their straight pieces, clear of other copper; the reply lists each net's length. Route the class first; routing it again takes the meanders out.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string", description: "e.g. Mains; made if new" },
      nets: { type: "array", items: { type: "string" } },
      remove_nets: { type: "array", items: { type: "string" }, description: "Back to Default" },
      patterns: { type: "array", items: { type: "string" }, description: "Net name patterns (* and ?), replacing its own" },
      ...Object.fromEntries(CLASS_SIZES.map(([key]) => [key, { type: "number" }])),
      min_length: { type: "number", description: "mm; each net's routed length (tracks, vias, package) at least this" },
      max_length: { type: "number" },
      match_tolerance: { type: "number", description: "mm; every net within this of the class's longest (a bus)" },
      tune: { type: "boolean", description: "Meander the class's routed nets short of their length targets up to them" },
      reset: { type: "array", items: { type: "string", enum: [...CLASS_SIZES.map(([key]) => key), ...CLASS_LENGTHS.map(([key]) => key)] }, description: "Sizes or lengths back to Default (none)" },
      remove: { type: "boolean" },
    },
    required: ["name"],
  },
  run: (project, input) => {
    const name = String(input.name ?? "").trim()
    if (!name) return fail(project, "Name the class")
    let rules = project.rules
    if (name === DEFAULT_CLASS_NAME || name === defaultClassName(rules)) return fail(project, `${name} is the design rules themselves: change its sizes with set_design_rules`)
    const existing = (rules.netClasses ?? []).find((c) => c.name === name) ?? (rules.netClasses ?? []).find((c) => c.name.toLowerCase() === name.toLowerCase())
    const cls = existing?.name ?? name
    if (input.remove === true) {
      if (!existing) return fail(project, `There is no net class ${name}`)
      const next = { ...project, updatedAt: Date.now(), rules: removeNetClass(rules, cls) }
      return ok(next, `Removed the net class ${cls}; its nets are in Default again. clear_routing and route_pcb to re-route them.`, `Removed net class ${cls}`)
    }
    const { has, hint } = netNames(project)
    const nets = ((input.nets ?? []) as string[]).map((n) => n.trim()).filter(Boolean)
    const out = ((input.remove_nets ?? []) as string[]).map((n) => n.trim()).filter(Boolean)
    // A net the class lists whose net is gone (deleted, or renamed by hand) is still taken off by the name the class gives.
    const listed = new Set(existing?.nets ?? [])
    const problems = [...nets, ...out.filter((n) => !listed.has(n))].filter((n) => !has(n)).map((n) => `no net named ${n}.${hint(n)}`)
    for (const [key, , min, max] of CLASS_SIZES) {
      if (input[key] === undefined) continue
      const v = Number(input[key])
      if (!(v >= min && v <= max)) problems.push(`${key} must be between ${min} and ${max} mm`)
    }
    for (const [key] of CLASS_LENGTHS) {
      if (input[key] === undefined) continue
      const v = Number(input[key])
      if (!(key === "match_tolerance" ? v >= 0 : v > 0) || !(v <= 10_000)) problems.push(`${key} must be ${key === "match_tolerance" ? "0" : "more than 0"} to 10000 mm`)
    }
    if (problems.length) return fail(project, `Nothing was changed. ${problems.join(" ")}`)

    if (!existing) rules = addNetClass(rules, cls)
    for (const [key, field] of CLASS_LENGTHS) if (input[key] !== undefined) rules = setClassLength(rules, cls, field, round(Number(input[key]), 4))
    for (const [key, field] of CLASS_SIZES) if (input[key] !== undefined) rules = setClassField(rules, cls, field, round(Number(input[key]), 4))
    for (const key of (input.reset ?? []) as string[]) {
      const field = CLASS_SIZES.find(([k]) => k === key)?.[1]
      if (field) rules = setClassField(rules, cls, field, undefined)
      const length = CLASS_LENGTHS.find(([k]) => k === key)?.[1]
      if (length) rules = setClassLength(rules, cls, length, undefined)
    }
    if (Array.isArray(input.patterns)) rules = setClassPatterns(rules, cls, input.patterns as string[])
    for (const n of nets) rules = assignNet(rules, n, cls)
    for (const n of out) if (rules.netClasses?.find((c) => c.name === cls)?.nets.includes(n)) rules = assignNet(rules, n, null)
    const v = classValuesOfClass(rules, cls)
    if (v.viaDrill >= v.viaDiameter) return fail(project, `Nothing was changed. The class's via drill (${len(v.viaDrill)} mm) must be smaller than its via diameter (${len(v.viaDiameter)} mm)`)

    const ranged = rules.netClasses?.find((c) => c.name === cls)
    if (ranged?.minLength !== undefined && ranged.maxLength !== undefined && ranged.minLength > ranged.maxLength) return fail(project, `Nothing was changed. The class's min_length (${ranged.minLength} mm) is more than its max_length (${ranged.maxLength} mm)`)

    const index = classIndex(rules)
    const members = getConnectivity(project).nets.filter((n) => n.pins.length > 0 && index.classOf(n.name)?.name === cls).map((n) => n.name)
    // Only lengths changed: the copper stays right, and routing it again would take out the meanders.
    const reroutes = !existing || nets.length > 0 || out.length > 0 || Array.isArray(input.patterns) || CLASS_SIZES.some(([k]) => input[k] !== undefined || ((input.reset ?? []) as string[]).includes(k))
    const { project: next, said: lengthSaid } = classLengths({ ...project, updatedAt: Date.now(), rules }, cls, members, input.tune === true)
    const own = rules.netClasses!.find((c) => c.name === cls)!
    const size = (field: ClassField, label: string) => `${label} ${len(v[field] as number)} mm${own[field] === undefined ? " (Default's)" : ""}`
    const pair = v.diffPairWidth !== undefined && v.diffPairGap !== undefined ? `, differential pair ${len(v.diffPairWidth)} mm wide ${len(v.diffPairGap)} mm apart${v.diffPairMaxUncoupled !== undefined ? ` (at most ${len(v.diffPairMaxUncoupled)} mm uncoupled)` : ""}` : ""
    const analysis = getPcbAnalysis(next)
    const errors = analysis.violations.filter((x) => x.severity === "error" && x.kind !== "unrouted").length
    const missed = [...new Set(next.zones.filter((z) => z.net && !z.keepout).map((z) => z.net))].map((net) => pourMissNote(next, analysis, net)).join("")
    return ok(
      next,
      `Net class ${cls}${existing ? "" : " made"}: ${size("clearance", "clearance")}, ${size("traceWidth", "trace width")}, ${size("viaDiameter", "via")}/${len(v.viaDrill)} mm${pair}. Nets in it: ${members.join(", ") || "none yet"}.${reroutes ? " Two nets keep the larger of their classes' clearances; traces already down keep their place, so clear_routing them and route_pcb." : ""}${lengthSaid}${errors ? ` The board now has ${errors} check error(s); run_checks lists them.` : ""}${missed}`,
      `${existing ? "Changed" : "Made"} net class ${cls}`,
    )
  },
}

// ---------- set_clearance_rule ----------

/** The project's clearance rules as the model reads them: by net names, or by the part's designator. */
export function clearanceRuleRows(project: Project): Record<string, unknown>[] {
  const refOf = new Map(project.components.map((c) => [c.id, c.ref]))
  return (project.rules.clearanceRules ?? []).map((r) =>
    r.nets ? { nets: r.nets, clearance: r.clearance } : { ref: refOf.get(r.component!) ?? "a part no longer in the design", clearance: r.clearance },
  )
}

/** A clearance rule in words: "L and N at 1.5 mm", "K1's pads at 1 mm". */
const ruleWords = (project: Project, r: ClearanceRule) =>
  r.nets ? `${r.nets[0]} and ${r.nets[1]} at ${len(r.clearance)} mm` : `${project.components.find((c) => c.id === r.component)?.ref ?? "a removed part"}'s pads at ${len(r.clearance)} mm`

/** The finest clearance a rule may set: the board's minimum when it has one, else what the finest fab class makes (or the rules' own clearance, if that is finer). */
const ruleFloor = (project: Project) => project.rules.minClearance ?? Math.min(0.1, project.rules.clearance)

const setClearanceRuleTool: PcbToolSpec = {
  name: "set_clearance_rule",
  description:
    "Give one pair of nets (nets: two names), or one part's pads against copper of every other net (ref), a clearance of their own that replaces what the net classes and the board give, smaller or larger, as KiCad's custom rules do: a relay, fuse holder or connector whose own pins sit closer than a Mains class or the board's clearance allows, or two nets to keep further apart than their classes say. Where several rules apply to two pieces of copper, the largest does; never below the board's minimum clearance. Routing, pours and checks follow it: clear_routing and route_pcb the nets after a change. remove takes a rule away; with neither nets nor ref it lists the rules.",
  input_schema: {
    type: "object",
    properties: {
      nets: { type: "array", items: { type: "string" }, minItems: 2, description: "The two nets, e.g. [\"L\", \"N\"]" },
      ref: { type: "string", description: "A part whose pads keep this clearance from every other net, e.g. K1" },
      clearance: { type: "number", description: "mm" },
      remove: { type: "boolean" },
    },
  },
  run: (project, input) => {
    const list = (q: Project = project) => {
      const rows = (q.rules.clearanceRules ?? []).map((r) => ruleWords(q, r))
      return rows.length ? `Clearance rules: ${rows.join("; ")}.` : "There are no clearance rules: every pair of nets keeps the larger of their classes' clearances."
    }
    const netsIn = Array.isArray(input.nets) ? (input.nets as string[]).map((n) => String(n).trim()).filter(Boolean) : null
    const ref = typeof input.ref === "string" ? input.ref.trim() : ""
    if (!netsIn && !ref) return ok(project, list(), "Listed clearance rules")
    if (netsIn && ref) return fail(project, "Give nets or ref, not both: a rule is for one pair of nets or for one part's pads")
    let target: Pick<ClearanceRule, "nets" | "component">
    let what: string
    if (netsIn) {
      if (netsIn.length !== 2) return fail(project, `nets is two net names, not ${netsIn.length}`)
      if (netsIn[0] === netsIn[1]) return fail(project, `${netsIn[0]} twice: a rule is between two different nets`)
      const { has, hint } = netNames(project)
      // A rule whose net is gone (deleted, or renamed by hand) is still removed by the names the list gives.
      const removing = input.remove === true && !!findClearanceRule(project.rules.clearanceRules, { nets: [netsIn[0], netsIn[1]] })
      const unknown = removing ? [] : netsIn.filter((n) => !has(n))
      if (unknown.length) return fail(project, `Nothing was changed. ${unknown.map((n) => `No net named ${n}.${hint(n)}`).join(" ")}`)
      target = { nets: [netsIn[0], netsIn[1]] }
      what = `${netsIn[0]} and ${netsIn[1]}`
    } else {
      const c = project.components.find((x) => x.ref === ref && onBoard(x) && isPhysical(findPart(x.partId))) ?? project.components.find((x) => x.ref === ref)
      if (!c) return fail(project, `No part ${ref}`)
      target = { component: c.id }
      what = `${ref}'s pads`
    }
    if (input.remove === true) {
      if (!findClearanceRule(project.rules.clearanceRules, target)) return fail(project, `There is no clearance rule for ${what}. ${list()}`)
      const next = { ...project, updatedAt: Date.now(), rules: removeClearanceRule(project.rules, target) }
      return ok(next, `Removed the clearance rule for ${what}: their classes' clearances apply again. clear_routing and route_pcb what was routed by it. ${list(next)}`, `Removed the clearance rule for ${what}`)
    }
    const clearance = Number(input.clearance)
    if (input.clearance === undefined || !Number.isFinite(clearance)) return fail(project, "Give clearance in mm, or remove true")
    const floor = ruleFloor(project)
    if (clearance < floor - 1e-9 || clearance > 20) {
      return fail(
        project,
        `Nothing was changed. ${len(clearance)} mm is ${clearance > 20 ? "more than 20 mm" : `below the ${len(floor)} mm ${project.rules.minClearance !== undefined ? "minimum clearance of the board" : "the finest fab class makes"}`}.`,
      )
    }
    const was = classIndex(removeClearanceRule(project.rules, target))
    const classGives = target.nets ? ` (their classes give ${len(was.pair(target.nets[0], target.nets[1]))} mm)` : ""
    const next = { ...project, updatedAt: Date.now(), rules: setClearanceRule(project.rules, { ...target, clearance: round(clearance, 4) }) }
    const analysis = getPcbAnalysis(next)
    const errors = analysis.violations.filter((x) => x.severity === "error" && x.kind !== "unrouted").length
    const missed = [...new Set(next.zones.filter((z) => z.net && !z.keepout).map((z) => z.net))].map((net) => pourMissNote(next, analysis, net)).join("")
    return ok(
      next,
      `Clearance rule: ${what} at ${len(clearance)} mm${classGives}${target.component ? `, from copper of every other net, in place of the classes'` : ""}. Copper already down keeps its place: clear_routing the nets near it and route_pcb.${errors ? ` The board has ${errors} check error(s); run_checks lists them.` : ""}${missed} ${list(next)}`,
      `Clearance rule for ${what}: ${len(clearance)} mm`,
    )
  },
}

// ---------- draw_trace ----------

/** A pin's pads on the board, with its net's name: where draw_trace starts or ends, or why it can't. */
function traceEnd(project: Project, spec: unknown, key: string): { spec: string; pads: WorldPad[]; net: string | undefined } | string {
  if (typeof spec !== "string" || !spec.trim()) return `${key} is a pin such as "J1.1" or "U1.VIN"`
  const ref = resolvePinSpec(project, spec)
  if (!ref) return `There is no pin ${spec.trim()}: give REF.PIN with the pin's number or name, as get_design lists them`
  const c = project.components.find((x) => x.id === ref.componentId)!
  if (!c.pcb.placed || !onBoard(c)) return `${c.ref} is not on the board`
  const pads = pcbPads(c).filter((p) => p.pin === ref.pin && p.plated !== false)
  if (!pads.length) return `${spec.trim()} has no pad on the board`
  const conn = getConnectivity(project)
  const netId = conn.pinNet.get(pinKey(c.id, ref.pin))
  return { spec: spec.trim(), pads, net: conn.nets.find((n) => n.id === netId && n.pins.length > 0)?.name }
}

/** From a to b straight along the longer axis, then at 45 degrees into b; one segment when they are in line or on a diagonal. */
function dogleg(a: Vec2, b: Vec2): Vec2[] {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  if (ax < 1e-6 || ay < 1e-6 || Math.abs(ax - ay) < 1e-6) return [a, b]
  const run = Math.abs(ax - ay)
  const bend = ax > ay ? { x: a.x + Math.sign(dx) * run, y: a.y } : { x: a.x, y: a.y + Math.sign(dy) * run }
  return [a, bend, b]
}

const at = (p: Vec2) => `(${round(p.x, 3)}, ${round(p.y, 3)})`

/**
 * A surface-mount pad narrower than `width` left the way a designer leaves it: straight out along its longer side, away from its part
 * (or toward `toward` when that is unclear), necked to the pad's width until the full width is clear of it (`neckDown`), then a little at
 * the full width. Null where that would crowd anything, or the pad is wide enough, through-hole or at an angle.
 */
function escapeOut(project: Project, pad: WorldPad, width: number, toward: Vec2): { project: Project; at: Vec2 } | null {
  if (pad.layers.length !== 1 || pad.points || pad.holeDiameter) return null
  if (Math.min(pad.width, pad.height) >= width - 1e-9) return null
  const part = project.components.find((c) => c.id === pad.componentId)
  const alongX = pad.width >= pad.height
  const away = alongX ? pad.x - (part?.pcb.x ?? pad.x) : pad.y - (part?.pcb.y ?? pad.y)
  const sign = Math.abs(away) > 1e-6 ? Math.sign(away) : Math.sign(alongX ? toward.x - pad.x : toward.y - pad.y) || 1
  const reach = (alongX ? pad.width : pad.height) / 2 + width * 0.75 + 0.1
  const end = alongX ? { x: round(pad.x + sign * reach, 3), y: pad.y } : { x: pad.x, y: round(pad.y + sign * reach, 3) }
  const start = { x: pad.x, y: pad.y }
  const neck = padNeck(pad, start, width, project.rules.minTraceWidth)
  let next = project
  for (const piece of neckDown([start, end], width, neck, null)) {
    const added = addTrace(next, { layer: pad.layers[0], width: piece.width, points: piece.points })
    if (!added.trace) return null
    next = added.project
  }
  return errorsAdded(project, next, COPPER_ERRORS).length ? null : { project: next, at: end }
}

/** A stretch of trace at one width on one layer. */
type Piece = { points: Vec2[]; width: number; layer: string }

/**
 * What a trace would run into on its layer, in order along it: other nets' pads, traces and vias it
 * touches or comes closer to than their clearance, each with where. Read on the board before the
 * trace is added. Refusals used to say only "Short between GND, 5V", with no item and no place, and
 * an assistant then moved its detour half a millimetre at a time, 24 tries in a row (November 2026). A trace that necks down at a small
 * pad comes as its pieces, in order, each at its own width. Of a trace of several stretches, the one that comes close is named by its two
 * corners; a gap short of the clearance says how much is missing. `sayLayer` names the layer of the traces it meets (for a via, on every layer).
 */
export function obstaclesAlong(project: Project, trace: Piece | Piece[], net: string, max = 4, sayLayer = false): string[] {
  const sch = getConnectivity(project)
  const analysis = getPcbAnalysis(project)
  const classes = classIndex(project.rules)
  const names = new Map(sch.nets.map((n) => [n.id, n.name]))
  const pieces = Array.isArray(trace) ? trace : [trace]
  const layer = pieces[0]?.layer
  const segs = pieces.flatMap((piece) => polylineSegments(piece.points).map(([a, b]) => ({ a, b, half: piece.width / 2 })))
  if (!segs.length) return []
  const starts: number[] = []
  segs.reduce((sum, { a, b }) => (starts.push(sum), sum + Math.hypot(b.x - a.x, b.y - a.y)), 0)
  const hits: { along: number; key: string; text: string }[] = []
  /** The nearest edge of the trace's copper to a point, how far along the trace it is, and on which stretch. */
  const nearest = (p: Vec2) => {
    let best = { d: Infinity, along: 0, point: p, seg: 0 }
    segs.forEach(({ a, b, half }, i) => {
      const q = closestPointOnSegment(p, a, b)
      const d = Math.hypot(q.x - p.x, q.y - p.y) - half
      if (d < best.d) best = { d, along: starts[i] + Math.hypot(q.x - a.x, q.y - a.y), point: q, seg: i }
    })
    return best
  }
  const stretch = (i: number) => (segs.length > 1 ? `its stretch from ${at(segs[i].a)} to ${at(segs[i].b)} ` : "")
  const how = (gap: number, clearance: number, what: string, seg: number) => {
    if (gap <= 1e-6) return `${stretch(seg)}crosses ${what}`
    const s = shortGap(gap, clearance)
    return `${stretch(seg)}comes ${s.gap} mm from ${what} (clearance ${len(clearance)}, ${s.missing} short)`
  }
  for (const c of project.components) {
    if (!c.pcb.placed || !onBoard(c)) continue
    for (const pad of pcbPads(c)) {
      if (!pad.layers.includes(layer as CopperLayer)) continue
      const padNet = pad.pin ? (names.get(sch.pinNet.get(pinKey(c.id, pad.pin)) ?? "") ?? null) : null
      if (padNet === net) continue
      const clearance = classes.pair(net, padNet, null, c.id)
      let gap = Infinity
      let seg = 0
      segs.forEach(({ a, b, half }, i) => {
        const d = segmentPadDistance(a, b, pad) - half
        if (d < gap) [gap, seg] = [d, i]
      })
      if (gap >= clearance - 1e-6) continue
      const n = nearest({ x: pad.x, y: pad.y })
      const name = pad.pin ?? pad.padNumber ?? "?"
      hits.push({ along: n.along, key: `p${c.id}${name}`, text: how(gap, clearance, `${c.ref}.${name}'s pad (${padNet ?? (pad.plated === false ? "a hole" : "no net")}) at ${at({ x: pad.x, y: pad.y })}`, seg) })
    }
  }
  for (const t of project.traces) {
    if (t.layer !== layer) continue
    const tNet = names.get(analysis.traceNet.get(t.id) ?? "") ?? null
    if (tNet === net) continue
    const clearance = classes.pair(net, tNet)
    let best = { gap: Infinity, p: t.points[0], seg: 0 }
    for (const [c, d] of polylineSegments(t.points)) {
      segs.forEach(({ a, b, half }, i) => {
        const gap = segmentSegmentDistance(a, b, c, d) - half - t.width / 2
        if (gap < best.gap) best = { gap, p: closestPointOnSegment(nearest(c).point, c, d), seg: i }
      })
    }
    if (best.gap >= clearance - 1e-6) continue
    const what = `a ${tNet ?? "loose"} trace${t.locked ? " (locked)" : ""}${sayLayer ? ` on ${t.layer}` : ""} near ${at(best.p)} (id ${t.id})`
    hits.push({ along: nearest(best.p).along, key: `t${t.id}`, text: how(best.gap, clearance, what, best.seg) })
  }
  for (const v of project.vias) {
    if (!viaLayers(project.board, v).includes(layer as CopperLayer)) continue
    const vNet = names.get(analysis.viaNet.get(v.id) ?? "") ?? v.net ?? null
    if (vNet === net) continue
    const clearance = classes.pair(net, vNet)
    const n = nearest(v)
    const gap = n.d - v.diameter / 2
    if (gap >= clearance - 1e-6) continue
    hits.push({ along: n.along, key: `v${v.id}`, text: how(gap, clearance, `a ${vNet ?? "loose"} via at ${at(v)} (id ${v.id})`, n.seg) })
  }
  const seen = new Set<string>()
  const out = hits.sort((a, b) => a.along - b.along).filter((h) => !seen.has(h.key) && seen.add(h.key))
  return [...out.slice(0, max).map((h) => h.text), ...(out.length > max ? [`and ${out.length - max} more`] : [])]
}

/**
 * What a via would run into: it goes through every copper layer (or the ones given), so other nets' pads, traces and vias on any of them.
 * via_at_end's via was never checked by `obstaclesAlong`, which follows the trace on its one layer: 109 of 118 refusals over MCP that named
 * nothing in the way, and 70 of 74 trace-to-via clearance refusals, were draw_trace calls ending on a via (November 2026).
 */
function obstaclesAtVia(project: Project, via: { x: number; y: number; diameter: number }, net: string, max = 4, layers: readonly CopperLayer[] = copperLayers(project.board)): string[] {
  const p = { x: via.x, y: via.y }
  const all = layers.flatMap((layer) => obstaclesAlong(project, { points: [p, p], width: via.diameter, layer }, net, Infinity, true))
  const out = [...new Set(all)]
  return [...out.slice(0, max), ...(out.length > max ? [`and ${out.length - max} more`] : [])]
}

/**
 * Other holes closer to a hole at `p` (`drill` across) than the board's hole clearance, nearest first, each with what it is and where:
 * the check's "Drill holes overlap" and "Holes 0.10 mm apart" named neither hole nor place (December 2026).
 */
function holesNear(project: Project, p: Vec2, drill: number, except?: string): string[] {
  const min = project.rules.holeClearance
  const found: { gap: number; what: string }[] = []
  const add = (gap: number, what: string) => {
    if (gap < min - 1e-6) found.push({ gap, what })
  }
  for (const v of project.vias) if (v.id !== except && v.kind !== "micro") add(Math.hypot(v.x - p.x, v.y - p.y) - v.drill / 2 - drill / 2, `via ${v.id}'s hole at ${at(v)}`)
  for (const c of project.components) {
    if (!c.pcb.placed || !onBoard(c)) continue
    for (const pad of pcbPads(c)) {
      if (!pad.holeDiameter) continue
      const [a, b] = slotEnds(pad) ?? [holeCentre(pad), holeCentre(pad)]
      add(pointSegmentDistance(p, a, b) - pad.holeDiameter / 2 - drill / 2, `${c.ref}.${pad.pin ?? pad.padNumber ?? "?"}'s hole at ${at(holeCentre(pad))}`)
    }
  }
  for (const h of mountingHoles(project.board)) add(Math.hypot(h.x - p.x, h.y - p.y) - h.drill / 2 - drill / 2, `a mounting hole at ${at(h)}`)
  return found.sort((a, b) => a.gap - b.gap).map((h) => (h.gap <= 1e-6 ? `overlaps ${h.what}` : `is ${shortOf(h.gap, min)} mm from ${h.what}`))
}

const HOLE_ERROR = /^(Drill holes overlap|Holes [\d.]+ mm apart)/

/** Check messages with the hole errors said again with the holes named: each new hole (`what`, "Its hole"), with the ones it comes too close to on the board before it. */
function holesNamed(before: Project, messages: string[], holes: { at: Vec2; drill: number; what: string }[]): string[] {
  if (!messages.some((m) => HOLE_ERROR.test(m))) return messages
  const named = holes.flatMap((h) => {
    const near = holesNear(before, h.at, h.drill)
    return near.length ? [`${h.what}, at ${at(h.at)}, ${near.slice(0, 3).join("; ")} (holes keep ${len(before.rules.holeClearance)} mm apart)`] : []
  })
  return named.length ? [...messages.filter((m) => !HOLE_ERROR.test(m)), ...named] : messages
}

/**
 * What stands on the straight line between two ends, on each copper layer, nearest `a` first, with ids: what a refusal that the router
 * found no way names. It named nothing, and agents gave up there 13 times of 17 (December 2026).
 */
function blockersBetween(project: Project, a: Vec2, b: Vec2, width: number, net: string, skip?: string): string {
  const per = copperLayers(project.board)
    .filter((l) => l !== skip)
    .flatMap((layer) => {
      const hits = obstaclesAlong(project, { points: [a, b], width, layer }, net, 2)
      return hits.length ? [`on ${layer}, ${hits.join("; ")}`] : []
    })
  return per.length ? ` On the straight line between them${skip ? ` (besides ${skip})` : ""}, nearest ${at(a)} first: ${per.join("; ")}.` : ""
}

/** Where back along the trace's last stretch a via would be clear, in 0.05 mm steps up to 3 mm: the trace up to there is clear already. */
function clearViaBack(project: Project, points: Vec2[], via: { diameter: number }, net: string): Vec2 | null {
  const end = points[points.length - 1]
  const prev = points[points.length - 2]
  if (!prev) return null
  const length = Math.hypot(end.x - prev.x, end.y - prev.y)
  for (let back = 0.05; back <= Math.min(3, length) + 1e-9; back += 0.05) {
    const t = back / length
    const at = { x: round(end.x + (prev.x - end.x) * t, 2), y: round(end.y + (prev.y - end.y) * t, 2) }
    if (!obstaclesAtVia(project, { ...at, diameter: via.diameter }, net, 1).length) return at
  }
  return null
}

/** A refusal's way forward: the obstacles named, then what to try. */
function aroundIt(obstacles: string[], net: string, via?: { at: Vec2; hits: string[]; clear: Vec2 | null }) {
  const what = obstacles.length ? ` In the way, in order along it: ${obstacles.join("; ")}.` : ""
  const viaText = via?.hits.length
    ? ` The via at its end, at ${at(via.at)}, goes through every layer and ${via.hits.join("; ")}.${via.clear ? ` A via at ${at(via.clear)}, back along the last stretch, is clear: end the points there.` : ""}`
    : ""
  return `${what}${viaText} Give points that go round ${obstacles.length + (via?.hits.length ?? 0) > 1 ? "them" : "it"}, use another layer, or let the router find the path for this net alone with route_pcb nets ["${net}"].`
}

const drawTraceTool: PcbToolSpec = {
  name: "draw_trace",
  description:
    "Draw a trace by hand on one copper layer, at the net's width unless width is given: how to carry a current-carrying net where route_pcb went narrower or you want the path yourself. from and to are pins (\"J1.1\", \"U1.VIN\"): the trace starts and ends on their pads' centres, necked to a pad's width where the pad is narrower, and its net is theirs. points are its corners in between (mm, y up); from and to with no points run straight, then at 45 degrees into to. Without from or to, points must start or end on its net's copper (a pad's centre, a via or a trace of it). Refused if it would short, crowd other copper or leave the board; the error names what is in the way. With from and to and no points, a blocked straight way is routed round by the router instead (on any copper layer, through vias, at the width); route true asks for that at once, between from (or the first point) and to (or the last). via_at_end ends it on a via, to go on on another layer. route_pcb clear, clear_routing and layout_pcb relayout_all take up unlocked traces like routed ones: lock: true keeps this one (and its pins' parts where they are) through them.",
  input_schema: {
    type: "object",
    properties: {
      from: { type: "string", description: "Pin it starts on, e.g. \"J1.1\"" },
      to: { type: "string", description: "Pin it ends on, e.g. \"D1.K\"" },
      points: { type: "array", items: { type: "number" }, description: "Corners x1, y1, x2, y2, ... in mm, after from and before to" },
      net: { type: "string", description: "Needed only without from and to" },
      layer: { type: "string", description: "top, bottom, in1, ...; default the layer of a surface-mount pin's pad, else top" },
      width: { type: "number" },
      via_at_end: { type: "boolean" },
      route: { type: "boolean", description: "Let the router find the way between the ends, at the width, round what is in the way" },
      lock: { type: "boolean" },
    },
  },
  run: (project, input) => {
    const lock = input.lock === true
    const ends: { spec: string; pads: WorldPad[]; net: string | undefined }[] = []
    const from = input.from === undefined ? null : traceEnd(project, input.from, "from")
    const to = input.to === undefined ? null : traceEnd(project, input.to, "to")
    for (const e of [from, to]) {
      if (typeof e === "string") return fail(project, e)
      if (e) ends.push(e)
    }
    for (const e of ends) if (!e.net) return fail(project, `${e.spec} is on no net: connect it on the schematic first`)
    const pinNets = [...new Set(ends.map((e) => e.net!))]
    if (pinNets.length > 1) return fail(project, `${ends[0].spec} is on ${ends[0].net} and ${ends[1].spec} on ${ends[1].net}: a trace joins pins of one net`)
    const asked = typeof input.net === "string" ? input.net.trim() : ""
    if (asked && pinNets.length && asked !== pinNets[0]) return fail(project, `${ends[0].spec} is on ${pinNets[0]}, not ${asked}`)
    const net = asked || pinNets[0] || ""
    const { named, has, hint } = netNames(project)
    if (!net) return fail(project, "Give from and to (pins), or net and points")
    if (!has(net)) return fail(project, `No net named ${net}.${hint(net)}`)

    const nums = input.points === undefined ? [] : (input.points as unknown[])
    if (!Array.isArray(nums) || nums.length % 2 || !nums.every((n) => typeof n === "number" && Number.isFinite(n))) return fail(project, "points needs x, y pairs")
    const corners: Vec2[] = Array.from({ length: nums.length / 2 }, (_, i) => ({ x: nums[2 * i] as number, y: nums[2 * i + 1] as number }))

    const netId = named.find((n) => n.name === net)!.id
    const width0 = typeof input.width === "number" ? round(input.width, 4) : netTraceWidth(project.rules, net)
    // The ends of the connection, where both are copper of the net already: the pins' pads, else the first and last points.
    const endA = from && typeof from !== "string" ? from.pads[0] : (corners[0] ?? null)
    const endB = to && typeof to !== "string" ? to.pads[0] : input.via_at_end === true ? null : (corners.at(-1) ?? null)
    const nameA = from && typeof from !== "string" ? from.spec : endA ? at(endA) : ""
    const nameB = to && typeof to !== "string" ? to.spec : endB ? at(endB) : ""
    const endsText = `${nameA} and ${nameB}`
    /**
     * The connection laid by the router (`routeConnection`), checked as a drawn trace is: what the call answers when asked to route it.
     * Where it goes narrower than the width, it is tried again leaving each pin's pad that is narrower than the width as an agent does by
     * hand: straight out along the pad, away from its part, necked to the pad's width (`escapeOut`), then routed from there at the width.
     * The router alone left a fine-pitch pin at 0.25 mm for 1.8 mm, where that way out kept the trace at 0.8 mm past its neck.
     */
    const routed = (): RoutedConnection | "joined" | null => {
      if (!endA || !endB || !(width0 >= project.rules.minTraceWidth - 1e-9)) return null
      const checked = (r: RoutedConnection | "joined" | null, basis: Project) => (!r || r === "joined" ? r : errorsAdded(project, r.project, COPPER_ERRORS).length ? null : widened(r, basis))
      const first = checked(routeConnection(project, { netId, from: endA, to: endB, width: width0 }), project)
      if (first === "joined" || (first && first.narrowLength === 0 && !cutOff(first).length)) return first
      let p = project
      let a: Vec2 = endA
      let b: Vec2 = endB
      const outA = from && typeof from !== "string" ? escapeOut(p, from.pads[0], width0, endB) : null
      if (outA) ({ project: p, at: a } = outA)
      const outB = to && typeof to !== "string" ? escapeOut(p, to.pads[0], width0, a) : null
      if (outB) ({ project: p, at: b } = outB)
      if (p === project) return first
      const second = routeConnection(p, { netId, from: a, to: b, width: width0 })
      const via = second === "joined" ? { project: p, traces: [], vias: [], narrowLength: 0, narrowWidth: null } : second
      const ok2 = checked(via, p)
      if (!ok2 || ok2 === "joined") return first
      if (!first) return ok2
      // The one that cuts no other net's pad off its pour, then the one narrower for less.
      const rank = (r: RoutedConnection) => [cutOff(r).length, r.narrowLength]
      const [c1, n1] = rank(first)
      const [c2, n2] = rank(ok2)
      return c2 < c1 || (c2 === c1 && n2 < n1) ? ok2 : first
    }
    /**
     * Narrow pieces of a routed connection made its width where that brings no error: the router joins a point off its grid (the end of
     * a pad's neck) by a short piece at the narrower width, 0.13 mm at 0.4 mm of an 0.8 mm supply.
     */
    const widened = (r: RoutedConnection, basis: Project): RoutedConnection => {
      if (r.narrowLength <= 0) return r
      // The routed copper only: a pad's neck laid before the routing (`escapeOut`) is meant.
      const before = new Set(basis.traces.map((t) => t.id))
      let p = r.project
      for (const t of r.project.traces) {
        if (before.has(t.id) || t.width >= width0 - 1e-9) continue
        const wider = { ...p, traces: p.traces.map((x) => (x.id === t.id ? { ...x, width: width0 } : x)) }
        if (!errorsAdded(p, wider, COPPER_ERRORS).length) p = wider
      }
      if (p === r.project) return r
      const narrowLength = round(p.traces.filter((t) => !before.has(t.id) && t.width < width0 - 1e-9).reduce((sum, t) => sum + t.points.reduce((acc, q, i, all) => (i ? acc + Math.hypot(q.x - all[i - 1].x, q.y - all[i - 1].y) : acc), 0), 0), 2)
      return { ...r, project: p, narrowLength, narrowWidth: narrowLength > 0 ? r.narrowWidth : null }
    }
    /** The connections of other nets a routed one leaves open that were not: a pad of a pour cut off from it by the new copper. */
    const openBefore = new Set(getPcbAnalysis(project).ratsnest.filter((x) => x.netId !== netId).map((x) => x.netId))
    const openCount = (p: Project) => {
      const counts = new Map<string, number>()
      for (const x of getPcbAnalysis(p).ratsnest) if (x.netId !== netId) counts.set(x.netId, (counts.get(x.netId) ?? 0) + 1)
      return counts
    }
    const countsBefore = openCount(project)
    const cutOff = (r: RoutedConnection): string[] => {
      const after = openCount(r.project)
      const names = new Map(named.map((n) => [n.id, n.name]))
      return [...after].filter(([id, n]) => n > (countsBefore.get(id) ?? 0) || (!openBefore.has(id) && n > 0)).map(([id]) => names.get(id) ?? id)
    }
    const drawRouted = (r: RoutedConnection, why: string): ToolOutcome => {
      let next = r.project
      const traceIds = next.traces.slice(project.traces.length).map((t) => t.id)
      const viaIds = next.vias.slice(project.vias.length).map((v) => v.id)
      if (lock) next = { ...next, traces: next.traces.map((t) => (traceIds.includes(t.id) ? { ...t, locked: true } : t)), vias: next.vias.map((v) => (viaIds.includes(v.id) ? { ...v, locked: true } : v)) }
      const length = r.traces.reduce((sum, t) => sum + t.points.reduce((a, q, i, all) => (i ? a + Math.hypot(q.x - all[i - 1].x, q.y - all[i - 1].y) : a), 0), 0)
      const onLayers = [...new Set(r.traces.map((t) => t.layer))]
      const left = getPcbAnalysis(next).ratsnest.filter((x) => x.netId === netId).length
      const narrowed = r.narrowLength > 0 ? ` It is ${len(r.narrowWidth!)} mm for ${mm(r.narrowLength)} mm, where ${len(width0)} mm had no room.` : ""
      const cut = cutOff(r)
      const cuts = cut.length ? ` It cuts ${cut.join(", ")} off where ${cut.length > 1 ? "they were" : "it was"} joined (a pad off its pour): route_pcb nets ${JSON.stringify(cut)} joins ${cut.length > 1 ? "them" : "it"} again, or clear_routing this trace's ids and draw it another way.` : ""
      return ok(
        next,
        `${why}Drew ${net} from ${nameA} to ${nameB} at ${len(width0)} mm, the way the router found: ${mm(length)} mm on ${onLayers.join(" and ")}${r.vias.length ? ` through ${r.vias.length} via${r.vias.length > 1 ? "s" : ""} (${r.vias.map((v) => at(v)).join(", ")})` : ""} (trace ids ${traceIds.join(", ")}${viaIds.length ? `; via ids ${viaIds.join(", ")}` : ""})${lock ? ", locked" : ""}.${narrowed}${cuts} ${net} has ${left ? `${left} open connection(s) left` : "no open connections left"}.`,
        `Routed a ${len(width0)} mm trace of ${net}`,
      )
    }
    if (input.route === true) {
      if (!endA || !endB) return fail(project, "route true needs both ends: from and to (pins), or points whose first and last are on copper of the net")
      const r = routed()
      if (r === "joined") return fail(project, `${endsText} are already joined by copper of ${net}: there is nothing to route between them.`)
      if (!r) {
        return fail(
          project,
          `The router found no way between ${endsText} at ${len(width0)} mm that keeps every clearance.${blockersBetween(project, endA, endB, width0, net)} Move what is in the way (place_parts, clear_routing ids), go narrower (width), or draw it by hand on another layer.`,
        )
      }
      return drawRouted(r, "")
    }
    /**
     * A refusal, with the way round when the router finds one: drawn at once for from and to with no points, else said. When it finds none,
     * what stands on the straight line between the ends, on the layers `why` has not named already (`named`).
     */
    const refuse = (why: string, named?: string): ToolOutcome => {
      const auto = !corners.length && !!from && !!to && input.via_at_end !== true
      const r = routed()
      if (r === "joined") return fail(project, `${why} ${endsText} are already joined by copper of ${net}: nothing needs drawing between them.`)
      // Between two pins only: between points, the router finds nothing when a point is on no copper of the net, which is no way to say it.
      if (!r) return fail(project, from && to ? `${why} The router found no way round at ${len(width0)} mm either.${blockersBetween(project, endA!, endB!, width0, net, auto ? named : undefined)}` : why)
      if (auto) return drawRouted(r, `The straight way was blocked (${why.replace(/^Not drawn[^:]*: /, "").split(/(?<=\.) /)[0].replace(/\.$/, "")}), so it goes round it. `)
      const vias = r.vias.length ? ` through ${r.vias.length} via${r.vias.length > 1 ? "s" : ""}` : ""
      return fail(project, `${why} A clear way between ${endsText} at ${len(width0)} mm exists (on ${[...new Set(r.traces.map((t) => t.layer))].join(" and ")}${vias}): call draw_trace again with route true and the same ends to draw it.`)
    }

    const layers = copperLayers(project.board) as string[]
    // A surface-mount pin decides the layer when none is given; a through-hole one is on every layer.
    const single = ends.find((e) => e.pads.every((p) => p.layers.length === 1))
    const layer = (typeof input.layer === "string" ? input.layer : (single?.pads[0].layers[0] ?? "top")) as CopperLayer
    if (!layers.includes(layer)) return fail(project, `layer must be one of ${layers.join(", ")}`)
    for (const e of ends) {
      if (!e.pads.some((p) => p.layers.includes(layer))) {
        return fail(project, `${e.spec}'s pad is on ${[...new Set(e.pads.flatMap((p) => p.layers))].join(" and ")} only, not ${layer}: draw on that layer, or end the other part of the trace on a via (via_at_end) and go on from it`)
      }
    }
    // Of a pin with several pads, the one on the layer nearest where the trace goes next.
    const padFor = (e: (typeof ends)[number], toward: Vec2 | undefined): WorldPad => {
      const on = e.pads.filter((p) => p.layers.includes(layer))
      return toward ? on.reduce((a, b) => (Math.hypot(b.x - toward.x, b.y - toward.y) < Math.hypot(a.x - toward.x, a.y - toward.y) ? b : a)) : on[0]
    }
    const fromEnd = from && typeof from !== "string" ? from : null
    const toEnd = to && typeof to !== "string" ? to : null
    const startPad = fromEnd ? padFor(fromEnd, corners[0] ?? (toEnd ? toEnd.pads[0] : undefined)) : null
    const start = startPad ? { x: startPad.x, y: startPad.y } : null
    const finishPad = toEnd ? padFor(toEnd, corners.at(-1) ?? start ?? undefined) : null
    const finish = finishPad ? { x: finishPad.x, y: finishPad.y } : null
    const points = start && finish && !corners.length ? dogleg(start, finish) : [...(start ? [start] : []), ...corners, ...(finish ? [finish] : [])]
    if (points.length < 2) return fail(project, "Give from and to, or points with at least two corners in all")

    const rules = project.rules
    const width = typeof input.width === "number" ? round(input.width, 4) : netTraceWidth(rules, net)
    if (!(width >= rules.minTraceWidth - 1e-9)) return fail(project, `${width} mm is below the ${len(rules.minTraceWidth)} mm minimum trace width of the design rules`)
    if (width > 10) return fail(project, `${width} mm is wider than 10 mm`)
    // A pin's pad narrower than the trace is left by a neck of the pad's own width until the full width is clear of it, as the router
    // leaves one: a 4 mm supply drawn whole into an 0603 reached its other pad and was refused, though route_pcb's advice was to draw it.
    const startNeck = startPad && start ? padNeck(startPad, start, width, rules.minTraceWidth) : null
    const endNeck = finishPad && finish ? padNeck(finishPad, finish, width, rules.minTraceWidth) : null
    let next = project
    const drawnPieces: { id: string; width: number; points: Vec2[]; neck: string | null }[] = []
    for (const piece of neckDown(points, width, startNeck, endNeck)) {
      const added = addTrace(next, { layer, width: piece.width, points: piece.points, ...(lock ? { locked: true as const } : {}) })
      if (!added.trace) continue
      next = added.project
      // Which pin a narrower piece necks into: the one whose pad's centre it starts or ends on.
      const narrow = piece.width < width - 1e-9
      const neck = !narrow ? null : startNeck && samePoint(piece.points[0], start!) ? fromEnd!.spec : endNeck && samePoint(piece.points.at(-1)!, finish!) ? toEnd!.spec : null
      drawnPieces.push({ id: added.trace.id, width: piece.width, points: added.trace.points, neck })
    }
    if (!drawnPieces.length) return fail(project, "Those points make no trace: give two different points or more (place_vias puts a via on its own)")
    const drawnPoints = drawnPieces.flatMap((t, i) => (i ? t.points.slice(1) : t.points))
    const asPieces = drawnPieces.map((t) => ({ points: t.points, width: t.width, layer }))
    const end = drawnPoints[drawnPoints.length - 1]
    let endVia: { id: string; at: Vec2; drill: number; hits: string[]; clear: Vec2 | null } | undefined
    if (input.via_at_end === true) {
      const added = addVia(next, end, { locked: lock, net })
      next = added.project
      const hits = obstaclesAtVia(project, added.via, net)
      endVia = { id: added.via.id, at: added.via, drill: added.via.drill, hits, clear: hits.length && !toEnd ? clearViaBack(project, drawnPoints, added.via, net) : null }
    }
    const after = getPcbAnalysis(next)
    const on = drawnPieces.map((t) => after.traceNet.get(t.id))
    const route = `${start ? `from ${fromEnd!.spec} ${at(start)}` : ""}${start && finish ? " " : ""}${finish ? `to ${toEnd!.spec} ${at(finish)}` : ""}`
    const where = route ? ` (${route}, through ${drawnPoints.map(at).join(", ")})` : ""
    const shorts = on.includes("short") || (!!endVia && after.viaNet.get(endVia.id) === "short")
    if (shorts) {
      const along = obstaclesAlong(project, asPieces, net)
      // Nothing found along it or at its via (a pour of another net, a fill kept from KiCad, copper drawn on the layer): the check's own words
      // say what touches what. About half of Sakura's short refusals named nothing in the way (November 2026).
      const checked = along.length || endVia?.hits.length ? "" : errorsAdded(project, next, ["short"]).slice(0, 2).map((m) => ` The check says: ${m}.`).join("")
      return refuse(`Not drawn${where}: it would short ${net} to another net.${checked}${aroundIt(along, net, endVia)}`, along.length ? layer : undefined)
    }
    if (on.some((n) => n !== netId)) {
      const touched = on.find((n) => n !== netId)
      return fail(project, `Not drawn: it touches no copper of ${net}${touched ? "" : " (nothing at all)"}. Start or end it on a pin (from, to), or on a pad's centre, a via or a trace of ${net}.`)
    }
    const bad = holesNamed(project, errorsAdded(project, next, COPPER_ERRORS), endVia ? [{ at: endVia.at, drill: endVia.drill, what: "The hole of the via at its end" }] : [])
    if (bad.length) {
      const obstacles = obstaclesAlong(project, asPieces, net)
      return refuse(
        `Not drawn${where}: ${bad.slice(0, 4).map(sentence).join(" ")}${bad.length > 4 ? ` And ${bad.length - 4} more.` : ""}${aroundIt(obstacles, net, endVia)}${obstacles.length || endVia?.hits.length ? "" : " Or narrow it."}`,
        obstacles.length ? layer : undefined,
      )
    }
    const open = (a: typeof after) => a.ratsnest.filter((r) => r.netId === netId).length
    const lengthOf = (pts: Vec2[]) => pts.reduce((sum, p, i, all) => (i ? sum + Math.hypot(p.x - all[i - 1].x, p.y - all[i - 1].y) : 0), 0)
    const length = lengthOf(drawnPoints)
    const left = open(after)
    const ids = drawnPieces.length > 1 ? `ids ${drawnPieces.map((t) => t.id).join(", ")}` : `id ${drawnPieces[0].id}`
    const necks = drawnPieces.filter((t) => t.neck)
    const necked = necks.length
      ? ` Where a pin's pad is narrower than ${len(width)} mm it necks down to the pad's width until the full width is clear of the pad: ${necks.map((t) => `${len(t.width)} mm for ${mm(lengthOf(t.points))} mm at ${t.neck}`).join(", ")}.`
      : ""
    return ok(
      next,
      `Drew a ${len(width)} mm trace of ${net} on ${layer}${route ? ` ${route}` : ""}, ${mm(length)} mm long (${ids})${lock ? ", locked" : ""}${input.via_at_end === true ? `, with a via at (${end.x}, ${end.y})` : ""}.${necked} ${net} has ${left ? `${left} open connection(s) left` : "no open connections left"}.`,
      `Drew a ${len(width)} mm trace of ${net}`,
    )
  },
}

// ---------- place_vias, move_via ----------

/** What copper a point is on, by what a via there would join: a pin's pad, a via, a trace, a pour. */
interface Under {
  kind: "pad" | "via" | "trace" | "pour" | "none"
  /** Its net's name; "short" for copper on two, null for none. */
  net: string | null
  /** It, in words, with its id or where it is. */
  what: string
  pad?: WorldPad
}

const testers = new WeakMap<FillPolygon, (p: Vec2) => boolean>()
const inFill = (poly: FillPolygon, p: Vec2) => {
  let t = testers.get(poly)
  if (!t) testers.set(poly, (t = fillTester(poly)))
  return t(p)
}

/** place_vias with fence: a via fence along traces or the board's edge (`model/viaFence.ts`). */
function viaFenceTool(project: Project, input: Record<string, unknown>): ToolOutcome {
  const f = (input.fence ?? {}) as { along?: unknown; pitch?: unknown; gap?: unknown; sides?: unknown }
  const asked = (Array.isArray(f.along) ? f.along : []).map((x) => String(x).trim()).filter(Boolean)
  if (!asked.length) return fail(project, "fence.along is a list: trace ids, net names, or \"edge\"")
  const analysis = getPcbAnalysis(project)
  const nameOf = copperNetNames(project)
  let along: FenceAlong
  if (asked.includes("edge")) along = { kind: "edge" }
  else {
    const ids = new Set<string>()
    const unknown: string[] = []
    for (const a of asked) {
      if (project.traces.some((t) => t.id === a)) ids.add(a)
      else {
        const of = project.traces.filter((t) => nameOf(analysis.traceNet.get(t.id)) === a || t.net === a)
        if (of.length) for (const t of of) ids.add(t.id)
        else unknown.push(a)
      }
    }
    if (unknown.length) return fail(project, `No trace or routed net is ${unknown.join(", ")}: give trace ids (get_wiring lists them), net names with traces, or "edge"`)
    along = { kind: "traces", ids: [...ids] }
  }
  const start = fenceDefaults(project, along, analysis)
  const net = typeof input.net === "string" && input.net.trim() ? input.net.trim() : start.net
  const { has, hint } = netNames(project)
  if (!net) return fail(project, "Give net: the board has no ground net")
  if (!has(net)) return fail(project, `No net named ${net}.${hint(net)}`)
  const num = (v: unknown, min: number) => (typeof v === "number" && Number.isFinite(v) && v >= min ? round(v, 4) : undefined)
  const sides = (["both", "left", "right"] as const).includes(f.sides as FenceSides) ? (f.sides as FenceSides) : "both"
  const size = classValues(project.rules, net)
  const settings = { net, pitch: num(f.pitch, 0.1) ?? start.pitch, gap: num(f.gap, 0) ?? start.gap, diameter: num(input.diameter, 0.1) ?? size.viaDiameter, drill: num(input.drill, 0.05) ?? size.viaDrill, sides }
  if (!(settings.drill < settings.diameter)) return fail(project, `The drill (${len(settings.drill)} mm) must be smaller than the diameter (${len(settings.diameter)} mm)`)
  const plan = planViaFence(project, analysis, along, settings)
  const left = skippedSentence(plan.skipped)
  // A fence laid again where one is: the old one's vias keep the new one's spots out, so say which fence to take out first.
  const fences = new Set(project.vias.flatMap((v) => (v.fence ? [v.fence] : [])))
  const there = !plan.vias.length && fences.size ? [...fencesInTheWay(project, planViaFence(project, analysis, along, settings, fences).vias)] : []
  const again = there.length ? ` The via fence ${there.join(", ")} is there already: remove_fence it first to lay it again.` : ""
  if (!plan.vias.length) return fail(project, plan.skipped.length ? `No via of the fence fits: ${left}.${analysis.zoneFills.some((z) => z.netName === net) ? "" : ` ${net} has no pour: set_pour it first.`}${again}` : "There is nothing to fence along")
  const what = along.kind === "edge" ? "inside the board's edge" : `along ${along.ids.length} trace(s)`
  return ok(
    addViaFence(project, plan),
    `Laid a via fence of ${plan.vias.length} ${net} vias ${what} (fence id ${plan.fence}): pitch ${len(settings.pitch)} mm, ${len(settings.gap)} mm gap, ${len(settings.diameter)}/${len(settings.drill)} mm vias${along.kind === "traces" ? `, ${sides === "both" ? "both sides" : `${sides} side`}` : ""}.${left ? ` Left out: ${left}.` : ""}`,
    `Via fence of ${plan.vias.length} vias`,
  )
}

/** Net names by the analysis' ids: "short" stays "short". */
function copperNetNames(project: Project) {
  const names = new Map(getConnectivity(project).nets.map((n) => [n.id, n.name]))
  return (id: string | null | undefined) => (id === "short" ? "short" : id ? (names.get(id) ?? null) : null)
}

function copperUnder(project: Project, p: Vec2, layers: readonly CopperLayer[]): Under {
  const sch = getConnectivity(project)
  const analysis = getPcbAnalysis(project)
  const nameOf = copperNetNames(project)
  for (const c of project.components) {
    if (!c.pcb.placed || !onBoard(c)) continue
    for (const pad of pcbPads(c)) {
      if (pad.plated === false || !pad.layers.some((l) => layers.includes(l)) || pointPadDistance(p, pad) > 1e-6) continue
      return { kind: "pad", net: pad.pin ? nameOf(sch.pinNet.get(pinKey(c.id, pad.pin))) : null, what: `${c.ref}.${pad.pin ?? pad.padNumber ?? "?"}'s pad`, pad }
    }
  }
  for (const v of project.vias) if (Math.hypot(v.x - p.x, v.y - p.y) < v.diameter / 2) return { kind: "via", net: nameOf(analysis.viaNet.get(v.id)) ?? v.net ?? null, what: `via ${v.id} at ${at(v)}` }
  for (const t of project.traces) {
    if (!layers.includes(t.layer) || !polylineSegments(t.points).some(([a, b]) => pointSegmentDistance(p, a, b) <= t.width / 2 + 1e-6)) continue
    const net = nameOf(analysis.traceNet.get(t.id))
    return { kind: "trace", net, what: `a ${net ?? "loose"} trace on ${t.layer} (id ${t.id})` }
  }
  for (const f of analysis.zoneFills) {
    if (f.netName && layers.includes(f.layer) && f.polygons.some((poly) => inFill(poly, p))) return { kind: "pour", net: f.netName, what: `the ${f.netName} pour on ${f.layer}` }
  }
  return { kind: "none", net: null, what: "no copper" }
}

/** A point as agents give one: [x, y] or {x, y}. */
function pointOf(v: unknown): Vec2 | null {
  if (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n))) return { x: v[0], y: v[1] }
  const o = v as { x?: unknown; y?: unknown } | null
  return o && typeof o === "object" && typeof o.x === "number" && typeof o.y === "number" && Number.isFinite(o.x) && Number.isFinite(o.y) ? { x: o.x, y: o.y } : null
}

const VIA_IN_PAD = "a via in a pad needs via-in-pad, which the design rules don't allow (set_design_rules via_in_pad true, if the fab fills and caps vias); or put it beside the pad with at and join it with draw_trace"

/** Where a via asked for goes, on which net, and what it sits on: a pin's pad centre, or a point on the copper there; else why not. */
function viaSpot(project: Project, ask: { at?: unknown; pin?: unknown }, net: string, span: readonly CopperLayer[]): { at: Vec2; net: string; under: Under; label: string } | string {
  if (ask.pin !== undefined) {
    const end = traceEnd(project, ask.pin, "pin")
    if (typeof end === "string") return end
    if (!end.net) return `${end.spec} is on no net: connect it on the schematic first`
    if (net && net !== end.net) return `${end.spec} is on ${end.net}, not ${net}`
    if (end.pads.some((p) => p.holeDiameter)) return `${end.spec} is a through-hole pin: its pad is on every layer already`
    if (!project.rules.viaInPad) return `${end.spec}: ${VIA_IN_PAD}`
    const pad = end.pads[0]
    return { at: { x: pad.x, y: pad.y }, net: end.net, under: { kind: "pad", net: end.net, what: `${end.spec}'s pad`, pad }, label: end.spec }
  }
  const p = pointOf(ask.at)
  if (!p) return "each via needs at (x, y in mm) or pin"
  const label = at(p)
  const under = copperUnder(project, p, span)
  if (under.kind === "via") return `${label}: there is a via there already, ${under.what}`
  if (under.net === "short") return `${label} is on ${under.what}, which shorts two nets`
  if (under.kind === "pad" && under.pad!.holeDiameter) return `${label} is on ${under.what}, a through-hole pad on every layer already`
  if (under.kind === "pad" && !project.rules.viaInPad) return `${label} is on ${under.what}: ${VIA_IN_PAD}`
  const owns = under.kind === "pad" || under.kind === "trace"
  if (owns && net && under.net && under.net !== net) return `${label} is on ${under.what}, of ${under.net}, not ${net}`
  const n = (owns && under.net) || net || under.net
  if (!n) return under.kind === "none" ? `${label} is on no copper: give net, or put it on a pad, trace or pour of its net` : `${label} is on ${under.what}, which is on no net: give net`
  return { at: p, net: n, under, label }
}

/** The open connections left on these nets, said as draw_trace says them. */
const openLeft = (project: Project, nets: string[]) => {
  const conn = getConnectivity(project)
  const ratsnest = getPcbAnalysis(project).ratsnest
  return [...new Set(nets)]
    .map((name) => {
      const id = conn.nets.find((n) => n.name === name)?.id
      const left = ratsnest.filter((r) => r.netId === id).length
      return `${name} has ${left ? `${left} open connection(s) left` : "no open connections left"}.`
    })
    .join(" ")
}

const MAX_SNAP = 1
const SNAP_STEP = 0.05

const placeViasTool: PcbToolSpec = {
  name: "place_vias",
  description:
    "Put vias on the board by themselves, one or many: a pin, trace or pour taken to another layer, or stitching. Each at a point (at: x, y in mm) or at a pin's pad centre (pin; via-in-pad only if the rules allow it). It takes the net of the pad, trace or pour it sits on and joins it with no trace; on no copper, give net. Size: its net class's, or diameter and drill; layers [from, to] for a blind or buried via. Checked like draw_trace's copper: a refused via is not placed and the reply names what is in the way; the others are. snap_mm (up to 1) moves a refused one to the nearest clear spot on the same copper. lock keeps them through route_pcb clear. fence instead of vias lays a via fence: vias of net (default ground) each side of traces (along: trace ids or net names; sides) or inside the board edge (along: [\"edge\"]), every pitch mm, gap mm from the copper or edge, skipping spots that break clearance or miss a pour of the net. They share a fence id, kept by route_pcb clear; remove_fence takes it.",
  input_schema: {
    type: "object",
    properties: {
      vias: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          properties: {
            at: { type: "array", items: { type: "number" } },
            pin: { type: "string" },
          },
        },
      },
      net: { type: "string" },
      layers: { type: "array", items: { type: "string" } },
      diameter: { type: "number" },
      drill: { type: "number" },
      snap_mm: { type: "number" },
      lock: { type: "boolean" },
      fence: {
        type: "object",
        properties: {
          along: { type: "array", items: { type: "string" } },
          pitch: { type: "number" },
          gap: { type: "number" },
          sides: { type: "string", enum: ["both", "left", "right"] },
        },
      },
      remove_fence: { type: "string" },
    },
  },
  run: (project, input) => {
    if (typeof input.remove_fence === "string") {
      const r = removeViaFence(project, input.remove_fence.trim())
      return r.removed ? ok(r.project, `Removed the via fence ${input.remove_fence}: ${r.removed} vias.`, "Removed a via fence") : fail(project, `No via fence has id ${input.remove_fence}`)
    }
    if (input.fence !== undefined) return viaFenceTool(project, input)
    // One via given without the list, as agents give it.
    const asks = (Array.isArray(input.vias) ? input.vias : input.at !== undefined || input.pin !== undefined ? [{ at: input.at, pin: input.pin }] : []) as { at?: unknown; pin?: unknown }[]
    if (!asks.length) return fail(project, "Give vias, a list of {at: [x, y]} or {pin: \"C1.2\"}")
    const net = typeof input.net === "string" ? input.net.trim() : ""
    const { has, hint } = netNames(project)
    if (net && !has(net)) return fail(project, `No net named ${net}.${hint(net)}`)
    const all = copperLayers(project.board)
    let kind: Pick<Via, "kind" | "from" | "to"> = {}
    if (input.layers !== undefined) {
      const ls = (input.layers as string[]).map((l) => String(l).trim())
      if (ls.length !== 2 || ls[0] === ls[1] || !ls.every((l) => (all as string[]).includes(l))) return fail(project, `layers is two of ${all.join(", ")}, the via's ends`)
      kind = viaBetween(project.board, ls[0] as CopperLayer, ls[1] as CopperLayer)
      if (kind.kind && project.rules.blindBuriedViasAllowed === false) return fail(project, "The design rules allow no blind or buried vias: leave layers out for a via through the board")
    }
    const span = viaLayers(project.board, kind)
    const snap = typeof input.snap_mm === "number" ? Math.min(Math.max(input.snap_mm, 0), MAX_SNAP) : 0
    const lock = input.lock === true
    let current = project
    const placed: string[] = []
    const refused: string[] = []
    const nets: string[] = []
    for (const ask of asks) {
      const spot = viaSpot(current, ask ?? {}, net, span)
      if (typeof spot === "string") {
        refused.push(spot)
        continue
      }
      const size = classValues(current.rules, spot.net)
      const diameter = typeof input.diameter === "number" ? round(input.diameter, 4) : size.viaDiameter
      const drill = typeof input.drill === "number" ? round(input.drill, 4) : size.viaDrill
      if (!(drill > 0 && drill < diameter)) {
        refused.push(`${spot.label}: the drill (${len(drill)} mm) must be smaller than the diameter (${len(diameter)} mm)`)
        continue
      }
      const base = current
      const tryAt = (p: Vec2) => {
        const via: Via = { id: uid("v"), x: round(p.x, 4), y: round(p.y, 4), diameter, drill, routedNet: spot.net, ...kind, ...(lock ? { locked: true } : {}) }
        const next = { ...base, updatedAt: Date.now(), vias: [...base.vias, via] }
        return { project: next, via, bad: holesNamed(base, errorsAdded(base, next, VIA_ERRORS), [{ at: p, drill, what: "Its hole" }]) }
      }
      let made = tryAt(spot.at)
      let moved = 0
      if (made.bad.length && snap > 0) {
        // The nearest spot within snap_mm on the same copper (the same pad, a trace or pad of the net, the pour), cheap checks first.
        const keeps = (q: Vec2) => {
          const u = copperUnder(base, q, span)
          if (u.kind === "via") return false
          if (spot.under.kind === "pad") return !!u.pad && u.pad.componentId === spot.under.pad!.componentId && u.pad.pin === spot.under.pad!.pin
          if (spot.under.kind === "trace") return (u.kind === "trace" || u.kind === "pad") && u.net === spot.net
          if (spot.under.kind === "pour") return u.net === spot.net
          return u.kind === "none" || u.kind === "pour" || u.net === spot.net
        }
        const smd = base.rules.viaInPad ? [] : base.components.flatMap((c) => (c.pcb.placed && onBoard(c) ? pcbPads(c).filter((p) => !p.holeDiameter) : []))
        const steps = Math.floor(snap / SNAP_STEP + 1e-9)
        const around: { p: Vec2; d: number }[] = []
        for (let i = -steps; i <= steps; i++) {
          for (let j = -steps; j <= steps; j++) {
            const d = Math.hypot(i, j) * SNAP_STEP
            if (d > 0 && d <= snap + 1e-9) around.push({ p: { x: round(spot.at.x + i * SNAP_STEP, 3), y: round(spot.at.y + j * SNAP_STEP, 3) }, d })
          }
        }
        around.sort((a, b) => a.d - b.d)
        let tries = 0
        for (const { p, d } of around) {
          if (!keeps(p) || holesNear(base, p, drill).length || smd.some((pad) => pointPadDistance(p, pad) < drill / 2)) continue
          if (obstaclesAtVia(base, { ...p, diameter }, spot.net, 1, span).length) continue
          const t = tryAt(p)
          if (!t.bad.length) {
            made = t
            moved = d
            break
          }
          if (++tries >= 6) break
        }
      }
      if (made.bad.length) {
        const hits = obstaclesAtVia(base, made.via, spot.net, 4, span)
        refused.push(
          `${spot.label}: ${made.bad.slice(0, 3).map(sentence).join(" ")}${hits.length ? ` It ${hits.join("; ")}.` : ""}${snap > 0 ? ` No clear spot on the same copper within ${len(snap)} mm.` : " snap_mm moves it to the nearest clear spot."}`,
        )
        continue
      }
      current = made.project
      nets.push(spot.net)
      const v = made.via
      const on = spot.under.kind === "pad" ? `in ${spot.under.what}` : spot.under.kind === "none" ? "on no copper yet: draw_trace from it" : `on ${spot.under.what}`
      const span2 = kind.kind ? `, ${kind.kind} ${kind.from} to ${kind.to}` : ""
      placed.push(`${v.id} at ${at(v)}${ask.pin !== undefined ? ` (${spot.label})` : ""}, ${spot.net}, ${len(diameter)}/${len(drill)} mm${span2}${lock ? ", locked" : ""}, ${on}${moved ? `; moved ${len(round(moved, 3))} mm from ${at(spot.at)}, the nearest clear spot` : ""}`)
    }
    if (!placed.length) return fail(project, `No via placed. ${refused.join(" ")}`)
    const tail = refused.length ? `\nNot placed: ${refused.join(" ")}` : ""
    return ok(current, `Placed ${placed.length} via${placed.length > 1 ? "s" : ""}:\n${placed.join("\n")}\n${openLeft(current, nets)}${tail}`, `Placed ${placed.length} via${placed.length > 1 ? "s" : ""}${refused.length ? ` (${refused.length} refused)` : ""}`)
  },
}

const moveViaTool: PcbToolSpec = {
  name: "move_via",
  description:
    "Move a via by its id to (x, y in mm) or by (dx, dy), the ends of the traces on it dragged along. Checked like place_vias.",
  input_schema: {
    type: "object",
    properties: {
      id: { type: "string" },
      to: { type: "array", items: { type: "number" } },
      by: { type: "array", items: { type: "number" } },
    },
    required: ["id"],
  },
  run: (project, input) => {
    const id = String(input.id).trim()
    const v = project.vias.find((x) => x.id === id)
    if (!v) return fail(project, `No via with id ${id}: get_design with copper true lists them`)
    const to = pointOf(input.to)
    const by = pointOf(input.by)
    if (!to === !by) return fail(project, "Give to (x, y in mm) or by (dx, dy), one of them")
    const dest = to ? { x: round(to.x, 4), y: round(to.y, 4) } : { x: round(v.x + by!.x, 4), y: round(v.y + by!.y, 4) }
    if (samePoint(dest, v)) return ok(project, `Via ${id} is at ${at(v)} already.`, "Moved nothing")
    const net = copperNetNames(project)(getPcbAnalysis(project).viaNet.get(v.id)) ?? v.net ?? v.routedNet ?? ""
    // The traces that end (or bend) on the via follow it.
    const dragged = project.traces.filter((t) => t.points.some((p) => samePoint(p, v)))
    const traces = project.traces.map((t) => (dragged.includes(t) ? { ...t, points: t.points.map((p) => (samePoint(p, v) ? dest : p)) } : t))
    const next = { ...project, updatedAt: Date.now(), traces, vias: project.vias.map((x) => (x.id === id ? { ...x, ...dest } : x)) }
    const without = { ...project, vias: project.vias.filter((x) => x.id !== id) }
    const bad = holesNamed(without, errorsAdded(project, next, VIA_ERRORS), [{ at: dest, drill: v.drill, what: "Its hole" }])
    if (bad.length) {
      const hits = net ? obstaclesAtVia(without, { ...dest, diameter: v.diameter }, net, 4, viaLayers(project.board, v)) : []
      const along = net ? dragged.flatMap((t) => obstaclesAlong(project, { points: traces.find((x) => x.id === t.id)!.points, width: t.width, layer: t.layer }, net, 2).map((h) => `trace ${t.id} ${h}`)) : []
      const named = [...hits.map((h) => `the via ${h}`), ...along]
      return fail(project, `Not moved to ${at(dest)}: ${bad.slice(0, 3).map(sentence).join(" ")}${named.length ? ` In the way: ${named.join("; ")}.` : ""} Pick another spot, or place_vias with snap_mm for the nearest clear one.`)
    }
    const ends = dragged.length ? `, with the ${dragged.length === 1 ? "trace" : `${dragged.length} traces`} on it (${dragged.map((t) => t.id).join(", ")})` : ""
    return ok(next, `Moved via ${id} from ${at(v)} to ${at(dest)}${ends}.${net ? ` ${openLeft(next, [net])}` : ""}`, `Moved via ${id}`)
  },
}

// ---------- get_design copper ----------

/**
 * The board's copper as numbers, for get_design: each trace (id, net, layer, width, corners) and via (id, net, place, size), of these nets
 * and touching this box when given. Models read via positions off look's picture ("these are estimates"), and clear_routing at missed
 * them 22 times in a month (December 2026).
 */
export function copperRows(project: Project, scope: { nets?: ReadonlySet<string>; box?: Box | null }) {
  const analysis = getPcbAnalysis(project)
  const nameOf = copperNetNames(project)
  const { nets, box } = scope
  const r3 = (n: number) => round(n, 3)
  const traces = project.traces.flatMap((t) => {
    const net = nameOf(analysis.traceNet.get(t.id)) ?? t.net ?? null
    if (nets && !nets.has(net ?? "")) return []
    if (box && !t.points.some((p) => pointInBox(p, box, t.width / 2)) && !polylineSegments(t.points).some(([a, b]) => segmentCrossesBox(a, b, box))) return []
    return [{ id: t.id, net, layer: t.layer, width: t.width, points: t.points.map((p) => [r3(p.x), r3(p.y)]), ...(t.locked && { locked: true }) }]
  })
  const vias = project.vias.flatMap((v) => {
    const net = nameOf(analysis.viaNet.get(v.id)) ?? v.net ?? v.routedNet ?? null
    if (nets && !nets.has(net ?? "")) return []
    if (box && !pointInBox(v, box, v.diameter / 2)) return []
    return [{ id: v.id, net, x: r3(v.x), y: r3(v.y), diameter: v.diameter, drill: v.drill, ...(v.kind && { layers: [v.from, v.to] }), ...(v.net && { stitching: true }), ...(v.locked && { locked: true }), ...(v.fence && { fence: v.fence }) }]
  })
  return { traces, vias }
}

// ---------- pcb_text ----------

/** A text layer as agents name it ("top", "silkscreen_top", "bottom silk") in KiCad's terms: refused 9 times in a week as no layer. */
function textLayerName(raw: string): string {
  const t = raw.trim()
  const k = t.toLowerCase().replace(/[\s_-]+/g, " ")
  if (/^(top|front|f)( (silk|silkscreen|silk screen|overlay))?$|^(silk|silkscreen|overlay) (top|front)$|^f silkscreen$/.test(k)) return "F.SilkS"
  if (/^(bottom|back|b)( (silk|silkscreen|silk screen|overlay))?$|^(silk|silkscreen|overlay) (bottom|back)$|^b silkscreen$/.test(k)) return "B.SilkS"
  if (/^(top|front) (copper|cu)$/.test(k)) return "F.Cu"
  if (/^(bottom|back) (copper|cu)$/.test(k)) return "B.Cu"
  if (/^(top|front) fab(rication)?$/.test(k)) return "F.Fab"
  if (/^(bottom|back) fab(rication)?$/.test(k)) return "B.Fab"
  return t
}

const pcbTextTool: PcbToolSpec = {
  name: "pcb_text",
  description:
    "Put text on the board, as the PCB editor's text tool does (a connector's A, B, C, a board name, a version): x, y its middle, size its height, 1 mm by default. layer F.SilkS by default, B.SilkS (mirrored), F.Fab or copper (F.Cu, B.Cu), which may not touch another net. With id (get_design lists board texts), change, move or remove it. With refs, the parts' designators on the silkscreen instead (field value: their value text, where they have one): alone, where each is; x, y (one part), size, rotation, layer (silkscreen or fab), hidden true or false, remove hides it, reset places it for you again (and drops the part's other texts, its value and fab texts too). A designator is the part's reference: rename with update_component new_ref.",
  input_schema: {
    type: "object",
    properties: {
      text: { type: "string" },
      x: { type: "number" },
      y: { type: "number" },
      size: { type: "number" },
      layer: { type: "string" },
      rotation: { type: "number", description: "Degrees counter-clockwise" },
      id: { type: "string" },
      remove: { type: "boolean" },
      refs: { type: "array", items: { type: "string" }, description: "Designators of parts, e.g. [\"R1\", \"C3\"]" },
      field: { type: "string", enum: ["designator", "value"] },
      hidden: { type: "boolean" },
      reset: { type: "boolean" },
    },
  },
  run: (project, input) => {
    const id = typeof input.id === "string" ? input.id.trim().replace(/^x:/, "") : ""
    const layer = typeof input.layer === "string" ? textLayerName(input.layer) : undefined
    if (layer !== undefined && (!isTextLayer(layer) || layer === "Edge.Cuts")) return fail(project, `${layer} is not a layer for text: F.SilkS, B.SilkS, F.Fab, B.Fab, F.Cu, B.Cu, ...`)
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
    const size = num(input.size)
    if (size !== undefined && !(size >= 0.3 && size <= 20)) return fail(project, "size must be between 0.3 and 20 mm")
    if (input.refs !== undefined) {
      if (id) return fail(project, "Give id for a board text or refs for parts' designators, not both")
      return partTextTool(project, input, layer, size)
    }
    let next: Project
    let what: string
    let on: string
    if (id) {
      const t = (project.texts ?? []).find((x) => x.id === id)
      if (!t) return fail(project, `There is no board text ${id}; get_design lists them`)
      if (input.remove === true) return ok(removeBoardTexts(project, [id]), `Removed the text "${t.text}".`, "Removed a board text")
      on = layer ?? t.layer
      next = updateBoardTexts(project, [id], {
        ...(typeof input.text === "string" ? { text: input.text } : {}),
        ...(num(input.x) !== undefined ? { x: num(input.x) } : {}),
        ...(num(input.y) !== undefined ? { y: num(input.y) } : {}),
        ...(size !== undefined ? { size, w: null, thickness: defaultTextStyle(on).thickness * (size / defaultTextStyle(on).size) } : {}),
        ...(layer !== undefined ? { layer, mirror: layer.startsWith("B.") } : {}),
        ...(num(input.rotation) !== undefined ? { rot: num(input.rotation) } : {}),
      })
      what = `Changed the text "${typeof input.text === "string" ? input.text : t.text}" (id ${id})`
    } else {
      const text = typeof input.text === "string" ? input.text : ""
      if (!text.trim()) return fail(project, "Give the text")
      if (num(input.x) === undefined || num(input.y) === undefined) return fail(project, "Give x and y, the text's middle")
      on = layer ?? "F.SilkS"
      const style = defaultTextStyle(on)
      const height = size ?? style.size
      const made = addBoardText(project, { layer: on, text, x: num(input.x)!, y: num(input.y)!, rot: num(input.rotation) ?? 0, size: height, thickness: round(style.thickness * (height / style.size), 4), ...(on.startsWith("B.") ? { mirror: true as const } : {}) })
      next = made.project
      what = `Put "${text}" on ${on} at (${num(input.x)}, ${num(input.y)}), ${len(height)} mm tall (id ${made.text.id})`
    }
    if (textLayerKind(on) === "copper") {
      const bad = errorsAdded(project, next, COPPER_ERRORS)
      if (bad.length) return fail(project, `Not placed: ${bad.slice(0, 3).join(" ")} Move it clear of other copper, or put it on silkscreen.`)
    }
    return ok(next, `${what}.`, id ? "Changed a board text" : "Added a board text")
  },
}

/**
 * pcb_text with refs: a part's designator (or its value text) on the board. The editor places a designator beside its part (`model/silk.ts`) until
 * the part is given texts of its own; a change here gives it one where the editor had it (`withDesignatorText`, the Inspector's "Place designator
 * by hand"), and reset hands it back. An assistant asked to clean up a board's silkscreen could reach board text only, and said it could not.
 */
function partTextTool(project: Project, input: Record<string, unknown>, layer: string | undefined, size: number | undefined): ToolOutcome {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
  const field = input.field === undefined || input.field === "designator" || input.field === "reference" ? "reference" : input.field === "value" ? "value" : null
  if (!field) return fail(project, "field is designator (the default) or value")
  const what = field === "reference" ? "designator" : "value text"
  if (typeof input.text === "string") return fail(project, field === "reference" ? "A designator shows the part's reference: rename the part with update_component new_ref" : "A value text shows the part's value: change it with update_component")
  if (layer !== undefined && textLayerKind(layer) !== "silk" && textLayerKind(layer) !== "fab") return fail(project, `A ${what} goes on the silkscreen or fab layers (F.SilkS, B.SilkS, F.Fab, B.Fab), not ${layer}`)
  const names = (Array.isArray(input.refs) ? input.refs : [input.refs]).flatMap((r) => (typeof r === "string" && r.trim() ? [r.trim()] : []))
  if (!names.length) return fail(project, "Give the parts' designators in refs, e.g. [\"R1\", \"C3\"]")
  const missing = names.filter((r) => !findByRef(project, r))
  if (missing.length) return fail(project, `There is no part ${missing.join(", ")}; get_design lists them`)
  const parts = [...new Map(names.map((r) => findByRef(project, r)!).map((c) => [c.id, c])).values()]
  const x = num(input.x)
  const y = num(input.y)
  const rot = num(input.rotation)
  if ((x !== undefined || y !== undefined) && parts.length > 1) return fail(project, `Give x and y for one part at a time: they place its ${what}'s middle`)
  const hide = input.remove === true ? true : typeof input.hidden === "boolean" ? input.hidden : undefined
  const reset = input.reset === true
  const placing = x !== undefined || y !== undefined || size !== undefined || rot !== undefined || layer !== undefined
  const changes = placing || hide !== undefined
  if (reset && changes) return fail(project, `reset gives the ${what} back to the editor's placement: give it alone`)
  if (reset && field === "value") return fail(project, "reset is for designators")

  let next = project
  const count = () => copperCount(next.board)
  /** Where the part's text is now, said as get_design would. */
  const describe = (c: ComponentInstance): string => {
    const now = next.components.find((p) => p.id === c.id)!
    const index = now.texts?.findIndex((t) => t.kind === field) ?? -1
    if (index < 0) {
      if (field === "value" || now.texts) return `${c.ref} has no ${what} on the board`
      const d = getDesignators(next).get(c.id)
      return d ? `${c.ref}: designator placed for you on ${d.side === "bottom" ? "B" : "F"}.SilkS at (${len(d.x)}, ${len(d.y)}), ${len(d.size)} mm${d.rot ? `, angle ${d.rot}` : ""}` : `${c.ref} has no designator on the board`
    }
    const t = partTextWorld(now, now.texts![index], index, count())
    return `${c.ref}: ${what} on ${t.layer} at (${len(round(t.x, 3))}, ${len(round(t.y, 3))}), ${len(round(t.size, 3))} mm${t.drawRot ? `, angle ${len(round(t.drawRot, 2))}` : ""}${t.hidden ? ", hidden" : ""}`
  }

  const done: string[] = []
  const refused: string[] = []
  for (const c of parts) {
    if (!isPhysical(findPart(c.partId))) {
      refused.push(`${c.ref} has nothing on the board`)
      continue
    }
    if (!c.pcb.placed) {
      refused.push(`${c.ref} is not placed on the board yet`)
      continue
    }
    if (reset) {
      if (!c.texts) refused.push(`${c.ref}'s designator is already placed for you`)
      else {
        const dropped = c.texts.filter((t) => t.kind !== "reference").length
        next = resetPartTexts(next, c.id)
        done.push(`${describe(c)}${dropped ? ` (its ${dropped} other text${dropped > 1 ? "s" : ""} went with it)` : ""}`)
      }
      continue
    }
    if (!changes) {
      done.push(describe(c))
      continue
    }
    if (field === "reference" && !c.texts) {
      if (!getDesignators(next).get(c.id)) {
        refused.push(`${c.ref} has no designator on the board`)
        continue
      }
      // A designator the editor places is shown already: showing it leaves it the editor's, to be placed again as the board changes.
      if (!placing && hide === false) {
        done.push(describe(c))
        continue
      }
      next = withDesignatorText(next, c.id)
    }
    const now = next.components.find((p) => p.id === c.id)!
    const index = now.texts?.findIndex((t) => t.kind === field) ?? -1
    if (index < 0) {
      refused.push(`${c.ref} has no ${what} on the board`)
      continue
    }
    const text = partTextWorld(now, now.texts![index], index, count())
    const style = defaultTextStyle(layer ?? text.layer)
    next = updatePartText(next, c.id, index, {
      ...(x !== undefined ? { x } : {}),
      ...(y !== undefined ? { y } : {}),
      ...(rot !== undefined ? { rot } : {}),
      ...(size !== undefined ? { size, w: null, thickness: round(style.thickness * (size / style.size), 4) } : {}),
      ...(layer !== undefined ? { layer, mirror: layer.startsWith("B.") } : {}),
      ...(hide !== undefined ? { hide } : {}),
    })
    done.push(describe(c))
  }
  if (!done.length) return fail(project, `${refused.join(". ")}.`)
  const result = `${done.join(". ")}.${refused.length ? ` Not changed: ${refused.join(". ")}.` : ""}`
  if (!changes && !reset) return ok(project, result, `Read ${parts.length > 1 ? "designators" : `${parts[0].ref}'s ${what}`}`)
  const n = done.length > 1 ? `${done.length} ${what}s` : `a ${what}`
  const summary = reset ? `Placed ${n} for you again` : hide === true ? `Hid ${n}` : !placing ? `Showed ${n}` : `Changed ${n}`
  return ok(next, result, summary)
}

export const pcbToolSpecs: PcbToolSpec[] = [placePartsTool, setNetWidthTool, setNetClassTool, setClearanceRuleTool, clearRoutingTool, drawTraceTool, placeViasTool, moveViaTool, pcbTextTool]

/** Activity labels of these tools, for the transcript. */
export function pcbToolLabel(name: string, input: Record<string, unknown>): string | null {
  switch (name) {
    case "place_parts": {
      const refs = Array.isArray(input.placements) ? (input.placements as { ref?: unknown }[]).map((p) => String(p.ref ?? "")).filter(Boolean) : []
      return `Placing ${refs.length ? refs.slice(0, 4).join(", ") + (refs.length > 4 ? "..." : "") : "parts"} on the PCB`
    }
    case "set_net_width":
      return `Setting trace width on ${Object.keys((input.widths ?? {}) as object).join(", ") || "nets"}`
    case "clear_routing":
      return "Clearing routing"
    case "set_net_class":
      return `${input.remove === true ? "Removing" : "Setting"} the net class ${String(input.name ?? "")}`.trim()
    case "set_clearance_rule": {
      const what = Array.isArray(input.nets) ? (input.nets as unknown[]).map(String).join(" and ") : typeof input.ref === "string" ? `${input.ref}'s pads` : ""
      return what ? `${input.remove === true ? "Removing" : "Setting"} the clearance between ${what}` : "Reading the clearance rules"
    }
    case "draw_trace":
      return input.net === undefined && input.from !== undefined
        ? `Drawing a trace from ${String(input.from)}${input.to !== undefined ? ` to ${String(input.to)}` : ""}`
        : `Drawing a trace of ${String(input.net ?? "a net")}`
    case "place_vias": {
      const n = Array.isArray(input.vias) ? input.vias.length : 1
      return `Placing ${n} via${n === 1 ? "" : "s"}`
    }
    case "move_via":
      return `Moving via ${String(input.id ?? "")}`.trim()
    case "pcb_text": {
      if (input.refs !== undefined) {
        const refs = (Array.isArray(input.refs) ? input.refs : [input.refs]).map(String)
        const who = refs.slice(0, 4).join(", ") + (refs.length > 4 ? "..." : "")
        const field = input.field === "value" ? "value text" : "designator"
        const changing = ["x", "y", "size", "rotation", "layer", "hidden", "remove"].some((k) => input[k] !== undefined)
        if (input.reset === true) return `Placing ${who}'s ${field} for you again`
        if (!changing) return `Reading ${who}'s ${field}`
        return `${input.remove === true || input.hidden === true ? "Hiding" : "Changing"} ${who}'s ${field}`
      }
      return input.remove === true ? "Removing a board text" : typeof input.text === "string" ? `Putting "${input.text}" on the board` : "Changing a board text"
    }
    default:
      return null
  }
}
