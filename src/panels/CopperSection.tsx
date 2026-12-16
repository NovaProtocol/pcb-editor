import { Hexagon, PaintBucket, Plus, Scissors, Trash2, X } from "lucide-react"
import { useState, type ReactNode } from "react"
import { copperColor } from "../editor/theme"
import { mainSupplyNetOf } from "../model/planeOps"
import { planeLayers } from "../model/planes"
import { placementWords } from "../model/placementAreas"
import { formatLength, zoneClearance } from "../model/rules"
import { shapeLayerInfo } from "../model/shapeLayers"
import { copperLayers, layerLabel, layerType } from "../model/stack"
import { removeStitching, STITCH_PITCHES, stitchCount, stitchPitch, stitchVias } from "../model/stitch"
import type { CopperLayer, Project, Zone } from "../model/types"
import { removeZones } from "../model/zoneOps"
import { isOtherZone, isWholeBoardPour, keepoutFlags, zoneLayers, zoneOtherLayers } from "../model/zones"
import { getConnectivity, getLiveAnalysis, useFillTick } from "../store/analysis"
import { projectApi } from "../store/projectStore"
import { uiApi } from "../store/uiStore"
import { Button, IconButton, Segmented } from "../ui/controls"
import { RuleGroup, Section, useLengthUnit } from "../ui/form"
import { Select } from "../ui/select"
import { groundNetName, pourGroundEverywhere, pourNetOnLayer, startSplitPlane } from "./copperActions"

// The Inspector's pours and planes (Copper page): what is poured on each copper layer, a pour added or taken off per layer, a plane split by
// drawing the area of another net over it, each poured net's stitching, and the polygon zones and keepouts. Every change is one commit.

const select = (id: string) => uiApi().select([`z:${id}`])

/** A copper layer's name inside a sentence: the standard names in lower case ("on top"), a name the user gave as it is ("on 3V3"). */
const ownName = (project: Project, l: CopperLayer) => {
  const name = layerLabel(project.board, l)
  return name === layerLabel({}, l) ? name.toLowerCase() : name
}

/** Copper zones on a layer (not keepouts, not zones on other layers only, not teardrops), whole-board pours first. */
const copperZonesOn = (project: Project, layer: CopperLayer): Zone[] =>
  project.zones.filter((z) => !z.keepout && !z.teardrop && !isOtherZone(z) && zoneLayers(z).includes(layer)).sort((a, b) => Number(!isWholeBoardPour(a)) - Number(!isWholeBoardPour(b)) || (b.priority ?? 0) - (a.priority ?? 0))

export function PlanesManager({ project }: { project: Project }) {
  useFillTick((s) => s.tick)
  const live = getLiveAnalysis(project)
  const fills = live.zoneFills
  // While a fill is on its way a zone is not called empty.
  const settled = !live.zonesPending?.length && !live.checksPending
  const nets = getConnectivity(project).nets
  const named = nets.filter((n) => n.pins.length > 0 && !n.name.startsWith("Net-")).map((n) => n.name)
  const ground = groundNetName(project)
  const supply = mainSupplyNetOf(nets)
  const layers = copperLayers(project.board)
  const planes = planeLayers(project)
  const [form, setForm] = useState<{ kind: "pour" | "split"; layer: CopperLayer; net: string } | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [pitch, setPitch] = useState(() => String(stitchPitch(project.board)))
  const unit = useLengthUnit()
  const empty = (z: Zone) => {
    if (!settled) return false
    const f = fills.find((x) => x.zoneId === z.id)
    return !f || f.polygons.length === 0
  }

  const whole = project.zones.filter(isWholeBoardPour)
  const pouredOn = (net: string, l: CopperLayer) => whole.some((z) => z.net === net && z.layer === l)
  // A net is stitched where it is poured on two layers or more; the grid ties the top and bottom pours (and any plane between them).
  const stitchable = [...new Set(whole.map((z) => z.net))].filter((n) => n && new Set(whole.filter((z) => z.net === n).map((z) => z.layer)).size >= 2)
  // Teardrops are the tracks' copper, hundreds on a routed board: the Teardrops section counts them.
  const areas = project.zones.filter((z) => !isWholeBoardPour(z) && !z.teardrop)

  /** The net a new pour on a layer starts on (ground, then the main supply), or a split (the main supply of those not poured there: a second supply on a supply plane), else any net not poured there yet. */
  const firstNet = (l: CopperLayer, kind: "pour" | "split") => {
    const free = named.filter((n) => !pouredOn(n, l))
    const order = kind === "pour" ? [ground, supply] : [mainSupplyNetOf(nets.filter((n) => free.includes(n.name))), ground]
    return order.find((n): n is string => !!n && free.includes(n)) ?? free[0] ?? named[0] ?? ""
  }

  const submit = () => {
    if (!form || !form.net) return
    if (form.kind === "pour") setStatus(pourNetOnLayer(form.net, form.layer))
    else {
      startSplitPlane(form.layer, form.net)
      setStatus(`Draw the ${form.net} area on ${layerLabel(project.board, form.layer)}: click its corners, Enter to finish`)
    }
    setForm(null)
  }

  return (
    <Section title="Pours and planes" id="pours" action={whole.length > 0 && <span className="text-[12px] text-ink-3">{whole.length}</span>}>
      {!project.zones.some((z) => !z.teardrop) && <p className="text-[12.5px] text-ink-2">Fill unused copper with a net, usually GND, to shield signals and save routing.</p>}
      <ul className="-mx-1.5 space-y-0.5" aria-label="Pours by layer">
        {layers.map((l) => {
          const name = layerLabel(project.board, l)
          const plane = planes.has(l) || layerType(project.board, l) === "power"
          const zones = copperZonesOn(project, l)
          const open = form?.layer === l ? form : null
          return (
            <li key={l} className="rounded-[6px] px-1.5 py-1 hover:bg-chrome/60" data-layer-row={l}>
              <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: copperColor(l) }} aria-hidden />
                <span className="min-w-0 truncate text-[12.5px] text-ink" title={name}>
                  {name}
                </span>
                <span
                  className={`shrink-0 rounded-[5px] px-1.5 py-px text-[10.5px] font-[600] ${plane ? "bg-select-soft text-ink" : "bg-chrome-2 text-ink-3"}`}
                  title={plane ? "A plane: mostly poured with one net; the autorouter keeps its tracks off it" : "A signal layer: tracks, and pours between them"}
                >
                  {plane ? "Plane" : "Signal"}
                </span>
                <span className="flex-1" />
                {plane && named.length > 0 && (
                  <SmallButton label={`Split ${name}`} hint="Draw an area of another net over the plane, such as a second supply" active={open?.kind === "split"} onClick={() => setForm(open?.kind === "split" ? null : { kind: "split", layer: l, net: firstNet(l, "split") })}>
                    <Scissors size={12} /> Split…
                  </SmallButton>
                )}
                {named.length > 0 && (
                  <SmallButton label={`Pour on ${name}`} hint="Fill this layer with a net over the whole board" active={open?.kind === "pour"} onClick={() => setForm(open?.kind === "pour" ? null : { kind: "pour", layer: l, net: firstNet(l, "pour") })}>
                    <Plus size={12} /> Pour
                  </SmallButton>
                )}
              </div>
              {zones.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1 pl-4">
                  {zones.map((z) => (
                    <ZoneChip key={z.id} zone={z} empty={empty(z)} layerName={name} />
                  ))}
                </div>
              )}
              {open && (
                <div className="mt-1.5 flex items-center gap-1.5 pl-4">
                  <Select
                    mono
                    aria-label={open.kind === "pour" ? `Net to pour on ${name}` : `Net of the split on ${name}`}
                    className="h-7 min-w-0 flex-1"
                    value={open.net}
                    options={named.map((n) => ({ value: n, label: n, disabled: open.kind === "pour" && pouredOn(n, l) }))}
                    onValueChange={(net) => setForm({ ...open, net })}
                  />
                  <Button className="h-7 px-2.5" disabled={!open.net || (open.kind === "pour" && pouredOn(open.net, l))} onClick={submit}>
                    {open.kind === "pour" ? "Pour" : "Draw"}
                  </Button>
                  <IconButton label="Cancel" className="h-7 w-7" onClick={() => setForm(null)}>
                    <X size={14} />
                  </IconButton>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {whole.length === 0 && ground && (
        <Button className="w-full justify-center" onClick={() => setStatus(pourGroundEverywhere())} title={`${ground} on the top and bottom layers and every plane, stitched together with vias`}>
          <PaintBucket size={14} /> Pour {ground} on all layers
        </Button>
      )}
      {status && (
        <p role="status" className="text-[12px] text-ink-2">
          {status}
        </p>
      )}
      {stitchable.length > 0 && (
        <RuleGroup title="Stitching">
          <div className="space-y-2">
            {stitchable.map((n) => {
              const count = stitchCount(project, n)
              const outer = pouredOn(n, "top") && pouredOn(n, "bottom")
              return (
                <div key={n} className="space-y-1.5">
                  <div className="flex min-h-7 items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-[12.5px] text-ink-2">
                      <span className="mono text-ink">{n}</span> {count ? `${count} vias` : "not stitched"}
                    </span>
                    {count > 0 && (
                      <IconButton label={`Remove ${n} stitching vias`} className="h-7 w-7" onClick={() => projectApi().commit((p) => removeStitching(p, n))}>
                        <Trash2 size={14} />
                      </IconButton>
                    )}
                  </div>
                  {outer ? (
                    <div className="flex items-center gap-1.5">
                      <Segmented size="sm" value={pitch} onChange={setPitch} options={STITCH_PITCHES.map(String).map((v) => ({ value: v, label: `${v} mm`, title: `One via every ${v} mm` }))} />
                      <Button onClick={() => projectApi().commit((p) => stitchVias(p, n, Number(pitch)).project)} className="h-7 flex-1 justify-center px-2">
                        {count ? "Restitch" : "Stitch layers"}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-[11.5px] text-ink-3">Pour {n} on the top and bottom layers to stitch it.</p>
                  )}
                </div>
              )
            })}
          </div>
        </RuleGroup>
      )}
      {areas.length > 0 && (
        <RuleGroup title="Zones and keepouts">
          <ul className="-mx-1.5">
            {areas.map((z) => (
              <li key={z.id} className="flex items-center justify-between gap-2 rounded-[6px] px-1.5 py-0.5 hover:bg-chrome">
                <span className="min-w-0 cursor-pointer text-[12.5px]" onClick={() => select(z.id)}>
                  <span className="mono text-ink">{z.keepout ? (z.placement ? "Placement area" : "Keepout") : isOtherZone(z) ? "Zone" : z.net || "No net"}</span>
                  {z.name && <span className="text-ink-2"> {z.name}</span>}
                  <span className="text-ink-2"> on {[...zoneLayers(z).map((l) => ownName(project, l)), ...zoneOtherLayers(z).map((n) => (shapeLayerInfo(n)?.label ?? n).toLowerCase())].join(" and ")}</span>
                  {z.keepout ? (
                    <span className="text-ink-3">
                      , {(z.placement ? `holds ${placementWords(z.placement)}${z.placement.off ? " (off)" : ""}` : "") + (keepoutFlags(z).length || !z.placement ? `${z.placement ? "; " : ""}keeps out ` + (keepoutFlags(z).map((f) => (f === "footprints" ? "parts" : f)).join(", ") || "nothing") : "")}
                    </span>
                  ) : (
                    z.priority !== undefined && z.priority > 0 && <span className="text-ink-3">, priority {z.priority}</span>
                  )}
                  {z.clearance !== undefined && <span className="text-ink-3">, {formatLength(zoneClearance(project, z.clearance), unit, true)} gap</span>}
                  {empty(z) && !z.keepout && !isOtherZone(z) && <span className="text-warn"> (no copper to fill)</span>}
                </span>
                <IconButton label={`Remove ${z.keepout ? "keepout" : `${z.net || "zone"} zone`}`} className="h-7 w-7 shrink-0" onClick={() => projectApi().commit((p) => removeZones(p, [z.id]))}>
                  <Trash2 size={14} />
                </IconButton>
              </li>
            ))}
          </ul>
        </RuleGroup>
      )}
    </Section>
  )
}

/** A small text button on a layer's row. */
function SmallButton({ label, hint, active, onClick, children }: { label: string; hint: string; active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={hint}
      onClick={onClick}
      className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-[6px] px-1.5 text-[11.5px] font-medium transition-colors disabled:opacity-45 ${active ? "bg-chrome-2 text-ink" : "text-ink-2 hover:bg-chrome-2 hover:text-ink"}`}
    >
      {children}
    </button>
  )
}

/** A zone on a layer's row: its net, a mark for a polygon zone, a click to inspect it and a cross to remove it. */
function ZoneChip({ zone, empty, layerName }: { zone: Zone; empty: boolean; layerName: string }) {
  const polygon = !isWholeBoardPour(zone)
  const net = zone.net || "No net"
  const what = polygon ? `${net} zone${zone.priority ? `, priority ${zone.priority}` : ""}` : `${net} over the whole board`
  return (
    <span className={`inline-flex h-6 max-w-full items-center rounded-full border border-line bg-surface pl-2 text-[11.5px] ${empty ? "text-warn" : "text-ink"}`}>
      <span
        role="button"
        tabIndex={0}
        className="mono flex min-w-0 cursor-pointer items-center gap-1 truncate hover:underline"
        title={`${what}${empty ? " (no copper to fill)" : ""}: click to inspect`}
        onClick={() => select(zone.id)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), select(zone.id))}
      >
        {polygon && <Hexagon size={10} className="shrink-0 text-ink-3" aria-hidden />}
        {net}
      </span>
      <button
        type="button"
        aria-label={`Remove ${net} ${polygon ? "zone" : "pour"} on ${layerName}`}
        title={polygon ? "Remove this zone (from every layer it is on)" : "Remove this pour"}
        onClick={() => projectApi().commit((p) => removeZones(p, [zone.id]))}
        className="ml-0.5 mr-0.5 flex h-5 w-5 items-center justify-center rounded-full text-ink-3 hover:bg-chrome-2 hover:text-ink disabled:hidden"
      >
        <X size={11} />
      </button>
    </span>
  )
}
