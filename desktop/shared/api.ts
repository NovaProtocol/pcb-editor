import type {
  ChangesEvent,
  OutgoingBatch,
  ProjectRecord,
  PushOutcome,
  SaveOutcome,
  StoredProject,
  StoredProjectSummary,
} from "../../src/store/storage"
import type { AgentEvent, AgentInfo, AgentRequest, AgentToolResult } from "../../src/ai/agents"
import type { McpToolResult } from "../mcp/calls"
import type { UpdateStatus } from "../main/updater"

// What the preload script (`preload/preload.ts`) puts on `window.desktop`, and the IPC channels
// behind it. Types only, besides the channel names: the preload, the main process and the pages
// all import this.

/** The projects folder, as the main process keeps it (`main/projects.ts`). */
export interface DesktopProjects {
  list(): Promise<StoredProjectSummary[]>
  load(id: string): Promise<StoredProject | null>
  create(record: ProjectRecord, dates?: { createdAt?: number; updatedAt?: number }): Promise<{ id: string; revision: number }>
  push(id: string, batch: OutgoingBatch): Promise<PushOutcome>
  replace(id: string, baseRevision: number, record: ProjectRecord): Promise<SaveOutcome>
  remove(id: string): Promise<void>
  /** What happened to a project after revision `after`: null when nothing did. */
  since(id: string, after: number): Promise<ChangesEvent | null>
  /** Called whenever the list of projects may have changed. */
  onListChanged(listener: () => void): () => void
  /** Called whenever a project may have changed, by this window, another one, an assistant or another program. */
  onChanged(id: string, listener: () => void): () => void
}

/** One tool call from an assistant, run by the hidden tools window. */
export interface ToolCallRequest {
  id: number
  name: string
  args: Record<string, unknown>
}

/** The hidden tools window's side of the MCP server. */
export interface DesktopTools {
  /** Run every call the main process hands over; the answer goes back to it. Says the window is ready for calls. */
  onCall(run: (call: ToolCallRequest) => Promise<McpToolResult>): void
  /** A call the assistant gave up on (by its `id`): stop it where it can be stopped. */
  onCancel(listener: (id: number) => void): void
  /** Write an export into the user's Downloads folder; answers the file's path. */
  saveExport(name: string, bytes: Uint8Array): Promise<string>
}

/** What the Connect window shows: the MCP server and how each assistant reaches it. */
export interface ConnectInfo {
  enabled: boolean
  /** The address an assistant connects to, while the server runs. */
  url: string | null
  /** Why it isn't running, when it was meant to be. */
  error: string | null
  /** The command and arguments that start the stdio bridge, for an assistant that only runs local commands (Claude Desktop). */
  stdio: { command: string; args: string[]; env: Record<string, string> }
  /** Where Claude Desktop keeps its settings on this computer, when it is installed. */
  claudeDesktopConfig: string | null
  projectsFolder: string
}

export interface DesktopConnect {
  info(): Promise<ConnectInfo>
  setEnabled(enabled: boolean): Promise<ConnectInfo>
  /** Add the stdio bridge to Claude Desktop's settings; answers what was done, to show. */
  addToClaudeDesktop(): Promise<string>
  copy(text: string): void
}

/** The 3D models parts come with, fetched by the main process (`main/kicadModels.ts`). */
export interface DesktopModels {
  /** A model of KiCad's 3D library by its id, `<release>/<Library.3dshapes>/<name>.step`: its STEP file, or why there is none. */
  kicad(id: string): Promise<{ bytes: Uint8Array } | { error: string }>
}

/** What a window does for one request to an agent: shows its events and runs its tool calls. */
export interface AgentTurnHandlers {
  onEvent(event: AgentEvent): void
  /** Run one of Sakura's tools on the open project, by the call's `id`. */
  callTool(id: number, name: string, args: Record<string, unknown>): Promise<AgentToolResult>
  /** The agent gave up on call `id`, or the request was stopped: stop it where it can be stopped. */
  onCancel(id: number): void
}

/** The user's own agents, run by the main process (`main/agents/`) for the chat panel. */
export interface DesktopAgents {
  /** The agents on this computer, as last found. */
  list(): Promise<AgentInfo[]>
  /** Look for them again (after an install or a sign-in). */
  refresh(): Promise<AgentInfo[]>
  onChanged(listener: (agents: AgentInfo[]) => void): () => void
  /** One request, under this window's `turn` id: settles when the agent is done, fails or is stopped. */
  run(turn: string, request: AgentRequest, handlers: AgentTurnHandlers): Promise<void>
  stop(turn: string): void
  /** A chat was deleted: forget its sessions with the agents. */
  forget(chat: string): void
}

/** Who is signed in to Cherry Blossom in the app, for Sakura (`main/account.ts`). */
export interface AccountUser {
  /** The account's id (WorkOS user id). */
  id: string
  email: string
  /** Their name, or "" when the account has none. */
  name: string
  pictureUrl: string | null
}

export interface AccountState {
  user: AccountUser | null
  /** The browser is open on the sign-in page and the app waits for its answer. */
  signingIn: boolean
  /** The hosted app's address: plans, usage, billing and the account's settings are its pages. */
  siteUrl: string
}

/** The Cherry Blossom account, held by the main process: the pages never see its refresh token. */
export interface DesktopAccount {
  state(): Promise<AccountState>
  /** Opens the sign-in page in the browser; settles once it has answered, or the user gave up. */
  signIn(): Promise<"signed_in" | "cancelled" | "failed">
  signOut(): Promise<void>
  /**
   * An access token for `/api/v1` and the account's projects, renewed when it is about to expire, or now when `force`
   * says the one held was turned away; null when signed out.
   */
  accessToken(force?: boolean): Promise<string | null>
  onChanged(listener: (state: AccountState) => void): () => void
}

/** What the pages need to send their usage events as the main process does (`main/telemetry.ts`). */
export interface TelemetryInfo {
  /** Whether events are sent now. */
  enabled: boolean
  /** Whether the user's setting can turn them on (a release build, and no `DO_NOT_TRACK`). */
  available: boolean
  /** The analytics project's public key; "" when off. */
  token: string
  host: string
  /** This install's id: who the events are about until someone signs in. */
  installId: string
  appVersion: string
}

export interface DesktopTelemetry {
  info(): Promise<TelemetryInfo>
  onChanged(listener: (info: TelemetryInfo) => void): () => void
}

/** The app's updates (`main/updater.ts`), for the pages' Settings menu. */
export interface DesktopUpdates {
  status(): Promise<UpdateStatus>
  /** Look now; how it goes is told by `onChanged`, never in a dialog. */
  check(): void
  /** Quit and open the downloaded version, as the app menu's Restart to Update does. */
  restart(): void
  /** Get the newer version that this copy can't install itself: a dialog says how to replace the app, then opens the download. */
  download(): void
  onChanged(listener: (status: UpdateStatus) => void): () => void
}

export interface DesktopApi {
  platform: string
  updates: DesktopUpdates
  account: DesktopAccount
  telemetry: DesktopTelemetry
  projects: DesktopProjects
  tools: DesktopTools
  connect: DesktopConnect
  models: DesktopModels
  agents: DesktopAgents
  openExternal(url: string): void
  /** Show another page of the app in this window (a project, from a link that opened the app). */
  onNavigate(listener: (path: string) => void): () => void
}

export const CHANNELS = {
  list: "projects:list",
  load: "projects:load",
  create: "projects:create",
  push: "projects:push",
  replace: "projects:replace",
  remove: "projects:remove",
  since: "projects:since",
  listChanged: "projects:list-changed",
  changed: "projects:changed",
  toolCall: "tools:call",
  toolCancel: "tools:cancel",
  toolResult: "tools:result",
  toolsReady: "tools:ready",
  saveExport: "tools:save-export",
  kicadModel: "models:kicad",
  connectInfo: "connect:info",
  connectEnable: "connect:enable",
  connectClaudeDesktop: "connect:claude-desktop",
  agentsList: "agents:list",
  agentsRefresh: "agents:refresh",
  agentsChanged: "agents:changed",
  agentRun: "agents:run",
  agentStop: "agents:stop",
  agentForget: "agents:forget",
  agentEvent: "agents:event",
  agentToolCall: "agents:tool-call",
  agentToolCancel: "agents:tool-cancel",
  agentToolResult: "agents:tool-result",
  accountState: "account:state",
  accountSignIn: "account:sign-in",
  accountSignOut: "account:sign-out",
  accountToken: "account:token",
  accountChanged: "account:changed",
  telemetryInfo: "telemetry:info",
  telemetryChanged: "telemetry:changed",
  updatesStatus: "updates:status",
  updatesCheck: "updates:check",
  updatesAct: "updates:act",
  updatesChanged: "updates:changed",
  copy: "app:copy",
  openExternal: "app:open-external",
  navigate: "app:navigate",
} as const

declare global {
  interface Window {
    desktop: DesktopApi
  }
}
