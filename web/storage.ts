import type {
  ChangesEvent,
  OutgoingBatch,
  ProjectRecord,
  ProjectStorage,
  PushOutcome,
  SaveOutcome,
  StoredProject,
  StoredProjectSummary,
} from "../src/store/storage"

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))

async function jsonOf<T>(response: Response): Promise<T> {
  const text = await response.text()
  let body: unknown
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    throw new Error(`The server returned an invalid response (${response.status}).`)
  }
  if (!response.ok && body && typeof body === "object" && "ok" in body) return body as T
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string" ? (body as { error: string }).error : `Request failed (${response.status})`
    throw new Error(message)
  }
  return body as T
}

const projectUrl = (id: string) => `/api/projects/${encodeURIComponent(id)}`

/**
 * The server's projects: the editor's own storage API, with the project files kept under
 * `DATA_DIR/projects` by the server process. List and per-project changes are polled once a second,
 * which is quick enough for one person and keeps the client independent of long-lived connections
 * through the proxy.
 */
export function serverProjectStorage(): ProjectStorage {
  return {
    location: "server",
    installedApp: false,
    async list() {
      const response = await fetch("/api/projects", { cache: "no-store" })
      return jsonOf<StoredProjectSummary[]>(response)
    },
    watchList(listener, onError) {
      let closed = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const poll = async () => {
        try {
          const response = await fetch("/api/projects")
          const projects = await jsonOf<StoredProjectSummary[]>(response)
          if (!closed) listener(projects)
        } catch (error) {
          if (!closed) onError(asError(error))
        } finally {
          if (!closed) timer = setTimeout(() => void poll(), 1000)
        }
      }
      void poll()
      return () => {
        closed = true
        if (timer) clearTimeout(timer)
      }
    },
    async load(id) {
      const response = await fetch(projectUrl(id))
      if (response.status === 404) return null
      if (!response.ok) await jsonOf<never>(response)
      return (await response.json()) as StoredProject | null
    },
    async create(record, dates) {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ record, dates }),
      })
      return jsonOf<{ id: string; revision: number }>(response)
    },
    async push(id, batch: OutgoingBatch) {
      const response = await fetch(`${projectUrl(id)}/push`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(batch),
      })
      return jsonOf<PushOutcome>(response)
    },
    async replace(id, baseRevision, record: ProjectRecord) {
      const response = await fetch(projectUrl(id), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseRevision, record }),
      })
      return jsonOf<SaveOutcome>(response)
    },
    async changes(id, after) {
      const response = await fetch(`${projectUrl(id)}/changes?after=${after}`, { cache: "no-store" })
      return jsonOf<ChangesEvent | null>(response)
    },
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
          const response = await fetch(`${projectUrl(id)}/changes?after=${cursor}`)
          const event = await jsonOf<ChangesEvent | null>(response)
          if (closed || !event) return
          if (event.type === "batches") cursor = event.revision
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
      void deliver()
      const timer = setInterval(() => void deliver(), 1000)
      return () => {
        closed = true
        clearInterval(timer)
      }
    },
    async remove(id) {
      const response = await fetch(projectUrl(id), { method: "DELETE" })
      if (response.status === 404) return
      await jsonOf<{ ok: true }>(response)
    },
  }
}
