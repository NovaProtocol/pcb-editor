import type { AgentAnswer, AgentAsk, AgentContent, AgentEffort, AgentEvent, AgentInfo, AgentModel, AgentRequest } from "../../../src/ai/agents"

// What every agent the app can run implements: how it is found on the computer, and how one request
// to it runs. Each turns its own protocol (Claude Code's stream-json, Codex's app server, the Agent
// Client Protocol) into the editor's `AgentEvent`s; calls to Sakura's tools reach the editor
// through the MCP server it is given (`bridge.ts`), never through here. The agent runs with the
// user's own setup (its MCP servers, skills, plugins, hooks and tools), in the chat's folder, as
// freely as the user picked (`request.access`), which the driver sets with the agent's own
// permission modes: what the agent would still ask the user about first, it asks through `ask`.

export interface AgentRun {
  request: AgentRequest
  /** The command's full path, found on the user's PATH. */
  command: string
  env: NodeJS.ProcessEnv
  /** The chat's own folder (in `~/.cherryblossom/chats`), for files the agent makes for the user: the project lives in the editor, not on disk. */
  cwd: string
  /** A folder for this chat's files with the agent (its instructions, its MCP settings). */
  files: string
  /** The MCP server with Sakura's tools for this chat (`bridge.ts`). */
  mcpUrl: string
  /** The same tools as a local command, for an agent that only starts those (`mcp/agentStdio.ts`, run by the app as Node). */
  mcpStdio: { command: string; args: string[]; env: Record<string, string> }
  /** The agent's own session for this chat, from an earlier request; null for a new one. */
  session: string | null
  /**
   * What to send the agent: the user's message (`request.content`), after what it missed of the chat (`handoff.ts`):
   * the whole chat so far when its session is `fresh` (none to carry on, or one it no longer has), else what was said
   * with another agent since its last answer. Asked once the driver knows which, and again if that changes.
   */
  prompt(fresh: boolean): AgentContent[]
  /** Keep the agent's session for this chat, for the next request to carry on. */
  setSession(id: string | null): void
  /** The models the agent said it has, for one that says so only in a session (the Agent Client Protocol's): the picker lists them from then on. */
  setModels?(models: AgentModel[]): void
  signal: AbortSignal
  emit(event: AgentEvent): void
  /** Ask the user in the panel before one of the agent's own tools runs: "allow" at once on full access. "deny" when the request is stopped, or `signal` aborts (the agent no longer waits). */
  ask(ask: AgentAsk, signal: AbortSignal): Promise<AgentAnswer>
  appVersion: string
}

export interface AgentDriver {
  id: string
  name: string
  /** The command to look for on the PATH. */
  command: string
  installUrl: string
  installCommand?: string
  /** Listed only when it is installed: the agents most people don't have. */
  optional?: boolean
  /** How it stands on this computer: `command` is its full path, or null when it isn't on the PATH. */
  detect(command: string | null, env: NodeJS.ProcessEnv, cwd: string): Promise<AgentInfo>
  /** One request, until the agent is done, fails or is stopped. Failures are `error` events, not throws. */
  run(run: AgentRun): Promise<void>
  /** The app is quitting: end whatever runs. */
  close?(): void
}

/** An agent's state when its command isn't found. */
export const missing = (driver: AgentDriver): AgentInfo => ({
  id: driver.id,
  name: driver.name,
  status: "missing",
  installUrl: driver.installUrl,
  ...(driver.installCommand && { installCommand: driver.installCommand }),
  models: [],
})

/** The first line of what a command printed about itself, cut short. */
export const firstLine = (text: string, max = 200) => text.trim().split("\n")[0]?.trim().slice(0, max) ?? ""

/** A string with something in it, trimmed; else undefined. */
export const said = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined)

/** A command or a sentence on one line, cut short, for the transcript. */
export const oneLine = (v: unknown, max = 60) => {
  const line = (said(v) ?? "").replace(/\s+/g, " ")
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** The end of what a failed command printed, for the user. */
export const lastLines = (text: string, max = 600) => {
  const t = text.trim()
  return t.length > max ? `…${t.slice(-max)}` : t
}

const EFFORT_NAMES: Record<string, string> = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" }

const EFFORT_HINTS: Record<string, string> = {
  none: "Answers without thinking first.",
  minimal: "Thinks as little as it can. Quickest.",
  low: "Thinks briefly. Quick, for questions and small edits.",
  medium: "Thinks before each step. Right for most edits.",
  high: "Thinks longer. For building circuits, layout and routing.",
  xhigh: "Thinks longer still, for the hardest boards.",
  max: "Thinks as long as it needs. Slowest, and uses the most of your plan.",
}

/** Effort levels by the agent's ids, named and described alike for every agent; the agent's own description for a level we don't know. */
export function namedEfforts(levels: { id: string; description?: string }[]): AgentEffort[] {
  return levels.map(({ id, description }) => {
    const said = EFFORT_HINTS[id] ?? description?.trim()
    return { id, name: EFFORT_NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1), ...(said && { description: said }) }
  })
}
