import { contextBridge, ipcRenderer } from "electron"
import type { AgentEvent, AgentToolResult } from "../../src/ai/agents"
import { CHANNELS, type AgentTurnHandlers, type DesktopApi, type ToolCallRequest } from "../shared/api"

// `window.desktop`: what a page of the app may ask of the main process, and nothing more. The
// pages run sandboxed, with no Node of their own.

const changeListeners = new Map<string, Set<() => void>>()
ipcRenderer.on(CHANNELS.changed, (_event, id: string) => changeListeners.get(id)?.forEach((listener) => listener()))

// Each request to an agent, by its turn id: where its events and tool calls go.
const turns = new Map<string, AgentTurnHandlers>()
ipcRenderer.on(CHANNELS.agentEvent, (_event, turn: string, event: AgentEvent) => turns.get(turn)?.onEvent(event))
ipcRenderer.on(CHANNELS.agentToolCall, (_event, turn: string, id: number, name: string, args: Record<string, unknown>) => {
  const handlers = turns.get(turn)
  const failed = (message: string): AgentToolResult => ({ content: [{ type: "text", text: message }], isError: true })
  if (!handlers) return ipcRenderer.send(CHANNELS.agentToolResult, id, failed("This chat isn't open any more."))
  handlers.callTool(id, name, args).then(
    (result) => ipcRenderer.send(CHANNELS.agentToolResult, id, result),
    (error: unknown) => ipcRenderer.send(CHANNELS.agentToolResult, id, failed(error instanceof Error ? error.message : String(error))),
  )
})
ipcRenderer.on(CHANNELS.agentToolCancel, (_event, turn: string, id: number) => turns.get(turn)?.onCancel(id))

const api: DesktopApi = {
  platform: process.platform,
  projects: {
    list: () => ipcRenderer.invoke(CHANNELS.list),
    load: (id) => ipcRenderer.invoke(CHANNELS.load, id),
    create: (record, dates) => ipcRenderer.invoke(CHANNELS.create, record, dates),
    push: (id, batch) => ipcRenderer.invoke(CHANNELS.push, id, batch),
    replace: (id, baseRevision, record) => ipcRenderer.invoke(CHANNELS.replace, id, baseRevision, record),
    remove: (id) => ipcRenderer.invoke(CHANNELS.remove, id),
    since: (id, after) => ipcRenderer.invoke(CHANNELS.since, id, after),
    onListChanged(listener) {
      const handler = () => listener()
      ipcRenderer.on(CHANNELS.listChanged, handler)
      return () => void ipcRenderer.off(CHANNELS.listChanged, handler)
    },
    onChanged(id, listener) {
      const set = changeListeners.get(id) ?? new Set()
      changeListeners.set(id, set)
      // Wrapped, so the same listener added twice is two subscriptions, as each `watchChanges` is.
      const own = () => listener()
      set.add(own)
      return () => {
        set.delete(own)
        if (!set.size) changeListeners.delete(id)
      }
    },
  },
  tools: {
    onCall(run) {
      ipcRenderer.on(CHANNELS.toolCall, (_event, call: ToolCallRequest) => {
        run(call).then(
          (result) => ipcRenderer.send(CHANNELS.toolResult, call.id, result),
          (error: unknown) => ipcRenderer.send(CHANNELS.toolResult, call.id, { error: error instanceof Error ? error.message : String(error) }),
        )
      })
      ipcRenderer.send(CHANNELS.toolsReady)
    },
    onCancel(listener) {
      ipcRenderer.on(CHANNELS.toolCancel, (_event, id: number) => listener(id))
    },
    saveExport: (name, bytes) => ipcRenderer.invoke(CHANNELS.saveExport, name, bytes),
  },
  connect: {
    info: () => ipcRenderer.invoke(CHANNELS.connectInfo),
    setEnabled: (enabled) => ipcRenderer.invoke(CHANNELS.connectEnable, enabled),
    addToClaudeDesktop: () => ipcRenderer.invoke(CHANNELS.connectClaudeDesktop),
    copy: (text) => ipcRenderer.send(CHANNELS.copy, text),
  },
  models: {
    kicad: (id) => ipcRenderer.invoke(CHANNELS.kicadModel, id),
  },
  agents: {
    list: () => ipcRenderer.invoke(CHANNELS.agentsList),
    refresh: () => ipcRenderer.invoke(CHANNELS.agentsRefresh),
    onChanged(listener) {
      const handler = (_event: unknown, agents: Parameters<typeof listener>[0]) => listener(agents)
      ipcRenderer.on(CHANNELS.agentsChanged, handler)
      return () => void ipcRenderer.off(CHANNELS.agentsChanged, handler)
    },
    async run(turn, request, handlers) {
      turns.set(turn, handlers)
      try {
        await ipcRenderer.invoke(CHANNELS.agentRun, turn, request)
      } finally {
        if (turns.get(turn) === handlers) turns.delete(turn)
      }
    },
    stop: (turn) => ipcRenderer.send(CHANNELS.agentStop, turn),
    forget: (chat) => ipcRenderer.send(CHANNELS.agentForget, chat),
  },
  account: {
    state: () => ipcRenderer.invoke(CHANNELS.accountState),
    signIn: () => ipcRenderer.invoke(CHANNELS.accountSignIn),
    signOut: () => ipcRenderer.invoke(CHANNELS.accountSignOut),
    accessToken: (force) => ipcRenderer.invoke(CHANNELS.accountToken, !!force),
    onChanged(listener) {
      const handler = (_event: unknown, state: Parameters<typeof listener>[0]) => listener(state)
      ipcRenderer.on(CHANNELS.accountChanged, handler)
      return () => void ipcRenderer.off(CHANNELS.accountChanged, handler)
    },
  },
  telemetry: {
    info: () => ipcRenderer.invoke(CHANNELS.telemetryInfo),
    onChanged(listener) {
      const handler = (_event: unknown, info: Parameters<typeof listener>[0]) => listener(info)
      ipcRenderer.on(CHANNELS.telemetryChanged, handler)
      return () => void ipcRenderer.off(CHANNELS.telemetryChanged, handler)
    },
  },
  updates: {
    status: () => ipcRenderer.invoke(CHANNELS.updatesStatus),
    check: () => ipcRenderer.send(CHANNELS.updatesCheck),
    restart: () => ipcRenderer.send(CHANNELS.updatesAct, "restart"),
    download: () => ipcRenderer.send(CHANNELS.updatesAct, "download"),
    onChanged(listener) {
      const handler = (_event: unknown, status: Parameters<typeof listener>[0]) => listener(status)
      ipcRenderer.on(CHANNELS.updatesChanged, handler)
      return () => void ipcRenderer.off(CHANNELS.updatesChanged, handler)
    },
  },
  openExternal: (url) => ipcRenderer.send(CHANNELS.openExternal, url),
  onNavigate(listener) {
    const handler = (_event: unknown, path: string) => listener(path)
    ipcRenderer.on(CHANNELS.navigate, handler)
    return () => void ipcRenderer.off(CHANNELS.navigate, handler)
  },
}

contextBridge.exposeInMainWorld("desktop", api)
