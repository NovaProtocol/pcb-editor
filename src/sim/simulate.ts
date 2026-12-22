import type { Project } from "../model/types"
import { SimEngineError, type EngineResult, type SimEngine } from "./engine"
import { buildNetlist, type Netlist, type SimRequest, type Skipped, type SupplyRow } from "./netlist"

/** One simulation's answer, by the schematic's own names: nets by name, parts by reference. */
export interface SimReport {
  analysis: SimRequest["analysis"]["kind"]
  /** Why it didn't run, or why its numbers can't be trusted, in plain words. Empty when it ran. */
  problems: string[]
  notes: string[]
  supplies: SupplyRow[]
  skipped: Skipped[]
  /** The circuit's nets other than ground, solved or not: what a source can drive. */
  nets: string[]
  /** Operating point: each net's voltage, the current into each part's first pin (anode, collector, drain, +), and what each supply gives. */
  op?: { volts: Record<string, number>; amps: Record<string, number>; supplied: Record<string, number> }
  /** Transient (seconds) or AC (hertz): the x axis, and each net's volts (transient) or gain in dB and phase in degrees (AC). */
  sweep?: { x: number[]; volts: Record<string, number[]>; phase?: Record<string, number[]> }
}

/** Lines of ngspice's log that mean its numbers are not an answer. */
const FATAL = /(^|\s)error\b|aborted|timestep too small|singular matrix|failed|no convergence|cannot|unknown|not found/i
/** Lines that look fatal but are ngspice reporting what it tried next, and the start-up chatter. */
const BENIGN = /gmin stepping|source stepping|initialization file|^Note:|^Using /i

/** A phase in degrees made continuous: a step of more than 180° between points is the wrap of atan2, not the circuit's. */
function unwrap(degrees: number[]): number[] {
  let turn = 0
  return degrees.map((d, i) => {
    if (i > 0) {
      const step = d - degrees[i - 1]
      if (step > 180) turn -= 360
      else if (step < -180) turn += 360
    }
    return d + turn
  })
}

/** The netlist's vector names are lowercase (`v(n1)`, `i(vam3)`). */
const volts = (node: string) => (node === "0" ? null : `v(${node})`)

/** What a report says whether or not it ran. */
export function reportBase(netlist: Netlist, request: SimRequest): Omit<SimReport, "problems"> {
  const nets = [...netlist.nodes].flatMap(([name, node]) => (node === "0" ? [] : [name]))
  return { analysis: request.analysis.kind, notes: [...netlist.notes], supplies: netlist.supplies, skipped: netlist.skipped, nets }
}

export function readReport(netlist: Netlist, request: SimRequest, result: EngineResult): SimReport {
  const base = reportBase(netlist, request)
  const fatal = result.log.filter((l) => FATAL.test(l) && !BENIGN.test(l.trim()))
  const x = result.vectors.time ?? result.vectors.frequency
  const empty = !Object.keys(result.vectors).length || (request.analysis.kind !== "op" && !x?.length)
  if (fatal.length || empty) {
    // ngspice names our nodes ("check node n5"): say the net's name instead.
    const netOf = new Map([...netlist.nodes].map(([name, node]) => [node, name]))
    const plain = (l: string) =>
      l
        .replace(/^\s*(warning|error):\s*/i, "")
        .replace(/\bnode\s+(n\d+)\b/g, (whole, node: string) => (netOf.has(node) ? `net ${netOf.get(node)}` : whole))
        .replace(/\s+/g, " ")
        .trim()
    const said = [...new Set(fatal.map(plain))].slice(0, 3)
    return { ...base, problems: [`The simulation didn't converge${said.length ? `: ${said.join("; ")}` : ""}.`] }
  }
  const at = (vector: string | null, i = 0) => (vector === null ? 0 : (result.vectors[vector]?.[i] ?? NaN))
  // ngspice's last resort for an operating point is a short transient, which big capacitors may not have settled in.
  if (result.log.some((l) => /transient op started/i.test(l))) base.notes.push("The operating point was only found by a short run in time: values on nets with large capacitors may not have settled.")

  if (request.analysis.kind === "op") {
    const v: Record<string, number> = {}
    for (const [net, node] of netlist.nodes) {
      const name = volts(node)
      // A net only unsimulated parts touch isn't in the circuit ngspice solved: it has no voltage, not "?".
      if (name === null || result.vectors[name]) v[net] = at(name)
    }
    const amps: Record<string, number> = {}
    for (const [ref, how] of netlist.currents) {
      amps[ref] = "vector" in how ? how.sign * at(how.vector) : (at(volts(how.volts[0])) - at(volts(how.volts[1]))) / how.ohms
    }
    const supplied: Record<string, number> = {}
    for (const [net, vector] of netlist.supplyCurrents) supplied[net] = -at(vector)
    return { ...base, problems: [], op: { volts: v, amps, supplied } }
  }

  const series: Record<string, number[]> = {}
  const phase: Record<string, number[]> = {}
  for (const [net, node] of netlist.nodes) {
    const name = volts(node)
    // Ground has no curve, in time as in frequency: the probe and Sakura's report say so rather than draw a flat zero.
    const re = name === null ? undefined : result.vectors[name]
    if (name === null || !re) continue
    if (request.analysis.kind === "ac") {
      const im = result.imag?.[name] || re.map(() => 0)
      const gain = re.map((r, i) => Math.hypot(r, im[i]))
      // A net the input never reaches (a DC supply) has no gain to show; a notch's zero is drawn at -300 dB.
      if (gain.every((g) => g < 1e-12)) continue
      series[net] = gain.map((g) => 20 * Math.log10(Math.max(g, 1e-15)))
      phase[net] = unwrap(re.map((r, i) => (Math.atan2(im[i], r) * 180) / Math.PI))
    } else series[net] = re
  }
  return { ...base, problems: [], sweep: { x, volts: series, ...(request.analysis.kind === "ac" && { phase }) } }
}

/**
 * Simulate the project's schematic. Never throws for a circuit's own fault: what stops it (no ground,
 * nothing powering it, no convergence, the engine not loading or taking too long) is in `problems`.
 */
export const simulateProject = (project: Project, request: SimRequest, engine: SimEngine, signal?: AbortSignal): Promise<SimReport> =>
  simulateNetlist(buildNetlist(project, request), request, engine, signal)

/** `simulateProject` for a netlist already written from the project. */
export async function simulateNetlist(netlist: Netlist, request: SimRequest, engine: SimEngine, signal?: AbortSignal): Promise<SimReport> {
  const base = reportBase(netlist, request)
  if (netlist.problems.length) return { ...base, problems: netlist.problems }
  try {
    return readReport(netlist, request, await engine.run(netlist.text, signal))
  } catch (err) {
    if (!(err instanceof SimEngineError)) throw err
    // ngspice stops outright on a model parameter it doesn't know, and the run then never answers: a maker's model is the first suspect.
    const suspect = netlist.makers.length && (err.kind === "timeout" || err.kind === "crashed") ? ` ${netlist.makers.join(", ")} ${netlist.makers.length > 1 ? "use makers' models" : "uses a maker's model"}, which may be what stopped it: check its .model parameters.` : ""
    if (err.kind === "timeout" || err.kind === "busy") return { ...base, problems: [err.message + suspect] }
    // Not the circuit's fault: kept for whoever looks into it, and said plainly.
    console.error("simulate:", err.kind, err.message)
    return { ...base, problems: [(err.kind === "load" ? "The simulator couldn't load. Try again in a moment." : "The simulator stopped unexpectedly. Try again in a moment.") + suspect] }
  }
}
