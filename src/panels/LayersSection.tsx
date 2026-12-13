import { Eye, EyeOff } from "lucide-react"
import { useMemo, useState } from "react"
import { copperColor } from "../editor/theme"
import { contentSentence, defaultStackup, layerContent, setCopperLayer, setCopperLayerCount, setStackSettings, setStackup, updateStackRow } from "../model/layerOps"
import { boardFab, refitFab } from "../model/fabs"
import { currentLayerTemplate, LAYER_TEMPLATES, mainSupplyNetOf, type LayerTemplate } from "../model/planeOps"
import { copperLayers, innerLayers, layerAt, layerLabel, layerType, MAX_COPPER_LAYERS } from "../model/stack"
import type { CopperLayerType, Project, StackRow } from "../model/types"
import { getConnectivity } from "../store/analysis"
import { projectApi } from "../store/projectStore"
import { copperShown, useUi } from "../store/uiStore"
import { Button, Field } from "../ui/controls"
import { CommitInput, Group, LengthInput, Row, Section } from "../ui/form"
import { Select } from "../ui/select"
import { applyLayerTemplateAction, groundNetName } from "./copperActions"

// X1: the board's copper layers and its stackup, as the Inspector edits them. A board has two to 32 copper layers (KiCad's range, an even number of them in the files
// KiCad 9 writes); each can be named and told what it is for, and the stackup rows (thicknesses and materials) can be written out for the layers and edited.

const commit = (fn: (p: Project) => Project) => projectApi().commit((p) => fn(p))

const TYPES: { value: CopperLayerType; label: string; title: string }[] = [
  { value: "signal", label: "Signal", title: "Tracks and pours" },
  { value: "power", label: "Power", title: "A plane: a layer mostly poured with one net" },
  { value: "mixed", label: "Mixed", title: "Tracks and a plane on one layer" },
  { value: "jumper", label: "Jumper", title: "A layer used for a few short links" },
]

export function LayersSection({ project }: { project: Project }) {
  const stack = copperLayers(project.board)
  const [pending, setPending] = useState<number | null>(null)
  const counts = Array.from({ length: MAX_COPPER_LAYERS / 2 }, (_, i) => (i + 1) * 2)
  const wanted = pending ?? stack.length
  // What going to the wanted count would delete.
  const losing = useMemo(() => {
    const smaller = setCopperLayerCount(project, wanted)
    return innerLayers({ stack: smaller.project.board.stack }).length < innerLayers(project.board).length ? smaller.removed : null
  }, [project, wanted])
  const sentence = losing ? contentSentence(losing) : ""
  const fab = boardFab(project.board)?.fab
  const layers = useUi((s) => s.layers)
  const hiddenCopper = useUi((s) => s.hiddenCopper)
  const toggleCopper = useUi((s) => s.toggleCopper)
  const [browsing, setBrowsing] = useState(false)
  const [applied, setApplied] = useState<string | null>(null)
  const changing = pending !== null && pending !== stack.length
  // Picking 4, 6 or 8 layers offers the templates of that count; the link under the count offers them all.
  const offered = changing ? LAYER_TEMPLATES.filter((t) => t.count === pending) : browsing ? LAYER_TEMPLATES : []
  return (
    <Section title="Copper layers" id="copper-layers" action={<span className="text-[12px] text-ink-3">{stack.length}</span>}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Layers">
          <Select
            aria-label="Number of copper layers"
            value={String(wanted)}
            options={[...new Set([...counts, stack.length])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: String(n) }))}
            onValueChange={(n) => setPending(Number(n))}
          />
        </Field>
        {wanted !== stack.length && (
          <div className="flex items-end gap-1.5">
            <Button
              onClick={() => {
                // A board made for a fab takes the fab's stackup for the new count.
                commit((p) => refitFab(setCopperLayerCount(p, wanted).project, copperLayers(p.board).length))
                setPending(null)
              }}
            >
              {sentence ? "Remove them" : "Apply"}
            </Button>
            <Button onClick={() => setPending(null)}>Cancel</Button>
          </div>
        )}
      </div>
      {wanted !== stack.length && sentence && <p className="text-[12px] text-warn">Going to {wanted} layers deletes what is on the layers that go: {sentence}. Undo brings it back.</p>}
      {wanted !== stack.length && !sentence && wanted < stack.length && <p className="text-[12px] text-ink-2">The layers that go have nothing on them.</p>}
      {wanted !== stack.length && (
        <p className="text-[12px] text-ink-3">
          {fab?.layers.includes(wanted)
            ? `${fab.name}'s stackup for ${wanted} layers takes the place of the stackup rows.`
            : "The stackup rows describe the board as it is now: they are dropped when the layers change, and the standard stackup below writes them again."}
        </p>
      )}
      {!changing && (
        <button
          type="button"
          className="text-[12px] font-medium text-ink-2 hover:text-ink"
          aria-expanded={browsing}
          title="Stackups with ground and power planes, typed, named and poured in one step"
          onClick={() => {
            setBrowsing(!browsing)
            setApplied(null)
          }}
        >
          {browsing ? "Hide plane templates" : "Plane templates…"}
        </button>
      )}
      {offered.length > 0 && (
        <LayerTemplates
          project={project}
          templates={offered}
          heading={changing ? `Or ${pending} layers with planes` : null}
          onApplied={(status) => {
            setPending(null)
            setBrowsing(false)
            setApplied(status)
          }}
        />
      )}
      {applied && !browsing && !changing && (
        <p role="status" className="text-[12px] text-ink-2">
          {applied}
        </p>
      )}
      <ul className="-mx-1.5 max-h-[320px] space-y-0.5 overflow-y-auto overflow-x-hidden">
        {stack.map((l, i) => {
          const content = layerContent(project, l)
          const n = content.traces
          return (
            <li key={l} className="flex min-w-0 items-center gap-1.5 whitespace-nowrap px-1.5 py-0.5">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: copperColor(l) }} data-layer-swatch={l} aria-hidden />
              <button type="button" className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-2 hover:text-ink" aria-label={`${copperShown({ layers, hiddenCopper }, l) ? "Hide" : "Show"} ${layerLabel(project.board, l)} copper`} aria-pressed={copperShown({ layers, hiddenCopper }, l)} title="Show or hide this layer on the board" onClick={() => toggleCopper(l)}>
                {copperShown({ layers, hiddenCopper }, l) ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
              <CommitInput ariaLabel={`Name of copper layer ${i + 1}`} value={project.board.stack?.copper[i]?.label ?? ""} placeholder={layerLabel({}, l)} onCommit={(v) => commit((p) => setCopperLayer(p, l, { label: v }))} className="min-w-0 flex-1" />
              <Select
                aria-label={`Type of copper layer ${i + 1}`}
                className="w-[84px] shrink-0"
                value={layerType(project.board, l)}
                options={TYPES}
                onValueChange={(type) => commit((p) => setCopperLayer(p, l, { type: type as CopperLayerType }))}
              />
              {n > 0 && (
                <span className="w-9 shrink-0 whitespace-nowrap text-right text-[11px] text-ink-3" title={`${n} traces on this layer`}>
                  {n}
                </span>
              )}
            </li>
          )
        })}
      </ul>
      <StackupEditor project={project} />
    </Section>
  )
}

/** A template's layers as a tiny cross-section, front to back: a plane is a solid bar of its layer's colour, a signal layer a faint one. */
function TemplateStrip({ t }: { t: LayerTemplate }) {
  return (
    <span className="flex h-4 shrink-0 items-stretch gap-[2px]" aria-hidden>
      {t.roles.map((r, i) => (
        <span key={i} className="w-[5px] rounded-[1.5px]" style={{ background: copperColor(layerAt(i, t.count)), opacity: r === "signal" ? 0.35 : 1 }} />
      ))}
    </span>
  )
}

/**
 * Stackups with planes (`LAYER_TEMPLATES`): picking one asks for the ground and supply nets (the board's own by default) and applies it in one
 * step: the layer count, the planes typed and named, and the nets poured on them.
 */
function LayerTemplates({ project, templates, heading, onApplied }: { project: Project; templates: readonly LayerTemplate[]; heading: string | null; onApplied: (status: string) => void }) {
  const [picked, setPicked] = useState<string | null>(null)
  const [ground, setGround] = useState<string | null>(null)
  const [power, setPower] = useState<string | null>(null)
  const nets = getConnectivity(project).nets
  const named = nets.filter((n) => n.pins.length > 0 && !n.name.startsWith("Net-")).map((n) => n.name)
  const current = currentLayerTemplate(project)
  const chosen = templates.find((t) => t.id === picked) ?? null
  const groundNet = ground ?? groundNetName(project) ?? ""
  const powerNet = power ?? mainSupplyNetOf(nets) ?? ""
  // What a template with fewer layers would delete.
  const losing = useMemo(() => {
    if (!chosen || chosen.count >= copperLayers(project.board).length) return ""
    return contentSentence(setCopperLayerCount(project, chosen.count).removed)
  }, [project, chosen])
  const netOptions = (none: string) => [{ value: "", label: none }, ...named.map((n) => ({ value: n, label: n }))]
  return (
    <div role="group" aria-label={heading ?? "Plane templates"} className="space-y-1.5">
      {heading && <span className="block text-[12px] text-ink-2">{heading}</span>}
      <ul className="space-y-1">
        {templates.map((t) => {
          const on = t.id === picked
          return (
            <li key={t.id}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => setPicked(on ? null : t.id)}
                className={`flex w-full min-w-0 items-center gap-2.5 rounded-[7px] border px-2 py-1.5 text-left text-[12px] transition-colors ${on ? "border-select bg-select-soft text-ink" : "border-line text-ink hover:bg-chrome"}`}
              >
                <TemplateStrip t={t} />
                <span className="min-w-0 flex-1 truncate" title={t.label}>
                  <span className="mr-1.5 font-[600]">{t.count}L</span>
                  {t.label}
                </span>
                {current?.id === t.id && <span className="shrink-0 text-[11px] text-ink-3">In use</span>}
              </button>
            </li>
          )
        })}
      </ul>
      {chosen && (
        <div className="space-y-1.5 rounded-[7px] bg-chrome px-2 py-2">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Ground planes">
              <Select mono aria-label="Ground plane net" value={groundNet} options={netOptions("Not poured")} onValueChange={setGround} />
            </Field>
            {chosen.roles.includes("power") && (
              <Field label="Power plane">
                <Select mono aria-label="Power plane net" value={powerNet} options={netOptions("Not poured")} onValueChange={setPower} />
              </Field>
            )}
          </div>
          {losing && <p className="text-[12px] text-warn">Going to {chosen.count} layers deletes what is on the layers that go: {losing}. Undo brings it back.</p>}
          <div className="flex items-center gap-1.5">
            <Button
              variant="primary"
              onClick={() => {
                const status = applyLayerTemplateAction(chosen.id, { ground: groundNet, power: powerNet })
                setPicked(null)
                onApplied(status)
              }}
            >
              Apply template
            </Button>
            <Button onClick={() => setPicked(null)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  )
}

const num = (v: string): number | undefined => {
  const t = v.trim()
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

function StackupEditor({ project }: { project: Project }) {
  const rows = project.board.stack?.rows
  const stack = project.board.stack
  return (
    <Group label="Stackup">
      {!rows?.length ? (
        <div className="space-y-1.5">
          <p className="text-[12px] text-ink-2">No stackup of its own: the fab notes and the 3D view use the standard one for {copperLayers(project.board).length} layers.</p>
          <Button onClick={() => commit((p) => setStackup(p, defaultStackup(copperLayers(p.board).length, p.board.thickness)))}>Write out the standard stackup</Button>
        </div>
      ) : (
        <div className="space-y-1.5">
          <table className="w-full table-fixed text-[12px]">
            <thead>
              <tr className="text-left text-[11px] text-ink-3">
                <th className="w-[84px] pb-1 font-normal">Layer</th>
                <th className="pb-1 font-normal">Material</th>
                <th className="w-[72px] pb-1 text-right font-normal">Thickness</th>
                <th className="w-[58px] pb-1 text-right font-normal">εr</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r: StackRow, i: number) => (
                <tr key={`${r.name}${i}`} className="border-b border-chrome-2 last:border-0">
                  <td className="max-w-[88px] truncate whitespace-nowrap py-1 pr-1.5 text-ink" title={`${r.name} (${r.type})`}>
                    {r.name}
                  </td>
                  <td className="py-1 pr-1.5">
                    {r.thickness !== undefined || r.material !== undefined ? (
                      <CommitInput ariaLabel={`Material of ${r.name}`} value={r.material ?? ""} onCommit={(v) => commit((p) => updateStackRow(p, i, { material: v.trim() || undefined }))} className="w-full" />
                    ) : null}
                  </td>
                  <td className="py-1 pr-1.5 text-right">
                    {r.thickness !== undefined && <LengthInput ariaLabel={`Thickness of ${r.name}`} value={r.thickness} onCommit={(v) => v !== null && commit((p) => updateStackRow(p, i, { thickness: v }))} className="w-[64px]" />}
                  </td>
                  <td className="py-1 text-right">
                    {r.material !== undefined && r.epsilonR !== undefined && <CommitInput ariaLabel={`Relative permittivity of ${r.name}`} value={r.epsilonR} type="number" onCommit={(v) => commit((p) => updateStackRow(p, i, { epsilonR: num(v) }))} className="w-[54px]" />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Row label="Total" value={`${Number(rows.reduce((t, r) => t + (r.thickness ?? 0) + (r.sub ?? []).reduce((a, s) => a + (s.thickness ?? 0), 0), 0).toFixed(4))} mm`} />
          <Button onClick={() => commit((p) => setStackup(p, null))}>Remove the stackup rows</Button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 pt-1.5">
        <Field label="Copper finish (KiCad's)">
          <CommitInput ariaLabel="Copper finish" value={stack?.finish ?? ""} placeholder="not set" onCommit={(v) => commit((p) => setStackSettings(p, { finish: v.trim() || undefined }))} />
        </Field>
        <Field label="Edge connector">
          <Select
            value={stack?.edgeConnector ?? "none"}
            options={[
              { value: "none", label: "None" },
              { value: "yes", label: "Edge connector" },
              { value: "bevelled", label: "Bevelled" },
            ]}
            onValueChange={(e) => commit((p) => setStackSettings(p, { edgeConnector: e === "none" ? undefined : (e as "yes" | "bevelled") }))}
          />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-[12.5px]">
        <input type="checkbox" checked={stack?.edgePlating === true} onChange={(e) => commit((p) => setStackSettings(p, { edgePlating: e.target.checked ? true : undefined }))} className="accent-select" />
        Plated board edge
      </label>
      <label className="flex items-center gap-2 text-[12.5px]">
        <input type="checkbox" checked={stack?.dielectricConstraints === true} onChange={(e) => commit((p) => setStackSettings(p, { dielectricConstraints: e.target.checked ? true : undefined }))} className="accent-select" />
        Hold the dielectric thicknesses to the fab's constraints
      </label>
    </Group>
  )
}
