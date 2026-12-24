import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  fetchKicadModel,
  isKicadModelId,
  KICAD_MODEL_INVALID_ID_ERROR,
  type KicadModelFetch,
  type KicadModelFetchErrorReason,
} from "../../src/model/supplier/kicadModelFetch"

// KiCad's 3D models for the self-hosted web server: each STEP file is fetched once from KiCad's
// repository and kept under DATA_DIR/kicad-models, the same release/3dshapes layout as the desktop
// app. A daily check follows each cached release's GitLab tag commit and revalidates only the
// cached files of releases whose commit changed, with If-None-Match.

export const DEFAULT_DAILY_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
const GITLAB_TAG_BASE = "https://gitlab.com/api/v4/projects/kicad%2Flibraries%2Fkicad-packages3D/repository/tags"

export interface KicadReleaseState {
  refCommit?: string
  checkedAt?: number
  etags?: Record<string, string>
}

export interface KicadModelsState {
  lastCheckAt?: number
  lastSuccessAt?: number
  lastError?: string | null
  releases: Record<string, KicadReleaseState>
}

export type KicadModelOutcome =
  | { bytes: Uint8Array }
  | { error: string; reason: KicadModelFetchErrorReason; upstreamStatus?: number }

export interface KicadReleaseStatus {
  refCommit: string | null
  checkedAt: number | null
  cachedCount: number
  cachedBytes: number
}

export interface KicadModelsStatus {
  lastCheckAt: number | null
  lastSuccessAt: number | null
  lastError: string | null
  cachedCount: number
  cachedBytes: number
  releases: Record<string, KicadReleaseStatus>
}

export interface KicadCheckResult {
  ran: boolean
  success: boolean
  releases: string[]
  errors: string[]
  baselined: string[]
  updated: string[]
  unchanged: string[]
}

export interface KicadModelCacheOptions {
  /** Persistent data directory (`DATA_DIR`); models go under `kicad-models/`, state in `kicad-models-state.json`. */
  dataDir: string
  fetch?: KicadModelFetch
  now?: () => number
  /** How often the daily check is due; 24 hours by default. */
  intervalMs?: number
  timeoutMs?: number
  log?: (message: string) => void
}

interface CachedModel {
  id: string
  file: string
  bytes: number
}

let tempCounter = 0

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

async function atomicWrite(file: string, data: Uint8Array | string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.${++tempCounter}.tmp`
  try {
    await writeFile(temp, data)
    await rename(temp, file)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

function normalizeState(raw: unknown): KicadModelsState {
  const state: KicadModelsState = { releases: {} }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return state
  const value = raw as Record<string, unknown>
  if (typeof value.lastCheckAt === "number" && Number.isFinite(value.lastCheckAt)) state.lastCheckAt = value.lastCheckAt
  if (typeof value.lastSuccessAt === "number" && Number.isFinite(value.lastSuccessAt)) state.lastSuccessAt = value.lastSuccessAt
  if (typeof value.lastError === "string") state.lastError = value.lastError
  else if (value.lastError === null) state.lastError = null
  if (value.releases && typeof value.releases === "object" && !Array.isArray(value.releases)) {
    for (const [release, rawRelease] of Object.entries(value.releases as Record<string, unknown>)) {
      if (!rawRelease || typeof rawRelease !== "object" || Array.isArray(rawRelease)) continue
      const source = rawRelease as Record<string, unknown>
      const entry: KicadReleaseState = {}
      if (typeof source.refCommit === "string") entry.refCommit = source.refCommit
      if (typeof source.checkedAt === "number" && Number.isFinite(source.checkedAt)) entry.checkedAt = source.checkedAt
      if (source.etags && typeof source.etags === "object" && !Array.isArray(source.etags)) {
        const etags: Record<string, string> = {}
        for (const [id, etag] of Object.entries(source.etags as Record<string, unknown>)) {
          if (typeof etag === "string") etags[id] = etag
        }
        if (Object.keys(etags).length) entry.etags = etags
      }
      state.releases[release] = entry
    }
  }
  return state
}

export class KicadModelCache {
  readonly dataDir: string
  readonly cacheDir: string
  readonly stateFile: string
  private readonly fetchImpl: KicadModelFetch | undefined
  private readonly now: () => number
  private readonly intervalMs: number
  private readonly timeoutMs: number
  private readonly log: (message: string) => void
  private readonly pending = new Map<string, Promise<KicadModelOutcome>>()
  private stateQueue: Promise<unknown> = Promise.resolve()
  private activeCheck: Promise<KicadCheckResult> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private scheduleToken = 0

  constructor(options: KicadModelCacheOptions) {
    this.dataDir = options.dataDir
    this.cacheDir = path.join(options.dataDir, "kicad-models")
    this.stateFile = path.join(options.dataDir, "kicad-models-state.json")
    this.fetchImpl = options.fetch
    this.now = options.now ?? (() => Date.now())
    this.intervalMs = options.intervalMs ?? DEFAULT_DAILY_CHECK_INTERVAL_MS
    this.timeoutMs = options.timeoutMs ?? 60_000
    this.log = options.log ?? ((message) => console.log(message))
  }

  /** A cached or freshly fetched model by `<release>/<Library>.3dshapes>/<file>.step` id. */
  get(id: string): Promise<KicadModelOutcome> {
    let outcome = this.pending.get(id)
    if (!outcome) {
      outcome = this.getModel(id).finally(() => {
        if (this.pending.get(id) === outcome) this.pending.delete(id)
      })
      this.pending.set(id, outcome)
    }
    return outcome
  }

  private async getModel(id: string): Promise<KicadModelOutcome> {
    if (!isKicadModelId(id)) return { error: KICAD_MODEL_INVALID_ID_ERROR, reason: "invalid" }
    const file = path.join(this.cacheDir, ...id.split("/"))
    try {
      return { bytes: await readFile(file) }
    } catch {
      // Not cached yet.
    }
    const fetched = await fetchKicadModel(id, { fetch: this.fetchImpl, timeoutMs: this.timeoutMs })
    if (fetched.kind === "error") {
      return {
        error: fetched.error,
        reason: fetched.reason,
        ...(fetched.upstreamStatus !== undefined ? { upstreamStatus: fetched.upstreamStatus } : {}),
      }
    }
    if (fetched.kind === "not-modified") {
      return { error: "KiCad's 3D library didn't send the model.", reason: "upstream" }
    }
    try {
      await atomicWrite(file, fetched.bytes)
      try {
        await this.updateEtag(id, fetched.etag)
      } catch (error) {
        this.log(`KiCad model state update failed for ${id}: ${messageOf(error)}`)
      }
    } catch (error) {
      // Sent to the editor this time anyway; fetched again next time.
      this.log(`KiCad model cache write failed for ${id}: ${messageOf(error)}`)
    }
    return { bytes: fetched.bytes }
  }

  /** Read-only status for verification. */
  async status(): Promise<KicadModelsStatus> {
    const state = await this.loadState()
    const scanned = await this.scanCache()
    const names = new Set([...Object.keys(state.releases), ...scanned.keys()])
    const releases: Record<string, KicadReleaseStatus> = {}
    let cachedCount = 0
    let cachedBytes = 0
    for (const release of [...names].sort()) {
      const models = scanned.get(release) ?? []
      const bytes = models.reduce((sum, model) => sum + model.bytes, 0)
      cachedCount += models.length
      cachedBytes += bytes
      const meta = state.releases[release] ?? {}
      releases[release] = {
        refCommit: meta.refCommit ?? null,
        checkedAt: meta.checkedAt ?? null,
        cachedCount: models.length,
        cachedBytes: bytes,
      }
    }
    return {
      lastCheckAt: state.lastCheckAt ?? null,
      lastSuccessAt: state.lastSuccessAt ?? null,
      lastError: state.lastError ?? null,
      cachedCount,
      cachedBytes,
      releases,
    }
  }

  /** Run a check only when one has never run or the interval has passed since the last one. */
  async maybeCheck(intervalMs = this.intervalMs): Promise<KicadCheckResult> {
    const state = await this.loadState()
    const last = state.lastCheckAt
    if (typeof last === "number" && this.now() - last < intervalMs) return this.skipped()
    return this.checkNow()
  }

  /** Force a daily differential check now. Callers asking at once share one run. */
  checkNow(): Promise<KicadCheckResult> {
    if (this.activeCheck) return this.activeCheck
    const check = this.runCheck().finally(() => {
      if (this.activeCheck === check) this.activeCheck = null
    })
    this.activeCheck = check
    return check
  }

  /**
   * Schedule one check at the next due time and then one every interval after each check, so a
   * restart before the next check waits only the remaining time instead of drifting a full interval.
   */
  schedule(options: { intervalMs?: number } = {}): () => void {
    this.stop()
    const interval = options.intervalMs ?? this.intervalMs
    const token = ++this.scheduleToken

    const arm = async (justRan: boolean): Promise<void> => {
      if (token !== this.scheduleToken) return
      let state: KicadModelsState
      try {
        state = await this.loadState()
      } catch {
        state = { releases: {} }
      }
      if (token !== this.scheduleToken) return
      const now = this.now()
      const last = state.lastCheckAt
      let dueAt: number
      if (typeof last === "number") dueAt = last + interval
      else dueAt = justRan ? now + interval : now
      // If a check finished without advancing lastCheckAt (for example a failed state write), wait a
      // full interval rather than retrying in a tight loop.
      if (justRan && dueAt <= now) dueAt = now + interval
      const delay = Math.max(0, dueAt - now)
      if (delay > 0) {
        this.timer = setTimeout(() => {
          if (token !== this.scheduleToken) return
          this.timer = null
          void arm(false)
        }, delay)
        return
      }
      try {
        await this.maybeCheck(interval)
      } catch (error) {
        this.log(`KiCad 3D model check failed: ${messageOf(error)}`)
      }
      if (token === this.scheduleToken) void arm(true)
    }

    void arm(false)
    return () => this.stop()
  }

  stop(): void {
    this.scheduleToken += 1
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private skipped(): KicadCheckResult {
    return { ran: false, success: false, releases: [], errors: [], baselined: [], updated: [], unchanged: [] }
  }

  private async runCheck(): Promise<KicadCheckResult> {
    const now = this.now()
    const result: KicadCheckResult = { ran: true, success: false, releases: [], errors: [], baselined: [], updated: [], unchanged: [] }
    try {
      const scanned = await this.scanCache()
      const releases = [...scanned.keys()].sort()
      result.releases = releases
      const snapshot = await this.loadState()
      for (const release of releases) {
        const models = scanned.get(release) ?? []
        const releaseState = snapshot.releases[release] ?? {}
        let commit: string
        try {
          commit = await this.tagCommit(release)
        } catch (error) {
          const message = `KiCad 3D models for ${release}: ${messageOf(error)}`
          result.errors.push(message)
          this.log(message)
          continue
        }

        if (!releaseState.refCommit) {
          await this.mutateState((state) => {
            const entry = (state.releases[release] ??= {})
            entry.refCommit = commit
            entry.checkedAt = now
          })
          result.baselined.push(release)
          this.log(`KiCad 3D models: ${release} baselined at ${commit.slice(0, 12)} (no models downloaded)`)
          continue
        }

        if (releaseState.refCommit === commit) {
          await this.mutateState((state) => {
            const entry = (state.releases[release] ??= {})
            entry.checkedAt = now
          })
          result.unchanged.push(release)
          this.log(`KiCad 3D models: ${release} unchanged at ${commit.slice(0, 12)}`)
          continue
        }

        let replaced = 0
        let notModified = 0
        let failed = 0
        const etagUpdates: { id: string; etag: string | undefined }[] = []
        for (const model of models) {
          const storedEtag = releaseState.etags?.[model.id]
          const fetched = await fetchKicadModel(model.id, {
            fetch: this.fetchImpl,
            timeoutMs: this.timeoutMs,
            ...(storedEtag ? { etag: storedEtag } : {}),
          })
          if (fetched.kind === "not-modified") {
            notModified++
            if (fetched.etag && fetched.etag !== storedEtag) etagUpdates.push({ id: model.id, etag: fetched.etag })
            continue
          }
          if (fetched.kind === "error") {
            failed++
            const message = `${model.id}: ${fetched.error}`
            result.errors.push(message)
            continue
          }
          try {
            await atomicWrite(model.file, fetched.bytes)
            replaced++
            etagUpdates.push({ id: model.id, etag: fetched.etag })
          } catch (error) {
            failed++
            const message = `${model.id}: couldn't replace the cached model (${messageOf(error)}).`
            result.errors.push(message)
          }
        }

        await this.mutateState((state) => {
          const entry = (state.releases[release] ??= {})
          if (etagUpdates.length) {
            const etags = { ...(entry.etags ?? {}) }
            for (const update of etagUpdates) {
              if (update.etag) etags[update.id] = update.etag
              else delete etags[update.id]
            }
            if (Object.keys(etags).length) entry.etags = etags
            else delete entry.etags
          }
          if (failed === 0) {
            entry.refCommit = commit
            entry.checkedAt = now
          }
        })
        if (failed === 0) {
          result.updated.push(release)
          this.log(
            `KiCad 3D models: ${release} updated ${releaseState.refCommit.slice(0, 12)} -> ${commit.slice(0, 12)} (${replaced} replaced, ${notModified} unchanged)`,
          )
        } else {
          this.log(
            `KiCad 3D models: ${release} update incomplete ${releaseState.refCommit.slice(0, 12)} -> ${commit.slice(0, 12)} (${replaced} replaced, ${notModified} unchanged, ${failed} failed)`,
          )
        }
      }
      result.success = result.errors.length === 0
      return result
    } catch (error) {
      result.errors.push(messageOf(error))
      this.log(`KiCad 3D model check failed: ${messageOf(error)}`)
      return result
    } finally {
      result.success = result.errors.length === 0
      try {
        await this.mutateState((state) => {
          state.lastCheckAt = now
          if (result.errors.length === 0) {
            state.lastSuccessAt = now
            state.lastError = null
          } else {
            state.lastError = result.errors.join("; ")
          }
        })
      } catch (error) {
        this.log(`KiCad 3D model state save failed: ${messageOf(error)}`)
      }
      if (result.releases.length) {
        this.log(
          `KiCad 3D model check done: ${result.releases.length} release(s), ${result.baselined.length} baselined, ${result.updated.length} updated, ${result.unchanged.length} unchanged${result.errors.length ? `, ${result.errors.length} error(s)` : ""}`,
        )
      }
    }
  }

  private async tagCommit(release: string): Promise<string> {
    const fetchImpl = this.fetchImpl ?? (fetch as KicadModelFetch)
    const response = await fetchImpl(`${GITLAB_TAG_BASE}/${encodeURIComponent(release)}`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) throw new Error(`GitLab tag request answered with an error (${response.status}).`)
    const body = (await response.json()) as { commit?: { id?: unknown } }
    const commit = body?.commit?.id
    if (typeof commit !== "string" || !commit) throw new Error("GitLab tag response has no commit id.")
    return commit
  }

  private async loadState(): Promise<KicadModelsState> {
    try {
      return normalizeState(JSON.parse(await readFile(this.stateFile, "utf8")))
    } catch {
      return { releases: {} }
    }
  }

  private async saveState(state: KicadModelsState): Promise<void> {
    await atomicWrite(this.stateFile, `${JSON.stringify(state, null, 2)}\n`)
  }

  private mutateState(mutate: (state: KicadModelsState) => void): Promise<KicadModelsState> {
    let result!: KicadModelsState
    const run = this.stateQueue.then(async () => {
      const state = await this.loadState()
      mutate(state)
      await this.saveState(state)
      result = state
    })
    this.stateQueue = run.catch(() => {})
    return run.then(() => result)
  }

  private async updateEtag(id: string, etag: string | undefined): Promise<void> {
    const release = id.split("/")[0]
    await this.mutateState((state) => {
      const entry = (state.releases[release] ??= {})
      const etags = { ...(entry.etags ?? {}) }
      if (etag) etags[id] = etag
      else delete etags[id]
      if (Object.keys(etags).length) entry.etags = etags
      else delete entry.etags
    })
  }

  private async scanCache(): Promise<Map<string, CachedModel[]>> {
    const byRelease = new Map<string, CachedModel[]>()
    let releases
    try {
      releases = await readdir(this.cacheDir, { withFileTypes: true })
    } catch {
      return byRelease
    }
    for (const releaseEntry of releases) {
      if (!releaseEntry.isDirectory()) continue
      const release = releaseEntry.name
      const releaseDir = path.join(this.cacheDir, release)
      let libraries
      try {
        libraries = await readdir(releaseDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const libraryEntry of libraries) {
        if (!libraryEntry.isDirectory()) continue
        const library = libraryEntry.name
        const libraryDir = path.join(releaseDir, library)
        let files
        try {
          files = await readdir(libraryDir, { withFileTypes: true })
        } catch {
          continue
        }
        for (const fileEntry of files) {
          if (!fileEntry.isFile()) continue
          const id = `${release}/${library}/${fileEntry.name}`
          if (!isKicadModelId(id)) continue
          const file = path.join(libraryDir, fileEntry.name)
          try {
            const info = await stat(file)
            if (!info.isFile()) continue
            const list = byRelease.get(release) ?? []
            list.push({ id, file, bytes: info.size })
            byRelease.set(release, list)
          } catch {
            // File vanished between listing and stat.
          }
        }
      }
    }
    for (const list of byRelease.values()) list.sort((a, b) => a.id.localeCompare(b.id))
    return byRelease
  }
}
