/** DigiKey data cached on the self-hosted server and shared with the editor. */

export interface DigiKeyPriceBreak {
  /** Minimum quantity for this price. */
  quantity: number
  /** USD, up to 6 decimal places. */
  unitPriceUsd: number
  currency: "USD"
}

export interface DigiKeyDimensions {
  lengthMm: number | null
  widthMm: number | null
  heightMm: number | null
  /** As DigiKey wrote it, e.g. `0.193 x 0.193 in (4.90mm x 4.90mm)`. */
  raw: string | null
}

export interface DigiKeyDatasheetRef {
  sourceUrl: string | null
  sha256: string | null
  bytes: number | null
  contentType: string | null
  fileName: string | null
  /** Relative to DATA_DIR on the persistent volume, e.g. `digikey/cache.sqlite#datasheets/<sha>.pdf`. */
  cachePath: string | null
  fetchedAt: number | null
  etag?: string | null
  lastModified?: string | null
  status: "cached" | "missing" | "failed"
  error?: string
}

export interface CachedDigiKeyProduct {
  version: 1
  source: "digikey"
  partNumber: string
  mpn: string
  manufacturer: string
  description: string
  detailedDescription?: string
  lifecycleStatus?: string
  productUrl?: string
  package: string | null
  packaging?: string | null
  supplierDevicePackage: string | null
  footprint: string | null
  pinCount: number | null
  mountingType: string | null
  dimensions: DigiKeyDimensions
  parameters: { name: string; value: string }[]
  /** Sorted ascending by quantity. */
  priceBreaks: DigiKeyPriceBreak[]
  currency: "USD"
  stock: number | null
  media?: { datasheetUrl?: string; photoUrls?: string[]; videoUrls?: string[] }
  datasheet: DigiKeyDatasheetRef
  /** Last successful product fetch (epoch ms). */
  fetchedAt: number
  /** Last attempt, success or failure. */
  checkedAt: number
  lastError: string | null
}

export interface CachedDigiKeySearchResult {
  partNumber: string
  mpn: string
  manufacturer: string
  description: string
  package: string | null
  packaging?: string | null
  pinCount: number | null
  stock: number | null
  unitPriceUsd: number | null
  priceBreaks: DigiKeyPriceBreak[]
  datasheetAvailable: boolean
  productUrl?: string
}

export interface CachedDigiKeySearch {
  version: 1
  query: string
  normalizedQuery: string
  limit: number
  fetchedAt: number
  checkedAt: number
  lastError: string | null
  results: CachedDigiKeySearchResult[]
}

export interface DigiKeyStatus {
  configured: boolean
  tokenCached: boolean
  tokenExpiresAt: number | null
  partCacheCount: number
  searchCacheCount: number
  datasheetCacheCount: number
  lastError: string | null
}

export interface DigiKeySearchResponse {
  query: string
  normalizedQuery: string
  results: CachedDigiKeySearchResult[]
  cached: boolean
  fetchedAt: number
  stale: boolean
  warning: string | null
}

export interface DigiKeyProductResponse {
  product: CachedDigiKeyProduct
  cached: boolean
  stale: boolean
  warning: string | null
}

export interface DigiKeyLinkErrorBody {
  error: string
  code: string
  candidates?: { partNumber: string; mpn: string; package: string | null; stock: number | null }[]
}

export interface DigiKeyPackagingCandidate {
  partNumber: string
  stock: number | null
  priceBreaks: readonly DigiKeyPriceBreak[]
}

const compareNumberAsc = (a: number, b: number): number => (a === b ? 0 : a < b ? -1 : 1)
const compareNumberDesc = (a: number, b: number): number => (a === b ? 0 : a > b ? -1 : 1)
const compareTextAsc = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1)
const firstBreakQuantity = (candidate: DigiKeyPackagingCandidate): number => {
  const quantity = candidate.priceBreaks[0]?.quantity
  return typeof quantity === "number" && Number.isFinite(quantity) ? quantity : Number.POSITIVE_INFINITY
}
const firstBreakPrice = (candidate: DigiKeyPackagingCandidate): number => {
  const price = candidate.priceBreaks[0]?.unitPriceUsd
  return typeof price === "number" && Number.isFinite(price) ? price : Number.POSITIVE_INFINITY
}
const candidateStock = (candidate: DigiKeyPackagingCandidate): number =>
  typeof candidate.stock === "number" && Number.isFinite(candidate.stock) ? candidate.stock : Number.NEGATIVE_INFINITY

/**
 * Deterministic packaging-variant pick shared by server batch relink and client MPN pricing: prefer
 * single-unit buyable (first break quantity <= 1), then lowest unit price at that break, highest
 * stock, part number ascending; if none is single-unit, prefer the smallest first break quantity
 * before the same price/stock/part-number order.
 */
export function pickPreferredDigiKeyVariant<T extends DigiKeyPackagingCandidate>(variants: readonly T[]): T | null {
  if (!variants.length) return null
  const singleUnit = variants.filter((candidate) => firstBreakQuantity(candidate) <= 1)
  if (singleUnit.length) {
    return [...singleUnit].sort(
      (a, b) =>
        compareNumberAsc(firstBreakPrice(a), firstBreakPrice(b)) ||
        compareNumberDesc(candidateStock(a), candidateStock(b)) ||
        compareTextAsc(a.partNumber, b.partNumber),
    )[0]
  }
  return [...variants].sort(
    (a, b) =>
      compareNumberAsc(firstBreakQuantity(a), firstBreakQuantity(b)) ||
      compareNumberAsc(firstBreakPrice(a), firstBreakPrice(b)) ||
      compareNumberDesc(candidateStock(a), candidateStock(b)) ||
      compareTextAsc(a.partNumber, b.partNumber),
  )[0]
}

export const DIGIKEY_PART_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+\-#/ ]{0,99}$/
export const DIGIKEY_SHA256_PATTERN = /^[a-f0-9]{64}$/

export function normalizeDigiKeyQuery(query: string): string {
  return query.trim().replace(/\s+/g, " ").toUpperCase()
}

const MPN_GROUP_SUFFIX = /[([{][^)\]}\r\n]*[)\]}]/g

/**
 * Normalize a manufacturer part number for matching: trim, lowercase, remove parenthetical or
 * bracketed suffix groups such as (LF)(SN) or (RoHS), drop trailing separators left by a removed
 * group, and collapse whitespace. Different base MPNs (or extra hyphen suffixes like -DK) stay
 * different.
 */
export function normalizeDigiKeyMpn(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(MPN_GROUP_SUFFIX, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[-_]+$/, "")
    .trim()
}

/**
 * True when a candidate MPN matches a query MPN after normalization. The parenthetical/package
 * suffix is stripped from the query side too, so B5B-PH-K-S matches B5B-PH-K-S(LF)(SN), while
 * B5B-PH-K-S does not match B6B-PH-K-S or B5B-PH-K-S-DK.
 */
export function isDigiKeyMpnMatch(candidate: string, query: string): boolean {
  const a = normalizeDigiKeyMpn(candidate)
  const b = normalizeDigiKeyMpn(query)
  if (!a || !b) return false
  if (a === b) return true
  const queryBase = normalizeDigiKeyMpn(query.replace(/(?:\s*[([{][^)\]}\r\n]*[)\]}]|\s+)+$/g, ""))
  return !!queryBase && a === queryBase
}

export function isDigiKeyPartNumber(value: string): boolean {
  return DIGIKEY_PART_NUMBER_PATTERN.test(value)
}
