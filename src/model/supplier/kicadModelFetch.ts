import { MAX_MODEL_FILE_BYTES } from "../../store/modelFiles"
import { KICAD_MODEL_ID } from "./kicadModel"

// One place for fetching a model of KiCad's 3D library, shared by the desktop main process and the
// self-hosted web server: the URL, the checks and the sentences shown to the user stay the same.

export const KICAD_MODEL_RAW_BASE = "https://gitlab.com/kicad/libraries/kicad-packages3D/-/raw"
export const KICAD_MODEL_TIMEOUT_MS = 60_000
export const KICAD_MODEL_STEP_MAGIC = "ISO-10303-21"

export const KICAD_MODEL_INVALID_ID_ERROR = "That isn't a model of KiCad's 3D library."
export const KICAD_MODEL_NOT_FOUND_ERROR = "KiCad's 3D library has no such model."
export const KICAD_MODEL_UNREACHABLE_ERROR =
  "KiCad's 3D library couldn't be reached. A model is kept once it has been drawn; connect to the internet to draw this one."
export const KICAD_MODEL_TOO_LARGE_ERROR = `The model is over ${MAX_MODEL_FILE_BYTES / 1024 / 1024} MB.`
export const KICAD_MODEL_NOT_STEP_ERROR = "KiCad's 3D library sent something that isn't a STEP file."
export const kicadModelUpstreamError = (status: number) =>
  `KiCad's 3D library answered with an error (${status}). Try again later.`

export type KicadModelFetch = (url: string, init: { signal: AbortSignal; headers?: Record<string, string> }) => Promise<Response>

export type KicadModelFetchErrorReason =
  | "invalid"
  | "not_found"
  | "unreachable"
  | "timeout"
  | "too_large"
  | "invalid_file"
  | "upstream"

export type KicadModelFetchResult =
  | { kind: "ok"; bytes: Uint8Array; etag?: string }
  | { kind: "not-modified"; etag?: string }
  | {
      kind: "error"
      reason: KicadModelFetchErrorReason
      error: string
      /** The upstream HTTP status when the library answered with one. */
      upstreamStatus?: number
    }

export interface KicadModelFetchOptions {
  fetch?: KicadModelFetch
  /** Ask only for a new copy when it differs from this ETag (`If-None-Match`); a 304 returns `not-modified`. */
  etag?: string
  timeoutMs?: number
}

/** True for an id of the form `<release>/<Library>.3dshapes/<file>.step` (or `.stp`). */
export function isKicadModelId(id: unknown): id is string {
  return typeof id === "string" && KICAD_MODEL_ID.test(id)
}

/** The upstream URL of a model, each segment of its id URL-encoded. */
export function kicadModelUrl(id: string): string {
  return `${KICAD_MODEL_RAW_BASE}/${id.split("/").map(encodeURIComponent).join("/")}`
}

function isTimeout(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    "name" in error &&
    ((error as { name?: unknown }).name === "TimeoutError" || (error as { name?: unknown }).name === "AbortError")
  )
}

/**
 * Fetch one model of KiCad's 3D library and validate it: an allowed id, a STEP file within the model
 * size limit, or a user-facing error sentence plus a reason for HTTP status mapping.
 */
export async function fetchKicadModel(id: string, options: KicadModelFetchOptions = {}): Promise<KicadModelFetchResult> {
  if (!isKicadModelId(id)) return { kind: "error", reason: "invalid", error: KICAD_MODEL_INVALID_ID_ERROR }
  const fetchImpl = options.fetch ?? (fetch as KicadModelFetch)
  const timeoutMs = options.timeoutMs ?? KICAD_MODEL_TIMEOUT_MS
  const headers: Record<string, string> = {}
  if (options.etag) headers["if-none-match"] = options.etag

  let response: Response
  try {
    response = await fetchImpl(kicadModelUrl(id), {
      signal: AbortSignal.timeout(timeoutMs),
      ...(Object.keys(headers).length ? { headers } : {}),
    })
  } catch (error) {
    const reason = isTimeout(error) ? "timeout" : "unreachable"
    return { kind: "error", reason, error: KICAD_MODEL_UNREACHABLE_ERROR }
  }

  if (response.status === 304) {
    const etag = response.headers.get("etag") ?? options.etag
    return etag ? { kind: "not-modified", etag } : { kind: "not-modified" }
  }
  if (response.status === 404) {
    return { kind: "error", reason: "not_found", error: KICAD_MODEL_NOT_FOUND_ERROR, upstreamStatus: 404 }
  }
  if (!response.ok) {
    return {
      kind: "error",
      reason: "upstream",
      error: kicadModelUpstreamError(response.status),
      upstreamStatus: response.status,
    }
  }
  if (Number(response.headers.get("content-length")) > MAX_MODEL_FILE_BYTES) {
    return { kind: "error", reason: "too_large", error: KICAD_MODEL_TOO_LARGE_ERROR }
  }

  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await response.arrayBuffer())
  } catch (error) {
    const reason = isTimeout(error) ? "timeout" : "unreachable"
    return { kind: "error", reason, error: KICAD_MODEL_UNREACHABLE_ERROR }
  }
  if (bytes.byteLength > MAX_MODEL_FILE_BYTES) {
    return { kind: "error", reason: "too_large", error: KICAD_MODEL_TOO_LARGE_ERROR }
  }
  if (new TextDecoder().decode(bytes.subarray(0, 64)).trimStart().slice(0, KICAD_MODEL_STEP_MAGIC.length) !== KICAD_MODEL_STEP_MAGIC) {
    return { kind: "error", reason: "invalid_file", error: KICAD_MODEL_NOT_STEP_ERROR }
  }
  const etag = response.headers.get("etag") ?? undefined
  return { kind: "ok", bytes, ...(etag ? { etag } : {}) }
}
