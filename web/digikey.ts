import type {
  DigiKeyProductResponse,
  DigiKeySearchResponse,
  DigiKeyStatus,
  DigiKeyLinkErrorBody,
} from "../src/model/digikey"
import {
  DigiKeyClientError,
  type DigiKeyBatchRecheckResponse,
  type DigiKeyLinkResponse,
  type DigiKeyPartRecheckResponse,
  type DigiKeyRelinkBoardResponse,
  type DigiKeyRelinkResponse,
  type DigiKeySource,
} from "../src/store/digikey"
import type { RepositoryPartEntry } from "../src/model/partsRepository"

async function jsonOf<T>(response: Response): Promise<T> {
  const text = await response.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    if (!response.ok) throw new DigiKeyClientError(response.status, `The server returned an invalid response (${response.status}).`, null)
    throw new DigiKeyClientError(response.status, "The server returned an invalid response.", null)
  }
  if (!response.ok) {
    const record = body && typeof body === "object" ? (body as Partial<DigiKeyLinkErrorBody>) : {}
    const message = typeof record.error === "string" ? record.error : `Request failed (${response.status})`
    throw new DigiKeyClientError(response.status, message, typeof record.code === "string" ? record.code : null, record.candidates)
  }
  return body as T
}

/** The web host's cached DigiKey data (`/api/digikey/*`), backed by `DATA_DIR/digikey`. */
export function serverDigiKey(): DigiKeySource {
  return {
    async status(signal) {
      const response = await fetch("/api/digikey/status", { signal, cache: "no-store" })
      return jsonOf<DigiKeyStatus>(response)
    },
    async search(query, options = {}) {
      const params = new URLSearchParams({ q: query })
      if (options.limit !== undefined) params.set("limit", String(options.limit))
      if (options.recheck) params.set("recheck", "true")
      const response = await fetch(`/api/digikey/search?${params}`, { signal: options.signal, cache: "no-store" })
      return jsonOf<DigiKeySearchResponse>(response)
    },
    async product(partNumber, options = {}) {
      const query = options.recheck ? "?recheck=true" : ""
      const response = await fetch(`/api/digikey/parts/${encodeURIComponent(partNumber)}${query}`, { signal: options.signal, cache: "no-store" })
      return jsonOf<DigiKeyProductResponse>(response)
    },
    async linkPart(partId, body, signal) {
      const response = await fetch(`/api/parts/${encodeURIComponent(partId)}/digikey`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal,
      })
      return jsonOf<DigiKeyLinkResponse>(response)
    },
    async recheckPart(partId, signal) {
      const response = await fetch(`/api/parts/${encodeURIComponent(partId)}/digikey/recheck`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        signal,
      })
      return jsonOf<DigiKeyPartRecheckResponse>(response)
    },
    async unlinkPart(partId, signal) {
      const response = await fetch(`/api/parts/${encodeURIComponent(partId)}/digikey`, { method: "DELETE", signal })
      return jsonOf<{ entry: RepositoryPartEntry }>(response)
    },
    async recheckBatch(repositoryPartIds, partNumbers, signal) {
      const body = { repositoryPartIds, ...(partNumbers && partNumbers.length ? { partNumbers } : {}) }
      const response = await fetch("/api/digikey/recheck", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal,
      })
      return jsonOf<DigiKeyBatchRecheckResponse>(response)
    },
    async relinkParts(body, signal) {
      const response = await fetch("/api/parts/relink", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal,
      })
      return jsonOf<DigiKeyRelinkResponse>(response)
    },
    async relinkBoard(body, signal) {
      const response = await fetch("/api/parts/relink-board", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal,
      })
      return jsonOf<DigiKeyRelinkBoardResponse>(response)
    },
    datasheetUrl(sha256) {
      return `/api/digikey/datasheets/${sha256}.pdf`
    },
  }
}
