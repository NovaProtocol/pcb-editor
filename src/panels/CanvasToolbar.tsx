import { Ban, BetweenHorizontalStart, BoxSelect, BroomSparkles, ChevronDown, ChevronLeft, ChevronRight, Network, Circle, CircleDot, Eye, Grid3x3, Hexagon, ImagePlus, Layers, LoaderCircle, MousePointer2, PaintBucket, Pentagon, PenLine, Pill, Route, Ruler, Scissors, Slash, Spline, Square, SquareDashed, Tag, Trash2, Type, Wand2, Waypoints } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { imageFacts } from "../lib/imageFacts"
import { addImage } from "../model/boardObjects"
import { putImageFile } from "../store/imageFiles"
import { DIMENSION_KINDS, DIMENSION_NAMES, DIMENSION_TOOL_KEY } from "../editor/pcb/boardObjectEditing"
import { decouplingSummary } from "../model/decoupling"
import { autoPlacePcb, repackCopper, repackPcb, unplacedParts } from "../model/ops"
import { worldShapes } from "../model/shapeItems"
import { worldTexts } from "../model/texts"
import { planeLayers } from "../model/planes"
import type { CopperLayer } from "../model/types"
import { getConnectivity } from "../store/analysis"
import { heldNote, useBoardLease, withBoard } from "../store/boardLease"
import { projectApi, useProjectStore } from "../store/projectStore"
import { uiApi, useUi, type LabelChoice, type LayerVisibility, type PcbTool, type SchTool, type ViaChoice } from "../store/uiStore"
import type { OtherLayers, PourLook } from "../store/settings"
import { AUTOROUTE_LIMIT_MS, routeBoard, stopRoute, type RouteProgressNote } from "../editor/pcb/routeAction"
import { flipBoardView } from "../editor/pcb/pcbActions"
import { useAt } from "../model/sheets"
import { shownPath } from "../store/sheetScope"
import { copperLayers, layerLabel, layerType } from "../model/stack"
import { copperColor } from "../editor/theme"
import { onTidy, onTidyBusy, startTidy } from "../editor/schematic/tidyAction"
import { PCB } from "../editor/theme"
import { shapeLayerColor } from "../editor/pcb/ShapeGraphics"
import { defaultDrawWidth, EDGE_CUTS_LAYER, DRAW_TOOL_KEYS, DRAW_TOOL_NAMES, drawLayerChoices, usedShapeLayers, type DrawTool } from "../editor/pcb/shapeEditing"
import { TEXT_TOOL_KEY } from "../editor/pcb/textEditing"
import { KEEPOUT_TOOL_KEY, PLACEMENT_TOOL_KEY, ZONE_TOOL_KEY } from "../editor/pcb/zoneEditing"
import { isWholeBoardPour } from "../model/zones"
import { IconButton, Segmented, useDismiss } from "../ui/controls"
import { Select } from "../ui/select"
import { ToolGroup, type ToolChoice } from "../ui/ToolGroup"
import { Tooltip } from "../ui/Tooltip"
import { CleanupButton } from "./CleanupButton"
import { groundNetName, pourGroundEverywhere, removeWholeBoardPours, startSplitPlane, stitchNet } from "./copperActions"
import { CopperLayerList } from "./CopperLayerList"
import { zoneWords } from "./cutoutActions"
import { TuneOptions } from "./TuneOptions"
import { AT_LEFT, AT_RIGHT } from "../ui/canvasInset"
import { ROUTE_MODE_HINT, ROUTE_MODE_LABEL, ROUTE_MODES, type RouteMode } from "../model/shove/modes"

const shell = "pointer-events-auto flex items-center gap-0.5 rounded-[10px] border border-line bg-surface/95 p-1 shadow-float backdrop-blur"

/** A dropdown on a tool's bar: shorter than the Inspector's, on the bar's own colour, as wide as its longest choice (`fit`). */
const BAR_SELECT = "h-7 bg-surface pl-2 pr-1 hover:bg-hover"

/** The layers a drawing, a text or a dimension goes on, as a dropdown's choices. */
const drawLayerOptions = () => drawLayerChoices().map((l) => ({ value: l.name, label: l.label }))

const VIA_CHOICES = [
  { value: "through", label: "Through" },
  { value: "blind", label: "Blind or buried" },
  { value: "micro", label: "Micro" },
]

/** Under a toolbar while another tab holds the board lease: who, and what they are doing. The whole-board buttons are off meanwhile. */
function BoardHeldNote({ note }: { note: string | null }) {
  if (!note) return null
  return (
    <div role="status" data-board-held className="pointer-events-auto rounded-[8px] border border-line bg-surface/95 px-2.5 py-1 text-[12px] text-ink-2 shadow-float">
      {note}
    </div>
  )
}

// The schematic's less used tools, a menu each: buses, sheets and shapes are drawn far less often than wires and labels.
const SCH_BUS_TOOLS: ToolChoice<SchTool>[] = [
  { value: "bus", label: "Bus", shortcut: "U", hint: "A line that carries several nets: name it with a label like D[0..7] or {A B}", icon: <Waypoints size={16} /> },
  { value: "busentry", label: "Bus entry", shortcut: "/", hint: "The short diagonal where a wire leaves a bus; the wire's label names the member it is", icon: <Slash size={16} /> },
]
const SCH_FRAME_TOOLS: ToolChoice<SchTool>[] = [
  { value: "block", label: "Block", shortcut: "B", hint: "Drag around parts to frame them as a named block", icon: <SquareDashed size={16} /> },
  { value: "sheet", label: "Sheet", hint: "Drag out a sheet: a rectangle that stands for another page of the schematic, opened by double-clicking it", icon: <Network size={16} /> },
  { value: "entry", label: "Sheet entry", hint: "Click the edge of a sheet symbol to add an entry, with its port inside the sheet", icon: <BetweenHorizontalStart size={16} /> },
]
const SCH_DRAW_TOOLS: ToolChoice<SchTool>[] = [
  { value: "line", label: "Line", shortcut: "⇧P", hint: "Lines, arrows and polygons; click back on the first corner to close one", icon: <PenLine size={16} /> },
  { value: "rect", label: "Rectangle", shortcut: "⇧R", icon: <Square size={16} /> },
]

export function SchematicToolbar() {
  const tool = useUi((s) => s.schTool)
  const setTool = useUi((s) => s.setSchTool)
  const viewer = useProjectStore((s) => s.role === "viewer")
  const oneBlock = useUi((s) => s.selection.filter((id) => id.startsWith("b:")).length === 1)
  const [status, setStatus] = useState<string | null>(null)
  const [tidying, setTidying] = useState(false)
  const held = useBoardLease(heldNote)

  // Tidy says what it did, whether from here or from the T key, and that it is working meanwhile.
  useEffect(() => onTidy((r) => setStatus(r.problems.length ? `${r.message} ${r.problems[0]}` : r.message)), [])
  useEffect(
    () =>
      onTidyBusy((b) => {
        setTidying(b)
        if (b) setStatus("Tidying...")
      }),
    [],
  )
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(null), 4500)
    return () => clearTimeout(timer)
  }, [status])

  return (
    <div className={`pointer-events-none absolute ${AT_LEFT} top-3 z-10 flex flex-col items-start gap-2`}>
      <div className={shell}>
        <IconButton label="Select" shortcut="V" active={tool === "select"} onClick={() => setTool("select")}>
          <MousePointer2 size={16} />
        </IconButton>
        <IconButton label="Wire" shortcut="W" data-tip="wire" disabled={viewer} active={tool === "wire"} onClick={() => setTool("wire")}>
          <Spline size={16} />
        </IconButton>
        <IconButton label="Label" shortcut="L" hint="A net label, a global label or a port: Tab switches" disabled={viewer} active={tool === "label"} onClick={() => setTool("label")}>
          <Tag size={16} />
        </IconButton>
        <ToolGroup label="Bus tools" active={tool} onPick={setTool} disabled={viewer} tools={SCH_BUS_TOOLS} />
        <span className="mx-1 h-5 w-px bg-line" />
        <ToolGroup label="Block and sheet tools" active={tool} onPick={setTool} disabled={viewer} tools={SCH_FRAME_TOOLS} />
        <span className="mx-1 h-5 w-px bg-line" />
        <IconButton label="Text" shortcut="⇧T" disabled={viewer} hint="Titles, notes and callouts" active={tool === "text"} onClick={() => setTool("text")}>
          <Type size={16} />
        </IconButton>
        <ToolGroup label="Drawing tools" active={tool} onPick={setTool} disabled={viewer} tools={SCH_DRAW_TOOLS} />
        <span className="mx-1 h-5 w-px bg-line" />
        <IconButton label={oneBlock ? "Tidy this block" : "Tidy the schematic"} shortcut="T" hint={held ?? undefined} disabled={tidying || viewer || !!held} onClick={() => startTidy()}>
          {tidying ? <LoaderCircle size={16} className="animate-spin" /> : <BroomSparkles size={16} />}
        </IconButton>
        <CleanupButton />
      </div>
      {tool === "label" && !viewer && <LabelOptions />}
      <BoardHeldNote note={held} />
      {status && (
        <div role="status" className="pointer-events-auto rounded-[8px] border border-line bg-surface/95 px-2.5 py-1 text-[12px] text-ink-2 shadow-float">
          {status}
        </div>
      )}
    </div>
  )
}

/** What the label tool places: a net label, a global label or a port, which Main can't have (it has no sheet above). Tab cycles them. */
function LabelOptions() {
  const chosen = useUi((s) => s.labelKind)
  const setKind = useUi((s) => s.setLabelKind)
  const sheet = useUi((s) => s.sheet)
  const project = useProjectStore((s) => s.project)
  const onRoot = !project || useAt(project, shownPath(project, sheet)).parent === null
  const value: LabelChoice = chosen === "port" && onRoot ? "net" : chosen
  return (
    <div className={`${shell} gap-1.5 px-2`}>
      <span className="text-[12px] text-ink-2">Place a</span>
      <Segmented
        size="sm"
        value={value}
        onChange={setKind}
        options={[
          { value: "net", label: "Net label", title: "Joins the labels of its name on this sheet", shortcut: "Tab" },
          { value: "global", label: "Global label", title: "Joins the global labels of its name on every sheet", shortcut: "Tab" },
          { value: "port", label: "Port", title: onRoot ? "Main has no sheet above it: a port joins the entry of its name on the sheet symbol above" : "Joins the entry of its name on the sheet symbol above; the entry is added too", disabled: onRoot },
        ]}
      />
    </div>
  )
}

/** A switch of the Layers menu: what it shows, and its swatch (a via's is its ring and its drill). */
interface LayerSwitch {
  key: keyof LayerVisibility
  label: string
  color?: string
  hole?: string
  edge?: string
  title?: string
}

/** The Layers menu's switches, in groups a line divides: what is drawn on the board, its vias by kind, and the marks over it. */
const LAYER_GROUPS: LayerSwitch[][] = [
  [
    { key: "silk", label: "Silkscreen", color: PCB.silk },
    { key: "courtyard", label: "Courtyards", color: PCB.courtyard },
    { key: "board", label: "Board edge", color: PCB.edge },
  ],
  [
    { key: "vias", label: "Routing vias", color: PCB.via, hole: PCB.hole, title: "Vias that carry a connection: a track or a pad touches them" },
    { key: "stitchingVias", label: "Stitching vias", color: PCB.stitchVia, hole: PCB.stitchViaHole, edge: PCB.stitchViaEdge, title: "Vias that only tie pours together" },
  ],
  [
    { key: "ratsnest", label: "Ratsnest" },
    { key: "labels", label: "Pin and net labels" },
  ],
]

/** The ways the other copper layers are drawn, as the toolbar and the Layers menu name them. */
const OTHER_LAYER_CHOICES: { value: OtherLayers; label: string; title: string }[] = [
  { value: "show", label: "Show", title: "Every shown layer in its colour, the active one in front" },
  { value: "dim", label: "Dim", title: "The active layer in colour, the others faded to grey behind it" },
  { value: "hide", label: "Hide", title: "The active layer alone, with the pads and vias through it" },
]
/** The sides the board is seen from (⇧F): from above, or from below, mirrored (`flipBoardView`). */
const SIDE_CHOICES: { value: "top" | "bottom"; label: string; title: string; hint: string }[] = [
  { value: "top", label: "Top", title: "View from the top", hint: "The board as it is drawn and exported" },
  { value: "bottom", label: "Bottom", title: "View from the bottom", hint: "Mirrored left to right, the bottom side in front; text still reads, coordinates stay the board's" },
]
const POUR_CHOICES: { value: PourLook; label: string; title: string }[] = [
  { value: "filled", label: "Filled", title: "Pours filled with their copper" },
  { value: "outline", label: "Outline", title: "The edge of each pour's copper alone, so what lies under it shows" },
  { value: "hidden", label: "Off", title: "Pours not drawn (they are still checked and exported)" },
]

/** A row of the Copper menu: what it does, with a tooltip saying how. */
function CopperItem({ icon, label, hint, danger, disabled, onClick, children }: { icon: ReactNode; label: string; hint: string; danger?: boolean; disabled?: boolean; onClick: () => void; children?: ReactNode }) {
  return (
    <Tooltip label={label} hint={hint}>
      <button
        type="button"
        role="menuitem"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        className={`flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13px] disabled:opacity-45 ${danger ? "text-danger enabled:hover:bg-danger-soft" : "text-ink enabled:hover:bg-chrome"}`}
      >
        <span className={danger ? "" : "text-ink-2"}>{icon}</span>
        <span className="flex-1 whitespace-nowrap">{label}</span>
        {children}
      </button>
    </Tooltip>
  )
}

/**
 * The paint bucket: a split button for the board's copper. With no whole-board pour its button pours ground on every layer it belongs on
 * (`pourGroundEverywhere`); with pours it opens the menu, as the chevron always does: ground everywhere, a plane added or split, ground stitched
 * again, how pours are drawn, and every whole-board pour taken off (polygon zones and keepouts stay).
 */
function CopperMenu({ viewer, onStatus }: { viewer: boolean; onStatus: (text: string) => void }) {
  const [open, setOpen] = useState(false)
  // The Split a plane steps: which plane, then which net.
  const [split, setSplit] = useState<{ layer: CopperLayer | null } | null>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const close = () => {
    setOpen(false)
    setSplit(null)
  }
  useDismiss(wrapper, open, close)
  const project = useProjectStore((s) => s.project)
  const pourLook = useUi((s) => s.settings.pours)
  const updateSettings = useUi((s) => s.updateSettings)
  const hasPours = !!project?.zones.some(isWholeBoardPour)
  const ground = project ? groundNetName(project) : null
  const planes = useMemo(() => {
    if (!project) return []
    const ps = planeLayers(project)
    return copperLayers(project.board).filter((l) => ps.has(l) || layerType(project.board, l) === "power")
  }, [project])
  const nets = project ? getConnectivity(project).nets.filter((n) => n.pins.length > 0 && !n.name.startsWith("Net-")).map((n) => n.name) : []
  const run = (fn: () => string) => {
    close()
    onStatus(fn())
  }
  const half = hasPours ? "text-on-active" : "text-ink-2 hover:bg-chrome-2 hover:text-ink"
  const mainLabel = hasPours ? "Pours and planes" : "Pour ground"
  const mainHint = hasPours ? "Pours, planes and stitching" : ground ? `Fills every layer ${ground} belongs on and stitches them with vias` : "Add a GND net in the schematic first"
  return (
    <div ref={wrapper} className={`relative flex rounded-[var(--radius-ctl)] ${hasPours ? "bg-active" : ""}`}>
      <Tooltip label={mainLabel} hint={mainHint}>
        <button
          type="button"
          aria-label={mainLabel}
          aria-pressed={hasPours}
          disabled={viewer}
          onClick={() => (hasPours ? setOpen(!open) : onStatus(pourGroundEverywhere()))}
          className={`inline-flex h-8 w-8 items-center justify-center rounded-l-[var(--radius-ctl)] transition-colors disabled:opacity-35 ${half}`}
        >
          <PaintBucket size={16} />
        </button>
      </Tooltip>
      <Tooltip label="Copper">
        <button
          type="button"
          aria-label="Copper"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={viewer}
          onClick={() => (open ? close() : setOpen(true))}
          className={`inline-flex h-8 w-4 items-center justify-center rounded-r-[var(--radius-ctl)] transition-colors disabled:opacity-35 ${open && !hasPours ? "bg-chrome-2 text-ink" : half}`}
        >
          <ChevronDown size={12} strokeWidth={2.25} />
        </button>
      </Tooltip>
      {open && project && (
        <div role="menu" aria-label="Copper" className="absolute left-0 top-10 z-30 w-max min-w-[230px] max-w-[calc(100vw-24px)] origin-top-left animate-pop-in rounded-[10px] border border-line bg-surface p-1 shadow-menu">
          {split ? (
            <>
              <button type="button" className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2.5 text-left text-[12px] font-medium text-ink-2 hover:bg-chrome hover:text-ink" onClick={() => setSplit(split.layer ? { layer: null } : null)}>
                <ChevronLeft size={14} />
                {split.layer ? `Split ${layerLabel(project.board, split.layer)} with` : "Split which plane?"}
              </button>
              <div className="mx-1 my-1 h-px bg-line" />
              {!split.layer ? (
                planes.length ? (
                  planes.map((l) => (
                    <button key={l} type="button" role="menuitem" className="flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13px] text-ink hover:bg-chrome" onClick={() => setSplit({ layer: l })}>
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: copperColor(l) }} aria-hidden />
                      <span className="flex-1 whitespace-nowrap">{layerLabel(project.board, l)}</span>
                      <ChevronRight size={14} className="text-ink-3" />
                    </button>
                  ))
                ) : (
                  <p className="max-w-[230px] px-2.5 py-1.5 text-[12px] text-ink-2">The board has no plane yet. Add one from a plane template in the Inspector.</p>
                )
              ) : (
                <div className="max-h-[50vh] overflow-y-auto">
                  {nets.map((n) => (
                    <button
                      key={n}
                      type="button"
                      role="menuitem"
                      className="mono flex h-8 w-full items-center rounded-[7px] px-2.5 text-left text-[12.5px] text-ink hover:bg-chrome"
                      onClick={() => {
                        // The bar under the toolbar (`SplitOptions`) says what to do next.
                        const layer = split.layer!
                        close()
                        startSplitPlane(layer, n)
                      }}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <CopperItem icon={<PaintBucket size={16} />} label="Pour ground on all layers" hint={ground ? `${ground} on top, bottom and every plane that isn't another net's, stitched with vias` : "Add a GND net in the schematic first"} disabled={!ground} onClick={() => run(pourGroundEverywhere)} />
              <CopperItem
                icon={<Layers size={16} />}
                label="Add a plane…"
                hint="Opens pours and planes in the Inspector: pour a net on a layer, or pick a plane template"
                onClick={() => {
                  close()
                  uiApi().openProjectPage("copper", "pours")
                }}
              />
              <CopperItem icon={<Scissors size={16} />} label="Split a plane…" hint="Draw an area of another net over a plane, such as a second supply" onClick={() => setSplit({ layer: null })}>
                <ChevronRight size={14} className="text-ink-3" />
              </CopperItem>
              <CopperItem icon={<Grid3x3 size={16} />} label="Stitch ground vias" hint={ground ? `Ties the ${ground} pours together with a grid of vias, replacing the old ones` : "Add a GND net in the schematic first"} disabled={!ground} onClick={() => run(() => stitchNet(ground!))} />
              <div className="mx-1 my-1 h-px bg-line" />
              <div className="flex items-center justify-between gap-3 px-2.5 py-1">
                <span className="text-[12.5px] text-ink-2">Pours</span>
                <Segmented size="sm" value={pourLook} onChange={(v) => updateSettings({ pours: v })} options={POUR_CHOICES} />
              </div>
              <div className="mx-1 my-1 h-px bg-line" />
              <CopperItem icon={<Trash2 size={16} />} label="Remove whole-board pours" hint="Takes off every whole-board pour and its stitching vias; polygon zones and keepouts stay" danger disabled={!hasPours} onClick={() => run(removeWholeBoardPours)} />
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** While a split plane is armed: which net, on which plane, and a way out. */
function SplitOptions() {
  const draft = useUi((s) => s.zoneDraft)
  const layer = useUi((s) => s.activeLayer)
  const project = useProjectStore((s) => s.project)
  if (!draft || !project) return null
  return (
    <div className={`${shell} gap-1.5 pl-2.5`} role="status">
      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: copperColor(layer) }} aria-hidden />
      <span className="text-[12px] text-ink-2">
        Splitting {layerLabel(project.board, layer)} with <span className="mono text-ink">{draft.net}</span>: click the corners, Enter to finish
      </span>
      <button type="button" className="h-7 rounded-[6px] px-2 text-[12px] font-medium text-ink-2 hover:bg-chrome hover:text-ink" onClick={() => uiApi().setPcbTool("select")}>
        Cancel
      </button>
    </div>
  )
}

/** The bar under the toolbar while the zone tool draws a cutout (#428): which zone it cuts, and a way out. */
function CutoutOptions() {
  const zoneId = useUi((s) => s.cutoutOf)
  const project = useProjectStore((s) => s.project)
  const z = zoneId ? project?.zones.find((x) => x.id === zoneId) : undefined
  if (!z || !project) return null
  return (
    <div className={`${shell} gap-1.5 pl-2.5`} role="status" data-cutout-bar>
      <span className="text-[12px] text-ink-2">Cutting a hole in {zoneWords(project, z)}: click the corners, Enter to finish</span>
      <button type="button" className="h-7 rounded-[6px] px-2 text-[12px] font-medium text-ink-2 hover:bg-chrome hover:text-ink" onClick={() => uiApi().setPcbTool("select")}>
        Cancel
      </button>
    </div>
  )
}

/** Place the parts that aren't on the board yet, as `layout_pcb` does, leaving the placed ones where they are. */
function placeUnplaced(): string {
  const before = projectApi().project!
  const next = autoPlacePcb(before)
  if (next === before) return "Every part is on the board"
  projectApi().commit(() => next)
  const placed = unplacedParts(before).length - unplacedParts(next).length
  return `Placed ${placed} part${placed === 1 ? "" : "s"} on the board`
}

/**
 * Parts on the schematic and not on the board, which the PCB view doesn't draw: opening it places only those this tab added,
 * since someone else's (a collaborator's, or an assistant's over MCP placing them a call at a time) may be on their way. A
 * viewer is told, and can't place them.
 */
function UnplacedNote({ refs, viewer, held, onPlace }: { refs: string[]; viewer: boolean; held: string | null; onPlace: () => void }) {
  if (!refs.length) return null
  const shown = refs.length > 4 ? `${refs.slice(0, 3).join(", ")} and ${refs.length - 3} more` : refs.length > 1 ? `${refs.slice(0, -1).join(", ")} and ${refs[refs.length - 1]}` : refs[0]
  return (
    <div role="status" data-unplaced className="pointer-events-auto flex items-center gap-2 rounded-[8px] border border-line bg-surface/95 py-1 pl-2.5 pr-1 text-[12px] text-ink-2 shadow-float">
      <span>
        {shown} {refs.length === 1 ? "isn't" : "aren't"} on the board yet
      </span>
      {!viewer && (
        <button
          className="rounded-[6px] px-2 py-0.5 font-medium text-ink hover:bg-chrome disabled:opacity-45"
          title={held ?? "Places them beside the parts they connect to, as Layout does; the parts on the board stay where they are"}
          disabled={!!held}
          onClick={onPlace}
        >
          {refs.length === 1 ? "Place it" : "Place them"}
        </button>
      )}
    </div>
  )
}

/**
 * Re-pack the parts, decoupling capacitors beside their chips. What Sakura locked (parts, copper and the parts it reaches) stays, as for its own
 * relayout, and nothing here says so: locks are Sakura's, never shown to the user.
 */
function repack(): string {
  const before = projectApi().project!
  const next = repackPcb(before)
  if (next === before) return "No part to re-pack"
  projectApi().commit(() => next)
  const old = new Map(before.components.map((c) => [c.id, c.pcb]))
  const caps = decouplingSummary(next, new Set(next.components.filter((c) => c.pcb !== old.get(c.id)).map((c) => c.id)))
  const copper = repackCopper(before, next)
  return [
    copper.traces || copper.vias ? "Re-packed the board and cleared its traces" : "Re-packed the board",
    copper.stitchedBefore || copper.stitchedAfter ? `stitching vias redone (${copper.stitchedBefore} before, ${copper.stitchedAfter} now)` : "",
    caps.total ? `${caps.near} of ${caps.total} decoupling capacitors beside their pins` : "",
  ]
    .filter(Boolean)
    .join("; ")
}

const DRAW_ICONS: Record<DrawTool, typeof Slash> = { line: Slash, arc: Spline, circle: Circle, rect: Square, polygon: Pentagon }
const DRAW_ORDER: DrawTool[] = ["line", "arc", "circle", "rect", "polygon"]

// The board's tools by what they make, a menu each: areas (copper, keepouts, placement), shapes (a slot is a shape cut through the board), and notes on it.
const PCB_ZONE_TOOLS: ToolChoice<PcbTool>[] = [
  { value: "zone", label: "Draw a copper zone", shortcut: ZONE_TOOL_KEY, hint: "Click the corners of a polygon on the layer shown, Enter to finish: copper poured there, in its own net, with its own settings", icon: <Hexagon size={16} /> },
  { value: "keepout", label: "Draw a keepout", shortcut: KEEPOUT_TOOL_KEY, hint: "Click the corners of an area that keeps tracks, vias and pours out; the Inspector says what it keeps out", icon: <Ban size={16} /> },
  { value: "placement", label: "Draw a placement area", shortcut: PLACEMENT_TOOL_KEY, hint: "Click the corners of an area where the parts of a sheet, a class or a group have to sit; the Inspector says whose", icon: <BoxSelect size={16} /> },
]
const PCB_DRAW_TOOLS: ToolChoice<PcbTool>[] = [
  ...DRAW_ORDER.map((t) => {
    const Icon = DRAW_ICONS[t]
    return { value: t, label: DRAW_TOOL_NAMES[t], shortcut: DRAW_TOOL_KEYS[t], icon: <Icon size={16} /> }
  }),
  { value: "slot", label: "Cut a slot", shortcut: "O", hint: "Click the two ends of a slot cut through the board; it is a cutout in the outline and goes in the drill file", icon: <Pill size={16} /> },
]
const PCB_NOTE_TOOLS: ToolChoice<PcbTool>[] = [
  { value: "text", label: "Add text", shortcut: TEXT_TOOL_KEY, icon: <Type size={16} /> },
  { value: "dimension", label: "Add dimension", shortcut: DIMENSION_TOOL_KEY, icon: <Ruler size={16} /> },
]

/** Which layer the drawing tools draw on, and how wide a stroke. */
function DrawOptions() {
  const layer = useUi((s) => s.drawLayer)
  const setLayer = useUi((s) => s.setDrawLayer)
  const width = useUi((s) => s.drawWidth)
  const setWidth = useUi((s) => s.setDrawWidth)
  const shown = width ?? defaultDrawWidth(layer)
  return (
    <div className={`${shell} gap-1.5 px-2`}>
      <span className="text-[12px] text-ink-2">Draw on</span>
      <Select fit aria-label="Drawing layer" value={layer} options={drawLayerOptions()} onValueChange={setLayer} className={`max-w-[150px] text-[12px] ${BAR_SELECT}`} />
      <span className="h-2.5 w-2.5 rounded-full" style={{ background: shapeLayerColor(layer) }} aria-hidden />
      {layer === EDGE_CUTS_LAYER ? (
        <span className="max-w-[260px] text-[12px] text-ink-3">A closed shape inside the board is a cutout; one reaching outside a rectangle board replaces it</span>
      ) : null}
      <span className="text-[12px] text-ink-2">Width</span>
      <input
        type="number"
        aria-label="Stroke width in millimetres"
        min={0}
        step={0.05}
        value={shown}
        onChange={(e) => {
          const v = Number(e.target.value)
          setWidth(Number.isFinite(v) && v >= 0 ? v : null)
        }}
        className="mono h-7 w-16 rounded-[6px] border border-line bg-surface px-1.5 text-[12px] text-ink outline-none focus:border-select"
      />
      <span className="text-[12px] text-ink-3">mm</span>
    </div>
  )
}

/** How wide the slot tool cuts. */
function SlotOptions() {
  const width = useUi((s) => s.slotWidth)
  const setWidth = useUi((s) => s.setSlotWidth)
  return (
    <div className={`${shell} gap-1.5 px-2`}>
      <span className="text-[12px] text-ink-2">Slot width</span>
      <input
        type="number"
        aria-label="Slot width in millimetres"
        min={0.2}
        step={0.1}
        value={width}
        onChange={(e) => {
          const v = Number(e.target.value)
          if (Number.isFinite(v) && v > 0) setWidth(v)
        }}
        className="mono h-7 w-16 rounded-[6px] border border-line bg-surface px-1.5 text-[12px] text-ink outline-none focus:border-select"
      />
      <span className="text-[12px] text-ink-3">mm. Click both ends of the slot.</span>
    </div>
  )
}

/** Which layer the text tool puts a new text on. */
function TextOptions() {
  const layer = useUi((s) => s.drawLayer)
  const setLayer = useUi((s) => s.setDrawLayer)
  return (
    <div className={`${shell} gap-1.5 px-2`}>
      <span className="text-[12px] text-ink-2">Text on</span>
      <Select fit aria-label="Text layer" value={layer} options={drawLayerOptions()} onValueChange={setLayer} className={`max-w-[150px] text-[12px] ${BAR_SELECT}`} />
      <span className="h-2.5 w-2.5 rounded-full" style={{ background: shapeLayerColor(layer) }} aria-hidden />
      <span className="text-[12px] text-ink-3">Click the board to place it</span>
    </div>
  )
}

/** The largest reference image the editor takes (bytes): a picture to trace over, not a scan to keep. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024

/** What the dimension tool puts down, and on which layer. */
function DimensionOptions() {
  const kind = useUi((s) => s.dimensionKind)
  const setKind = useUi((s) => s.setDimensionKind)
  const layer = useUi((s) => s.drawLayer)
  const setLayer = useUi((s) => s.setDrawLayer)
  return (
    <div className={`${shell} gap-1.5 px-2`}>
      <span className="text-[12px] text-ink-2">Dimension</span>
      <Select
        fit
        aria-label="Kind of dimension"
        value={kind}
        options={DIMENSION_KINDS.map((k) => ({ value: k, label: DIMENSION_NAMES[k] }))}
        onValueChange={(v) => setKind(v as (typeof DIMENSION_KINDS)[number])}
        className={`max-w-[130px] text-[12px] ${BAR_SELECT}`}
      />
      <span className="text-[12px] text-ink-2">on</span>
      <Select fit aria-label="Dimension layer" value={layer} options={drawLayerOptions()} onValueChange={setLayer} className={`max-w-[150px] text-[12px] ${BAR_SELECT}`} />
      <span className="h-2.5 w-2.5 rounded-full" style={{ background: shapeLayerColor(layer) }} aria-hidden />
    </div>
  )
}

/** Puts a picture on the board as a reference image: its bytes go to the host's file store, the project holds their id. Resolves to a sentence for the user when it could not. */
export async function addReferenceImage(file: File): Promise<string | null> {
  if (file.size > MAX_IMAGE_BYTES) return `That picture is ${Math.round(file.size / 1024 / 1024)} MB, and a reference image can be up to ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`
  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    return "The picture could not be read."
  }
  const facts = imageFacts(new Uint8Array(bytes))
  if (!facts.format) return "A reference image has to be a PNG or a JPEG."
  let id: string
  try {
    id = await putImageFile(file.name, bytes, projectApi().project?.id)
  } catch (e) {
    return e instanceof Error ? e.message : "The picture could not be kept."
  }
  const format = facts.format
  let made = ""
  projectApi().commit((p) => {
    const res = addImage(p, { x: p.board.x, y: p.board.y, layer: "Dwgs.User", scale: 1, file: id, format, px: facts.px, py: facts.py, ppi: facts.ppi })
    made = res.image.id
    return res.project
  })
  if (made) useUi.getState().select([`i:${made}`])
  return null
}

/**
 * What the board shows, as the toolbar's Layers menu (the eye) and the Layers panel of the right dock list it: the side the board is seen from,
 * how the other copper layers and the pours are drawn, each copper layer (with `pick`, the one worked on chosen there too), the other layers'
 * switches and the drawing layers the board uses. One list, so a layer is shown or hidden the same way from either.
 */
export function LayerViewOptions({ pick = false }: { pick?: boolean }) {
  const layers = useUi((s) => s.layers)
  const toggleLayer = useUi((s) => s.toggleLayer)
  const hiddenShapeLayers = useUi((s) => s.hiddenShapeLayers)
  const toggleShapeLayer = useUi((s) => s.toggleShapeLayer)
  const otherLayers = useUi((s) => s.settings.otherLayers)
  const pourLook = useUi((s) => s.settings.pours)
  const flipped = useUi((s) => s.boardFlipped)
  const updateSettings = useUi((s) => s.updateSettings)
  const project = useProjectStore((s) => s.project)
  const drawingLayers = useMemo(() => (project ? usedShapeLayers(worldShapes(project), worldTexts(project).map((t) => t.layer)) : []), [project])
  return (
    <>
      <div className="space-y-2 px-2 pb-1.5 pt-1">
        <div className="space-y-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-ink-3">View from</div>
          <Segmented size="sm" value={flipped ? "bottom" : "top"} onChange={(v) => flipBoardView(v === "bottom")} options={SIDE_CHOICES.map((c) => ({ ...c, shortcut: "⇧F" }))} />
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-ink-3">Other layers</div>
          <Segmented size="sm" value={otherLayers} onChange={(v) => updateSettings({ otherLayers: v })} options={OTHER_LAYER_CHOICES.map((c) => ({ ...c, shortcut: "⇧S" }))} />
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-medium uppercase tracking-wide text-ink-3">Pours</div>
          <Segmented size="sm" value={pourLook} onChange={(v) => updateSettings({ pours: v })} options={POUR_CHOICES} />
        </div>
      </div>
      <div className="mx-2 my-1 border-t border-line" />
      {project && <CopperLayerList board={project.board} pick={pick} />}
      <div className="mx-2 my-1 border-t border-line" />
      {LAYER_GROUPS.map((group, g) => (
        <div key={g}>
          {g > 0 && <div className="mx-2 my-1 border-t border-line" />}
          {group.map(({ key, label, color, hole, edge, title }) => (
            <label key={key} title={title} className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-[12.5px] hover:bg-chrome">
              <input type="checkbox" checked={layers[key]} onChange={() => toggleLayer(key)} className="accent-select" />
              <span className="min-w-0 flex-1 truncate whitespace-nowrap">{label}</span>
              {color && (
                <span className="flex h-2.5 w-2.5 items-center justify-center rounded-full" style={{ background: color, boxShadow: edge ? `inset 0 0 0 1px ${edge}` : undefined }} aria-hidden>
                  {hole && <span className="h-1 w-1 rounded-full" style={{ background: hole }} />}
                </span>
              )}
            </label>
          ))}
        </div>
      ))}
      {drawingLayers.length > 0 && (
        <div className="mt-1 border-t border-line pt-1">
          <div className="px-2 pb-0.5 pt-1 text-[11px] font-medium uppercase tracking-wide text-ink-3">Drawings</div>
          <div className="max-h-[240px] overflow-y-auto">
            {drawingLayers.map((l) => (
              <label key={l.name} className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1.5 text-[12.5px] hover:bg-chrome">
                <input type="checkbox" checked={!hiddenShapeLayers[l.name]} onChange={() => toggleShapeLayer(l.name)} className="accent-select" />
                <span className="min-w-0 flex-1 truncate whitespace-nowrap" title={l.label}>{l.label}</span>
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: shapeLayerColor(l.name) }} aria-hidden />
              </label>
            ))}
          </div>
        </div>
      )}
    </>
  )
}

export function PcbToolbar() {
  const tool = useUi((s) => s.pcbTool)
  const setTool = useUi((s) => s.setPcbTool)
  const layer = useUi((s) => s.activeLayer)
  const setLayer = useUi((s) => s.setActiveLayer)
  const viaKind = useUi((s) => s.viaKind)
  const setViaKind = useUi((s) => s.setViaKind)
  const viaTo = useUi((s) => s.viaTo)
  const setViaTo = useUi((s) => s.setViaTo)
  const routeMode = useUi((s) => s.settings.routeMode)
  const updateSettings = useUi((s) => s.updateSettings)
  const project = useProjectStore((s) => s.project)
  const [showLayers, setShowLayers] = useState(false)
  const [pickLayer, setPickLayer] = useState(false)
  // Both menus close on Escape or a press outside them, as the app's other menus do.
  const layersMenu = useRef<HTMLDivElement>(null)
  const layerPicker = useRef<HTMLDivElement>(null)
  useDismiss(layersMenu, showLayers, () => setShowLayers(false))
  useDismiss(layerPicker, pickLayer, () => setPickLayer(false))
  const stack = useMemo(() => (project ? copperLayers(project.board) : (["top", "bottom"] as const)), [project])
  const viewer = useProjectStore((s) => s.role === "viewer")
  const [routing, setRouting] = useState(false)
  const held = useBoardLease(heldNote)
  const [status, setStatus] = useState<string | null>(null)
  const imageInput = useRef<HTMLInputElement>(null)

  // A message goes after a while; the count of a routing in progress stays while it runs.
  useEffect(() => {
    if (!status || routing) return
    const timer = setTimeout(() => setStatus(null), 4500)
    return () => clearTimeout(timer)
  }, [status, routing])

  // Re-pack and Autoroute rewrite much of the board: one tab at a time (the board lease). Autoroute runs in a worker, so the page goes
  // on meanwhile: for up to 30 s, less when every connection is routed, counting as it goes, and its button stops it, keeping the best
  // routing so far.
  const runAutoroute = () => {
    setRouting(true)
    setStatus("Routing...")
    const onProgress = ({ routed, remaining }: RouteProgressNote) => setStatus(`Routing: ${routed} of ${routed + remaining} connections`)
    void withBoard("autoroute", () => routeBoard(AUTOROUTE_LIMIT_MS, { onProgress })).then((done) => {
      setRouting(false)
      if (!done.ok) {
        setStatus(done.message)
        return
      }
      const r = done.value
      const nets = (open: string[]) => `${open.slice(0, 3).join(", ")}${open.length > 3 ? "…" : ""}`
      if (r.kind === "stale") setStatus("The board changed while it was being routed, so nothing was changed")
      else if (r.kind === "stopped") setStatus(r.kept ? `Stopped: kept ${r.kept.routed} routed connections; ${r.kept.remaining} still open` : "Routing stopped; nothing was changed")
      else if (r.kind === "failed") setStatus(r.message)
      else if (!r.routed && !r.remaining) setStatus("Nothing left to route")
      else if (r.remaining) setStatus(`Routed ${r.routed} connections; ${r.remaining} left (${nets(r.openNets)}): move parts apart, add a layer, or route them by hand`)
      else setStatus(`Routed ${r.routed} connections with ${r.addedVias} vias`)
    })
  }
  const runRepack = () => {
    void withBoard("repack", repack).then((done) => setStatus(done.ok ? done.value : done.message))
  }
  const unplaced = useMemo(() => (project ? unplacedParts(project).map((c) => c.ref) : []), [project])
  const runPlace = () => {
    void withBoard("layout_pcb", placeUnplaced).then((done) => setStatus(done.ok ? done.value : done.message))
  }

  // Kept between the panels (`AT_RIGHT`): a 4-layer board's layer and via pickers wrap under the tools rather than run under the right panel.
  return (
    <div className={`pointer-events-none absolute ${AT_LEFT} ${AT_RIGHT} top-3 z-10 flex flex-col items-start gap-2`}>
      <div className="flex flex-wrap items-start gap-2">
        <div className={shell}>
          <IconButton label="Select and move" shortcut="S" active={tool === "select"} onClick={() => setTool("select")}>
            <MousePointer2 size={16} />
          </IconButton>
          <IconButton label="Route trace" shortcut="W" disabled={viewer} active={tool === "route"} onClick={() => setTool("route")}>
            <Route size={16} />
          </IconButton>
          <IconButton label="Place via" shortcut="V" disabled={viewer} active={tool === "via"} onClick={() => setTool("via")}>
            <CircleDot size={16} />
          </IconButton>
          <ToolGroup label="Zone tools" active={tool} onPick={setTool} disabled={viewer} tools={PCB_ZONE_TOOLS} />
          <span className="mx-1 h-5 w-px bg-line" />
          <ToolGroup label="Drawing tools" active={tool} onPick={setTool} disabled={viewer} tools={PCB_DRAW_TOOLS} />
          <ToolGroup
            label="Text and dimension tools"
            active={tool}
            onPick={setTool}
            disabled={viewer}
            tools={PCB_NOTE_TOOLS}
            actions={[{ label: "Add reference image", icon: <ImagePlus size={16} />, onClick: () => imageInput.current?.click() }]}
          />
          <input
            ref={imageInput}
            type="file"
            accept="image/png,image/jpeg"
            aria-label="Reference image file"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ""
              if (file) void addReferenceImage(file).then((problem) => problem && setStatus(problem))
            }}
          />
          <span className="mx-1 h-5 w-px bg-line" />
          <IconButton label="Re-pack parts" hint={held ?? "Lines up the parts, decoupling capacitors beside their chips; clears the traces and stitches pours again"} disabled={viewer || !!held} onClick={runRepack}>
            <Wand2 size={16} />
          </IconButton>
          <IconButton
            label={routing ? "Stop routing" : "Autoroute"}
            hint={held ?? (routing ? "Stops, keeping what is routed so far" : "Draws traces for the connections that are still open, for up to 30 s")}
            disabled={viewer || !!held}
            onClick={() => (routing ? stopRoute() : runAutoroute())}
          >
            {routing ? <LoaderCircle size={16} className="animate-spin" /> : <Waypoints size={16} />}
          </IconButton>
          <CopperMenu viewer={viewer} onStatus={setStatus} />
        </div>
        <div className={`${shell} gap-1.5 pl-2`}>
          <span className="text-[12px] text-ink-2">Layer</span>
          {stack.length <= 4 ? (
            <Segmented
              size="sm"
              value={layer}
              onChange={setLayer}
              options={stack.map((l) => ({
                value: l,
                label: (
                  <span className="flex items-center gap-1.5 whitespace-nowrap">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: copperColor(l) }} />
                    {project ? layerLabel(project.board, l) : l}
                  </span>
                ),
                title: `${project ? layerLabel(project.board, l) : l} copper`,
                shortcut: "L",
              }))}
            />
          ) : (
            <div ref={layerPicker} className="relative">
              <button
                type="button"
                aria-label="Copper layer"
                aria-expanded={pickLayer}
                title="The copper layer tracks and zones are drawn on (L cycles)"
                onClick={() => setPickLayer(!pickLayer)}
                className="flex h-7 max-w-[160px] items-center gap-1.5 whitespace-nowrap rounded-[6px] border border-line bg-surface px-2 text-[12.5px]"
              >
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: copperColor(layer) }} aria-hidden />
                <span className="min-w-0 truncate">{project ? layerLabel(project.board, layer) : layer}</span>
              </button>
              {pickLayer && project && (
                <div className="absolute left-0 top-9 z-10 w-[220px] max-w-[calc(100vw-24px)] overflow-hidden rounded-[10px] border border-line bg-surface p-1.5 shadow-menu">
                  <CopperLayerList board={project.board} pick onPicked={() => setPickLayer(false)} />
                </div>
              )}
            </div>
          )}
          {stack.length > 2 && (
            <label className="flex items-center gap-1 text-[12px] text-ink-2" title="What V puts down while routing, and the via tool: a via through the board, a blind or buried one between two layers (told by which), or a micro via">
              Via
              <Select fit aria-label="Via type" value={viaKind} options={VIA_CHOICES} onValueChange={(v) => setViaKind(v as ViaChoice)} className={`${BAR_SELECT} text-[12.5px]`} />
              {viaKind !== "through" && (
                <Select
                  fit
                  aria-label="Via goes to"
                  title="The layer the via leads to from the layer being routed on"
                  value={viaTo ?? ""}
                  options={[{ value: "", label: "next layer" }, ...stack.filter((l) => l !== layer).map((l) => ({ value: l, label: `to ${project ? layerLabel(project.board, l) : l}` }))]}
                  onValueChange={(v) => setViaTo((v || null) as typeof layer | null)}
                  className={`${BAR_SELECT} text-[12.5px]`}
                />
              )}
            </label>
          )}
          {tool === "route" && !viewer && (
            <label className="flex items-center gap-1 text-[12px] text-ink-2" title={`What a track drawn or dragged does to other copper in its way. ${ROUTE_MODE_HINT[routeMode]}`}>
              Routing
              <Select
                fit
                aria-label="Routing mode"
                value={routeMode}
                options={ROUTE_MODES.map((m) => ({ value: m, label: ROUTE_MODE_LABEL[m] }))}
                onValueChange={(v) => updateSettings({ routeMode: v as RouteMode })}
                className={`${BAR_SELECT} text-[12.5px]`}
              />
            </label>
          )}
          <div ref={layersMenu} className="relative">
            <IconButton label="Layers" hint="Choose which layers are drawn" active={showLayers} aria-expanded={showLayers} onClick={() => setShowLayers(!showLayers)}>
              <Eye size={16} />
            </IconButton>
            {showLayers && (
              <div className="absolute right-0 top-10 max-h-[70vh] w-[236px] max-w-[calc(100vw-24px)] overflow-y-auto overflow-x-hidden rounded-[10px] border border-line bg-surface p-1.5 shadow-menu">
                <LayerViewOptions />
              </div>
            )}
          </div>
        </div>
        {DRAW_ORDER.includes(tool as DrawTool) && <DrawOptions />}
        {tool === "text" && <TextOptions />}
        {tool === "slot" && <SlotOptions />}
        {tool === "dimension" && <DimensionOptions />}
        {tool === "tune" && !viewer && <TuneOptions />}
        {tool === "zone" && <SplitOptions />}
        {tool === "zone" && <CutoutOptions />}
      </div>
      <BoardHeldNote note={held} />
      <UnplacedNote refs={unplaced} viewer={viewer} held={held} onPlace={runPlace} />
      {status && (
        <div role="status" className="pointer-events-auto rounded-[8px] border border-line bg-surface/95 px-2.5 py-1 text-[12px] text-ink-2 shadow-float">
          {status}
        </div>
      )}
    </div>
  )
}
