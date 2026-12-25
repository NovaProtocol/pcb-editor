import { create } from "zustand"
import { installRepositoryEntries, type RepositoryPartEntry } from "../model/partsRepository"

/**
 * The shared parts repository, as the editor sees it: parts kept by the host, visible to every
 * project on it. A host gives a source (the web host's `/api/parts`); without one the repository
 * is empty and nothing changes for the desktop app or the harness.
 */
export interface PartsRepositorySource {
  list(signal?: AbortSignal): Promise<RepositoryPartEntry[]>
  save(entry: RepositoryPartEntry): Promise<RepositoryPartEntry>
  remove(id: string): Promise<void>
}

interface PartsRepositoryState {
  entries: RepositoryPartEntry[]
  ready: boolean
  error: string | null
  refresh: () => Promise<void>
  save: (entry: RepositoryPartEntry) => Promise<RepositoryPartEntry>
  remove: (id: string) => Promise<void>
}

let source: PartsRepositorySource | null = null
let connected: PartsRepositorySource | null | undefined
let timer: ReturnType<typeof setInterval> | null = null
let generation = 0
let refreshing = false

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))

export const usePartsRepository = create<PartsRepositoryState>((set, get) => ({
  entries: [],
  ready: false,
  error: null,
  async refresh() {
    const mine = generation
    if (!source || refreshing) return
    refreshing = true
    try {
      const entries = await source.list()
      if (mine !== generation) return
      installRepositoryEntries(entries)
      set({ entries, ready: true, error: null })
    } catch (error) {
      if (mine === generation) set({ error: asError(error).message })
    } finally {
      refreshing = false
    }
  },
  async save(entry) {
    if (!source) throw new Error("A parts repository isn't available here.")
    const saved = await source.save(entry)
    await get().refresh()
    return saved
  },
  async remove(id) {
    if (!source) throw new Error("A parts repository isn't available here.")
    await source.remove(id)
    await get().refresh()
  },
}))

/** Point the editor at the host's repository, replacing any previous source (null keeps it empty). */
export function connectPartsRepository(next: PartsRepositorySource | null | undefined) {
  if (next === connected) return
  connected = next
  source = next ?? null
  generation++
  if (timer) clearInterval(timer)
  timer = null
  refreshing = false
  if (!source) {
    installRepositoryEntries([])
    usePartsRepository.setState({ entries: [], ready: false, error: null })
    return
  }
  void usePartsRepository.getState().refresh()
  timer = setInterval(() => void usePartsRepository.getState().refresh(), 2500)
  // A browser page keeps this interval for the life of the app; Node harnesses may unref it.
  ;(timer as unknown as { unref?: () => void }).unref?.()
}
