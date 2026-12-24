import { FlipHorizontal2, RotateCw } from "lucide-react"
import { resolvedComponents } from "../../model/ruleAreas"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  boxesOverlap,
  chamferedElbow,
  closestPointOnSegment,
  normBox,
  pointInBox,
  pointSegmentDistance,
  normalizeAngle,
  round,
  samePoint,
  snapPoint,
  type Box,
} from "../../lib/geometry"
import { findPart } from "../../model/library"
import { pcbCourtyard, pcbSilk, type WorldPad } from "../../model/instances"
import { addTrace, autoPlacePcb, netTraceWidth, unplacedParts, updateComponent } from "../../model/ops"
import { mountingHoles, mountingHoleSelectionId } from "../../model/board"
import { addOutlinePaths, addOutlineShape, addSlot, moveOutlineArcMid, moveOutlineVertex, nearestOutlineSeg, outlineSelectionId, parseOutlineSelectionId, pathVertices, removeOutlinePath, slotPath, splitOutlineSeg, toggleOutlineArc, translateOutlinePath } from "../../model/outlineOps"
import { pathsSvgPath, segEnd, segStart, type ShapePath } from "../../model/shapes"
import { outlineGeometry, pointInRing } from "../../model/outline"
import { BOARD_OWNER, pointPadDistance, segmentPadDistance, type CopperItem, type PcbAnalysis } from "../../model/pcb"
import { addDimension, expandToGroups, groupSelection, topGroup, touchesGroup } from "../../model/boardObjects"
import { moveObjects, selectionBounds } from "../../model/groupMoves"
import { BOARD_SHAPE_OWNER, worldShapes, type WorldShape } from "../../model/shapeItems"
import { shapeLayerInfo } from "../../model/shapeLayers"
import { textLayerKind } from "../../model/texts"
import { addGraphic, moveGraphics } from "../../model/shapeOps"
import { addBoardText, movePartTexts, moveBoardTexts } from "../../model/textOps"
import { boardTextId, dimensionWorldText, parseTextId } from "../../model/texts"
import { imageSize } from "../../model/boardObjects"
import { imageState, imageUrl } from "../../store/imageFiles"
import { useImages } from "../../store/useImages"
import { buildDimension, DIMENSION_TOOL_KEY, dimensionClicks, dimensionHint, imagesAt, imageShown, marqueeBoardObjects } from "./boardObjectEditing"
import { groupSelected, ungroupSelected } from "./groupActions"
import { dimensionShapes } from "../../model/dimensions"
import { formatLength, nextPreferredWidth } from "../../model/rules"
import { designatorStrokes, getDesignators, SILK_WIDTH, type Designator } from "../../model/silk"
import type { ZoneFill } from "../../model/pour"
import type { ComponentInstance, CopperLayer, Project, ReferenceImage, Trace, Vec2, Via, Zone } from "../../model/types"
import { DRAG_FOLLOW_ITEMS, getConnectivity, getLiveAnalysis, useFillTick } from "../../store/analysis"
import { reportPointer, reportViewport, stopFollowing } from "../../store/presence"
import { isCreatedHere, projectApi, useProjectStore } from "../../store/projectStore"
import { copperShown, cycleOtherLayers, selectionIds, uiApi, useUi } from "../../store/uiStore"
import { openFenceDialog, useFenceUi, type FencePreview } from "../../store/fenceUi"
import { deleteZoneHoles, startZoneCutout } from "../../panels/cutoutActions"
import { takesCutout } from "../../model/zoneCutouts"
import { zoneBox } from "../../model/zones"
import { PeerCursors, PeerSelections } from "../PeerLayer"
import { clampLayer, copperLayers, layerLabel, layerOfKicadName, viaLayers } from "../../model/stack"
import { arcOf, closestPointOnArc, isArcTrace, pointArcDistance } from "../../model/arcTracks"
import { makeArcTrace, makeVia, moveArcPoint, moveVias, nextCopperLayer } from "../../model/layerOps"
import { litTrack, selectedTrack, traceD } from "./traceGraphics"
import { dragSegment, dragVertex, planSegmentDrag, planVertexDrag, snapSegmentMove, type SegmentDrag, type VertexDrag } from "../../model/traceDrag"
import { applyShove, placeVia, samePush, type Head, type RouteSpec, type ShoveState, type ShoveWorld } from "../../model/shove"
import { withPartZones } from "../../model/partZones"
import { dropCorners, fixHead, headTo, newRun, openRoute, piecesOn, pushedDrag, stageOf, worldOf, type RouteRun, type RouteSession } from "./interactiveRoute"
import { pairEnd, pairSkew, pairSpecOf, startPair, type PairRouting } from "./pairRouting"
import { pairHead, pairTraces, type PairHead } from "../../model/shove/pair"
import { pathLength } from "../../model/shove/geom"
import type { PairPads, PairPaths } from "../../model/pairRoute"
import { hitIndex, netCopper } from "./hitIndex"
import { stitchingVias, viaShown } from "./viaRoles"
import { byOpacity, fadedPaths, mergedPaths, padPaths, ratsnestPaths, viaPaths, type PathPiece } from "./boardPaths"
import { CanvasHint } from "../schematic/SchematicEditor"
import { PointMark, ShapeDraw, shapeLayerColor } from "./ShapeGraphics"
import { worldPoints } from "../../model/pcbPoints"
import { TextDraw, textSide } from "./TextGraphics"
import { defaultTextStyle, marqueeTexts, movableTexts, textIds, textsAt, TEXT_TOOL_KEY, visibleTexts } from "./textEditing"
import {
  addDrawPoint,
  buildShape,
  defaultDrawWidth,
  drawToolForKey,
  EDGE_CUTS_LAYER,
  graphicIds,
  isDrawTool,
  marqueeShapes,
  previewShape,
  shapesAt,
  visibleShapes,
  type DrawTool,
  type ShapeVisibility,
} from "./shapeEditing"
import { copperColor, copperLook, netCopperLook, netPadColor, netRatsnestColor, netViaColor, otherSideOpacity, PCB, type CopperLook } from "../theme"
import { netLooks, netLooksById, shownRatsnest } from "../../model/netColors"
import { addZoneCutout } from "../../model/zoneCutouts"
import { addZone, deleteZoneCorner, insertZoneCorner, makeZone, moveZone, moveZoneHole, setZoneCorner } from "../../model/zoneOps"
import { OtherZoneFills, ZoneOutlines, ZonePreview } from "./ZoneDraw"
import { nonCopperFills } from "../../model/nonCopperFill"
import { closesPolygon, cornerAt, holesAt, KEEPOUT_TOOL_KEY, midpointAt, parseZoneHoleSelectionId, PLACEMENT_TOOL_KEY, selectedZoneHoles, selectedZoneIds, zoneHoleRings, zoneHoleSelectionId, zonesAt, zoneSelectionId, ZONE_TOOL_KEY } from "./zoneEditing"
import { boardLengths, standingWords, targetWords } from "./lengthReadout"
import { tuneAt, useTune } from "./tuneTool"
import { trackLength } from "../../model/netLengths"
import type { SchematicConnectivity } from "../../model/connectivity"
import { defaultPlacement } from "../../model/placementAreas"
import { Tooltip } from "../../ui/Tooltip"
import { hasTextSelection, screenBox, toScreen, toWorld, Viewport, type StillLayer, type ViewportHandle, type ViewportPointerEvent, type ViewTransform } from "../viewport"
import { isTyping } from "../../ui/keys"
import { onBoard } from "../../model/partFlags"
import { padItemIndex, padSelectionId, parsePadSelectionId, selectedPad } from "../../model/padSelection"
import { PickMenu, pickRows, type PickRow } from "./PickMenu"
import { menuEntries, PcbContextMenu, type MenuEntry, type MenuTarget } from "./PcbContextMenu"
import { BoardFind } from "./FindBox"
import { deleteSelected, flipBoardView, flipSelected, partsOf, pcbGrid, quarterTurn, registerBoardFit, rotateSelected, stepActiveLayer } from "./pcbActions"
import { labelTransform, layerDrawOrder, readableText } from "./bottomView"
import { AT_LEFT, AT_MIDDLE, AT_RIGHT } from "../../ui/canvasInset"
import { boxMiddle, placedBox, placeSelection } from "../../model/boardCopy"
import { copyBoardSelection, duplicateBoardSelection, hasBoardClip, pasteBoardClip, registerBoardPaste, tellNotes } from "./boardClipboard"
import { ArrayDialog } from "./ArrayDialog"

/** The snap grid a PCB view starts with (mm); the one in use is the user's choice, `settings.pcbGrid` (`pcbGrid`). */
export const PCB_GRID = 0.25

export type Hit =
  /** `index` is the pad's in `pcbPads`, which its selection id names (`padSelectionId`): a click on a pad picks its part, the double-click list the pad. */
  | { type: "pad"; pad: WorldPad; netId: string | null; index: number }
  | { type: "via"; id: string; at: Vec2 }
  /** One of the board's corner mounting holes, by its id (`mountingHoles`). */
  | { type: "hole"; id: string }
  /** `seg` is the segment the point is on (its first point's index); an arc track's is 0. */
  | { type: "trace"; id: string; point: Vec2; layer: CopperLayer; seg: number }
  | { type: "component"; id: string }
  /** A drawing on the board; `id` is its selection id (`g:<graphic id>`). */
  | { type: "shape"; id: string }
  /** A text, of the board or of a part; `id` is its selection id (`x:<id>`, `p:<component>:<index>`). */
  | { type: "text"; id: string }
  /** A reference image; `id` is its selection id (`i:<id>`). */
  | { type: "image"; id: string }
  | { type: "boardHandle" }
  /** A zone with a polygon, by its outline or its copper (`z:<id>`). */
  | { type: "zone"; id: string }
  /** A hole cut in a zone (#428), by its edge or anywhere inside it (`zh:<zone>:<ring>`). */
  | { type: "zoneHole"; zone: string; ring: number }
  /** A piece of the board's own outline (`o:<path>:<piece>`). */
  | { type: "outline"; path: number; seg: number }

type Mode =
  | { kind: "idle" }
  | { kind: "marquee"; start: Vec2; current: Vec2; additive: boolean }
  | { kind: "drag"; start: Vec2; ids: string[]; gids: string[]; texts: string[]; /** What `moveObjects` moves: everything in a selection that holds a group, and the dimensions and images of one that does not. */ more: string[]; /** The vias of a selection with no group, moved with their tracks' ends (`moveVias`). */ vias: string[]; moved: boolean }
  /** A dimension tool part way through: the clicks so far. */
  | { kind: "dim"; points: Vec2[] }
  /** A drawing tool part way through: the clicks so far. */
  | { kind: "draw"; tool: DrawTool; points: Vec2[] }
  | { kind: "resize"; start: Vec2 }
  /** Dragging a corner (`vertex`, `index` the corner), an arc's middle (`mid`, `index` the piece) or a whole shape of the outline (`move`). */
  | { kind: "outline"; what: "vertex" | "mid" | "move"; path: number; index: number; start: Vec2; moved: boolean }
  /** The zone or keepout tool part way through: the corners so far. */
  | { kind: "zone"; keepout: boolean; /** X20: a placement area: a rule area that keeps no one out and holds the parts of a sheet. */ placing?: boolean; points: Vec2[] }
  /**
   * Dragging a corner of a zone (`vertex`), or the whole zone (`move`); a hole of it alone when `ring` is 1 or more. `insert` is the corner added
   * from an edge's dot: each move remakes it on the drag's base before moving it, as the base has no such corner.
   */
  | { kind: "zoneEdit"; what: "vertex" | "move"; id: string; ring: number; index: number; start: Vec2; moved: boolean; insert?: { index: number; at: Vec2 } }
  /** The slot tool, one end placed. */
  | { kind: "slot"; a: Vec2 }
  /** `width` is set once W has picked a preferred width; until then the net's width applies. */
  | { kind: "route"; layer: CopperLayer; points: Vec2[]; netId: string | null; diagonalFirst: boolean; width?: number; /** X4: the next piece is an arc track; `mid` is the point on it that has been clicked (null before that). */ arc?: { mid: Vec2 | null }; /** #436: a differential pair routed together: `points` are its centreline (`pairRouting.ts`). */ pair?: PairRouting }
  /** Dragging one of the three points of a selected arc track. */
  | { kind: "arcEdit"; id: string; index: 0 | 1 | 2; moved: boolean }
  /** Dragging a segment of a straight track square to itself, its neighbours following (`model/traceDrag.ts`). */
  | { kind: "segmentDrag"; plan: SegmentDrag; start: Vec2; moved: boolean }
  /** Dragging a corner of a selected straight track. */
  | { kind: "vertexDrag"; plan: VertexDrag; moved: boolean }
  /** ⌘V: what was pasted follows the pointer from `start` until a click drops it; `made` is the board with it pasted there, `sel` what it made, turned `turn` degrees about `about` (R); `notes` what the paste left out, said at the drop. */
  | { kind: "paste"; start: Vec2; made: Project; sel: string[]; turn: number; about: Vec2; notes: string[] }

/** Whether a tool, or what is under way, draws something at the pointer (a route, a drawing, a zone, a via to place): only then does a move draw the editor again. */
const drawsAtCursor = (tool: string, m: Mode) =>
  m.kind === "route" || m.kind === "draw" || m.kind === "dim" || m.kind === "zone" || m.kind === "slot" || (m.kind === "idle" && tool !== "select")

const boardBox = (p: Project): Box => ({
  minX: p.board.x - p.board.width / 2,
  maxX: p.board.x + p.board.width / 2,
  minY: p.board.y - p.board.height / 2,
  maxY: p.board.y + p.board.height / 2,
})

/** The copper layer drawn in front: the active one, or the first shown in the stack when its copper is hidden. */
const frontLayer = (stack: readonly CopperLayer[], layer: CopperLayer, shown: (l: CopperLayer) => boolean): CopperLayer => [layer, ...stack].find(shown) ?? layer

/** With the other layers hidden (`otherLayers`), the one copper layer drawn, the only one whose copper can be picked; null when they are not hidden. */
function aloneLayer(p: Project, layer: CopperLayer): CopperLayer | null {
  const ui = uiApi()
  return ui.settings.otherLayers === "hide" ? frontLayer(copperLayers(p.board), layer, (l) => copperShown(ui, l)) : null
}

/** Whether a drawing or text layer is drawn with `front` alone: it is `front`'s copper, or of its side, or of no side (a user layer, the board's edge). */
function drawnAlone(name: string, front: CopperLayer): boolean {
  const copper = layerOfKicadName(name)
  if (copper) return copper === front
  const side = shapeLayerInfo(name)?.side
  return !side || side === front
}

/** How the analysis names a corner mounting hole's pad: this, then the hole's id. */
const BOARD_HOLE_PREFIX = `pad:${BOARD_OWNER}:`

/** What a drawing under the pointer picks: a board drawing itself, a dimension's line the dimension, a part's drawing the part. */
const shapeHit = (s: WorldShape): Hit => (s.select ? { type: "shape", id: s.select } : s.owner === BOARD_SHAPE_OWNER ? { type: "shape", id: s.id } : { type: "component", id: s.owner })

/** The parts whose own silkscreen (`pcbSilk`: their outline's lines, their automatic designator) is under the point, of the parts `takes` allows; each picks its part. */
function* partSilkHits(index: ReturnType<typeof hitIndex>, at: Vec2, tol: number, takes: (c: ComponentInstance) => boolean): Generator<Hit> {
  const near: Box = { minX: at.x - tol, minY: at.y - tol, maxX: at.x + tol, maxY: at.y + tol }
  const designators = index.designatorGrid.near(near)
  for (let k = designators.length - 1; k >= 0; k--) {
    const { c, box } = index.designators[designators[k]]
    if (takes(c) && boxesOverlap(near, box)) yield { type: "component", id: c.id }
  }
  const lines = index.silkGrid.near(near)
  for (let k = lines.length - 1; k >= 0; k--) {
    const { c, path } = index.silk[lines[k]]
    if (!takes(c)) continue
    for (let s = 0; s < path.length - 1; s++) {
      if (pointSegmentDistance(at, path[s], path[s + 1]) <= SILK_WIDTH / 2 + tol) {
        yield { type: "component", id: c.id }
        break
      }
    }
  }
}

/**
 * What is under the pointer: the first of `hitsAt`. `copper` is for a tool looking for copper to start or end on (routing, a via): the silkscreen
 * drawn over it does not hide it then.
 */
export function hitTest(p: Project, at: Vec2, tol: number, layer: CopperLayer, items: CopperItem[], fills: ZoneFill[] = [], { copper = false } = {}): Hit | null {
  for (const h of hitsAt(p, at, tol, layer, items, fills, { copper })) return h
  return null
}

/**
 * What a double click lists where several things are under it (`PickMenu`), as Altium lists the objects under a double click and KiCad clarifies a
 * selection: what a click there picks (`hitTest`, which reaches a few pixels) first, then everything under the pointer itself (within a pixel), in
 * the order a click picks them, one entry for each thing that can be selected. Everything there is offered: a via and the tracks under it, a pad
 * (`pd:`, on its own) and its part and the tracks it ends, two parts over each other, a pour under them. Not everything within a click's reach:
 * at a usual zoom a double click on the middle of a track then listed the track beside it.
 */
export function hitsUnder(p: Project, at: Vec2, tol: number, layer: CopperLayer, a: Pick<PcbAnalysis, "items" | "zoneFills">): { hit: Hit; id: string }[] {
  const { items, zoneFills: fills } = a
  const first = hitTest(p, at, tol, layer, items, fills)
  const seen = new Set<string>()
  const out: { hit: Hit; id: string }[] = []
  const add = (hit: Hit, id: string, key = id) => {
    if (seen.has(key)) return
    seen.add(key)
    out.push({ hit, id })
  }
  const owners: string[] = []
  for (const hit of [...(first ? [first] : []), ...hitsAt(p, at, tol / 3, layer, items, fills)]) {
    if (hit.type === "pad") {
      // The pad itself; its part comes where the part's body is under the pointer, or after everything when the pad is past it.
      add(hit, padSelectionId(hit.pad.componentId, hit.index))
      owners.push(hit.pad.componentId)
      continue
    }
    const id = hitSelectionId(hit)
    // A shape of the outline is listed once, by the piece the pointer is on.
    if (id) add(hit, id, hit.type === "outline" ? `o:${hit.path}` : id)
  }
  for (const c of owners) add({ type: "component", id: c }, `c:${c}`)
  return out
}

/** #433: the track the tune tool acts on under the pointer: the first track there, on any layer, the active one first (pours and silkscreen do not hide it). */
function tuneTrackAt(p: Project, at: Vec2, tol: number, layer: CopperLayer, items: CopperItem[]): Extract<Hit, { type: "trace" }> | null {
  for (const h of hitsAt(p, at, tol, layer, items, [], { copper: true })) if (h.type === "trace") return h
  return null
}

/** Everything under the pointer, in the order a click picks it: what is drawn on top first. A thing may come more than once. */
function* hitsAt(p: Project, at: Vec2, tol: number, layer: CopperLayer, items: CopperItem[], fills: ZoneFill[] = [], { copper = false } = {}): Generator<Hit> {
  const bb = boardBox(p)
  if (!p.board.outline?.paths.length && Math.hypot(at.x - bb.maxX, at.y - bb.minY) <= tol * 1.6) yield { type: "boardHandle" }
  // Only what is near the pointer is tried (`hitIndex`), in the order the whole board would be.
  const index = hitIndex(p, items)
  const near: Box = { minX: at.x - tol * 0.5, minY: at.y - tol * 0.5, maxX: at.x + tol * 0.5, maxY: at.y + tol * 0.5 }
  const ui = uiApi()
  // With the other layers hidden only what is drawn is picked: the front layer's copper, the pads and vias through it, and the parts, drawings and
  // texts of its side.
  const alone = aloneLayer(p, layer)
  const vis = shapeVisibility(alone)
  // Pads on the active layer first, then any pad.
  const pads = index.padGrid.near(near).map((i) => index.pads[i])
  for (const pass of alone ? [true] : [true, false]) {
    for (const it of pads) {
      if (pass && !it.layers.includes(alone ?? layer)) continue
      if (pointPadDistance(at, it.pad) > tol * 0.5) continue
      // The board's own corner holes are pads of no part: picked as the holes they are, as KiCad picks a mounting hole's footprint.
      if (it.pad.componentId === BOARD_OWNER) yield { type: "hole", id: it.id.slice(BOARD_HOLE_PREFIX.length) }
      else yield { type: "pad", pad: it.pad, netId: it.netId, index: padItemIndex(it.id, it.pad.componentId) }
    }
  }
  // A via the Layers menu hides is not picked: its kind (routing or stitching) is shown or hidden there.
  const kinds = () => stitchingVias(p, items)
  for (const i of index.viaGrid.near(near)) {
    const v = p.vias[i]
    if (!viaShown(ui.layers, kinds, v.id)) continue
    if (alone && !viaLayers(p.board, v).includes(alone)) continue
    if (Math.hypot(at.x - v.x, at.y - v.y) <= v.diameter / 2 + tol * 0.5) yield { type: "via", id: v.id, at: { x: v.x, y: v.y } }
  }
  // The silkscreen of the side in front is drawn over all the copper, so it is picked before a track under it, as it is seen: a part's outline,
  // designator or silkscreen text over a track picked the track. A pad or a via, small and deliberate, still comes first.
  const front = frontLayer(copperLayers(p.board), layer, (l) => copperShown(ui, l))
  if (!copper && ui.layers.silk && (front === "top" || front === "bottom")) {
    const side = front
    const silkOnly: ShapeVisibility = { ...vis, only: (name) => (!vis.only || vis.only(name)) && shapeLayerInfo(name)?.kind === "silk" && shapeLayerInfo(name)?.side === side }
    for (const text of textsAt(p, at, tol * 0.5, silkOnly)) yield { type: "text", id: text.id }
    for (const s of shapesAt(worldShapes(p), at, tol * 0.5, silkOnly)) yield shapeHit(s)
    yield* partSilkHits(index, at, tol * 0.5, (c) => c.pcb.side === side)
  }
  // Traces on a layer that is hidden cannot be picked. One the pointer is on comes before one it is only within reach of, then those on the active
  // layer, the last drawn first. At a usual zoom a click reaches past a thin track's edge to the track beside it, and the one drawn later was
  // picked, not the one under the pointer.
  const traces = index.traceGrid
    .near(near)
    .map((i) => p.traces[i])
    .filter((t) => copperShown(ui, t.layer) && (!alone || t.layer === alone))
    .sort((a, b) => (a.layer === layer ? 1 : 0) - (b.layer === layer ? 1 : 0))
  const found: { hit: Hit; on: boolean }[] = []
  for (let i = traces.length - 1; i >= 0; i--) {
    const t = traces[i]
    if (isArcTrace(t)) {
      // X4: an arc track is picked by its curve.
      const arc = arcOf(t.points)
      const d = pointArcDistance(at, arc)
      if (d <= t.width / 2 + tol * 0.5) found.push({ hit: { type: "trace", id: t.id, point: closestPointOnArc(at, arc), layer: t.layer, seg: 0 }, on: d <= t.width / 2 })
      continue
    }
    // The piece nearest the pointer, the one a drag of the track moves.
    let best = -1
    let bestD = Infinity
    for (let s = 0; s < t.points.length - 1; s++) {
      const d = pointSegmentDistance(at, t.points[s], t.points[s + 1])
      if (d < bestD) [best, bestD] = [s, d]
    }
    if (best >= 0 && bestD <= t.width / 2 + tol * 0.5) {
      found.push({ hit: { type: "trace", id: t.id, point: closestPointOnSegment(at, t.points[best], t.points[best + 1]), layer: t.layer, seg: best }, on: bestD <= t.width / 2 })
    }
  }
  for (const f of found.sort((a, b) => Number(b.on) - Number(a.on))) yield f.hit
  // Text: the text itself, board text and a part's alike.
  for (const text of textsAt(p, at, tol * 0.5, vis)) yield { type: "text", id: text.id }
  // Drawings: a board drawing is picked itself, a part's drawing picks the part.
  const shapes = worldShapes(p)
  if (shapes.length) for (const s of shapesAt(shapes, at, tol * 0.5, vis)) yield shapeHit(s)
  // A part's own silkscreen on the other side, and a designator outside its courtyard.
  if (ui.layers.silk) yield* partSilkHits(index, at, tol * 0.5, (c) => !alone || c.pcb.side === alone)
  // Parts of the side in front first (the bottom's, seen from below), as their silkscreen is drawn over the other side's.
  const parts = index.partGrid.near({ minX: at.x, minY: at.y, maxX: at.x, maxY: at.y })
  for (const pass of front === "top" || front === "bottom" ? [true, false] : [null]) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const { c, courtyard } = index.parts[parts[i]]
      if (alone && c.pcb.side !== alone) continue
      if (pass !== null && (c.pcb.side === front) !== pass) continue
      if (pointInBox(at, courtyard)) yield { type: "component", id: c.id }
    }
  }
  // A hole cut in a zone by its edge, then a zone with a polygon by its edge or its copper, where nothing above it is, then a hole anywhere inside
  // it: there is nothing else in a hole to click.
  const holed = p.zones.some((z) => (z.outline?.length ?? 0) > 1 || !!z.cutouts?.length)
  if (holed) for (const h of holesAt(p, at, tol, layer, false)) yield { type: "zoneHole", ...h }
  if (p.zones.some((z) => z.outline)) for (const id of zonesAt(p, at, tol, layer, fills)) yield { type: "zone", id }
  if (holed) for (const h of holesAt(p, at, tol, layer)) yield { type: "zoneHole", ...h }
  // The board's own outline, last: a part or copper on the edge is picked before it.
  if (p.board.outline?.paths.length) {
    const paths = p.board.outline.paths
    const near = nearestOutlineSeg(paths, at)
    if (near && near.distance <= tol * 0.5) yield { type: "outline", path: near.path, seg: near.seg }
    // A cutout (a slot, a hole cut through the board) is picked anywhere inside it too, the smallest that holds the point: there is nothing else in
    // a hole to click, and its edge is a hairline.
    const hole = outlineGeometry(p.board)
      ?.rings.filter((r) => r.hole && pointInBox(at, r.box) && pointInRing(at, r.pts))
      .sort((a, b) => a.area - b.area)[0]
    const edge = hole && nearestOutlineSeg([paths[hole.path]], at)
    if (hole && edge) yield { type: "outline", path: hole.path, seg: edge.seg }
  }
  // A reference image is under everything else, so it is picked only where nothing is on top of it.
  for (const image of imagesAt(p, at, vis)) yield { type: "image", id: image }
}

const shapeVisibility = (alone: CopperLayer | null = null): ShapeVisibility => ({
  hidden: uiApi().hiddenShapeLayers,
  layers: uiApi().layers,
  only: alone ? (name) => drawnAlone(name, alone) : undefined,
})

function hitSelectionId(h: Hit | null): string | null {
  if (!h) return null
  if (h.type === "pad") return `c:${h.pad.componentId}`
  if (h.type === "via") return `v:${h.id}`
  if (h.type === "hole") return mountingHoleSelectionId(h.id)
  if (h.type === "trace") return `t:${h.id}`
  if (h.type === "component") return `c:${h.id}`
  if (h.type === "shape") return h.id
  if (h.type === "text") return h.id
  if (h.type === "outline") return outlineSelectionId(h.path, h.seg)
  if (h.type === "image") return h.id
  if (h.type === "zone") return zoneSelectionId(h.id)
  if (h.type === "zoneHole") return zoneHoleSelectionId(h.zone, h.ring)
  return null
}

const reportPcbPointer = (p: Vec2 | null) => reportPointer("pcb", p)
const reportPcbViewport = (b: Box) => reportViewport("pcb", b)

/** The active layer as the board has it: the stored one can name a layer the board no longer has. */
const activeLayerNow = () => clampLayer(projectApi().project!.board, uiApi().activeLayer)

type Routing = Extract<Mode, { kind: "route" }>

/** A drag of vias alone (the ends of their tracks coming along): it pushes what it comes near, as a dragged track does. */
const viasAlone = (m: Mode): boolean => m.kind === "drag" && m.vias.length > 0 && !m.ids.length && !m.gids.length && !m.texts.length && !m.more.length

/** Nothing selected (a drawing that shows no selection). Never added to. */
const NONE = new Set<string>()

/** Elements kept with the values they were made from (`keepDrawing`). */
interface KeptDrawing {
  key: unknown[]
  el: ReactNode
}

/** The elements kept under `name` while each of `key` is the same value, else `make`'s, kept for next time. */
function keepDrawing(kept: Map<string, KeptDrawing>, name: string, key: unknown[], make: () => ReactNode): ReactNode {
  // A name ending in "!" is the drawing as it was, whatever has changed since (a drag on a big board, `dragKept`).
  const held = name.endsWith("!")
  if (held) name = name.slice(0, -1)
  const was = kept.get(name)
  if (was && (held || (was.key.length === key.length && was.key.every((k, i) => k === key[i])))) return was.el
  const el = make()
  kept.set(name, { key, el })
  return el
}

/** An element of the board's drawing and how faint it is drawn (`byOpacity`). */
type Faded = [opacity: number, el: ReactNode]

/**
 * The pixel size the kept drawing is made at: the view's, to the nearest step of a factor of the square root of two, so a zoom makes its elements
 * again once a step (and in between only moves and scales them, `StillLayer`).
 */
const drawingPx = (scale: number) => 1 / Math.SQRT2 ** Math.round(Math.log(scale) / Math.log(Math.SQRT2))

export function PcbEditor() {
  const project = useProjectStore((s) => s.project)!
  const dragBase = useProjectStore((s) => s.transientBase)
  const storeSelection = useUi((s) => s.selection)
  /** The list a double click opened where several things are under the pointer (`PickMenu`), and the row pointed at in it. */
  const [picker, setPicker] = useState<{ at: Vec2; rows: PickRow[]; preview: string | null } | null>(null)
  /** The menu a right click opened, at its point on the canvas (pixels), with its rows as they were then: any of them closes it. */
  const [menu, setMenu] = useState<{ at: Vec2; entries: MenuEntry[] } | null>(null)
  // The row pointed at in that list is drawn as the selection, so the board shows which thing it is before it is picked. The selection itself is
  // unchanged until then: handlers read the store's (`uiApi().selection`), never this.
  const selection = picker?.preview ? [picker.preview] : storeSelection
  const tool = useUi((s) => s.pcbTool)
  const layer = clampLayer(project.board, useUi((s) => s.activeLayer))
  const unit = useUi((s) => s.settings.units)
  const layers = useUi((s) => s.layers)
  const hiddenCopper = useUi((s) => s.hiddenCopper)
  const hiddenShapeLayers = useUi((s) => s.hiddenShapeLayers)
  const otherLayers = useUi((s) => s.settings.otherLayers)
  const pourLook = useUi((s) => s.settings.pours)
  /** The board seen from below (⇧F): the view mirrored, the layers drawn the other way, text turned back to read (`bottomView.ts`). */
  const flipped = useUi((s) => s.boardFlipped)
  const drawLayer = useUi((s) => s.drawLayer)
  const uiSlotWidth = useUi((s) => s.slotWidth)
  const drawWidth = useUi((s) => s.drawWidth)
  const dimensionKind = useUi((s) => s.dimensionKind)
  const highlightNet = useUi((s) => s.highlightNet)
  const focusRequest = useUi((s) => s.focusRequest)
  const vpRef = useRef<ViewportHandle>(null)
  const drawings = useRef(new Map<string, KeptDrawing>())
  const [mode, setMode] = useState<Mode>({ kind: "idle" })
  const modeRef = useRef(mode)
  modeRef.current = mode
  // Where the pointer is, snapped. It is state (and the editor drawn again on every move of the pointer) only while a tool draws something at it:
  // with the select tool a move draws nothing but the hovered item's highlight, which `hover` holds.
  const [cursor, setCursor] = useState<Vec2 | null>(null)
  const cursorRef = useRef<Vec2 | null>(null)
  const [hover, setHover] = useState<Hit | null>(null)
  const [fitBox] = useState(() => boardBox(project))

  /** ⌘V: the clip pasted with its middle at `where` (the pointer, else the middle of the view), following the pointer until a click drops it. */
  const startPaste = useCallback((where?: Vec2) => {
    const base = projectApi().project
    if (!base || projectApi().role === "viewer" || modeRef.current.kind !== "idle") return
    const t = vpRef.current?.transform()
    const el = vpRef.current?.element()
    const at = where ?? uiApi().cursor ?? (t && el ? toWorld(t, { x: el.clientWidth / 2, y: el.clientHeight / 2 }) : null)
    if (!at) return
    const res = pasteBoardClip(base, at, pcbGrid())
    if (!res) return
    const start = snapPoint(at, pcbGrid())
    const box = placedBox(res.project, res.selection)
    projectApi().beginTransient()
    projectApi().setTransient(() => res.project)
    uiApi().select(res.selection)
    const next: Mode = { kind: "paste", start, made: res.project, sel: res.selection, turn: 0, about: box ? snapPoint(boxMiddle(box), pcbGrid()) : start, notes: res.notes }
    modeRef.current = next
    setMode(next)
  }, [])

  /** What is being pasted, `by` from where it was pasted and turned as the paste is. */
  const followPaste = (m: Extract<Mode, { kind: "paste" }>, by: Vec2) =>
    projectApi().setTransient(() => placeSelection(m.made, m.sel, { dx: by.x, dy: by.y, turn: m.turn, about: m.about }))
  const [note, setNote] = useState<string | null>(null)
  const routeMode = useUi((s) => s.settings.routeMode)
  /** The route being drawn with push and shove (`interactiveRoute.ts`): what it has put down, and the session of the piece being drawn. */
  const routeRef = useRef<RouteRun<Routing> | null>(null)
  /**
   * Which way the next piece bends, from the way the pointer left the last corner (KiCad's posture from the mouse trail): `dir` once it is far
   * enough away, forgotten when it comes back; `manual` once / has picked it, until the next corner.
   */
  const posture = useRef<{ from: Vec2; dir: Vec2 | null; manual: boolean } | null>(null)
  /** The piece from the last corner to the pointer, as push and shove made it (null while there is none to draw). */
  const [head, setHead] = useState<Head | null>(null)
  /** #436: where a pair route ends when the pointer is on copper of its nets (`pairEnd`), as the last snap found it. */
  const pairEndRef = useRef<{ at: Vec2; end: PairPads } | null>(null)
  /** A drag of a track's copper with push and shove: the board it began on, and how far the last move that could be made went. */
  const dragShove = useRef<{ world: ShoveWorld; ok: number } | null>(null)
  /** Where that drag last could go (a segment's move, a corner's place). */
  const dragOk = useRef<Vec2 | null>(null)
  /** What the last outline edit did, when that is worth saying (a drawn shape replaced the rectangle). */
  const [info, setInfo] = useState<string | null>(null)

  useEffect(() => {
    if (!note) return
    const timer = setTimeout(() => setNote(null), 3500)
    return () => clearTimeout(timer)
  }, [note])
  useEffect(() => {
    if (!info) return
    const timer = setTimeout(() => setInfo(null), 6000)
    return () => clearTimeout(timer)
  }, [info])

  const sch = useMemo(() => getConnectivity(project), [project])
  const fillTick = useFillTick((s) => s.tick)
  const pcb = useMemo(() => getLiveAnalysis(project), [project, fillTick])
  // #434: each net's colour and whether its ratsnest is drawn, by the analysis's net ids, made again only when the rules or the nets change.
  const looks = useMemo(() => netLooksById(project.rules, sch.nets), [project.rules, sch])
  const selected = useMemo(() => new Set(selection), [selection])
  /**
   * The stitching vias (`stitchingVias`), asked for at most once a render. A drag asks for the board before it (`dragBase`), whose copper they were
   * found for: each frame of a drag is a new project, and the lit net (a track reshaped, a part dragged by its pad) is drawn again every frame,
   * which sorted every via of a big board again (90 to 140 ms a frame on one of 18,490 tracks). A via a drag moves keeps its kind until the drop.
   */
  let kindsNow: ReadonlySet<string> | undefined
  const viaKinds = (): ReadonlySet<string> => (kindsNow ??= stitchingVias(dragBase ?? project, pcb.items))
  // Vias of a kind the Layers menu has just hidden leave the selection, as nothing hidden is picked: a Delete must not take what cannot be seen.
  useEffect(() => {
    const ui = uiApi()
    const kept = ui.selection.filter((id) => !id.startsWith("v:") || viaShown(ui.layers, viaKinds, id.slice(2)))
    if (kept.length !== ui.selection.length) ui.select(kept)
    // Only when a switch changes: an edit leaves the selection to the edit.
  }, [layers.vias, layers.stitchingVias])
  const pours = usePourPaths(pcb.zoneFills, project.zones)
  const pinNames = usePinNames(project.components)
  const designators = getDesignators(project)
  const imagesRead = useImages(project.images)

  // Place the parts this tab added in the schematic since the last visit. Not someone else's: an assistant over MCP places
  // parts one call at a time, and a tab that placed every unplaced part as its PCB view opened put all the ones it hadn't
  // reached yet on the board between two of its calls. Those wait, and the toolbar offers to place them. Not for a viewer, who can't.
  useEffect(() => {
    const p = projectApi().project
    if (!p || projectApi().role === "viewer") return
    const mine = new Set(unplacedParts(p).filter((c) => isCreatedHere(c.id)).map((c) => c.id))
    if (mine.size) projectApi().commit((x) => autoPlacePcb(x, false, { only: mine }))
  }, [])

  // Before the canvas is painted, so a view opened on something never shows the whole of it first.
  useLayoutEffect(() => {
    const vp = vpRef.current
    if (focusRequest?.view !== "pcb" || !vp) return
    if (focusRequest.box && focusRequest.fit) vp.fit(focusRequest.box, 0)
    else if (focusRequest.box) vp.frame(focusRequest.box, 15)
    else vp.centerOn(focusRequest, Math.max(vp.transform().scale, 30))
  }, [focusRequest])

  const tol = () => 6 / (vpRef.current?.transform().scale ?? 14)

  // A tool stays with its own clicks: switching tools drops a drawing that was half made, and the list of what was under a double click.
  useEffect(() => {
    setPicker(null)
    setMenu(null)
    if (modeRef.current.kind === "draw" || modeRef.current.kind === "dim") setMode({ kind: "idle" })
    // A tool that draws at the pointer starts where the pointer is, not where the last such tool left it.
    setCursor(cursorRef.current)
  }, [tool])

  // What the tune tool said last: for a few seconds, and not past the tool. Its last pattern goes with it too: a setting changed the next time the tool
  // is picked is for the next click, not a pattern made before.
  const tuneSaid = useTune((s) => s.said)
  useEffect(() => {
    if (tool !== "tune" && (useTune.getState().said || useTune.getState().last)) useTune.setState({ said: null, last: null })
  }, [tool])
  useEffect(() => {
    if (!tuneSaid) return
    const timer = setTimeout(() => useTune.setState({ said: null }), 6000)
    return () => clearTimeout(timer)
  }, [tuneSaid])

  const drawStyle = () => ({ layer: drawLayer, width: drawWidth ?? defaultDrawWidth(drawLayer) })

  const netName = (id: string | null) => (id ? (sch.nets.find((n) => n.id === id)?.name ?? null) : null)

  const activeNet = useMemo(() => {
    if (highlightNet) return highlightNet
    if (mode.kind === "route") return mode.netId
    if (hover?.type === "pad") return hover.netId
    if (hover?.type === "trace") return pcb.traceNet.get(hover.id) ?? null
    const ts = selectionIds(selection, "t")
    if (ts.length === 1) return pcb.traceNet.get(ts[0]) ?? null
    if (selection.length === 1 && parsePadSelectionId(selection[0])) return selectedPad(project, pcb.items, selection[0])?.netId ?? null
    return null
  }, [highlightNet, mode, hover, pcb, selection, project])
  // The net the kept drawing holds lit (`boardDrawing`) is the one Checks picks. Any other lit net (a selected track's, the pointer's, the route's) is
  // drawn over it (`passingHighlight`), so moving the pointer from one net to the next, or selecting a track, does not draw the board again.
  const heldNet = highlightNet
  const keptSelection = selection.filter((x) => x.startsWith("i:") || parseOutlineSelectionId(x) !== null).join(" ")
  const passingNet = activeNet !== heldNet ? activeNet : null

  /** Snap to pad centres / via centres when hovering copper, otherwise to the grid. */
  const snapTarget = useCallback(
    (world: Vec2, free = false): { at: Vec2; hit: Hit | null } => {
      const h = hitTest(projectApi().project!, world, tol(), activeLayerNow(), getLiveAnalysis(projectApi().project!).items, [], { copper: true })
      if (h?.type === "pad") return { at: { x: h.pad.x, y: h.pad.y }, hit: h }
      if (h?.type === "via") return { at: h.at, hit: h }
      if (h?.type === "trace") return { at: { x: round(h.point.x), y: round(h.point.y) }, hit: h }
      return { at: free ? { x: round(world.x, 3), y: round(world.y, 3) } : snapPoint(world, pcbGrid()), hit: h }
    },
    [],
  )

  const routePreview = (m: Extract<Mode, { kind: "route" }>, to: Vec2) => {
    const last = m.points[m.points.length - 1]
    return chamferedElbow(last, to, m.diagonalFirst)
  }

  /** The route as push and shove takes it: its net the one of the copper it ends on, while it started on none. */
  const routeSpec = (m: Extract<Mode, { kind: "route" }>, endNet: string | null = null): RouteSpec => {
    const p = projectApi().transientBase ?? projectApi().project!
    return { layer: m.layer, width: m.width ?? netTraceWidth(p.rules, netNameOf(p, m.netId)), net: m.netId ?? endNet, points: m.points }
  }

  /** The route's run: one transient edit from its first piece to its last (one undo step). */
  const routeRun = (): RouteRun<Routing> => {
    const api = projectApi()
    // A change that landed mid-route (Sakura's, or another tab's) ended the transient edit with what was shown: the route goes on from that board.
    if (routeRef.current && !api.transientBase) routeRef.current = null
    if (!routeRef.current) {
      // The views follow the route on the board's analysis as it began (`transientFollows`): analysing the board whole took most of each move.
      if (!api.transientBase) api.beginTransient(true)
      routeRef.current = newRun()
    }
    return routeRef.current
  }

  /** The board the piece being drawn starts from: the route's pieces so far on the board as the route began. */
  const routeBoard = (run: RouteRun<Routing>): Project => {
    const api = projectApi()
    return piecesOn(run, api.transientBase ?? api.project!)
  }

  /** The session of the piece being drawn, opened on the board as the piece began. */
  const routeSession = (m: Routing): RouteSession => {
    const run = routeRun()
    const api = projectApi()
    if (!run.session) {
      run.session = openRoute(api.transientBase ?? api.project!, run, m.points[0], m.netId, m.layer)
      // A pair joins the board at its two pads: a pushed track is never swept across either.
      if (m.pair) run.session.stages[0].state.routeAnchors = [m.pair.start.p, m.pair.start.n]
    }
    return run.session
  }

  /** The route with the bend of its next piece (toward `to`) the way the pointer (at `pointer`) first left the last corner, unless / has picked it. */
  const postured = (m: Routing, pointer: Vec2, to: Vec2): Routing => {
    const last = m.points[m.points.length - 1]
    let pr = posture.current
    if (!pr || !samePoint(pr.from, last)) pr = posture.current = { from: last, dir: null, manual: false }
    if (pr.manual || m.arc) return m
    const away = { x: pointer.x - last.x, y: pointer.y - last.y }
    const d = Math.hypot(away.x, away.y)
    if (d < tol() * 2) {
      pr.dir = null
      return m
    }
    const dir = (pr.dir ??= { x: away.x / d, y: away.y / d })
    // Of the two bends, the one whose first leg leaves the way the pointer did.
    const lean = (diagonal: boolean) => {
      const e = chamferedElbow(last, to, diagonal)
      const l = Math.hypot(e[1].x - e[0].x, e[1].y - e[0].y)
      return l > 1e-9 ? ((e[1].x - e[0].x) * dir.x + (e[1].y - e[0].y) * dir.y) / l : -2
    }
    const diag = lean(true)
    const straight = lean(false)
    const diagonalFirst = Math.abs(diag - straight) < 1e-9 ? m.diagonalFirst : diag > straight
    return diagonalFirst === m.diagonalFirst ? m : { ...m, diagonalFirst }
  }

  /** The net of the copper a hit is on (a pad's, a via's, a track's). */
  const hitNet = (h: Hit | null): string | null =>
    h?.type === "pad" ? h.netId : h?.type === "via" ? (pcb.viaNet.get(h.id) ?? null) : h?.type === "trace" ? (pcb.traceNet.get(h.id) ?? null) : null

  /** Where the route's next corner goes: on copper of its own net (or any, ignoring what is in the way), else on the grid. */
  const routeSnap = (m: Extract<Mode, { kind: "route" }>, world: Vec2, free: boolean): { at: Vec2; hit: Hit | null } => {
    const snapped = snapTarget(world, free)
    const net = hitNet(snapped.hit)
    if (m.pair) {
      // A pair ends between copper of its two nets side by side; anywhere else its centreline goes to the grid.
      const end = pairEnd(m.pair, net, snapped.at, world)
      pairEndRef.current = end
      if (end) return { at: end.at, hit: snapped.hit }
      return { at: free ? { x: round(world.x, 3), y: round(world.y, 3) } : snapPoint(world, pcbGrid()), hit: null }
    }
    if (!m.netId || !net || net === m.netId || uiApi().settings.routeMode === "ignore") return snapped
    return { at: free ? { x: round(world.x, 3), y: round(world.y, 3) } : snapPoint(world, pcbGrid()), hit: null }
  }

  /** #436: a pair's piece to `to`: to between its end pads when the last snap put the pointer on them. */
  const pairHeadTo = (s: RouteSession, m: Routing, to: Vec2): PairHead => {
    const end = pairEndRef.current && samePoint(pairEndRef.current.at, to, 1e-9) ? pairEndRef.current.end : null
    const prefer = s.head && !s.head.reached ? pathLength(s.head.path) : undefined
    return pairHead(stageOf(s), pairSpecOf(m.pair!, m.layer, m.points), to, uiApi().settings.routeMode, m.diagonalFirst, end, prefer)
  }

  /** The piece from the route's last corner to `to`, pushing (or going round) what is in its way, and the board shown with what it pushed. */
  const updateHead = (m: Routing, to: Vec2, endNet: string | null = null): Head | null => {
    if (m.arc) return null
    const run = routeRun()
    const s = routeSession(m)
    const h = m.pair ? pairHeadTo(s, m, to) : headTo(s, routeSpec(m, endNet), to, uiApi().settings.routeMode, m.diagonalFirst)
    s.head = h
    s.to = to
    setHead(h)
    if (s.shown === null || !samePush(s.shown, h.state)) {
      s.shown = h.state
      projectApi().setTransient((base) => applyShove(piecesOn(run, base), h.state))
    }
    return h
  }

  /**
   * Put the route's corners so far on the board (and `extra` after them), with what they pushed (`push`, else what the corners clicked pushed) and
   * whatever `then` adds: one undo step. The piece's session ends; a route that goes on opens another on the board as it then is.
   */
  const commitRoute = useCallback((m: Routing, extra: Vec2[] = [], push?: ShoveState | null, pairPaths?: PairPaths) => {
    const points = [...m.points, ...extra]
    const api = projectApi()
    // A pair puts down its two traces: to where the last click got (the corners so far), or the paths it finished with.
    const pair = m.pair ? (pairPaths ?? pairTraces(pairSpecOf(m.pair, m.layer, m.points), m.points.slice(-1))) : null
    const run = api.transientBase ? routeRef.current : null
    const pushes = push !== undefined ? push : run?.session ? stageOf(run.session) : null
    routeRef.current = null
    setHead(null)
    const finish = (p: Project) => {
      // Copper drawn by hand is not locked: only Sakura locks, and an edit never does.
      let q = run ? piecesOn(run, p) : p
      if (pushes) q = applyShove(q, pushes)
      if (pair && m.pair) {
        // Nothing past the start pads (Esc straight after the click): nothing is put down, as for one trace.
        if (points.length >= 2 && pair.p.length >= 2 && pair.n.length >= 2) for (const pts of [pair.p, pair.n]) q = addTrace(q, { layer: m.layer, width: m.pair.width, points: pts }).project
        return q
      }
      if (points.length >= 2) q = addTrace(q, { layer: m.layer, width: m.width ?? netTraceWidth(q.rules, netNameOf(q, m.netId)), points }).project
      return q
    }
    const base = api.transientBase
    if (base) api.endTransient(() => finish(base))
    else api.commit(finish)
  }, [])

  /**
   * The route's corners (and `path` from the last on) put down with what they pushed (`push`), the via they end on and `more` (an arc), the route
   * going on from there in the same transient edit: a route with vias, arcs and changes of width is one undo step. Backspace takes it back up.
   */
  const putDown = (m: Routing, path: Vec2[], push: ShoveState | null, via: Via | null, more: Trace[] = []) => {
    const run = routeRun()
    const board = routeBoard(run)
    const points = [...m.points, ...path.slice(1)]
    const width = m.width ?? netTraceWidth(board.rules, netNameOf(board, m.netId))
    const trace = points.length >= 2 ? addTrace(board, { layer: m.layer, width, points }).trace : null
    run.pieces.push({ push, traces: [...(trace ? [trace] : []), ...more], via, before: m, session: run.session })
    run.session = null
    run.made = null
    setHead(null)
    projectApi().setTransient((base) => piecesOn(run, base))
  }

  /** A route that is dropped: what it pushed goes back. */
  const dropRoute = useCallback(() => {
    routeRef.current = null
    setHead(null)
    projectApi().cancelTransient()
  }, [])

  /** Make the drawing the clicks so far describe, or say why it is not one. */
  const commitDraw = useCallback((tool: DrawTool, points: Vec2[]) => {
    const ui = uiApi()
    const shape = buildShape(tool, points, { layer: ui.drawLayer, width: ui.drawWidth ?? defaultDrawWidth(ui.drawLayer) })
    if (shape && ui.drawLayer === EDGE_CUTS_LAYER) {
      // On the board's edge a drawing is the outline: a closed shape is a cutout or the board, a piece waits to be joined to the others.
      const before = projectApi().project!
      const plain = !before.board.outline?.paths.length
      let said = ""
      projectApi().commit((p) => {
        const res = addOutlineShape(p, shape)
        if (res.crossing) {
          said = res.crossing
          return p
        }
        said = res.replacedRectangle
          ? `The shape you closed is the board now, and the rectangle is gone${mountingHoles(p.board).length ? ", and its corner mounting holes with it: Back to a rectangle, in the Board section, brings them back" : ""}. Undo brings it back.`
          : res.closedLoops
            ? "Shape closed: a cutout if it is inside the board, otherwise another piece of it."
            : plain
              ? "Outline started. The rectangle stays until you close a shape that reaches outside it, which replaces it; a closed shape inside it is a cutout."
              : "Not closed yet: carry on until the edge comes back to its start."
        return res.project
      })
      setInfo(said)
    } else if (shape) projectApi().commit((p) => addGraphic(p, shape).project)
    else setNote(tool === "arc" ? "The three points of an arc must not lie on a line" : tool === "polygon" ? "A polygon needs three corners that do not lie on a line" : "That drawing has no size")
  }, [])

  /** Make the zone the clicks so far describe, on the layer shown, and select it so its properties are at hand. */
  const commitZone = useCallback((m: Extract<Mode, { kind: "zone" }>) => {
    const p = projectApi().project!
    // A cutout armed for a zone (`startZoneCutout`): the polygon is cut out of it, and the hole it makes is selected to edit.
    const cutInto = m.keepout || m.placing ? null : uiApi().cutoutOf
    if (cutInto) {
      const res = addZoneCutout(p, cutInto, m.points)
      if ("error" in res) {
        setNote(res.error)
        return
      }
      projectApi().commit((x) => {
        const again = addZoneCutout(x, cutInto, m.points)
        return "error" in again ? x : again.project
      })
      uiApi().select([res.ring !== null ? zoneHoleSelectionId(cutInto, res.ring) : zoneSelectionId(cutInto)])
      uiApi().setPcbTool("select")
      return
    }
    const nets = getConnectivity(p).nets.filter((n) => n.pins.length > 0 && !n.name.startsWith("Net-"))
    // A split plane armed from the Copper menu (`startSplitPlane`) gives the copper zone its net and a priority above the plane.
    const draft = m.keepout || m.placing ? null : uiApi().zoneDraft
    // A pour starts on ground when the board has it, or else on the net of the pour it follows: the Inspector changes it.
    const net = m.keepout ? "" : (draft?.net ?? nets.find((n) => n.name === "GND")?.name ?? nets[0]?.name ?? "")
    // A placement area is a rule area that keeps nothing out, on the outer layers (both sides, as KiCad's own are), for the sheet of the selected part or the next sheet that has no area yet.
    const made = makeZone(m.points, { layers: m.placing ? ["top", "bottom"] : [activeLayerNow()], net, priority: draft?.priority, keepout: m.placing ? {} : m.keepout ? { tracks: true, vias: true, pour: true } : undefined })
    const zone = made && m.placing ? { ...made, placement: defaultPlacement(p, selectionIds(uiApi().selection, "c")) } : made
    if (!zone) {
      setNote("A zone needs three corners that do not lie on a line")
      return
    }
    projectApi().commit((x) => addZone(x, zone))
    if (draft) uiApi().setZoneDraft(null)
    uiApi().select([zoneSelectionId(zone.id)])
    uiApi().setPcbTool("select")
  }, [])

  /**
   * A via at the end of the piece to the pointer (KiCad's V), the piece put down with it, and the route going on from the via on the layer it leads
   * to (X5): the next layer in the stack for a through via, and for a blind, buried or micro one the layer the via's settings name, or the layer next
   * to this one. The via joins this layer and that one (a through via, every layer). It pushes what is round it as the route does (or, walking round,
   * goes only where nothing is in the way), and where there is no room at the end of the piece, as far along it as there is.
   */
  const placeViaAndSwitch = useCallback(() => {
    const m = modeRef.current
    if (m.kind !== "route") return
    const ui = uiApi()
    const run = routeRun()
    const p0 = routeBoard(run)
    const adjacent = nextCopperLayer(p0, m.layer, m.layer === "bottom" ? -1 : 1)
    const target = ui.viaTo && ui.viaTo !== m.layer && copperLayers(p0.board).includes(ui.viaTo) ? ui.viaTo : adjacent
    const kind = ui.viaKind
    const opts = { net: netNameOf(p0, m.netId), kind: kind === "blind" ? ("blind" as const) : kind === "micro" ? ("micro" as const) : ("through" as const), between: [m.layer, target] as [CopperLayer, CopperLayer] }
    const mode = ui.settings.routeMode
    let path = [m.points[m.points.length - 1]]
    let push: ShoveState | null = run.session ? stageOf(run.session) : null
    if (!m.arc) {
      const s = routeSession(m)
      const h = cursorRef.current ? updateHead(m, cursorRef.current) : null
      path = h?.path ?? path
      const end = path[path.length - 1]
      if (p0.vias.some((v) => samePoint(v, end))) push = h?.state ?? stageOf(s)
      else {
        const made = makeVia(p0, end, opts).via
        const got = placeVia(stageOf(s), routeSpec(m), path, { diameter: made.diameter, drill: made.kind === "micro" ? 0 : made.drill, layers: viaLayers(p0.board, made) }, mode)
        if (!got) {
          setNote(mode === "push" ? "No room for a via here: what is round it cannot be pushed far enough" : "No room for a via here: other copper is in the way (Routing › Push moves it)")
          return
        }
        path = got.path
        push = got.state
      }
    }
    const at = path[path.length - 1]
    putDown(m, path, push, p0.vias.some((v) => samePoint(v, at)) ? null : makeVia(p0, at, opts).via)
    uiApi().setActiveLayer(target)
    setMode({ ...m, layer: target, points: [at], arc: m.arc ? { mid: null } : undefined })
  }, [])

  // ---------- pointer ----------
  const onPointerDown = (e: ViewportPointerEvent) => {
    const native = e.native as React.PointerEvent
    if (native.button !== 0) return
    const p = projectApi().project!
    const m = modeRef.current
    if (m.kind === "paste") {
      // The click drops the paste where it is: one undo step with the paste itself.
      projectApi().endTransient()
      uiApi().select(m.sel)
      tellNotes(m.notes)
      setMode({ kind: "idle" })
      return
    }
    const { at, hit } = snapTarget(e.world, native.altKey)

    if (m.kind === "route" && m.arc) {
      // X4: an arc track by three points: where it starts (the last corner), a point on it, and where it ends.
      const isEnd = hit && (hit.type === "pad" || hit.type === "via" || hit.type === "trace") && !samePoint(at, m.points[0])
      if (!m.arc.mid) {
        if (!samePoint(at, m.points[m.points.length - 1])) setMode({ ...m, arc: { mid: at } })
        return
      }
      const start = m.points[m.points.length - 1]
      const mid = m.arc.mid
      const width = m.width ?? netTraceWidth(p.rules, netNameOf(p, m.netId))
      const run = routeRun()
      const arc = makeArcTrace(routeBoard(run), { layer: m.layer, start, mid, end: at, width, net: undefined }).trace
      if (!arc) {
        setNote("The three points of an arc track must not lie on a line")
        setMode({ ...m, arc: { mid: null } })
        return
      }
      // The corners so far go down with what they pushed, and the arc after them (it pushes nothing): the route's one edit still.
      putDown(m, [start], run.session ? stageOf(run.session) : null, null, [arc])
      const next: Routing = { ...m, points: [at], arc: { mid: null } }
      if (isEnd) {
        commitRoute(next)
        setMode({ kind: "idle" })
      } else setMode(next)
      return
    }

    if (m.kind === "route" && m.pair) {
      // #436: a pair's piece to the click; on copper of its two nets side by side, the pair is finished.
      const { at: to } = routeSnap(m, e.world, native.altKey)
      const end = pairEndRef.current && samePoint(pairEndRef.current.at, to, 1e-9)
      const h = updateHead(postured(m, e.world, to), to) as PairHead | null
      if (end && h?.reached && !h.crossed) {
        commitRoute(m, h.path.slice(1), h.state, h.pair)
        setMode({ kind: "idle" })
      } else if (m.points.length > 1 && samePoint(to, m.points[m.points.length - 1])) {
        commitRoute(m)
        setMode({ kind: "idle" })
      } else if (end && h?.crossed) {
        setNote(`${m.pair.pName} and ${m.pair.nName} are the other way round here, so the traces would cross: finish the pair short of these pads (Esc) and cross the two by hand, one through a via`)
      } else if (!h || h.path.length < 2) {
        setNote(uiApi().settings.routeMode === "ignore" ? "The pair is already there" : "No room for the pair there: other copper is in the way (Routing › Ignore draws it anyway)")
      } else {
        const points = [...m.points, ...h.path.slice(1)]
        fixHead(routeSession(m), h, points.length)
        setMode({ ...m, points })
      }
      return
    }

    if (m.kind === "route") {
      // The piece to the click as push and shove makes it: round what is in the way, or pushing it, or stopped short of it.
      const { at: to, hit: on } = routeSnap(m, e.world, native.altKey)
      const endNet = hitNet(on)
      const h = updateHead(postured(m, e.world, to), to, endNet)
      const path = h?.path ?? routePreview(m, to)
      const joins = !m.netId || !endNet || endNet === m.netId || uiApi().settings.routeMode === "ignore"
      const isEnd = on && (on.type === "pad" || on.type === "via" || on.type === "trace") && !samePoint(to, m.points[0]) && (h?.reached ?? true) && joins
      if (isEnd || (m.points.length > 1 && samePoint(to, m.points[m.points.length - 1]))) {
        commitRoute(m, path.slice(1), h?.state)
        setMode({ kind: "idle" })
      } else if (path.length < 2) {
        setNote(uiApi().settings.routeMode === "push" ? "Nothing in the way can be pushed far enough to go there" : "No way there: other copper is in the way (Routing › Push moves it)")
      } else {
        const points = [...m.points, ...path.slice(1)]
        if (h) fixHead(routeSession(m), h, points.length)
        setMode({ ...m, points })
      }
      return
    }

    if (tool === "text") {
      const ui = uiApi()
      const style = defaultTextStyle(ui.drawLayer)
      const bottom = ui.drawLayer.startsWith("B.")
      let id = ""
      projectApi().commit((x) => {
        const res = addBoardText(x, { layer: ui.drawLayer, text: "TEXT", x: at.x, y: at.y, rot: 0, size: style.size, thickness: style.thickness, ...(bottom ? { mirror: true as const } : {}) })
        id = res.text.id
        return res.project
      })
      if (id) uiApi().select([boardTextId(id)])
      uiApi().setPcbTool("select")
      return
    }

    if (tool === "slot") {
      if (m.kind === "slot") {
        if (Math.hypot(at.x - m.a.x, at.y - m.a.y) < 1e-6) setNote("The two ends of a slot are the same point")
        else {
          const width = uiApi().slotWidth
          const crossing = addOutlinePaths(projectApi().project!, [slotPath(m.a, at, width)]).crossing
          if (crossing) setNote(crossing)
          else projectApi().commit((x) => addSlot(x, m.a, at, width))
          setInfo("Slot cut into the board.")
        }
        setMode({ kind: "idle" })
      } else setMode({ kind: "slot", a: at })
      return
    }

    if (tool === "dimension") {
      const ui = uiApi()
      const kind = ui.dimensionKind
      const clicks = m.kind === "dim" ? m.points : []
      if (clicks.length + 1 < dimensionClicks(kind)) {
        setMode({ kind: "dim", points: [...clicks, at] })
        return
      }
      const made = buildDimension(kind, ui.drawLayer, clicks, at)
      setMode({ kind: "idle" })
      if (!made) {
        setNote("A dimension needs two points that are not the same")
        return
      }
      let id = ""
      projectApi().commit((x) => {
        const res = addDimension(x, made)
        id = res.dimension.id
        return res.project
      })
      if (id) uiApi().select([`m:${id}`])
      uiApi().setPcbTool("select")
      return
    }

    if (tool === "zone" || tool === "keepout" || tool === "placement") {
      const points = m.kind === "zone" ? m.points : []
      const kind = { keepout: tool === "keepout", ...(tool === "placement" ? { placing: true } : {}) }
      if (closesPolygon(points, at, tol() * 1.3)) {
        commitZone({ kind: "zone", ...kind, points })
        setMode({ kind: "idle" })
      } else setMode({ kind: "zone", ...kind, points: [...points, at] })
      return
    }

    if (isDrawTool(tool)) {
      const step = addDrawPoint(tool, m.kind === "draw" ? m.points : [], at)
      if (step.complete) {
        commitDraw(tool, step.points)
        setMode({ kind: "idle" })
      } else setMode({ kind: "draw", tool, points: step.points })
      return
    }

    if (tool === "tune") {
      // #433: meanders on the straight piece clicked, until its net is the length it should be (one edit); a pattern clicked is drawn again. A track
      // over a pad (its end) is still the track.
      const track = tuneTrackAt(p, e.world, tol(), activeLayerNow(), getLiveAnalysis(p).items)
      if (!track) useTune.setState({ said: "Click a straight piece of a track to tune its net's length" })
      else tuneAt(track.id, track.seg, track.point)
      return
    }

    if (tool === "route") {
      let netId: string | null = null
      let startLayer = activeLayerNow()
      if (hit?.type === "pad") {
        netId = hit.netId
        if (!hit.pad.layers.includes(startLayer)) startLayer = hit.pad.layers[0]
      } else if (hit?.type === "trace") {
        netId = getLiveAnalysis(p).traceNet.get(hit.id) ?? null
        startLayer = hit.layer
      } else if (hit?.type === "via") {
        netId = getLiveAnalysis(p).viaNet.get(hit.id) ?? null
      }
      uiApi().setActiveLayer(startLayer)
      routeRef.current = null
      posture.current = null
      pairEndRef.current = null
      setHead(null)
      // #436: on copper of a differential pair's net, with the other net's beside it, the two are routed together from between them.
      // The board's copper as it is now (the render's analysis can be from before the last edit's connections came): the via just put down is on its net.
      const started = startPair(p, getConnectivity(p), getLiveAnalysis(p), netId, at, startLayer, e.world)
      if (started && "pair" in started) {
        const pr = started.pair
        setMode({ kind: "route", layer: startLayer, points: [{ x: round((pr.start.p.x + pr.start.n.x) / 2), y: round((pr.start.p.y + pr.start.n.y) / 2) }], netId, diagonalFirst: false, width: pr.width, pair: pr })
        if (!pr.fromClass) setNote(`${pr.className} sets no differential pair width and gap: the pair uses its trace width and clearance (set them in Rules › Net classes)`)
        return
      }
      if (started) setNote(started.note)
      setMode({ kind: "route", layer: startLayer, points: [at], netId, diagonalFirst: false })
      return
    }

    if (tool === "via") {
      const ui = uiApi()
      const here = activeLayerNow()
      const adjacent = nextCopperLayer(p, here, here === "bottom" ? -1 : 1)
      const target = ui.viaTo && ui.viaTo !== here && copperLayers(p.board).includes(ui.viaTo) ? ui.viaTo : adjacent
      projectApi().commit((x) => makeVia(x, at, { kind: ui.viaKind === "blind" ? "blind" : ui.viaKind === "micro" ? "micro" : "through", between: [here, target] }).project)
      return
    }

    // select
    // The three points of a selected arc track (X4) are handles that win over what lies under them.
    const tsel = selectionIds(uiApi().selection, "t")
    const arc0 = tsel.length === 1 && !native.shiftKey ? p.traces.find((t) => t.id === tsel[0] && isArcTrace(t)) : undefined
    if (arc0) {
      const reach = tol() * 1.3
      const k = arc0.points.findIndex((pt) => Math.hypot(pt.x - e.world.x, pt.y - e.world.y) <= reach)
      if (k >= 0) {
        projectApi().beginTransient()
        setMode({ kind: "arcEdit", id: arc0.id, index: k as 0 | 1 | 2, moved: false })
        return
      }
    }
    // The corners of a selected straight track are handles too: a corner goes where it is dragged, the tracks that end there with it.
    const line0 = tsel.length === 1 && !native.shiftKey ? p.traces.find((t) => t.id === tsel[0] && !isArcTrace(t)) : undefined
    if (line0) {
      const reach = tol() * 1.3
      const k = line0.points.findIndex((pt) => Math.hypot(pt.x - e.world.x, pt.y - e.world.y) <= reach)
      const plan = k >= 0 ? planVertexDrag(p, line0.id, k) : null
      if (plan) {
        projectApi().beginTransient()
        dragShove.current = null
        dragOk.current = null
        setMode({ kind: "vertexDrag", plan, moved: false })
        return
      }
    }
    // The corners and arc middles of a selected piece of the outline are handles that win over what lies under them.
    const sel0 = uiApi().selection.map(parseOutlineSelectionId).find((x) => x !== null)
    const outlinePaths = p.board.outline?.paths
    if (sel0 && outlinePaths?.[sel0.path] && !native.shiftKey) {
      const path = outlinePaths[sel0.path]
      const reach = tol() * 1.3
      const k = pathVertices(path).findIndex((v) => Math.hypot(v.x - e.world.x, v.y - e.world.y) <= reach)
      const arcSeg = path.segs.findIndex((sg) => sg.kind === "arc" && Math.hypot(sg.mid.x - e.world.x, sg.mid.y - e.world.y) <= reach)
      if (k >= 0 || arcSeg >= 0) {
        projectApi().beginTransient()
        setMode({ kind: "outline", what: k >= 0 ? "vertex" : "mid", path: sel0.path, index: k >= 0 ? k : arcSeg, start: e.world, moved: false })
        return
      }
    }
    // The corners and edge middles of a selected zone are handles that win over what lies under them.
    const zsel = selectedZoneIds(uiApi().selection)
    const zone0 = zsel.length === 1 ? p.zones.find((z) => z.id === zsel[0]) : undefined
    if (zone0?.outline && !native.shiftKey) {
      const reach = tol() * 1.3
      const c = cornerAt(zone0, e.world, reach)
      if (c) {
        projectApi().beginTransient()
        setMode({ kind: "zoneEdit", what: "vertex", id: zone0.id, ring: c.ring, index: c.index, start: e.world, moved: false })
        return
      }
      const mid = midpointAt(zone0, e.world, reach)
      if (mid) {
        projectApi().beginTransient()
        projectApi().setTransient((base) => ({ ...base, zones: base.zones.map((z) => (z.id === zone0.id ? insertZoneCorner(z, mid.ring, mid.index, mid.at) : z)) }))
        setMode({ kind: "zoneEdit", what: "vertex", id: zone0.id, ring: mid.ring, index: mid.index + 1, start: e.world, moved: true, insert: { index: mid.index, at: mid.at } })
        return
      }
    }
    // The corners and edge middles of a selected hole (#428) likewise, a whole-board pour's too.
    const hsel = selectedZoneHoles(uiApi().selection)
    const hole0 = hsel.length === 1 ? hsel[0] : null
    const holeZone = hole0 ? p.zones.find((z) => z.id === hole0.zone) : undefined
    if (hole0 && holeZone && !native.shiftKey) {
      const reach = tol() * 1.3
      const c = cornerAt(holeZone, e.world, reach, hole0.ring)
      if (c) {
        projectApi().beginTransient()
        setMode({ kind: "zoneEdit", what: "vertex", id: holeZone.id, ring: c.ring, index: c.index, start: e.world, moved: false })
        return
      }
      const mid = midpointAt(holeZone, e.world, reach, hole0.ring)
      if (mid) {
        projectApi().beginTransient()
        projectApi().setTransient((base) => ({ ...base, zones: base.zones.map((z) => (z.id === holeZone.id ? insertZoneCorner(z, mid.ring, mid.index, mid.at) : z)) }))
        setMode({ kind: "zoneEdit", what: "vertex", id: holeZone.id, ring: mid.ring, index: mid.index + 1, start: e.world, moved: true, insert: { index: mid.index, at: mid.at } })
        return
      }
    }
    const h = hitTest(p, e.world, tol(), activeLayerNow(), pcb.items, pcb.zoneFills)
    if (h?.type === "zoneHole" && !native.shiftKey) {
      uiApi().select([zoneHoleSelectionId(h.zone, h.ring)])
      projectApi().beginTransient()
      setMode({ kind: "zoneEdit", what: "move", id: h.zone, ring: h.ring, index: 0, start: e.world, moved: false })
      return
    }
    if (h?.type === "zone" && !native.shiftKey) {
      uiApi().select([zoneSelectionId(h.id)])
      projectApi().beginTransient()
      setMode({ kind: "zoneEdit", what: "move", id: h.id, ring: 0, index: 0, start: e.world, moved: false })
      return
    }
    if (h?.type === "outline" && !native.shiftKey) {
      uiApi().select([outlineSelectionId(h.path, h.seg)])
      projectApi().beginTransient()
      setMode({ kind: "outline", what: "move", path: h.path, index: h.seg, start: e.world, moved: false })
      return
    }
    if (h?.type === "boardHandle") {
      projectApi().beginTransient()
      setMode({ kind: "resize", start: e.world })
      return
    }
    const id = hitSelectionId(h)
    if (!id) {
      if (!native.shiftKey) uiApi().clearSelection()
      setMode({ kind: "marquee", start: e.world, current: e.world, additive: native.shiftKey })
      return
    }
    // A straight track in no group is reshaped where it is pressed, as Altium drags one: the segment moves square to itself and its neighbours follow.
    if (h?.type === "trace" && !native.shiftKey && !touchesGroup(p, [id])) {
      const t = p.traces.find((x) => x.id === h.id)
      const plan = t && !isArcTrace(t) ? planSegmentDrag(p, t.id, h.seg, pcb.items) : null
      if (plan) {
        if (!uiApi().selection.includes(id)) uiApi().select([id])
        projectApi().beginTransient()
        dragShove.current = null
        dragOk.current = null
        setMode({ kind: "segmentDrag", plan, start: e.world, moved: false })
        return
      }
    }
    // Ctrl or Cmd picks the one object, inside its group; otherwise a group is picked whole, as KiCad picks one. The corner holes are one setting
    // of the board, so they are picked together.
    const alone = native.ctrlKey || native.metaKey
    const picked = h?.type === "hole" ? mountingHoles(p.board).map((x) => mountingHoleSelectionId(x.id)) : alone ? [id] : expandToGroups(p, [id])
    if (native.shiftKey) {
      const have = new Set(uiApi().selection)
      if (picked.every((x) => have.has(x))) uiApi().select(uiApi().selection.filter((x) => !picked.includes(x)))
      else uiApi().select([...new Set([...uiApi().selection, ...picked])])
      return
    }
    let sel = uiApi().selection
    if (!sel.includes(id)) {
      sel = picked
      uiApi().select(sel)
    }
    // A selection with a group in it moves as one, whatever it holds; the dimensions and images of one with none move with it.
    const grouped = touchesGroup(p, sel)
    const more = grouped ? sel : sel.filter((s) => s.startsWith("m:") || s.startsWith("i:"))
    if (grouped) {
      if (more.length) {
        projectApi().beginTransient()
        setMode({ kind: "drag", start: e.world, ids: [], gids: [], texts: [], more, vias: [], moved: false })
      }
      return
    }
    const free = partsOf(p, selectionIds(sel, "c"))
    const gSel = new Set(graphicIds(sel))
    const freeDrawings = (p.graphics ?? []).filter((g) => gSel.has(g.id)).map((g) => g.id)
    const movable = movableTexts(p, sel)
    const freeTexts = textIds(sel).filter((tid) => {
      const parsed = parseTextId(tid)
      return parsed?.kind === "board" ? movable.board.includes(parsed.text) : !!parsed && movable.parts.some((q) => q.component === parsed.component && q.index === parsed.index)
    })
    const vias = selectionIds(sel, "v")
    if (free.length || freeDrawings.length || freeTexts.length || more.length || vias.length) {
      projectApi().beginTransient()
      dragShove.current = null
      dragOk.current = null
      setMode({ kind: "drag", start: e.world, ids: free, gids: freeDrawings, texts: freeTexts, more, vias, moved: false })
    }
  }

  /**
   * A drag of a track's copper to `target` (a move of a segment, a corner's new place), pushing what it comes too near the way the routing mode says.
   * Where it cannot go (nothing more can be pushed, or walking round, something is in the way), it goes as far toward `target` as it can from the
   * last place it could.
   */
  const shoveDragTo = (target: Vec2, make: (base: Project, at: Vec2) => Project, start: Vec2) => {
    const api = projectApi()
    const base = api.transientBase
    if (!base) return
    const mode = uiApi().settings.routeMode
    if (mode === "ignore") {
      api.setTransient((b) => make(b, target))
      return
    }
    const ds = (dragShove.current ??= { world: worldOf(base), ok: 0 })
    const last = ds.ok === 0 ? start : (dragOk.current ?? start)
    const at = (f: number): Vec2 => ({ x: round(last.x + (target.x - last.x) * f), y: round(last.y + (target.y - last.y) * f) })
    let made = pushedDrag(ds.world, base, make(base, target), mode)
    let got = target
    if (!made) {
      let lo = 0
      let hi = 1
      for (let i = 0; i < 7; i++) {
        const mid = (lo + hi) / 2
        const tried = pushedDrag(ds.world, base, make(base, at(mid)), mode)
        if (tried) {
          lo = mid
          made = tried
          got = at(mid)
        } else hi = mid
      }
    }
    if (!made) return
    ds.ok++
    dragOk.current = got
    api.setTransient(() => made)
  }

  const onPointerMove = (e: ViewportPointerEvent) => {
    const native = e.native as React.PointerEvent
    const m = modeRef.current
    // Snapping to the copper under the pointer is for where a click lands. A drag (of a part, a corner, a marquee) snaps its own way, and picking
    // there would index the board again on every frame of it, the project being a new one each frame.
    const drawing = drawsAtCursor(uiApi().pcbTool, m)
    const { at, hit } =
      m.kind === "route" ? routeSnap(m, e.world, native.altKey) : m.kind === "idle" || drawing ? snapTarget(e.world, native.altKey) : { at: native.altKey ? { x: round(e.world.x, 3), y: round(e.world.y, 3) } : snapPoint(e.world, pcbGrid()), hit: null }
    cursorRef.current = at
    if (drawing) setCursor(at)
    uiApi().setCursor(at)
    if (m.kind === "route" && !m.arc) {
      const next = postured(m, e.world, at)
      if (next !== m) {
        modeRef.current = next
        setMode(next)
      }
      if (next !== m || !samePoint(at, routeRef.current?.session?.to ?? { x: NaN, y: NaN }, 1e-9)) updateHead(next, at, hitNet(hit))
    }
    if (m.kind === "marquee") {
      setMode({ ...m, current: e.world })
      return
    }
    if (m.kind === "paste") {
      const raw = { x: e.world.x - m.start.x, y: e.world.y - m.start.y }
      followPaste(m, native.altKey ? { x: round(raw.x, 3), y: round(raw.y, 3) } : snapPoint(raw, pcbGrid()))
      return
    }
    if (m.kind === "drag") {
      const raw = { x: e.world.x - m.start.x, y: e.world.y - m.start.y }
      const delta = native.altKey ? { x: round(raw.x, 3), y: round(raw.y, 3) } : snapPoint(raw, pcbGrid())
      if (!m.moved && delta.x === 0 && delta.y === 0) return
      if (viasAlone(m)) {
        shoveDragTo(delta, (base, d) => moveVias(base, m.vias, d.x, d.y), { x: 0, y: 0 })
        if (!m.moved) setMode({ ...m, moved: true })
        return
      }
      const ids = new Set(m.ids)
      projectApi().setTransient((base) => {
        const moved = ids.size
          ? {
              ...base,
              components: base.components.map((c) =>
                ids.has(c.id) ? { ...c, pcb: { ...c.pcb, x: round(c.pcb.x + delta.x), y: round(c.pcb.y + delta.y), placed: true } } : c,
              ),
            }
          : base
        const drawn = m.gids.length ? moveGraphics(moved, m.gids, delta.x, delta.y) : moved
        const texted = (() => {
          if (!m.texts.length) return drawn
          const mv = movableTexts(drawn, m.texts)
          return movePartTexts(moveBoardTexts(drawn, mv.board, delta.x, delta.y), mv.parts, delta.x, delta.y)
        })()
        const grouped = m.more.length ? moveObjects(texted, m.more, delta.x, delta.y) : texted
        return m.vias.length ? moveVias(grouped, m.vias, delta.x, delta.y) : grouped
      })
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "arcEdit") {
      const to = native.altKey ? { x: round(e.world.x, 3), y: round(e.world.y, 3) } : snapPoint(e.world, pcbGrid())
      projectApi().setTransient((base) => moveArcPoint(base, m.id, m.index, to))
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "segmentDrag") {
      const raw = { x: e.world.x - m.start.x, y: e.world.y - m.start.y }
      // A press that wanders a pixel or two is a click: snapping puts the segment's line on the grid, which would move one that is off it.
      if (!m.moved && Math.hypot(raw.x, raw.y) < tol() * 0.5) return
      const delta = native.altKey ? { x: round(raw.x, 3), y: round(raw.y, 3) } : snapSegmentMove(m.plan, raw, pcbGrid())
      shoveDragTo(delta, (base, d) => dragSegment(base, m.plan, d), { x: 0, y: 0 })
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "vertexDrag") {
      const to = native.altKey ? { x: round(e.world.x, 3), y: round(e.world.y, 3) } : snapPoint(e.world, pcbGrid())
      const t0 = projectApi().transientBase?.traces.find((t) => t.id === m.plan.trace)?.points[m.plan.index]
      if (t0) shoveDragTo(to, (base, q) => dragVertex(base, m.plan, q), t0)
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "zoneEdit") {
      const free = native.altKey
      if (m.what === "move") {
        const raw = { x: e.world.x - m.start.x, y: e.world.y - m.start.y }
        const delta = free ? { x: round(raw.x, 3), y: round(raw.y, 3) } : snapPoint(raw, pcbGrid())
        if (!m.moved && delta.x === 0 && delta.y === 0) return
        projectApi().setTransient((base) => ({ ...base, zones: base.zones.map((z) => (z.id !== m.id ? z : m.ring >= 1 ? moveZoneHole(z, m.ring, delta.x, delta.y) : moveZone(z, delta.x, delta.y))) }))
      } else {
        const to = free ? { x: round(e.world.x, 3), y: round(e.world.y, 3) } : snapPoint(e.world, pcbGrid())
        const ins = m.insert
        projectApi().setTransient((base) => ({ ...base, zones: base.zones.map((z) => (z.id === m.id ? setZoneCorner(ins ? insertZoneCorner(z, m.ring, ins.index, ins.at) : z, m.ring, m.index, to) : z)) }))
      }
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "outline") {
      const free = native.altKey
      const to = free ? { x: round(e.world.x, 3), y: round(e.world.y, 3) } : snapPoint(e.world, pcbGrid())
      if (m.what === "move") {
        const raw = { x: e.world.x - m.start.x, y: e.world.y - m.start.y }
        const delta = free ? { x: round(raw.x, 3), y: round(raw.y, 3) } : snapPoint(raw, pcbGrid())
        if (!m.moved && delta.x === 0 && delta.y === 0) return
        projectApi().setTransient((base) => translateOutlinePath(base, m.path, delta.x, delta.y))
      } else {
        projectApi().setTransient((base) => (m.what === "vertex" ? moveOutlineVertex(base, m.path, m.index, to) : moveOutlineArcMid(base, m.path, m.index, to)) ?? base)
      }
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "resize") {
      projectApi().setTransient((base) => {
        const bb = boardBox(base)
        const right = Math.max(bb.minX + 5, snapPoint(e.world, 0.5).x)
        const bottom = Math.min(bb.maxY - 5, snapPoint(e.world, 0.5).y)
        const width = round(right - bb.minX, 2)
        const height = round(bb.maxY - bottom, 2)
        return { ...base, board: { ...base.board, width, height, x: round(bb.minX + width / 2, 3), y: round(bb.maxY - height / 2, 3) } }
      })
      return
    }
    if (m.kind === "idle") {
      // With the double-click list open, the board under the pointer is lit by nothing: only the row pointed at is drawn, as the selection.
      if (picker) {
        setHover(null)
        return
      }
      // The tune tool points at the track its click would tune (`tuneTrackAt`): a pour over it, or its being on another layer, does not hide it.
      const h = uiApi().pcbTool === "tune" ? tuneTrackAt(project, e.world, tol(), layer, pcb.items) : hitTest(project, e.world, tol(), layer, pcb.items, pcb.zoneFills)
      setHover((prev) => (hitSelectionId(prev) === hitSelectionId(h) && prev?.type === h?.type ? prev : h))
    }
  }

  const onPointerUp = () => {
    const m = modeRef.current
    if (m.kind === "marquee") {
      const box = normBox(m.start, m.current)
      const ids: string[] = []
      // With the other layers hidden, only what is drawn (`hitTest`): a Delete must not take what cannot be seen.
      const alone = aloneLayer(project, activeLayerNow())
      const vis = shapeVisibility(alone)
      for (const c of resolvedComponents(project)) {
        if (alone && c.pcb.side !== alone) continue
        const cy = c.pcb.placed ? pcbCourtyard(c) : null
        if (cy && boxesOverlap(box, cy)) ids.push(`c:${c.id}`)
      }
      for (const t of project.traces) if ((!alone || t.layer === alone) && t.points.some((pt) => pointInBox(pt, box))) ids.push(`t:${t.id}`)
      const shownNow = uiApi().layers
      for (const v of project.vias) {
        if ((!alone || viaLayers(project.board, v).includes(alone)) && pointInBox(v, box) && viaShown(shownNow, viaKinds, v.id)) ids.push(`v:${v.id}`)
      }
      ids.push(...marqueeShapes(worldShapes(project), box, vis))
      ids.push(...marqueeTexts(project, box, vis))
      ids.push(...marqueeBoardObjects(project, box, vis))
      const base = m.additive ? uiApi().selection : []
      uiApi().select(expandToGroups(project, [...new Set([...base, ...ids])]))
      setMode({ kind: "idle" })
    } else if (m.kind === "drag" || m.kind === "resize" || m.kind === "outline" || m.kind === "zoneEdit" || m.kind === "arcEdit" || m.kind === "segmentDrag" || m.kind === "vertexDrag") {
      if (m.kind !== "resize" && !m.moved) projectApi().cancelTransient()
      else projectApi().endTransient()
      dragShove.current = null
      dragOk.current = null
      setMode({ kind: "idle" })
    }
  }

  const onDoubleClick = (e: ViewportPointerEvent) => {
    const m = modeRef.current
    if (m.kind === "route") {
      commitRoute(m)
      setMode({ kind: "idle" })
    } else if (m.kind === "draw" && m.tool === "polygon") {
      commitDraw("polygon", m.points)
      setMode({ kind: "idle" })
    } else if (m.kind === "zone") {
      commitZone(m)
      setMode({ kind: "idle" })
    } else if (m.kind === "idle" && tool === "select") {
      // A double click on anything opens it in the Inspector, as KiCad and Altium open an object's properties. Where several things are under the
      // pointer (a track under a part, a via in a pad, a text on a drawing) it lists them first, as Altium does, and the one picked opens.
      const hits = hitsUnder(project, e.world, tol(), layer, pcb)
      if (hits.length > 1) {
        const rows = pickRows(project, hits, { traceNet: pcb.traceNet, viaNet: pcb.viaNet, netName, unit })
        if (rows.length > 1) {
          setPicker({ at: e.world, rows, preview: null })
          setHover(null)
          return
        }
      }
      if (hits.length) inspect(hits[0].id)
    }
  }

  /** Opens a thing in the Inspector. The clicks before a double click picked it (with its group, or the other corner holes), and that selection stays. */
  const inspect = (id: string) => {
    if (!uiApi().selection.includes(id)) uiApi().select([id])
    uiApi().openPanel("inspect")
  }
  const closePicker = useCallback(() => setPicker(null), [])
  const previewPick = useCallback((id: string | null) => setPicker((x) => (x && x.preview !== id ? { ...x, preview: id } : x)), [])

  const closeMenu = useCallback(() => setMenu(null), [])

  /**
   * The right-click menu for what is under the pointer, as KiCad's and Altium's: picked first as a click picks it, unless it is in the selection
   * already, which then stays (a menu for several parts acts on them all).
   */
  const openMenu = (e: ViewportPointerEvent) => {
    const p = projectApi().project!
    const here = activeLayerNow()
    const h = hitTest(p, e.world, tol(), here, pcb.items, pcb.zoneFills)
    const id = hitSelectionId(h)
    if (id && !uiApi().selection.includes(id)) uiApi().select(h?.type === "hole" ? mountingHoles(p.board).map((x) => mountingHoleSelectionId(x.id)) : expandToGroups(p, [id]))
    const target: MenuTarget =
      !h || !id
        ? { kind: "board" }
        : h.type === "pad" || h.type === "component"
          ? { kind: "parts", clicked: h.type === "pad" ? h.pad.componentId : h.id, ...(h.type === "pad" && { netId: h.netId }) }
          : h.type === "trace"
            ? { kind: "copper", what: "track", netId: pcb.traceNet.get(h.id) ?? null, id: h.id }
            : h.type === "via"
              ? { kind: "copper", what: "via", netId: pcb.viaNet.get(h.id) ?? null, id: h.id }
              : h.type === "zone"
                ? { kind: "zone", id: h.id }
                : h.type === "zoneHole"
                  ? { kind: "zoneHole", zone: h.zone, ring: h.ring }
                  : { kind: "other", id }
    setPicker(null)
    setMenu({
      at: e.screen,
      entries: menuEntries(target, {
        project: p,
        pcb,
        layer: here,
        viewer: projectApi().role === "viewer",
        netName,
        fit: () => vpRef.current?.fit(boardBox(projectApi().project!)),
        note: setNote,
        inspect: () => uiApi().openPanel("inspect"),
        paste: () => startPaste(e.world),
      }),
    })
  }

  const onContextMenu = (e: ViewportPointerEvent) => {
    const m = modeRef.current
    if (m.kind === "route") {
      commitRoute(m)
      setMode({ kind: "idle" })
    } else if (m.kind === "draw") {
      if (m.tool === "polygon") commitDraw("polygon", m.points)
      setMode({ kind: "idle" })
    } else if (m.kind === "zone") {
      commitZone(m)
      setMode({ kind: "idle" })
    } else if (m.kind === "paste") {
      projectApi().cancelTransient()
      uiApi().clearSelection()
      setMode({ kind: "idle" })
    } else if (m.kind === "idle") {
      // A right click on a corner of the selected zone or hole takes the corner away (the polygon keeps three); anywhere else it opens the menu.
      const zsel = selectedZoneIds(uiApi().selection)
      const hsel = selectedZoneHoles(uiApi().selection)
      const holeOf = hsel.length === 1 && !zsel.length ? hsel[0] : null
      const zid = zsel.length === 1 ? zsel[0] : holeOf?.zone
      const z = zid ? projectApi().project!.zones.find((x) => x.id === zid) : undefined
      const c = z ? cornerAt(z, e.world, tol() * 1.3, holeOf?.ring) : null
      if (z && c) projectApi().commit((x) => ({ ...x, zones: x.zones.map((q) => (q.id === z.id ? deleteZoneCorner(q, c.ring, c.index) : q)) }))
      else openMenu(e)
    }
  }

  // The palette's Fit board is this view's F.
  useEffect(() => registerBoardFit(() => vpRef.current?.fit(boardBox(projectApi().project!))), [])

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey) return
      const m = modeRef.current
      const key = e.key.toLowerCase()
      const drawKey = !e.altKey ? drawToolForKey(key, e.shiftKey) : undefined
      if (key === "escape") {
        if (m.kind === "route") {
          // Esc finishes the route where it got to and leaves the route tool (a right click finishes it and stays in the tool).
          commitRoute(m)
          setMode({ kind: "idle" })
          uiApi().setPcbTool("select")
        } else if (m.kind === "draw" || m.kind === "dim" || m.kind === "zone") {
          setMode({ kind: "idle" })
        } else if (m.kind === "paste") {
          projectApi().cancelTransient()
          uiApi().clearSelection()
          setMode({ kind: "idle" })
        } else if (m.kind === "drag" || m.kind === "resize" || m.kind === "outline" || m.kind === "zoneEdit" || m.kind === "arcEdit" || m.kind === "segmentDrag" || m.kind === "vertexDrag") {
          projectApi().cancelTransient()
          setMode({ kind: "idle" })
        } else if (m.kind === "slot") {
          setMode({ kind: "idle" })
        } else {
          uiApi().clearSelection()
          uiApi().setPcbTool("select")
          uiApi().setHighlightNet(null)
        }
        return
      }
      if (m.kind === "paste") {
        // R turns what is being pasted a quarter turn, counter-clockwise as seen as R turns a selection (`quarterTurn`), Shift+R the other way;
        // the board's other keys wait for the click that drops it.
        if (key === "r") {
          const next = { ...m, turn: (m.turn + quarterTurn(e.shiftKey) + 360) % 360 }
          modeRef.current = next
          setMode(next)
          const at = cursorRef.current ?? next.start
          followPaste(next, snapPoint({ x: at.x - next.start.x, y: at.y - next.start.y }, pcbGrid()))
        }
        return
      }
      if (m.kind === "route") {
        // The piece to the pointer is worked out again after a change to how it is drawn.
        const redraw = (next: Routing) => {
          modeRef.current = next
          setMode(next)
          const at = cursorRef.current
          if (at && !next.arc) updateHead(next, at)
          else if (next.arc) {
            // An arc piece pushes nothing: the board shows only what the route has put down and what its corners so far pushed.
            const run = projectApi().transientBase ? routeRef.current : null
            const s = run?.session
            setHead(null)
            if (run && s) {
              s.head = null
              s.to = null
              if (!s.shown || !samePush(s.shown, stageOf(s))) {
                const st = (s.shown = stageOf(s))
                projectApi().setTransient((base) => applyShove(piecesOn(run, base), st))
              }
            }
          }
        }
        const session = projectApi().transientBase ? (routeRef.current?.session ?? null) : null
        if (m.pair && key === "d") {
          // #436: one trace instead, from the copper clicked (a pad escape): the pair starts again from the two traces' ends.
          if (m.points.length > 1) setNote("D routes one trace from where the pair began: take the corners back first (Backspace)")
          else {
            if (routeRef.current) routeRef.current.session = null
            pairEndRef.current = null
            redraw({ kind: "route", layer: m.layer, points: [m.pair.start[m.pair.own]], netId: m.netId, diagonalFirst: m.diagonalFirst })
            setNote(`${m.pair.own === "p" ? m.pair.pName : m.pair.nName} on its own`)
          }
        } else if (m.pair && (key === "v" || key === "a" || key === "w")) {
          setNote(
            key === "v"
              ? "A pair changes layer at two vias: finish it here, put a via on each trace, and route the pair on from them"
              : key === "a"
                ? "A pair is routed with straight and 45° pieces"
                : `The pair is ${m.pair.className}'s pair width and gap: change them in Rules › Net classes`,
          )
        } else if (key === "v") placeViaAndSwitch()
        else if (key === "a") redraw({ ...m, arc: m.arc ? undefined : { mid: null } })
        else if (key === "/") {
          // The bend picked by hand: it stays until the next corner, whichever way the pointer goes.
          const last = m.points[m.points.length - 1]
          posture.current = { from: last, dir: null, manual: true }
          redraw({ ...m, diagonalFirst: !m.diagonalFirst })
        } else if (key === "w") {
          // The corners so far keep their width, put down with what they pushed; the route carries on from the last one at the next width.
          const p = projectApi().project!
          const width = nextPreferredWidth(p.rules, m.width ?? netTraceWidth(p.rules, netNameOf(p, m.netId)))
          if (m.points.length > 1) putDown(m, [m.points[m.points.length - 1]], session ? stageOf(session) : null, null)
          redraw({ ...m, points: m.points.slice(-1), width })
        } else if (key === "backspace") {
          e.preventDefault()
          const run = projectApi().transientBase ? routeRef.current : null
          // A click's whole piece goes (it may have several corners, round what was in the way), with what it pushed.
          const back = session && session.stages.length > 1 ? session.stages[session.stages.length - 2].count : m.points.length - 1
          if (back >= 1 && m.points.length > 1) {
            if (session) {
              dropCorners(session, back)
              session.to = null
            }
            redraw({ ...m, points: m.points.slice(0, back), arc: m.arc ? { mid: null } : undefined })
          } else if (run?.pieces.length) {
            // Back past a via (a change of width, an arc): it goes with what it pushed, and the route is as it was before it.
            const piece = run.pieces.pop()!
            run.made = null
            run.session = piece.session
            if (piece.session) {
              piece.session.head = null
              piece.session.to = null
              piece.session.shown = null
            }
            projectApi().setTransient((base) => piecesOn(run, base))
            uiApi().setActiveLayer(piece.before.layer)
            posture.current = null
            redraw(piece.before)
          } else {
            dropRoute()
            setMode({ kind: "idle" })
          }
        }
        return
      }
      // A viewer's drawing tools are off, as their buttons are.
      const viewer = projectApi().role === "viewer"
      if (m.kind === "dim" && key === "backspace") {
        e.preventDefault()
        if (m.points.length > 1) setMode({ ...m, points: m.points.slice(0, -1) })
        else setMode({ kind: "idle" })
        return
      }
      if (m.kind === "zone") {
        if (key === "enter") {
          e.preventDefault()
          commitZone(m)
          setMode({ kind: "idle" })
          return
        }
        if (key === "backspace") {
          e.preventDefault()
          if (m.points.length > 1) setMode({ ...m, points: m.points.slice(0, -1) })
          else setMode({ kind: "idle" })
          return
        }
      }
      if (m.kind === "draw") {
        if (key === "enter" && m.tool === "polygon") {
          e.preventDefault()
          commitDraw("polygon", m.points)
          setMode({ kind: "idle" })
          return
        }
        if (key === "backspace") {
          e.preventDefault()
          if (m.points.length > 1) setMode({ ...m, points: m.points.slice(0, -1) })
          else setMode({ kind: "idle" })
          return
        }
      }
      if (!viewer && key === ZONE_TOOL_KEY.toLowerCase() && !e.altKey) uiApi().setPcbTool(tool === "zone" ? "select" : "zone")
      else if (!viewer && key === KEEPOUT_TOOL_KEY.toLowerCase() && !e.altKey) uiApi().setPcbTool(tool === "keepout" ? "select" : "keepout")
      else if (!viewer && key === PLACEMENT_TOOL_KEY.toLowerCase() && !e.altKey) uiApi().setPcbTool(tool === "placement" ? "select" : "placement")
      else if (!viewer && key === "o" && !e.altKey) uiApi().setPcbTool(tool === "slot" ? "select" : "slot")
      else if (!viewer && key === DIMENSION_TOOL_KEY.toLowerCase() && !e.altKey) uiApi().setPcbTool(tool === "dimension" ? "select" : "dimension")
      else if (!viewer && key === TEXT_TOOL_KEY.toLowerCase() && !e.altKey) uiApi().setPcbTool(tool === "text" ? "select" : "text")
      else if (!viewer && drawKey) uiApi().setPcbTool(tool === drawKey ? "select" : drawKey)
      else if (key === "w" && !viewer) uiApi().setPcbTool("route")
      else if (key === "v") uiApi().setPcbTool(tool === "select" && !viewer ? "via" : "select")
      else if (key === "s" && e.shiftKey) cycleOtherLayers()
      else if (key === "s") uiApi().setPcbTool("select")
      else if (key === "l") stepActiveLayer(e.shiftKey ? -1 : 1)
      else if ((key === "pagedown" || key === "pageup") && uiApi().cursor) {
        // The page keys go down and up the stack, as L and ⇧L do, while the pointer is on the board; over a panel they still scroll it.
        e.preventDefault()
        stepActiveLayer(key === "pagedown" ? 1 : -1)
      } else if (key === "f" && !e.shiftKey) {
        if (!flipSelected()) vpRef.current?.fit(boardBox(projectApi().project!))
      } else if (key === "f" && e.shiftKey && !e.altKey) {
        // The board seen from below, or from above again (KiCad's Flip board view, Altium's V B).
        flipBoardView()
      } else if (key === "r") {
        const said = rotateSelected(e.shiftKey)
        if (said) setNote(said)
      } else if (key === "delete" || key === "backspace") {
        const res = deleteSelected()
        if (res.done) e.preventDefault()
        else if (res.note) setNote(res.note)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [commitRoute, commitDraw, commitZone, placeViaAndSwitch, tool])

  // A routing mode picked while routing (the toolbar, the palette) applies to the piece to the pointer at once.
  useEffect(() => {
    const m = modeRef.current
    const at = cursorRef.current
    if (m.kind !== "route" || m.arc || !at) return
    const s = projectApi().transientBase ? routeRef.current?.session : null
    if (s) {
      s.to = null
      s.head = null
    }
    updateHead(m, at)
  }, [routeMode])

  // Leaving the board view mid-route (for the schematic, say) finishes the route where it got to, as Esc does: what it pushed never stays on the
  // board without it.
  useEffect(
    () => () => {
      const m = modeRef.current
      if (m.kind === "route" && projectApi().transientBase && routeRef.current) commitRoute(m)
    },
    [commitRoute],
  )

  // Copy, paste and duplicate (⌘C, ⌘V, ⌘D): what each makes is `boardClipboard.ts`'s. A paste follows the pointer until a click drops it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      const key = e.key.toLowerCase()
      if ((key !== "c" && key !== "v" && key !== "d") || modeRef.current.kind !== "idle") return
      if (key === "c") {
        // Text selected on the page (Sakura's reply, a panel) is copied as text.
        if (!hasTextSelection() && copyBoardSelection()) e.preventDefault()
        return
      }
      if (key === "d") {
        // The browser's own ⌘D (a bookmark) is never what a press on the board means.
        e.preventDefault()
        if (projectApi().role !== "viewer") duplicateBoardSelection(pcbGrid())
        return
      }
      if (projectApi().role === "viewer") return
      if (!hasBoardClip()) return
      e.preventDefault()
      startPaste()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [startPaste])

  // The palette's and the right-click menu's Paste is this view's ⌘V; leaving the view mid-paste drops nothing.
  useEffect(() => registerBoardPaste(startPaste), [startPaste])
  useEffect(
    () => () => {
      if (modeRef.current.kind === "paste") projectApi().cancelTransient()
    },
    [],
  )

  // Group and ungroup, as KiCad has them (Ctrl or Cmd G, with Shift to take a group apart).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || !(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "g") return
      e.preventDefault()
      if (e.shiftKey) ungroupSelected()
      else groupSelected()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  // ---------- render ----------
  const bb = boardBox(project)
  const outlinePaths = project.board.outline?.paths
  const selectedOutline = selection.map(parseOutlineSelectionId).find((x) => x !== null) ?? null
  const selectedArcs = selectionIds(selection, "t").length === 1 ? project.traces.filter((t) => selected.has(`t:${t.id}`) && isArcTrace(t)) : []
  const selectedLines = selectionIds(selection, "t").length === 1 ? project.traces.filter((t) => selected.has(`t:${t.id}`) && !isArcTrace(t)) : []
  // Over a straight track the pointer shows the way a drag moves the segment under it: square to it.
  const hoveredSegment = (() => {
    if (mode.kind === "segmentDrag") return { a: mode.plan.a, b: mode.plan.b }
    if (mode.kind !== "idle" || tool !== "select" || hover?.type !== "trace") return null
    const t = project.traces.find((x) => x.id === hover.id)
    if (!t || isArcTrace(t) || touchesGroup(project, [`t:${t.id}`]) || !t.points[hover.seg + 1]) return null
    return { a: t.points[hover.seg], b: t.points[hover.seg + 1] }
  })()
  const r = Math.min(project.board.cornerRadius, project.board.width / 2, project.board.height / 2)
  const cursorCss = tool === "route" || tool === "tune" || mode.kind === "route" || isDrawTool(tool) || tool === "text" || tool === "dimension" || tool === "zone" || tool === "keepout" || tool === "placement" ? "crosshair" : tool === "via" ? "cell" : hover?.type === "boardHandle" ? (flipped ? "nesw-resize" : "nwse-resize") : mode.kind === "vertexDrag" ? "move" : hoveredSegment ? acrossCursor(hoveredSegment.a, hoveredSegment.b, flipped) : "default"
  // What the render below draws from, made again only when what it depends on changes: hovering or selecting draws the editor again, and on a
  // board of 1,566 parts each of these went through thousands of things every time.
  const placed = useMemo(() => resolvedComponents(project).filter((c) => c.pcb.placed && onBoard(c)), [project])
  // The active layer is in front, whole and in its full colour; the others lie in stack order (the back first) behind it, softer, dimmed or not drawn
  // (`otherLayers`, as KiCad's inactive layer modes and Altium's single layer mode). Their pours are drawn under all of their copper, so a plane
  // between them hides no other layer's tracks, and the front layer's pour is a little see-through over them (`copperLook`).
  const stack = copperLayers(project.board)
  const copperOn = (l: CopperLayer) => copperShown({ layers, hiddenCopper }, l)
  // Seen from below the order runs the other way: the top is the farthest (`layerDrawOrder`).
  const layerOrder = layerDrawOrder(stack, layer, flipped)
  const front = frontLayer(stack, layer, copperOn)
  /** Whether a copper layer is drawn: shown, and the front one when the other layers are hidden. */
  const drawn = (l: CopperLayer) => copperOn(l) && (otherLayers !== "hide" || l === front)
  const lookOf = (l: CopperLayer) => copperLook(l, l === front, otherLayers)
  /** A net's colour (#434), by the analysis's net id; null where it has none and its copper is drawn in its layer's. */
  const netColor = (net: string | null | undefined): string | null => (net ? (looks.color.get(net) ?? null) : null)
  // The looks of the coloured nets on each layer, made once a render: a board draws each of thousands of tracks with one.
  const netLookKept = new Map<string, CopperLook>()
  const ratsnestColor = (net: string): string | null => {
    const c = netColor(net)
    return c ? netRatsnestColor(c) : null
  }
  /** How a net's copper is drawn on a layer: in the net's colour where it has one, else as the layer's. */
  const lookFor = (l: CopperLayer, net: string | null | undefined): CopperLook => {
    const c = netColor(net)
    if (!c) return lookOf(l)
    const key = `${c}|${l}`
    let look = netLookKept.get(key)
    if (!look) netLookKept.set(key, (look = netCopperLook(c, l === front, otherLayers)))
    return look
  }
  /** A pad's colour: one through the board alike on every layer, one on a single layer in that layer's look; either in its net's colour where it has one. */
  const padColorOf = (padLayers: readonly CopperLayer[], net: string | null | undefined): string => {
    if (padLayers.length >= 2) {
      const c = netColor(net)
      return c ? netPadColor(c) : PCB.pad
    }
    return lookFor(padLayers[0], net).pad
  }
  const behind = layerOrder.filter((l) => l !== front && drawn(l))
  /**
   * A via's ring as the board draws it, or null when none of its layers is drawn or the Layers menu hides its kind: one that does not run the
   * whole stack (X5) in the colour of the layer it starts on, dashed, and softer or dimmed like that layer's tracks when it does not reach the
   * front layer; a stitching via through the board dark, with a light drill.
   */
  const viaLook = (v: Via): { ringColor: string; partial: boolean; stitching: boolean } | null => {
    if (!viaShown(layers, viaKinds, v.id)) return null
    const span = viaLayers(project.board, v)
    if (!span.some((l) => drawn(l))) return null
    const partial = v.kind !== undefined
    const stitches = !partial && viaKinds().has(v.id)
    const starts = span.find((l) => drawn(l)) ?? span[0]
    // A via of a net that has a colour (#434) has its ring in it.
    const net = pcb.viaNet.get(v.id)
    const own = netColor(net)
    const ringColor = partial ? (span.includes(front) ? (own ?? copperColor(starts)) : lookFor(starts, net).track) : own ? netViaColor(own, stitches) : stitches ? PCB.stitchVia : PCB.via
    return { ringColor, partial, stitching: stitches }
  }
  // An explicit highlight (from the net list) dims everything else; hover only outlines.
  const dimOthers = !!highlightNet
  const selectedComps = selectionIds(selection, "c")
  const barComponent = selectedComps.length === 1 && mode.kind === "idle" ? project.components.find((c) => c.id === selectedComps[0]) : undefined
  // A selected zone with a polygon, or a selected hole of one (#428), has a bar of its own over it: add a cutout, fence a hole, delete it.
  const barZone = (() => {
    if (selection.length !== 1 || mode.kind !== "idle" || tool !== "select" || projectApi().role === "viewer") return null
    const hole = parseZoneHoleSelectionId(selection[0])
    const z = project.zones.find((x) => x.id === (hole ? hole.zone : selection[0].startsWith("z:") ? selection[0].slice(2) : ""))
    if (!z || !takesCutout(z)) return null
    const box = hole ? (zoneHoleRings(z).find((r) => r.ring === hole.ring)?.box ?? null) : zoneBox(z)
    return box ? { zone: z, ring: hole?.ring ?? 0, box } : null
  })()
  const fencePreview = useFenceUi((s) => s.preview)

  const routeWidth = (mode.kind === "route" ? mode.width : undefined) ?? netTraceWidth(project.rules, mode.kind === "route" ? netName(mode.netId) : null)
  // #436: a pair's two traces as the route would put them down now, and the skew they leave.
  const pairShown = mode.kind === "route" && mode.pair ? ((head as PairHead | null)?.pair ?? pairTraces(pairSpecOf(mode.pair, mode.layer, mode.points), mode.points.slice(-1))) : null
  const skew = mode.kind === "route" && mode.pair && pairShown ? pairSkew(mode.pair, pairShown) : null
  // #433: the net's length as the route stands, live: the net as the route began, what it has put down, and the piece to the pointer.
  const routeLength = mode.kind === "route" && mode.netId ? liveRouteLength(projectApi().transientBase ?? project, netName(mode.netId), routeRef.current?.pieces ?? [], [...mode.points, ...(head ? head.path : cursor ? routePreview(mode, cursor) : []).slice(1)]) : null
  // Drawings on screen, by what they are drawn as: copper in its layer's group, silkscreen with the part silk, the rest muted.
  const vis: ShapeVisibility = useMemo(() => ({ hidden: hiddenShapeLayers, layers }), [hiddenShapeLayers, layers])
  const shown = useMemo(() => visibleShapes(worldShapes(project), vis), [project, vis])
  // X29: the fills of the zones on mask, paste, silkscreen and user layers.
  const otherFills = useMemo(() => nonCopperFills(project), [project])
  const otherShown = (name: string) => !hiddenShapeLayers[name] && (shapeLayerInfo(name)?.kind !== "silk" || layers.silk)
  const hlName = highlightNet ? netName(highlightNet) : null
  const shapeDim = (net: string | undefined) => (dimOthers && net !== hlName ? 0.3 : 1)
  /** How strongly the other side is drawn (its silkscreen, drawings and parts): softer, fainter or not at all, as the other copper layers are. */
  const farSide = otherSideOpacity(otherLayers)
  const sideOpacity = (layerName: string) => {
    const side = shapeLayerInfo(layerName)?.side
    return side && side !== front ? farSide : 1
  }
  const shapeKindOf = (layerName: string) => shapeLayerInfo(layerName)?.kind ?? "user"
  const drawPreview = mode.kind === "draw" && cursor ? previewShape(mode.tool, mode.points, cursor, drawStyle()) : null
  const dimensionPreview = tool === "dimension" && cursor ? buildDimension(dimensionKind, drawLayer, mode.kind === "dim" ? mode.points : [], cursor) : null
  // The groups a selection is in, each framed (the box of what is in it).
  const selectedGroupFrames = (() => {
    if (!project.groups?.length || !selection.length) return []
    const frames = new Map<string, { id: string; box: NonNullable<ReturnType<typeof selectionBounds>> }>()
    for (const s of selection) {
      const m = s.slice(2)
      const top = topGroup(project, m)
      if (!top || frames.has(top.id)) continue
      const box = selectionBounds(project, groupSelection(project, top))
      if (box) frames.set(top.id, { id: top.id, box })
    }
    return [...frames.values()]
  })()
  // Texts on screen, by what their layer is for; none on a board that has none.
  const shownTexts = useMemo(() => visibleTexts(project, vis), [project, vis])
  const markers = useMemo(() => pcb.violations.filter((v) => v.severity === "error"), [pcb])

  // The board as drawn (its copper, holes, drawings, texts and silkscreen) and the marks on it (courtyards, ratsnest, errors), made again only when
  // what they show changes, at the zoom step of `drawingPx`: a pan, a zoom within a step and a move of the pointer give React the same elements, so
  // it compares nothing of a board of 100,000 of them (CERN's Macbeth took 1.5 s for each step of a pan, and for each move of the pointer).
  const boardDrawing = (px: number): ReactNode =>
    keepDrawing(drawings.current, dragKept ? "board!" : "board", [project, pcb, keptSelection, heldNet, layer, layers, hiddenCopper, hiddenShapeLayers, otherLayers, pourLook, px, imagesRead, flipped], () => {
      const netOf = (it: CopperItem) => (it.kind === "pad" ? it.netId : null)
      const dim = (net: string | null | undefined) => (dimOthers && net !== highlightNet ? 0.3 : 1)
      const movingTeardrop = teardropsMoving(dragBase, project)
      // A layer's pours: filled, or the edge of their copper alone (`pourLook`), which leaves what lies under them in plain sight.
      const pourDrawing = (l: CopperLayer) => {
        if (pourLook === "hidden") return null
        return (
          <g key={`pour-${l}`}>
            {pours
              .filter((f) => f.layer === l && !f.teardrop)
              .map((f) => {
                const look = lookFor(l, f.netId)
                return pourLook === "outline" ? (
                  <path key={f.zoneId} d={f.d} fill="none" stroke={look.track} strokeWidth={1.2 * px} strokeLinejoin="round" strokeOpacity={dim(f.netId)} />
                ) : (
                  <path key={f.zoneId} d={f.d} fill={look.pour} fillRule="evenodd" fillOpacity={look.pourOpacity * dim(f.netId)} />
                )
              })}
          </g>
        )
      }
      // A layer's tracks, copper drawings and text and surface-mount pads, in its look, or their net's colour where it has one (#434).
      const copperDrawing = (l: CopperLayer) => {
        const look = lookOf(l)
        const byName = netLooks(project.rules)
        return (
          <g key={`copper-${l}`}>
            {/* The tracks: the copper, as a path for each width and colour, then the lit net's tracks lit over it at their own width */}
            {(() => {
              const copper: [number, PathPiece][] = []
              const lit: [number, PathPiece][] = []
              // Teardrops are the tracks' copper, drawn as the tracks are (whatever the pours' look); one whose track a drag is moving waits for the drop.
              for (const f of pours) {
                if (!f.teardrop || f.layer !== l || movingTeardrop(f.zoneId)) continue
                const fill = lookFor(l, f.netId).track
                copper.push([dim(f.netId), { style: `teardrop|${fill}`, props: { fill, fillRule: "nonzero" }, d: f.d }])
              }
              for (const tr of project.traces) {
                if (tr.layer !== l) continue
                const net = pcb.traceNet.get(tr.id) ?? null
                const d = traceD(tr)
                const stroke = lookFor(l, net).track
                copper.push([dim(net), { style: `track|${tr.width}|${stroke}`, props: { fill: "none", stroke, strokeWidth: tr.width, strokeLinecap: "round", strokeLinejoin: "round" }, d }])
                if (heldNet && net === heldNet) lit.push([dim(net), litTrack(d, tr.width, false)])
              }
              return fadedPaths([...copper, ...lit])
            })()}
            {byOpacity(
              shown
                .filter((s) => shapeKindOf(s.shape.layer) === "copper" && layerOfKicadName(s.shape.layer) === l)
                .map((s): Faded => {
                  const own = byName.colorOf(s.shape.net)
                  return [shapeDim(s.shape.net), <ShapeDraw key={s.id} shape={s.shape} color={own ? netCopperLook(own, l === front, otherLayers).track : look.track} px={px} selected={false} />]
                }),
            )}
            {shownTexts
              .filter((tx) => textLayerKind(tx.layer) === "copper" && layerOfKicadName(tx.layer) === l)
              .map((tx) => (
                <TextDraw key={tx.id} t={tx} project={project} px={px} selected={false} color={look.track} flipped={flipped} />
              ))}
            {padPaths(
              pcb.items.flatMap((it) =>
                it.kind === "pad" && it.layers.length === 1 && it.layers[0] === l
                  ? [{ opacity: dim(netOf(it)), pad: it.pad, id: it.id, color: lookFor(l, it.netId).pad, highlight: !!heldNet && it.netId === heldNet }]
                  : [],
              ),
              px,
            )}
          </g>
        )
      }
      return (
        <g>
          {layers.board && outlinePaths?.length ? (
            <OutlineDraw paths={outlinePaths} selected={selectedOutline} px={px} />
          ) : layers.board ? (
            <rect x={bb.minX} y={bb.minY} width={bb.maxX - bb.minX} height={bb.maxY - bb.minY} rx={r} fill={PCB.board} stroke={PCB.edge} strokeWidth={Math.max(0.15, 2 * px)} />
          ) : null}

          {/* Reference images, under everything else, as KiCad draws a bitmap */}
          {(project.images ?? []).filter((m) => imageShown(m, vis)).map((m) => (
            <ReferenceImageDraw key={m.id} image={m} px={px} selected={selected.has(`i:${m.id}`)} flipped={flipped} />
          ))}

          {/* The layers behind the front one: all their pours, then all their copper, so no layer's plane hides another's tracks */}
          {behind.map(pourDrawing)}
          {behind.map(copperDrawing)}
          {/* The front layer, whole, over them */}
          {drawn(front) && pourDrawing(front)}
          {drawn(front) && copperDrawing(front)}

          {/* Through-hole pads, mounting holes and vias span the layers they have copper on (every one for a through-hole pad and a through via) */}
          {stack.some((l) => drawn(l)) && (
            <>
              {padPaths(
                pcb.items.flatMap((it) =>
                  it.kind === "pad" && it.layers.length >= 2 && it.layers.some((l) => drawn(l))
                    ? [{ opacity: dim(netOf(it)), pad: it.pad, id: it.id, color: padColorOf(it.layers, it.netId), highlight: !!heldNet && it.netId === heldNet }]
                    : [],
                ),
                px,
              )}
              {viaPaths(
                project.vias.flatMap((v) => {
                  const look = viaLook(v)
                  const net = pcb.viaNet.get(v.id) ?? null
                  return look ? [{ opacity: dim(net), via: v, ...look, lit: !!heldNet && net === heldNet }] : []
                }),
                px,
              )}
            </>
          )}

          {/* Drawings on mask, paste, fabrication, courtyard, adhesive and user layers: thin and muted, under the silkscreen */}
          {byOpacity(
            shown
              .filter((s) => {
                const k = shapeKindOf(s.shape.layer)
                return k !== "copper" && k !== "silk"
              })
              .map((s): Faded => [shapeDim(s.shape.net) * sideOpacity(s.shape.layer) * 0.85, <ShapeDraw key={s.id} shape={s.shape} color={shapeLayerColor(s.shape.layer)} px={px} selected={false} />]),
          )}

          <OtherZoneFills fills={otherFills} silk={false} shown={otherShown} opacityOf={(name) => sideOpacity(name) * 0.85} />

          {/* Text on mask, paste, fabrication, courtyard, adhesive, user and edge layers: muted, under the silkscreen */}
          {byOpacity(
            shownTexts
              .filter((tx) => {
                const k = textLayerKind(tx.layer)
                return k !== "copper" && k !== "silk"
              })
              .map((tx): Faded => [(textSide(tx.layer) && textSide(tx.layer) !== front ? farSide : 1) * 0.85, <TextDraw key={tx.id} t={tx} project={project} px={px} selected={false} flipped={flipped} />]),
          )}

          {/* PCB points (X23): the board's and those of the parts on it, on the layers they name */}
          {byOpacity(
            worldPoints(project, placed)
              .filter((pt) => otherShown(pt.layer))
              .map((pt, i): Faded => [sideOpacity(pt.layer) * 0.85, <PointMark key={`pt${i}`} x={pt.x} y={pt.y} size={pt.size} color={shapeLayerColor(pt.layer)} px={px} />]),
          )}

          {/* Silkscreen: part outlines, designators and free text */}
          {layers.silk && (
            <>
              {byOpacity(
                shownTexts
                  .filter((tx) => textLayerKind(tx.layer) === "silk")
                  .map((tx): Faded => [textSide(tx.layer) !== front ? farSide : 1, <TextDraw key={tx.id} t={tx} project={project} px={px} selected={false} flipped={flipped} />]),
              )}
              <OtherZoneFills fills={otherFills} silk shown={otherShown} opacityOf={sideOpacity} />
              {byOpacity(
                shown
                  .filter((s) => shapeKindOf(s.shape.layer) === "silk")
                  .map((s): Faded => [sideOpacity(s.shape.layer), <ShapeDraw key={s.id} shape={s.shape} color={shapeLayerColor(s.shape.layer)} px={px} selected={false} />]),
              )}
              {byOpacity(
                placed.map((c): Faded => [
                  c.pcb.side === front ? 1 : farSide,
                  <g key={`s${c.id}`}>
                    {pcbSilk(c).map((path, i) => (
                      <polyline
                        key={i}
                        points={path.map((p) => `${p.x},${p.y}`).join(" ")}
                        fill="none"
                        stroke={c.pcb.side === "top" ? PCB.silk : PCB.silkBottom}
                        strokeWidth={SILK_WIDTH}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}
                    {designators.get(c.id) && <DesignatorText d={designators.get(c.id)!} flipped={flipped} />}
                  </g>,
                ]),
              )}
            </>
          )}
        </g>
      )
    })
  // The net being routed shows its ratsnest even where it is hidden (#434): the lines say where the route has to go.
  const passingRatsnest = !!passingNet && (!looks.hidden.has(passingNet) || (mode.kind === "route" && mode.netId === passingNet))
  const passingHighlight = (px: number): ReactNode =>
    keepDrawing(drawings.current, "passing", [project, pcb, passingNet, passingRatsnest, layer, layers, hiddenCopper, otherLayers, px, flipped], () => {
      if (!passingNet) return null
      // As few paths as the board's own copper (`boardPaths.tsx`), from the net's own copper (`netCopper`): pointing at a pad of a ground net lights
      // thousands of pieces of copper. It is drawn over the whole board, so only the front layer's copper is drawn again (it is on top anyway): the
      // other layers' tracks are lit alone and their pads get their lit outline, and none of their copper covers what lies above it. A lit track
      // is lit at its own width (`litTrack`): a glow round it read as a wider track.
      const net = netCopper(project, pcb, passingNet) ?? { traces: [], pads: [], vias: [] }
      return (
        <g>
          {layerOrder.map((l) => {
            if (!drawn(l)) return null
            const copper: PathPiece[] = []
            const lit: PathPiece[] = []
            for (const tr of net.traces) {
              if (tr.layer !== l) continue
              const d = traceD(tr)
              if (l === front) copper.push({ style: `track|${tr.width}`, props: { fill: "none", stroke: netColor(passingNet) ?? copperColor(l), strokeWidth: tr.width, strokeLinecap: "round", strokeLinejoin: "round" }, d })
              lit.push(litTrack(d, tr.width, l !== front))
            }
            return (
              <g key={l}>
                {mergedPaths([...copper, ...lit])}
                {padPaths(
                  net.pads.flatMap((it) => (it.layers.length === 1 && it.layers[0] === l ? [{ opacity: 1, pad: it.pad, id: it.id, color: padColorOf(it.layers, passingNet), highlight: true, outline: l !== front }] : [])),
                  px,
                )}
              </g>
            )
          })}
          {padPaths(
            net.pads.flatMap((it) => (it.layers.length >= 2 && it.layers.some((l) => drawn(l)) ? [{ opacity: 1, pad: it.pad, id: it.id, color: padColorOf(it.layers, passingNet), highlight: true }] : [])),
            px,
          )}
          {viaPaths(
            net.vias.flatMap((v) => {
              const look = viaLook(v)
              return look ? [{ opacity: 1, via: v, ...look, lit: true }] : []
            }),
            px,
          )}
          {layers.ratsnest &&
            passingRatsnest &&
            ratsnestPaths(
              pcb.ratsnest.filter((rl) => rl.netId === passingNet),
              px,
              () => null,
              passingNet,
            )}
        </g>
      )
    })
  const hoveredPart = hover?.type === "component" ? hover.id : null
  const selectionDrawing = (px: number): ReactNode =>
    keepDrawing(drawings.current, "selection", [project, pcb, selection, hoveredPart, layer, layers, hiddenCopper, hiddenShapeLayers, otherLayers, px, flipped], () => {
      if (!selection.length && !hoveredPart) return null
      // Drawn over the board as the lit net is (`passingHighlight`), and every piece at its own size, never bigger: a selected track keeps its width
      // (`selectedTrack`), and one of a layer behind the front one is lit alone, over the front layer's copper. Nothing on a copper layer that is
      // hidden is drawn.
      const onShownCopper = (name: string) => {
        const l = layerOfKicadName(name)
        return !!l && drawn(l)
      }
      return (
        <g>
          {layerOrder.map((l) =>
            drawn(l)
              ? project.traces
                  .filter((tr) => tr.layer === l && selected.has(`t:${tr.id}`))
                  .map((tr) => <g key={tr.id}>{mergedPaths(selectedTrack(traceD(tr), tr.width, px, l === front ? (netColor(pcb.traceNet.get(tr.id)) ?? copperColor(l)) : null))}</g>)
              : null,
          )}
          {stack.some((l) => drawn(l)) &&
            mountingHoles(project.board)
              .filter((h) => selected.has(mountingHoleSelectionId(h.id)))
              .map((h) => (
                <g key={h.id}>
                  <circle cx={h.x} cy={h.y} r={h.diameter / 2} fill={PCB.select} />
                  <circle cx={h.x} cy={h.y} r={h.drill / 2} fill={PCB.hole} />
                </g>
              ))}
          {padPaths(
            selection.flatMap((id) => {
              const sp = parsePadSelectionId(id) ? selectedPad(project, pcb.items, id) : null
              return sp && sp.pad.layers.some((l) => drawn(l)) ? [{ opacity: 1, pad: sp.pad, id, color: PCB.select, highlight: true }] : []
            }),
            px,
          )}
          {project.vias
            .filter((v) => selected.has(`v:${v.id}`) && viaShown(layers, viaKinds, v.id) && viaLayers(project.board, v).some((l) => drawn(l)))
            .map((v) => (
              <g key={v.id}>
                <circle cx={v.x} cy={v.y} r={v.diameter / 2} fill={PCB.select} />
                <circle cx={v.x} cy={v.y} r={v.drill / 2} fill={PCB.hole} />
              </g>
            ))}
          {shown
            .filter((x) => selected.has(x.select ?? x.id) && (shapeKindOf(x.shape.layer) !== "copper" || onShownCopper(x.shape.layer)))
            .map((x) => {
              const copper = shapeKindOf(x.shape.layer) === "copper"
              return <ShapeDraw key={x.id} shape={x.shape} color={copper ? copperColor(layerOfKicadName(x.shape.layer) ?? layer) : shapeLayerColor(x.shape.layer)} px={px} selected />
            })}
          {shownTexts
            .filter((tx) => selected.has(tx.id) && (textLayerKind(tx.layer) !== "copper" || onShownCopper(tx.layer)))
            .map((tx) => (
              <TextDraw key={tx.id} t={tx} project={project} px={px} selected flipped={flipped} />
            ))}
          {placed.map((c) => {
            const isSel = selected.has(`c:${c.id}`)
            const isHover = c.id === hoveredPart
            if (!isSel && !isHover) return null
            const cy = pcbCourtyard(c)
            if (!cy) return null
            return (
              <rect
                key={`cy${c.id}`}
                data-hover-part={isHover && !isSel ? c.ref : undefined}
                x={cy.minX}
                y={cy.minY}
                width={cy.maxX - cy.minX}
                height={cy.maxY - cy.minY}
                fill={isSel ? PCB.selectSoft : "none"}
                stroke={PCB.select}
                strokeOpacity={isSel ? 1 : 0.7}
                strokeWidth={(isSel ? 1.6 : 1.2) * px}
                strokeDasharray={c.flags?.dnp ? `${5 * px} ${3 * px}` : undefined}
              />
            )
          })}
        </g>
      )
    })
  // A drag of parts on a big board keeps the drawing it began with (the parts it moves are seen where they were too) and draws them over it where they
  // are: drawing the whole board again took seconds a frame on one of 1,566 parts. A drag that moves drawings, texts, vias or a group's other things draws
  // the board again, so they are seen where they are. A drag that reshapes tracks keeps it too, and draws the tracks it changed over it.
  // A route that pushes copper aside (push and shove) is a drag of the tracks and vias it pushes.
  const reshaping = mode.kind === "segmentDrag" || mode.kind === "vertexDrag" || (mode.kind === "route" && dragBase !== null)
  const dragKept = pcb.items.length > DRAG_FOLLOW_ITEMS && ((mode.kind === "drag" && !mode.gids.length && !mode.texts.length && !mode.more.length && !mode.vias.length) || reshaping)
  const movedParts = dragKept && mode.kind === "drag" ? new Set(mode.ids) : null
  const reshapedTraces = dragKept && reshaping && dragBase ? (() => {
    const before = new Set(dragBase.traces)
    return project.traces.filter((t) => !before.has(t) && drawn(t.layer))
  })() : []
  const pushedVias = dragKept && reshaping && dragBase && dragBase.vias !== project.vias ? (() => {
    const before = new Set(dragBase.vias)
    return project.vias.filter((v) => !before.has(v))
  })() : []
  const movingDrawing = (px: number): ReactNode => {
    if (reshapedTraces.length || pushedVias.length)
      return (
        <g>
          {reshapedTraces.map((tr) => (
            <path key={tr.id} d={traceD(tr)} fill="none" stroke={lookFor(tr.layer, pcb.traceNet.get(tr.id)).track} strokeWidth={tr.width} strokeLinecap="round" strokeLinejoin="round" />
          ))}
          {viaPaths(
            pushedVias.flatMap((v) => {
              const look = viaLook(v)
              return look ? [{ opacity: 1, via: v, ...look, lit: false }] : []
            }),
            px,
          )}
        </g>
      )
    if (!movedParts?.size) return null
    const moved = placed.filter((c) => movedParts.has(c.id))
    const pads = pcb.items.filter((it): it is Extract<CopperItem, { kind: "pad" }> => it.kind === "pad" && movedParts.has(it.pad.componentId))
    const ends = new Set(pads.map((it) => `${it.pad.x},${it.pad.y}`))
    return (
      <g>
        {padPaths(
          pads.flatMap((it) => (it.layers.some((l) => drawn(l)) ? [{ opacity: 1, pad: it.pad, id: it.id, color: padColorOf(it.layers, it.netId), highlight: false }] : [])),
          px,
        )}
        {layers.silk &&
          moved.filter((c) => c.pcb.side === front || farSide > 0).map((c) => (
            <g key={`s${c.id}`} opacity={c.pcb.side === front ? 1 : farSide}>
              {pcbSilk(c).map((path, i) => (
                <polyline key={i} points={path.map((q) => `${q.x},${q.y}`).join(" ")} fill="none" stroke={c.pcb.side === "top" ? PCB.silk : PCB.silkBottom} strokeWidth={SILK_WIDTH} strokeLinecap="round" strokeLinejoin="round" />
              ))}
              {designators.get(c.id) && <DesignatorText d={designators.get(c.id)!} flipped={flipped} />}
            </g>
          ))}
        {layers.ratsnest &&
          ratsnestPaths(
            shownRatsnest(pcb.ratsnest, looks).filter((rl) => ends.has(`${rl.a.x},${rl.a.y}`) || ends.has(`${rl.b.x},${rl.b.y}`)),
            px,
            ratsnestColor,
            null,
          )}
      </g>
    )
  }
  const boardMarks = (px: number): ReactNode =>
    keepDrawing(drawings.current, dragKept ? "marks!" : "marks", [project, pcb, heldNet, layers, px], () => (
      <g>
        {/* Courtyards (a selected or hovered part's are drawn over the board, `selectionDrawing`) */}
        {placed.map((c) => {
          const cy = pcbCourtyard(c)
          if (!cy) return null
          // A part marked do not populate keeps a dashed courtyard, so it reads as fitted on the board but not on the build.
          const dnp = !!c.flags?.dnp
          if (!layers.courtyard && !dnp) return null
          return (
            <rect
              key={`cy${c.id}`}
              x={cy.minX}
              y={cy.minY}
              width={cy.maxX - cy.minX}
              height={cy.maxY - cy.minY}
              fill="none"
              stroke={PCB.courtyard}
              strokeWidth={1.2 * px}
              strokeDasharray={dnp ? `${5 * px} ${3 * px}` : undefined}
            />
          )
        })}

        {/* Ratsnest: as few paths, each net's in its colour where it has one, and none for a net whose ratsnest is hidden (#434) */}
        {layers.ratsnest &&
          ratsnestPaths(
            shownRatsnest(pcb.ratsnest, looks),
            px,
            ratsnestColor,
            heldNet,
          )}

        {/* DRC markers */}
        {markers.map((v) => (
          <g key={v.id}>
            <circle cx={v.at.x} cy={v.at.y} r={Math.max(0.35, 7 * px)} fill="none" stroke={PCB.danger} strokeWidth={1.6 * px} />
            <circle cx={v.at.x} cy={v.at.y} r={Math.max(0.08, 1.6 * px)} fill={PCB.danger} />
          </g>
        ))}
      </g>
    ))

  // The board with its marks under everything, and the labels over it, each in a layer of its own that a pan or a zoom moves and scales without
  // drawing it again (`StillLayer`): the board once a zoom stops, at its step (`drawingPx`); the labels, which are only those on screen, once any
  // move of the view stops.
  const showLabels = layers.labels && (layers.top || layers.bottom)
  const stills: StillLayer[] = [
    {
      key: "board",
      follows: "zoom",
      draw: (d) => {
        const step = drawingPx(d.scale)
        return (
          <>
            {boardDrawing(step)}
            {boardMarks(step)}
          </>
        )
      },
    },
    {
      key: "labels",
      over: true,
      follows: "view",
      // Pin names on pads and net names along traces once there is room to read them.
      draw: (d, view) =>
        keepDrawing(drawings.current, dragKept ? "labels!" : "labels", [project, pcb, pinNames, front, showLabels, d, view], () =>
          showLabels ? (
            <>
              <TraceLabels project={project} items={pcb.items} traceNet={pcb.traceNet} netName={netName} scale={d.scale} front={front} view={view} flipped={!!d.flip} />
              <PadLabels items={pcb.items} pinNames={pinNames} scale={d.scale} front={front} view={view} flipped={!!d.flip} />
            </>
          ) : null,
        ),
    },
  ]

  return (
    <div className="absolute inset-0" data-pick-board>
      <Viewport
        ref={vpRef}
        initialScale={14}
        minScale={1.5}
        maxScale={400}
        grid={1}
        gridColor={PCB.grid}
        majorGrid={{ every: 10, color: PCB.gridMajor }}
        background={PCB.outside}
        fitBox={fitBox}
        cursor={cursorCss}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onLeave={() => {
          setHover(null)
          uiApi().setCursor(null)
        }}
        onWorldPointer={reportPcbPointer}
        onVisible={reportPcbViewport}
        onUserMove={stopFollowing}
        flipped={flipped}
        overlay={(t) => (
          <>
            {mode.kind === "marquee" && <MarqueeBox box={screenBox(t, normBox(mode.start, mode.current))} />}
            {barComponent && !picker && !menu && <SelectionBar c={barComponent} t={t} />}
            {barZone && !picker && !menu && <ZoneBar zone={barZone.zone} ring={barZone.ring} box={barZone.box} t={t} />}
            <PeerCursors view="pcb" project={project} t={t} />
            {selectedOutline && outlinePaths?.[selectedOutline.path]?.segs[selectedOutline.seg] && mode.kind === "idle" && tool === "select" && !picker && (
              <OutlineBar
                path={outlinePaths[selectedOutline.path]}
                index={selectedOutline.path}
                seg={selectedOutline.seg}
                cutout={outlineGeometry(project.board)?.rings.find((r) => r.path === selectedOutline.path && r.hole)?.box ?? null}
                t={t}
              />
            )}
            {menu && <PcbContextMenu at={menu.at} entries={menu.entries} onClose={closeMenu} />}
            {picker && (
              <PickMenu
                at={picker.at}
                rows={picker.rows}
                t={t}
                onPreview={previewPick}
                onPick={(id) => {
                  setPicker(null)
                  inspect(id)
                }}
                onClose={closePicker}
              />
            )}
          </>
        )}
        stills={stills}
      >
        {(t) => {
          const px = 1 / t.scale
          const step = drawingPx(t.scale)
          return (
            <>
              {passingHighlight(step)}
              {selectionDrawing(step)}
              {movingDrawing(step)}

              {/* The outlines of the zones, and the corners of the selected ones */}
              {tool !== "route" && keepDrawing(drawings.current, "zones", [project, selected, step, layer, flipped], () => <ZoneOutlines project={project} selected={selected} px={step} active={layer} flipped={flipped} />)}
              {/* While routing, the keepouts: drawn again only when the zones or the parts change, not as the route pushes copper */}
              {tool === "route" &&
                keepDrawing(drawings.current, "keepouts", [project.zones, project.components, step, layer], () => <ZoneOutlines project={project} selected={NONE} px={step} active={layer} keepoutsOnly />)}
              {(tool === "zone" || tool === "keepout" || tool === "placement") && (
                <ZonePreview
                  points={mode.kind === "zone" ? mode.points : []}
                  cursor={cursor}
                  keepout={tool === "keepout"}
                  placing={tool === "placement"}
                  px={px}
                  closes={mode.kind === "zone" && !!cursor && closesPolygon(mode.points, cursor, 1.3 * tol())}
                />
              )}
              {/* The vias the via fence dialog would place */}
              {fencePreview && <FencePreviewDraw preview={fencePreview} px={px} />}
              {/* The corners and arc middles of the selected piece of the outline */}
              {tool === "select" && selectedOutline && outlinePaths?.[selectedOutline.path] && (
                <OutlineHandles path={outlinePaths[selectedOutline.path]} px={px} />
              )}
              {/* The three points of a selected arc track: where it starts, a point on it and where it ends */}
              {tool === "select" &&
                selectedArcs.map((tr) => (
                  <g key={`arc${tr.id}`}>
                    <polyline points={tr.points.map((q) => `${q.x},${q.y}`).join(" ")} fill="none" stroke={PCB.select} strokeOpacity={0.35} strokeWidth={px} strokeDasharray={`${4 * px} ${3 * px}`} />
                    {tr.points.map((q, i) => (
                      <rect key={i} x={q.x - 3.5 * px} y={q.y - 3.5 * px} width={7 * px} height={7 * px} fill={i === 1 ? PCB.edge : PCB.select} stroke={PCB.outside} strokeWidth={px} />
                    ))}
                  </g>
                ))}
              {/* The corners of a selected straight track, each dragged on its own */}
              {tool === "select" &&
                mode.kind !== "segmentDrag" &&
                selectedLines.map((tr) => (
                  <g key={`line${tr.id}`}>
                    {tr.points.map((q, i) => (
                      <rect key={i} x={q.x - 3 * px} y={q.y - 3 * px} width={6 * px} height={6 * px} fill={PCB.select} stroke={PCB.outside} strokeWidth={px} />
                    ))}
                  </g>
                ))}
              {/* The slot being cut */}
              {tool === "slot" && cursor && mode.kind === "slot" && (
                <path d={pathsSvgPath([slotPath(mode.a, cursor, uiSlotWidth)])} fill={PCB.select} fillOpacity={0.25} stroke={PCB.select} strokeWidth={px} />
              )}
              {tool === "slot" && cursor && <circle cx={cursor.x} cy={cursor.y} r={4 * px} fill="none" stroke="#fff" strokeWidth={px} />}

              {/* Board resize handle: a board with an outline of its own is reshaped by its corners instead */}
              {tool === "select" && !outlinePaths?.length && (
                <rect
                  x={bb.maxX - 4 * px}
                  y={bb.minY - 4 * px}
                  width={8 * px}
                  height={8 * px}
                  fill={hover?.type === "boardHandle" || mode.kind === "resize" ? PCB.select : PCB.edge}
                  stroke={PCB.outside}
                  strokeWidth={px}
                />
              )}

              {/* Route preview */}
              {mode.kind === "route" && cursor && (
                <>
                  {mode.arc ? (
                    <>
                      {mode.points.length > 1 && <polyline points={mode.points.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke={copperColor(mode.layer)} strokeOpacity={0.85} strokeWidth={routeWidth} strokeLinecap="round" strokeLinejoin="round" />}
                      <path
                        d={traceD(mode.arc.mid ? { arc: true, points: [mode.points[mode.points.length - 1], mode.arc.mid, cursor] } : { points: [mode.points[mode.points.length - 1], cursor] })}
                        fill="none"
                        stroke={copperColor(mode.layer)}
                        strokeOpacity={0.85}
                        strokeWidth={routeWidth}
                        strokeLinecap="round"
                        strokeDasharray={mode.arc.mid ? undefined : `${4 * px} ${3 * px}`}
                      />
                      {mode.arc.mid && <circle cx={mode.arc.mid.x} cy={mode.arc.mid.y} r={2.5 * px} fill="#fff" />}
                    </>
                  ) : (
                    <>
                      {pairShown ? (
                        // #436: the pair's two traces, and its centreline faintly between them.
                        <g data-pair-preview={mode.pair?.name}>
                          {[pairShown.p, pairShown.n].map((pts, i) => (
                            <polyline key={i} points={pts.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke={copperColor(mode.layer)} strokeOpacity={0.85} strokeWidth={routeWidth} strokeLinecap="round" strokeLinejoin="round" />
                          ))}
                          <polyline
                            points={[...mode.points, ...(head ? head.path : [mode.points[mode.points.length - 1]]).slice(1)].map((p) => `${p.x},${p.y}`).join(" ")}
                            fill="none"
                            stroke="#fff"
                            strokeOpacity={0.35}
                            strokeWidth={px}
                            strokeDasharray={`${3 * px} ${3 * px}`}
                          />
                        </g>
                      ) : (
                        <polyline
                          points={[...mode.points, ...(head ? head.path : routePreview(mode, cursor)).slice(1)].map((p) => `${p.x},${p.y}`).join(" ")}
                          fill="none"
                          stroke={copperColor(mode.layer)}
                          strokeOpacity={0.85}
                          strokeWidth={routeWidth}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                      {/* Where the piece stopped short of the pointer: what is in the way could not be pushed (or gone round) further. */}
                      {head && !head.reached && (
                        <line
                          x1={head.path[head.path.length - 1].x}
                          y1={head.path[head.path.length - 1].y}
                          x2={cursor.x}
                          y2={cursor.y}
                          stroke={PCB.danger}
                          strokeOpacity={0.8}
                          strokeWidth={px}
                          strokeDasharray={`${4 * px} ${3 * px}`}
                        />
                      )}
                      {/* Ignoring what is in the way, what the piece comes too near. */}
                      {head?.clashes.map((c) =>
                        c.core.length === 1 ? (
                          <circle key={c.key} cx={c.core[0].x} cy={c.core[0].y} r={c.r} fill={PCB.warn} fillOpacity={0.55} stroke={PCB.warn} strokeWidth={px} />
                        ) : (
                          <polygon
                            key={c.key}
                            points={c.core.map((p) => `${p.x},${p.y}`).join(" ")}
                            fill={c.core.length > 2 ? PCB.warn : "none"}
                            fillOpacity={0.55}
                            stroke={PCB.warn}
                            strokeOpacity={0.55}
                            strokeWidth={2 * c.r + px}
                            strokeLinejoin="round"
                            strokeLinecap="round"
                          />
                        ),
                      )}
                      {/* ...and the keepouts it goes into (a part's own among them, X30). */}
                      {head?.keepouts?.map((id) => {
                        const z = withPartZones(project).zones.find((x) => x.id === id)
                        return z?.outline ? <path key={`ko${id}`} d={pathsSvgPath(z.outline)} fill={PCB.warn} fillOpacity={0.3} fillRule="evenodd" stroke={PCB.warn} strokeWidth={2 * px} /> : null
                      })}
                    </>
                  )}
                  <circle cx={cursor.x} cy={cursor.y} r={routeWidth / 2 + 1.5 * px} fill="none" stroke="#fff" strokeWidth={px} />
                </>
              )}
              {/* Drawing preview: the shape so far to the cursor, the clicks made, and the point that would be placed */}
              {isDrawTool(tool) && cursor && (
                <>
                  {drawPreview && <ShapeDraw shape={drawPreview} color={shapeLayerColor(drawLayer)} px={px} opacity={0.85} />}
                  {mode.kind === "draw" && mode.points.map((pt, i) => <circle key={i} cx={pt.x} cy={pt.y} r={2.5 * px} fill="#fff" />)}
                  <circle cx={cursor.x} cy={cursor.y} r={4 * px} fill="none" stroke="#fff" strokeWidth={px} />
                </>
              )}
              {tool === "via" && cursor && mode.kind === "idle" && (
                <circle cx={cursor.x} cy={cursor.y} r={project.rules.viaDiameter / 2} fill={PCB.via} opacity={0.6} />
              )}

              <PeerSelections view="pcb" project={project} px={px} />
              {/* A dimension on its way: what the clicks so far make, and the point that would be placed */}
              {tool === "dimension" && cursor && (
                <>
                  {dimensionPreview && (
                    <>
                      {dimensionShapes({ ...dimensionPreview, id: "preview" }).map((shape, i) => (
                        <ShapeDraw key={i} shape={shape} color={shapeLayerColor(drawLayer)} px={px} opacity={0.85} />
                      ))}
                      {(() => {
                        const wt = dimensionWorldText({ ...dimensionPreview, id: "preview" })
                        return wt ? <TextDraw t={wt} project={project} px={px} opacity={0.85} flipped={flipped} /> : null
                      })()}
                    </>
                  )}
                  {mode.kind === "dim" && mode.points.map((pt, i) => <circle key={i} cx={pt.x} cy={pt.y} r={2.5 * px} fill="#fff" />)}
                  <circle cx={cursor.x} cy={cursor.y} r={4 * px} fill="none" stroke="#fff" strokeWidth={px} />
                </>
              )}
              {/* A group that is selected, framed */}
              {selectedGroupFrames.map((f) => (
                <rect key={f.id} x={f.box.minX - 1} y={f.box.minY - 1} width={f.box.maxX - f.box.minX + 2} height={f.box.maxY - f.box.minY + 2} fill="none" stroke={PCB.select} strokeOpacity={0.7} strokeWidth={1.2 * px} strokeDasharray={`${6 * px} ${4 * px}`} />
              ))}
            </>
          )
        }}
      </Viewport>
      <ArrayDialog />
      {/* Seen from below, a badge says so, over the coordinates (which stay the board's own); a click goes back to the top. */}
      {flipped && (
        <Tooltip label="Bottom view" hint="The board seen from below, mirrored left to right. Click for the top view" shortcut="⇧F">
          <button
            type="button"
            data-bottom-view
            onClick={() => flipBoardView(false)}
            className={`absolute bottom-12 ${AT_RIGHT} z-10 flex h-7 items-center gap-1.5 rounded-[8px] bg-brand px-2.5 text-[12px] font-[600] text-white shadow-float hover:brightness-110`}
          >
            <FlipHorizontal2 size={14} aria-hidden />
            Bottom view
          </button>
        </Tooltip>
      )}
      <BoardFind />
      {pcb.opening ? (
        <div role="status" className={`pointer-events-none absolute ${AT_LEFT} top-3 rounded-[6px] bg-[#1f1d25]/90 px-2 py-1 text-[11px] text-white/80`}>
          Finding the board's connections. The ratsnest and checks follow in a few seconds.
        </div>
      ) : pcb.zonesPending ? (
        <div role="status" className={`pointer-events-none absolute ${AT_LEFT} top-3 rounded-[6px] bg-[#1f1d25]/90 px-2 py-1 text-[11px] text-white/80`}>
          Refilling copper pours. What is drawn and checked is the last fill until it is done.
        </div>
      ) : null}
      {mode.kind === "route" && note ? (
        // A route's note on its own line over the keys, wrapped: at the end of their row it ran under the canvas's corners, out of sight.
        <div role="status" className={`pointer-events-none absolute bottom-12 ${AT_MIDDLE} w-max max-w-[min(560px,80%)] -translate-x-1/2 rounded-[8px] bg-[#2c2140] px-3 py-1.5 text-center text-[12px] text-silk shadow-float`}>
          {note}
        </div>
      ) : null}
      {mode.kind === "route" && mode.pair && skew ? (
        <CanvasHint
          dark
          items={[
            ["Click", "add a corner"],
            ["Pair", `${mode.pair.name} ${formatLength(mode.pair.width, unit)} / ${formatLength(mode.pair.gap, unit, true)}`],
            ["Skew", `${formatLength(skew.skew, unit, true)} (${formatLength(skew.p, unit)} / ${formatLength(skew.n, unit)})`],
            ["D", "one trace"],
            ["/", "flip bend"],
            ["Esc", "finish and exit"],
          ]}
        />
      ) : mode.kind === "route" ? (
        <CanvasHint
          dark
          items={[
            ["Click", mode.arc ? (mode.arc.mid ? "the end of the arc" : "a point on the arc") : "add a corner"],
            ["V", `via to ${layerLabel(project.board, uiApi().viaTo && uiApi().viaTo !== mode.layer ? uiApi().viaTo! : nextCopperLayer(project, mode.layer, mode.layer === "bottom" ? -1 : 1)).toLowerCase()}`],
            ["A", mode.arc ? "straight track" : "arc track"],
            ["W", `width ${formatLength(routeWidth, unit, true)}`],
            ...(routeLength ? [["Length", routeLength] as [string, string]] : []),
            ["/", "flip bend"],
            ["Esc", "finish and exit"],
          ]}
        />
      ) : tool === "route" ? (
        <CanvasHint dark items={[["Click", "a pad to start routing"], ["L", "next layer (Shift: previous)"], ["Esc", "exit"]]} />
      ) : mode.kind === "paste" ? (
        <CanvasHint dark items={[["Click", "place"], ["R", "rotate"], ["Alt", "off the grid"], ["Esc", "cancel"]]} />
      ) : (mode.kind === "segmentDrag" || mode.kind === "vertexDrag" || mode.kind === "drag") && mode.moved && (mode.kind !== "drag" || viasAlone(mode)) ? (
        <CanvasHint dark items={[["Alt", "off the grid"], ["Esc", "cancel"]]} />
      ) : note ? (
        <CanvasHint dark items={[[isDrawTool(tool) ? "Not drawn" : "Note", note]]} />
      ) : info ? (
        <CanvasHint dark items={[["Outline", info]]} />
      ) : tool === "tune" ? (
        <CanvasHint dark wrap items={tuneHint(project, sch, pcb, hover?.type === "trace" ? netName(activeNet) : null, tuneSaid)} />
      ) : tool === "slot" ? (
        <CanvasHint dark items={[["Click", mode.kind === "slot" ? "the other end of the slot" : "one end of the slot"], ["Esc", "cancel"]]} />
      ) : tool === "zone" || tool === "keepout" || tool === "placement" ? (
        <CanvasHint
          dark
          items={
            mode.kind === "zone" && mode.points.length
              ? [["Click", "add a corner"], ["Enter", "finish"], ["Backspace", "undo a corner"], ["Esc", "cancel"], ["Alt", "off the grid"]]
              : [["Click", tool === "placement" ? "the first corner of the placement area: the Inspector says whose parts it holds" : `the first corner of the ${tool === "keepout" ? "keepout" : "zone"} on the ${layer} layer`], ["Alt", "off the grid"]]
          }
        />
      ) : isDrawTool(tool) ? (
        <CanvasHint dark items={drawHint(tool, mode.kind === "draw" ? mode.points.length : 0)} />
      ) : tool === "dimension" ? (
        <CanvasHint dark items={dimensionHint(dimensionKind, mode.kind === "dim" ? mode.points.length : 0)} />
      ) : hover && (hover.type === "pad" || hover.type === "trace") && (netName(activeNet) || hover.type === "pad") ? (
        <div className={`mono pointer-events-none absolute bottom-3 ${AT_MIDDLE} -translate-x-1/2 rounded-[6px] bg-[#26232e] px-2.5 py-1 text-[12px] text-silk`}>
          {hover.type === "pad" ? padHoverText(project, hover.pad, pinNames, netName(hover.netId)) : netName(activeNet)}
        </div>
      ) : null}
    </div>
  )
}

/** The resize cursor square to the segment from `a` to `b` (y is up on the board and down on screen, x mirrored seen from below), to the nearest eighth of a turn. */
function acrossCursor(a: Vec2, b: Vec2, flipped: boolean): string {
  const k = ((Math.round(Math.atan2(b.y - a.y, (flipped ? -1 : 1) * (b.x - a.x)) / (Math.PI / 4)) % 4) + 4) % 4
  return ["ns-resize", "nwse-resize", "ew-resize", "nesw-resize"][k]
}

/** The hint line of a drawing tool, by how many clicks it has so far. */
function drawHint(tool: DrawTool, clicks: number): [string, string][] {
  const free: [string, string] = ["Alt", "off the grid"]
  if (tool === "polygon") return clicks ? [["Click", "add a corner"], ["Enter", "finish"], ["Backspace", "undo a corner"], ["Esc", "cancel"], free] : [["Click", "the first corner"], free]
  const next: Record<Exclude<DrawTool, "polygon">, string[]> = {
    line: ["the start", "the end"],
    arc: ["the start", "a point on the arc", "the end"],
    circle: ["the centre", "a point on the circle"],
    rect: ["a corner", "the opposite corner"],
  }
  return clicks ? [["Click", next[tool][clicks]], ["Esc", "cancel"], free] : [["Click", next[tool][0]], free]
}

const netNameOf = (p: Project, netId: string | null) => (netId ? (getConnectivity(p).nets.find((n) => n.id === netId)?.name ?? null) : null)

const mmText = (n: number) => `${Number(n.toFixed(2))} mm`

/** The tune tool's hint line: what the last tuning said, else the net under the pointer against its target. */
function tuneHint(p: Project, conn: SchematicConnectivity, a: PcbAnalysis, net: string | null, said: string | null): [string, string][] {
  if (said) return [["Tune", said]]
  if (!net) return [["Click", "a straight piece of a track: meanders until its net is its target length"]]
  const { lengths, statuses } = boardLengths(p, conn, a)
  const s = statuses.get(net)
  const l = lengths.get(net)?.total ?? 0
  // To the micrometre, as the Nets tab, the Inspector and Checks give it.
  const length = `${Number(l.toFixed(3))} mm`
  return [[net, s ? `${length}: ${standingWords(s)}, target ${targetWords(s)}` : `${length}, no length target in its class`]]
}

/** A net's length while a route of it is drawn: the net on the board the route began on, the route's pieces put down, and its corners to the pointer. */
function liveRouteLength(base: Project, net: string | null, pieces: readonly { traces: readonly Trace[] }[], path: readonly Vec2[]): string | null {
  if (!net) return null
  const a = getLiveAnalysis(base)
  if (a.opening) return null
  const { lengths, statuses } = boardLengths(base, getConnectivity(base), a)
  let l = lengths.get(net)?.total ?? 0
  for (const pc of pieces) for (const t of pc.traces) l += trackLength(t)
  for (let i = 1; i < path.length; i++) l += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y)
  const target = statuses.get(net)?.target
  // Short: the hint line already holds the route's keys, and the net is the one being routed.
  return target ? `${Number(l.toFixed(2))} of ${mmText(target)}` : mmText(l)
}

const inView = (view: Box | null, p: Vec2, margin: number) =>
  !view || (p.x >= view.minX - margin && p.x <= view.maxX + margin && p.y >= view.minY - margin && p.y <= view.maxY + margin)

/** Fill paths for every pour, built once per analysis. */
function usePourPaths(fills: ZoneFill[], zones: Zone[]) {
  return useMemo(() => {
    const teardrops = new Set(zones.flatMap((z) => (z.teardrop ? [z.id] : [])))
    return fills.map((f) => ({
      zoneId: f.zoneId,
      layer: f.layer,
      netId: f.netId,
      teardrop: teardrops.has(f.zoneId),
      d: f.polygons
        .flatMap((poly) => poly.map((ring) => `M${ring.map((p) => `${p.x},${p.y}`).join("L")}Z`))
        .join(""),
    }))
  }, [fills, zones])
}

/**
 * Which of the editor's own teardrops a drag has moved the track of (`model/teardrops.ts` makes them again when it drops): asked of every teardrop
 * drawn, it answers no at once when nothing is being dragged.
 */
function teardropsMoving(base: Project | null, project: Project): (zoneId: string) => boolean {
  if (!base || base === project || base.traces === project.traces) return () => false
  let moved: Set<string> | null = null
  return (zoneId) => {
    const m = /^tear[01]_(.+)$/.exec(zoneId)
    if (!m) return false
    if (!moved) {
      const before = new Set(base.traces)
      moved = new Set(project.traces.filter((t) => !before.has(t)).map((t) => t.id))
      const now = new Set(project.traces.map((t) => t.id))
      for (const t of base.traces) if (!now.has(t.id)) moved.add(t.id)
    }
    return moved.has(m[1])
  }
}

/** Pin names per component, keyed `${componentId}:${pin}`. */
function usePinNames(components: ComponentInstance[]) {
  return useMemo(() => {
    const out = new Map<string, string>()
    for (const c of components) {
      for (const pin of findPart(c.partId)?.pins ?? []) out.set(`${c.id}:${pin.number}`, pin.name)
    }
    return out
  }, [components])
}

type PinNames = Map<string, string>

function padHoverText(project: Project, pad: WorldPad, pinNames: PinNames, net: string | null) {
  const ref = project.components.find((c) => c.id === pad.componentId)?.ref ?? ""
  const name = pad.pin ? pinNames.get(`${pad.componentId}:${pad.pin}`) : undefined
  const pin = name && name !== pad.padNumber ? `${pad.padNumber} ${name}` : (pad.padNumber ?? "")
  return `${ref}.${pin}${net ? `  ${net}` : ""}`
}

const CHAR_W = 0.62

/** Pad label: the pin name when it says more than the number, otherwise the pad number. */
function padLabel(pad: WorldPad, pinNames: PinNames) {
  const raw = pad.pin ? pinNames.get(`${pad.componentId}:${pad.pin}`) : undefined
  const name = raw?.split("/")[0].trim()
  if (name && name !== pad.padNumber && !/^[~\d]*$/.test(name)) return name
  return pad.padNumber ?? ""
}

/** Text readable on any copper: light fill with a dark halo painted underneath. It reads from left to right from below too (`labelTransform`). */
function HaloText({ x, y, size, angle, text, weight = 650, flipped }: { x: number; y: number; size: number; angle: number; text: string; weight?: number; flipped: boolean }) {
  return (
    <text
      transform={labelTransform(x, y, angle, flipped)}
      fontSize={size}
      textAnchor="middle"
      dominantBaseline="central"
      fill={PCB.label}
      stroke={PCB.labelHalo}
      strokeWidth={size * 0.24}
      strokeLinejoin="round"
      paintOrder="stroke"
      fontWeight={weight}
      style={{ fontVariationSettings: '"MONO" 1', pointerEvents: "none" }}
    >
      {text}
    </text>
  )
}

function PadLabels({ items, pinNames, scale, front, view, flipped }: { items: CopperItem[]; pinNames: PinNames; scale: number; front: CopperLayer; view: Box | null; flipped: boolean }) {
  // Big pads are labelled even with the whole board in view, as long as the text is legible.
  if (scale < 3) return null
  const out: ReactNode[] = []
  for (const it of items) {
    if (it.kind !== "pad" || it.pad.componentId === BOARD_OWNER) continue
    const pad = it.pad
    if (pad.layers.length === 1 && pad.layers[0] !== front) continue
    if (!inView(view, pad, Math.max(pad.width, pad.height))) continue
    const text = padLabel(pad, pinNames)
    if (!text) continue
    const fit = (along: number, across: number) => Math.min(across * 0.6, (along * 0.92) / Math.max(1, text.length) / CHAR_W)
    // Through-hole labels sit across the drill, sized to the copper ring around it. Labels
    // on tall pads turn upright only when that makes them clearly bigger.
    const d = Math.min(pad.width, pad.height)
    const across = fit(pad.width, pad.height)
    const upright = fit(pad.height, pad.width)
    const vertical = !pad.holeDiameter && pad.height > pad.width * 1.15 && upright > across * 1.15
    const size = pad.holeDiameter ? Math.min(d * 0.42, (d * 0.96) / Math.max(1, text.length) / CHAR_W) : vertical ? upright : across
    if (size * scale < 5.5) continue
    out.push(<HaloText key={it.id} x={pad.x} y={pad.y} size={size} angle={vertical ? 90 : 0} text={text} flipped={flipped} />)
  }
  return <g>{out}</g>
}

function TraceLabels({
  project,
  items,
  traceNet,
  netName,
  scale,
  front,
  view,
  flipped,
}: {
  project: Project
  items: CopperItem[]
  traceNet: Map<string, string | null>
  netName: (id: string | null) => string | null
  scale: number
  front: CopperLayer
  view: Box | null
  flipped: boolean
}) {
  if (scale < 9) return null
  const out: ReactNode[] = []
  // Labels never cover pads on the front layer, where the pin names are.
  const pads = items.flatMap((it) => (it.kind === "pad" && it.layers.includes(front) && (!view || boxesOverlap(it.box, view)) ? [it.pad] : []))
  const onPad = (from: Vec2, to: Vec2, gap: number) => pads.some((pad) => segmentPadDistance(from, to, pad) < gap)
  // Repeat the name along long runs, roughly every few hundred pixels.
  const spacing = 240 / scale
  for (const tr of project.traces) {
    if (tr.layer !== front) continue
    const name = netName(traceNet.get(tr.id) ?? null)
    if (!name || name.startsWith("Net-")) continue
    // Thin traces get text a little wider than the copper, as long as it stays legible.
    const size = Math.max(tr.width * 0.72, Math.min(9 / scale, tr.width * 1.6))
    if (size * scale < 6.5) continue
    const textLen = name.length * size * CHAR_W
    for (let i = 0; i < tr.points.length - 1; i++) {
      const a = tr.points[i]
      const b = tr.points[i + 1]
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      if (len < textLen + size * 2) continue
      let angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
      if (angle > 90) angle -= 180
      if (angle <= -90) angle += 180
      const count = Math.max(1, Math.floor(len / Math.max(spacing, textLen * 3)))
      for (let k = 0; k < count; k++) {
        const f = (k + 0.5) / count
        const at = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
        if (!inView(view, at, textLen)) continue
        const ux = ((b.x - a.x) / len) * (textLen / 2)
        const uy = ((b.y - a.y) / len) * (textLen / 2)
        if (onPad({ x: at.x - ux, y: at.y - uy }, { x: at.x + ux, y: at.y + uy }, size * 0.6)) continue
        out.push(<HaloText key={`${tr.id}:${i}:${k}`} x={at.x} y={at.y} size={size} angle={angle} text={name} weight={600} flipped={flipped} />)
      }
    }
  }
  return <g>{out}</g>
}

/** Designator in the same strokes, at the same spot, as the Gerber silkscreen; from below it still reads from left to right, in the same place (`readableText`). */
function DesignatorText({ d, flipped }: { d: Designator; flipped: boolean }) {
  const readable = readableText(d.rot, d.side === "bottom", flipped, [
    { x: d.box.minX, y: d.box.minY },
    { x: d.box.maxX, y: d.box.maxY },
  ])
  return (
    <>
      {designatorStrokes(d).map((path, i) => (
        <polyline
          key={i}
          points={(readable ? path.map(readable) : path).map((p) => `${p.x},${p.y}`).join(" ")}
          fill="none"
          stroke={d.side === "top" ? PCB.silk : PCB.silkBottom}
          strokeWidth={SILK_WIDTH}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </>
  )
}

const fmtMm = (v: number) => v.toFixed(2)

/** The box a drag on empty board draws, in pixels (`screenBox`: its corners swap sides seen from below). */
function MarqueeBox({ box }: { box: Box }) {
  return <div className="pointer-events-none absolute border border-white/80 bg-white/10" style={{ left: box.minX, top: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY }} />
}

/** Floating bar above a selected part: where it is, quick rotate and flip. */
function SelectionBar({ c, t }: { c: ComponentInstance; t: ViewTransform }) {
  const cy = pcbCourtyard(c)
  if (!cy) return null
  const on = screenBox(t, cy)
  const left = on.minX
  const above = on.minY - 38
  const top = above < 8 ? on.maxY + 8 : above
  // Counter-clockwise as seen, as R turns it (`quarterTurn`).
  const rotate = () => projectApi().commit((p) => updateComponent(p, c.id, { pcb: { rot: normalizeAngle(c.pcb.rot + quarterTurn()) } }))
  const flip = () => projectApi().commit((p) => updateComponent(p, c.id, { pcb: { side: c.pcb.side === "top" ? "bottom" : "top" } }))
  const btn = "flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-white/80 hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-40"
  return (
    <div
      className="pointer-events-auto absolute flex items-center gap-1 rounded-[8px] border border-white/10 bg-[#1f1d25]/95 py-0.5 pl-2 pr-0.5 text-[12px] shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
      style={{ left: Math.max(8, left), top }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <span className="mono font-semibold text-white">{c.ref}</span>
      <span className="mono px-1.5 text-white/60">
        {fmtMm(c.pcb.x)}, {fmtMm(c.pcb.y)} mm
      </span>
      <Tooltip label="Rotate 90°" shortcut="R">
        <button type="button" className={btn} onClick={rotate}>
          <RotateCw size={13} />
          <span className="mono">{Number(c.pcb.rot.toFixed(2))}°</span>
        </button>
      </Tooltip>
      <Tooltip label="Flip to the other side" shortcut="F">
        <button type="button" className={btn} onClick={flip}>
          <FlipHorizontal2 size={13} />
          {c.pcb.side === "top" ? "Top" : "Bottom"}
        </button>
      </Tooltip>
    </div>
  )
}


const OUTLINE_STROKE = (px: number) => Math.max(0.15, 2 * px)

/** The board drawn from its own outline: its loops filled with the cutouts left out, every piece stroked, and the selected one lit. */
function OutlineDraw({ paths, selected, px }: { paths: ShapePath[]; selected: { path: number; seg: number } | null; px: number }) {
  const closed = paths.filter((p) => p.closed)
  const open = paths.filter((p) => !p.closed)
  const lit = selected ? paths[selected.path] : undefined
  const w = OUTLINE_STROKE(px)
  return (
    <>
      {closed.length > 0 && <path d={pathsSvgPath(closed)} fill={PCB.board} fillRule="evenodd" stroke={PCB.edge} strokeWidth={w} strokeLinejoin="round" strokeLinecap="round" />}
      {open.length > 0 && <path d={pathsSvgPath(open)} fill="none" stroke={PCB.danger} strokeWidth={w} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={`${6 * px} ${3 * px}`} />}
      {lit && <path d={pathsSvgPath([lit])} fill="none" stroke={PCB.select} strokeWidth={w + 2 * px} strokeLinejoin="round" strokeLinecap="round" opacity={0.9} />}
      {lit && selected && lit.segs[selected.seg] && <path d={pathsSvgPath([{ closed: false, segs: [lit.segs[selected.seg]] }])} fill="none" stroke="#fff" strokeWidth={w + 4 * px} strokeLinejoin="round" strokeLinecap="round" opacity={0.55} />}
    </>
  )
}

/** Squares on the corners of a selected piece of the outline, a dot on the middle of each arc. */
function OutlineHandles({ path, px }: { path: ShapePath; px: number }) {
  return (
    <>
      {pathVertices(path).map((v, i) => (
        <rect key={`v${i}`} x={v.x - 4 * px} y={v.y - 4 * px} width={8 * px} height={8 * px} fill={PCB.select} stroke="#fff" strokeWidth={px} />
      ))}
      {path.segs.map((sg, i) => (sg.kind === "arc" ? <circle key={`m${i}`} cx={sg.mid.x} cy={sg.mid.y} r={4 * px} fill="#fff" stroke={PCB.select} strokeWidth={1.5 * px} /> : null))}
    </>
  )
}

/**
 * Floating bar by the selected piece of the outline: bend it into an arc or straighten it, add a corner, delete the shape. The board's edge is picked by
 * its edge only, so the bar sits just above the piece it acts on. A cutout is picked anywhere inside it (`hitsAt`), so the bar keeps off it, as a part's
 * does: above it, below it where there is no room above, at the foot of the view where there is none below. Over the cutout, it would catch the second
 * click of a double click there, and the Inspector would not open.
 */
function OutlineBar({ path, index, seg, cutout, t }: { path: ShapePath; index: number; seg: number; cutout: Box | null; t: ViewTransform }) {
  const s = path.segs[seg]
  const a = segStart(s)
  const b = segEnd(s)
  const mid = s.kind === "arc" ? s.mid : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  const at = toScreen(t, mid)
  const hole = cutout && screenBox(t, cutout)
  const left = at.x
  const above = hole ? hole.minY - 38 : at.y - 46
  const top = hole && above < 8 ? `min(${hole.maxY + 8}px, calc(100% - 38px))` : Math.max(8, above)
  const btn = "flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-white/80 hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-40"
  const run = (f: (p: Project) => Project | null) => projectApi().commit((p) => f(p) ?? p)
  const bendable = s.kind === "line" || s.kind === "arc"
  return (
    <div
      className="pointer-events-auto absolute flex items-center gap-1 rounded-[8px] border border-white/10 bg-[#1f1d25]/95 py-0.5 pl-2 pr-0.5 text-[12px] shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
      style={{ left: Math.max(8, left - 90), top }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <span className="text-white/60">{path.closed ? "Outline" : "Open edge"}</span>
      <button type="button" className={btn} disabled={!bendable} title="Bend this edge into an arc, or make an arc straight" onClick={() => run((p) => toggleOutlineArc(p, index, seg))}>
        {s.kind === "arc" ? "Straight" : "Arc"}
      </button>
      <button type="button" className={btn} disabled={!bendable} title="Add a corner in the middle of this edge" onClick={() => run((p) => splitOutlineSeg(p, index, seg, mid))}>
        Add corner
      </button>
      <button type="button" className={btn} title="Delete this shape of the outline (Delete)" onClick={() => { run((p) => removeOutlinePath(p, index)); uiApi().clearSelection() }}>
        Delete
      </button>
    </div>
  )
}

/** The bar over a selected zone or hole (#428): a cutout drawn into the zone, a via fence round the hole, the hole deleted. */
function ZoneBar({ zone, ring, box, t }: { zone: Zone; ring: number; box: Box; t: ViewTransform }) {
  const at = screenBox(t, box)
  const left = (at.minX + at.maxX) / 2
  const top = Math.max(8, at.minY - 38)
  const btn = "flex h-6 items-center gap-1 rounded-[5px] px-1.5 text-white/80 hover:bg-white/10 hover:text-white"
  return (
    <div
      data-zone-bar
      className="pointer-events-auto absolute flex items-center gap-1 rounded-[8px] border border-white/10 bg-[#1f1d25]/95 py-0.5 pl-2 pr-0.5 text-[12px] shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
      style={{ left: Math.max(8, left - 90), top }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <span className="text-white/60">{ring ? "Cutout" : zone.keepout ? "Keepout" : `Zone · ${zone.net || "no net"}`}</span>
      <button type="button" className={btn} title="Draw a hole into this zone: click its corners, Enter to finish" onClick={() => startZoneCutout(zone.id)}>
        {ring ? "Add another" : "Add cutout"}
      </button>
      {ring > 0 && !zone.keepout && (
        <button type="button" className={btn} title="Lay a row of vias round this hole" onClick={() => openFenceDialog({ kind: "hole", zone: zone.id, ring })}>
          Via fence…
        </button>
      )}
      {ring > 0 && (
        <button type="button" className={btn} title="Delete this cutout (Delete)" onClick={() => uiApi().showNotice(deleteZoneHoles([{ zone: zone.id, ring }]), "info")}>
          Delete
        </button>
      )}
    </div>
  )
}

/** The vias a via fence would place, as rings, the spots it leaves out, as crosses, and the vias of the fence it replaces, struck through. */
function FencePreviewDraw({ preview, px }: { preview: FencePreview; px: number }) {
  const r = preview.diameter / 2
  const x = 3 * px
  return (
    <g pointerEvents="none" data-fence-preview={preview.at.length}>
      {preview.gone?.map((v, i) => {
        const k = v.diameter / 2 / Math.SQRT2
        return <path key={`g${i}`} d={`M${v.x} ${v.y}m${-v.diameter / 2} 0a${v.diameter / 2} ${v.diameter / 2} 0 1 0 ${v.diameter} 0a${v.diameter / 2} ${v.diameter / 2} 0 1 0 ${-v.diameter} 0M${v.x - k} ${v.y - k}L${v.x + k} ${v.y + k}`} fill="none" stroke="#ff5470" strokeWidth={1.2 * px} />
      })}
      {preview.at.map((q, i) => (
        <circle key={i} cx={q.x} cy={q.y} r={r} fill={PCB.select} fillOpacity={0.35} stroke={PCB.select} strokeWidth={1.2 * px} />
      ))}
      {preview.skipped.map((q, i) => (
        <path key={`s${i}`} d={`M${q.x - x} ${q.y - x}L${q.x + x} ${q.y + x}M${q.x - x} ${q.y + x}L${q.x + x} ${q.y - x}`} stroke="#ff5470" strokeWidth={1.2 * px} />
      ))}
    </g>
  )
}

/** A reference image: the picture centred where the project puts it, at its size on the board; an outline that says so when its file is not here. Seen from below the picture is mirrored, as the board is, and its note still reads. */
function ReferenceImageDraw({ image: m, px, selected, flipped }: { image: ReferenceImage; px: number; selected: boolean; flipped: boolean }) {
  const { w, h } = imageSize(m)
  const url = imageUrl(m)
  const state = imageState(m.file)
  return (
    <g transform={`translate(${m.x} ${m.y}) scale(1 -1)`} opacity={0.85}>
      {url ? <image href={url} x={-w / 2} y={-h / 2} width={w} height={h} preserveAspectRatio="none" /> : <rect x={-w / 2} y={-h / 2} width={w} height={h} fill="none" stroke={PCB.shapeUser} strokeDasharray={`${6 * px} ${4 * px}`} strokeWidth={1.2 * px} />}
      {!url && state?.state === "missing" && (
        <text x={0} y={0} textAnchor="middle" fontSize={Math.max(0.8, 11 * px)} fill={PCB.shapeUser} transform={flipped ? "scale(-1 1)" : undefined}>
          image not available
        </text>
      )}
      {selected && <rect x={-w / 2} y={-h / 2} width={w} height={h} fill="none" stroke={PCB.select} strokeWidth={2 * px} />}
    </g>
  )
}
