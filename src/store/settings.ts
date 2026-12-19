import { REASONING_EFFORTS, REPLACED_MODELS, type ReasoningEffort } from "@cherryblossom/ai-models"
import { AGENT_ACCESS, type AgentAccess } from "../ai/agents"
import type { LengthUnit } from "../model/rules"
import { ROUTE_MODES, type RouteMode } from "../model/shove/modes"

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage unavailable; the settings last for this visit
  }
}

/** How the PCB view draws the copper layers other than the one worked on: in their colours, dimmed toward grey, or not at all (KiCad's inactive layer modes, Altium's single layer mode). */
export type OtherLayers = "show" | "dim" | "hide"
export const OTHER_LAYERS: OtherLayers[] = ["show", "dim", "hide"]

/** How the PCB view draws pours: filled, as the edge of their copper alone (KiCad's zone outlines), or not at all. What is checked and exported is the same. */
export type PourLook = "filled" | "outline" | "hidden"
export const POUR_LOOKS: PourLook[] = ["filled", "outline", "hidden"]

/** What the Export dialog makes (`panels/ExportDialog.tsx`). */
export type ExportFormat = "fabrication" | "bom" | "pnp" | "assembly" | "schematic-pdf" | "kicad" | "altium" | "circuit-json" | "step" | "project"
export const EXPORT_FORMATS: ExportFormat[] = ["fabrication", "bom", "pnp", "assembly", "schematic-pdf", "kicad", "altium", "circuit-json", "step", "project"]

/** Whether the KiCad and Altium exports carry the parts' 3D models, and whether the KiCad one copies KiCad's own library models too. */
export interface ExportModelSettings {
  kicad: boolean
  kicadLibrary: boolean
  altium: boolean
}

/** Preferences for this browser. Projects are not here: see `storage.ts`. */
const SETTINGS_KEY = "cherryblossom:editor:settings"

export const AUTO_MODEL = "auto"

export interface Settings {
  /** `AUTO_MODEL`, or a model used while the plan still has it. */
  model: string
  efforts: Record<string, ReasoningEffort>
  /**
   * Who answers in Sakura's panel, where the host runs agents of the user's own (`ai/agents.ts`): an agent's id, `SAKURA_AGENT`
   * for Sakura on managed AI, or null for the first agent that is ready.
   */
  agent: string | null
  /** The model picked for each agent, by its id; the agent's own default when absent. */
  agentModels: Record<string, string>
  /** The reasoning effort picked for each agent's model, by `agentModelKey`; the model's default when absent. */
  agentEfforts: Record<string, string>
  /** Fast mode, per agent, for the models of it that have one. */
  agentFast: Record<string, boolean>
  /** Models the user typed in for each agent, which it doesn't list: newest first. */
  agentCustomModels: Record<string, string[]>
  /** How freely each agent works, by its id; `DEFAULT_AGENT_ACCESS` when absent. */
  agentAccess: Record<string, AgentAccess>
  /** Unit lengths are shown and typed in across the Inspector; documents always store millimetres. */
  units: LengthUnit
  /** How the dashboard lists the projects: cards with a board preview, or rows. */
  projectsView: "grid" | "list"
  /** Width of Sakura's panel in pixels, as its right edge was last dragged to. */
  copilotWidth: number
  /** Width of the right panel (the tool panels' dock) in pixels, as its left edge was last dragged to. */
  toolsWidth: number
  /** The PCB view's other copper layers (`⇧S` goes through them). */
  otherLayers: OtherLayers
  pours: PourLook
  /** The PCB view's snap grid in millimetres (0.25; 0.127 is 5 mil). */
  pcbGrid: number
  /** What a track drawn or dragged by hand does to other nets' copper in its way: pushes it aside, walks round it, or ignores it. */
  routeMode: RouteMode
  /** The format the Export dialog opens on: the last one exported. */
  exportFormat: ExportFormat
  exportModels: ExportModelSettings
  /** The assembly drawing labels parts by their line in the bill of materials, with the lines on the page, rather than by reference. */
  assemblyBomNumbers: boolean
}

/** How wide Sakura's panel can be dragged, and how wide it starts. */
export const COPILOT_WIDTH = { min: 280, max: 800, initial: 368 }

export const clampCopilotWidth = (w: number) => Math.round(Math.min(COPILOT_WIDTH.max, Math.max(COPILOT_WIDTH.min, w)))

/** The tool panels, each a tab of the right panel's dock (`ToolPanel` in `uiStore.ts`, `store/dock.ts`). */
export type ToolPanelName = "parts" | "inspect" | "checks" | "history"

/** How wide the right panel can be dragged, and how wide it starts; groups side by side in it make it wider still. */
export const TOOLS_WIDTH = { min: 240, max: 800, initial: 368 }

const clampToolsWidth = (w: number) => Math.round(Math.min(TOOLS_WIDTH.max, Math.max(TOOLS_WIDTH.min, w)))

export const DEFAULT_SETTINGS: Settings = {
  model: AUTO_MODEL,
  efforts: {},
  agent: null,
  agentModels: {},
  agentEfforts: {},
  agentFast: {},
  agentCustomModels: {},
  agentAccess: {},
  units: "mm",
  projectsView: "grid",
  copilotWidth: COPILOT_WIDTH.initial,
  toolsWidth: TOOLS_WIDTH.initial,
  otherLayers: "show",
  pours: "filled",
  pcbGrid: 0.25,
  routeMode: "push",
  exportFormat: "fabrication",
  exportModels: { kicad: true, kicadLibrary: false, altium: true },
  assemblyBomNumbers: false,
}

const oneOf = <T extends string>(v: unknown, of: T[], fallback: T): T => (of.includes(v as T) ? (v as T) : fallback)

export function loadSettings(): Settings {
  const stored = read<Record<string, unknown>>(SETTINGS_KEY)
  const settings: Settings = {
    // Stored as null before Auto existed.
    model: typeof stored?.model === "string" && stored.model ? (REPLACED_MODELS[stored.model] ?? stored.model) : AUTO_MODEL,
    efforts: effortsOf(stored?.efforts),
    agent: typeof stored?.agent === "string" && stored.agent ? stored.agent : null,
    agentModels: stringsOf(stored?.agentModels),
    agentEfforts: stringsOf(stored?.agentEfforts),
    agentFast: booleansOf(stored?.agentFast),
    agentCustomModels: stringListsOf(stored?.agentCustomModels),
    agentAccess: Object.fromEntries(Object.entries(stringsOf(stored?.agentAccess)).filter((e): e is [string, AgentAccess] => AGENT_ACCESS.includes(e[1] as AgentAccess))),
    units: stored?.units === "mil" ? "mil" : "mm",
    projectsView: stored?.projectsView === "list" ? "list" : "grid",
    copilotWidth: typeof stored?.copilotWidth === "number" && Number.isFinite(stored.copilotWidth) ? clampCopilotWidth(stored.copilotWidth) : COPILOT_WIDTH.initial,
    toolsWidth: typeof stored?.toolsWidth === "number" && Number.isFinite(stored.toolsWidth) ? clampToolsWidth(stored.toolsWidth) : TOOLS_WIDTH.initial,
    otherLayers: oneOf(stored?.otherLayers, OTHER_LAYERS, DEFAULT_SETTINGS.otherLayers),
    pours: oneOf(stored?.pours, POUR_LOOKS, DEFAULT_SETTINGS.pours),
    pcbGrid: typeof stored?.pcbGrid === "number" && stored.pcbGrid >= 0.01 && stored.pcbGrid <= 10 ? stored.pcbGrid : DEFAULT_SETTINGS.pcbGrid,
    routeMode: oneOf(stored?.routeMode, ROUTE_MODES, DEFAULT_SETTINGS.routeMode),
    exportFormat: oneOf(stored?.exportFormat, EXPORT_FORMATS, DEFAULT_SETTINGS.exportFormat),
    exportModels: exportModelsOf(stored?.exportModels),
    assemblyBomNumbers: stored?.assemblyBomNumbers === true,
  }
  // The copilot used to take an Anthropic key pasted in here; don't leave one sitting in storage.
  if (stored && "anthropicApiKey" in stored) saveSettings(settings)
  return settings
}

function stringsOf(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {}
  return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1]))
}

function booleansOf(v: unknown): Record<string, boolean> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {}
  return Object.fromEntries(Object.entries(v).filter((e): e is [string, boolean] => typeof e[1] === "boolean"))
}

function stringListsOf(v: unknown): Record<string, string[]> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {}
  return Object.fromEntries(
    Object.entries(v).flatMap(([key, list]) => {
      const names = Array.isArray(list) ? list.filter((n): n is string => typeof n === "string" && !!n.trim()) : []
      return names.length ? [[key, names]] : []
    }),
  )
}

function effortsOf(v: unknown): Record<string, ReasoningEffort> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {}
  const efforts: Record<string, ReasoningEffort> = {}
  for (const [id, effort] of Object.entries(v)) {
    if (!REASONING_EFFORTS.includes(effort as ReasoningEffort)) continue
    const to = REPLACED_MODELS[id]
    // A retired model's effort carries over unless its replacement already has its own.
    if (to) efforts[to] ??= effort as ReasoningEffort
    else efforts[id] = effort as ReasoningEffort
  }
  return efforts
}

function exportModelsOf(v: unknown): ExportModelSettings {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {}
  const d = DEFAULT_SETTINGS.exportModels
  const flag = (k: keyof ExportModelSettings) => (typeof o[k] === "boolean" ? (o[k] as boolean) : d[k])
  return { kicad: flag("kicad"), kicadLibrary: flag("kicadLibrary"), altium: flag("altium") }
}

export function saveSettings(s: Settings) {
  write(SETTINGS_KEY, s)
}
