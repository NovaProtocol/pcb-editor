import { create } from "zustand"
import type { Project } from "../model/types"
import { simEngine } from "../sim/engine"
import { buildNetlist, type Analysis, type Netlist, type SimRequest, type SourceSetting, type Waveform } from "../sim/netlist"
import { reportBase, simulateNetlist, type SimReport } from "../sim/simulate"
import { extent } from "../sim/format"
import { isAutoNetName } from "../model/netNames"

/** Named nets first, then the ones named for a pin. */
export const namedFirst = (nets: string[]) => [...nets.filter((n) => !isAutoNetName(n)), ...nets.filter(isAutoNetName)]

/** What the Simulation panel runs: an analysis and the sources the user set. Kept for this session, for one project at a time; never saved. */
export interface SimSettings {
  analysis: Analysis["kind"]
  /** Transient: seconds simulated. */
  stop: number
  /** AC: the sweep's ends in hertz, and the net whose source carries the 1 V signal. */
  from: number
  to: number
  input: string
  sources: SourceSetting[]
  /** The nets the plot draws; absent, the first few the report has. */
  plotted?: string[]
}

export const DEFAULT_SIM: SimSettings = { analysis: "op", stop: 0.01, from: 10, to: 1e6, input: "", sources: [] }

interface SimState {
  /** The project the settings and the report are of. */
  projectId: string | null
  /** Probe: a click on a wire, pin or label on the schematic adds its net to the plot, or takes it off. */
  probing: boolean
  settings: SimSettings
  /** `loading`: the engine's first start (it is large); `running`: a run of the latest edit; `idle`: the report is of the project as it is. */
  status: "idle" | "loading" | "running"
  report: SimReport | null
}

export const useSim = create<SimState>(() => ({ projectId: null, probing: false, settings: DEFAULT_SIM, status: "idle", report: null }))

/** The most nets a plot draws: as many as its colours tell apart. */
export const MAX_PLOTTED = 4

/** The nets a plot starts with: named ones that move, then any that move, a few at most. */
export function defaultPlotted(r: SimReport): string[] {
  const series = r.sweep?.volts ?? {}
  const moves = (n: string) => {
    const { lo, hi } = extent(series[n])
    return hi - lo > 1e-9
  }
  return namedFirst(Object.keys(series).filter(moves)).slice(0, MAX_PLOTTED)
}

/** The nets the plot draws: the ones picked that still have a curve (a net renamed or gone holds no slot), else the first few that move. */
export function plottedOf(settings: SimSettings, report: SimReport | null): string[] {
  const sweep = report?.sweep
  if (!sweep) return []
  return settings.plotted ? settings.plotted.filter((n) => sweep.volts[n]) : defaultPlotted(report)
}

/**
 * Plot a net, or stop plotting it (a probe's click, a chip under the plot). The oldest goes when the plot is full. Says why when
 * the net has no line to draw.
 */
export function togglePlotted(net: string): string | null {
  const { settings, report } = useSim.getState()
  if (!report?.sweep) return null
  if (!report.sweep.volts[net]) {
    return report.analysis === "ac"
      ? `${net} has no curve in this sweep: ground, a DC supply or a net the input doesn't reach.`
      : `${net} has no curve: ground, or a net no simulated part reaches.`
  }
  const plotted = plottedOf(settings, report)
  setSimSettings({ plotted: plotted.includes(net) ? plotted.filter((p) => p !== net) : [...plotted, net].slice(-MAX_PLOTTED) })
  return null
}

export const setProbing = (probing: boolean) => useSim.setState({ probing })

/** The request the settings make. */
export function requestOf(s: SimSettings): SimRequest {
  const analysis: Analysis = s.analysis === "tran" ? { kind: "tran", stop: s.stop } : s.analysis === "ac" ? { kind: "ac", from: s.from, to: s.to, input: s.input } : { kind: "op" }
  return { analysis, sources: s.sources }
}

export function setSimSettings(change: Partial<SimSettings>) {
  useSim.setState((s) => ({ settings: { ...s.settings, ...change } }))
}

/** Drive a net with a waveform, or (null) give it back to what its name says. */
export function setSource(net: string, wave: Waveform | null) {
  const { sources } = useSim.getState().settings
  setSimSettings({ sources: wave ? [...sources.filter((s) => s.net !== net), { net, wave }] : sources.filter((s) => s.net !== net) })
}

let seq = 0
let lastKey = ""
let engineReady = false
/** The run in the engine now: the next waits for it, and is dropped if a newer one came meanwhile. */
let inflight: Promise<void> = Promise.resolve()

/** What a run is of: the netlist and every name its report shows (a rename leaves the netlist's own names as they were). */
const keyOf = (n: Netlist) => JSON.stringify([n.text, [...n.nodes], n.supplies, n.skipped, [...n.currents.keys()], n.problems])

/**
 * Run the open project as the settings say, unless the circuit and settings are what the last run had (an edit that
 * moved a symbol). One run is in the engine at a time; an edit made meanwhile waits, and only the newest one waiting runs.
 */
export async function runSimulation(project: Project) {
  const state = useSim.getState()
  if (state.projectId !== project.id) {
    // Another project's settings and answer don't carry over; the first project keeps what was set before its first run.
    useSim.setState({ projectId: project.id, report: null, ...(state.projectId !== null && { settings: DEFAULT_SIM }) })
    lastKey = ""
  }
  let { settings } = useSim.getState()
  let netlist = buildNetlist(project, requestOf(settings))
  const fix: Partial<SimSettings> = {}
  // A source on a net renamed, deleted or tied to ground since it was set is taken off, and the report says so.
  const gone = settings.sources.filter((s) => (netlist.nodes.get(s.net) ?? "0") === "0")
  const notes = gone.map((s) => `The source on ${s.net} was taken off: that net is gone, or is ground now.`)
  if (gone.length) fix.sources = settings.sources.filter((s) => !gone.includes(s))
  // An AC sweep needs an input: the source the user set, else the first supply, until they pick one.
  if (settings.analysis === "ac" && !netlist.supplies.some((s) => s.net === settings.input)) {
    const input = (netlist.supplies.find((s) => s.from === "set") ?? netlist.supplies[0])?.net
    if (input) fix.input = input
  }
  if (Object.keys(fix).length) {
    setSimSettings(fix)
    settings = useSim.getState().settings
    netlist = buildNetlist(project, requestOf(settings))
  }
  const request = requestOf(settings)
  const key = keyOf(netlist)
  if (key === lastKey) return
  lastKey = key
  const mine = ++seq
  const base = reportBase(netlist, request)
  if (netlist.problems.length) {
    useSim.setState({ status: "idle", report: { ...base, notes: [...base.notes, ...notes], problems: netlist.problems } })
    return
  }
  useSim.setState({ status: engineReady ? "running" : "loading" })
  const previous = inflight
  let release = () => {}
  inflight = new Promise<void>((done) => (release = done))
  try {
    await previous
    if (mine !== seq) return
    let report: SimReport
    try {
      const engine = await simEngine()
      report = engine ? await simulateNetlist(netlist, request, engine) : { ...base, problems: ["Simulation isn't available here."] }
    } catch (err) {
      // The engine's code didn't download (a page older than the site), or a fault of ours: said, not left at "Loading…".
      console.error("simulate:", err)
      report = { ...base, problems: ["The simulator couldn't run. Reload the page and try again."] }
    }
    if (mine !== seq) return
    engineReady ||= !!report.op || !!report.sweep
    // A run that failed is tried again on the next edit, not skipped as one already made.
    if (!report.op && !report.sweep) lastKey = ""
    useSim.setState({ status: "idle", report: { ...report, notes: [...report.notes, ...notes] } })
  } finally {
    release()
  }
}
