import { DIMENSION_TOOL_KEY } from "../editor/pcb/boardObjectEditing"
import { copyBoardSelection, duplicateBoardSelection, hasBoardClip, layOutOtherChannels, openArrayDialog, pasteOnOpenBoard } from "../editor/pcb/boardClipboard"
import {
  ALIGN_CHOICES,
  alignSelected,
  DISTRIBUTE_CHOICES,
  distributeSelected,
  fitBoard,
  flipBoardView,
  flipSelected,
  gridChoices,
  gridLabel,
  partsOf,
  pcbGrid,
  rotateSelected,
  sameGrid,
  setPcbGrid,
  stepActiveLayer,
} from "../editor/pcb/pcbActions"
import { AUTOROUTE_LIMIT_MS, routeBoard } from "../editor/pcb/routeAction"
import { DRAW_TOOL_KEYS, DRAW_TOOL_NAMES, DRAW_TOOLS } from "../editor/pcb/shapeEditing"
import { TEXT_TOOL_KEY } from "../editor/pcb/textEditing"
import { KEEPOUT_TOOL_KEY, PLACEMENT_TOOL_KEY, ZONE_TOOL_KEY } from "../editor/pcb/zoneEditing"
import { copySchematicSelection, duplicateSchematicSelection, hasSchematicClip, pasteSchematic, schematicCopyable } from "../editor/schematic/clipboard"
import { startTidy } from "../editor/schematic/tidyAction"
import { selectedChannel } from "../model/channelLayout"
import { repackCopper, repackPcb } from "../model/ops"
import { LAYER_TEMPLATES, mainSupplyNet } from "../model/planeOps"
import { planeLayers } from "../model/planes"
import { clampLayer, copperLayers, layerLabel, layerType } from "../model/stack"
import type { Project } from "../model/types"
import { isWholeBoardPour } from "../model/zones"
import { withBoard } from "../store/boardLease"
import { AGENT_UI, agentBridgeCapability } from "../store/agentBridge"
import { useDock } from "../store/dock"
import { projectApi, projectStorage } from "../store/projectStore"
import type { OtherLayers, PourLook } from "../store/settings"
import { isWorkstation, selectionIds, uiApi, type LayerVisibility, type PcbTool, type SchTool, type View } from "../store/uiStore"
import { boardTeardropsOn } from "../model/teardrops"
import { applyLayerTemplateAction, groundNetName, pourGroundEverywhere, pourNetOnLayer, removeWholeBoardPours, startSplitPlane, stitchNet, switchTeardrops } from "./copperActions"
import { cutoutZoneFor, startZoneCutout, zoneWords } from "./cutoutActions"
import { fenceAlongSelection, removeFence, selectedFence } from "./fenceActions"
import { openFenceDialog } from "../store/fenceUi"
import { PROJECT_SETTINGS } from "./projectSettingsIndex"
import { ROUTE_MODE_LABEL, ROUTE_MODES } from "../model/shove/modes"

// The command palette's commands (`CommandPalette.tsx`): every action of the editor that a key, a toolbar or a menu does, by name, each calling the
// code its key or button calls. Made from the state when the palette opens: the board's layers, what is selected, the view shown.

/** What the commands are made for: the view shown, the project, what is selected, and whether it can be edited. */
export interface CommandContext {
  view: View
  project: Project | null
  selection: string[]
  viewer: boolean
  /** The selected parts on the board, by component id. */
  parts: string[]
}

export interface Command {
  id: string
  label: string
  /** The heading it is listed under. */
  group: string
  /** Other words it is found by. */
  keywords?: string[]
  /** Its key, as the Shortcuts dialog writes it. */
  shortcut?: string
  /** A choice that is in force now (the active layer, the grid in use). */
  checked?: boolean
  /** Listed only for a search, not in the list with nothing typed: a setting of the project, a layer far from the active one. */
  searchOnly?: boolean
  /** Whether it applies now; absent, always. */
  when?: (ctx: CommandContext) => boolean
  run: (ctx: CommandContext) => void
}

/** The context from the stores now. */
export function commandContext(): CommandContext {
  const ui = uiApi()
  const store = projectApi()
  const project = store.project
  return { view: ui.view, project, selection: ui.selection, viewer: store.role === "viewer", parts: project ? partsOf(project, selectionIds(ui.selection, "c")) : [] }
}

/** The headings, in the order the list shows them with nothing typed. */
export const GROUPS = ["Tools", "Selection", "Layers", "Show", "Grid", "Board", "Copper", "Settings", "Panels", "Go to", "Edit"] as const

const say = (text: string) => text && uiApi().showNotice(text, "info")
const editing = (ctx: CommandContext) => !ctx.viewer
const onPcb = (ctx: CommandContext) => ctx.view === "pcb"
const editingPcb = (ctx: CommandContext) => onPcb(ctx) && !ctx.viewer
const onSchematic = (ctx: CommandContext) => ctx.view === "schematic"
/** The workstation layout's right panel drawn: shown, with a tab in it. */
const rightShown = () => uiApi().rightOpen && !!useDock.getState().layout
/** The workstation layout shown: its Project panel, Nets and Layers tabs and right panel switch are its own (`isWorkstation`). */
const workstation = () => isWorkstation()
/** Something selected on the board that a copy takes: a part, a track, a via, a zone, a text, a drawing or a dimension. */
const copyable = (ctx: CommandContext) => onPcb(ctx) && ctx.selection.some((s) => /^[ctvzxgm]:/.test(s))

/** A tool picked as its key picks it, in the view it belongs to. */
function pcbTool(tool: PcbTool, label: string, shortcut: string | undefined, keywords: string[] = []): Command {
  return { id: `pcb-tool-${tool}`, label, group: "Tools", shortcut, keywords: ["tool", ...keywords], when: tool === "select" ? onPcb : editingPcb, run: () => uiApi().setPcbTool(tool) }
}
function schTool(tool: SchTool, label: string, shortcut: string | undefined, keywords: string[] = []): Command {
  return { id: `sch-tool-${tool}`, label, group: "Tools", shortcut, keywords: ["tool", ...keywords], when: (ctx) => onSchematic(ctx) && (tool === "select" || !ctx.viewer), run: () => uiApi().setSchTool(tool) }
}

const OTHER_LAYER_NAMES: Record<OtherLayers, string> = { show: "Show other layers", dim: "Dim other layers", hide: "Hide other layers" }
const POUR_NAMES: Record<PourLook, string> = { filled: "Draw pours filled", outline: "Draw pours as outlines", hidden: "Hide pours" }
const SWITCHES: { key: keyof LayerVisibility; name: string; keywords: string[] }[] = [
  { key: "ratsnest", name: "ratsnest", keywords: ["airwires", "unrouted", "connections"] },
  { key: "silk", name: "silkscreen", keywords: ["silk", "legend", "overlay"] },
  { key: "courtyard", name: "courtyards", keywords: ["keep out", "footprint outline"] },
  { key: "labels", name: "pin and net labels", keywords: ["names", "pad numbers"] },
]

/** Autoroute, as the toolbar's: under the board lease, in a worker, saying how it went. */
function autoroute() {
  say("Routing…")
  void withBoard("autoroute", () => routeBoard(AUTOROUTE_LIMIT_MS)).then((done) => {
    if (!done.ok) return say(done.message)
    const r = done.value
    if (r.kind === "stale") say("The board changed while it was being routed, so nothing was changed")
    else if (r.kind === "stopped") say(r.kept ? `Stopped: kept ${r.kept.routed} routed connections; ${r.kept.remaining} still open` : "Routing stopped; nothing was changed")
    else if (r.kind === "failed") say(r.message)
    else if (!r.routed && !r.remaining) say("Nothing left to route")
    else if (r.remaining) say(`Routed ${r.routed} connections; ${r.remaining} left: move parts apart, add a layer, or route them by hand`)
    else say(`Routed ${r.routed} connections with ${r.addedVias} vias`)
  })
}

/** Re-pack, as the toolbar's: under the board lease, one undo step. */
function repack() {
  void withBoard("repack", () => {
    const before = projectApi().project!
    const next = repackPcb(before)
    if (next === before) return "No part to re-pack"
    projectApi().commit(() => next)
    const copper = repackCopper(before, next)
    return copper.traces || copper.vias ? "Re-packed the board and cleared its traces" : "Re-packed the board"
  }).then((done) => say(done.ok ? done.value : done.message))
}

/** Every command for this context, whether it applies now or not (`availableCommands` keeps those that do). */
export function buildCommands(ctx: CommandContext): Command[] {
  const p = ctx.project
  const ui = uiApi()
  const out: Command[] = []

  // ---------- PCB tools ----------
  out.push(
    pcbTool("select", "Select and move", "S", ["pointer", "pick"]),
    pcbTool("route", "Route trace", "W", ["track", "wire", "copper"]),
    pcbTool("via", "Place via", "V", ["hole", "layer change"]),
    pcbTool("tune", "Tune length", undefined, ["meander", "trombone", "serpentine", "length matching", "skew"]),
    pcbTool("zone", "Draw copper zone", ZONE_TOOL_KEY, ["pour", "polygon", "plane", "fill", "area"]),
    pcbTool("keepout", "Draw keepout", KEEPOUT_TOOL_KEY, ["rule area", "no copper", "restrict"]),
    pcbTool("placement", "Draw placement area", PLACEMENT_TOOL_KEY, ["room", "rule area", "sheet"]),
    ...DRAW_TOOLS.map((t) => pcbTool(t, DRAW_TOOL_NAMES[t], DRAW_TOOL_KEYS[t], ["drawing", "shape", "silkscreen", "graphic"])),
    pcbTool("slot", "Cut a slot", "O", ["milling", "cutout", "routed hole"]),
    pcbTool("dimension", "Add dimension", DIMENSION_TOOL_KEY, ["measure", "ruler"]),
    pcbTool("text", "Add text", TEXT_TOOL_KEY, ["label", "silkscreen"]),
  )

  // ---------- schematic tools ----------
  out.push(
    schTool("select", "Select", "V", ["pointer", "pick"]),
    schTool("wire", "Wire", "W", ["connect", "net"]),
    schTool("label", "Label", "L", ["net label", "global label", "port"]),
    schTool("block", "Block", "B", ["group", "frame"]),
    schTool("bus", "Bus", "U"),
    schTool("busentry", "Bus entry", "/"),
    schTool("sheet", "Sheet", undefined, ["hierarchy", "sub-sheet", "page"]),
    schTool("entry", "Sheet entry", undefined, ["hierarchical pin", "port"]),
    schTool("text", "Text", "⇧T", ["note", "title"]),
    schTool("line", "Line", "⇧P", ["drawing", "arrow", "polygon"]),
    schTool("rect", "Rectangle", "⇧R", ["drawing", "box"]),
    { id: "sch-tidy", label: "Tidy the schematic", group: "Tools", shortcut: "T", keywords: ["arrange", "clean up", "layout"], when: (c) => onSchematic(c) && !c.viewer, run: () => startTidy() },
  )

  // ---------- the selection on the schematic: what ⌘C, ⌘D and ⌘V do there ----------
  out.push(
    { id: "sch-copy", label: "Copy", group: "Selection", shortcut: "⌘C", keywords: ["clipboard"], when: (c) => onSchematic(c) && schematicCopyable(c.project, c.selection), run: () => void copySchematicSelection() },
    { id: "sch-duplicate", label: "Duplicate", group: "Selection", shortcut: "⌘D", keywords: ["copy", "clone", "repeat"], when: (c) => onSchematic(c) && !c.viewer && schematicCopyable(c.project, c.selection), run: () => void duplicateSchematicSelection() },
    { id: "sch-paste", label: "Paste", group: "Edit", shortcut: "⌘V", keywords: ["clipboard"], when: (c) => onSchematic(c) && !c.viewer && hasSchematicClip(), run: () => void pasteSchematic() },
  )

  // ---------- the selection on the board ----------
  const parts = ctx.parts.length
  out.push(
    { id: "pcb-rotate", label: parts > 1 ? "Rotate selected parts" : "Rotate selected part", group: "Selection", shortcut: "R", keywords: ["turn", "90"], when: (c) => editingPcb(c) && c.parts.length > 0, run: () => say(rotateSelected() ?? "") },
    { id: "pcb-flip", label: "Flip to the other side", group: "Selection", shortcut: "F", keywords: ["mirror", "bottom", "top", "side"], when: (c) => editingPcb(c) && c.parts.length > 0, run: () => void flipSelected() },
    ...ALIGN_CHOICES.map(
      (a): Command => ({ id: `pcb-align-${a.edge}`, label: a.label, group: "Selection", keywords: ["align", "arrange", ...a.keywords], when: (c) => editingPcb(c) && c.parts.length >= 2, run: () => alignSelected(a.edge) }),
    ),
    ...DISTRIBUTE_CHOICES.map(
      (d): Command => ({ id: `pcb-distribute-${d.axis}`, label: d.label, group: "Selection", keywords: ["distribute", "arrange", ...d.keywords], when: (c) => editingPcb(c) && c.parts.length >= 3, run: () => distributeSelected(d.axis) }),
    ),
    { id: "pcb-copy", label: "Copy", group: "Selection", shortcut: "⌘C", keywords: ["clipboard"], when: copyable, run: () => void copyBoardSelection() },
    { id: "pcb-duplicate", label: "Duplicate", group: "Selection", shortcut: "⌘D", keywords: ["copy", "clone", "repeat"], when: (c) => copyable(c) && !c.viewer, run: () => void duplicateBoardSelection(pcbGrid()) },
    {
      id: "pcb-array",
      label: "Array…",
      group: "Selection",
      keywords: ["repeat", "grid", "circle", "circular", "polar", "pattern", "step and repeat", "matrix", "row", "copies"],
      when: (c) => copyable(c) && !c.viewer,
      run: () => void openArrayDialog(),
    },
    {
      id: "pcb-channel-layout",
      label: "Copy layout to other channels",
      group: "Selection",
      keywords: ["channel", "room", "copy room format", "replicate", "multichannel", "reused sheet", "repeat", "same layout"],
      when: (c) => editingPcb(c) && !!c.project && c.parts.length > 0 && !!selectedChannel(c.project, c.selection),
      run: () => void layOutOtherChannels(pcbGrid()),
    },
    { id: "pcb-paste", label: "Paste", group: "Edit", shortcut: "⌘V", keywords: ["clipboard"], when: (c) => editingPcb(c) && hasBoardClip(), run: () => pasteOnOpenBoard() },
  )

  // ---------- copper layers ----------
  if (p) {
    const active = clampLayer(p.board, ui.activeLayer)
    const stack = copperLayers(p.board)
    const at = stack.indexOf(active)
    for (const [i, l] of stack.entries()) {
      out.push({
        id: `pcb-layer-${l}`,
        label: `Work on ${layerLabel(p.board, l)}`,
        group: "Layers",
        keywords: ["active layer", "switch layer", "copper", l],
        checked: l === active,
        // Beside the active layer it is listed; any other is found by its name.
        searchOnly: Math.abs(i - at) > 1,
        when: onPcb,
        run: () => uiApi().setActiveLayer(l),
      })
    }
  }
  out.push(
    { id: "pcb-layer-next", label: "Next copper layer", group: "Layers", shortcut: "L", keywords: ["layer down", "page down", "switch layer"], when: onPcb, run: () => stepActiveLayer(1) },
    { id: "pcb-layer-previous", label: "Previous copper layer", group: "Layers", shortcut: "⇧L", keywords: ["layer up", "page up", "switch layer"], when: onPcb, run: () => stepActiveLayer(-1) },
  )

  // ---------- what the board shows ----------
  out.push({
    id: "pcb-flip-view",
    label: ui.boardFlipped ? "View from the top" : "View from the bottom",
    group: "Show",
    shortcut: "⇧F",
    keywords: ["flip board", "flip view", "bottom view", "top view", "mirror", "underside", "back side", "other side", "solder side"],
    when: onPcb,
    run: () => flipBoardView(),
  })
  for (const look of Object.keys(OTHER_LAYER_NAMES) as OtherLayers[]) {
    out.push({ id: `pcb-other-${look}`, label: OTHER_LAYER_NAMES[look], group: "Show", shortcut: "⇧S", keywords: ["other layers", "inactive layers", "single layer mode", "contrast"], checked: ui.settings.otherLayers === look, when: onPcb, run: () => uiApi().updateSettings({ otherLayers: look }) })
  }
  for (const look of Object.keys(POUR_NAMES) as PourLook[]) {
    out.push({ id: `pcb-pours-${look}`, label: POUR_NAMES[look], group: "Show", keywords: ["pours", "zones", "fill", "planes", "copper"], checked: ui.settings.pours === look, when: onPcb, run: () => uiApi().updateSettings({ pours: look }) })
  }
  for (const s of SWITCHES) {
    const on = ui.layers[s.key]
    out.push({ id: `pcb-show-${s.key}`, label: `${on ? "Hide" : "Show"} ${s.name}`, group: "Show", keywords: ["layers", "visibility", ...s.keywords], when: onPcb, run: () => uiApi().toggleLayer(s.key) })
  }

  // ---------- the snap grid ----------
  for (const g of gridChoices(ui.settings.units)) {
    out.push({ id: `pcb-grid-${g}`, label: `Snap grid ${gridLabel(g)}`, group: "Grid", keywords: ["grid", "snap", "spacing", "pitch"], checked: sameGrid(g, ui.settings.pcbGrid), when: onPcb, run: () => setPcbGrid(g) })
  }

  // ---------- how a track drawn or dragged meets other copper ----------
  for (const m of ROUTE_MODES) {
    out.push({ id: `pcb-route-${m}`, label: `Routing: ${ROUTE_MODE_LABEL[m]}`, group: "Routing", keywords: ["push and shove", "shove", "walkaround", "walk around", "hug", "interactive router", "conflict", "drc"], checked: ui.settings.routeMode === m, when: editingPcb, run: () => uiApi().updateSettings({ routeMode: m }) })
  }

  // ---------- the whole board ----------
  out.push(
    { id: "pcb-fit", label: "Fit board", group: "Board", shortcut: "F", keywords: ["zoom", "view all", "zoom to fit"], when: onPcb, run: () => fitBoard() },
    { id: "pcb-find", label: "Find on board", group: "Board", shortcut: "⌘F", keywords: ["search", "locate", "part", "reference", "designator", "value", "net", "pad"], when: onPcb, run: () => uiApi().setFindOpen(true) },
    { id: "pcb-autoroute", label: "Autoroute", group: "Board", keywords: ["route all", "auto route", "traces", "router"], when: editingPcb, run: autoroute },
    { id: "pcb-repack", label: "Re-pack parts", group: "Board", keywords: ["auto place", "placement", "arrange", "layout"], when: editingPcb, run: repack },
  )

  // ---------- copper: pours, planes, stitching, layer templates ----------
  const ground = p ? groundNetName(p) : null
  const supply = p ? mainSupplyNet(p) : null
  out.push(
    { id: "copper-ground", label: "Pour ground on all layers", group: "Copper", keywords: ["gnd", "ground plane", "pour", "fill", "flood"], when: editingPcb, run: () => say(pourGroundEverywhere()) },
    { id: "copper-remove", label: "Remove whole-board pours", group: "Copper", keywords: ["unpour", "delete pours", "clear pours", "planes"], when: (c) => editingPcb(c) && !!c.project?.zones.some(isWholeBoardPour), run: () => say(removeWholeBoardPours()) },
  )
  if (p && ground) {
    const active = clampLayer(p.board, ui.activeLayer)
    for (const l of copperLayers(p.board)) {
      if (p.zones.some((z) => isWholeBoardPour(z) && z.net === ground && z.layer === l)) continue
      out.push({ id: `copper-pour-${l}`, label: `Pour ${ground} on ${layerLabel(p.board, l)}`, group: "Copper", keywords: ["pour", "plane", "fill", "ground"], searchOnly: l !== active, when: editingPcb, run: () => say(pourNetOnLayer(ground, l)) })
    }
    out.push({ id: "copper-stitch", label: `Stitch ${ground} vias`, group: "Copper", keywords: ["stitching", "via fence", "ground vias", "tie pours"], when: editingPcb, run: () => say(stitchNet(ground)) })
  }
  if (p) {
    const drops = boardTeardropsOn(p.rules)
    out.push({
      id: "copper-teardrops",
      label: drops ? "Remove teardrops" : "Add teardrops",
      group: "Copper",
      keywords: ["teardrop", "fillet", "flare", "pad entry", "via entry"],
      when: editingPcb,
      run: () => say(switchTeardrops(!drops)),
    })
  }
  if (p) {
    // A cutout in the selected zone, or in the pour on the layer shown (#428); a via fence along the selection, or the board's edge (#437).
    const cut = cutoutZoneFor(p, ui.selection, clampLayer(p.board, ui.activeLayer))
    if (cut) out.push({ id: "copper-cutout", label: `Add cutout to ${zoneWords(p, cut).replace(/^the /, "")}`, group: "Copper", keywords: ["cutout", "hole", "void", "zone", "pour", "keep copper out"], when: editingPcb, run: () => startZoneCutout(cut.id) })
    const along = fenceAlongSelection(p, ui.selection)
    out.push({ id: "copper-fence", label: along ? "Add via fence along the selection…" : "Add via fence along the board edge…", group: "Copper", keywords: ["via fence", "shielding", "rf", "guard vias", "edge stitching"], when: editingPcb, run: () => openFenceDialog(along ?? { kind: "edge" }) })
    const fence = selectedFence(p, ui.selection)
    if (fence) out.push({ id: "copper-fence-remove", label: "Remove via fence", group: "Copper", keywords: ["via fence", "delete fence"], when: editingPcb, run: () => say(removeFence(fence)) })
  }
  if (p) {
    // A split is offered on each plane, with the main supply (or ground) when that isn't the plane's own net.
    const active = clampLayer(p.board, ui.activeLayer)
    const planes = planeLayers(p)
    for (const l of copperLayers(p.board)) {
      if (!planes.has(l) && layerType(p.board, l) !== "power") continue
      const own = new Set(p.zones.filter((z) => isWholeBoardPour(z) && z.layer === l).map((z) => z.net))
      const net = [supply, ground].find((n): n is string => !!n && !own.has(n))
      if (!net) continue
      out.push({ id: `copper-split-${l}`, label: `Split the ${layerLabel(p.board, l)} plane with a ${net} area`, group: "Copper", keywords: ["split plane", "power plane", "zone", "island"], searchOnly: l !== active, when: editingPcb, run: () => startSplitPlane(l, net) })
    }
  }
  for (const t of LAYER_TEMPLATES) {
    out.push({ id: `copper-template-${t.id}`, label: `${t.count} layers: ${t.label}`, group: "Copper", keywords: ["layer template", "stackup", "planes", "layer count", `${t.count} layer board`], searchOnly: true, when: editing, run: () => say(applyLayerTemplateAction(t.id)) })
  }

  // ---------- the project's settings ----------
  const page = (id: string, label: string, to: Parameters<ReturnType<typeof uiApi>["openProjectPage"]>, keywords: string[]): Command => ({
    id: `settings-${id}`,
    label,
    group: "Settings",
    keywords: ["settings", "inspector", ...keywords],
    run: () => uiApi().openProjectPage(...to),
  })
  const pages: Command[] = [
    page("overview", "Project overview", ["overview"], ["project", "name", "variants", "properties"]),
    page("board", "Board settings", ["board"], ["size", "outline", "thickness", "finish", "manufacturer"]),
    page("layers", "Layers and stackup", ["layers", "copper-layers"], ["stackup", "layer count", "dielectric", "copper layers"]),
    page("rules", "Design rules", ["rules", "rules"], ["drc", "clearance", "trace width", "via size", "constraints"]),
    page("net-classes", "Net classes", ["rules", "net-classes"], ["power", "width", "class"]),
    page("clearance-rules", "Clearance rules", ["rules", "clearance-rules"], ["spacing", "gap"]),
    page("copper", "Pours and planes", ["copper"], ["pour", "zones", "planes", "thermal", "copper"]),
    page("nets", "Nets", ["nets", "nets"], ["net list", "signals", "chains"]),
  ]
  out.push(...pages)
  // Every setting of those pages, found by its name or a word for it.
  const named = new Set(pages.map((c) => c.label.toLowerCase()))
  for (const s of PROJECT_SETTINGS) {
    if (named.has(s.label.toLowerCase())) continue
    out.push({ id: `setting-${s.page}-${s.section}-${s.label}`, label: s.label, group: "Settings", keywords: s.keywords, searchOnly: true, when: s.view ? (ctx) => ctx.view === s.view : undefined, run: () => uiApi().openProjectPage(s.page, s.section) })
  }

  // ---------- panels and dialogs ----------
  out.push(
    {
      id: "panel-project",
      label: "Project",
      group: "Panels",
      keywords: ["navigator", "tree", "sheets", "blocks", "components", "outputs", "panel"],
      when: workstation,
      run: () => {
        uiApi().setCopilotOpen(false)
        uiApi().setLeftPanel("project")
      },
    },
    // The classic layout's name for it is Inspect.
    isWorkstation()
      ? { id: "panel-inspect", label: "Properties", group: "Panels", shortcut: "I", keywords: ["inspect", "inspector", "panel"], run: () => uiApi().openPanel("inspect") }
      : { id: "panel-inspect", label: "Inspect", group: "Panels", shortcut: "I", keywords: ["properties", "inspector", "panel"], run: () => uiApi().openPanel("inspect") },
    { id: "panel-parts", label: "Parts library", group: "Panels", shortcut: "P", keywords: ["components", "add part", "search parts", "panel"], run: () => uiApi().openPanel("parts") },
    { id: "panel-nets", label: "Nets", group: "Panels", keywords: ["net list", "signals", "unrouted", "lengths", "panel"], when: workstation, run: () => uiApi().openPanel("nets") },
    { id: "panel-layers", label: "Layers", group: "Panels", keywords: ["copper", "layer stack", "visibility", "show", "hide", "panel"], when: (c) => workstation() && onPcb(c), run: () => uiApi().openPanel("layers") },
    { id: "panel-fab", label: "Fabrication", group: "Panels", keywords: ["order", "buy", "manufacture", "pcbway", "jlcpcb", "osh park", "price", "quote", "gerber", "export", "panel"], when: workstation, run: () => uiApi().openPanel("fab") },
    { id: "panel-checks", label: "Rule checks", group: "Panels", keywords: ["drc", "erc", "errors", "warnings", "violations", "panel"], run: () => uiApi().openPanel("checks") },
    { id: "panel-simulate", label: "Simulation", group: "Panels", keywords: ["spice", "ngspice", "simulate", "voltage", "current", "transient", "ac", "operating point", "panel"], run: () => uiApi().openPanel("simulate") },
    { id: "panel-history", label: "Version history", group: "Panels", keywords: ["versions", "restore", "save version", "panel"], when: () => !!projectStorage()?.history, run: () => uiApi().openPanel("history") },
    { id: "dialog-export", label: "Export files", group: "Panels", keywords: ["gerber", "fabrication", "bom", "pick and place", "kicad", "altium", "step", "download", "order"], run: () => uiApi().setExportOpen(true) },
    { id: "dialog-shortcuts", label: "Keyboard shortcuts", group: "Panels", shortcut: "?", keywords: ["keys", "hotkeys", "help"], run: () => uiApi().setShortcutsOpen(true) },
    // The layout switch in the top bar, which a narrow window puts away.
    { id: "right-panel-hide", label: "Hide the right panel", group: "Panels", keywords: ["side panel", "dock", "properties", "close", "layout"], when: () => workstation() && rightShown(), run: () => uiApi().setRightOpen(false) },
    { id: "right-panel-show", label: "Show the right panel", group: "Panels", keywords: ["side panel", "dock", "properties", "open", "layout"], when: () => workstation() && !rightShown(), run: () => uiApi().setRightOpen(true) },
    (() => {
      const bridge = agentBridgeCapability()
      return bridge
        ? { id: "sakura", label: AGENT_UI.enable, group: "Panels", shortcut: "⌃L", keywords: ["agents", "link", "persistent", "share", "panel"], when: () => !uiApi().agentsOpen, run: () => bridge.open() }
        : { id: "sakura", label: "Open Sakura", group: "Panels", shortcut: "⌃L", keywords: ["ai", "copilot", "assistant", "chat"], when: () => !uiApi().copilotOpen, run: () => uiApi().setCopilotOpen(true) }
    })(),
  )

  // ---------- views ----------
  const views: [View, string, string[]][] = [
    ["schematic", "Schematic", ["sch", "circuit", "diagram"]],
    ["pcb", "PCB", ["board", "layout"]],
    ["3d", "3D view", ["model", "render", "three"]],
  ]
  for (const [view, name, keywords] of views) {
    out.push({ id: `view-${view}`, label: `Go to ${name}`, group: "Go to", keywords: ["view", "switch", ...keywords], when: (c) => c.view !== view, run: () => uiApi().setView(view) })
  }

  // ---------- history ----------
  out.push(
    { id: "undo", label: "Undo", group: "Edit", shortcut: "⌘Z", when: (c) => editing(c) && projectApi().past.length > 0, run: () => projectApi().undo() },
    { id: "redo", label: "Redo", group: "Edit", shortcut: "⇧⌘Z", when: (c) => editing(c) && projectApi().future.length > 0, run: () => projectApi().redo() },
  )
  return out
}

/** The commands that apply in this context. */
export const availableCommands = (ctx: CommandContext): Command[] => buildCommands(ctx).filter((c) => !c.when || c.when(ctx))

// ---------- matching ----------

/** How well a query matches a text, and which of the text's characters it matched (to show them), or null when it doesn't. */
export interface Match {
  score: number
  positions: number[]
}

const BOUNDARY = /[\s\-_/·.,:;()›+]/
const isWordStart = (text: string, i: number) => i === 0 || BOUNDARY.test(text[i - 1]) || (/[a-z]/.test(text[i - 1]) && /[A-Z0-9]/.test(text[i]))
const range = (from: number, n: number) => Array.from({ length: n }, (_, k) => from + k)

/** The characters of `token` in order in `text`, each at a word's start where one follows, else at the next occurrence. */
function subsequence(token: string, lower: string, text: string, wordStarts: boolean): Match | null {
  const positions: number[] = []
  let score = 0
  let last = -1
  for (const ch of token) {
    let next = lower.indexOf(ch, last + 1)
    if (next < 0) return null
    if (wordStarts && next !== last + 1) {
      for (let i = next; i < lower.length; i++) {
        if (lower[i] === ch && isWordStart(text, i)) {
          next = i
          break
        }
      }
    }
    score += next === last + 1 && last >= 0 ? 6 : isWordStart(text, next) ? 8 : 1
    score -= Math.min(3, (next - last - 1) * 0.15)
    positions.push(next)
    last = next
  }
  return { score, positions }
}

/**
 * How well one word of a query matches a text: the start of a word of it best, then anywhere in it, then (`loose`) its letters in order (as "dk"
 * Draw keepout).
 */
export function matchToken(token: string, text: string, { loose = true } = {}): Match | null {
  const t = token.toLowerCase()
  if (!t) return { score: 0, positions: [] }
  const lower = text.toLowerCase()
  let at = lower.indexOf(t)
  let substring = -1
  while (at >= 0) {
    if (isWordStart(text, at)) return { score: 100 + t.length * 4 + (at === 0 ? 30 : 0) - Math.min(20, at * 0.5), positions: range(at, t.length) }
    if (substring < 0) substring = at
    at = lower.indexOf(t, at + 1)
  }
  if (substring >= 0) return { score: 50 + t.length * 3 - Math.min(15, substring * 0.3), positions: range(substring, t.length) }
  if (!loose) return null
  return subsequence(t, lower, text, true) ?? subsequence(t, lower, text, false)
}

/**
 * How well a query matches a command: every word of it must match its label, a keyword or its heading (the label counting most), and the
 * whole query read as one in its label counts more. Letters spread out match a label only: across a list of keywords they would match
 * nearly anything. `positions` are the label's matched characters.
 */
export function matchCommand(query: string, c: Pick<Command, "label" | "group" | "keywords">): Match | null {
  const words = query.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return { score: 0, positions: [] }
  const keywords = (c.keywords ?? []).join(" · ")
  let score = 0
  const positions = new Set<number>()
  for (const w of words) {
    const inLabel = matchToken(w, c.label)
    const inKeywords = keywords ? matchToken(w, keywords, { loose: false }) : null
    const inGroup = matchToken(w, c.group, { loose: false })
    const best = Math.max(inLabel?.score ?? -Infinity, (inKeywords?.score ?? -Infinity) * 0.7, (inGroup?.score ?? -Infinity) * 0.4)
    if (best === -Infinity) return null
    score += best
    if (inLabel && inLabel.score >= best) for (const i of inLabel.positions) positions.add(i)
  }
  const whole = query.trim().toLowerCase()
  if (words.length > 1 && c.label.toLowerCase().includes(whole)) score += 40
  return { score, positions: [...positions].sort((a, b) => a - b) }
}

/** A command as the palette lists it, with the characters of its label the query matched. */
export interface Listed {
  command: Command
  positions: number[]
}

export interface Section {
  title: string
  items: Listed[]
}

/** How many recent commands the list starts with when nothing is typed. */
export const RECENT_SHOWN = 5

/**
 * The palette's list. With nothing typed: the recent commands, then every other command under its heading in `GROUPS` order (no search-only
 * ones). With a query: the matches best first, under their headings, the heading of the best match first; a recent command a little ahead of
 * an equal match.
 */
export function paletteSections(commands: Command[], query: string, recent: readonly string[] = []): Section[] {
  const order = (g: string) => {
    const i = (GROUPS as readonly string[]).indexOf(g)
    return i < 0 ? GROUPS.length : i
  }
  if (!query.trim()) {
    const byId = new Map(commands.map((c) => [c.id, c]))
    const first = recent.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])).slice(0, RECENT_SHOWN)
    const taken = new Set(first.map((c) => c.id))
    const sections: Section[] = first.length ? [{ title: "Recent", items: first.map((command) => ({ command, positions: [] })) }] : []
    const groups = new Map<string, Listed[]>()
    for (const c of commands) {
      if (c.searchOnly || taken.has(c.id)) continue
      const list = groups.get(c.group) ?? []
      list.push({ command: c, positions: [] })
      groups.set(c.group, list)
    }
    return [...sections, ...[...groups].sort((a, b) => order(a[0]) - order(b[0])).map(([title, items]) => ({ title, items }))]
  }
  const ranked = commands
    .map((command, index) => {
      const m = matchCommand(query, command)
      const r = recent.indexOf(command.id)
      return m && { command, positions: m.positions, score: m.score + (r >= 0 ? Math.max(1, 6 - r) : 0), index }
    })
    .filter((x): x is Listed & { score: number; index: number } => !!x)
    .sort((a, b) => b.score - a.score || a.index - b.index)
  const groups = new Map<string, Listed[]>()
  for (const { command, positions } of ranked) {
    const list = groups.get(command.group) ?? []
    list.push({ command, positions })
    groups.set(command.group, list)
  }
  return [...groups].map(([title, items]) => ({ title, items }))
}

/** The recent commands with `id` first, at most `most`. */
export const pushRecent = (recent: readonly string[], id: string, most = 8): string[] => [id, ...recent.filter((x) => x !== id)].slice(0, most)
