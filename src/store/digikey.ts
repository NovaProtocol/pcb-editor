import { create } from "zustand"
import { bomLines, type BomCsvOptions } from "../export/bom"
import type {
  CachedDigiKeyProduct,
  DigiKeyLinkErrorBody,
  DigiKeyProductResponse,
  DigiKeySearchResponse,
  DigiKeyStatus,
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
    body: { query?: string; partNumber?: string | null; recheck?: boolean },
    signal?: AbortSignal,
  ): Promise<DigiKeyLinkResponse>
  recheckPart(partId: string, signal?: AbortSignal): Promise<DigiKeyPartRecheckResponse>
  unlinkPart(partId: string, signal?: AbortSignal): Promise<{ entry: RepositoryPartEntry }>
  recheckBatch(repositoryPartIds: string[], partNumbers?: string[], signal?: AbortSignal): Promise<DigiKeyBatchRecheckResponse>
  datasheetUrl?(sha256: string): string
}

interface DigiKeyState {
  connected: boolean
  status: DigiKeyStatus | null
  statusError: string | null
  products: Record<string, CachedDigiKeyProduct>
  loading: Record<string, boolean>
  errors: Record<string, string | null>
  refreshStatus: () => Promise<void>
  loadProduct: (partNumber: string, options?: { recheck?: boolean }) => Promise<CachedDigiKeyProduct | null>
  loadProducts: (partNumbers: string[]) => Promise<void>
  search: (query: string, options?: { limit?: number; recheck?: boolean }) => Promise<DigiKeySearchResponse>
  linkPart: (partId: string, body: { query?: string; partNumber?: string | null; recheck?: boolean }) => Promise<DigiKeyLinkResponse>
  recheckPart: (partId: string) => Promise<DigiKeyPartRecheckResponse>
  unlinkPart: (partId: string) => Promise<{ entry: RepositoryPartEntry }>
  recheckBatch: (repositoryPartIds: string[], partNumbers?: string[]) => Promise<DigiKeyBatchRecheckResponse>
  datasheetUrl: (sha256: string) => string
}

let source: DigiKeySource | null = null
let connected: DigiKeySource | null | undefined
let generation = 0
const pending = new Map<string, Promise<CachedDigiKeyProduct | null>>()
const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))

export const useDigiKey = create<DigiKeyState>((set, get) => ({
  connected: false,
  status: null,
  statusError: null,
  products: {},
  loading: {},
  errors: {},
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
  if (!source) {
    useDigiKey.setState({ connected: false, status: null, statusError: null, products: {}, loading: {}, errors: {} })
    return
  }
  useDigiKey.setState({ connected: true, status: null, statusError: null, products: {}, loading: {}, errors: {} })
  void useDigiKey.getState().refreshStatus()
}

export const digikeySourceConnected = (): boolean => useDigiKey.getState().connected

/** Repository entry id for a component's part id (a unit copy carries an `@sub` suffix). */
export function repositoryIdForPart(partId: string): string {
  return partId.endsWith("@sub") ? partId.slice(0, -4) : partId
}

/**
 * Resolve linked repository parts for a project's BOM through the connected DigiKey client store and
 * load any product not already cached in the browser. Passed to `bomCsv` for export and pricing.
 */
export async function loadBomPricing(project: Parameters<typeof bomLines>[0], boardCountInput?: number): Promise<BomCsvOptions> {
  const boardCount = normalizeBoardCount(boardCountInput ?? project.boardCount)
  const entries = usePartsRepository.getState().entries
  const products = new Map<string, CachedDigiKeyProduct>()
  const partNumbers = new Set<string>()
  for (const line of bomLines(project)) {
    const entry = entries.find((e) => e.id === repositoryIdForPart(line.partId))
    const partNumber = entry?.digikey?.partNumber
    if (partNumber) partNumbers.add(partNumber)
  }
  const store = useDigiKey.getState()
  for (const partNumber of partNumbers) {
    let product: CachedDigiKeyProduct | null = store.products[partNumber] ?? null
    if (!product) product = await store.loadProduct(partNumber)
    if (product) products.set(partNumber, product)
  }
  for (const [partNumber, product] of Object.entries(useDigiKey.getState().products)) {
    if (!products.has(partNumber)) products.set(partNumber, product)
  }
  return { boardCount, products, repositoryPartIdOf: repositoryIdForPart }
}
