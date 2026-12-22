import { isWorkstation, type ToolPanel } from "../store/uiStore"
import { TAB_INFO as CLASSIC_INFO } from "./ClassicDock"
import { PANEL_INFO } from "./Dock"

/** A tool panel's names and key, in the layout shown: the classic layout's Inspect is the workstation's Properties. */
const info = (panel: ToolPanel) => (isWorkstation() ? PANEL_INFO[panel] : ((CLASSIC_INFO as Partial<typeof PANEL_INFO>)[panel] ?? PANEL_INFO[panel]))

/** A tool panel's name, as its tab and the View (or Tools) menu show it. */
export const toolTitle = (panel: ToolPanel) => info(panel).title

/** The key that shows or hides a tool panel. */
export const toolShortcut = (panel: ToolPanel) => info(panel).shortcut

/** The tool panel a key (lowercased, pressed alone) shows or hides: I for Properties (Inspect), P for Parts, in either layout. */
export const panelForKey = (key: string) => (Object.keys(PANEL_INFO) as ToolPanel[]).find((p) => PANEL_INFO[p].shortcut?.toLowerCase() === key)
