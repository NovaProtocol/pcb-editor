import { create } from "zustand"
import type { Box } from "../lib/geometry"
import { DEFAULT_TEXT_SIZE } from "../model/drawings"
import { composeOrientation } from "../model/ops"
import type { CopperLayer, DimensionKind, DrawingStyle, DrawingText, Mirror, Rotation } from "../model/types"
import { dockApi as classicDockApi, DOCK_TABS as CLASSIC_TABS, hasTab as classicHasTab, isShown as classicIsShown, useDock as useClassicDock, type DockNode, type DockTab as ClassicTab } from "./classicDock"
import { defaultLayout, dockApi, DOCK_TABS, hasTab, isShown, useDock, type DockLayout, type DockTab } from "./dock"
import { fabQuoteSource } from "./fabQuotes"
import { loadSettings, OTHER_LAYERS, saveSettings, type ExportFormat, type LeftPanel, type Settings, type ToolPanelName } from "./settings"

export type View = "schematic" | "pcb" | "3d"
/** The schematic's tools: editing, then the block tool, then the drawing tools. */
export type SchTool = "select" | "wire" | "label" | "block" | "text" | "line" | "rect" | "sheet" | "entry" | "bus" | "busentry"
/** What the label tool places: a net label, a global label or a port (a hierarchical label, which needs a sheet above). */
export type LabelChoice = "net" | "global" | "port"
const LABEL_CHOICES: LabelChoice[] = ["net", "global", "port"]
export type PcbTool = "select" | "route" | "via" | "tune" | "line" | "arc" | "circle" | "rect" | "polygon" | "text" | "slot" | "dimension" | "zone" | "keepout" | "placement"
/**
 * The tool panels. In the workstation layout: Inspect, Layers, Nets, Rules, Copper, Board, Fabrication, Simulation and Version history, each a tab of the
 * right panel's strip (`store/dock.ts`, one per view); Parts, the library in the left column; and Rule checks, the drawer under the canvas.
 * Opened from the View menu, the strip's +, I and P, the rail, the status bar, or Order or the clock in the top bar. In the classic layout: Inspect,
 * Parts, Rule checks, Simulation and Version history, each a tab of the right panel's dock (`store/classicDock.ts`), opened from Tools, a
 * group's +, I and P, or the clock beside Export; Layers, Nets, Rules, Copper and Board are pages of Inspect there.
 */
export type ToolPanel = ToolPanelName
export type { LeftPanel }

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

/**
 * The pages of the project's settings (`panels/ProjectInspector.tsx`). In the workstation layout, Overview is Inspect with nothing selected and
 * each other one a tab of the right panel of its own name; in the classic one, they are pages of Inspect with nothing selected, one at a time.
 */
export type ProjectPage = "overview" | "board" | "layers" | "rules" | "copper" | "nets"

/** The right panel's tab a page of the project's settings is on. */
export const pageTab = (page: ProjectPage): DockTab => (page === "overview" ? "inspect" : page)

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
   * The tool panels open. In the workstation layout: the parts library while the left column shows it, the right panel's tabs (shown or behind
   * another tab: a mirror of `store/dock.ts`, which holds where each is), and Rule checks while its drawer is. In the classic one: the dock's
   * tabs (a mirror of `store/classicDock.ts`). A double click on an object opens Inspect.
   */
  panels: ToolPanel[]
  /** The copilot (Sakura), a column of its own at the left of the canvas; closed by default, opened from its pill at the canvas's bottom-left (`panels/SakuraPill.tsx`), ⌃L or a hand-off. */
  copilotOpen: boolean
  /** The web host's Agents popover in the top bar; separate from the left column so opening it never replaces Project, Parts or Sakura. */
  agentsOpen: boolean
  /**
   * What the left column shows while Sakura isn't open there: the Project navigator (`panels/ProjectPanel.tsx`) or the parts library
   * (`panels/LibraryPanel.tsx`), or nothing. Kept in this browser's settings once the user opens or closes one; until then the Project panel, on
   * a window wide enough for it and both side panels.
   */
  leftPanel: LeftPanel | null
  /** The right panel (the dock) shown: hiding it keeps its tabs. Opening a tab shows it again. */
  rightOpen: boolean
  /** The checks drawer under the canvas (`panels/ChecksDrawer.tsx`) open; closed on every load, and then nothing of it is drawn (Design > Rule checks opens it). */
  checksOpen: boolean
  /** The menu of every sheet, over the left end of the sheet tabs (`panels/SheetMenu.tsx`); a project of one sheet has none. */
  sheetMenuOpen: boolean
  /** The keyboard shortcuts dialog (Settings, or `?`). */
  shortcutsOpen: boolean
  /** The command palette (`panels/CommandPalette.tsx`): ⌘K, or Search in the top bar. */
  paletteOpen: boolean
  /** Find on the board (`editor/pcb/FindBox.tsx`): ⌘F on the PCB. */
  findOpen: boolean
  /** The Export dialog, on the format chosen last (`openExport` opens it on one). */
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
  /** The classic layout's page of the project's settings shown with nothing selected. */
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
  /** Open a tool panel in the right panel (its strip, or the classic layout's dock), or bring it in front of the other tabs. */
  openPanel: (p: ToolPanel) => void
  closePanel: (p: ToolPanel) => void
  togglePanel: (p: ToolPanel) => void
  setCopilotOpen: (open: boolean) => void
  toggleCopilot: () => void
  setAgentsOpen: (open: boolean) => void
  setLeftPanel: (panel: LeftPanel | null) => void
  setRightOpen: (open: boolean) => void
  setChecksOpen: (open: boolean) => void
  setSheetMenu: (open: boolean) => void
  setShortcutsOpen: (open: boolean) => void
  setPaletteOpen: (open: boolean) => void
  setFindOpen: (open: boolean) => void
  setExportOpen: (open: boolean) => void
  /** Open the Export dialog on one of its formats. */
  openExport: (format: ExportFormat) => void
  setRenamingSheet: (path: string | null) => void
  setCursor: (c: { x: number; y: number } | null) => void
  focus: (view: View, x: number, y: number, box?: Box, fit?: boolean) => void
  updateSettings: (s: Partial<Settings>) => void
  openPartEditor: (partId: string | null, opts?: { remove?: boolean; tab?: "pins" | "footprint" }) => void
  toggleFolded: (id: string) => void
  setProjectPage: (page: ProjectPage) => void
  /**
   * Show a page of the project's settings: its tab in front (Inspect with nothing selected for Overview; Layers and Copper on the PCB), or in
   * the classic layout nothing selected, Inspect open and that page shown; and the section of that id (if any) unfolded, scrolled to and flashed.
   */
  openProjectPage: (page: ProjectPage, section?: string) => void
  /** The top bar's Order: the Fabrication panel opened, or its order scrolled to and flashed where it already shows; the Export dialog in the classic layout. */
  showOrder: () => void
  setDrawDefaults: (kind: keyof DrawDefaults, patch: Partial<DrawDefaults["text"]>) => void
  /** Turn the workstation layout on or off: the user's switch in the Settings menu, kept in this browser. */
  setWorkstation: (on: boolean) => void
}

const initialSettings = loadSettings()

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
  panels: initialSettings.workstationLayout
    ? openPanels(useDock.getState().layout, { leftPanel: initialLeft(), copilotOpen: false, checksOpen: false })
    : classicPanels(useClassicDock.getState().root),
  copilotOpen: false,
  agentsOpen: false,
  leftPanel: initialLeft(),
  rightOpen: initialSettings.rightPanel ?? roomForRight(),
  checksOpen: false,
  sheetMenuOpen: false,
  shortcutsOpen: false,
  paletteOpen: false,
  findOpen: false,
  exportOpen: false,
  renamingSheet: null,
  cursor: null,
  focusRequest: null,
  settings: initialSettings,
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
  // Rule checks is the drawer under the canvas, Parts the left column (in front of Sakura, as the rail puts it); every other panel a tab of
  // the right panel, which shows again for it. In the classic layout every panel is a tab of the dock, and the board's settings (Layers, Nets,
  // Rules, Copper, Board) pages of Inspect, and Fabrication the Export dialog on the fabrication files.
  openPanel: (p) => {
    if (!isWorkstation()) {
      if (p !== "fab") return isClassicTab(p) ? classicDockApi().reveal(p) : get().openProjectPage(p)
      return get().openExport("fabrication")
    }
    if (p === "checks") return get().setChecksOpen(true)
    if (p === "parts") {
      if (get().copilotOpen) get().setCopilotOpen(false)
      return get().setLeftPanel("parts")
    }
    if (!get().rightOpen) get().setRightOpen(true)
    dockApi().reveal(p)
  },
  closePanel: (p) => {
    if (!isWorkstation()) return void (isClassicTab(p) && classicDockApi().close(p))
    if (p === "checks") return get().setChecksOpen(false)
    if (p === "parts") return void (get().leftPanel === "parts" && get().setLeftPanel(null))
    dockApi().close(p)
  },
  // Shown, it closes; open behind another tab (or Sakura), it comes to the front.
  togglePanel: (p) => {
    if (!isWorkstation()) {
      if (isClassicTab(p) && classicIsShown(useClassicDock.getState().root, p)) return classicDockApi().close(p)
      return get().openPanel(p)
    }
    if (p === "checks") return get().setChecksOpen(!get().checksOpen)
    const shown = p === "parts" ? get().leftPanel === "parts" && !get().copilotOpen : get().rightOpen && isShown(useDock.getState().layout, p)
    if (shown) get().closePanel(p)
    else get().openPanel(p)
  },
  setCopilotOpen: (copilotOpen) => set({ copilotOpen }),
  setAgentsOpen: (agentsOpen) => set({ agentsOpen }),
  // In the workstation layout Sakura is one of the left column's three, as the rail shows them: put away, the column folds, rather than
  // showing the panel Sakura was in front of.
  toggleCopilot: () => {
    if (!get().copilotOpen) return set({ copilotOpen: true })
    set({ copilotOpen: false })
    if (isWorkstation() && get().leftPanel) get().setLeftPanel(null)
  },
  setLeftPanel: (leftPanel) => {
    set({ leftPanel })
    get().updateSettings({ leftPanel: leftPanel ?? "none" })
  },
  setRightOpen: (rightOpen) => {
    set({ rightOpen })
    get().updateSettings({ rightPanel: rightOpen })
    // Shown with every tab closed, it opens as the view first had it.
    if (rightOpen && !useDock.getState().layout) dockApi().setLayout(defaultLayout(get().view))
  },
  setChecksOpen: (checksOpen) => {
    if (checksOpen === get().checksOpen) return
    set({ checksOpen })
  },
  setSheetMenu: (sheetMenuOpen) => set({ sheetMenuOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setFindOpen: (findOpen) => set({ findOpen }),
  setExportOpen: (exportOpen) => set({ exportOpen }),
  openExport: (exportFormat) => {
    get().updateSettings({ exportFormat })
    set({ exportOpen: true })
  },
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
    const workstation = isWorkstation()
    if (!workstation) {
      // The classic layout's pages are Inspect's with nothing selected; its differential pairs and net chains are on the Nets page.
      if (section === "diff-pairs" || section === "net-chains") page = "nets"
      ui.select([])
      ui.openPanel("inspect")
      set({ projectPage: page })
    } else {
      if (page === "overview") ui.select([])
      // The stackup and the pours are the board's: shown on the PCB.
      if ((page === "layers" || page === "copper") && ui.view !== "pcb") ui.setView("pcb")
      ui.openPanel(pageTab(page))
    }
    if (!section) return
    // A group of the design rules (`rules-vias`) is inside the Design rules section: that unfolds too.
    const unfold = section.startsWith("rules-") ? [section, "rules"] : [section]
    const folded = unfold.some((id) => ui.folded[id]) ? { ...ui.folded, ...Object.fromEntries(unfold.map((id) => [id, false])) } : ui.folded
    set({ folded, flashSection: { id: section, at: Date.now() } })
  },
  showOrder: () => {
    const shown = isWorkstation() && get().rightOpen && isShown(useDock.getState().layout, "fab")
    if (!shown) return get().openPanel("fab")
    // The section the order is in: PCBWay's, or the other fabs' where the host sends it no board (`FabricationPanel`).
    const id = fabQuoteSource()?.sendToPcbway ? "fab-pcbway" : "fab-others"
    set({ folded: { ...get().folded, [id]: false }, flashSection: { id, at: Date.now() } })
  },
  setDrawDefaults: (kind, patch) => {
    const d = get().drawDefaults
    set({ drawDefaults: { ...d, [kind]: { ...d[kind], ...patch } } })
  },
  setWorkstation: (on) => {
    if (on === get().settings.workstationLayout) return
    get().updateSettings({ workstationLayout: on })
  },
}))

export const uiApi = () => useUi.getState()

/**
 * Whether the editor shows the workstation layout, the desktop app's default, unless the user turned it off in the Settings menu (New layout),
 * kept in this app: then the classic layout.
 */
export const workstationOf = (s: Pick<UiState, "settings">) => s.settings.workstationLayout

/** Whether the workstation layout is shown, for what reads it outside React. Hoisted: the store's actions read it. */
export function isWorkstation(): boolean {
  return workstationOf(useUi.getState())
}

/** Whether the workstation layout is shown, as a hook. */
export const useWorkstation = () => useUi(workstationOf)

/** Whether a tool panel is a tab of the classic layout's dock. Hoisted. */
function isClassicTab(p: ToolPanel): p is ClassicTab {
  return (CLASSIC_TABS as string[]).includes(p)
}

/**
 * Whether a tab of the right panel is shown, in the layout on screen: the strip's in the workstation layout, the dock's in the classic one
 * (where Layers, Nets, Rules, Copper and Board are pages of Inspect, never tabs).
 */
export function useTabShown(tab: DockTab): boolean {
  const workstation = useWorkstation()
  const strip = useDock((s) => isShown(s.layout, tab))
  const classic = useClassicDock((s) => isClassicTab(tab) && classicIsShown(s.root, tab))
  return workstation ? strip : classic
}

/**
 * The tool panels open: Parts while the left column shows it, the right panel's tabs, shown or not, then Rule checks while its drawer is
 * open. A declaration, hoisted: the store's first state reads it.
 */
function openPanels(layout: DockLayout | null, ui: Pick<UiState, "leftPanel" | "copilotOpen" | "checksOpen">): ToolPanel[] {
  const parts = ui.leftPanel === "parts" && !ui.copilotOpen
  return [...(parts ? (["parts"] as const) : []), ...DOCK_TABS.filter((t) => hasTab(layout, t)), ...(ui.checksOpen ? (["checks"] as const) : [])]
}

/** The classic layout's tool panels open: the dock's tabs, shown or not. Hoisted, as `openPanels`. */
function classicPanels(root: DockNode | null): ToolPanel[] {
  return CLASSIC_TABS.filter((t) => classicHasTab(root, t))
}

/** The left column as the editor opens: as the user last left it, else the Project panel on a wide window. Hoisted, as `wideWindow`. */
function initialLeft(): LeftPanel | null {
  const saved = initialSettings.leftPanel
  return saved === "none" ? null : (saved ?? (wideWindow() ? "project" : null))
}

/**
 * A window with room for the Project panel beside both side panels and a canvas still wide enough to work in: a desktop monitor, not a
 * laptop, where the panel waits on the rail. A declaration, hoisted: the store's first state reads it.
 */
function wideWindow(): boolean {
  return typeof window === "undefined" || window.innerWidth >= 1600
}

/** A window with room for the right panel beside a canvas still wide enough to work in: not a phone, nor a tablet held upright. Hoisted. */
function roomForRight(): boolean {
  return typeof window === "undefined" || window.innerWidth >= 1024
}

// `panels` follows the strip and the left column (or the classic dock): a tab closed by its x or opened from the strip's + is the same as one
// opened from the View menu or a key, and the library put away by the rail the same as by P.
const syncPanels = () => {
  const ui = useUi.getState()
  const panels = workstationOf(ui) ? openPanels(useDock.getState().layout, ui) : classicPanels(useClassicDock.getState().root)
  if (panels.join() !== ui.panels.join()) useUi.setState({ panels })
}
useDock.subscribe((d, prev) => d.layout !== prev.layout && syncPanels())
useClassicDock.subscribe((d, prev) => d.root !== prev.root && syncPanels())
useUi.subscribe((s, prev) => {
  if (s.leftPanel !== prev.leftPanel || s.copilotOpen !== prev.copilotOpen || s.checksOpen !== prev.checksOpen || workstationOf(s) !== workstationOf(prev)) syncPanels()
  // Something picked brings Inspect in front, as a workstation's properties follow the selection, and with nothing selected again the tab it
  // covered is back: a track picked from Layers, then Escape, is Layers again. Never opens Inspect: a closed one stays closed. Before a view
  // switch (which clears the selection), so the strip being left goes back to the tab Inspect covered there.
  if (s.selection !== prev.selection && s.rightOpen && workstationOf(s)) {
    if (s.selection.length) dockApi().peekInspect()
    else if (prev.selection.length) dockApi().endPeek()
  }
  // The right panel is the view's: its own layout, as it was left there.
  if (s.view !== prev.view) dockApi().showView(s.view)
})

/** Draw the other copper layers the next way (`⇧S`, Altium's key for its single layer mode): shown, dimmed, hidden, and shown again. */
export function cycleOtherLayers() {
  const ui = uiApi()
  ui.updateSettings({ otherLayers: OTHER_LAYERS[(OTHER_LAYERS.indexOf(ui.settings.otherLayers) + 1) % OTHER_LAYERS.length] })
}

export const selectionIds = (selection: string[], prefix: "c" | "w" | "l" | "b" | "d" | "t" | "v" | "g" | "m" | "i" | "z" | "h" | "e") =>
  selection.filter((s) => s.startsWith(`${prefix}:`)).map((s) => s.slice(2))
