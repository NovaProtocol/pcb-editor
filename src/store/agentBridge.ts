import type { ComponentType } from "react"

/**
 * A host capability for the temporary agent bridge (`web/agentBridge.ts` in the web host).
 * When absent (the desktop app and other hosts), the editor keeps its own assistant panel and
 * controls unchanged. The browser host passes this through `AppProps.agentBridge`.
 */
export interface AgentBridgeCapability {
  /** The left-column Agents panel, showing the temporary link and its state. */
  Panel: ComponentType
  /** The floating "Enable agents" pill over the canvas while the panel is closed. */
  Pill: ComponentType
  /** Open the panel and start a temporary link for the open project, if one isn't running. */
  open: () => void
  /** Close the panel (ending its link) if open; otherwise open it and start a link. */
  toggle: () => void
}

let current: AgentBridgeCapability | null = null

export function connectAgentBridge(next: AgentBridgeCapability | null | undefined) {
  current = next ?? null
}

/** The host's agent-bridge capability, or null where the host has none. */
export const agentBridgeCapability = () => current

/** Whether this host presents the temporary agent bridge instead of the assistant panel. */
export const agentBridgeEnabled = () => current !== null

/** One vocabulary for the temporary Agents panel and every control that opens or resizes it. */
export const AGENT_UI = {
  panel: "Agents",
  enable: "Enable agents",
  stop: "Stop sharing",
  copyLink: "Copy link",
  copyPrompt: "Copy prompt",
  copied: "Copied",
  close: "Close Agents",
  resize: "Resize Agents",
  shortcut: "Open or close Agents",
  hint: "Temporary link for an agent on the open project",
  linkLabel: "Temporary link",
  linkAria: "Temporary agent link",
  promptPreview: "What will be copied",
} as const
