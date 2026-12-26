import { isSimField } from "../sim/attached"
import { isSchematicPart, valueText } from "../model/instances"
import { valueKey } from "../model/symbolDrawing"
import { findPart } from "../model/library"
import { inBom } from "../model/partFlags"
import { withRuleAreaFlags } from "../model/ruleAreas"
import type { Project } from "../model/types"
import type { CachedDigiKeyProduct } from "../model/digikey"
import { costTotals, lineCost, normalizeBoardCount, parseCustomPrice, round2, unitPriceText, usdAmountText } from "../model/digikeyCost"
import { repositoryEntry } from "../model/partsRepository"

/** Quote a CSV field when it contains separators, quotes, newlines or edge whitespace. */
export function csvField(value: string | number): string {
  const s = String(value)
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export const csvRow = (fields: (string | number)[]) => fields.map(csvField).join(",")

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** Whether a component's `props.excludeFromBom` takes it out of the BOM: 1, true or yes, whatever the case. */
export function isExcludedFromBomProps(props: Record<string, string> | undefined): boolean {
  const value = props?.excludeFromBom?.trim().toLowerCase()
  return value === "1" || value === "true" || value === "yes"
}

/** One line of the bill of materials: a distinct part, with every reference that is one. */
export interface BomLine {
  partId: string
  refs: string[]
  value: string
  footprint: string
  properties: string
  mpn: string
  description: string
  /** The valid manual unit price from `props.price`, else null. */
  customPrice: number | null
  /** The manual price text as written in `props.price` when valid, else empty. */
  priceText: string
}

/** The lines of the bill of materials in the order the CSV lists them, line 1 first: what the assembly drawing numbers parts by. */
export function bomLines(source: Project): BomLine[] {
  // A flag on a sheet symbol is the flag of every part on the sheet, and one on a rule area of every part it touches.
  const project = withRuleAreaFlags(source)
  const groups = new Map<string, BomLine>()
  for (const c of project.components) {
    const part = findPart(c.partId)
    // The other units of a part are symbols of it, not parts: a part is one line however many units it has.
    if (!part || !isSchematicPart(part) || part.unitOf) continue
    // A part brought in from KiCad can be marked virtual, not in the BOM, board only or do not populate.
    if (!inBom(c)) continue
    // A component excluded by its props stays on the schematic and board, and is left out of the BOM.
    if (isExcludedFromBomProps(c.props)) continue
    const value = valueText(c, part)
    const customPrice = parseCustomPrice(c.props.price)
    const mpn = c.props.mpn ?? part.mpn ?? ""
    // An imported symbol has no land until it is linked to a board; the footprint its file names is carried as text.
    const footprint = c.footprint || c.props.Footprint || ""
    // Every property can pick a different physical part (a 16 V and a 50 V 10uF cap), so all of
    // them are in the key, and the ones the other columns don't show are listed.
    const properties = Object.entries(c.props)
      // Simulation fields (KiCad's Sim.*, a maker's model) pick no physical part: two parts that differ only there are one line.
      .filter(([k, v]) => k !== part.valueProp && k !== valueKey(c, part) && k !== "mpn" && !isSimField(k) && !(k === "Footprint" && v === footprint) && v !== "")
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join("; ")
    const key = JSON.stringify([c.partId, value, footprint, mpn, properties])
    const g = groups.get(key)
    if (g) {
      g.refs.push(c.ref)
      continue
    }
    groups.set(key, {
      partId: c.partId,
      refs: [c.ref],
      value,
      footprint,
      properties,
      mpn,
      description: part.description,
      customPrice,
      priceText: customPrice !== null ? c.props.price.trim() : "",
    })
  }
  return [...groups.values()].map((g) => ({ ...g, refs: g.refs.sort(naturalCompare) })).sort((a, b) => naturalCompare(a.refs[0], b.refs[0]))
}

export interface BomCsvOptions {
  boardCount?: number
  /** Cached DigiKey products keyed by canonical DigiKey part number. */
  products?: ReadonlyMap<string, CachedDigiKeyProduct>
  /** Maps a BOM line's part id to its repository entry id (strips a unit suffix, for example). */
  repositoryPartIdOf?: (partId: string) => string
  /** DigiKey part number resolved for a BOM line (repository link or by-MPN cached DigiKey lookup). */
  digikeyPartNumberForLine?: (line: BomLine) => string | null | undefined
  /** Manual USD unit price for a BOM line; overrides DigiKey pricing, null or undefined falls back to the line's props.price. */
  customPriceForLine?: (line: BomLine) => number | null | undefined
}

export const BOM_HEADER = [
  "Designators",
  "Quantity",
  "Batch Qty",
  "Value",
  "Footprint",
  "Properties",
  "MPN",
  "DigiKey PN",
  "Unit Price (USD)",
  "Line Cost / Board (USD)",
  "Line Cost / Batch (USD)",
  "DigiKey Status",
  "Description",
] as const

export function bomCsv(source: Project, options?: BomCsvOptions): string {
  const boardCount = normalizeBoardCount(options?.boardCount ?? source.boardCount)
  const lines = bomLines(source)
  const costs = lines.map((line) => {
    const override = options?.customPriceForLine?.(line)
    const customPrice = typeof override === "number" && Number.isFinite(override) && override >= 0 ? override : override === undefined ? line.customPrice : null
    const repoId = options?.repositoryPartIdOf ? options.repositoryPartIdOf(line.partId) : line.partId
    const explicitPartNumber = options?.digikeyPartNumberForLine?.(line)
    const partNumber =
      customPrice !== null
        ? null
        : explicitPartNumber !== undefined
          ? explicitPartNumber
          : (options?.products ? repositoryEntry(repoId)?.digikey?.partNumber : null) ?? null
    const product = partNumber && options?.products ? options.products.get(partNumber) : undefined
    return { line, partNumber, cost: lineCost(line.refs.length, boardCount, product, !!partNumber, customPrice) }
  })
  const rows = [csvRow([...BOM_HEADER])]
  for (const { line, partNumber, cost } of costs) {
    const priced = cost.status === "priced" || cost.status === "custom"
    rows.push(
      csvRow([
        line.refs.join(", "),
        line.refs.length,
        cost.batchQty,
        line.value,
        line.footprint,
        line.properties,
        line.mpn,
        partNumber ?? "",
        priced && cost.unitPriceUsd !== null ? unitPriceText(cost.unitPriceUsd) : "",
        priced && cost.lineBoardCostUsd !== null ? usdAmountText(round2(cost.lineBoardCostUsd)) : "",
        priced && cost.lineBatchCostUsd !== null ? usdAmountText(cost.lineBatchCostUsd) : "",
        cost.status,
        line.description,
      ]),
    )
  }
  const totals = costTotals(
    costs.map((c) => c.cost),
    boardCount,
  )
  const batchText = usdAmountText(totals.totalBatchCostUsd)
  const boardText = usdAmountText(totals.totalBoardCostUsd)
  rows.push(
    csvRow([
      `TOTAL COMPONENT COST (${boardCount} boards)`,
      "",
      totals.totalPricedBatchQty,
      "",
      "",
      "",
      "",
      "",
      "",
      boardText,
      batchText,
      `${totals.priced} priced, ${totals.notCounted} not counted`,
      "",
    ]),
  )
  rows.push(
    csvRow([
      "COMPONENT COST PER BOARD",
      "",
      totals.totalPricedQtyPerBoard,
      "",
      "",
      "",
      "",
      "",
      "",
      boardText,
      "",
      "",
      `Batch total ${batchText} / ${boardCount} boards`,
    ]),
  )
  return rows.join("\n") + "\n"
}
