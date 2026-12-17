import { useMemo, useState } from "react"
import { geometryOf, geometryWords, impedanceOf, isPairStructure, layerSurround, STRUCTURE_LABEL, structuresOf, symmetric, widthFor, type Geometry, type Structure } from "../model/impedance"
import { classValuesOfClass, defaultClassName, setClassField, setDefaultClassField } from "../model/netClasses"
import { formatLength } from "../model/rules"
import { copperLayers, layerLabel, layerType } from "../model/stack"
import type { CopperLayer, DesignRules, Project } from "../model/types"
import { projectApi } from "../store/projectStore"
import { Button, Field, Segmented } from "../ui/controls"
import { CommitInput, LengthInput, Row, Section, useLengthUnit } from "../ui/form"
import { Select } from "../ui/select"

// #432: the impedance calculator. A layer, a structure and a target impedance give the width (a pair's at a gap); a width gives the impedance.
// The geometry is the stackup's (`model/impedance.ts`): the dielectric to the copper layers each side, the copper's thickness, the mask. The
// answer can be written into a net class in one step: a single track's width as its trace width, a pair's as its pair width and gap.

type Mode = "width" | "impedance"

const commitRules = (fn: (r: DesignRules) => DesignRules) => projectApi().commit((p) => ({ ...p, rules: fn(p.rules), updatedAt: Date.now() }))

/** A width written to a class: to the micrometre. */
const um = (mm: number) => Math.round(mm * 1000) / 1000

const ohms = (z: number) => `${z.toFixed(z < 100 ? 1 : 0)} Ω`

/** The structure's name with what the geometry makes it: a stripline symmetric or not. */
function structureLabel(s: Structure, g: Geometry | null): string {
  if ((s === "stripline" || s === "pair-stripline") && g) return `${STRUCTURE_LABEL[s]} (${symmetric(g) ? "symmetric" : "asymmetric"})`
  return STRUCTURE_LABEL[s]
}

export function ImpedanceSection({ project }: { project: Project }) {
  const unit = useLengthUnit()
  const board = project.board
  const rules = project.rules
  const all = copperLayers(board)
  // A plane layer carries no tracks: the calculator offers the others (all of them when every layer is a plane).
  const signal = all.filter((l) => layerType(board, l) !== "power")
  const layers = signal.length ? signal : all
  const [layerPick, setLayer] = useState<CopperLayer | null>(null)
  const layer = layerPick && layers.includes(layerPick) ? layerPick : layers[0]
  const surround = useMemo(() => layerSurround(board, layer), [board, layer])
  const offered = surround ? structuresOf(surround) : []
  const [structurePick, setStructure] = useState<Structure | null>(null)
  const structure = structurePick && offered.includes(structurePick) ? structurePick : offered[0]
  const g = surround && structure ? geometryOf(surround, structure) : null
  const pair = !!structure && isPairStructure(structure)
  const [mode, setMode] = useState<Mode>("width")
  const [targets, setTargets] = useState({ single: 50, pair: 100 })
  const target = pair ? targets.pair : targets.single
  const classes = rules.netClasses ?? []
  const [className, setClassName] = useState<string>(classes.find((c) => c.diffPairGap !== undefined)?.name ?? "")
  const chosen = classes.some((c) => c.name === className) ? className : ""
  const values = classValuesOfClass(rules, chosen)
  const [gapPick, setGap] = useState<number | null>(null)
  const gap = gapPick ?? values.diffPairGap ?? rules.clearance
  const [widthPick, setWidth] = useState<number | null>(null)
  const width = widthPick ?? (pair ? (values.diffPairWidth ?? values.traceWidth) : values.traceWidth)
  /** What Apply last wrote: its note is shown while the class still has those values (an undo takes it away). */
  const [appliedRaw, setApplied] = useState<{ note: string; className: string; width: number; gap?: number } | null>(null)

  const appliedValues = appliedRaw ? classValuesOfClass(rules, appliedRaw.className) : null
  const applied =
    appliedRaw && appliedValues && (appliedRaw.gap !== undefined ? appliedValues.diffPairWidth === appliedRaw.width && appliedValues.diffPairGap === appliedRaw.gap : appliedValues.traceWidth === appliedRaw.width) ? appliedRaw.note : null

  const result = useMemo(() => {
    if (!g) return null
    const w = mode === "width" ? widthFor(g, target, pair ? gap : 0) : width
    if (w === null) return { w: null, z: null }
    return { w, z: impedanceOf(g, w, pair ? gap : 0) }
  }, [g, mode, target, width, gap, pair])

  if (!surround) {
    return (
      <Section title="Impedance" id="impedance">
        <p className="text-[12px] text-ink-2">The stackup&apos;s rows don&apos;t match the board&apos;s copper layers, so the calculator has no geometry. Write out the standard stackup above.</p>
      </Section>
    )
  }
  const w = result?.w ?? null
  const minWidth = rules.minTraceWidth ?? 0
  const minGap = rules.minClearance ?? 0
  const classLabel = chosen || defaultClassName(rules)
  const apply = () => {
    if (w === null) return
    const width = um(w)
    if (pair) {
      const s = um(gap)
      commitRules((r) => (chosen ? setClassField(setClassField(r, chosen, "diffPairWidth", width), chosen, "diffPairGap", s) : setDefaultClassField(setDefaultClassField(r, "diffPairWidth", width), "diffPairGap", s)))
      setApplied({ note: `${classLabel}'s pairs are now ${formatLength(width, unit, true)} wide, ${formatLength(s, unit, true)} apart.`, className: chosen, width, gap: s })
    } else {
      commitRules((r) => (chosen ? setClassField(r, chosen, "traceWidth", width) : { ...r, traceWidth: width }))
      setApplied({ note: `${classLabel}'s traces are now ${formatLength(width, unit, true)} wide.`, className: chosen, width })
    }
  }
  const dielectric = (d: { thickness: number; er: number }) => `${formatLength(d.thickness, unit, true)}, εr ${Number(d.er.toFixed(2))}`
  return (
    <Section title="Impedance" id="impedance">
      <p className="text-[11.5px] text-ink-3">The width a track needs for an impedance, from the stackup below: the dielectric to the copper layers next to it, which are its reference planes.</p>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
        <Field label="Layer">
          <Select
            aria-label="Layer of the track"
            value={layer}
            options={layers.map((l) => ({ value: l, label: layerLabel(board, l) }))}
            onValueChange={(l) => {
              setLayer(l as CopperLayer)
              setApplied(null)
            }}
          />
        </Field>
        <Field label="Structure">
          <Select
            aria-label="Structure"
            value={structure ?? ""}
            options={offered.map((s) => ({ value: s, label: structureLabel(s, surround ? geometryOf(surround, s) : null) }))}
            onValueChange={(s) => {
              setStructure(s as Structure)
              setApplied(null)
            }}
          />
        </Field>
      </div>
      {g && (
        <p className="text-[11.5px] text-ink-2" aria-label="Geometry">
          {geometryWords(board, layer, g)}: {formatLength(g.h, unit, true)}
          {g.h2 !== undefined ? ` and ${formatLength(g.h2, unit, true)}` : ""}, εr {Number(g.er.toFixed(2))}, copper {formatLength(g.t, unit, true)}
          {g.cover ? `, under ${g.structure === "embedded" && surround.above && surround.below ? "dielectric" : "solder mask"} ${dielectric(g.cover)}` : ""}
          {!surround.own ? ` (the standard ${all.length}-layer stackup)` : ""}
        </p>
      )}
      <Segmented
        size="sm"
        value={mode}
        onChange={(m) => {
          setMode(m)
          setApplied(null)
        }}
        options={[
          { value: "width", label: "Width for an impedance" },
          { value: "impedance", label: "Impedance of a width" },
        ]}
      />
      <div className="grid grid-cols-2 gap-2">
        {mode === "width" ? (
          <Field label={pair ? "Differential impedance" : "Impedance"}>
            <div className="relative">
              <CommitInput
                ariaLabel="Target impedance"
                type="number"
                step={1}
                min={1}
                value={target}
                className="pr-8 tabular-nums"
                onCommit={(v) => {
                  const n = Number(v.replace(",", "."))
                  if (Number.isFinite(n) && n > 0) {
                    setTargets((t) => (pair ? { ...t, pair: n } : { ...t, single: n }))
                    setApplied(null)
                  }
                }}
              />
              <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-[11.5px] text-ink-3">Ω</span>
            </div>
          </Field>
        ) : (
          <Field label="Trace width">
            <LengthInput
              ariaLabel="Trace width"
              min={0.01}
              value={width}
              onCommit={(v) => {
                if (v !== null) setWidth(v)
                setApplied(null)
              }}
            />
          </Field>
        )}
        {pair && (
          <Field label="Gap">
            <LengthInput
              ariaLabel="Gap between the traces"
              min={0.01}
              value={gap}
              onCommit={(v) => {
                if (v !== null) setGap(v)
                setApplied(null)
              }}
            />
          </Field>
        )}
      </div>
      {result && (
        <div className="space-y-1 rounded-[7px] bg-chrome px-2.5 py-2" role="status" aria-label="Impedance result">
          {w === null ? (
            <p className="text-[12px] text-warn">
              No width from 0.01 to 20 mm gives {ohms(target)} here
              {pair ? ` at a ${formatLength(gap, unit, true)} gap` : ""}. Try another layer, structure{pair ? " or gap" : ""}.
            </p>
          ) : (
            <>
              <Row label="Trace width" value={formatLength(w, unit, true)} mono />
              {pair && <Row label="Gap" value={formatLength(gap, unit, true)} mono />}
              {result.z && <Row label={pair ? "Differential impedance" : "Impedance"} value={ohms(result.z.z)} mono />}
              {result.z?.odd !== undefined && result.z.even !== undefined && <Row label="Odd / even mode" value={`${ohms(result.z.odd)} / ${ohms(result.z.even)}`} mono />}
              {result.z && <Row label="Effective εr" value={Number(result.z.eff.toFixed(2))} mono />}
              {w < minWidth && <p className="text-[12px] text-warn">Narrower than the board&apos;s minimum trace width, {formatLength(minWidth, unit, true)}.</p>}
              {pair && gap < minGap && <p className="text-[12px] text-warn">The gap is under the board&apos;s minimum clearance, {formatLength(minGap, unit, true)}.</p>}
            </>
          )}
        </div>
      )}
      <p className="text-[11px] text-ink-3">
        Closed forms, within about 3 % of a field solver for square tracks. A fab&apos;s calculator takes tracks etched narrower on top, so it may give a slightly wider track (about 5 % for a tight 90 Ω pair). For controlled impedance, ask the fab: it fits the width to its own process.
      </p>
      {w !== null && (
        <div className="flex items-end gap-1.5">
          <Field label="Apply to net class">
            <Select
              aria-label="Net class to apply to"
              className="w-[150px]"
              value={chosen}
              options={[{ value: "", label: defaultClassName(rules) }, ...classes.map((c) => ({ value: c.name, label: c.name }))]}
              onValueChange={(n) => {
                setClassName(n)
                setApplied(null)
              }}
            />
          </Field>
          <Button onClick={apply} title={pair ? "Write the width and gap as the class's differential pair width and gap" : "Write the width as the class's trace width"}>
            Apply
          </Button>
        </div>
      )}
      {applied && (
        <p role="status" className="text-[12px] text-ink-2">
          {applied}
        </p>
      )}
    </Section>
  )
}
