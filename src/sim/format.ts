// How the simulation's numbers are written: in the panel, on the schematic, in notes and for Sakura.

import type { SupplyRow } from "./netlist"

/** Three significant figures and an SI prefix: "2.32 V", "9.21 mA". */
export function si(value: number, unit: string): string {
  if (!Number.isFinite(value)) return `? ${unit}`
  const abs = Math.abs(value)
  if (abs < 1e-15) return `0 ${unit}`
  const prefixes: [number, string][] = [[1e9, "G"], [1e6, "M"], [1e3, "k"], [1, ""], [1e-3, "m"], [1e-6, "µ"], [1e-9, "n"], [1e-12, "p"]]
  const [scale, prefix] = prefixes.find(([s]) => abs >= s * 0.9995) ?? prefixes[prefixes.length - 1]
  return `${Number((value / scale).toPrecision(3))} ${prefix}${unit}`
}

/** Decibels to one place, never "-0.0". */
export const dB = (g: number) => `${(Math.round(g * 10) / 10 || 0).toFixed(1)} dB`

/** Where a supply's waveform came from, in words. */
export const SUPPLY_FROM: Record<SupplyRow["from"], string> = { name: "from its name", assumed: "assumed: its name has no voltage", set: "set for this run" }

/** A series' lowest and highest values, in one pass (a spread into Math.min fails on long series). */
export function extent(values: Iterable<number>): { lo: number; hi: number } {
  let lo = Infinity
  let hi = -Infinity
  for (const v of values) {
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  return { lo, hi }
}
