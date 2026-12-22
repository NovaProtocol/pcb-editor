import { fail, ok, type ToolInput, type ToolSpec } from "../ai/toolKit"
import { simEngine } from "./engine"
import type { Analysis, SourceSetting, Waveform } from "./netlist"
import { dB, extent, si, SUPPLY_FROM } from "./format"
import { simulateProject, type SimReport } from "./simulate"

/** A waveform in a few words, as the panel and Sakura show it. */
export function waveWords(w: Waveform): string {
  switch (w.kind) {
    case "dc":
      return si(w.volts, "V")
    case "step":
      return `step ${si(w.from, "V")} to ${si(w.to, "V")} at ${si(w.at, "s")}`
    case "square":
      return `square ${si(w.low, "V")} to ${si(w.high, "V")}, ${si(w.freq, "Hz")}`
    case "sine":
      return `sine ${si(w.amplitude, "V")} peak on ${si(w.offset, "V")}, ${si(w.freq, "Hz")}`
  }
}

/** Where a gain first falls 3 dB under its start, read between the two points around it on the log axis; -1 if it never does. */
export function cornerHz(x: number[], db: number[]): number {
  const target = db[0] - 3
  const i = db.findIndex((g) => g <= target)
  if (i <= 0) return -1
  const f = (target - db[i - 1]) / (db[i] - db[i - 1])
  return 10 ** (Math.log10(x[i - 1]) + f * (Math.log10(x[i]) - Math.log10(x[i - 1])))
}


/**
 * How a net that switches repeats: its frequency, and the share of each cycle it spends above the midpoint of its range.
 * Edges are the crossings of that midpoint, counted once the net has gone 10 % of its range past it (so noise doesn't count).
 * The first cycle is skipped, since the start cuts it short or stretches it (a 555's first charge from 0 V), and the range and
 * midpoint are read from what is left. Says nothing unless that has two full cycles of a steady swing, sampled at least 6
 * times a cycle (coarser, and the edges would beat against the sampling).
 */
export function rhythm(x: number[], v: number[]): { freq: number; duty: number } | undefined {
  /** Rising and falling edge times in v[from..], the net starting on the side of the midpoint it is on. */
  const edges = (from: number, mid: number, margin: number) => {
    const rises: number[] = []
    const falls: number[] = []
    let high = v[from] >= mid
    for (let i = from + 1; i < v.length; i++) {
      if (high ? v[i] >= mid - margin : v[i] <= mid + margin) continue
      high = !high
      // Back to the sample pair that crossed the midpoint, and read the time between them.
      let j = i - 1
      while (j > from && (v[j] >= mid) === (v[i] >= mid)) j--
      ;(high ? rises : falls).push(v[j + 1] === v[j] ? x[j + 1] : x[j] + ((mid - v[j]) / (v[j + 1] - v[j])) * (x[j + 1] - x[j]))
    }
    return { rises, falls }
  }
  const range = (from: number, to: number) => {
    const { lo, hi } = extent(v.slice(from, to))
    return { lo, hi, swing: hi - lo, mid: (lo + hi) / 2 }
  }
  const whole = range(0, v.length)
  if (!(whole.swing > 1e-3 && whole.swing > 0.01 * Math.max(Math.abs(whole.lo), Math.abs(whole.hi)))) return undefined
  const first = edges(0, whole.mid, 0.1 * whole.swing).rises[0]
  if (first === undefined) return undefined
  const start = x.findIndex((t) => t >= first)
  const last = range(start, v.length)
  const { rises, falls } = edges(start, last.mid, 0.1 * last.swing)
  if (rises.length < 3) return undefined
  // A ring that dies away (an underdamped step) crosses the midpoint too, but its swing falls: a steady one holds.
  const half = start + Math.floor((v.length - start) / 2)
  const [a, b] = [range(start, half).swing, range(half, v.length).swing]
  if (Math.min(a, b) < 0.8 * Math.max(a, b)) return undefined
  const span = rises.at(-1)! - rises[0]
  const step = (x.at(-1)! - x[0]) / (x.length - 1)
  if (span / (rises.length - 1) < 6 * step) return undefined
  let up = 0
  let k = 0
  for (const r of rises.slice(0, -1)) {
    while (k < falls.length && falls[k] < r) k++
    up += (k < falls.length ? falls[k] : r) - r
  }
  return { freq: (rises.length - 1) / span, duty: up / span }
}

/** The tool's answer: plain lines, numbers in SI, nets by name and parts by reference. */
export function reportText(r: SimReport, nets?: string[]): string {
  const lines: string[] = []
  const pick = (names: string[]) => (nets?.length ? names.filter((n) => nets.includes(n)) : names)
  if (r.problems.length) lines.push(`Didn't run: ${r.problems.join(" ")}`)
  if (r.op) {
    lines.push("Operating point:")
    lines.push(`- Nets: ${pick(Object.keys(r.op.volts)).map((n) => `${n} ${si(r.op!.volts[n], "V")}`).join(", ")}`)
    const amps = Object.entries(r.op.amps)
    // A chip's output current is keyed by its pin (U1.VOUT), and flows out of it.
    const chips = amps.some(([key]) => key.includes(".")) ? "; out of a chip's output, as REF.PIN" : ""
    if (amps.length) lines.push(`- Currents (into pin 1, the anode, collector, drain or +${chips}): ${amps.map(([ref, a]) => `${ref} ${si(a, "A")}`).join(", ")}`)
  }
  if (r.sweep) {
    const { x, volts, phase } = r.sweep
    const names = pick(Object.keys(volts)).slice(0, 16)
    if (r.analysis === "tran") {
      lines.push(`Transient, 0 to ${si(x.at(-1) ?? 0, "s")}, ${x.length} points:`)
      for (const n of names) {
        const v = volts[n]
        const avg = v.reduce((s, y) => s + y, 0) / v.length
        const { lo, hi } = extent(v)
        const beat = rhythm(x, v)
        const repeats = beat ? `, ${beat.freq < 1 ? `${Number(beat.freq.toPrecision(3))} Hz` : si(beat.freq, "Hz")} (period ${si(1 / beat.freq, "s")}), duty ${Math.round(beat.duty * 100)} %` : ""
        lines.push(`- ${n}: min ${si(lo, "V")}, max ${si(hi, "V")}, average ${si(avg, "V")}, end ${si(v.at(-1)!, "V")}${repeats}`)
      }
    } else {
      lines.push(`AC sweep, ${si(x[0], "Hz")} to ${si(x.at(-1) ?? 0, "Hz")} (gain against the 1 V input):`)
      for (const n of names) {
        const db = volts[n]
        const corner = cornerHz(x, db)
        const at3 = corner > 0 ? `, 3 dB down at ${si(corner, "Hz")}` : ""
        lines.push(`- ${n}: ${dB(db[0])} at the start${at3}, ${dB(db.at(-1)!)} and ${Math.round(phase![n].at(-1)!) || 0}° at the end`)
      }
    }
  }
  if (r.supplies.length) lines.push(`Supplies: ${r.supplies.map((s) => `${s.net} ${waveWords(s.wave)} (${SUPPLY_FROM[s.from]})${r.op && s.net in r.op.supplied ? `, gives ${si(r.op.supplied[s.net], "A")}` : ""}`).join("; ")}`)
  if (r.skipped.length) lines.push(`Not simulated: ${r.skipped.map((s) => `${s.ref} (${s.why})`).join(", ")}`)
  for (const n of r.notes) lines.push(`Note: ${n}`)
  return lines.join("\n")
}

function waveOf(s: ToolInput): Waveform | string {
  const n = (k: string, fallback?: number) => (typeof s[k] === "number" ? (s[k] as number) : fallback)
  switch (s.kind) {
    case "dc":
      return n("volts") !== undefined ? { kind: "dc", volts: n("volts")! } : "a dc source needs volts"
    case "step":
      return n("to") !== undefined ? { kind: "step", from: n("from", 0)!, to: n("to")!, at: n("at", 0)! } : "a step needs to"
    case "square":
      return n("high") !== undefined && n("freq", 0)! > 0 ? { kind: "square", low: n("low", 0)!, high: n("high")!, freq: n("freq")! } : "a square wave needs high and freq"
    case "sine":
      return n("amplitude") !== undefined && n("freq", 0)! > 0 ? { kind: "sine", offset: n("offset", 0)!, amplitude: n("amplitude")!, freq: n("freq")! } : "a sine needs amplitude and freq"
    default:
      return "kind is dc, step, square or sine"
  }
}

export const simulateTool: ToolSpec<SimReport | { error: string }> = {
  name: "simulate",
  description:
    "Simulate the schematic with SPICE (ngspice) and read the numbers: an operating point (each net's voltage, each part's current, what each supply gives), a transient (each net's min, max, average and end over time, and the frequency, period and duty of a net that switches) or an AC sweep (each net's gain in dB, its 3 dB point, and phase). " +
    "Resistors, capacitors, inductors, potentiometers, diodes, LEDs (forward voltage by colour), Zeners, Schottkys, NPN/PNP and N/P MOSFETs, batteries and switches are simulated with typical models; " +
    "so are linear regulators (78xx, 79xx, 1117s, AP2112, MCP1700, XC6206, ME6211, LM317, LM337...), shunt references (TL431, LM4040, LM385), op-amps (LM358/324, TL07x/08x, MCP60xx, NE5532, OPA, TLV9xxx, any of KiCad's op-amp library...), LM393/339/311 comparators, 555s and PC817-class optocouplers, with generic models of their family (each is noted), and a part from the parts database with the SPICE model it stores; switching regulators, chargers and other chips, modules and connectors are not (their pins are left open) and are listed with why. " +
    "Supplies come from net names (5V, 3V3, +12V); a supply named without a voltage (VCC, VIN) is assumed and said: set it with sources. Ground is GND or a ground symbol. " +
    "Use it after building an analog or power block to check currents, dividers, filters and timing, and report the numbers to the user.",
  input_schema: {
    type: "object",
    properties: {
      analysis: { type: "string", enum: ["op", "tran", "ac"], description: "op: DC operating point. tran: over time. ac: frequency sweep" },
      stop: { type: "number", description: "tran: how long to simulate, in seconds" },
      step: { type: "number", description: "tran: seconds between points (default stop/1000)" },
      from: { type: "number", description: "ac: start frequency in Hz (default 10)" },
      to: { type: "number", description: "ac: end frequency in Hz (default 1e6)" },
      input: { type: "string", description: "ac: the net whose source carries the 1 V test signal: a supply or a net in sources" },
      sources: {
        type: "array",
        description: "Drive nets against ground, replacing what their names give: a supply's voltage, or a signal into an input. Only tran plays a wave; op and ac hold it at its start",
        items: {
          type: "object",
          properties: {
            net: { type: "string" },
            kind: { type: "string", enum: ["dc", "step", "square", "sine"] },
            volts: { type: "number", description: "dc" },
            from: { type: "number", description: "step: volts before (default 0)" },
            to: { type: "number", description: "step: volts after" },
            at: { type: "number", description: "step: when, in seconds (default 0)" },
            low: { type: "number", description: "square: low volts (default 0)" },
            high: { type: "number", description: "square: high volts" },
            freq: { type: "number", description: "square, sine: hertz" },
            offset: { type: "number", description: "sine: DC volts (default 0)" },
            amplitude: { type: "number", description: "sine: peak volts" },
          },
          required: ["net", "kind"],
        },
      },
      nets: { type: "array", items: { type: "string" }, description: "Only report these nets (default all)" },
    },
    required: ["analysis"],
  },
  async prepare(project, input, ctx) {
    const sources: SourceSetting[] = []
    for (const s of (input.sources as ToolInput[] | undefined) ?? []) {
      const wave = waveOf(s)
      if (typeof wave === "string") return { error: `Source on ${String(s.net)}: ${wave}.` }
      sources.push({ net: String(s.net), wave })
    }
    const num = (k: string) => (typeof input[k] === "number" ? (input[k] as number) : undefined)
    let analysis: Analysis
    if (input.analysis === "tran") {
      if (!(num("stop")! > 0)) return { error: "A transient needs stop, in seconds." }
      analysis = { kind: "tran", stop: num("stop")!, ...(num("step") && { step: num("step") }) }
    } else if (input.analysis === "ac") {
      if (typeof input.input !== "string") return { error: "An AC sweep needs input: the net carrying the test signal." }
      analysis = { kind: "ac", from: num("from") ?? 10, to: num("to") ?? 1e6, input: input.input }
    } else analysis = { kind: "op" }
    const engine = await simEngine(ctx.simulator)
    if (!engine) return { error: "Simulation isn't available here." }
    return simulateProject(project, { analysis, sources }, engine, ctx.signal)
  },
  run(project, input, prepared) {
    if (!prepared) return fail(project, "Simulation isn't available here.")
    if ("error" in prepared) return fail(project, prepared.error)
    const text = reportText(prepared, input.nets as string[] | undefined)
    // What stops the circuit is an answer, as run_checks' findings are, not the tool failing: the same call is made again once it's fixed.
    if (prepared.problems.length) return ok(project, text, "Simulation didn't run")
    const what = prepared.analysis === "op" ? "operating point" : prepared.analysis === "tran" ? "transient" : "AC sweep"
    return ok(project, text, `Simulated the ${what}${prepared.skipped.length ? `, ${prepared.skipped.length} part(s) not simulated` : ""}`)
  },
}
