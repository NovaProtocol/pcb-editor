import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { pictureFiles } from "../../store/imageFiles"
import { useImages } from "../../store/useImages"
import {
  boxContains,
  boxesOverlap,
  normBox,
  orthogonalElbow,
  pointInBox,
  pointSegmentDistance,
  round,
  roundPoint,
  samePoint,
  snapPoint,
  type Box,
} from "../../lib/geometry"
import { BLOCK_TITLE, blockFrames, createBlock, framesDuringDrag, nextBlockName, renameBlock, type BlockFrame } from "../../model/blocks"
import {
  addDrawings,
  BOX_HANDLE_SIDES,
  constrain45,
  dragHandle,
  drawingBounds,
  drawingHandles,
  hitDrawing,
  LINE_HEIGHT,
  removeDrawings,
  rotateDrawing,
  textBox,
  updateDrawings,
} from "../../model/drawings"
import { pinKey } from "../../model/connectivity"
import { intersheetRefs, REF_TEXT, type IntersheetRefs } from "../../model/intersheetRefs"
import { labelBox } from "../../model/labels"
import { isKicadLabel, sheetPinGeometry } from "../../model/labelShapes"
import { findPart } from "../../model/library"
import { schematicBounds, schematicPins, type WorldPin } from "../../model/instances"
import {
  addLabel,
  addWire,
  dragPlan,
  moveSchematicItems,
  nextRef,
  type RubberBand,
} from "../../model/ops"
import { guardDrop, mirrorSelection, placeComponent, rotateSelection, setFieldPlace } from "../../model/schematicEdit"
import { SCH_GRID, SCH_TEXT } from "../../model/symbols"
import { typedLabelName } from "../../model/busNames"
import { componentFields, fieldBox, fieldPlaceOf, hasFieldPlaces, symbolOf } from "../../model/symbolDrawing"
import type { DrawingText, FieldPlace, NetLabel, Project, Rotation, SchematicDrawing, SheetSymbol, Vec2 } from "../../model/types"
import { getConnectivity } from "../../store/analysis"
import { reportPointer, reportViewport, stopFollowing } from "../../store/presence"
import { commitHere, dragHere, dropHere, shownPath, shownProject } from "../../store/sheetScope"
import { projectApi, useProjectStore } from "../../store/projectStore"
import { isWorkstation, PART_MIME, readPreset, selectionIds, uiApi, useTabShown, useUi, useWorkstation, type LabelChoice, type SchTool } from "../../store/uiStore"
import { PeerCursors, PeerSelections } from "../PeerLayer"
import { PcbContextMenu, type MenuEntry } from "../pcb/PcbContextMenu"
import { partEditorEntry } from "../../panels/partMenu"
import { PanelRight, Pencil } from "lucide-react"
import { useSch } from "../theme"
import { hasTextSelection, toScreen, Viewport, WorldText, type ViewTransform, type ViewportHandle, type ViewportPointerEvent } from "../viewport"
import { isTyping } from "../../ui/keys"
import { groupSelected, ungroupSelected } from "./blockActions"
import { copySchematicSelection, duplicateSchematicSelection, hasSchematicClip, pasteSchematic, selectedItems } from "./clipboard"
import { DrawingSelection, DrawingView } from "./DrawingView"
import { onTidy, startTidy, viewForBlock } from "./tidyAction"
import { ComponentSymbol, SymbolBody, dashArray } from "./SymbolView"
import { FlagMarks, KicadLabelView } from "./SheetItemsView"
import { resolvedComponents } from "../../model/ruleAreas"
import { SheetSymbolView } from "./SheetSymbolView"
import { probeNetName, SimTags } from "./SimTags"
import { togglePlotted, useSim } from "../../store/simStore"
import { sheetSymbolCaption, sheetSymbolInfo } from "./sheetSymbolInfo"
import { sheetNameBox } from "../../model/sheetSymbolShape"
import { PageView } from "./PageView"
import { pageView, paperOf, titleBlockOf } from "../../model/paper"
import { addSheetEntry, commitPort, deleteSelectedHere, revealLabel, revealPort } from "./sheetActions"
import { addSheet, edgeSpot, moveSheetPin, moveSheetSymbols, sheetPinSpot, type SheetSide } from "../../model/sheetOps"
import { hasUse, sheetIdOf, symbolsOnSheet, useAt } from "../../model/sheets"
import { AT_MIDDLE, canvasInsets } from "../../ui/canvasInset"

type Hit =
  | { type: "pin"; pin: WorldPin }
  | { type: "component"; id: string }
  | { type: "label"; id: string }
  | { type: "wire"; id: string; point: Vec2 }
  | { type: "drawing"; id: string }
  | { type: "block"; id: string }
  | { type: "sheet"; id: string }
  /** A sheet entry, by its flag or its point. */
  | { type: "entry"; symbolId: string; pinId: string; at: Vec2 }
  | { type: "field"; id: string; name: string }

type BoxTool = Extract<SchTool, "rect" | "block" | "sheet">

type Mode =
  | { kind: "idle" }
  | { kind: "marquee"; start: Vec2; current: Vec2; additive: boolean }
  | { kind: "drag"; start: Vec2; ids: { components: string[]; labels: string[]; wires: string[]; drawings: string[]; sheets: string[] }; picked: string[]; bands: RubberBand[]; moved: boolean }
  | { kind: "wire"; points: Vec2[]; horizontalFirst: boolean; fromDrag: boolean; startScreen: Vec2 }
  /** A line being drawn corner by corner, or dragged out in one go. */
  | { kind: "line"; points: Vec2[]; fromDrag: boolean; startScreen: Vec2; bus?: true }
  /** A rectangle or a block's area being dragged out; `pressed` is false between the two clicks of click-click. */
  | { kind: "box"; shape: BoxTool; start: Vec2; current: Vec2; pressed: boolean }
  /** A field of an imported symbol (its reference, value or another) being dragged away from the symbol. */
  | { kind: "field"; start: Vec2; id: string; name: string; from: FieldPlace; moved: boolean }
  /** A grab handle of the selected drawing being dragged. */
  | { kind: "handle"; id: string; index: number; base: SchematicDrawing; moved: boolean }
  /** A sheet entry being slid along its symbol's edges. */
  | { kind: "entry"; symbolId: string; pinId: string; moved: boolean }

/** The name box of the label tool (where the label goes and which way it points), or of the entry tool (`entry`: the symbol and edge the entry goes on). */
type LabelDraft = { at: Vec2; screen: Vec2; rot: Rotation; name: string; entry?: { symbolId: string; side: SheetSide } }

/** Text being typed in place: a new text, one being edited, or a block's name. */
type Editing = { kind: "text"; id: string | null; at: Vec2; value: string } | { kind: "block"; id: string; value: string }

const DRAW_TOOLS = new Set<SchTool>(["block", "text", "line", "rect", "sheet", "bus", "busentry"])

const TOOL_KEYS: Record<string, SchTool> = { v: "select", w: "wire", l: "label", b: "block", u: "bus", "/": "busentry" }

/** On a block's frame line, give or take `tol`. */
const onFrame = (p: Vec2, b: Box, tol: number) =>
  pointInBox(p, b, tol) && !pointInBox(p, { minX: b.minX + tol, minY: b.minY + tol, maxX: b.maxX - tol, maxY: b.maxY - tol })

/** Whether a drawing is picked before the parts it lies over: the small shapes of a KiCad sheet, not a note, a line or a box. */
const isDot = (d: SchematicDrawing) => d.type === "junction" || d.type === "noconnect" || d.type === "directive"

const aboveParts = (d: SchematicDrawing) => d.type === "junction" || d.type === "noconnect" || d.type === "directive" || d.type === "arc" || d.type === "bezier" || d.type === "circle"

/** The sheet symbols drawn on the sheet a view shows. */
const sheetSymbolsOf = (p: Project) => (p.sheetSymbols?.length ? symbolsOnSheet(p, useAt(p, p.scope ?? "").sheet) : [])

function hitTest(p: Project, at: Vec2, tol: number, pinTol: number): Hit | null {
  for (const c of p.components) {
    for (const pin of schematicPins(c)) {
      if (Math.hypot(pin.pos.x - at.x, pin.pos.y - at.y) <= pinTol) return { type: "pin", pin }
    }
  }
  for (let i = p.labels.length - 1; i >= 0; i--) {
    if (pointInBox(at, labelBox(p.labels[i]), tol * 0.5)) return { type: "label", id: p.labels[i].id }
  }
  // A sheet entry lies inside its symbol's rectangle, so it is picked before the symbol; and at its point before the wire that ends there.
  const symbols = sheetSymbolsOf(p)
  for (let i = symbols.length - 1; i >= 0; i--) {
    const s = symbols[i]
    for (const pin of s.pins) {
      if (Math.hypot(pin.x - at.x, pin.y - at.y) <= pinTol || pointInBox(at, sheetPinGeometry(pin).box, tol * 0.3)) return { type: "entry", symbolId: s.id, pinId: pin.id, at: { x: pin.x, y: pin.y } }
    }
  }
  // A directive label (S8) sits on a wire, a pin or a rule area's edge: its flag is picked before the wire under its anchor.
  for (let i = (p.drawings?.length ?? 0) - 1; i >= 0; i--) {
    const d = p.drawings![i]
    if (d.type === "directive" && hitDrawing(d, at, tol)) return { type: "drawing", id: d.id }
  }
  for (let i = p.wires.length - 1; i >= 0; i--) {
    const w = p.wires[i]
    for (let s = 0; s < w.points.length - 1; s++) {
      if (pointSegmentDistance(at, w.points[s], w.points[s + 1]) <= tol) return { type: "wire", id: w.id, point: at }
    }
  }
  // A field an imported part writes is picked up by its text, so it can be moved away from the symbol.
  for (let i = p.components.length - 1; i >= 0; i--) {
    const c = p.components[i]
    const part = findPart(c.partId)
    if (!part || !hasFieldPlaces(part)) continue
    for (const f of componentFields(c, part)) if (pointInBox(at, fieldBox(c, f), tol * 0.3)) return { type: "field", id: c.id, name: f.name }
  }
  // Small things KiCad draws on a sheet (a junction dot, a no-connect flag, an arc, a curve, a circle) are picked before the parts under them.
  const drawings = p.drawings ?? []
  for (let i = drawings.length - 1; i >= 0; i--) if (aboveParts(drawings[i]) && hitDrawing(drawings[i], at, tol)) return { type: "drawing", id: drawings[i].id }
  // A block is picked up by its title or its frame line, never by the empty space inside it. Its
  // title is looked at before the parts, so a part drawn under the title does not take the drag.
  const frames = blockFrames(p)
  for (let i = frames.length - 1; i >= 0; i--) {
    if (pointInBox(at, frames[i].titleBox)) return { type: "block", id: frames[i].id }
  }
  // A sheet symbol is picked anywhere on its rectangle, under the parts drawn on top of it, or by its name above it.
  for (let i = symbols.length - 1; i >= 0; i--) {
    const s = symbols[i]
    if (pointInBox(at, { minX: s.x, minY: s.y, maxX: s.x + s.w, maxY: s.y + s.h }, tol * 0.3) || pointInBox(at, sheetNameBox(s))) return { type: "sheet", id: s.id }
  }
  for (let i = p.components.length - 1; i >= 0; i--) {
    if (pointInBox(at, schematicBounds(p.components[i]), tol * 0.3)) return { type: "component", id: p.components[i].id }
  }
  // The other drawings are under the circuit, the topmost first; a frame drawn empty is clicked through.
  for (let i = drawings.length - 1; i >= 0; i--) if (!aboveParts(drawings[i]) && hitDrawing(drawings[i], at, tol)) return { type: "drawing", id: drawings[i].id }
  for (let i = frames.length - 1; i >= 0; i--) {
    if (onFrame(at, frames[i].box, tol)) return { type: "block", id: frames[i].id }
  }
  return null
}

const HIT_PREFIX = { component: "c", label: "l", wire: "w", drawing: "d", block: "b", sheet: "h", field: "c" } as const

const hitId = (h: Hit | null) => (!h ? null : h.type === "pin" ? `c:${h.pin.componentId}` : h.type === "entry" ? `e:${h.symbolId}:${h.pinId}` : `${HIT_PREFIX[h.type]}:${h.id}`)

const LABEL_WORDS: Record<LabelChoice, string> = { net: "net label", global: "global label", port: "port" }

/** The sheet symbol whose edge a click of the entry tool is on, with the free place nearest it, or null. */
function entrySpotAt(p: Project, at: Vec2): { sym: SheetSymbol; side: SheetSide; at: Vec2 } | null {
  let best: { sym: SheetSymbol; side: SheetSide; at: Vec2 } | null = null
  for (const sym of sheetSymbolsOf(p)) {
    const spot = sheetPinSpot(p, sym.id, null, at)
    if (spot && (!best || Math.hypot(spot.at.x - at.x, spot.at.y - at.y) < Math.hypot(best.at.x - at.x, best.at.y - at.y))) best = { sym, ...spot }
  }
  return best
}

const reportSchematicPointer = (p: Vec2 | null) => reportPointer("schematic", p)
const reportSchematicViewport = (b: Box) => reportViewport("schematic", b)

export function SchematicEditor() {
  const sch = useSch()
  const whole = useProjectStore((s) => s.project)!
  const sheet = useUi((s) => s.sheet)
  const project = useMemo(() => shownProject(whole, sheet), [whole, sheet])
  // The sheet's pictures in the file store, read and drawn as they arrive.
  const pictures = useMemo(() => pictureFiles(project).map((file) => ({ file })), [project])
  useImages(pictures)
  const selection = useUi((s) => s.selection)
  const tool = useUi((s) => s.schTool)
  const placing = useUi((s) => s.placing)
  const highlightNet = useUi((s) => s.highlightNet)
  // Probe is on only while the Simulation panel shows a plot.
  const simShown = useTabShown("simulate")
  // A tool picked or a part in hand takes clicks back from the probe.
  const probing = useSim((s) => s.probing && !!s.report?.sweep) && simShown && tool === "select" && !placing
  const focusRequest = useUi((s) => s.focusRequest)
  const drawDefaults = useUi((s) => s.drawDefaults)
  const vpRef = useRef<ViewportHandle>(null)
  const workstation = useWorkstation()
  const [mode, setMode] = useState<Mode>({ kind: "idle" })
  const modeRef = useRef(mode)
  modeRef.current = mode
  const [cursor, setCursor] = useState<Vec2 | null>(null)
  const [hover, setHover] = useState<Hit | null>(null)
  const [hoverHandle, setHoverHandle] = useState<number | null>(null)
  // The pointer is on a sheet's name in a global label's references.
  const [hoverRef, setHoverRef] = useState(false)
  // The name box of the label tool, or of the entry tool (`entry`: the symbol and edge the new entry goes on).
  const [labelDraft, setLabelDraft] = useState<LabelDraft | null>(null)
  const [editing, setEditingState] = useState<Editing | null>(null)
  // The edit being typed, read by the commit so a blur and an Enter can't both commit it.
  const editingRef = useRef<Editing | null>(null)
  const setEditing = (ed: Editing | null) => {
    editingRef.current = ed
    setEditingState(ed)
  }
  // Where the label tool was pressed. Its name box opens on release: opened on the press, the
  // focus the browser gives the canvas right after it would blur the box, which closes it.
  const labelPress = useRef<Omit<LabelDraft, "name"> | null>(null)
  const shiftRef = useRef(false)
  // When the last drawing was finished, so the double-click that finished a line doesn't also open it.
  const finishedAt = useRef(0)

  const conn = useMemo(() => getConnectivity(project), [project])
  // Port is off on a sheet with none above it: the tool places a net label there.
  const onRoot = useAt(whole, shownPath(whole, sheet)).parent === null
  const chosenKind = useUi((s) => s.labelKind)
  const labelKind: LabelChoice = chosenKind === "port" && onRoot ? "net" : chosenKind
  // The other sheets each global label's name is on, drawn after its flag.
  const refs = useMemo(() => {
    const path = shownPath(whole, sheet)
    return project.labels.flatMap((l) => {
      const r = intersheetRefs(whole, path, l)
      return r ? [{ label: l, refs: r }] : []
    })
  }, [whole, sheet, project])
  /** The use a click lands on in the references, with the name of the global label there. */
  const refAt = (at: Vec2) => {
    for (const { label, refs: r } of refs) for (const n of r.names) if (pointInBox(at, n.box)) return { use: n.use, name: label.name.trim() }
    return null
  }
  // The flags a symbol has with the active variant's, the sheet symbols' above it and the rule areas' put on it (the project keeps them where they are set): the cross and the frame are drawn for those too. Worked out on the whole project, so the sheet symbols above a sheet count.
  const resolvedById = useMemo(() => new Map(resolvedComponents(whole).map((x) => [x.id, x] as const)), [whole])
  const dragWhole = useProjectStore((s) => s.transientBase)
  const dragBase = useMemo(() => (dragWhole ? shownProject(dragWhole, sheet) : null), [dragWhole, sheet])
  // During a drag the frames come from where things were when it began, so they aren't worked
  // out again for every step of the pointer.
  const frames = useMemo(() => {
    if (mode.kind !== "drag" || !dragBase) return blockFrames(project)
    const first = mode.ids.components[0]
    const from = dragBase.components.find((c) => c.id === first)?.sch
    const to = project.components.find((c) => c.id === first)?.sch
    const delta = from && to ? { x: round(to.x - from.x), y: round(to.y - from.y) } : { x: 0, y: 0 }
    return framesDuringDrag(dragBase, mode.ids.components, delta)
  }, [project, mode, dragBase])
  // Fit the page once on mount; later edits keep the user's view.
  const [fitBox] = useState(() => pageView(project))
  // The page and its title block, as one object while neither changes, so a drag doesn't redraw them.
  const shownUse = useAt(whole, sheet)
  const paper = paperOf(whole, shownUse.sheet)
  const block = titleBlockOf(whole, shownUse.path)
  const pageKey = JSON.stringify([paper, block])
  const page = useMemo(() => ({ paper, block }), [pageKey])
  /** The line under a sheet symbol: its sheet's page number and what is on it. */
  const captionOf = (sym: SheetSymbol) => {
    const info = sheetSymbolInfo(whole, `${project.scope ?? ""}/${sym.id}`)
    return info ? sheetSymbolCaption(info) : null
  }

  // Another sheet shown is fitted to the window, as a project is when it is opened.
  const shownBefore = useRef(sheet)
  useEffect(() => {
    if (shownBefore.current === sheet) return
    shownBefore.current = sheet
    vpRef.current?.fit(pageView(shownProject(projectApi().project!, sheet)))
  }, [sheet])

  const selected = useMemo(() => new Set(selection), [selection])
  const drawings = project.drawings ?? []

  // Before the canvas is painted, so a view opened on something never shows the whole of it first.
  useLayoutEffect(() => {
    const vp = vpRef.current
    if (focusRequest?.view !== "schematic" || !vp) return
    if (focusRequest.box && focusRequest.fit) vp.fit(focusRequest.box, 0)
    else if (focusRequest.box) vp.frame(focusRequest.box, 140)
    else vp.centerOn(focusRequest, Math.max(vp.transform().scale, 140))
  }, [focusRequest])

  // A tidied sheet is a new drawing: show all of it. A tidied block may have moved to find room:
  // bring it into view when it isn't.
  useEffect(
    () =>
      onTidy((r) => {
        const vp = vpRef.current
        if (!r.changed || !vp) return
        if (r.whole) {
          vp.fit(pageView(r.project))
          return
        }
        const frame = blockFrames(r.project).find((f) => f.id === r.blockId)?.box
        const el = vp.element()
        if (!frame || !el) return
        const view = viewForBlock(frame, vp.transform(), { width: el.clientWidth, height: el.clientHeight, ...canvasInsets(el) })
        if (view.kind === "center") vp.centerOn(view.at, view.scale)
        else if (view.kind === "fit") vp.fit(frame)
      }),
    [],
  )

  // Another tool leaves a line or a box half drawn.
  useEffect(() => {
    const m = modeRef.current
    if (m.kind === "line" || m.kind === "box") setMode({ kind: "idle" })
  }, [tool])

  const tolerances = () => {
    const s = vpRef.current?.transform().scale ?? 100
    return { tol: 6 / s, pinTol: 7 / s }
  }

  const activeNet = useMemo(() => {
    if (highlightNet) return highlightNet
    if (hover?.type === "wire") return conn.wireNet.get(hover.id) ?? null
    if (hover?.type === "pin") return conn.pinNet.get(pinKey(hover.pin.componentId, hover.pin.pin)) ?? null
    const wires = selectionIds(selection, "w")
    if (wires.length === 1) return conn.wireNet.get(wires[0]) ?? null
    return null
  }, [highlightNet, hover, conn, selection])

  // ---------- wire drawing ----------
  const finishWire = useCallback((points: Vec2[]) => {
    if (points.length >= 2) commitHere((p) => addWire(p, points).project)
    setMode({ kind: "idle" })
  }, [])

  const wirePreview = (m: Extract<Mode, { kind: "wire" }>, to: Vec2) => {
    const last = m.points[m.points.length - 1]
    return orthogonalElbow(last, to, m.horizontalFirst)
  }

  /** A wire from a point; from a pin or a sheet entry it leaves along the way it points. */
  const startWire = (from: Vec2, screen: Vec2, h: Hit | null, fromDrag: boolean) => {
    const entryRot = h?.type === "entry" ? sheetSymbolsOf(project).find((s) => s.id === h.symbolId)?.pins.find((q) => q.id === h.pinId)?.rot : undefined
    const horizontalFirst = h?.type === "pin" ? h.pin.dir === "left" || h.pin.dir === "right" : entryRot === undefined || entryRot === 0 || entryRot === 180
    setMode({ kind: "wire", points: [from], horizontalFirst, fromDrag, startScreen: screen })
  }

  const isTerminal = (p: Project, at: Vec2, exclude: Vec2[]) => {
    const { tol, pinTol } = tolerances()
    const h = hitTest(p, at, tol, pinTol)
    if (!h) return false
    if (h.type === "pin") return !exclude.some((e) => samePoint(e, h.pin.pos))
    if (h.type === "entry") return !exclude.some((e) => samePoint(e, h.at))
    if (h.type === "wire") return true
    if (h.type === "label") return true
    return false
  }

  const snapTarget = (world: Vec2): Vec2 => {
    const { tol, pinTol } = tolerances()
    const h = hitTest(project, world, tol, pinTol)
    if (h?.type === "pin") return h.pin.pos
    if (h?.type === "entry") return h.at
    return snapPoint(world, SCH_GRID)
  }

  // ---------- drawing ----------
  /** Where a drawing tool puts a point: on the grid, or anywhere with Alt held. */
  const drawPoint = (e: ViewportPointerEvent) => ((e.native as React.PointerEvent).altKey ? roundPoint(e.world) : snapPoint(e.world, SCH_GRID))

  /** The next corner of a line, at 45° steps with Shift held. */
  const lineEnd = (m: Extract<Mode, { kind: "line" }>, to: Vec2) => (shiftRef.current ? constrain45(m.points[m.points.length - 1], to) : to)

  /** What a box tool has dragged out: a square with Shift held, on the side the drag went. */
  const boxOf = (m: Extract<Mode, { kind: "box" }>): Box => {
    let { x, y } = m.current
    if (shiftRef.current && m.shape === "rect") {
      const side = Math.max(Math.abs(x - m.start.x), Math.abs(y - m.start.y))
      x = round(m.start.x + Math.sign(x - m.start.x || 1) * side)
      y = round(m.start.y + Math.sign(y - m.start.y || 1) * side)
    }
    return normBox(m.start, { x, y })
  }

  /** A drawing just made is selected, and the tool goes back to select unless Shift asks for another. */
  const afterDrawing = (made: SchematicDrawing[]) => {
    finishedAt.current = performance.now()
    uiApi().select(made.map((d) => `d:${d.id}`))
    if (!shiftRef.current) uiApi().setSchTool("select")
  }

  const draw = (item: Parameters<typeof addDrawings>[1][number]) => {
    let made: SchematicDrawing[] = []
    commitHere((p) => {
      const res = addDrawings(p, [item])
      made = res.added
      return res.project
    })
    afterDrawing(made)
  }

  const finishLine = useCallback((points: Vec2[], closed = false, bus = false) => {
    setMode({ kind: "idle" })
    const pts = points.filter((pt, i) => i === 0 || !samePoint(pt, points[i - 1]))
    if (pts.length < 2) return
    // A bus has no style of the drawing tools: it is KiCad's own bus (the Inspector sets its line).
    if (bus) {
      draw({ type: "bus", points: pts })
      return
    }
    draw({ type: "line", points: pts, ...(closed && pts.length > 2 && { closed: true }), ...uiApi().drawDefaults.shape })
  }, [])

  const finishBox = (m: Extract<Mode, { kind: "box" }>) => {
    setMode({ kind: "idle" })
    const box = boxOf(m)
    const p = shownProject()
    if (m.shape === "block") {
      // The parts whose middle is inside the box, as a block of their own named for the user to change.
      const inside = p.components.filter((c) => {
        const b = schematicBounds(c)
        return pointInBox({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }, box)
      })
      if (!inside.length) {
        uiApi().showNotice("No block was made: drag the box around the parts to frame.")
        return
      }
      const { project: next, block } = createBlock(p, nextBlockName(p), inside.map((c) => c.id))
      if (!block) return
      finishedAt.current = performance.now()
      commitHere(() => next)
      uiApi().select([`b:${block.id}`])
      uiApi().setSchTool("select")
      setEditing({ kind: "block", id: block.id, value: block.name })
      return
    }
    if (m.shape === "sheet") {
      if (box.maxX - box.minX < SCH_GRID * 2 || box.maxY - box.minY < SCH_GRID) return
      let made: string | null = null
      commitHere((v) => {
        const res = addSheet(v, v.scope ?? "", box)
        made = res.symbol.id
        return res.project
      })
      finishedAt.current = performance.now()
      if (made) uiApi().select([`h:${made}`])
      uiApi().setSchTool("select")
      return
    }
    const width = round(box.maxX - box.minX)
    const height = round(box.maxY - box.minY)
    if (width < SCH_GRID / 2 || height < SCH_GRID / 2) return
    draw({ type: m.shape, x: box.minX, y: box.minY, width, height, ...uiApi().drawDefaults.shape })
  }

  /** Finish what is being typed in place. An emptied text is deleted. */
  const commitEditing = () => {
    const ed = editingRef.current
    setEditing(null)
    if (!ed) return
    if (ed.kind === "block") {
      commitHere((p) => renameBlock(p, ed.id, ed.value))
      return
    }
    const text = ed.value.replace(/\s+$/, "")
    if (ed.id) {
      const id = ed.id
      commitHere((p) => (text.trim() ? updateDrawings(p, [id], (d) => (d.type === "text" && d.text !== text ? { ...d, text } : d)) : removeDrawings(p, [id])))
      if (!text.trim()) uiApi().clearSelection()
      return
    }
    if (text.trim()) draw({ type: "text", x: ed.at.x, y: ed.at.y, text, ...uiApi().drawDefaults.text })
  }

  const editText = (d: DrawingText) => {
    uiApi().select([`d:${d.id}`])
    setEditing({ kind: "text", id: d.id, at: { x: d.x, y: d.y }, value: d.text })
  }

  /** The grab handle of the one selected drawing under the pointer. */
  const handleAt = (p: Project, at: Vec2): { id: string; index: number; base: SchematicDrawing } | null => {
    const sel = uiApi().selection
    if (sel.length !== 1 || !sel[0].startsWith("d:")) return null
    const d = p.drawings?.find((x) => x.id === sel[0].slice(2))
    if (!d) return null
    const r = 6 / (vpRef.current?.transform().scale ?? 100)
    const index = drawingHandles(d).findIndex((h) => Math.abs(h.x - at.x) <= r && Math.abs(h.y - at.y) <= r)
    return index < 0 ? null : { id: d.id, index, base: d }
  }

  // ---------- pointer handlers ----------
  const onPointerDown = (e: ViewportPointerEvent) => {
    const native = e.native as React.PointerEvent
    if (native.button !== 0) return
    if (labelDraft) return
    // A press outside the text being typed finishes it, and does nothing else.
    if (editing) {
      commitEditing()
      return
    }
    const world = e.world
    const snapped = snapTarget(world)
    const p = shownProject()
    const m = modeRef.current

    // Probing (the Simulation panel's Probe): a click on a wire, a label or a pin plots its net, or stops plotting it, and selects nothing.
    if (probing) {
      const { tol, pinTol } = tolerances()
      const h = hitTest(p, world, tol, pinTol)
      const open = projectApi().project!
      const path = shownPath(open, uiApi().sheet)
      const net =
        h?.type === "wire" ? probeNetName(open, path, { wire: h.id }) : h?.type === "label" ? probeNetName(open, path, { label: h.id }) : h?.type === "pin" ? probeNetName(open, path, h.pin) : null
      const why = net && togglePlotted(net)
      if (why) uiApi().showNotice(why)
      return
    }

    if (placing) {
      uiApi().clearNotice()
      const res = placeComponent(
        p,
        placing.partId,
        { sch: { ...snapPoint(world, SCH_GRID), rot: placing.rot, ...(placing.mirror ? { mirror: placing.mirror } : {}) }, props: placing.props, footprint: placing.footprint },
        { conn: getConnectivity },
      )
      // Dropped across two nets, the part would join them: say so and keep the part in hand.
      if (!res.ok) {
        uiApi().showNotice(res.message)
        return
      }
      commitHere(() => res.project)
      uiApi().select([`c:${res.component.id}`])
      if (!native.shiftKey) uiApi().stopPlacing()
      return
    }

    if (m.kind === "wire") {
      const seg = wirePreview(m, snapped)
      const pts = [...m.points, ...seg.slice(1)]
      if (isTerminal(p, snapped, [m.points[0]]) || (m.points.length > 1 && samePoint(snapped, m.points[m.points.length - 1]))) {
        finishWire(pts)
      } else {
        setMode({ ...m, points: pts, fromDrag: false })
      }
      return
    }

    if (m.kind === "line") {
      const at = lineEnd(m, drawPoint(e))
      const first = m.points[0]
      // Back on the first corner closes the line into a polygon; the same corner twice ends it.
      if (m.points.length >= 3 && !m.bus && Math.hypot(at.x - first.x, at.y - first.y) <= tolerances().tol) finishLine(m.points, true)
      else if (samePoint(at, m.points[m.points.length - 1])) finishLine(m.points, false, m.bus)
      else setMode({ ...m, points: [...m.points, at], fromDrag: false })
      return
    }

    if (m.kind === "box") {
      // As for a text: a block's second click opens its name field, which the press would take focus from.
      native.preventDefault()
      finishBox({ ...m, current: drawPoint(e) })
      return
    }

    if (tool === "label") {
      const { tol, pinTol } = tolerances()
      const h = hitTest(p, world, tol, pinTol)
      const at = h?.type === "pin" ? h.pin.pos : snapped
      const rot: Rotation = h?.type === "pin" ? (h.pin.dir === "left" ? 180 : h.pin.dir === "up" ? 90 : h.pin.dir === "down" ? 270 : 0) : 0
      labelPress.current = { at, screen: e.screen, rot }
      return
    }

    if (tool === "entry") {
      const spot = entrySpotAt(p, world)
      if (!spot) {
        // On an edge with another entry at the place nearest the click, that is why.
        const taken = sheetSymbolsOf(p).some((sym) => edgeSpot(sym, world))
        uiApi().showNotice(taken ? "Another entry is there: click a free place on the edge." : "Click on the edge of a sheet symbol.")
        return
      }
      uiApi().clearNotice()
      labelPress.current = { at: spot.at, screen: e.screen, rot: 0, entry: { symbolId: spot.sym.id, side: spot.side } }
      return
    }

    if (tool === "wire") {
      const { tol, pinTol } = tolerances()
      startWire(snapped, e.screen, hitTest(p, world, tol, pinTol), false)
      return
    }

    if (tool === "text") {
      // The press would focus the canvas once its handlers are done, taking focus from the editor
      // this opens; cancelling it keeps the editor focused.
      native.preventDefault()
      // On a text, the text tool edits it rather than starting another on top of it.
      const { tol, pinTol } = tolerances()
      const h = hitTest(p, world, tol, pinTol)
      const d = h?.type === "drawing" ? p.drawings?.find((x) => x.id === h.id) : undefined
      if (d?.type === "text") editText(d)
      else setEditing({ kind: "text", id: null, at: drawPoint(e), value: "" })
      return
    }

    if (tool === "line" || tool === "bus") {
      setMode({ kind: "line", points: [drawPoint(e)], fromDrag: true, startScreen: e.screen, ...(tool === "bus" ? { bus: true as const } : {}) })
      return
    }

    if (tool === "busentry") {
      // A short diagonal from the point: up and to the right, or up and to the left with Shift (the Rotate key turns it after).
      const at = drawPoint(e)
      draw({ type: "busentry", x: at.x, y: at.y, dx: shiftRef.current ? -SCH_GRID * 2 : SCH_GRID * 2, dy: SCH_GRID * 2 })
      return
    }

    if (tool === "rect" || tool === "block" || tool === "sheet") {
      const at = drawPoint(e)
      setMode({ kind: "box", shape: tool, start: at, current: at, pressed: true })
      return
    }

    // select tool
    const grab = handleAt(p, world)
    if (grab) {
      projectApi().beginTransient()
      setMode({ kind: "handle", ...grab, moved: false })
      return
    }
    // A sheet named after a global label shows that sheet, with its global label of the name.
    const ref = refAt(world)
    if (ref) {
      const l = projectApi().project!.labels.find((x) => x.kind === "global" && sheetIdOf(x) === ref.use.sheet && x.name.trim() === ref.name)
      if (l) revealLabel(ref.use.path, l.id)
      return
    }
    const { tol, pinTol } = tolerances()
    const h = hitTest(p, world, tol, pinTol * 0.8)
    if (h?.type === "pin") {
      startWire(h.pin.pos, e.screen, h, true)
      return
    }
    // A sheet entry is selected and slid along its symbol's edges; it never starts a wire.
    if (h?.type === "entry") {
      const id = hitId(h)!
      if (native.shiftKey) {
        uiApi().toggleSelect(id)
        return
      }
      if (!uiApi().selection.includes(id)) uiApi().select([id])
      projectApi().beginTransient()
      setMode({ kind: "entry", symbolId: h.symbolId, pinId: h.pinId, moved: false })
      return
    }
    // The text of a field is moved on its own, and keeps the symbol where it is.
    if (h?.type === "field" && !native.shiftKey) {
      const c = p.components.find((x) => x.id === h.id)
      const part = c && findPart(c.partId)
      const from = c && part && fieldPlaceOf(c, part, h.name)
      if (c && from) {
        uiApi().select([`c:${c.id}`])
        projectApi().beginTransient()
        setMode({ kind: "field", start: snapPoint(world, SCH_GRID / 2), id: c.id, name: h.name, from, moved: false })
        return
      }
    }
    const id = hitId(h)
    if (!id) {
      if (!native.shiftKey) uiApi().clearSelection()
      setMode({ kind: "marquee", start: world, current: world, additive: native.shiftKey })
      return
    }
    let sel = uiApi().selection
    if (native.shiftKey) {
      uiApi().toggleSelect(id)
      return
    }
    if (!sel.includes(id)) {
      sel = [id]
      uiApi().select(sel)
    }
    // A selected block holds its parts, wires, labels and the drawings inside its frame. Dragging takes
    // along what hangs off a part's pins alone (power symbols, net label stubs), as a move by tool does.
    const picked = selectedItems(p, sel)
    const { ids, bands } = dragPlan(p, picked)
    projectApi().beginTransient()
    setMode({ kind: "drag", start: snapPoint(world, SCH_GRID), ids: { ...ids, drawings: picked.drawings, sheets: selectionIds(sel, "h") }, picked: picked.components, bands, moved: false })
  }

  const onPointerMove = (e: ViewportPointerEvent) => {
    const world = e.world
    const m = modeRef.current
    const drawingNow = DRAW_TOOLS.has(tool) || m.kind === "line" || m.kind === "box" || m.kind === "handle"
    const at = drawingNow ? drawPoint(e) : snapTarget(world)
    setCursor(at)
    uiApi().setCursor(at)
    if (m.kind === "marquee") {
      setMode({ ...m, current: world })
      return
    }
    if (m.kind === "field") {
      const to = snapPoint(world, SCH_GRID / 2)
      const dx = round(to.x - m.start.x)
      const dy = round(to.y - m.start.y)
      if (!m.moved && dx === 0 && dy === 0) return
      dragHere((base) => setFieldPlace(base, m.id, m.name, { x: round(m.from.x + dx), y: round(m.from.y + dy) }))
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "drag") {
      const to = snapPoint(world, SCH_GRID)
      const delta = { x: to.x - m.start.x, y: to.y - m.start.y }
      if (!m.moved && delta.x === 0 && delta.y === 0) return
      dragHere((base) => moveSheetSymbols(moveSchematicItems(base, m.ids, delta, m.bands, getConnectivity(base)), m.ids.sheets, delta))
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "box") {
      setMode({ ...m, current: at })
      return
    }
    if (m.kind === "handle") {
      const next = dragHandle(m.base, m.index, at)
      dragHere((base) => updateDrawings(base, [m.id], () => next))
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "entry") {
      // A place another entry has is passed over: the entry stays where it last was free.
      const base = projectApi().transientBase
      if (!base || !sheetPinSpot(base, m.symbolId, m.pinId, world, Infinity)) return
      dragHere((v) => moveSheetPin(v, m.symbolId, m.pinId, world))
      if (!m.moved) setMode({ ...m, moved: true })
      return
    }
    if (m.kind === "idle" && !placing) {
      const grab = tool === "select" ? handleAt(project, world) : null
      setHoverHandle(grab ? grab.index : null)
      const { tol, pinTol } = tolerances()
      const h = grab ? null : hitTest(project, world, tol, pinTol * 0.8)
      setHover((prev) => (sameHit(prev, h) ? prev : h))
      setHoverRef(tool === "select" && refAt(world) !== null)
    }
  }

  const onPointerUp = (e: ViewportPointerEvent) => {
    const press = labelPress.current
    if (press) {
      labelPress.current = null
      if (e.native.type === "pointercancel") return
      const last = shownProject().labels.at(-1)?.name ?? ""
      setLabelDraft({ ...press, name: press.entry ? "" : bumpName(last) })
      return
    }
    const m = modeRef.current
    if (m.kind === "marquee") {
      const box = normBox(m.start, m.current)
      const ids: string[] = []
      for (const c of project.components) if (boxesOverlap(box, schematicBounds(c))) ids.push(`c:${c.id}`)
      for (const sym of sheetSymbolsOf(project)) if (boxesOverlap(box, { minX: sym.x, minY: sym.y, maxX: sym.x + sym.w, maxY: sym.y + sym.h })) ids.push(`h:${sym.id}`)
      for (const w of project.wires) if (w.points.some((pt) => pointInBox(pt, box))) ids.push(`w:${w.id}`)
      for (const l of project.labels) if (pointInBox(l, box)) ids.push(`l:${l.id}`)
      // Drawings only when the box takes them in whole, so a big frame behind everything isn't swept up.
      for (const d of drawings) if (boxContains(box, drawingBounds(d))) ids.push(`d:${d.id}`)
      for (const f of blockFrames(project)) if (boxContains(box, f.box)) ids.push(`b:${f.id}`)
      const base = m.additive ? uiApi().selection : []
      uiApi().select([...new Set([...base, ...ids])])
      setMode({ kind: "idle" })
      return
    }
    if (m.kind === "field") {
      if (m.moved) projectApi().endTransient()
      else projectApi().cancelTransient()
      setMode({ kind: "idle" })
      return
    }
    if (m.kind === "drag" || m.kind === "entry") {
      const { transientBase: wholeStart, project: wholeDropped } = projectApi()
      const start = wholeStart && shownProject(wholeStart)
      const dropped = wholeDropped && shownProject(wholeDropped)
      if (m.moved && start && dropped) {
        // A drag changes where things are, not what is connected. Dropped where it would join or
        // cut nets, it goes back to where it started and the canvas says why.
        uiApi().clearNotice()
        const res = guardDrop(start, dropped, { components: m.kind === "drag" ? m.picked : [] }, { conn: getConnectivity })
        if (res.ok) dropHere(() => res.project)
        else {
          projectApi().cancelTransient()
          uiApi().showNotice(res.message)
        }
      } else projectApi().cancelTransient()
      setMode({ kind: "idle" })
      return
    }
    if (m.kind === "handle") {
      if (m.moved) projectApi().endTransient()
      else projectApi().cancelTransient()
      setMode({ kind: "idle" })
      return
    }
    if (m.kind === "box") {
      if (!m.pressed) return
      // A press with no drag waits for a second click at the other corner.
      if (samePoint(m.start, m.current)) setMode({ ...m, pressed: false })
      else finishBox(m)
      return
    }
    if (m.kind === "line" && m.fromDrag) {
      const moved = Math.hypot(e.screen.x - m.startScreen.x, e.screen.y - m.startScreen.y) > 6
      if (!moved) setMode({ ...m, fromDrag: false })
      else finishLine([m.points[0], lineEnd(m, drawPoint(e))], false, m.bus)
      return
    }
    if (m.kind === "wire" && m.fromDrag) {
      const moved = Math.hypot(e.screen.x - m.startScreen.x, e.screen.y - m.startScreen.y) > 6
      if (!moved) {
        setMode({ ...m, fromDrag: false })
        return
      }
      const to = snapTarget(e.world)
      finishWire([...m.points, ...wirePreview(m, to).slice(1)])
    }
  }

  const onDoubleClick = (e: ViewportPointerEvent) => {
    const m = modeRef.current
    if (m.kind === "wire") {
      finishWire(m.points)
      return
    }
    if (m.kind === "line") {
      finishLine(m.points, false, m.bus)
      return
    }
    if (performance.now() - finishedAt.current < 500) return
    const { tol, pinTol } = tolerances()
    const h = hitTest(project, e.world, tol, pinTol * 0.5)
    if (h?.type === "label") {
      const l = project.labels.find((x) => x.id === h.id)
      if (l) {
        const name = window.prompt("Net label name", l.name)?.trim()
        if (name) commitHere((p) => ({ ...p, labels: p.labels.map((x) => (x.id === l.id ? { ...x, name } : x)) }))
      }
    } else if (h?.type === "drawing") {
      const d = drawings.find((x) => x.id === h.id)
      if (d?.type === "text") editText(d)
      else {
        uiApi().select([`d:${h.id}`])
        uiApi().openPanel("inspect")
      }
    } else if (h?.type === "entry") {
      // An entry leads to its port inside the sheet.
      revealPort(project.scope ?? "", h.symbolId, h.pinId)
    } else if (h?.type === "sheet") {
      // A sheet symbol opens the sheet it stands for.
      const path = `${project.scope ?? ""}/${h.id}`
      if (hasUse(whole, path)) uiApi().setSheet(path)
    } else if (h?.type === "block" && frames.some((f) => f.id === h.id && pointInBox(e.world, f.titleBox))) {
      // A block's title is renamed where it is.
      const f = frames.find((x) => x.id === h.id)!
      uiApi().select([`b:${f.id}`])
      setEditing({ kind: "block", id: f.id, value: f.name })
    } else if (h?.type === "component" || h?.type === "block" || h?.type === "field") {
      // A part, its designator or value, or a block opens in the Inspector.
      uiApi().select([hitId(h)!])
      uiApi().openPanel("inspect")
    }
  }

  // A right click on a part: what can be done with it (issue #230: its project part's pins, from where the user is looking).
  const [menu, setMenu] = useState<{ at: Vec2; entries: MenuEntry[] } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const onContextMenu = (e: ViewportPointerEvent) => {
    if (modeRef.current.kind !== "idle") return
    const { tol, pinTol } = tolerances()
    const h = hitTest(project, e.world, tol, pinTol * 0.5)
    const id = h?.type === "component" || h?.type === "field" ? h.id : h?.type === "pin" ? h.pin.componentId : null
    const c = id ? project.components.find((x) => x.id === id) : undefined
    if (!c) return
    uiApi().select([`c:${c.id}`])
    const row = (label: string, run: () => void): MenuEntry => ({ kind: "item", label, icon: <Pencil size={13} />, run })
    setMenu({
      at: e.screen,
      entries: [
        { kind: "header", label: c.ref },
        { kind: "item", label: isWorkstation() ? "Properties" : "Inspect", icon: <PanelRight size={13} />, run: () => uiApi().openPanel("inspect") },
        ...partEditorEntry(whole, c.partId, row, projectApi().role === "viewer"),
      ],
    })
  }

  const onDrop = (world: Vec2, data: DataTransfer) => {
    const partId = data.getData(PART_MIME)
    if (!partId || !findPart(partId)) return
    const preset = readPreset(data)
    uiApi().clearNotice()
    const res = placeComponent(shownProject(), partId, { sch: { ...snapPoint(world, SCH_GRID), rot: 0 }, ...preset }, { conn: getConnectivity })
    if (!res.ok) {
      uiApi().showNotice(res.message)
      return
    }
    commitHere(() => res.project)
    uiApi().select([`c:${res.component.id}`])
  }

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      shiftRef.current = e.shiftKey
      if (isTyping(e) || labelDraft) return
      const mod = e.metaKey || e.ctrlKey
      const m = modeRef.current
      const sel = uiApi().selection
      const key = e.key.toLowerCase()

      // Alt+Up goes up to the sheet above.
      if (e.altKey && key === "arrowup") {
        const open = projectApi().project!
        const here = useAt(open, shownPath(open, uiApi().sheet))
        if (here.parent !== null) {
          e.preventDefault()
          uiApi().setSheet(here.parent)
        }
        return
      }
      if (key === "escape") {
        if (m.kind === "wire") finishWire(m.points)
        else if (m.kind === "line") finishLine(m.points, false, m.bus)
        else if (m.kind === "box") setMode({ kind: "idle" })
        else if (uiApi().placing) uiApi().stopPlacing()
        else if (m.kind === "drag" || m.kind === "handle" || m.kind === "field" || m.kind === "entry") {
          projectApi().cancelTransient()
          setMode({ kind: "idle" })
        } else {
          uiApi().clearSelection()
          uiApi().setSchTool("select")
          uiApi().setHighlightNet(null)
        }
        return
      }
      if (m.kind === "wire") {
        if (key === "backspace") {
          e.preventDefault()
          if (m.points.length > 1) setMode({ ...m, points: m.points.slice(0, -1) })
          else setMode({ kind: "idle" })
        } else if (key === "/" || key === " ") {
          e.preventDefault()
          setMode({ ...m, horizontalFirst: !m.horizontalFirst })
        }
        return
      }
      if (m.kind === "line") {
        if (key === "backspace") {
          e.preventDefault()
          if (m.points.length > 1) setMode({ ...m, points: m.points.slice(0, -1) })
          else setMode({ kind: "idle" })
        } else if (key === "enter") {
          e.preventDefault()
          finishLine(m.points, false, m.bus)
        }
        return
      }
      if (m.kind === "box" || m.kind === "handle" || m.kind === "entry") return
      // Tab picks what the label tool places: a net label, a global label or a port (none on a sheet with nothing above it).
      if (key === "tab" && uiApi().schTool === "label" && !mod) {
        e.preventDefault()
        const open = projectApi().project!
        uiApi().cycleLabelKind(e.shiftKey, useAt(open, shownPath(open, uiApi().sheet)).parent !== null)
        return
      }
      if (mod && (key === "a" || key === "c") && hasTextSelection()) return
      if (mod && key === "a") {
        e.preventDefault()
        const p = shownProject()
        uiApi().select([
          ...p.components.map((c) => `c:${c.id}`),
          ...p.wires.map((w) => `w:${w.id}`),
          ...p.labels.map((l) => `l:${l.id}`),
          ...(p.drawings ?? []).map((d) => `d:${d.id}`),
          ...(p.blocks ?? []).map((b) => `b:${b.id}`),
          ...sheetSymbolsOf(p).map((sym) => `h:${sym.id}`),
        ])
        return
      }
      if (mod && key === "g") {
        e.preventDefault()
        if (e.shiftKey) ungroupSelected()
        else groupSelected()
        return
      }
      if (mod && (key === "c" || key === "d")) {
        if (key === "c" ? copySchematicSelection() : duplicateSchematicSelection()) e.preventDefault()
        return
      }
      if (mod && key === "v" && hasSchematicClip()) {
        e.preventDefault()
        pasteSchematic(cursor)
        return
      }
      if (mod) return

      // R turns what is placed or selected, Shift+R the other way; with nothing to turn, Shift+R is the rectangle.
      if (key === "r") {
        const back = e.shiftKey
        if (uiApi().placing) {
          uiApi().rotatePlacing(back)
          return
        }
        const comps = selectionIds(sel, "c")
        const labels = selectionIds(sel, "l")
        const drawn = selectionIds(sel, "d")
        if (!comps.length && !labels.length && !drawn.length) {
          if (back && projectApi().role !== "viewer") uiApi().setSchTool("rect")
          return
        }
        // Turning moves pins, not connections: labels and wires follow them, or the turn is
        // refused with the reason on the canvas and nothing changes. Drawings just turn.
        uiApi().clearNotice()
        const base = shownProject()
        const res = comps.length || labels.length ? rotateSelection(base, { components: comps, labels }, { conn: getConnectivity }, back) : { ok: true as const, project: base }
        if (res.ok) {
          commitHere(() => updateDrawings(res.project, drawn, (d) => rotateDrawing(d, back ? -90 : 90)))
          if ("note" in res && res.note) uiApi().showNotice(res.note)
        } else uiApi().showNotice(res.message)
        return
      }
      if (key === "x" || key === "y") {
        const axis = key
        if (uiApi().placing) {
          uiApi().mirrorPlacing(axis)
          return
        }
        const comps = selectionIds(sel, "c")
        if (!comps.length) return
        // As turning does: wires and labels on the pins follow, or it is refused with the reason on the canvas.
        uiApi().clearNotice()
        const res = mirrorSelection(shownProject(), { components: comps }, axis, { conn: getConnectivity })
        if (res.ok) commitHere(() => res.project)
        else uiApi().showNotice(res.message)
        return
      }
      if (key === "delete" || key === "backspace") {
        if (!sel.length) return
        e.preventDefault()
        deleteSelectedHere()
        return
      }
      // T tidies; the Text tool is Shift+T, as the Rectangle is Shift+R and the Line Shift+P (P alone
      // shows or hides the Parts panel). A viewer's drawing tools are off, as their buttons are.
      const viewer = projectApi().role === "viewer"
      const toolKey = TOOL_KEYS[key]
      if (key === "t" && e.shiftKey) {
        if (!viewer) uiApi().setSchTool("text")
      } else if (key === "t") startTidy()
      else if (key === "p" && e.shiftKey) {
        if (!viewer) uiApi().setSchTool("line")
      }
      else if (toolKey && (toolKey === "select" || !viewer)) uiApi().setSchTool(toolKey)
      else if (key === "f") vpRef.current?.fit(pageView(shownProject()))
    }
    const onKeyUp = (e: KeyboardEvent) => {
      shiftRef.current = e.shiftKey
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("keyup", onKeyUp)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("keyup", onKeyUp)
    }
  }, [finishWire, finishLine, labelDraft, cursor])

  // ---------- render ----------
  const placingPart = placing ? findPart(placing.partId) : null
  const single = selection.length === 1 && selection[0].startsWith("d:") ? drawings.find((d) => d.id === selection[0].slice(2)) : undefined
  const grabbed = mode.kind === "handle" ? mode.index : hoverHandle
  const handleCursor =
    grabbed === null || !single ? null : single.type === "line" ? "move" : (() => {
      const [sx, sy] = BOX_HANDLE_SIDES[grabbed] ?? [0, 0]
      return sx === 0 ? "ns-resize" : sy === 0 ? "ew-resize" : sx === sy ? "nesw-resize" : "nwse-resize"
    })()
  const cursorCss = probing
    ? "crosshair"
    : placing
    ? "copy"
    : handleCursor
      ? handleCursor
      : tool === "text" || tool === "label"
        ? "text"
        : tool !== "select" || mode.kind === "wire" || mode.kind === "line" || mode.kind === "box"
          ? "crosshair"
          : hover?.type === "pin"
            ? "crosshair"
            : hover?.type === "block" || hover?.type === "drawing" || hover?.type === "entry"
              ? "move"
              : hoverRef
                ? "pointer"
                : "default"

  const highlightedPins = useMemo(() => {
    if (!activeNet) return []
    const out: Vec2[] = []
    for (const c of project.components) for (const pin of schematicPins(c)) if (conn.pinNet.get(pinKey(c.id, pin.pin)) === activeNet) out.push(pin.pos)
    return out
  }, [activeNet, project, conn])

  // What the line or box being drawn will be, in the style it will have.
  const draft: SchematicDrawing | null =
    mode.kind === "line" && cursor
      ? mode.bus
        ? { id: "draft", type: "bus", points: [...mode.points, lineEnd(mode, cursor)] }
        : { id: "draft", type: "line", points: [...mode.points, lineEnd(mode, cursor)], ...drawDefaults.shape }
      : mode.kind === "box" && mode.shape !== "block"
        ? (() => {
            const b = boxOf(mode)
            return { id: "draft", type: mode.shape === "sheet" ? "rect" : mode.shape, x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY, ...drawDefaults.shape }
          })()
        : null
  const closing = mode.kind === "line" && !mode.bus && cursor && mode.points.length >= 3 && samePoint(lineEnd(mode, cursor), mode.points[0])

  return (
    <div className="absolute inset-0">
      <Viewport
        ref={vpRef}
        initialScale={110}
        minScale={3}
        maxScale={900}
        grid={SCH_GRID}
        gridColor={workstation ? sch.gridLine : sch.grid}
        gridLines={workstation}
        background={sch.paper}
        fitBox={fitBox}
        cursor={cursorCss}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onLeave={() => {
          setHover(null)
          setHoverHandle(null)
          uiApi().setCursor(null)
        }}
        onDrop={onDrop}
        onWorldPointer={reportSchematicPointer}
        onVisible={reportSchematicViewport}
        onUserMove={stopFollowing}
        overlay={(t) => (
          <>
            {mode.kind === "marquee" && (
              <div
                className="pointer-events-none absolute border border-select bg-select/10"
                style={{
                  left: Math.min(mode.start.x, mode.current.x) * t.scale + t.tx,
                  top: -Math.max(mode.start.y, mode.current.y) * t.scale + t.ty,
                  width: Math.abs(mode.current.x - mode.start.x) * t.scale,
                  height: Math.abs(mode.current.y - mode.start.y) * t.scale,
                }}
              />
            )}
            {editing && (
              <InPlaceEditor
                editing={editing}
                t={t}
                project={project}
                defaultSize={drawDefaults.text.size}
                frames={frames}
                onChange={(value) => setEditing({ ...editing, value })}
                onCommit={commitEditing}
                onCancel={() => setEditing(null)}
              />
            )}
            <SimTags whole={whole} path={shownPath(whole, sheet)} sheet={project} t={t} />
            <PeerCursors view="schematic" project={project} t={t} />
            {menu && <PcbContextMenu at={menu.at} entries={menu.entries} onClose={closeMenu} />}
          </>
        )}
      >
        {(t) => {
          const px = 1 / t.scale
          return (
            <>
              <PageView page={page} px={px} />
              {/* Blocks, under everything they frame */}
              {frames.map((f) => (
                <BlockView
                  key={f.id}
                  frame={f}
                  selected={selected.has(`b:${f.id}`)}
                  hovered={hover?.type === "block" && hover.id === f.id}
                  renaming={editing?.kind === "block" && editing.id === f.id}
                  px={px}
                />
              ))}

              {/* Sheet symbols: the rectangles of the sheets below this one */}
              {sheetSymbolsOf(project).map((sym) => (
                <SheetSymbolView
                  key={sym.id}
                  sym={sym}
                  caption={captionOf(sym)}
                  selected={selected.has(`h:${sym.id}`)}
                  hovered={hover?.type === "sheet" && hover.id === sym.id}
                  px={px}
                  openable={hasUse(whole, `${project.scope ?? ""}/${sym.id}`)}
                  selectedPins={new Set(sym.pins.filter((q) => selected.has(`e:${sym.id}:${q.id}`)).map((q) => q.id))}
                  hoveredPin={hover?.type === "entry" && hover.symbolId === sym.id ? hover.pinId : null}
                />
              ))}

              {/* Drawings, under the circuit and in their own order (a junction dot and a no-connect flag are drawn over the wires, below) */}
              {drawings
                .filter((d) => !isDot(d))
                .map((d) => (
                  <DrawingView key={d.id} drawing={d} px={px} hidden={editing?.kind === "text" && editing.id === d.id} />
                ))}

              {/* Net highlight halo */}
              {activeNet &&
                project.wires
                  .filter((w) => conn.wireNet.get(w.id) === activeNet)
                  .map((w) => (
                    <polyline
                      key={`h${w.id}`}
                      points={w.points.map((p) => `${p.x},${p.y}`).join(" ")}
                      fill="none"
                      stroke={sch.highlight}
                      strokeWidth={Math.max(0.08, 7 * px)}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))}
              {highlightedPins.map((p, i) => (
                <circle key={`hp${i}`} cx={p.x} cy={p.y} r={Math.max(0.045, 5 * px)} fill={sch.highlight} />
              ))}

              {/* Wires */}
              {project.wires.map((w) => (
                <polyline
                  key={w.id}
                  points={w.points.map((p) => `${p.x},${p.y}`).join(" ")}
                  fill="none"
                  stroke={selected.has(`w:${w.id}`) ? sch.select : (w.look?.color ?? sch.wire)}
                  strokeWidth={Math.max(w.look?.width ?? sch.wireWidth, 1.4 * px)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={w.look ? dashArray(w.look.dash, Math.max(w.look.width ?? sch.wireWidth, 1.4 * px)) : undefined}
                />
              ))}
              {/* The dots the wires make, except where the sheet has a dot of its own; and those dots and flags */}
              {conn.junctions
                .filter((j) => !drawings.some((d) => d.type === "junction" && Math.abs(d.x - j.x) < 1e-3 && Math.abs(d.y - j.y) < 1e-3))
                .map((j, i) => (
                  <circle key={`j${i}`} cx={j.x} cy={j.y} r={0.04} fill={sch.junction} />
                ))}
              {drawings.filter(isDot).map((d) => (
                <DrawingView key={d.id} drawing={d} px={px} />
              ))}

              {/* Labels, and the sheets a global label's name is on after its flag */}
              {project.labels.map((l) => (isKicadLabel(l) ? <KicadLabelView key={l.id} label={l} selected={selected.has(`l:${l.id}`)} px={px} /> : <LabelView key={l.id} label={l} selected={selected.has(`l:${l.id}`)} px={px} />))}
              {refs.map(({ label, refs: r }) => (
                <IntersheetRefsView key={`r${label.id}`} refs={r} />
              ))}

              {/* Components */}
              {project.components.map((c) => {
                const isSel = selected.has(`c:${c.id}`)
                const b = schematicBounds(c)
                return (
                  <g key={c.id}>
                    {isSel && (
                      <rect
                        x={b.minX - 0.05}
                        y={b.minY - 0.05}
                        width={b.maxX - b.minX + 0.1}
                        height={b.maxY - b.minY + 0.1}
                        rx={0.04}
                        fill={sch.selectSoft}
                        stroke={sch.select}
                        strokeWidth={1.2 * px}
                      />
                    )}
                    {hover?.type === "component" && hover.id === c.id && !isSel && (
                      <rect
                        x={b.minX - 0.05}
                        y={b.minY - 0.05}
                        width={b.maxX - b.minX + 0.1}
                        height={b.maxY - b.minY + 0.1}
                        rx={0.04}
                        fill="none"
                        stroke={sch.select}
                        strokeOpacity={0.4}
                        strokeWidth={1 * px}
                      />
                    )}
                    <ComponentSymbol c={c} />
                    <FlagMarks c={resolvedById.get(c.id) ?? c} />
                  </g>
                )
              })}

              {/* Unconnected pins */}
              {conn.unconnectedPins.map((p) => (
                <circle
                  key={`u${p.componentId}${p.pin}`}
                  cx={p.pos.x}
                  cy={p.pos.y}
                  r={0.025}
                  fill={sch.paper}
                  stroke={sch.ink3}
                  strokeWidth={sch.stroke / 2}
                />
              ))}

              {/* No-connect crosses */}
              {conn.ncPins.map((p) => {
                const d = 0.06
                return (
                  <g key={`nc${p.componentId}${p.pin}`} stroke={sch.noConnect} strokeWidth={Math.max(sch.stroke, 1.4 * px)} strokeLinecap="round">
                    <line x1={p.pos.x - d} y1={p.pos.y - d} x2={p.pos.x + d} y2={p.pos.y + d} />
                    <line x1={p.pos.x - d} y1={p.pos.y + d} x2={p.pos.x + d} y2={p.pos.y - d} />
                  </g>
                )
              })}

              {/* Selected and hovered drawings, over the circuit so their outline shows */}
              {drawings.map((d) =>
                selected.has(`d:${d.id}`) ? (
                  <DrawingSelection key={`s${d.id}`} drawing={d} px={px} handles={selection.length === 1 && !(editing?.kind === "text" && editing.id === d.id)} />
                ) : hover?.type === "drawing" && hover.id === d.id && mode.kind === "idle" ? (
                  <DrawingSelection key={`s${d.id}`} drawing={d} px={px} handles={false} hovered />
                ) : null,
              )}

              {/* Hovered pin */}
              {hover?.type === "pin" && mode.kind === "idle" && (
                <circle cx={hover.pin.pos.x} cy={hover.pin.pos.y} r={Math.max(0.05, 5 * px)} fill="none" stroke={sch.pinHover} strokeWidth={1.5 * px} />
              )}

              {/* Wire in progress */}
              {mode.kind === "wire" && cursor && (
                <>
                  <polyline
                    points={[...mode.points, ...wirePreview(mode, cursor).slice(1)].map((p) => `${p.x},${p.y}`).join(" ")}
                    fill="none"
                    stroke={sch.wire}
                    strokeWidth={Math.max(sch.wireWidth, 1.4 * px)}
                    strokeDasharray={`${6 * px} ${4 * px}`}
                    strokeLinecap="round"
                  />
                  <circle cx={cursor.x} cy={cursor.y} r={3 * px} fill={sch.wire} />
                </>
              )}

              {/* Drawing in progress */}
              {draft && <DrawingView drawing={draft} px={px} opacity={0.75} />}
              {closing && mode.kind === "line" && (
                <circle cx={mode.points[0].x} cy={mode.points[0].y} r={6 * px} fill="none" stroke={sch.select} strokeWidth={1.6 * px} />
              )}
              {mode.kind === "box" && mode.shape === "block" && <BlockDraft box={boxOf(mode)} project={project} px={px} />}

              {/* Placement ghost */}
              {placingPart && cursor && (
                <SymbolBody
                  symbol={symbolOf(placingPart)}
                  x={snapPoint(cursor, SCH_GRID).x}
                  y={snapPoint(cursor, SCH_GRID).y}
                  rot={placing!.rot}
                  mirror={placing!.mirror}
                  color={sch.select}
                  refText={placingPart.powerNet ? (placingPart.defaultProps.net ?? placingPart.powerNet) : nextRef(project, placingPart.refPrefix)}
                  valueText={placingPart.valueProp ? (placing!.props?.[placingPart.valueProp] ?? placingPart.defaultProps[placingPart.valueProp]) : ""}
                  opacity={0.7}
                  isBox={!hasFieldPlaces(placingPart) && (placingPart.category === "ICs" || placingPart.refPrefix === "U" || placingPart.category === "Connectors")}
                />
              )}

              {/* Crosshair cursor for the wire, label and drawing tools */}
              {cursor && (tool !== "select" || mode.kind === "wire" || mode.kind === "line" || mode.kind === "box") && !placing && !editing && (
                <g stroke={sch.select} strokeWidth={px} opacity={0.6}>
                  <line x1={cursor.x - 8 * px} y1={cursor.y} x2={cursor.x + 8 * px} y2={cursor.y} />
                  <line x1={cursor.x} y1={cursor.y - 8 * px} x2={cursor.x} y2={cursor.y + 8 * px} />
                </g>
              )}

              <PeerSelections view="schematic" project={project} px={px} />
            </>
          )
        }}
      </Viewport>

      {labelDraft && (
        <form
          className="absolute z-10 flex items-center gap-1 rounded-[8px] border border-line bg-surface p-1 shadow-menu"
          style={{ left: labelDraft.screen.x + 8, top: labelDraft.screen.y - 18 }}
          onSubmit={(e) => {
            e.preventDefault()
            const name = typedLabelName(project, labelDraft.name)
            const { at, rot, entry } = labelDraft
            setLabelDraft(null)
            if (!name) return
            if (entry) addSheetEntry(entry.symbolId, name, entry.side, at)
            else if (labelKind === "port") commitPort((v) => addLabel(v, name, at, rot, { kind: "hierarchical" }).project, name, "bidirectional")
            else commitHere((p) => addLabel(p, name, at, rot, labelKind === "global" ? { kind: "global" } : {}).project)
          }}
        >
          <span className="px-1 text-[11.5px] font-medium text-ink-2">{labelDraft.entry ? "Sheet entry" : LABEL_WORDS[labelKind].replace(/^./, (c) => c.toUpperCase())}</span>
          <input
            autoFocus
            aria-label={labelDraft.entry ? "Entry name" : `Name of the ${LABEL_WORDS[labelKind]}`}
            className="field mono h-7 w-36 py-0"
            value={labelDraft.name}
            placeholder={labelDraft.entry ? "Entry name" : labelKind === "net" ? "Net name" : labelKind === "global" ? "Global name" : "Port name"}
            // The suggested name is selected, so typing replaces it.
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setLabelDraft({ ...labelDraft, name: typedLabelName(project, e.target.value, true) })}
            onKeyDown={(e) => {
              if (e.key === "Escape") setLabelDraft(null)
              else if (e.key === "Tab" && !labelDraft.entry) {
                e.preventDefault()
                uiApi().cycleLabelKind(e.shiftKey, !onRoot)
              }
            }}
            onBlur={() => setLabelDraft(null)}
          />
        </form>
      )}

      <SchematicHint mode={mode} tool={tool} placing={!!placing} editing={editing} labelKind={labelKind} />
    </div>
  )
}

/** Typing in place: a text's content where it sits on the sheet, or a block's name over its title. */
function InPlaceEditor({
  editing,
  t,
  project,
  defaultSize,
  frames,
  onChange,
  onCommit,
  onCancel,
}: {
  editing: Editing
  t: ViewTransform
  project: Project
  defaultSize: number
  frames: BlockFrame[]
  onChange: (value: string) => void
  onCommit: () => void
  onCancel: () => void
}) {
  const keys = (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault()
      onCancel()
    } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      onCommit()
    }
  }
  if (editing.kind === "block") {
    const f = frames.find((x) => x.id === editing.id)
    if (!f) return null
    const at = toScreen(t, f.title)
    const size = Math.min(40, Math.max(13, BLOCK_TITLE * t.scale))
    return (
      <input
        autoFocus
        aria-label="Block name"
        className="absolute z-10 rounded-[6px] border border-select bg-surface px-1.5 font-[600] text-ink shadow-menu outline-none"
        style={{ left: at.x - 7, top: at.y - 4, fontSize: size, width: `${Math.max(10, editing.value.length + 3)}ch` }}
        value={editing.value}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={keys}
        onBlur={onCommit}
      />
    )
  }
  const d = editing.id ? project.drawings?.find((x): x is DrawingText => x.id === editing.id && x.type === "text") : undefined
  const corner = d ? (() => {
    const b = textBox({ ...d, rot: 0 })
    return { x: b.minX, y: b.maxY }
  })() : editing.at
  const at = toScreen(t, corner)
  const size = Math.min(44, Math.max(12, (d?.size ?? defaultSize) * t.scale))
  const lines = editing.value.split("\n")
  const longest = Math.max(12, ...lines.map((l) => l.length))
  return (
    <textarea
      autoFocus
      aria-label="Text"
      placeholder="Type a note"
      rows={lines.length}
      className="absolute z-10 resize-none overflow-hidden rounded-[6px] border border-select bg-surface px-1.5 py-0.5 text-ink shadow-menu outline-none"
      style={{
        left: at.x - 7,
        top: at.y - 4,
        fontSize: size,
        lineHeight: LINE_HEIGHT,
        width: `${longest + 3}ch`,
        fontWeight: d?.bold ? 700 : 500,
        fontStyle: d?.italic ? "italic" : undefined,
        fontFamily: d?.mono ? "var(--font-mono)" : undefined,
      }}
      value={editing.value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={keys}
      onBlur={onCommit}
    />
  )
}

/** The block tool's box, and the parts it would take: those whose middle is inside it. */
function BlockDraft({ box, project, px }: { box: Box; project: Project; px: number }) {
  const sch = useSch()
  return (
    <g style={{ pointerEvents: "none" }}>
      {project.components.map((c) => {
        const b = schematicBounds(c)
        if (!pointInBox({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }, box)) return null
        return <rect key={c.id} x={b.minX - 0.05} y={b.minY - 0.05} width={b.maxX - b.minX + 0.1} height={b.maxY - b.minY + 0.1} rx={0.04} fill={sch.selectSoft} stroke={sch.select} strokeWidth={px} />
      })}
      <rect
        x={box.minX}
        y={box.minY}
        width={box.maxX - box.minX}
        height={box.maxY - box.minY}
        fill="none"
        stroke={sch.block}
        strokeWidth={1.4 * px}
        strokeDasharray={`${6 * px} ${4 * px}`}
      />
    </g>
  )
}

function bumpName(last: string): string {
  if (!last) return "NET1"
  const m = last.match(/^(.*?)(\d+)$/)
  return m ? `${m[1]}${Number(m[2]) + 1}` : last
}

function sameHit(a: Hit | null, b: Hit | null) {
  if (!a || !b) return a === b
  if (a.type !== b.type) return false
  if (a.type === "pin" && b.type === "pin") return a.pin.componentId === b.pin.componentId && a.pin.pin === b.pin.pin
  return hitId(a) === hitId(b)
}

/** A block's frame, thinner than a wire, with its title in the top-left corner. */
function BlockView({ frame, selected, hovered, renaming, px }: { frame: BlockFrame; selected: boolean; hovered: boolean; renaming: boolean; px: number }) {
  const sch = useSch()
  const { box, titleBox } = frame
  const color = selected ? sch.select : sch.block
  return (
    <g>
      {hovered && !selected && (
        <rect x={titleBox.minX} y={titleBox.minY} width={titleBox.maxX - titleBox.minX} height={titleBox.maxY - titleBox.minY} fill={sch.selectSoft} />
      )}
      <rect
        x={box.minX}
        y={box.minY}
        width={box.maxX - box.minX}
        height={box.maxY - box.minY}
        fill={selected ? sch.selectSoft : "none"}
        stroke={color}
        strokeWidth={Math.max(0.012, (selected ? 1.6 : 1) * px)}
      />
      {!renaming && <WorldText x={frame.title.x} y={frame.title.y} text={frame.name} size={BLOCK_TITLE} extent={{ x: 1, y: -1 }} fill={color} weight={600} />}
    </g>
  )
}

/** The other sheets a global label's name is on, after its flag: `[Power, MCU]`, small and quiet. A click on a name shows that sheet. */
function IntersheetRefsView({ refs }: { refs: IntersheetRefs }) {
  const sch = useSch()
  return <WorldText x={refs.at.x} y={refs.at.y} text={refs.text} size={REF_TEXT} extent={refs.extent} vertical={refs.vertical} fill={sch.ink3} weight={500} mono />
}

function LabelView({ label, selected, px }: { label: NetLabel; selected: boolean; px: number }) {
  const sch = useSch()
  const b = labelBox(label)
  const tip = 0.06
  const { x, y } = label
  // A flag whose point touches the wire end it names.
  let d: string
  let at: Vec2
  if (label.rot === 0) {
    d = `M${x},${y} L${b.minX + tip},${b.maxY} L${b.maxX},${b.maxY} L${b.maxX},${b.minY} L${b.minX + tip},${b.minY} Z`
    at = { x: (b.minX + tip + b.maxX) / 2, y }
  } else if (label.rot === 180) {
    d = `M${x},${y} L${b.maxX - tip},${b.maxY} L${b.minX},${b.maxY} L${b.minX},${b.minY} L${b.maxX - tip},${b.minY} Z`
    at = { x: (b.minX + b.maxX - tip) / 2, y }
  } else if (label.rot === 90) {
    d = `M${x},${y} L${b.maxX},${b.minY + tip} L${b.maxX},${b.maxY} L${b.minX},${b.maxY} L${b.minX},${b.minY + tip} Z`
    at = { x, y: (b.minY + tip + b.maxY) / 2 }
  } else {
    d = `M${x},${y} L${b.maxX},${b.maxY - tip} L${b.maxX},${b.minY} L${b.minX},${b.minY} L${b.minX},${b.maxY - tip} Z`
    at = { x, y: (b.minY + b.maxY - tip) / 2 }
  }
  return (
    <g>
      <path d={d} fill={sch.label} stroke={selected ? sch.select : sch.wire} strokeWidth={Math.max(0.012, (selected ? 1.6 : 1) * px)} strokeLinejoin="round" />
      <WorldText
        x={at.x}
        y={at.y}
        text={label.name}
        size={SCH_TEXT}
        extent={{ x: 0, y: 0 }}
        vertical={label.rot === 90 || label.rot === 270}
        fill={sch.labelInk}
        weight={600}
        mono
      />
      <circle cx={x} cy={y} r={0.022} fill={sch.wire} />
    </g>
  )
}

function SchematicHint({ mode, tool, placing, editing, labelKind }: { mode: Mode; tool: SchTool; placing: boolean; editing: Editing | null; labelKind: LabelChoice }) {
  let items: [string, string][] | null = null
  if (editing?.kind === "text") items = [["Enter", "done"], ["Shift+Enter", "new line"], ["Esc", "cancel"]]
  else if (editing) items = [["Enter", "rename"], ["Esc", "cancel"]]
  else if (placing) items = [["Click", "place"], ["R / ⇧R", "rotate"], ["X / Y", "mirror"], ["Shift", "place several"], ["Esc", "cancel"]]
  else if (mode.kind === "wire") items = [["Click", "add a corner"], ["Pin", "finish"], ["/", "flip bend"], ["Backspace", "undo corner"], ["Esc", "done"]]
  else if (mode.kind === "entry") items = [["Drag", "along the edges and round the corners"], ["Esc", "cancel"]]
  else if (mode.kind === "line") items = [["Click", "add a corner"], ["Shift", "45°"], ["First corner", "close"], ["Double-click", "finish"], ["Backspace", "undo corner"]]
  else if (mode.kind === "box") items = mode.shape === "block" ? [["Release", "frame the parts inside"], ["Esc", "cancel"]] : [["Release", "finish"], ["Shift", "square"], ["Alt", "off the grid"]]
  else if (tool === "wire") items = [["Click", "start a wire at a pin or grid point"]]
  else if (tool === "label") items = [["Click", `attach a ${LABEL_WORDS[labelKind]} to a pin or wire end`], ["Tab", "net label, global label or port"]]
  else if (tool === "entry") items = [["Click", "the edge of a sheet symbol to add an entry"], ["Enter", "add it, with its port inside"]]
  else if (tool === "block") items = [["Drag", "around parts to frame them as a block"]]
  else if (tool === "text") items = [["Click", "place a text"], ["Click a text", "edit it"]]
  else if (tool === "line") items = [["Click", "start a line"], ["Drag", "draw one segment"], ["Shift", "45°"]]
  else if (tool === "bus") items = [["Click", "start a bus"], ["Drag", "draw one segment"], ["Shift", "45°"], ["Then", "put a label like D[0..7] on it"]]
  else if (tool === "busentry") items = [["Click", "put a bus entry where a wire meets the bus"], ["Shift", "slant it the other way"]]
  else if (tool === "rect") items = [["Drag", "draw a rectangle"], ["Shift", "square"], ["Shift on release", "draw another"]]
  else if (tool === "sheet") items = [["Drag", "draw a sheet"], ["Double-click it", "open the sheet"]]
  if (!items) return null
  return <CanvasHint items={items} />
}

/** The hint line at the canvas's foot. `wrap`: a sentence (what a tool did, which may run long) wraps within a narrow box, clear of the readouts in the corners. */
export function CanvasHint({ items, dark = false, wrap = false }: { items: [string, string][]; dark?: boolean; wrap?: boolean }) {
  return (
    <div
      className={`pointer-events-none absolute bottom-3 ${AT_MIDDLE} flex -translate-x-1/2 items-center gap-3 rounded-[8px] px-3 py-1.5 text-[12px] shadow-float ${wrap ? "w-max max-w-[400px]" : ""} ${
        dark ? "bg-[#2c2140] text-silk" : "bg-surface text-ink-2"
      }`}
    >
      {items.map(([k, label]) => (
        <span key={k + label} className={`flex gap-1.5 ${wrap ? "items-baseline" : "items-center whitespace-nowrap"}`}>
          <kbd className={`mono shrink-0 rounded-[4px] px-1.5 text-[11px] ${dark ? "bg-white/10 text-silk" : "bg-chrome text-ink"}`}>{k}</kbd>
          {label}
        </span>
      ))}
    </div>
  )
}
