import type {
  CachedDigiKeyProduct,
  CachedDigiKeySearchResult,
  DigiKeyDatasheetRef,
  DigiKeyDimensions,
  DigiKeyPriceBreak,
} from "../../src/model/digikey"

/**
 * Field mapping from DigiKey API v4 JSON to the editor's cached product and search shapes.
 * Everything that knows DigiKey's raw field names lives in this module so a v4 change is one edit.
 */

type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value)
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const text = (value: unknown): string | null => {
  if (typeof value === "string") {
    const trimmed = value.trim()
    return trimmed || null
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  if (isRecord(value)) {
    for (const key of ["Name", "ProductDescription", "ValueText", "Text", "Description", "Status"]) {
      if (typeof value[key] === "string" && (value[key] as string).trim()) return (value[key] as string).trim()
    }
  }
  return null
}
const numberOrNull = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return null
}
const parseNumericPrefix = (value: string | null): number | null => {
  if (!value) return null
  const match = /\d+/.exec(value)
  return match ? Number(match[0]) : null
}
const leadingDigits = (value: string | null): number | null => {
  if (!value) return null
  const match = /^\s*(\d+)/.exec(value)
  return match ? Number(match[1]) : null
}

export function normalizeParameters(raw: unknown): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = []
  const add = (name: unknown, value: unknown) => {
    const n = typeof name === "string" ? name.trim() : text(name)
    const v = typeof value === "string" ? value.trim() : text(value)
    if (n && v) out.push({ name: n, value: v })
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item)) continue
      add(item.ParameterText ?? item.Parameter ?? item.Name ?? item.Key, item.ValueText ?? item.Value ?? item.Text)
    }
  } else if (isRecord(raw)) {
    for (const [name, value] of Object.entries(raw)) add(name, value)
  }
  return out
}

function parameterOf(parameters: { name: string; value: string }[], ...names: string[]): string | null {
  for (const wanted of names) {
    const found = parameters.find((p) => p.name.toLowerCase() === wanted.toLowerCase())
    if (found) return found.value
  }
  return null
}

export function normalizePriceBreaks(raw: unknown): DigiKeyPriceBreak[] {
  const byQuantity = new Map<number, DigiKeyPriceBreak>()
  for (const item of asArray(raw)) {
    if (!isRecord(item)) continue
    const quantity = numberOrNull(item.BreakQuantity ?? item.Quantity ?? item.MinQuantity ?? item.quantity)
    const unitPriceUsd = numberOrNull(item.UnitPrice ?? item.UnitPriceUsd ?? item.Price ?? item.unitPriceUsd)
    if (quantity === null || quantity < 1 || unitPriceUsd === null || unitPriceUsd < 0) continue
    byQuantity.set(quantity, { quantity, unitPriceUsd, currency: "USD" })
  }
  return [...byQuantity.values()].sort((a, b) => a.quantity - b.quantity)
}

/** Parse size text into millimetres; inches are converted (`* 25.4`), missing values stay null. */
export function normalizeDimensions(parameters: { name: string; value: string }[], packageText: string | null): DigiKeyDimensions {
  const source = parameterOf(parameters, "Size / Dimension", "Dimensions", "Size") ?? packageText
  const raw = source && source.trim() ? source.trim() : null
  if (!raw) return { lengthMm: null, widthMm: null, heightMm: null, raw: null }
  const round = (n: number) => Math.round(n * 10000) / 10000
  const values: { mm: number; metric: boolean }[] = []
  for (const match of raw.matchAll(/(\d+(?:\.\d+)?)\s*(mm\b|in\b|")/gi)) {
    const original = Number(match[1])
    if (!Number.isFinite(original)) continue
    const unit = match[2].toLowerCase()
    const metric = unit === "mm"
    const mm = metric ? original : original * 25.4
    // A dual-unit dimension repeats the same size in mm and inches: keep one value, preferring mm.
    const duplicate = values.find((value) => value.metric !== metric && Math.abs(value.mm - mm) <= Math.max(value.mm, mm) * 0.02)
    if (duplicate) {
      if (metric) {
        duplicate.mm = mm
        duplicate.metric = true
      }
      continue
    }
    values.push({ mm, metric })
  }
  if (!values.length) return { lengthMm: null, widthMm: null, heightMm: null, raw }
  const mmValues = values.map((value) => round(value.mm))
  if (mmValues.length === 1) {
    if (/width/i.test(raw)) return { lengthMm: null, widthMm: mmValues[0], heightMm: null, raw }
    if (/height|thick/i.test(raw)) return { lengthMm: null, widthMm: null, heightMm: mmValues[0], raw }
    return { lengthMm: mmValues[0], widthMm: null, heightMm: null, raw }
  }
  if (mmValues.length === 2) {
    return { lengthMm: mmValues[0], widthMm: mmValues[1], heightMm: null, raw }
  }
  return { lengthMm: mmValues[0], widthMm: mmValues[1], heightMm: mmValues[2], raw }
}

function findDatasheetUrl(product: Json, variation: Json): string | null {
  const direct = [product.DatasheetUrl, variation.DatasheetUrl, product.PrimaryDatasheetUrl, variation.PrimaryDatasheetUrl]
  for (const value of direct) {
    const url = text(value)
    if (url && /^https?:\/\//i.test(url)) return url
  }
  for (const listName of ["Documents", "Media", "MediaLinks", "ProductMedia"]) {
    for (const source of [product, variation]) {
      for (const item of asArray(source[listName])) {
        if (!isRecord(item)) continue
        const kind = `${text(item.DocumentType) ?? text(item.MediaType) ?? text(item.Type) ?? text(item.Name) ?? ""}`.toLowerCase()
        if (!kind.includes("datasheet")) continue
        const url = text(item.Url ?? item.URL ?? item.MediaUrl ?? item.Link)
        if (url && /^https?:\/\//i.test(url)) return url
      }
    }
  }
  return null
}

function mediaUrls(product: Json, variation: Json, kind: "photo" | "video"): string[] {
  const urls: string[] = []
  const add = (value: unknown) => {
    if (typeof value === "string" && /^https?:\/\//i.test(value) && !urls.includes(value)) urls.push(value)
  }
  for (const key of kind === "photo" ? ["PhotoUrls", "ImageUrls"] : ["VideoUrls"]) {
    for (const value of asArray(product[key])) add(value)
    for (const value of asArray(variation[key])) add(value)
  }
  for (const listName of ["Media", "MediaLinks", "ProductMedia"]) {
    for (const item of asArray(product[listName])) {
      if (!isRecord(item)) continue
      const itemKind = `${text(item.MediaType) ?? text(item.Type) ?? text(item.Name) ?? ""}`.toLowerCase()
      if (!itemKind.includes(kind)) continue
      add(item.Url ?? item.URL ?? item.MediaUrl ?? item.Link)
    }
  }
  return urls
}

function productRecord(raw: unknown): Json {
  if (!isRecord(raw)) return {}
  if (isRecord(raw.Product)) return raw.Product
  if (isRecord(raw.ProductDetails)) return raw.ProductDetails
  return raw
}

function variationsOf(product: Json): Json[] {
  const list = asArray(product.ProductVariations).filter(isRecord)
  if (list.length) return list
  return [product]
}

function pickVariation(product: Json, requestedPartNumber?: string): Json {
  const variations = variationsOf(product)
  if (requestedPartNumber) {
    const wanted = requestedPartNumber.toLowerCase()
    const match = variations.find((v) => (text(v.DigiKeyProductNumber ?? v.DigiKeyPartNumber) ?? "").toLowerCase() === wanted)
    if (match) return match
  }
  return variations[0] ?? product
}

function variationPartNumber(product: Json, variation: Json, fallback: string): string {
  return text(variation.DigiKeyProductNumber ?? variation.DigiKeyPartNumber ?? product.DigiKeyProductNumber ?? product.DigiKeyPartNumber) ?? fallback
}

function descriptionOf(product: Json): string {
  return (
    text(product.Description ?? product.ProductDescription ?? product.DetailedDescription) ??
    (isRecord(product.Description) ? text(product.Description.DetailedDescription) : null) ??
    ""
  )
}

function stockOf(product: Json, variation: Json): number | null {
  return numberOrNull(variation.QuantityAvailable ?? variation.Stock ?? product.QuantityAvailable ?? product.Stock)
}

function datasheetRef(sourceUrl: string | null): DigiKeyDatasheetRef {
  return {
    sourceUrl,
    sha256: null,
    bytes: null,
    contentType: null,
    fileName: null,
    cachePath: null,
    fetchedAt: null,
    status: "missing",
  }
}

function pinCountOf(
  parameters: { name: string; value: string }[],
  supplierDevicePackage: string | null,
  packageName: string | null,
): number | null {
  const fromParameters = parseNumericPrefix(parameterOf(parameters, "Number of Pins", "Pin Count"))
  if (fromParameters !== null) return fromParameters
  return leadingDigits(supplierDevicePackage) ?? leadingDigits(packageName)
}

export interface NormalizeProductContext {
  requestedPartNumber?: string
  fallbackPartNumber?: string
  now?: number
}

function parametersOf(product: Json, variation: Json): { name: string; value: string }[] {
  const productParameters = normalizeParameters(product.Parameters)
  const variationParameters = normalizeParameters(variation.Parameters)
  if (!productParameters.length) return variationParameters
  const seen = new Set(productParameters.map((p) => p.name.toLowerCase()))
  return [...productParameters, ...variationParameters.filter((p) => !seen.has(p.name.toLowerCase()))]
}

export interface PackagingCandidate {
  partNumber: string
  stock: number | null
  priceBreaks: DigiKeyPriceBreak[]
}

const compareNumberAsc = (a: number, b: number): number => (a === b ? 0 : a < b ? -1 : 1)
const compareNumberDesc = (a: number, b: number): number => (a === b ? 0 : a > b ? -1 : 1)
const compareTextAsc = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1)
const firstBreakQuantity = (candidate: PackagingCandidate): number => {
  const quantity = candidate.priceBreaks[0]?.quantity
  return typeof quantity === "number" && Number.isFinite(quantity) ? quantity : Number.POSITIVE_INFINITY
}
const firstBreakPrice = (candidate: PackagingCandidate): number => {
  const price = candidate.priceBreaks[0]?.unitPriceUsd
  return typeof price === "number" && Number.isFinite(price) ? price : Number.POSITIVE_INFINITY
}
const candidateStock = (candidate: PackagingCandidate): number =>
  typeof candidate.stock === "number" && Number.isFinite(candidate.stock) ? candidate.stock : Number.NEGATIVE_INFINITY

/**
 * Deterministic packaging-variant pick shared by batch relink search results and raw
 * productdetails ProductVariations: prefer single-unit buyable (first break quantity <= 1), then
 * lowest unit price at that break, highest stock, part number ascending; if none is single-unit,
 * prefer the smallest first break quantity before the same price/stock/part-number order.
 */
export function pickPreferredPackagingVariant<T extends PackagingCandidate>(variations: T[]): T | null {
  if (!variations.length) return null
  const singleUnit = variations.filter((candidate) => firstBreakQuantity(candidate) <= 1)
  if (singleUnit.length) {
    return [...singleUnit].sort(
      (a, b) =>
        compareNumberAsc(firstBreakPrice(a), firstBreakPrice(b)) ||
        compareNumberDesc(candidateStock(a), candidateStock(b)) ||
        compareTextAsc(a.partNumber, b.partNumber),
    )[0]
  }
  return [...variations].sort(
    (a, b) =>
      compareNumberAsc(firstBreakQuantity(a), firstBreakQuantity(b)) ||
      compareNumberAsc(firstBreakPrice(a), firstBreakPrice(b)) ||
      compareNumberDesc(candidateStock(a), candidateStock(b)) ||
      compareTextAsc(a.partNumber, b.partNumber),
  )[0]
}

function productVariationCandidates(product: Json): PackagingCandidate[] {
  const listed = asArray(product.ProductVariations).filter(isRecord)
  const variations = listed.length ? listed : [product]
  const candidates: PackagingCandidate[] = []
  const seen = new Set<string>()
  for (const variation of variations) {
    const partNumber = variationPartNumber(product, variation, "")
    if (!partNumber || seen.has(partNumber)) continue
    seen.add(partNumber)
    candidates.push({
      partNumber,
      stock: stockOf(product, variation),
      priceBreaks: normalizePriceBreaks(variation.StandardPricing ?? product.StandardPricing ?? variation.PriceBreaks),
    })
  }
  return candidates
}

/** Extract the ProductVariations candidates from raw productdetails JSON. */
export function productDetailsVariations(raw: unknown): PackagingCandidate[] {
  return productVariationCandidates(productRecord(raw))
}

/** Pick the preferred packaging variation from raw productdetails JSON by the batch relink policy. */
export function pickPreferredProductDetailsVariation(raw: unknown): PackagingCandidate | null {
  return pickPreferredPackagingVariant(productDetailsVariations(raw))
}

export function normalizeDigiKeyProduct(raw: unknown, context: NormalizeProductContext = {}): CachedDigiKeyProduct {
  const product = productRecord(raw)
  const variation = pickVariation(product, context.requestedPartNumber)
  const parameters = parametersOf(product, variation)
  const packageName = parameterOf(parameters, "Package / Case")
  const packaging = text(variation.PackageType ?? product.PackageType)
  const supplierDevicePackage = parameterOf(parameters, "Supplier Device Package") ?? null
  const datasheetUrl = findDatasheetUrl(product, variation)
  const now = context.now ?? Date.now()
  const productUrl = text(product.ProductUrl ?? variation.ProductUrl ?? variation.ProductLandingPageUrl)
  const detailedDescription = text(
    product.DetailedDescription ??
      product.DescriptionDetail ??
      (isRecord(product.Description) ? product.Description.DetailedDescription : undefined) ??
      (isRecord(variation.Description) ? variation.Description.DetailedDescription : undefined),
  )
  const lifecycleStatus = text(product.ProductStatus ?? product.LifecycleStatus ?? variation.ProductStatus)
  const photoUrls = mediaUrls(product, variation, "photo")
  const videoUrls = mediaUrls(product, variation, "video")
  return {
    version: 1,
    source: "digikey",
    partNumber: variationPartNumber(product, variation, context.fallbackPartNumber ?? context.requestedPartNumber ?? ""),
    mpn: text(product.ManufacturerProductNumber ?? product.ManufacturerPartNumber ?? product.MPN ?? variation.ManufacturerProductNumber) ?? "",
    manufacturer: text(product.Manufacturer ?? product.ManufacturerName) ?? "",
    description: descriptionOf(product),
    ...(detailedDescription ? { detailedDescription } : {}),
    ...(lifecycleStatus ? { lifecycleStatus } : {}),
    ...(productUrl ? { productUrl } : {}),
    package: packageName,
    packaging,
    supplierDevicePackage,
    footprint: supplierDevicePackage ?? packageName,
    pinCount: pinCountOf(parameters, supplierDevicePackage, packageName),
    mountingType: text(variation.MountingType ?? product.MountingType) ?? parameterOf(parameters, "Mounting Type"),
    dimensions: normalizeDimensions(parameters, packageName),
    parameters,
    priceBreaks: normalizePriceBreaks(variation.StandardPricing ?? product.StandardPricing ?? variation.PriceBreaks),
    currency: "USD",
    stock: stockOf(product, variation),
    ...((datasheetUrl || photoUrls.length || videoUrls.length) && {
      media: {
        ...(datasheetUrl ? { datasheetUrl } : {}),
        ...(photoUrls.length ? { photoUrls } : {}),
        ...(videoUrls.length ? { videoUrls } : {}),
      },
    }),
    datasheet: datasheetRef(datasheetUrl),
    fetchedAt: now,
    checkedAt: now,
    lastError: null,
  }
}

export function normalizeDigiKeySearch(raw: unknown, _query: string, _normalizedQuery: string, limit: number, _now = Date.now()): CachedDigiKeySearchResult[] {
  const body = isRecord(raw) && isRecord(raw.ProductSearch) ? raw.ProductSearch : isRecord(raw) ? raw : {}
  const products = asArray(body.Products ?? body.ProductsList ?? body.Results)
  const results: CachedDigiKeySearchResult[] = []
  const seen = new Set<string>()
  for (const item of products) {
    if (!isRecord(item)) continue
    const product = isRecord(item.Product) ? item.Product : item
    const variations = variationsOf(product)
    for (const variation of variations) {
      const variationParams = parametersOf(product, variation)
      const mpn = text(product.ManufacturerProductNumber ?? product.ManufacturerPartNumber ?? product.MPN ?? variation.ManufacturerProductNumber) ?? ""
      const partNumber = variationPartNumber(product, variation, "")
      if (!partNumber || seen.has(partNumber)) continue
      seen.add(partNumber)
      const packageName = parameterOf(variationParams, "Package / Case")
      const packaging = text(variation.PackageType ?? product.PackageType)
      const supplierDevicePackage = parameterOf(variationParams, "Supplier Device Package") ?? null
      const priceBreaks = normalizePriceBreaks(variation.StandardPricing ?? product.StandardPricing ?? variation.PriceBreaks)
      const unit = priceBreaks[0]?.unitPriceUsd ?? null
      const datasheetUrl = findDatasheetUrl(product, variation)
      const productUrl = text(product.ProductUrl ?? variation.ProductUrl ?? variation.ProductLandingPageUrl)
      results.push({
        partNumber,
        mpn,
        manufacturer: text(product.Manufacturer ?? product.ManufacturerName) ?? "",
        description: descriptionOf(product),
        package: packageName,
        packaging,
        pinCount: pinCountOf(variationParams, supplierDevicePackage, packageName),
        stock: stockOf(product, variation),
        unitPriceUsd: unit,
        priceBreaks,
        datasheetAvailable: !!datasheetUrl,
        ...(productUrl ? { productUrl } : {}),
      })
      if (results.length >= limit) break
    }
    if (results.length >= limit) break
  }
  return results
}

