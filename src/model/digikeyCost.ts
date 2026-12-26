import type { CachedDigiKeyProduct, DigiKeyPriceBreak } from "./digikey"

export type DigiKeyLineStatus = "priced" | "custom" | "unlinked" | "missing" | "no price"

export interface DigiKeyLineCost {
  status: DigiKeyLineStatus
  qtyPerBoard: number
  batchQty: number
  unitPriceUsd: number | null
  /** line batch cost rounded to 2 decimals. */
  lineBatchCostUsd: number | null
  /** line batch cost divided by boards, kept to 4 decimals in the helper. */
  lineBoardCostUsd: number | null
}

export interface DigiKeyCostTotals {
  boardCount: number
  totalBatchCostUsd: number
  totalBoardCostUsd: number
  priced: number
  notCounted: number
  totalLines: number
  totalPricedQtyPerBoard: number
  totalPricedBatchQty: number
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000
}

export function normalizeBoardCount(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 100000 ? value : 1
}

/** A manual USD unit price from `props.price`: a non-negative decimal string, else null. */
export function parseCustomPrice(value: unknown): number | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return null
  const price = Number(text)
  return Number.isFinite(price) && price >= 0 ? price : null
}

/** The price break with the largest quantity at or below `batchQty`; null when none applies. */
export function priceBreakFor(breaks: readonly DigiKeyPriceBreak[], batchQty: number): DigiKeyPriceBreak | null {
  if (!Number.isFinite(batchQty) || batchQty < 1) return null
  let chosen: DigiKeyPriceBreak | null = null
  for (const item of breaks) {
    if (!Number.isFinite(item.quantity) || !Number.isFinite(item.unitPriceUsd)) continue
    if (item.quantity <= batchQty && (!chosen || item.quantity > chosen.quantity)) chosen = item
  }
  return chosen
}

export function lineCost(
  qtyPerBoard: number,
  boardCountInput: number,
  product: CachedDigiKeyProduct | null | undefined,
  linked: boolean,
  customPrice?: number | null,
): DigiKeyLineCost {
  const boardCount = normalizeBoardCount(boardCountInput)
  const batchQty = qtyPerBoard * boardCount
  if (typeof customPrice === "number" && Number.isFinite(customPrice) && customPrice >= 0) {
    const lineBatchCostUsd = round2(batchQty * customPrice)
    return {
      status: "custom",
      qtyPerBoard,
      batchQty,
      unitPriceUsd: customPrice,
      lineBatchCostUsd,
      lineBoardCostUsd: round4(lineBatchCostUsd / boardCount),
    }
  }
  if (!linked) {
    return { status: "unlinked", qtyPerBoard, batchQty, unitPriceUsd: null, lineBatchCostUsd: null, lineBoardCostUsd: null }
  }
  if (!product) {
    return { status: "missing", qtyPerBoard, batchQty, unitPriceUsd: null, lineBatchCostUsd: null, lineBoardCostUsd: null }
  }
  const priceBreak = priceBreakFor(product.priceBreaks, batchQty)
  if (!priceBreak) {
    return { status: "no price", qtyPerBoard, batchQty, unitPriceUsd: null, lineBatchCostUsd: null, lineBoardCostUsd: null }
  }
  const lineBatchCostUsd = round2(batchQty * priceBreak.unitPriceUsd)
  return {
    status: "priced",
    qtyPerBoard,
    batchQty,
    unitPriceUsd: priceBreak.unitPriceUsd,
    lineBatchCostUsd,
    lineBoardCostUsd: round4(lineBatchCostUsd / boardCount),
  }
}

export function costTotals(lines: readonly DigiKeyLineCost[], boardCountInput: number): DigiKeyCostTotals {
  const boardCount = normalizeBoardCount(boardCountInput)
  let batchSum = 0
  let priced = 0
  let totalPricedQtyPerBoard = 0
  let totalPricedBatchQty = 0
  for (const line of lines) {
    if ((line.status !== "priced" && line.status !== "custom") || line.lineBatchCostUsd === null) continue
    priced += 1
    batchSum += line.lineBatchCostUsd
    totalPricedQtyPerBoard += line.qtyPerBoard
    totalPricedBatchQty += line.batchQty
  }
  const totalBatchCostUsd = round2(batchSum)
  return {
    boardCount,
    totalBatchCostUsd,
    totalBoardCostUsd: round2(totalBatchCostUsd / boardCount),
    priced,
    notCounted: lines.length - priced,
    totalLines: lines.length,
    totalPricedQtyPerBoard,
    totalPricedBatchQty,
  }
}

/** USD unit price with up to 4 decimals, trailing zeros trimmed (plain decimal digits, no symbol). */
export function unitPriceText(value: number): string {
  return value.toFixed(4).replace(/\.?0+$/, "")
}

export function usdAmountText(value: number): string {
  return value.toFixed(2)
}
