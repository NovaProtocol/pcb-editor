import { create } from "zustand"
import type { Box } from "../lib/geometry"
import { DEFAULT_TEXT_SIZE } from "../model/drawings"
import { composeOrientation } from "../model/ops"
import type { CopperLayer, DimensionKind, DrawingStyle, DrawingText, Mirror, Rotation } from "../model/types"
import { dockApi, DOCK_TABS, hasTab, isShown, useDock, type DockNode } from "./dock"
import { loadSettings, OTHER_LAYERS, saveSettings, type Settings, type ToolPanelName } from "./settings"

export type View = "schematic" | "pcb" | "3d"
/** The schematic's tools: editing, then the block tool, then the drawing tools. */
export type SchTool = "select" | "wire" | "label" | "block" | "text" | "line" | "rect" | "sheet" | "entry" | "bus" | "busentry"
/** What the label tool places: a net label, a global label or a port (a hierarchical label, which needs a sheet above). */
export type LabelChoice = "net" | "global" | "port"
const LABEL_CHOICES: LabelChoice[] = ["net", "global", "port"]
export type PcbTool = "select" | "route" | "via" | "tune" | "line" | "arc" | "circle" | "rect" | "polygon" | "text" | "slot" | "dimension" | "zone" | "keepout" | "placement"
/** The tool panels (Inspect, Parts, Rule checks, Version history), each a tab of the right panel's dock (`store/dock.ts`), opened from Tools, a group's +, I and P, or the clock beside Export. */
export type ToolPanel = ToolPanelName

/** Properties and footprint a placed part starts with, e.g. from a "10k 0603" search. */
export interface PartPreset {
  props?: Record<string, string>
  footprint?: string
}

export interface Placing extends PartPreset {
  partId: string
  rot: Rotation
  /** The mirror the part is held with (X and Y while placing). */
  mirror?: Mirror
}

/** Drag-and-drop from the library: the part id, and its preset as JSON beside it. */
export const PART_MIME = "application/x-cherryblossom-part"
export const PRESET_MIME = "application/x-cherryblossom-part-preset"

export function readPreset(data: DataTransfer): PartPreset {
  try {
    const raw = JSON.parse(data.getData(PRESET_MIME) || "{}") as PartPreset
    return { props: raw.props, footprint: raw.footprint }
  } catch {
    return {}
  }
}

/**
 * How new drawings look: the colours, line and border last given to a shape or a text in the
 * Inspector, so a sheet's notes and boxes come out alike without setting each one. A text's size
 * and face aren't kept: a title is one of a kind.
 */
export interface DrawDefaults {
  shape: DrawingStyle
  text: DrawingStyle & Pick<DrawingText, "size" | "border">
}

export const INITIAL_DRAW_DEFAULTS: DrawDefaults = { shape: {}, text: { size: DEFAULT_TEXT_SIZE } }

/** Whether a copper layer is shown: the outer two by `layers`, an inner one unless it is in `hiddenCopper`. */
export const copperShown = (s: { layers: LayerVisibility; hiddenCopper: Record<string, boolean> }, l: CopperLayer): boolean => (l === "top" || l === "bottom" ? s.layers[l] : !s.hiddenCopper[l])

/** What kind of via is placed: through, blind or buried (told by the layers), or micro. */
export type ViaChoice = "through" | "blind" | "micro"

/** The pages of the project's settings, the Inspector with nothing selected (`panels/ProjectInspector.tsx`). */
export type ProjectPage = "overview" | "board" | "layers" | "rules" | "copper" | "nets"

export interface LayerVisibility {
  top: boolean
  bottom: boolean
  silk: boolean
  ratsnest: boolean
  /** Vias that carry a connection: a track or a pad touches them. */
  vias: boolean
  /** Vias that only tie pours together (`stitchingVias` in `editor/pcb/viaRoles.ts`). */
  stitchingVias: boolean
  courtyard: boolean
  board: boolean
  /** Pin names on pads and net names along traces. */
  labels: boolean
}

interface UiState {
  view: View
  /** S1: the use of a sheet the schematic shows, as a path of sheet symbols (`model/sheets.ts`); the root is "". */
  sheet: string
  schTool: SchTool
  /** What the label tool places, kept for the session; Tab cycles it. */
  labelKind: LabelChoice
  pcbTool: PcbTool
  placing: Placing | null
  /** Selection ids are prefixed: c: component, w: wire, l: label, b: schematic block, d: schematic drawing, t: trace, v: via, g: a drawing on the board, s: a drawing of a part's land (`s:<component id>:<index>`), m: a dimension, i: a reference image, h: a sheet symbol, e: a sheet entry (`e:<symbol id>:<pin id>`) */
  selection: string[]
  highlightNet: string | null
  activeLayer: CopperLayer
  layers: LayerVisibility
  /**
   * The PCB view seen from below (⇧F, KiCad's Flip board view): mirrored left to right (`ViewTransform.flip`). This tab's view only, as the layers
   * shown are: not the project's, and not shown to anyone else on it. `flipBoardView` (`editor/pcb/pcbActions.ts`) switches it.
   */
  boardFlipped: boolean
  /** X5: what a via the route or the via tool places is: through the board, blind or buried (by the layers it joins), or micro. */
  viaKind: ViaChoice
  /** The layer a via that is not a through via goes to from the layer being routed on; null is the layer next to it. */
  viaTo: CopperLayer | null
  /** Inner copper layers the user hid (`in1`, `in2`...); every inner layer is shown unless it is here. The outer two have `layers.top` and `layers.bottom`. */
  hiddenCopper: Record<string, boolean>
  /** Drawing layers the user hid, by KiCad's name (`F.Fab`, `User.3`); every other layer is shown. */
  hiddenShapeLayers: Record<string, boolean>
  /** The layer the drawing tools draw on (KiCad name), and their stroke width in mm; null is the usual width of the layer. */
  drawLayer: string
  drawWidth: number | null
  /** How wide the slot tool cuts (mm). */
  slotWidth: number
  /** The kind of dimension the dimension tool places. */
  dimensionKind: DimensionKind
  /** A split plane armed from the Copper menu or the planes manager: the next zone the zone tool draws gets this net and priority. Cleared when the zone tool is left. */
  zoneDraft: { net: string; priority: number } | null
  /** A cutout armed for a zone (#428), by its id: the next polygon the zone tool draws is cut out of that zone. Cleared when the zone tool is left. */
  cutoutOf: string | null
  /**
   * The tool panels open in the right panel (parts library, Inspect, Checks, version history), shown or behind
   * another tab: a mirror of `store/dock.ts`, which holds where each is. A double click on an object opens Inspect.
   */
  panels: ToolPanel[]
  /** The copilot (Sakura), a column of its own at the left of the canvas; closed by default, opened from its pill at the canvas's bottom-left (`panels/SakuraPill.tsx`), ⌃L or a hand-off. */
  copilotOpen: boolean
  /** The menu of every sheet, over the left end of the sheet tabs (`panels/SheetMenu.tsx`); a project of one sheet has none. */
  sheetMenuOpen: boolean
  /** The keyboard shortcuts dialog (Settings, or `?`). */
  shortcutsOpen: boolean
  /** The command palette (`panels/CommandPalette.tsx`): ⌘K, or Search in the top bar. */
  paletteOpen: boolean
  /** Find on the board (`editor/pcb/FindBox.tsx`): ⌘F on the PCB. */
  findOpen: boolean
  /** The Export dialog, from the top bar's Export or the command palette. */
  exportOpen: boolean
  /** The use of a sheet whose tab is being renamed (a new sheet's starts so), or null. */
  renamingSheet: string | null
  cursor: { x: number; y: number } | null
  /**
   * Where a view should go when it next draws: a point at the current zoom, or a box to frame with
   * room around it, or (`fit`) to fill the view exactly, as following a collaborator does.
   */
  focusRequest: { x: number; y: number; box?: Box; fit?: boolean; view: View; n: number } | null
  settings: Settings
  /**
   * The project part open in the part editor (`panels/PartEditor.tsx`), by id, or null; `remove` opens it on the question whether to remove it,
   * `tab` on one of its tabs (Fix pinout opens it on its pins). Opening one stops placing a part: a save gives the part a new id, and the one
   * in hand would be placed under the old.
   */
  partEditor: { id: string; remove?: true; tab?: "pins" | "footprint" } | null
  /** Inspector sections folded away, by id, for the session. */
  folded: Record<string, boolean>
  /** The page of the project's settings shown with nothing selected. */
  projectPage: ProjectPage
  /** A section of the Inspector to scroll to and flash once (`Section` in `ui/form.tsx`), by id; `at` makes the same one flash again. */
  flashSection: { id: string; at: number } | null
  /** A line over the canvas saying why an edit was refused, or (`info`) what an edit did besides; `n` makes the same line show again. */
  notice: { text: string; n: number; info?: true } | null
  showNotice: (text: string, tone?: "info") => void
  clearNotice: () => void
  drawDefaults: DrawDefaults
  setView: (v: View) => void
  /** Show another use of a sheet. The selection and what is being placed or drawn do not go with it. */
  setSheet: (path: string) => void
  setSchTool: (t: SchTool) => void
  setLabelKind: (k: LabelChoice) => void
  /** The next kind of label (the one before with `back`), past Port where there is no sheet above (`port` false). */
  cycleLabelKind: (back: boolean, port: boolean) => void
  setPcbTool: (t: PcbTool) => void
  startPlacing: (partId: string, preset?: PartPreset) => void
  /** A quarter turn of the part being placed; `back` turns it the other way (Shift+R). */
  rotatePlacing: (back?: boolean) => void
  mirrorPlacing: (axis: Mirror) => void
  stopPlacing: () => void
  select: (ids: string[]) => void
  toggleSelect: (id: string) => void
  clearSelection: () => void
  setHighlightNet: (id: string | null) => void
  setActiveLayer: (l: CopperLayer) => void
  setBoardFlipped: (flipped: boolean) => void
  toggleLayer: (l: keyof LayerVisibility) => void
  setViaKind: (k: ViaChoice) => void
  setViaTo: (l: CopperLayer | null) => void
  /** Show or hide a copper layer of any place in the stack. */
  toggleCopper: (l: CopperLayer) => void
  toggleShapeLayer: (name: string) => void
  setDrawLayer: (name: string) => void
  setDrawWidth: (w: number | null) => void
  setSlotWidth: (width: number) => void
  setDimensionKind: (k: DimensionKind) => void
  setZoneDraft: (draft: { net: string; priority: number } | null) => void
  setCutoutOf: (zone: string | null) => void
  /** Open a tool panel in the dock, or bring it in front of the tabs of its group. */
  openPanel: (p: ToolPanel) => void
  closePanel: (p: ToolPanel) => void
  togglePanel: (p: ToolPanel) => void
  setCopilotOpen: (open: boolean) => void
  toggleCopilot: () => void
  setSheetMenu: (open: boolean) => void
  setShortcutsOpen: (open: boolean) => void
  setPaletteOpen: (open: boolean) => void
  setFindOpen: (open: boolean) => void
  setExportOpen: (open: boolean) => void
  setRenamingSheet: (path: string | null) => void
  setCursor: (c: { x: number; y: number } | null) => void
  focus: (view: View, x: number, y: number, box?: Box, fit?: boolean) => void
  updateSettings: (s: Partial<Settings>) => void
  openPartEditor: (partId: string | null, opts?: { remove?: boolean; tab?: "pins" | "footprint" }) => void
  toggleFolded: (id: string) => void
  setProjectPage: (page: ProjectPage) => void
  /** Show a page of the project's settings: nothing selected, Inspect open, and the section of that id (if any) unfolded, scrolled to and flashed. */
  openProjectPage: (page: ProjectPage, section?: string) => void
  setDrawDefaults: (kind: keyof DrawDefaults, patch: Partial<DrawDefaults["text"]>) => void
}

export const useUi = create<UiState>((set, get) => ({
  view: "schematic",
  sheet: "",
  schTool: "select",
  labelKind: "net",
  pcbTool: "select",
  placing: null,
  selection: [],
  highlightNet: null,
  activeLayer: "top",
  layers: { top: true, bottom: true, silk: true, ratsnest: true, vias: true, stitchingVias: true, courtyard: false, board: true, labels: true },
  boardFlipped: false,
  hiddenCopper: {},
  viaKind: "through",
  viaTo: null,
  hiddenShapeLayers: {},
  drawLayer: "F.SilkS",
  drawWidth: null,
  slotWidth: 2,
  dimensionKind: "aligned",
  zoneDraft: null,
  cutoutOf: null,
  panels: openPanels(useDock.getState().root),
  copilotOpen: false,
  sheetMenuOpen: false,
  shortcutsOpen: false,
  paletteOpen: false,
  findOpen: false,
  exportOpen: false,
  renamingSheet: null,
  cursor: null,
  focusRequest: null,
  settings: loadSettings(),
  partEditor: null,
  folded: {},
  projectPage: "overview",
  flashSection: null,
  notice: null,
  drawDefaults: INITIAL_DRAW_DEFAULTS,

  showNotice: (text, tone) => set({ notice: { text, n: (get().notice?.n ?? 0) + 1, ...(tone === "info" && { info: true as const }) } }),
  clearNotice: () => set({ notice: null }),
  // Selection doesn't carry across views; schematic wires and PCB traces are different objects.
  // Nor does a focus request, or a view opened later would go back to it instead of fitting.
  setView: (view) => set({ view, placing: null, highlightNet: null, ...(view !== get().view && { selection: [], focusRequest: null }) }),
  setSheet: (sheet) => set(sheet === get().sheet ? {} : { sheet, selection: [], highlightNet: null, placing: null, focusRequest: null }),
  setSchTool: (schTool) => set({ schTool, placing: null }),
  setLabelKind: (labelKind) => set({ labelKind }),
  cycleLabelKind: (back, port) => {
    const choices = port ? LABEL_CHOICES : LABEL_CHOICES.filter((k) => k !== "port")
    const at = choices.indexOf(get().labelKind)
    set({ labelKind: choices[(Math.max(at, 0) + (back ? choices.length - 1 : 1)) % choices.length] })
  },
  // Leaving the zone tool drops a split plane armed for it.
  setPcbTool: (pcbTool) => set(pcbTool === "zone" ? { pcbTool } : { pcbTool, zoneDraft: null, cutoutOf: null }),
  startPlacing: (partId, preset) => set({ placing: { partId, rot: 0, ...preset }, schTool: "select", view: "schematic", ...(get().view !== "schematic" && { selection: [] }) }),
  rotatePlacing: (back = false) => {
    const p = get().placing
    if (!p) return
    // A mirrored part's own turn runs the other way: a quarter turn on screen is a step back in its placement.
    set({ placing: { ...p, rot: composeOrientation({ rot: p.rot, mirror: p.mirror }, { kind: "turn", by: back ? 270 : 90 }).rot } })
  },
  mirrorPlacing: (axis) => {
    const p = get().placing
    if (!p) return
    // Mirroring one way and then the other is a half turn: the placement's own turn and mirror compose as the sheet's do.
    const next = composeOrientation({ rot: p.rot, mirror: p.mirror }, { kind: "mirror", axis })
    set({ placing: { ...p, rot: next.rot, mirror: next.mirror } })
  },
  stopPlacing: () => set({ placing: null }),
  select: (selection) => set({ selection }),
  toggleSelect: (id) => {
    const s = get().selection
    set({ selection: s.includes(id) ? s.filter((x) => x !== id) : [...s, id] })
  },
  clearSelection: () => set({ selection: [] }),
  setHighlightNet: (highlightNet) => set({ highlightNet }),
  setActiveLayer: (activeLayer) => set({ activeLayer }),
  setBoardFlipped: (boardFlipped) => set({ boardFlipped }),
  toggleLayer: (l) => set({ layers: { ...get().layers, [l]: !get().layers[l] } }),
  setViaKind: (viaKind) => set({ viaKind }),
  setViaTo: (viaTo) => set({ viaTo }),
  toggleCopper: (l) => (l === "top" || l === "bottom" ? set({ layers: { ...get().layers, [l]: !get().layers[l] } }) : set({ hiddenCopper: { ...get().hiddenCopper, [l]: !get().hiddenCopper[l] } })),
  toggleShapeLayer: (name) => set({ hiddenShapeLayers: { ...get().hiddenShapeLayers, [name]: !get().hiddenShapeLayers[name] } }),
  setDrawLayer: (drawLayer) => set({ drawLayer, drawWidth: null }),
  setDrawWidth: (drawWidth) => set({ drawWidth }),
  setSlotWidth: (slotWidth) => set({ slotWidth }),
  setDimensionKind: (dimensionKind) => set({ dimensionKind }),
  setZoneDraft: (zoneDraft) => set(zoneDraft ? { zoneDraft, cutoutOf: null } : { zoneDraft }),
  setCutoutOf: (cutoutOf) => set({ cutoutOf }),
  openPanel: (p) => dockApi().reveal(p),
  closePanel: (p) => dockApi().close(p),
  // Shown, it closes; open behind another tab, it comes to the front.
  togglePanel: (p) => (isShown(useDock.getState().root, p) ? dockApi().close(p) : dockApi().reveal(p)),
  setCopilotOpen: (copilotOpen) => set({ copilotOpen }),
  toggleCopilot: () => set({ copilotOpen: !get().copilotOpen }),
  setSheetMenu: (sheetMenuOpen) => set({ sheetMenuOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setFindOpen: (findOpen) => set({ findOpen }),
  setExportOpen: (exportOpen) => set({ exportOpen }),
  setRenamingSheet: (renamingSheet) => set({ renamingSheet }),
  setCursor: (cursor) => set({ cursor }),
  focus: (view, x, y, box, fit) =>
    set({ view, ...(view !== get().view && { selection: [] }), focusRequest: { view, x, y, box, ...(fit && { fit }), n: (get().focusRequest?.n ?? 0) + 1 } }),
  updateSettings: (s) => {
    const settings = { ...get().settings, ...s }
    saveSettings(settings)
    set({ settings })
  },
  openPartEditor: (id, opts) =>
    set(id ? { partEditor: { id, ...(opts?.remove && { remove: true as const }), ...(opts?.tab && { tab: opts.tab }) }, placing: null } : { partEditor: null }),
  toggleFolded: (id) => set({ folded: { ...get().folded, [id]: !get().folded[id] } }),
  setProjectPage: (projectPage) => set({ projectPage }),
  openProjectPage: (page, section) => {
    const ui = get()
    ui.select([])
    ui.openPanel("inspect")
    if (!section) return set({ projectPage: page })
    // A group of the design rules (`rules-vias`) is inside the Design rules section: that unfolds too.
    const unfold = section.startsWith("rules-") ? [section, "rules"] : [section]
    const folded = unfold.some((id) => ui.folded[id]) ? { ...ui.folded, ...Object.fromEntries(unfold.map((id) => [id, false])) } : ui.folded
    set({ projectPage: page, folded, flashSection: { id: section, at: Date.now() } })
  },
  setDrawDefaults: (kind, patch) => {
    const d = get().drawDefaults
    set({ drawDefaults: { ...d, [kind]: { ...d[kind], ...patch } } })
  },
}))

export const uiApi = () => useUi.getState()

/** The tool panels open in the right panel's dock, shown or not. A declaration, hoisted: the store's first state reads it. */
function openPanels(root: DockNode | null): ToolPanel[] {
  return DOCK_TABS.filter((t) => hasTab(root, t))
}

// `panels` follows the dock: a tab closed by its x, dragged or opened from a group's + is the same as one opened from Tools or a key.
useDock.subscribe((d, prev) => {
  if (d.root === prev.root) return
  const panels = openPanels(d.root)
  if (panels.join() !== useUi.getState().panels.join()) useUi.setState({ panels })
})

/** Draw the other copper layers the next way (`⇧S`, Altium's key for its single layer mode): shown, dimmed, hidden, and shown again. */
export function cycleOtherLayers() {
  const ui = uiApi()
  ui.updateSettings({ otherLayers: OTHER_LAYERS[(OTHER_LAYERS.indexOf(ui.settings.otherLayers) + 1) % OTHER_LAYERS.length] })
}

export const selectionIds = (selection: string[], prefix: "c" | "w" | "l" | "b" | "d" | "t" | "v" | "g" | "m" | "i" | "z" | "h" | "e") =>
  selection.filter((s) => s.startsWith(`${prefix}:`)).map((s) => s.slice(2))
