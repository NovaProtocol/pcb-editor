import type { RepositoryPartEntry } from "../src/model/partsRepository"
import type { PartsRepositorySource } from "../src/store/partsRepository"

async function jsonOf<T>(response: Response): Promise<T> {
  const text = await response.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    if (!response.ok) throw new Error(`The server returned an invalid response (${response.status}).`)
    throw new Error("The server returned an invalid response.")
  }
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string" ? (body as { error: string }).error : `Request failed (${response.status})`
    throw new Error(message)
  }
  return body as T
}

/** The web host's shared parts repository, served from `DATA_DIR/parts-repository.json`. */
export function serverPartsRepository(): PartsRepositorySource {
  return {
    async list(signal) {
      const response = await fetch("/api/parts", { signal, cache: "no-store" })
      return jsonOf<RepositoryPartEntry[]>(response)
    },
    async save(entry) {
      const response = await fetch(`/api/parts/${encodeURIComponent(entry.id)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(entry),
      })
      return jsonOf<RepositoryPartEntry>(response)
    },
    async remove(id) {
      const response = await fetch(`/api/parts/${encodeURIComponent(id)}`, { method: "DELETE" })
      if (response.status === 404) return
      await jsonOf<{ ok: true }>(response)
    },
  }
}
