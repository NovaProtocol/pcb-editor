import { applyChanges, readChanges, type Change } from "@cherryblossom/project-changes"
import type { OutgoingBatch, ProjectRecord, StoredProject } from "../../../src"
import type { BatchPayload, DesignChanges, DesignGet, StorageId, WholePayload } from "./api"

// A project too large for its row is kept by the hosted app's backend as a file and a log: its document as it was at
// one revision, and the batches logged since. This is the client's side of that, as the hosted app's pages have it, so
// the editor never sees it: a load hands back the document at its revision, as for a project kept in its row, and a
// write too large to send as text goes as an upload that the write names. Files and uploads are gzipped JSON.

/** The reads and the upload URL a load and a write need. */
export interface DesignCalls {
  get(id: string): Promise<DesignGet | null>
  changes(id: string, after: number): Promise<DesignChanges>
  uploadUrl(): Promise<string>
}

/** The most a batch may carry as text, in UTF-8 bytes as the server counts them: over it, it goes as an upload. */
export const MAX_BATCH_TEXT_BYTES = 700_000

/** A whole document over this many bytes is uploaded rather than sent: the server asks for anything larger as an upload. */
export const MAX_WHOLE_TEXT_BYTES = 3 * 1024 * 1024

const encoder = new TextEncoder()
const byteLength = (text: string) => encoder.encode(text).byteLength

async function gzip(text: string): Promise<Blob> {
  return await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).blob()
}

/** How long a project file may take to download before the read fails (and is tried again). */
const FETCH_TIMEOUT_MS = 120_000

async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`Couldn't read a project file (${response.status}).`)
  return await response.arrayBuffer()
}

async function gunzip(bytes: ArrayBuffer): Promise<string> {
  return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
}

/** The text of a gzipped file at `url`: a project's file, a version's. */
export async function fetchGzipText(url: string): Promise<string> {
  return await gunzip(await fetchBytes(url))
}

/** Upload `text` gzipped, for the write that names it next. */
export async function uploadText(calls: Pick<DesignCalls, "uploadUrl">, text: string): Promise<{ storageId: StorageId; size: number }> {
  const url = await calls.uploadUrl()
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/gzip" }, body: await gzip(text) })
  if (!response.ok) throw new Error(`Couldn't upload the project (${response.status}).`)
  const { storageId } = (await response.json()) as { storageId: StorageId }
  return { storageId, size: byteLength(text) }
}

/**
 * A batch from the log as the editor applies it. An uploaded one is read from its file with no cap on its number of
 * changes, and as nothing when it is not changes at all, as the server reads it, so every copy holds the same project. A
 * file that can't be had throws: that is not the batch, and the read is tried again.
 */
export async function batchChanges(batch: { changes: string | null; url?: string }): Promise<Change[] | null> {
  if (batch.changes !== null) return JSON.parse(batch.changes) as Change[]
  if (!batch.url) return null
  const bytes = await fetchBytes(batch.url)
  try {
    return readChanges(await gunzip(bytes), Number.POSITIVE_INFINITY) ?? []
  } catch {
    return []
  }
}

/** Tries before a load gives up on a log that keeps moving past the file it read. */
const LOAD_TRIES = 3

/** A project as the editor loads it: the document at its revision, built from its file and log where it is kept so. */
export async function loadDesign(calls: DesignCalls, id: string): Promise<StoredProject | null> {
  for (let attempt = 0; attempt < LOAD_TRIES; attempt++) {
    const got = await calls.get(id)
    if (!got) return null
    const { id: projectId, revision, formatVersion, role, createdAt, updatedAt } = got
    const rest = { id: projectId, revision, formatVersion, role, createdAt, updatedAt }
    if (got.content !== undefined) return { ...rest, content: got.content }
    const base = got.base
    if (!base) throw new Error("The project's document is missing.")
    let text: string
    try {
      text = base.text ?? (await fetchGzipText(base.url!))
    } catch (error) {
      if (attempt + 1 < LOAD_TRIES) continue
      throw error
    }
    const file = JSON.parse(text) as { project?: object }
    const built = await applyLog(calls, id, file.project ?? {}, base.revision, got.revision)
    if (built) return { ...rest, content: JSON.stringify({ ...file, project: built }) }
  }
  throw new Error("Couldn't load the project: it kept changing as it was read. Try again.")
}

/** `project`, the document at `after`, with the log's batches up to `upto` applied; null when the log no longer reaches back to it. */
async function applyLog(calls: DesignCalls, id: string, project: object, after: number, upto: number): Promise<object | null> {
  let at = after
  while (at < upto) {
    const page = await calls.changes(id, at)
    if (!page.ok) throw new Error(page.reason === "not_found" ? "The project is gone." : "Signed out while loading the project.")
    if (page.reset || !page.batches.length) return null
    for (const batch of page.batches) {
      if (batch.revision > upto) break
      const changes = await batchChanges(batch)
      // A whole write inside the span: the file read is not this document's any more.
      if (changes === null) return null
      project = applyChanges(project, changes)
      at = batch.revision
    }
  }
  return project
}

/** Uploads of batches whose push has not been answered, by copy and batch number: a resent push names the same upload. */
const uploadedBatches = new Map<string, Promise<BatchPayload>>()
const MAX_REMEMBERED_UPLOADS = 64

/**
 * Send a batch with `send`: as text, or, too large for a log row, uploaded first (once per batch, however often it is
 * resent). An upload the server would not take (`invalid`: named long after it was made) is made once more.
 */
export async function pushBatch<R extends { ok: boolean; reason?: string }>(calls: Pick<DesignCalls, "uploadUrl">, batch: OutgoingBatch, send: (payload: BatchPayload) => Promise<R>): Promise<R> {
  const key = `${batch.clientId}:${batch.batch}`
  for (let attempt = 0; ; attempt++) {
    let payload = uploadedBatches.get(key)
    if (!payload) {
      payload = batchPayload(calls, batch)
      uploadedBatches.set(key, payload)
      if (uploadedBatches.size > MAX_REMEMBERED_UPLOADS) uploadedBatches.delete(uploadedBatches.keys().next().value!)
    }
    let resolved: BatchPayload
    try {
      resolved = await payload
    } catch (error) {
      uploadedBatches.delete(key)
      throw error
    }
    // A push that throws (its answer lost) keeps the upload for the resend.
    const sent = await send(resolved)
    uploadedBatches.delete(key)
    if (sent.ok || sent.reason !== "invalid" || attempt > 0 || !("changesFile" in resolved)) return sent
  }
}

async function batchPayload(calls: Pick<DesignCalls, "uploadUrl">, batch: OutgoingBatch): Promise<BatchPayload> {
  const text = JSON.stringify(batch.changes)
  if (byteLength(text) <= MAX_BATCH_TEXT_BYTES) return { changes: text }
  const { storageId, size } = await uploadText(calls, text)
  return { changesFile: storageId, bytes: size }
}

/** A record's listing without its document: what a create or a replace sends beside the document. */
export const listingOf = ({ name, description, componentCount, formatVersion }: ProjectRecord) => ({ name, description, componentCount, formatVersion })

/**
 * Send a whole document with `send`: as text when it may fit a row, and again as an upload when the server asks for one
 * (`upload`) or when it is too large to try. An upload the server would not take (`invalid`) is made once more.
 */
export async function sendWhole<R extends { ok: boolean; reason?: string }>(
  calls: Pick<DesignCalls, "uploadUrl">,
  record: ProjectRecord,
  send: (payload: WholePayload) => Promise<R>,
): Promise<Exclude<R, { reason: "upload" | "invalid" }>> {
  type Answer = Exclude<R, { reason: "upload" | "invalid" }>
  const { content } = record
  if (byteLength(content) <= MAX_WHOLE_TEXT_BYTES) {
    const sent = await send({ content })
    if (sent.ok || sent.reason !== "upload") return sent as Answer
  }
  for (let attempt = 0; ; attempt++) {
    const { storageId, size } = await uploadText(calls, content)
    const sent = await send({ upload: storageId, size })
    if (sent.ok || sent.reason !== "invalid" || attempt > 0) {
      if (!sent.ok && (sent.reason === "invalid" || sent.reason === "upload")) throw new Error("Couldn't save the project: its upload was not taken. Try again.")
      return sent as Answer
    }
  }
}
