import { create } from "zustand"
import type { ChatSource } from "../store/chats"
import type { JsonSchema } from "./toolKit"

// Coding agents of the user's own (Claude Code, Codex, Gemini CLI, OpenCode...) as the mind behind
// Sakura's panel. A host that can run them on the user's computer (the desktop app) hands them to
// the editor (`AppProps.agents`), and a request in the panel goes to the one the user picked, on the
// user's own subscription: the agent thinks, and Sakura's tools, run here in the editor as hers
// are, are its hands on the project (`agentRun.ts`). It keeps the rest of its own setup (its MCP
// servers, skills and tools) and works in a folder of each chat's own, in the host's
// (`AgentInfo.folder`); how freely is the user's pick per agent (`AgentAccess`), and what it would
// still ask the user about first is asked in the panel (`AgentHandlers.ask`). Without a host that
// has them (the website, the harness) the panel is Sakura on managed AI, as it always was.

/** An agent on the user's computer, as the host found it. */
export interface AgentInfo {
  /** The host's id for it: "claude-code", "codex". */
  id: string
  /** As its maker names it: "Claude Code". */
  name: string
  /** `ready`: installed and signed in. `missing`: not installed. `signed_out`: installed and not signed in. `error`: found, and broken. */
  status: "ready" | "missing" | "signed_out" | "error"
  /** Its version when ready; else what to do about it, as a sentence ("Run `claude` in a terminal and sign in."). */
  detail?: string
  /** Where to get it, for one that is missing. */
  installUrl?: string
  /** A command that installs it, to copy. */
  installCommand?: string
  /** Models to pick from, the agent's own default first. Empty: the agent's default, with nothing to pick. */
  models: AgentModel[]
  /** The agent takes a model it doesn't list, by name: what to type, as a hint ("A model name, such as claude-opus-4-6"). */
  customModels?: string
  /** The folder its chats' folders are in, each chat working in its own, as the user would type it in a terminal ("~/.cherryblossom/chats"). */
  folder?: string
}

/**
 * How freely an agent works, picked per agent in the panel (`Settings.agentAccess`):
 * - `ask`: it asks before changing files or running commands, unless its own settings already allow them.
 * - `full`: it never asks. It can do anything the user can on the computer.
 * Sakura's tools and the web run without asking in every one.
 */
export type AgentAccess = "ask" | "full"
export const AGENT_ACCESS: AgentAccess[] = ["ask", "full"]
export const DEFAULT_AGENT_ACCESS: AgentAccess = "full"

/** How long a model thinks before it answers, as its agent names the levels. */
export interface AgentEffort {
  /** As the agent takes it: "low", "xhigh". */
  id: string
  /** For the user: "Low", "Extra high". */
  name: string
  description?: string
}

/** A model an agent runs, with what can be set on it. */
export interface AgentModel {
  /** As the agent takes it: "opus", "gpt-6-luna", "openrouter/aion-labs/aion-3.5". */
  id: string
  name: string
  description?: string
  /** Who makes or serves it, for an agent that runs many makers' models (OpenCode): the picker groups by it. */
  group?: string
  /** An older model, listed after the current ones. */
  legacy?: boolean
  /** The reasoning efforts it takes, least first; none: nothing to set. */
  efforts?: AgentEffort[]
  /** The effort it runs at when none is picked, where the agent says; unknown: the agent's own choice. */
  defaultEffort?: string
  /** It has a fast mode (Claude Code's, Codex's fast tier): what that means, as a sentence. */
  fast?: string
}

/** One of Sakura's tools as an agent is given it. */
export interface AgentToolSpec {
  name: string
  description: string
  inputSchema: JsonSchema & { type: "object" }
}

export type AgentContent = { type: "text"; text: string } | { type: "image"; mediaType: "image/png" | "image/jpeg"; base64: string }

/** What a tool call answers the agent: text, and the pictures `look` drew. */
export interface AgentToolResult {
  content: AgentContent[]
  isError: boolean
}

/** One request to an agent: the user's message, in the chat it belongs to. */
export interface AgentRequest {
  agent: string
  /** One of the agent's `models`, or a name the user typed (`customModels`); its default when absent. */
  model?: string
  /** One of the model's `efforts`; the model's default when absent. */
  effort?: string
  /** Fast mode on or off, for a model that has one (`AgentModel.fast`); absent for one that hasn't. */
  fast?: boolean
  /** How freely the agent works; `ask` when absent. */
  access?: AgentAccess
  /** The chat (`store/chats.ts`): the agent's own session for it carries on, so it remembers what was said. */
  chat: string
  /**
   * The chat's earlier requests, oldest first, each as the panel recorded it (`chatHistory`): what an agent that didn't
   * see them is told before the message, a new session all of them, one behind the chat those since its last answer.
   */
  history?: string[]
  /** The project the chat is on: its chats are forgotten with it (`AgentSource.forgetProject`). */
  project: string
  /** The user's message, and what they attached. */
  content: AgentContent[]
  /** Who the agent is here and how it works, added to the agent's own instructions. */
  instructions: string
  /** Sakura's tools, the only ones that reach the project. */
  tools: AgentToolSpec[]
}

/** What an agent says while it works, besides the calls to Sakura's tools (`AgentHandlers.callTool`). */
export type AgentEvent =
  | { type: "text"; delta: string }
  /** A tool of the agent's own (a web search, a command, another MCP server's tool): shown in the transcript, never run here. */
  | { type: "tool_start"; id: string; name: string; label: string }
  | { type: "tool_end"; id: string; summary: string; isError: boolean }
  | { type: "error"; message: string }

/**
 * Something one of the agent's own tools is about to do that the agent's own settings ask the user
 * about first, as it would in a terminal: a command, a file change, another MCP server's tool.
 */
export interface AgentAsk {
  /** What it wants to do, in a line: "Run a command", "Use github: create_issue". */
  title: string
  /** The rest, where there is more: the command itself, the file, the reason the agent gave. */
  detail?: string
  /** The agent can keep a yes (for the rest of its session, or in its own settings): "Always allow" is offered. */
  always?: boolean
}

/** The user's word on an `AgentAsk`. */
export type AgentAnswer = "allow" | "always" | "deny"

export interface AgentHandlers {
  signal: AbortSignal
  onEvent(event: AgentEvent): void
  /** A call to one of Sakura's tools, run in the editor on the open project. */
  callTool(name: string, input: unknown, signal: AbortSignal): Promise<AgentToolResult>
  /** Ask the user before one of the agent's own tools runs. `signal`: the agent no longer waits (the answer is then "deny"). */
  ask(ask: AgentAsk, signal: AbortSignal): Promise<AgentAnswer>
}

/** A chat's own folder, which agents worked in, and what they left there. */
export interface ChatFolder {
  /** As the user would type it in a terminal ("~/.cherryblossom/chats/2026-12-16-a-blinky-board-1f3a9c2e"). */
  path: string
  /** Files and folders in it, Finder's own `.DS_Store` aside. */
  items: number
}

export interface AgentSource {
  /** The agents on this computer, now and whenever that changes. */
  watch(listener: (agents: AgentInfo[]) => void): () => void
  /** Look for them again: after the user installs one or signs in. */
  refresh(): void
  /** Run one request until the agent is done, fails or is stopped (`signal`). Failures come as `error` events. */
  run(request: AgentRequest, handlers: AgentHandlers): Promise<void>
  /** The chat's own folder, when agents worked in one and it is still there. */
  chatFolder?(chat: string): Promise<ChatFolder | null>
  /**
   * A chat was deleted: its sessions with every agent can go. Its folder goes to the Trash when the user said so
   * (`folder`); an empty one simply goes.
   */
  forget?(chat: string, options?: { folder?: boolean }): void
  /** The folders of a project's chats that agents left something in. */
  projectFolders?(project: string): Promise<ChatFolder[]>
  /** A project was deleted: each of its chats is deleted and forgotten as `forget` does, their folders going to the Trash when `folders`. */
  forgetProject?(project: string, options?: { folders?: boolean }): void
  /**
   * The chats with these agents, kept where they run, on any project: Sakura's are kept with the project
   * (`ProjectStorage.chats`). Absent, they are kept with Sakura's.
   */
  chats?: ChatSource
  /** A project moved to another place under a new id (`ProjectStorage.moveToAccount`): its chats, their sessions and folders follow it. */
  moveProject?(from: string, to: string): Promise<void>
}

/** The choice that is Sakura on Cherry Blossom's managed AI, beside the user's agents (`Settings.agent`). */
export const SAKURA_AGENT = "sakura"

let source: AgentSource | null = null
let unwatch: (() => void) | null = null

interface AgentsState {
  /** The agents the host found; null while it looks, and with no host. */
  agents: AgentInfo[] | null
}

export const useAgents = create<AgentsState>(() => ({ agents: null }))

/** The host's agents, or none: the panel is then Sakura on managed AI alone. */
export function connectAgents(next: AgentSource | null | undefined) {
  if ((next ?? null) === source) return
  unwatch?.()
  unwatch = null
  source = next ?? null
  if (useAgents.getState().agents !== null) useAgents.setState({ agents: null })
  // Connected while `App` renders: a list the host hands over at once lands after that render.
  const mine = source
  if (mine) unwatch = mine.watch((agents) => queueMicrotask(() => source === mine && useAgents.setState({ agents })))
}

export const agentSource = () => source

/**
 * The agent the panel sends to: the one the user picked, else the first ready one; null for Sakura
 * on managed AI (picked, or no host with agents). An agent picked and no longer ready is still the
 * one, so the panel can say what it needs.
 */
export function chosenAgent(picked: string | null, agents: AgentInfo[] | null): AgentInfo | null {
  if (!source || !agents?.length || picked === SAKURA_AGENT) return null
  return agents.find((a) => a.id === picked) ?? agents.find((a) => a.status === "ready") ?? agents[0]
}

/** The settings that pick an agent's model and what is set on it (`Settings`). */
export interface AgentPicks {
  agentModels: Record<string, string>
  agentEfforts: Record<string, string>
  agentFast: Record<string, boolean>
  agentCustomModels: Record<string, string[]>
  agentAccess: Record<string, AgentAccess>
}

/** Where an effort picked for one of an agent's models is kept (`Settings.agentEfforts`). */
export const agentModelKey = (agent: string, model: string) => `${agent}:${model}`

/** What an agent runs, as the user picked it. */
export interface AgentChoice {
  /** The listed model it runs: the one picked, else the agent's default (its first). */
  model?: AgentModel
  /** A model the user typed in, which the agent doesn't list, run instead. */
  custom?: string
  /** The effort it runs at: the one picked, else the model's default where known. */
  effort?: AgentEffort
  /** Fast mode, for a model that has one; null for one that hasn't. */
  fast: boolean | null
  /** How freely it works: the one picked, else `DEFAULT_AGENT_ACCESS`. */
  access: AgentAccess
  /** What goes in the request: only the model's settings the user picked, so the agent's own defaults stand for the rest, and its access. */
  request: Pick<AgentRequest, "model" | "effort" | "fast" | "access">
}

export function agentChoice(agent: AgentInfo, picks: AgentPicks): AgentChoice {
  const picked = picks.agentModels[agent.id]
  const listed = agent.models.find((m) => m.id === picked)
  const custom = !listed && picked && agent.customModels && picks.agentCustomModels[agent.id]?.includes(picked) ? picked : undefined
  const model = custom ? undefined : (listed ?? agent.models[0])
  const efforts = model?.efforts ?? []
  const chosen = model ? efforts.find((e) => e.id === picks.agentEfforts[agentModelKey(agent.id, model.id)]) : undefined
  const effort = chosen ?? efforts.find((e) => e.id === model?.defaultEffort)
  const fast = model?.fast ? !!picks.agentFast[agent.id] : null
  const access = AGENT_ACCESS.includes(picks.agentAccess[agent.id]) ? picks.agentAccess[agent.id] : DEFAULT_AGENT_ACCESS
  return {
    ...(model && { model }),
    ...(custom && { custom }),
    ...(effort && { effort }),
    fast,
    access,
    request: {
      ...((custom ?? listed?.id) && { model: custom ?? listed?.id }),
      ...(chosen && { effort: chosen.id }),
      ...(fast !== null && { fast }),
      access,
    },
  }
}
