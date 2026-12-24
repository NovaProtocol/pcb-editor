// Shared sizes for the library's IC sockets and JST connectors: the parts (`partsConnectors.ts`),
// their lands (`footprintConnectors.ts`) and KiCad 3D models (`libraryModelSources.ts`) all read
// these lists, so a count added to a part is added to its land and model too.

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

/** DIP socket sizes with 7.62 mm rows that KiCad 10.0.7 has both a footprint and a socket model for. */
export const DIP_SOCKET_NARROW = [4, 6, 8, 14, 16, 18, 20, 24, 28]

/** Wide DIP socket sizes (15.24 mm rows) with a KiCad socket footprint and model. */
export const DIP_SOCKET_WIDE = [24, 28, 32, 40]

export type JstSeries = "PH" | "XH" | "SH" | "GH" | "EH"

export interface JstSeriesSpec {
  /** Pitch as written in descriptions, in millimetres. */
  pitch: string
  /** Vertical header counts with a KiCad 10.0.7 footprint and stock 3D model. */
  vertical: number[]
  /** Horizontal / right-angle header counts with a KiCad 10.0.7 footprint and stock 3D model. */
  horizontal: number[]
}

export const JST_SERIES: Record<JstSeries, JstSeriesSpec> = {
  PH: { pitch: "2.0", vertical: range(2, 16), horizontal: range(2, 16) },
  XH: { pitch: "2.5", vertical: [...range(2, 16), 20], horizontal: range(2, 16) },
  SH: { pitch: "1.0", vertical: range(2, 15), horizontal: [...range(2, 15), 20] },
  GH: { pitch: "1.25", vertical: range(2, 14), horizontal: range(2, 14) },
  EH: { pitch: "2.5", vertical: range(2, 15), horizontal: range(2, 15) },
}

/** JST vertical parts the library already had before the expansion, kept as they were. */
export const JST_EXISTING_VERTICAL = new Set([
  "jst_ph_2",
  "jst_ph_3",
  "jst_ph_4",
  "jst_xh_2",
  "jst_xh_3",
  "jst_xh_4",
])
