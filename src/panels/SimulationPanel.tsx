import { revealComponent } from "../editor/schematic/sheetActions"
import { CircleAlert, Crosshair, FileCode, TriangleAlert, X } from "lucide-react"
import { memo, useEffect, useMemo, useRef, useState } from "react"
import { parseValue } from "../lib/values"
import { useProjectStore } from "../store/projectStore"
import { namedFirst, plottedOf, runSimulation, setProbing, setSimSettings, setSource, togglePlotted, useSim } from "../store/simStore"
import { isTyping } from "../ui/keys"
import { levelOf, type Skipped, type SupplyRow, type Waveform } from "../sim/netlist"
import type { SimReport } from "../sim/simulate"
import { dB, extent, si, SUPPLY_FROM } from "../sim/format"
import { Segmented } from "../ui/controls"
import { CommitInput } from "../ui/form"
import { Select } from "../ui/select"
import { findPart } from "../model/library"
import { simFields } from "../sim/attached"
import { SimModelEditor } from "./SimModelEditor"

/** How long after an edit the circuit is simulated again: a burst of edits (typing a value) runs once. */
const SETTLE_MS = 250

/** A number as typed, its unit dropped: "10m", "4k7", "-12", "1M" and "1meg" (mega), "1e6". */
function parseSi(text: string, unit: string): number | null {
  const t = text.trim().replace(new RegExp(`${unit}$`, "i"), "").replace(/meg$/i, "M").replace(/\s+/g, "")
  if (t !== "" && Number.isFinite(Number(t))) return Number(t)
  const v = parseValue(t.replace(/^[-+]/, ""))
  return v === null ? null : t.startsWith("-") ? -v : v
}

/** A field for one number, shown with its unit's prefix and committed on Enter or leaving it; what it can't read, it says. */
function NumberField({ label, name = label, value, unit, onChange, positive }: { label: string; name?: string; value: number; unit: string; onChange: (v: number) => void; positive?: boolean }) {
  const [refused, setRefused] = useState<string | null>(null)
  return (
    <label className="flex min-w-[5rem] flex-1 flex-col gap-0.5">
      <span className="text-[11px] text-ink-2">{label}</span>
      <CommitInput
        mono
        ariaLabel={name}
        value={si(value, unit)}
        className="w-full"
        onCommit={(text) => {
          const v = parseSi(text, unit)
          const ok = v !== null && (!positive || v > 0)
          setRefused(ok ? null : positive && v !== null ? "Needs a number above 0." : `Can't read "${text.trim()}".`)
          if (ok) onChange(v)
        }}
      />
      {refused && (
        <span role="alert" className="text-[11px] text-danger">
          {refused}
        </span>
      )}
    </label>
  )
}

const KINDS = [
  { value: "dc", label: "DC" },
  { value: "step", label: "Step" },
  { value: "square", label: "Square" },
  { value: "sine", label: "Sine" },
] as const

/** A new waveform of a kind, starting from the voltage the source has now. */
function waveOfKind(kind: Waveform["kind"], volts: number): Waveform {
  if (kind === "step") return { kind, from: 0, to: volts || 5, at: 0 }
  if (kind === "square") return { kind, low: 0, high: volts || 5, freq: 1000 }
  if (kind === "sine") return { kind, offset: 0, amplitude: volts || 1, freq: 1000 }
  return { kind: "dc", volts }
}

/** Each waveform's numbers, as a source's row shows them: the waveform's field, and the lowest it may be. */
type Field = { key: string; label: string; unit: string; positive?: boolean; min?: number }
const FIELDS: Record<Waveform["kind"], Field[]> = {
  dc: [{ key: "volts", label: "Volts", unit: "V" }],
  step: [
    { key: "from", label: "From", unit: "V" },
    { key: "to", label: "To", unit: "V" },
    { key: "at", label: "At", unit: "s", min: 0 },
  ],
  square: [
    { key: "low", label: "Low", unit: "V" },
    { key: "high", label: "High", unit: "V" },
    { key: "freq", label: "Frequency", unit: "Hz", positive: true },
  ],
  sine: [
    { key: "offset", label: "Offset", unit: "V" },
    { key: "amplitude", label: "Peak", unit: "V" },
    { key: "freq", label: "Frequency", unit: "Hz", positive: true },
  ],
}

/**
 * The one field an operating point and an AC sweep read of each waveform: its value at time zero (`dcOf`), where they hold it.
 * Only a transient plays a step, a square or a sine.
 */
const HELD: Record<Waveform["kind"], Field> = {
  dc: FIELDS.dc[0],
  step: { key: "from", label: "Volts", unit: "V" },
  square: { key: "low", label: "Volts", unit: "V" },
  sine: { key: "offset", label: "Volts", unit: "V" },
}

/** A source's row. `timed`: the analysis plays waveforms (a transient), so the kind can be picked; otherwise the row is the level held. */
function SourceRow({ row, timed }: { row: SupplyRow; timed: boolean }) {
  // The source as set, ahead of the report: a second edit before the run answers builds on the first, not on the report's wave.
  const w = useSim((s) => s.settings.sources.find((x) => x.net === row.net)?.wave) ?? row.wave
  const set = (wave: Waveform) => setSource(row.net, wave)
  const values = w as unknown as Record<string, number>
  const kind = KINDS.find((k) => k.value === w.kind)!.label
  return (
    <li className="border-b border-chrome-2 px-4 py-2.5">
      <div className="flex items-center gap-2">
        <span className="mono min-w-0 flex-1 truncate text-[12.5px] text-ink" title={row.net}>
          {row.net}
        </span>
        {timed && <Select aria-label={`Source on ${row.net}`} fit value={w.kind} options={KINDS} onValueChange={(k) => set(waveOfKind(k as Waveform["kind"], levelOf(w)))} />}
        {row.from === "set" && (
          <button type="button" aria-label={`Stop driving ${row.net}`} title="Back to what its name says" className="rounded p-1 text-ink-2 hover:bg-chrome-2 hover:text-ink" onClick={() => setSource(row.net, null)}>
            <X size={13} />
          </button>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {(timed ? FIELDS[w.kind] : [HELD[w.kind]]).map((f) => (
          <NumberField
            key={f.key}
            label={f.label}
            name={`${row.net} ${f.label.toLowerCase()}`}
            unit={f.unit}
            positive={f.positive}
            value={values[f.key]}
            onChange={(v) => set({ ...w, [f.key]: Math.max(f.min ?? -Infinity, v) } as Waveform)}
          />
        ))}
      </div>
      <p className="mt-1 flex items-center gap-1 text-[11px] text-ink-2">
        {row.from === "assumed" && <TriangleAlert size={11} className="shrink-0 text-warn" />}
        {SUPPLY_FROM[row.from]}
      </p>
      {!timed && w.kind !== "dc" && <p className="mt-0.5 text-[11px] text-ink-2">{kind} in a transient; held at its start here.</p>}
    </li>
  )
}

/** The plot's lines, in the editor's own colours: as many as can be told apart (not the ink grey of the frame, the cursor and the labels: a net drawn in it read as part of the frame in dark). */
const LINE_COLOURS = ["stroke-brand", "stroke-select", "stroke-ok", "stroke-warn"]
const DOT_COLOURS = ["fill-brand", "fill-select", "fill-ok", "fill-warn"]
/** The dashes of the second line drawn on, the third...: lines are told apart without their colour too, and one alone is solid. */
const LINE_DASHES = [undefined, "6 3", "2 2", "8 3 2 3"]
const PLOT_W = 320
const PLOT_INSET = 6

/** How a plotted net's line is drawn: `colour` in LINE_COLOURS, `dash` in LINE_DASHES. */
type LineLook = { colour: number; dash: number }

/**
 * Each plotted net's look. Its colour is its own, by its place among the circuit's nets (so a net keeps it from a
 * transient to an AC sweep and as others are turned on and off), else the next one free; its dash is its rank among the
 * lines drawn.
 */
function looksOf(order: string[], plotted: string[]): Map<string, LineLook> {
  const looks = new Map<string, LineLook>()
  const taken = new Set<number>()
  for (const n of order.filter((n) => plotted.includes(n))) {
    let c = order.indexOf(n) % LINE_COLOURS.length
    while (taken.has(c) && taken.size < LINE_COLOURS.length) c = (c + 1) % LINE_COLOURS.length
    taken.add(c)
    looks.set(n, { colour: c, dash: looks.size % LINE_DASHES.length })
  }
  return looks
}

/** A line's stroke props, for the plot and for its chip. */
const strokeOf = (look: LineLook | undefined) => ({ className: LINE_COLOURS[look?.colour ?? 0], strokeDasharray: LINE_DASHES[look?.dash ?? 0] })

/** One axis of numbers: each plotted net's values, and how a value is written. */
interface Trace {
  title: string
  values: Record<string, number[]>
  fmt: (y: number) => string
  height: number
}

/** The index of the point of `xs` (ascending) nearest `x`. */
function nearest(xs: number[], x: number): number {
  let lo = 0
  let hi = xs.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (xs[mid] < x) lo = mid
    else hi = mid
  }
  return x - xs[lo] <= xs[hi] - x ? lo : hi
}

/**
 * One plot of a sweep against its x axis (time, or frequency on a log scale), with the cursor: a line at the point read, and a
 * dot on each net there. Pointing at it moves the cursor.
 */
const PlotFrame = memo(function PlotFrame({ xs, series, trace, looks, cursor, onPoint, verticals }: { xs: number[]; series: string[]; trace: Trace; looks: Map<string, LineLook>; cursor: number | null; onPoint: (i: number | null) => void; verticals: number[] }) {
  let { lo, hi } = extent(series.flatMap((n) => trace.values[n]))
  if (!series.length) [lo, hi] = [0, 1]
  if (hi - lo < 1e-9) {
    lo -= 0.5
    hi += 0.5
  }
  const x0 = xs[0]
  const x1 = xs[xs.length - 1]
  const px = (x: number) => ((x - x0) / (x1 - x0 || 1)) * PLOT_W
  const h = trace.height
  // The lines stop a few pixels inside the frame, so the labels at its corners are the lowest and highest values drawn.
  const py = (y: number) => h - PLOT_INSET - ((y - lo) / (hi - lo)) * (h - 2 * PLOT_INSET)
  // The lines' points, worked out when the run or the nets change, not at each move of the cursor (px and py follow from these).
  const seriesKey = series.join("\n")
  const points = useMemo(() => new Map(series.map((n) => [n, trace.values[n].map((y, i) => `${px(xs[i]).toFixed(2)},${py(y).toFixed(2)}`).join(" ")])), [xs, seriesKey, trace.values, lo, hi, h])
  return (
    <div>
      <div className="mono flex justify-between text-[10.5px] text-ink-2">
        <span>{trace.fmt(hi)}</span>
        <span>{trace.title}</span>
      </div>
      <svg
        aria-hidden
        viewBox={`0 0 ${PLOT_W} ${h}`}
        preserveAspectRatio="none"
        style={{ height: h }}
        className="block w-full cursor-crosshair touch-none rounded-[6px] border border-line bg-paper"
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          onPoint(nearest(xs, x0 + ((e.clientX - r.left) / r.width) * (x1 - x0)))
        }}
        onPointerLeave={() => onPoint(null)}
      >
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={PLOT_W} y1={h * f} y2={h * f} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
        {verticals.map((x) => (
          <line key={x} x1={px(x)} x2={px(x)} y1={0} y2={h} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        ))}
        {series.map((n) => (
          <polyline
            key={n}
            points={points.get(n)}
            fill="none"
            {...strokeOf(looks.get(n))}
            strokeWidth={1.6}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
        ))}
        {cursor !== null && (
          <g>
            <line x1={px(xs[cursor])} x2={px(xs[cursor])} y1={0} y2={h} className="stroke-ink-2" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
            {series.map((n) => (
              <ellipse key={n} cx={px(xs[cursor])} cy={py(trace.values[n][cursor])} rx={2.6} ry={2.6} className={DOT_COLOURS[looks.get(n)?.colour ?? 0]} />
            ))}
          </g>
        )}
      </svg>
      <div className="mono mt-0.5 text-[10.5px] text-ink-2">{trace.fmt(lo)}</div>
    </div>
  )
})

/**
 * A transient's or an AC sweep's plots: volts (or gain in dB) and, for AC, the phase in degrees under it, sharing one cursor.
 * The cursor follows the pointer; with the plot focused, the arrow keys step it (Shift: ten points), Home and End go to the
 * ends, Escape hides it. What it reads is written under the plots, and said to a screen reader.
 */
function SweepPlots({ report, plotted, looks }: { report: SimReport; plotted: string[]; looks: Map<string, LineLook> }) {
  const sweep = report.sweep!
  const ac = report.analysis === "ac"
  const xs = useMemo(() => (ac ? sweep.x.map(Math.log10) : sweep.x), [ac, sweep.x])
  const series = plotted.filter((n) => sweep.volts[n])
  const [cursor, setCursor] = useState<number | null>(null)
  // A new run can have fewer points: a cursor past its end is dropped.
  const at = cursor !== null && cursor < xs.length ? cursor : null
  const traces: Trace[] = [
    { title: ac ? "gain" : "volts", values: sweep.volts, fmt: (y) => (ac ? dB(y) : si(y, "V")), height: ac ? 120 : 150 },
    ...(ac && sweep.phase ? [{ title: "phase", values: sweep.phase, fmt: (y: number) => `${Math.round(y)}°`, height: 80 }] : []),
  ]
  const xWord = ac ? "frequency" : "time"
  // An AC sweep's decades (10 Hz, 100 Hz, 1 kHz...): lines through the plots and their labels under them, to read a corner by.
  const decades = useMemo(() => {
    if (!ac) return []
    const out: number[] = []
    for (let k = Math.ceil(xs[0] - 1e-9); k <= xs[xs.length - 1] + 1e-9; k++) out.push(k)
    return out
  }, [ac, xs])
  const where = (x: number) => `${((x - xs[0]) / (xs[xs.length - 1] - xs[0] || 1)) * 100}%`
  const readout =
    at === null
      ? ""
      : `At ${si(sweep.x[at], ac ? "Hz" : "s")}: ${series.map((n) => `${n} ${traces[0].fmt(sweep.volts[n][at])}${ac && sweep.phase ? ` ${Math.round(sweep.phase[n][at])}°` : ""}`).join(", ")}`
  const label = series.length ? `${ac ? "Gain and phase" : "Voltage"} of ${series.join(", ")} against ${xWord}. Arrow keys read it point by point.` : "Nothing plotted"
  return (
    <figure className="px-4 pt-3">
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={xs.length - 1}
        aria-valuenow={at ?? 0}
        aria-valuetext={readout || "No point read yet"}
        className="space-y-1.5 rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-select"
        onKeyDown={(e) => {
          const step = e.shiftKey ? 10 : 1
          const last = xs.length - 1
          const from = at ?? (e.key === "ArrowLeft" ? last + 1 : -1)
          const next = e.key === "ArrowRight" ? Math.min(last, from + step) : e.key === "ArrowLeft" ? Math.max(0, from - step) : e.key === "Home" ? 0 : e.key === "End" ? last : undefined
          if (next !== undefined) {
            e.preventDefault()
            setCursor(next)
          } else if (e.key === "Escape" && at !== null) {
            e.stopPropagation()
            setCursor(null)
          }
        }}
      >
        {traces.map((t) => (
          <PlotFrame key={t.title} xs={xs} series={series} trace={t} looks={looks} cursor={at} onPoint={setCursor} verticals={decades} />
        ))}
      </div>
      {ac ? (
        <div aria-hidden className="mono relative mt-0.5 h-4 text-[10px] text-ink-2">
          {decades.map((k, i) => (
            <span key={k} className={`absolute top-0 ${i === 0 ? "" : i === decades.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: where(k) }}>
              {si(10 ** k, "Hz").replace(" ", "")}
            </span>
          ))}
        </div>
      ) : (
        <div className="mt-0.5 flex justify-end text-[10.5px] text-ink-2">
          <span className="mono">
            {si(sweep.x[0], "s")} to {si(sweep.x[sweep.x.length - 1], "s")}
          </span>
        </div>
      )}
      {/* A screen reader hears the point from the slider's value as the keys move it, not at every move of the pointer. */}
      <figcaption className="mono mt-1 min-h-[16px] text-[11px] text-ink">
        {readout || <span className="text-ink-2">Point at the plot to read it.</span>}
      </figcaption>
    </figure>
  )
}

/** The chips under the plot: a net's colour and name, pressed to draw it or not. */
function PlotPicker({ order, plotted, looks }: { order: string[]; plotted: string[]; looks: Map<string, LineLook> }) {
  return (
    <div className="flex flex-wrap gap-1 px-4 pb-3 pt-2">
      {order.map((n) => {
        const on = plotted.includes(n)
        return (
          <button
            key={n}
            type="button"
            aria-pressed={on}
            onClick={() => togglePlotted(n)}
            className={`mono flex h-6 items-center gap-1.5 rounded-full border px-2 text-[11.5px] ${on ? "border-line bg-raised text-ink" : "border-transparent text-ink-2 hover:bg-chrome-2 hover:text-ink"}`}
          >
            {on ? (
              <svg width="14" height="6" aria-hidden className="shrink-0">
                <line x1="0" y1="3" x2="14" y2="3" strokeWidth="2" {...strokeOf(looks.get(n))} />
              </svg>
            ) : (
              <span className="size-2 shrink-0 rounded-full border border-ink-2" />
            )}
            {n}
          </button>
        )
      })}
    </div>
  )
}

/**
 * Whether a part left out could take a maker's model: a chip, a transistor, a diode, a regulator or an opto with no model of
 * ours. Not a connector, a switch or a part whose value wasn't read (an inductor with no value needs its value, not a model).
 */
const takesModel = (s: Skipped) => /^(U|IC|Q|D|LED|OK|ISO|VR|PS|Z|AR)\d/i.test(s.ref) && !/^marked not simulated|^no \w+ read/.test(s.why)

/** The part a result's key names: `U1.VOUT` (a chip's output current) is U1. */
const refOf = (key: string) => key.replace(/\..*$/, "")

/** Show a part on the schematic by a result's key. */
function revealPart(key: string) {
  const ref = refOf(key)
  const c = useProjectStore.getState().project?.components.find((x) => x.ref === ref && !findPart(x.partId)?.unitOf)
  if (c) revealComponent(c)
}

/** A part's reference in a list: a button that shows it on the schematic. */
function PartRef({ name }: { name: string }) {
  const ref = refOf(name)
  return (
    <button type="button" title={`Show ${ref} on the schematic`} className="mono min-w-0 truncate rounded text-left text-ink-2 underline-offset-2 hover:text-ink hover:underline" onClick={() => revealPart(name)}>
      {name}
    </button>
  )
}

const OpResults = memo(function OpResults({ report }: { report: SimReport }) {
  const op = report.op!
  const ordered = namedFirst(Object.keys(op.volts))
  const amps = Object.entries(op.amps)
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-3 px-4 py-3 text-[12.5px] @[22rem]:grid-cols-2">
      <section>
        <h3 className="mb-1 text-[11px] font-[600] text-ink-2">Nets</h3>
        <dl>
          {ordered.map((n) => (
            <div key={n} className="flex justify-between gap-2 py-0.5">
              <dt className="mono min-w-0 truncate text-ink-2" title={n}>
                {n}
              </dt>
              <dd className="mono shrink-0 text-ink">{si(op.volts[n], "V")}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section>
        <h3 className="mb-1 text-[11px] font-[600] text-ink-2">Currents</h3>
        <dl>
          {amps.map(([ref, a]) => (
            <div key={ref} className="flex justify-between gap-2 py-0.5">
              <dt className="min-w-0 truncate">
                <PartRef name={ref} />
              </dt>
              <dd className="mono shrink-0 text-ink" title={ref.includes(".") ? "Out of the chip's output" : undefined}>
                {si(a, "A")}
              </dd>
            </div>
          ))}
          {Object.entries(op.supplied).map(([net, a]) => (
            <div key={net} className="flex justify-between gap-2 py-0.5">
              <dt className="mono min-w-0 truncate text-ink-2" title={`What ${net} gives`}>
                {net} gives
              </dt>
              <dd className="mono shrink-0 text-ink">{si(a, "A")}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  )
})

/**
 * Runs the simulation a moment after each edit or change of settings. A component of its own, which draws nothing, so the
 * panel isn't drawn again on every change of the project (a drag changes it at each move).
 */
function SimRunner() {
  const project = useProjectStore((s) => s.project)
  const settings = useSim((s) => s.settings)
  const probing = useSim((s) => s.probing)
  useEffect(() => {
    if (!project) return
    const timer = setTimeout(() => void runSimulation(project), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [project, settings])
  // Escape ends probing wherever the focus is, unless a field has it; closing the panel ends it too.
  useEffect(() => {
    if (!probing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isTyping(e)) setProbing(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [probing])
  useEffect(() => () => setProbing(false), [])
  return null
}

/**
 * The Simulation tab: SPICE (ngspice) on the open schematic, run again a moment after each edit while the tab is shown.
 * An operating point writes each net's voltage on the schematic (`editor/schematic/SimTags.tsx`); a transient or an AC sweep
 * draws the nets picked under its plot. Sources replace what a supply's name says, or drive a net that had none; only a
 * transient plays their waveforms, so the other two show each source as the level they hold it at.
 */
export function SimulationPanel() {
  const settings = useSim((s) => s.settings)
  const status = useSim((s) => s.status)
  const report = useSim((s) => s.report)
  const plotted = useMemo(() => plottedOf(settings, report), [report, settings])
  const probing = useSim((s) => s.probing)
  // Every net of the circuit in one order, so a net's colour is the same in every plot; the chips are the ones this plot has.
  const order = useMemo(() => namedFirst(report?.nets ?? []), [report])
  const shownOrder = useMemo(() => order.filter((n) => report?.sweep?.volts[n]), [order, report])
  const looks = useMemo(() => looksOf(order, plotted), [order, plotted])
  const supplyNets = report?.supplies.map((s) => s.net) ?? []
  const drivable = report?.nets.filter((n) => !supplyNets.includes(n)) ?? []
  // The part whose maker's model is being added or edited.
  const [editing, setEditing] = useState<string | null>(null)
  /** The button that opened the model editor: focus goes back to it when the editor closes. */
  const opener = useRef<HTMLElement | null>(null)
  const openEditor = (ref: string, from: HTMLElement) => {
    opener.current = from
    setEditing(ref)
  }
  const closeEditor = () => {
    setEditing(null)
    requestAnimationFrame(() => opener.current?.isConnected && opener.current.focus())
  }
  const components = useProjectStore((s) => s.project?.components)
  // A model the part carries by default counts; one taken off (written empty over a default) doesn't.
  const withModels = useMemo(
    () =>
      (components ?? []).flatMap((c) => {
        const part = findPart(c.partId)
        const sim = part && !part.unitOf ? simFields(c, part) : null
        return sim?.text !== undefined ? [{ c, name: sim.name ?? "" }] : []
      }),
    [components],
  )

  return (
    <section aria-label="Simulation" className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <SimRunner />
      {/* The padding keeps a field the keyboard reaches from going under the sticky header. */}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto [scroll-padding-top:9rem]">
        <div className="sticky top-0 z-10 border-b border-line bg-surface px-4 py-3">
          <Segmented
            size="sm"
            value={settings.analysis}
            onChange={(analysis) => {
              setSimSettings({ analysis, plotted: undefined })
              if (analysis === "op") setProbing(false)
            }}
            options={[
              { value: "op", label: "Operating point" },
              { value: "tran", label: "Transient" },
              { value: "ac", label: "AC sweep" },
            ]}
          />
          {settings.analysis === "tran" && (
            <div className="mt-2 flex gap-2">
              <NumberField label="Length" unit="s" positive value={settings.stop} onChange={(stop) => setSimSettings({ stop })} />
            </div>
          )}
          {settings.analysis === "ac" && (
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <NumberField label="From" unit="Hz" positive value={settings.from} onChange={(from) => setSimSettings({ from })} />
              <NumberField label="To" unit="Hz" positive value={settings.to} onChange={(to) => setSimSettings({ to })} />
              <label className="flex basis-full flex-col gap-0.5">
                <span className="text-[11px] text-ink-2">Input</span>
                <Select aria-label="AC input" value={settings.input} placeholder="Pick a source" options={supplyNets.map((n) => ({ value: n, label: n }))} onValueChange={(input) => setSimSettings({ input })} />
              </label>
            </div>
          )}
          <p role="status" className="mt-2 text-[11.5px] text-ink-2">
            {status === "loading" ? "Loading the simulator…" : status === "running" ? "Simulating…" : report && !report.problems.length ? "SPICE (ngspice), updated as you edit." : ""}
          </p>
        </div>

        {editing && <SimModelEditor key={editing} refName={editing} onClose={closeEditor} />}
        {report?.problems.length ? (
          <div role="alert" className="flex gap-2 border-b border-line bg-danger-soft px-4 py-3 text-[12.5px] text-ink">
            <CircleAlert size={15} className="mt-0.5 shrink-0 text-danger" />
            <ul className="space-y-1">
              {report.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {/* The last answer stays while the next is worked out, dimmed: it is of the circuit before the edit. */}
        <div aria-busy={status !== "idle"} className={status === "idle" ? undefined : "opacity-70 transition-opacity"}>
          {report?.op && <OpResults report={report} />}
          {report?.sweep && (
            <>
              <SweepPlots report={report} plotted={plotted} looks={looks} />
              <div className="flex items-center gap-2 px-4">
                <button
                  type="button"
                  aria-pressed={probing}
                  onClick={() => setProbing(!probing)}
                  className={`flex h-6 shrink-0 items-center gap-1.5 rounded-[6px] border px-2 text-[11.5px] font-medium ${probing ? "border-select bg-select-soft text-ink" : "border-line text-ink-2 hover:bg-chrome-2 hover:text-ink"}`}
                >
                  <Crosshair size={12} />
                  Probe
                </button>
                <span className="min-w-0 text-[11px] text-ink-2">{probing ? "Click a wire on the schematic to plot it, again to take it off. Esc stops." : "Or pick nets below."}</span>
              </div>
              <PlotPicker order={shownOrder} plotted={plotted} looks={looks} />
            </>
          )}
        </div>

        {report && (
          <section className="border-t border-line">
            <h3 className="px-4 pb-1 pt-3 text-[11px] font-[600] text-ink-2">Sources</h3>
            <ul>
              {report.supplies.map((row) => (
                <SourceRow key={row.net} row={row} timed={settings.analysis === "tran"} />
              ))}
            </ul>
            {drivable.length > 0 && (
              <div className="px-4 py-2.5">
                <Select aria-label="Drive a net" value="" placeholder="Drive a net…" options={drivable.map((n) => ({ value: n, label: n }))} onValueChange={(net) => setSource(net, settings.analysis === "tran" ? { kind: "step", from: 0, to: 5, at: 0 } : { kind: "dc", volts: 5 })} />
              </div>
            )}
          </section>
        )}

        {report && report.skipped.length > 0 && (
          <section className="border-t border-line px-4 py-3">
            <h3 className="mb-1 text-[11px] font-[600] text-ink-2">Not simulated ({report.skipped.length})</h3>
            <ul className="space-y-0.5 text-[12px] text-ink-2">
              {report.skipped.map((s, i) => (
                <li key={`${s.ref}-${i}`} className="flex items-start gap-2">
                  <span className="min-w-0 flex-1">
                    <PartRef name={s.ref} /> {s.why}
                  </span>
                  {takesModel(s) && (
                    <button type="button" className="h-6 shrink-0 rounded px-1.5 text-[11.5px] text-ink-2 hover:bg-chrome-2 hover:text-ink" aria-label={`Add a SPICE model to ${s.ref}`} onClick={(e) => openEditor(s.ref, e.currentTarget)}>
                      Add model
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {withModels.length > 0 && (
          <section className="border-t border-line px-4 py-3">
            <h3 className="mb-1 text-[11px] font-[600] text-ink-2">Makers' models</h3>
            <ul className="space-y-0.5 text-[12px] text-ink-2">
              {withModels.map(({ c, name }) => (
                <li key={c.id} className="flex items-center gap-2">
                  <FileCode size={12} className="shrink-0 text-ink-3" />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="mono text-ink">{c.ref}</span> {name}
                  </span>
                  <button type="button" className="h-6 shrink-0 rounded px-1.5 text-[11.5px] text-ink-2 hover:bg-chrome-2 hover:text-ink" aria-label={`Edit the SPICE model of ${c.ref}`} onClick={(e) => openEditor(c.ref, e.currentTarget)}>
                    Edit
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {report && report.notes.length > 0 && (
          <section className="border-t border-line px-4 py-3">
            <h3 className="mb-1 text-[11px] font-[600] text-ink-2">Notes</h3>
            <ul className="space-y-1 text-[12px] text-ink-2">
              {report.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </section>
  )
}
