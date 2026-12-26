import { create } from "zustand"
import { bomLines, type BomCsvOptions } from "../export/bom"
import {
  isDigiKeyMpnMatch,
  normalizeDigiKeyMpn,
  pickPreferredDigiKeyVariant,
  type CachedDigiKeyProduct,
  type DigiKeyLinkErrorBody,
  type DigiKeyProductResponse,
  type DigiKeySearchResponse,
  type DigiKeyStatus,
} from "../model/digikey"
import { normalizeBoardCount } from "../model/digikeyCost"
import type { RepositoryPartEntry } from "../model/partsRepository"
import { usePartsRepository } from "./partsRepository"

export interface DigiKeyLinkResponse {
  entry: RepositoryPartEntry
  product: CachedDigiKeyProduct
  created: boolean
  cached: boolean
}

export interface DigiKeyPartRecheckResponse {
  entry: RepositoryPartEntry
  product: CachedDigiKeyProduct
  stale: boolean
  warning: string | null
}

export interface DigiKeyBatchRecheckItem {
  repositoryPartId?: string
  partNumber?: string
  status: "refreshed" | "failed" | "unlinked"
  product?: CachedDigiKeyProduct
  error?: string
  stale?: boolean
  warning?: string | null
}

export interface DigiKeyBatchRecheckResponse {
  results: DigiKeyBatchRecheckItem[]
  refreshed: number
  failed: number
  unlinked: number
}

export interface DigiKeyRelinkItem {
  id: string
  name: string
  mpn: string
  status: "linked" | "already" | "ambiguous" | "not_found" | "no_mpn" | "failed"
  partNumber?: string
  autoChosen?: boolean
  candidates?: DigiKeyLinkErrorBody["candidates"]
  error?: string
}

export interface DigiKeyRelinkResponse {
  results: DigiKeyRelinkItem[]
  linked: number
  already: number
  ambiguous: number
  notFound: number
  noMpn: number
  failed: number
}

export interface DigiKeyRelinkBoardResponse {
  saved: number
  savedIds: string[]
  results: DigiKeyRelinkItem[]
  linked: number
  ambiguous: number
  notFound: number
  noMpn: number
  failed: number
}

/** Short human summary of a relink or relink-board result. */
export function relinkSummaryText(result: {
  linked: number
  ambiguous: number
  notFound: number
  failed?: number
  saved?: number
}): string {
  const parts = [`Linked ${result.linked} parts; ${result.ambiguous} ambiguous, ${result.notFound} not found`]
  if (result.saved !== undefined) parts.unshift(`Saved ${result.saved} board parts`)
  if (result.failed) parts.push(`${result.failed} failed`)
  return `${parts.join("; ")}.`
}

export class DigiKeyClientError extends Error {
  readonly status: number
  readonly code: string | null
  readonly candidates: DigiKeyLinkErrorBody["candidates"]

  constructor(status: number, message: string, code: string | null, candidates?: DigiKeyLinkErrorBody["candidates"]) {
    super(message)
    this.status = status
    this.code = code
    this.candidates = candidates
  }
}

/** What the editor needs from a host's DigiKey cache (`/api/digikey/*` and `/api/parts/:id/digikey*`). */
export interface DigiKeySource {
  status(signal?: AbortSignal): Promise<DigiKeyStatus>
  search(query: string, options?: { limit?: number; recheck?: boolean; signal?: AbortSignal }): Promise<DigiKeySearchResponse>
  product(partNumber: string, options?: { recheck?: boolean; signal?: AbortSignal }): Promise<DigiKeyProductResponse>
  linkPart(
    partId: string,
    body: { query?: string; partNumber?: string | null; recheck?: boolean; entry?: RepositoryPartEntry },
    signal?: AbortSignal,
  ): Promise<DigiKeyLinkResponse>
  recheckPart(partId: string, signal?: AbortSignal): Promise<DigiKeyPartRecheckResponse>
  unlinkPart(partId: string, signal?: AbortSignal): Promise<{ entry: RepositoryPartEntry }>
  recheckBatch(repositoryPartIds: string[], partNumbers?: string[], signal?: AbortSignal): Promise<DigiKeyBatchRecheckResponse>
  relinkParts(body: { ids?: string[] }, signal?: AbortSignal): Promise<DigiKeyRelinkResponse>
  relinkBoard(body: { projectId: string }, signal?: AbortSignal): Promise<DigiKeyRelinkBoardResponse>
  datasheetUrl?(sha256: string): string
}

/** Outcome of resolving one normalized BOM line MPN through cached DigiKey search and product data. */
export interface DigiKeyMpnLookup {
  status: "pending" | "resolved" | "not_found" | "failed"
  partNumber: string | null
  autoChosen?: boolean
  error?: string | null
}

interface DigiKeyState {
  connected: boolean
  status: DigiKeyStatus | null
  statusError: string | null
  products: Record<string, CachedDigiKeyProduct>
  loading: Record<string, boolean>
  errors: Record<string, string | null>
  mpnLookups: Record<string, DigiKeyMpnLookup>
  refreshStatus: () => Promise<void>
  loadProduct: (partNumber: string, options?: { recheck?: boolean }) => Promise<CachedDigiKeyProduct | null>
  loadProducts: (partNumbers: string[]) => Promise<void>
  resolveMpn: (mpn: string) => Promise<DigiKeyMpnLookup>
  loadMpnProducts: (mpns: string[]) => Promise<void>
  search: (query: string, options?: { limit?: number; recheck?: boolean; signal?: AbortSignal }) => Promise<DigiKeySearchResponse>
  linkPart: (
    partId: string,
    body: { query?: string; partNumber?: string | null; recheck?: boolean; entry?: RepositoryPartEntry },
  ) => Promise<DigiKeyLinkResponse>
  recheckPart: (partId: string) => Promise<DigiKeyPartRecheckResponse>
  unlinkPart: (partId: string) => Promise<{ entry: RepositoryPartEntry }>
  recheckBatch: (repositoryPartIds: string[], partNumbers?: string[]) => Promise<DigiKeyBatchRecheckResponse>
  relinkParts: (ids?: string[]) => Promise<DigiKeyRelinkResponse>
  relinkBoard: (projectId: string) => Promise<DigiKeyRelinkBoardResponse>
  datasheetUrl: (sha256: string) => string
}

let source: DigiKeySource | null = null
let connected: DigiKeySource | null | undefined
let generation = 0
const pending = new Map<string, Promise<CachedDigiKeyProduct | null>>()
const pendingMpn = new Map<string, Promise<DigiKeyMpnLookup>>()
const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))

export const useDigiKey = create<DigiKeyState>((set, get) => ({
  connected: false,
  status: null,
  statusError: null,
  products: {},
  loading: {},
  errors: {},
  mpnLookups: {},
  async refreshStatus() {
    const mine = generation
    if (!source) return
    try {
      const status = await source.status()
      if (mine !== generation) return
      set({ status, statusError: null })
    } catch (error) {
      if (mine === generation) set({ statusError: asError(error).message })
    }
  },
  async loadProduct(partNumber, options = {}) {
    const trimmed = partNumber.trim()
    if (!trimmed) return null
    const cached = get().products[trimmed]
    if (cached && !options.recheck) return cached
    if (!source) return cached ?? null
    const key = `${trimmed}|${options.recheck ? "recheck" : "read"}`
    const existing = pending.get(key)
    if (existing) return existing
    const mine = generation
    const promise = (async () => {
      set((state) => ({ loading: { ...state.loading, [trimmed]: true }, errors: { ...state.errors, [trimmed]: null } }))
      try {
        const response = await source!.product(trimmed, options.recheck ? { recheck: true } : {})
        if (mine !== generation) return null
        set((state) => ({
          products: { ...state.products, [response.product.partNumber]: response.product, [trimmed]: response.product },
          loading: { ...state.loading, [trimmed]: false },
          errors: { ...state.errors, [trimmed]: null },
        }))
        return response.product
      } catch (error) {
        if (mine === generation) {
          set((state) => ({
            loading: { ...state.loading, [trimmed]: false },
            errors: { ...state.errors, [trimmed]: asError(error).message },
          }))
        }
        return get().products[trimmed] ?? null
      }
    })().finally(() => {
      if (pending.get(key) === promise) pending.delete(key)
    })
    pending.set(key, promise)
    return promise
  },
  async loadProducts(partNumbers) {
    const unique = [...new Set(partNumbers.map((p) => p.trim()).filter(Boolean))]
    await Promise.all(unique.map((partNumber) => get().loadProduct(partNumber)))
  },
  async resolveMpn(mpn) {
    const trimmed = mpn.trim()
    const key = normalizeDigiKeyMpn(trimmed)
    if (!key) return { status: "not_found", partNumber: null }
    const existing = get().mpnLookups[key]
    if (existing && existing.status !== "pending") return existing
    const inFlight = pendingMpn.get(key)
    if (inFlight) return inFlight
    const mine = generation
    const promise = (async (): Promise<DigiKeyMpnLookup> => {
      set((state) => ({ mpnLookups: { ...state.mpnLookups, [key]: { status: "pending", partNumber: null } } }))
      if (!source) {
        const lookup: DigiKeyMpnLookup = { status: "failed", partNumber: null, error: "DigiKey isn't available here." }
        if (mine === generation) set((state) => ({ mpnLookups: { ...state.mpnLookups, [key]: lookup } }))
        return lookup
      }
      try {
        const response = await source!.search(trimmed, { limit: 25 })
        if (mine !== generation) return { status: "failed", partNumber: null, error: "DigiKey connection changed." }
        const matches = response.results.filter((result) => typeof result.mpn === "string" && isDigiKeyMpnMatch(result.mpn, trimmed))
        const chosen = pickPreferredDigiKeyVariant(matches)
        if (!chosen) {
          const lookup: DigiKeyMpnLookup = { status: "not_found", partNumber: null }
          set((state) => ({ mpnLookups: { ...state.mpnLookups, [key]: lookup } }))
          return lookup
        }
        const product = await get().loadProduct(chosen.partNumber)
        if (mine !== generation) return { status: "failed", partNumber: null, error: "DigiKey connection changed." }
        const lookup: DigiKeyMpnLookup = product
          ? { status: "resolved", partNumber: chosen.partNumber, ...(matches.length > 1 ? { autoChosen: true } : {}) }
          : {
              status: "failed",
              partNumber: chosen.partNumber,
              ...(matches.length > 1 ? { autoChosen: true } : {}),
              error: get().errors[chosen.partNumber] ?? "DigiKey product data missing.",
            }
        set((state) => ({ mpnLookups: { ...state.mpnLookups, [key]: lookup } }))
        return lookup
      } catch (error) {
        const lookup: DigiKeyMpnLookup = { status: "failed", partNumber: null, error: asError(error).message }
        if (mine === generation) set((state) => ({ mpnLookups: { ...state.mpnLookups, [key]: lookup } }))
        return lookup
      }
    })().finally(() => {
      if (pendingMpn.get(key) === promise) pendingMpn.delete(key)
    })
    pendingMpn.set(key, promise)
    return promise
  },
  async loadMpnProducts(mpns) {
    const unique = new Map<string, string>()
    for (const mpn of mpns) {
      const trimmed = mpn.trim()
      const key = normalizeDigiKeyMpn(trimmed)
      if (key && !unique.has(key)) unique.set(key, trimmed)
    }
    await Promise.all([...unique.values()].map((mpn) => get().resolveMpn(mpn)))
  },
  async search(query, options = {}) {
    if (!source) throw new Error("DigiKey isn't available here.")
    return source.search(query, options)
  },
  async linkPart(partId, body) {
    if (!source) throw new Error("DigiKey isn't available here.")
    const result = await source.linkPart(partId, body)
    set((state) => ({
      products: { ...state.products, [result.product.partNumber]: result.product },
      errors: { ...state.errors, [result.product.partNumber]: null },
    }))
    return result
  },
  async recheckPart(partId) {
    if (!source) throw new Error("DigiKey isn't available here.")
    const result = await source.recheckPart(partId)
    set((state) => ({ products: { ...state.products, [result.product.partNumber]: result.product } }))
    return result
  },
  async unlinkPart(partId) {
    if (!source) throw new Error("DigiKey isn't available here.")
    return source.unlinkPart(partId)
  },
  async recheckBatch(repositoryPartIds, partNumbers) {
    if (!source) throw new Error("DigiKey isn't available here.")
    const result = await source.recheckBatch(repositoryPartIds, partNumbers)
    set((state) => {
      const products = { ...state.products }
      for (const item of result.results) {
        if (item.product) {
          products[item.product.partNumber] = item.product
        }
      }
      return { products }
    })
    return result
  },
  async relinkParts(ids) {
    if (!source) throw new Error("DigiKey isn't available here.")
    return source.relinkParts(ids && ids.length ? { ids } : {})
  },
  async relinkBoard(projectId) {
    if (!source) throw new Error("DigiKey isn't available here.")
    return source.relinkBoard({ projectId })
  },
  datasheetUrl(sha256) {
    return source?.datasheetUrl ? source.datasheetUrl(sha256) : `/api/digikey/datasheets/${sha256}.pdf`
  },
}))

/** Point the editor at the host's DigiKey cache, replacing any previous source (null disconnects). */
export function connectDigiKeySource(next: DigiKeySource | null | undefined) {
  if (next === connected) return
  connected = next
  source = next ?? null
  generation++
  pending.clear()
  pendingMpn.clear()
  if (!source) {
    useDigiKey.setState({ connected: false, status: null, statusError: null, products: {}, loading: {}, errors: {}, mpnLookups: {} })
    return
  }
  useDigiKey.setState({ connected: true, status: null, statusError: null, products: {}, loading: {}, errors: {}, mpnLookups: {} })
  void useDigiKey.getState().refreshStatus()
}

export const digikeySourceConnected = (): boolean => useDigiKey.getState().connected

/** Repository entry id for a component's part id (a unit copy carries an `@sub` suffix). */
export function repositoryIdForPart(partId: string): string {
  return partId.endsWith("@sub") ? partId.slice(0, -4) : partId
}

export interface RepositoryPartRef {
  id?: string
  partId?: string
  mpn?: string
  props?: Record<string, string>
}

/**
 * Repository entry for a component or BOM line: exact id first, then a unique normalized MPN match.
 * A generic built-in part with no MPN stays unlinked.
 */
export function repositoryEntryForPart(entries: readonly RepositoryPartEntry[], part: RepositoryPartRef): RepositoryPartEntry | null {
  const rawId = part.id ?? part.partId ?? ""
  const id = repositoryIdForPart(rawId)
  const byId = entries.find((entry) => entry.id === id)
  if (byId) return byId
  const mpn = part.mpn ?? part.props?.mpn ?? ""
  if (!normalizeDigiKeyMpn(mpn)) return null
  const matches = entries.filter((entry) => {
    const candidate = typeof entry.spec.props?.mpn === "string" ? entry.spec.props.mpn : ""
    return isDigiKeyMpnMatch(candidate, mpn)
  })
  return matches.length === 1 ? matches[0] : null
}

export interface BomLineDigiKeyResolution {
  entry: RepositoryPartEntry | null
  partNumber: string | null
  product: CachedDigiKeyProduct | null
  source: "repository" | "mpn" | null
  lookup: DigiKeyMpnLookup | null
  linked: boolean
}

/**
 * Resolve one BOM line's DigiKey data in order: repository entry by id, unique repository MPN
 * match, then (when no repository entry exists and the line has an MPN) the cached client MPN
 * lookup. Both Component cost rows and BOM pricing use this same helper.
 */
export function resolveBomLineDigiKey(
  line: { partId: string; mpn: string },
  entries: readonly RepositoryPartEntry[] = usePartsRepository.getState().entries,
  digikey: { products: Record<string, CachedDigiKeyProduct>; mpnLookups?: Record<string, DigiKeyMpnLookup> } = useDigiKey.getState(),
): BomLineDigiKeyResolution {
  const entry = repositoryEntryForPart(entries, { partId: line.partId, mpn: line.mpn })
  if (entry?.digikey?.partNumber) {
    const partNumber = entry.digikey.partNumber
    return { entry, partNumber, product: digikey.products[partNumber] ?? null, source: "repository", lookup: null, linked: true }
  }
  const key = normalizeDigiKeyMpn(line.mpn)
  if (!entry && key) {
    const lookup = digikey.mpnLookups?.[key] ?? null
    if (lookup?.partNumber && (lookup.status === "resolved" || lookup.status === "failed")) {
      const partNumber = lookup.partNumber
      return { entry: null, partNumber, product: digikey.products[partNumber] ?? null, source: "mpn", lookup, linked: true }
    }
    return { entry: null, partNumber: lookup?.partNumber ?? null, product: null, source: "mpn", lookup, linked: false }
  }
  return { entry, partNumber: null, product: null, source: null, lookup: null, linked: false }
}

const bomLineKey = (line: { partId: string; mpn: string }): string => `${line.partId}\u0000${normalizeDigiKeyMpn(line.mpn)}`

/**
 * Resolve BOM line DigiKey pricing through the connected client store: repository entries first,
 * then cached DigiKey MPN resolution for built-in/library parts carrying an MPN. Loads any product
 * not already cached in the browser. Passed to `bomCsv` for export and pricing.
 */
export async function loadBomPricing(project: Parameters<typeof bomLines>[0], boardCountInput?: number): Promise<BomCsvOptions> {
  const boardCount = normalizeBoardCount(boardCountInput ?? project.boardCount)
  const entries = usePartsRepository.getState().entries
  const lines = bomLines(project)
  const mpns: string[] = []
  for (const line of lines) {
    // A manual price overrides DigiKey, so the line needs no lookup or product.
    if (line.customPrice !== null) continue
    const resolution = resolveBomLineDigiKey({ partId: line.partId, mpn: line.mpn }, entries)
    const lookup = resolution.lookup
    if (resolution.source === "mpn" && (!lookup || lookup.status === "pending") && line.mpn.trim()) mpns.push(line.mpn.trim())
  }
  if (mpns.length) await useDigiKey.getState().loadMpnProducts(mpns)
  const currentEntries = usePartsRepository.getState().entries
  const state = useDigiKey.getState()
  const products = new Map<string, CachedDigiKeyProduct>()
  const partNumbers = new Set<string>()
  const resolvedIds = new Map<string, string>()
  const resolvedPartNumbers = new Map<string, string>()
  for (const line of lines) {
    if (line.customPrice !== null) continue
    const resolution = resolveBomLineDigiKey({ partId: line.partId, mpn: line.mpn }, currentEntries, state)
    if (resolution.entry) resolvedIds.set(line.partId, resolution.entry.id)
    if (resolution.linked && resolution.partNumber) {
      resolvedPartNumbers.set(bomLineKey(line), resolution.partNumber)
      if (resolution.source === "repository" || resolution.lookup?.status === "resolved") partNumbers.add(resolution.partNumber)
    }
  }
  for (const partNumber of partNumbers) {
    let product: CachedDigiKeyProduct | null = state.products[partNumber] ?? null
    if (!product) product = await state.loadProduct(partNumber)
    if (product) products.set(partNumber, product)
  }
  for (const [partNumber, product] of Object.entries(useDigiKey.getState().products)) {
    if (!products.has(partNumber)) products.set(partNumber, product)
  }
  return {
    boardCount,
    products,
    repositoryPartIdOf: (partId) => resolvedIds.get(partId) ?? repositoryIdForPart(partId),
    digikeyPartNumberForLine: (line) => resolvedPartNumbers.get(bomLineKey(line)),
    customPriceForLine: (line) => line.customPrice,
  }
}
