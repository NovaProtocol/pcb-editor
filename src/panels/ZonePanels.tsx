import { Fence, Scissors, Trash2 } from "lucide-react"
import { holeArea, takesCutout, zoneHoles } from "../model/zoneCutouts"
import { zoneCorners } from "../model/zoneOps"
import { openFenceDialog } from "../store/fenceUi"
import { deleteZoneHoles, startZoneCutout, zoneWords } from "./cutoutActions"
import { areaMm2OfZone, zoneFacts } from "./zoneInspector"
import { getConnectivity, getLiveAnalysis, useFillTick } from "../store/analysis"
import { updateZone, removeZones, setZoneSurface, type ZonePatch } from "../model/zoneOps"
import { nonCopperFills } from "../model/nonCopperFill"
import { shapeLayerInfo } from "../model/shapeLayers"
import { OTHER_LAYER_ORDER, PLOTTED_LAYERS } from "../model/zoneLayers"
import { hatchTooFine, MAX_HOLES } from "../model/zoneHatch"
import { ring } from "../model/zoneGeom"
import { isOtherZone, zoneRings, zoneSettings } from "../model/zones"
import { areaReport, PLACEMENT_BY, sheetNames } from "../model/placementAreas"
import { copperLayers, layerLabel } from "../model/stack"
import { formatLength } from "../model/rules"
import type { CopperLayer, Project, Zone, ZoneConnection } from "../model/types"
import { agentBridgeCapability } from "../store/agentBridge"
import { projectApi } from "../store/projectStore"
import { uiApi } from "../store/uiStore"
import { isMadeTeardrop } from "../model/teardrops"
import { Button, Field } from "../ui/controls"
import { LengthInput, Row, Section, Switch, useLengthUnit } from "../ui/form"
import { Select } from "../ui/select"
import { NetLookFields } from "./NetLookFields"

const CORNERS = [
  { value: "none", label: "Square" },
  { value: "chamfer", label: "Cut off" },
  { value: "fillet", label: "Rounded" },
]

const CONNECTIONS: { value: ZoneConnection; label: string }[] = [
  { value: "thermal", label: "Thermal relief" },
  { value: "tht", label: "Thermal relief on through-hole pads, solid on the rest" },
  { value: "solid", label: "Solid" },
  { value: "none", label: "None" },
]

const KEEPOUTS: { key: keyof NonNullable<Zone["keepout"]>; label: string; hint: string }[] = [
  { key: "tracks", label: "Tracks", hint: "No trace may enter the area" },
  { key: "vias", label: "Vias", hint: "No via may sit in the area" },
  { key: "pads", label: "Pads", hint: "No pad may sit in the area" },
  { key: "pour", label: "Copper pours", hint: "Pours keep out of the area, with no gap" },
  { key: "footprints", label: "Parts", hint: "No part may sit in the area" },
]

/** What a filled area does, by the layers it is on: only the mask, paste, silkscreen and board edge have a Gerber. */
function filledAreaHelp(layers: readonly string[]): string {
  const used = (re: RegExp) => layers.some((n) => re.test(n))
  const does = [used(/\.Mask$/) ? "On the mask it opens the solder mask" : "", used(/\.Paste$/) ? "on the paste layer it is stencil" : "", used(/\.SilkS$/) ? "on the silkscreen it is ink" : "", used(/^Edge\.Cuts$/) ? "on the board edge it is cut" : ""].filter(Boolean)
  const lead = does.length ? `${does.join(", ").replace(/^./, (c) => c.toUpperCase())}. ` : ""
  const plots = layers.length > 0 && layers.every((n) => PLOTTED_LAYERS.test(n)) ? "It plots on the Gerber of its layer." : layers.some((n) => PLOTTED_LAYERS.test(n)) ? "It plots on the Gerber of the layers that have one." : "The editor draws and keeps it but has no Gerber for its layer."
  return `The area is filled again as soon as the zone or the board changes. ${lead}${plots}`
}

/** X20: whose parts a rule area holds: the parts of a sheet, of a component class, or in a PCB group. The parts it picks have to sit inside it. */
function PlacementFields({ project, zone, patch }: { project: Project; zone: Zone; patch: (p: ZonePatch) => void }) {
  const p = zone.placement
  const names = {
    sheet: sheetNames(project),
    class: [...new Set(project.components.flatMap((c) => c.classes ?? []))].sort(),
    group: [...new Set((project.groups ?? []).map((g) => g.name).filter(Boolean))].sort(),
  }
  const report = areaReport(project, zone)
  return (
    <div className="space-y-1.5 pt-1">
      <Field label="Holds the parts of">
        <Select
          aria-label="Placement target kind"
          value={p?.by ?? "none"}
          options={[{ value: "none", label: "No one" }, ...PLACEMENT_BY]}
          onValueChange={(by) => patch({ placement: by === "none" ? undefined : { by: by as "sheet" | "class" | "group", name: "" } })}
        />
      </Field>
      {p && (
        <>
          <Field label={p.by === "sheet" ? "Sheet path" : p.by === "class" ? "Class name" : "Group name"}>
            <input
              key={`${p.by}:${p.name}`}
              className="field mono h-8"
              aria-label="Placement target"
              list="placement-names"
              defaultValue={p.name}
              placeholder={p.by === "sheet" ? "/Power/" : p.by === "class" ? "Power" : "Group name"}
              onBlur={(e) => e.target.value !== p.name && patch({ placement: { ...p, name: e.target.value } })}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
            <datalist id="placement-names">
              {names[p.by].map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </Field>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12.5px] text-ink-2" title="Off: the area keeps its target but places no one">
              Parts have to sit in it
            </span>
            <Switch label="Parts have to sit in it" checked={!p.off} onChange={(on) => patch({ placement: { by: p.by, name: p.name, ...(on ? {} : { off: true as const }) } })} />
          </div>
          {!p.off && (
            <p className="text-[12px] text-ink-3" aria-label="Placement report">
              {p.name === "" ? `Name the ${p.by} to pick parts.` : `Picks ${report.picked} part${report.picked === 1 ? "" : "s"}${report.outside.length ? `; outside it: ${report.outside.slice(0, 8).join(", ")}${report.outside.length > 8 ? " and more" : ""}` : report.picked ? ", all inside" : ""}. Layout${agentBridgeCapability() ? " keeps" : " and Sakura keep"} them in.`}
            </p>
          )}
        </>
      )}
    </div>
  )
}

/** What is selected on the board when it is a zone: a pour or a keepout of its own shape. */
export function ZoneInspector({ project, zone }: { project: Project; zone: Zone }) {
  const unit = useLengthUnit()
  const set = zoneSettings(project, zone)
  useFillTick((s) => s.tick)
  const analysis = getLiveAnalysis(project)
  const facts = zoneFacts(project, zone, analysis.zoneFills)
  const nets = getConnectivity(project)
    .nets.filter((n) => n.pins.length > 0)
    .map((n) => n.name)
  const patch = (p: ZonePatch) => projectApi().commit((x) => updateZone(x, zone.id, p))
  const layers = zone.layers ?? [zone.layer]
  const others = zone.other ?? []
  const rule = zone.keepout !== undefined
  // X29: a pour is on copper or on layers that are not copper; choosing one kind clears the other (a keepout may be on both).
  const surface = (copper: CopperLayer[], other: string[]) => projectApi().commit((x) => setZoneSurface(x, zone.id, copper, other))
  const toggleLayer = (l: CopperLayer, on: boolean) => {
    const next = copperLayers(project.board).filter((x) => (x === l ? on : layers.includes(x)))
    if (next.length || others.length) surface(next, rule || !on ? others : [])
  }
  const toggleOther = (name: string, on: boolean) => {
    const next = OTHER_LAYER_ORDER.filter((x) => (x === name ? on : others.includes(x)))
    if (layers.length || next.length) surface(rule || !on ? layers : [], next)
  }
  const filledArea = nonCopperFills(project).filter((f) => f.zoneId === zone.id)
  const filledMm2 = areaMm2OfZone(filledArea.flatMap((f) => f.polygons))
  const flat = isOtherZone(zone) && !rule
  const fmt = (mm: number) => `${formatLength(mm, unit, true)}`
  const row = (label: string, hint: string, control: React.ReactNode) => (
    <div key={label} className="flex items-center justify-between gap-3">
      <span className="text-[12.5px] text-ink-2" title={hint}>
        {label}
      </span>
      {control}
    </div>
  )
  return (
    <Section title={rule ? (zone.placement ? "Placement area" : "Keepout") : flat ? "Filled area" : zone.teardrop ? "Teardrop zone" : "Copper zone"}>
      <Field label="Name">
        <input key={zone.name ?? ""} className="field h-8" aria-label="Zone name" defaultValue={zone.name ?? ""} placeholder="No name" onBlur={(e) => e.target.value !== (zone.name ?? "") && patch({ name: e.target.value || undefined })} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      </Field>
      {!rule && !flat && (
        <Field label="Net">
          <Select
            mono
            aria-label="Zone net"
            value={zone.net}
            options={[{ value: "", label: "No net" }, ...(zone.net && !nets.includes(zone.net) ? [zone.net] : []).concat(nets).map((n) => ({ value: n, label: n }))]}
            onValueChange={(net) => patch({ net })}
          />
        </Field>
      )}
      {!rule && !flat && !zone.teardrop && zone.net && <NetLookFields project={project} net={zone.net} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {copperLayers(project.board).map((l) => (
          <label key={l} className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
            <input type="checkbox" aria-label={`On the ${l} layer`} checked={layers.includes(l)} onChange={(e) => toggleLayer(l, e.target.checked)} />
            {layerLabel(project.board, l)}
          </label>
        ))}
        {others.map((n) => (
          <label key={n} className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
            <input type="checkbox" aria-label={`On the ${n} layer`} checked onChange={(e) => toggleOther(n, e.target.checked)} />
            {shapeLayerInfo(n)?.label ?? n}
          </label>
        ))}
      </div>
      <Field label="Also on a layer that is not copper">
        <Select
          aria-label="Add a layer that is not copper"
          value=""
          options={[{ value: "", label: flat || rule ? "Add a layer" : "Move to a layer" }, ...OTHER_LAYER_ORDER.filter((n) => !others.includes(n)).map((n) => ({ value: n, label: shapeLayerInfo(n)?.label ?? n }))]}
          onValueChange={(n) => n && toggleOther(n, true)}
        />
      </Field>
      {rule ? (
        <div className="space-y-1">
          <p className="text-[12.5px] text-ink-2">Keeps out:</p>
          {KEEPOUTS.map((k) =>
            row(
              k.label,
              k.hint,
              <Switch
                label={k.label}
                checked={!!zone.keepout?.[k.key]}
                onChange={(on) => {
                  const next = { ...zone.keepout }
                  if (on) next[k.key] = true
                  else delete next[k.key]
                  patch({ keepout: next })
                }}
              />,
            ),
          )}
          <PlacementFields project={project} zone={zone} patch={patch} />
        </div>
      ) : flat ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Thinnest feature">
              <LengthInput min={0} value={set.minWidth} ariaLabel="Minimum width" onCommit={(v) => v !== null && patch({ minWidth: v })} />
            </Field>
            <Field label="Corners">
              <Select
                aria-label="Corner smoothing"
                value={zone.smoothing?.kind ?? "none"}
                options={CORNERS}
                onValueChange={(k) => patch({ smoothing: k === "none" ? undefined : { kind: k as "chamfer" | "fillet", radius: zone.smoothing?.radius ?? 0.5 } })}
              />
            </Field>
          </div>
          {zone.smoothing && (
            <Field label="By">
              <LengthInput min={0.01} value={zone.smoothing.radius} ariaLabel="Corner size" onCommit={(v) => v !== null && patch({ smoothing: { kind: zone.smoothing!.kind, radius: v } })} />
            </Field>
          )}
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Priority">
              <input type="number" min={0} step={1} className="field h-8" aria-label="Priority" key={set.priority} defaultValue={set.priority} onBlur={(e) => patch({ priority: Math.max(0, Math.round(Number(e.target.value) || 0)) || undefined })} />
            </Field>
            <Field label="Gap to other nets">
              <LengthInput min={0} value={set.clearance} ariaLabel="Clearance" onCommit={(v) => v !== null && patch({ clearance: v })} />
            </Field>
            <Field label="Thinnest copper">
              <LengthInput min={0.01} value={set.minWidth} ariaLabel="Minimum width" onCommit={(v) => v !== null && patch({ minWidth: v })} />
            </Field>
            <Field label="Gap to the edge">
              <LengthInput min={0} value={set.edgeGap} ariaLabel="Edge gap" onCommit={(v) => v !== null && patch({ edgeGap: v })} />
            </Field>
          </div>
          <Field label="Pads of its net">
            <Select aria-label="Pad connection" value={set.connect} options={CONNECTIONS} onValueChange={(c) => patch({ connect: c as ZoneConnection })} />
          </Field>
          {(set.connect === "thermal" || set.connect === "tht") && (
            <div className="grid grid-cols-2 gap-2">
              <Field label="Relief gap">
                <LengthInput min={0} value={set.thermalGap} ariaLabel="Thermal gap" onCommit={(v) => v !== null && patch({ thermalGap: v })} />
              </Field>
              <Field label="Spoke width">
                <LengthInput min={0.01} value={set.spokeWidth} ariaLabel="Spoke width" onCommit={(v) => v !== null && patch({ spokeWidth: v })} />
              </Field>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Corners">
              <Select
                aria-label="Corner smoothing"
                value={zone.smoothing?.kind ?? "none"}
                options={CORNERS}
                onValueChange={(k) => patch({ smoothing: k === "none" ? undefined : { kind: k as "chamfer" | "fillet", radius: zone.smoothing?.radius ?? 1 } })}
              />
            </Field>
            {zone.smoothing && (
              <Field label="By">
                <LengthInput min={0.01} value={zone.smoothing.radius} ariaLabel="Corner size" onCommit={(v) => v !== null && patch({ smoothing: { kind: zone.smoothing!.kind, radius: v } })} />
              </Field>
            )}
          </div>
          {!zone.teardrop && (
            <Field label="Fill">
              <Select
                aria-label="Fill style"
                value={zone.hatch ? "hatch" : "solid"}
                options={[
                  { value: "solid", label: "Solid" },
                  { value: "hatch", label: "Hatched" },
                ]}
                onValueChange={(fill) => patch({ hatch: fill === "hatch" ? (zone.hatch ?? { thickness: 1, gap: 1.5 }) : undefined })}
              />
            </Field>
          )}
          {zone.hatch && !zone.teardrop && (
            <div className="grid grid-cols-3 gap-2">
              <Field label="Line width">
                <LengthInput min={0.01} value={zone.hatch.thickness} ariaLabel="Hatch line width" onCommit={(v) => v !== null && patch({ hatch: { ...zone.hatch!, thickness: v } })} />
              </Field>
              <Field label="Hole size">
                <LengthInput min={0.01} value={zone.hatch.gap} ariaLabel="Hatch hole size" onCommit={(v) => v !== null && patch({ hatch: { ...zone.hatch!, gap: v } })} />
              </Field>
              <Field label="Angle">
                <input type="number" step={1} className="field h-8" aria-label="Hatch angle" key={zone.hatch.angle ?? 0} defaultValue={zone.hatch.angle ?? 0} onBlur={(e) => {
                    const angle = Number(e.target.value) || undefined
                    // Only a changed angle is an edit: leaving the field as it was adds no undo step.
                    if (angle !== zone.hatch!.angle) patch({ hatch: { ...zone.hatch!, angle } })
                  }} />
              </Field>
            </div>
          )}
          {zone.hatch && !zone.teardrop && hatchTooFine(zoneRings(zone).slice(0, 1).map(ring), zone.hatch, set.minWidth) && (
            <p className="text-[12px] text-ink-3" role="status">This grid has more than {MAX_HOLES.toLocaleString("en-US")} holes over the zone, more than the editor cuts: the zone is filled solid. Make the holes or the zone larger.</p>
          )}
          <Field label="Copper no net copper touches">
            <Select
              aria-label="Islands"
              value={zone.islands === undefined ? "always" : zone.islands === "never" ? "never" : "area"}
              options={[
                { value: "always", label: "Removed" },
                { value: "never", label: "Kept" },
                { value: "area", label: "Removed when small" },
              ]}
              onValueChange={(i) => patch({ islands: i === "always" ? undefined : i === "never" ? "never" : 10 })}
            />
          </Field>
          {typeof zone.islands === "number" && (
            <Field label="Small means under (mm²)">
              <input type="number" min={0} step={0.5} className="field h-8" aria-label="Island area" key={zone.islands} defaultValue={zone.islands} onBlur={(e) => patch({ islands: Math.max(0, Number(e.target.value) || 0) })} />
            </Field>
          )}
          {zone.teardrop && <Row label="Teardrop" value={zone.teardrop === "padvia" ? "at a pad or via" : "at a track end"} />}
          {isMadeTeardrop(zone) && (
            <p className="text-[12px] text-ink-3">
              Made by the board's teardrops, and made again from its track after every edit: lock it before changing it here, or set the teardrops on the{" "}
              <button type="button" className="underline decoration-dotted underline-offset-2 hover:text-ink" onClick={() => uiApi().openProjectPage("copper", "teardrops")}>
                Copper page
              </button>
              .
            </p>
          )}
        </>
      )}
      <Row label="Layers" value={[...layers.map((l) => layerLabel(project.board, l)), ...others.map((n) => shapeLayerInfo(n)?.label ?? n)].join(", ")} />
      <Row label="Corners" value={facts.corners} />
      <Row label="Area" value={`${facts.area.toFixed(1)} mm²`} mono />
      {!rule && !flat && <Row label="Copper" value={facts.empty ? "none: nothing to fill here" : `${areaMm2OfZone(facts.copper).toFixed(1)} mm² in ${facts.pieces} piece${facts.pieces === 1 ? "" : "s"}`} />}
      {flat && <Row label="Filled" value={filledMm2 === 0 ? "nothing: the area is outside the board or thinner than the minimum" : `${filledMm2.toFixed(1)} mm²`} />}
      {flat && <p className="text-[12px] text-ink-3">{filledAreaHelp(others)}</p>}
      {!rule && !flat && <p className="text-[12px] text-ink-3">The copper is filled again as soon as the zone or the copper round it changes (as you let go of a drag): gap {fmt(set.clearance)}, thinnest copper {fmt(set.minWidth)}.</p>}
      {zoneHoles(zone).length > 0 && <Row label="Cutouts" value={zoneHoles(zone).length} />}
      <p className="text-[12px] text-ink-3">Drag a square to move a corner, a dot on an edge to add one, the zone's edge to move the whole zone, right-click a corner to remove it. Delete removes the zone.</p>
      {takesCutout(zone) && (
        <Button onClick={() => startZoneCutout(zone.id)} title="Draw a hole into this zone: click its corners, Enter to finish">
          <Scissors size={14} /> Add cutout
        </Button>
      )}
      <Button
        variant="danger"
        onClick={() => {
          projectApi().commit((x) => removeZones(x, [zone.id]))
          uiApi().clearSelection()
        }}
      >
        <Trash2 size={14} /> Delete {rule ? "keepout" : flat ? "area" : "zone"}
      </Button>
    </Section>
  )
}

/** A hole cut in a zone (#428): what it is cut in, its size, and what can be done with it. */
export function ZoneHoleInspector({ project, zone, ring }: { project: Project; zone: Zone; ring: number }) {
  return (
    <Section title="Cutout">
      <Row label="In" value={zoneWords(project, zone).replace(/^the /, "")} />
      <Row label="Corners" value={zoneCorners(zone, ring).length} />
      <Row label="Area" value={`${holeArea(zone, ring).toFixed(1)} mm²`} mono />
      <p className="text-[12px] text-ink-3">Nothing of the zone fills the cutout. Drag a square to move a corner, a dot on an edge to add one, the cutout's edge to move it, right-click a corner to remove it.</p>
      <div className="flex flex-wrap gap-1.5">
        {!zone.keepout && (
          <Button onClick={() => openFenceDialog({ kind: "hole", zone: zone.id, ring })}>
            <Fence size={14} /> Via fence…
          </Button>
        )}
        <Button onClick={() => startZoneCutout(zone.id)}>
          <Scissors size={14} /> Add another
        </Button>
        <Button variant="danger" onClick={() => uiApi().showNotice(deleteZoneHoles([{ zone: zone.id, ring }]), "info")}>
          <Trash2 size={14} /> Delete cutout
        </Button>
      </div>
    </Section>
  )
}
