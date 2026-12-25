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
  const mmValues = [...raw.matchAll(/(\d+(?:\.\d+)?)\s*mm\b/gi)].map((m) => Number(m[1]))
  if (mmValues.length >= 2) {
    return {
      lengthMm: round(mmValues[0]),
      widthMm: round(mmValues[1]),
      heightMm: mmValues.length >= 3 ? round(mmValues[2]) : null,
      raw,
    }
  }
  const inchValues = [...raw.matchAll(/(\d+(?:\.\d+)?)\s*(?:in\b|")/gi)].map((m) => Number(m[1]) * 25.4)
  if (inchValues.length >= 2) {
    return {
      lengthMm: round(inchValues[0]),
      widthMm: round(inchValues[1]),
      heightMm: inchValues.length >= 3 ? round(inchValues[2]) : null,
      raw,
    }
  }
  return { lengthMm: null, widthMm: null, heightMm: null, raw }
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
  return text(product.Description ?? product.ProductDescription ?? product.DetailedDescription) ?? ""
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

export interface NormalizeProductContext {
  requestedPartNumber?: string
  fallbackPartNumber?: string
  now?: number
}

export function normalizeDigiKeyProduct(raw: unknown, context: NormalizeProductContext = {}): CachedDigiKeyProduct {
  const product = productRecord(raw)
  const variation = pickVariation(product, context.requestedPartNumber)
  const parameters = normalizeParameters(product.Parameters ?? variation.Parameters)
  const packageName = parameterOf(parameters, "Package / Case", "Package/Case", "Package") ?? text(variation.PackageType ?? product.PackageType)
  const supplierDevicePackage = parameterOf(parameters, "Supplier Device Package") ?? null
  const datasheetUrl = findDatasheetUrl(product, variation)
  const now = context.now ?? Date.now()
  const productUrl = text(product.ProductUrl ?? variation.ProductUrl ?? variation.ProductLandingPageUrl)
  const detailedDescription = text(product.DetailedDescription ?? product.DescriptionDetail)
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
    supplierDevicePackage,
    footprint: supplierDevicePackage ?? packageName,
    pinCount: parseNumericPrefix(parameterOf(parameters, "Number of Pins", "Pin Count")),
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
      const variationParams = normalizeParameters(product.Parameters ?? variation.Parameters)
      const mpn = text(product.ManufacturerProductNumber ?? product.ManufacturerPartNumber ?? product.MPN ?? variation.ManufacturerProductNumber) ?? ""
      const partNumber = variationPartNumber(product, variation, "")
      if (!partNumber || seen.has(partNumber)) continue
      seen.add(partNumber)
      const packageName = text(variation.PackageType ?? product.PackageType) ?? parameterOf(variationParams, "Package / Case", "Package/Case", "Package")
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
        pinCount: parseNumericPrefix(parameterOf(variationParams, "Number of Pins", "Pin Count")),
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

