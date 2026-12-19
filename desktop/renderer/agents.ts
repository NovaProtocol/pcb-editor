import type { AgentSource, ChatSource } from "../../src"
import type { DesktopAgents, DesktopChats } from "../shared/api"

// The user's own agents as the editor's chat panel takes them (`AppProps.agents`): the main process
// finds and runs them (`main/agents/`), and their calls to Sakura's tools come back to this window,
// which runs them on its open project as Sakura's are run. So do their questions to the user before
// one of their own tools runs, which the panel asks. The chats with them are kept on this computer,
// on any project (`main/chats.ts`).

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))

/**
 * The chats with the user's agents, kept by the main process (`main/chats.ts`), so they are there when the app opens
 * again. Each window follows the others' saves, as it follows their edits.
 */
export function desktopChats(chats: DesktopChats): ChatSource {
  return {
    watch(projectId, listener, onError) {
      let closed = false
      let asked = 0
      const emit = () => {
        // Only the last answer counts: an earlier one landing after it would be behind.
        const ask = ++asked
        void chats.list(projectId).then(
          (list) => !closed && ask === asked && listener(list),
          (error: unknown) => !closed && ask === asked && onError(asError(error)),
        )
      }
      const off = chats.onChanged(projectId, emit)
      emit()
      return () => {
        closed = true
        off()
      }
    },
    load: (projectId, chatId) => chats.load(projectId, chatId),
    save: (projectId, chat) => chats.save(projectId, chat),
    remove: (projectId, chatId) => chats.remove(projectId, chatId),
  }
}

export function desktopAgents(api: DesktopAgents, chats: DesktopChats): AgentSource {
  return {
    watch(listener) {
      let live = true
      // None found, should the main process not answer: the panel is then Sakura's rather than waiting for agents.
      void api.list().then(
        (agents) => live && listener(agents),
        () => live && listener([]),
      )
      const off = api.onChanged((agents) => live && listener(agents))
      return () => {
        live = false
        off()
      }
    },
    refresh: () => void api.refresh(),
    async run(request, handlers) {
      // Unique across page loads: a turn of the page before a reload is never taken for one of this page's.
      const turn = `turn-${crypto.randomUUID()}`
      const calls = new Map<number, AbortController>()
      const asks = new Map<number, AbortController>()
      const stop = () => api.stop(turn)
      if (handlers.signal.aborted) return
      handlers.signal.addEventListener("abort", stop, { once: true })
      try {
        await api.run(turn, request, {
          onEvent: (event) => handlers.onEvent(event),
          async callTool(id, name, args) {
            const call = new AbortController()
            calls.set(id, call)
            try {
              return await handlers.callTool(name, args, AbortSignal.any([call.signal, handlers.signal]))
            } finally {
              calls.delete(id)
            }
          },
          onCancel: (id) => calls.get(id)?.abort(),
          async ask(id, ask) {
            const waiting = new AbortController()
            asks.set(id, waiting)
            try {
              return await handlers.ask(ask, AbortSignal.any([waiting.signal, handlers.signal]))
            } finally {
              asks.delete(id)
            }
          },
          onAskCancel: (id) => asks.get(id)?.abort(),
        })
      } catch (error) {
        if (!handlers.signal.aborted) handlers.onEvent({ type: "error", message: `The agent couldn't run: ${error instanceof Error ? error.message : String(error)}` })
      } finally {
        handlers.signal.removeEventListener("abort", stop)
        for (const call of calls.values()) call.abort()
        for (const waiting of asks.values()) waiting.abort()
      }
    },
    chatFolder: (chat) => api.folder(chat),
    forget: (chat, options) => api.forget(chat, !!options?.folder),
    projectFolders: (project) => api.projectFolders(project),
    forgetProject: (project, options) => api.forgetProject(project, !!options?.folders),
    chats: desktopChats(chats),
    moveProject: (from, to) => api.moveProject(from, to),
  }
}
