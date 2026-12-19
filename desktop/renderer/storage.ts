import type { ProjectStorage } from "../../src/store/storage"
import { browserPresence } from "../../src/store/presence"
import type { DesktopProjects } from "../shared/api"

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))

/**
 * The editor's `ProjectStorage` on the projects folder the main process keeps (`main/projects.ts`).
 * Every window of the app, and every assistant's tool call, edits through it, so each window follows
 * the others' batches as it would a collaborator's: told that a project changed, it asks for what
 * came after the revision it holds.
 *
 * It keeps no Sakura chats: those are the account's. A project Sakura is asked about moves there
 * (`moveToAccount`, `main.tsx`); the chats with the user's agents are kept with the agents (`agents.ts`).
 */
export function desktopStorage(projects: DesktopProjects, moveToAccount?: ProjectStorage["moveToAccount"]): ProjectStorage {
  return {
    // The editor's copy for project files in a folder on this computer.
    location: "folder",
    watchList(listener, onError) {
      let closed = false
      const emit = () =>
        void projects.list().then(
          (list) => !closed && listener(list),
          (error: unknown) => !closed && onError(asError(error)),
        )
      const off = projects.onListChanged(emit)
      emit()
      return () => {
        closed = true
        off()
      }
    },
    load: (id) => projects.load(id),
    create: (record, dates) => projects.create(record, dates),
    push: (id, batch) => projects.push(id, batch),
    replace: (id, baseRevision, record) => projects.replace(id, baseRevision, record),
    remove: (id) => projects.remove(id),
    watchChanges(id, after, listener, onError) {
      let cursor = after
      let closed = false
      let running = false
      let again = false
      const deliver = async () => {
        if (closed) return
        if (running) {
          again = true
          return
        }
        running = true
        try {
          const event = await projects.since(id, cursor)
          if (closed || !event) return
          if (event.type === "batches") cursor = event.revision
          // After a reset or a deletion this copy loads the project again, or closes it: nothing more to follow.
          else closed = true
          listener(event)
        } catch (error) {
          if (!closed) onError(asError(error))
        } finally {
          running = false
          if (again && !closed) {
            again = false
            void deliver()
          }
        }
      }
      const off = projects.onChanged(id, () => void deliver())
      queueMicrotask(() => void deliver())
      return () => {
        closed = true
        off()
      }
    },
    // The app's windows see each other's faces and selections on a project, as a browser's tabs do.
    presence: browserPresence(),
    ...(moveToAccount && { moveToAccount }),
  }
}
