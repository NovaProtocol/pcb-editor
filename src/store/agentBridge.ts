import type { ComponentType } from "react"

/**
 * A host capability for the temporary agent bridge (`web/agentBridge.ts` in the web host).
 * When absent (the desktop app and other hosts), the editor keeps its own assistant panel and
 * controls unchanged. The browser host passes this through `AppProps.agentBridge`.
 */
export interface AgentBridgeCapability {
  /** The top-bar Agents control and its anchored popover, showing the temporary link and its state. */
  TopBar: ComponentType
  /** The Agents panel content mounted inside the top-bar popover. */
  Panel: ComponentType
  /** Open the panel and start a temporary link for this editor tab, if one isn't running. */
  open: () => void
  /** Close the panel (ending its link) if open; otherwise open it and start a link. */
  toggle: () => void
}

let current: AgentBridgeCapability | null = null
let projectOpener: ((id: string) => void) | null = null

/** The host's way to switch the live editor tab to a project by id. */
export function connectAgentBridgeProjectOpener(next: ((id: string) => void) | null | undefined) {
  projectOpener = next ?? null
}

/** Whether the host registered a route opener for project switches. */
export const hasProjectOpener = () => projectOpener !== null

/** Open a project in the live editor tab. Falls back to the browser address when no host registered one. */
export function openProjectInTab(id: string): boolean {
  if (projectOpener) {
    projectOpener(id)
    return true
  }
  if (typeof window !== "undefined" && typeof window.history?.pushState === "function") {
    window.history.pushState(null, "", `/p/${encodeURIComponent(id)}`)
    window.dispatchEvent(new PopStateEvent("popstate"))
    return true
  }
  return false
}

export function connectAgentBridge(next: AgentBridgeCapability | null | undefined) {
  current = next ?? null
}

/** The host's agent-bridge capability, or null where the host has none. */
export const agentBridgeCapability = () => current

/** Whether this host presents the temporary agent bridge instead of the assistant panel. */
export const agentBridgeEnabled = () => current !== null

/** One vocabulary for the temporary Agents panel and the controls that open it. */
export const AGENT_UI = {
  panel: "Agents",
  enable: "Enable agents",
  stop: "Stop sharing",
  copyLink: "Copy link",
  copyPrompt: "Copy prompt",
  copied: "Copied",
  close: "Close Agents",
  sharing: "Sharing",
  shortcut: "Open or close Agents",
  hint: "Temporary link for an agent in this editor tab",
  linkLabel: "Temporary link",
  linkAria: "Temporary agent link",
  promptPreview: "What will be copied",
} as const
