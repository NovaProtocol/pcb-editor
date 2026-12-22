import { SIM_ORIGINAL, SIM_TEXT } from "../sim/attached"
import { CircuitBoard, Eye, EyeOff, FilePlus2, FlipHorizontal2, FlipVertical2, Group, MousePointer2, Pencil, Plus, RotateCw, Spline, Trash2, Ungroup } from "lucide-react"
import { useState } from "react"
import { groupSelected, ungroupSelected } from "../editor/schematic/blockActions"
import { deleteSelectedHere, moveSelectedToNewSheet } from "../editor/schematic/sheetActions"
import { normalizeAngle, type Box } from "../lib/geometry"
import { addToBlock, blockOf, createBlock, nextBlockName, removeFromBlocks, renameBlock } from "../model/blocks"
import { pinKey } from "../model/connectivity"
import { isValidFootprint } from "../model/footprints"
import { findPart } from "../model/library"
import { componentFootprint, isPhysical, pcbCourtyard, pcbPads, schematicBounds, schematicPins } from "../model/instances"
import { forgetStoredNets, sameStoredNet } from "../model/copperNets"
import { NetLookFields } from "./NetLookFields"
import { clearImportedNoConnect, importedNoConnectCount } from "../model/importMarks"
import { cleanFlags, setFlags } from "../model/partFlags"
import { areaNames, areasOfPart, partInAreas, partSheet } from "../model/placementAreas"
import { isExact } from "../model/sheetItems"
import { removeItems, updateComponent } from "../model/ops"
import { partSourceLine } from "../model/partSource"
import { PinoutTrust } from "./PinoutTrust"
import { removeDimensions, removeImages } from "../model/boardObjects"
import { selectedMountingHoles } from "../model/board"
import { removeGraphics } from "../model/shapeOps"
import { addUnit, mirrorSelection, renameReference, rotateSelection, setFieldPlace, setSymbolVariant } from "../model/schematicEdit"
import { bodyStyleCount, fieldPlaceOf, hasFieldPlaces, unitCount, unitLetters } from "../model/symbolDrawing"
import { formatLength } from "../model/rules"
import type { ComponentInstance, CopperLayer, PartFlags, Project, SchematicBlock, Trace, Vec2, Via } from "../model/types"
import { arcLength, arcOf, isArcTrace } from "../model/arcTracks"
import { reverseArc, setArc, setViaKind, setViaSpan } from "../model/layerOps"
import { copperLayers, layerLabel, viaLayers } from "../model/stack"
import { getConnectivity, getLiveAnalysis, getPcbAnalysis, useFillTick } from "../store/analysis"
import { flagOrigins } from "../model/ruleAreas"
import { projectApi, useProjectStore } from "../store/projectStore"
import { setViaTeardrops } from "../model/teardrops"
import { TeardropChoice } from "./TeardropsSection"
import { commitFor, commitHere, viewFor } from "../store/sheetScope"
import { selectionIds, uiApi, useUi } from "../store/uiStore"
import { parseOutlineSelectionId } from "../model/outlineOps"
import { OutlineInspector } from "./OutlineInspector"
import { PadInspector } from "./PadInspector"
import { parsePadSelectionId, selectedPad } from "../model/padSelection"
import { ZoneHoleInspector, ZoneInspector } from "./ZonePanels"
import { removeFence, selectFence } from "./fenceActions"
import { parseZoneHoleSelectionId, selectedZoneHoles } from "../editor/pcb/zoneEditing"
import { removeZoneHoles } from "../model/zoneCutouts"
import { removeZones, zoneRingPath } from "../model/zoneOps"
import { Button, Field } from "../ui/controls"
import { Tooltip } from "../ui/Tooltip"
import { CommitInput, LengthInput, Row, Section, Switch, useLengthUnit } from "../ui/form"
import { Select } from "../ui/select"
import { PartPadsSection } from "./PadPanels"
import { ViaMachiningSection } from "./MachiningPanels"
import { NetLengthSection } from "./GeneratorPanels"
import { DrawingInspector } from "./DrawingInspector"
import { ModelSection } from "./ModelSection"
import { MountingHolesInspector, ProjectInspector } from "./ProjectInspector"
import { ComponentVariantsSection } from "./VariantPanels"
import { DrawingInspector as BoardDrawingInspector, PartDrawingsSection } from "./ShapePanels"
import { DimensionInspector, GroupSection, ImageInspector } from "./BoardObjectPanels"
import { selectedGroups } from "../editor/pcb/groupActions"
import { PartTextsSection, TextInspector } from "./TextPanels"
import { removeBoardTexts, removePartText } from "../model/textOps"
import { parseTextId, worldTexts } from "../model/texts"
import { landSelectionOwner, selectedGraphicIds } from "./shapeInspector"
import { ExactDrawingInspector, ExactDrawingsInspector, LabelInspector, SheetEntryInspector, SheetSymbolInspector } from "./SheetInspectors"

/** How many zones are drawn inside a part's footprint, in words. */
const zonesInPart = (c: ComponentInstance): string => {
  const n = componentFootprint(c)?.zones?.length ?? 0
  return `${n} zone${n === 1 ? "" : "s"}`
}

/** What those zones are: keepouts and pours. */
const zoneKinds = (c: ComponentInstance): string => {
  const zones = componentFootprint(c)?.zones ?? []
  const keepouts = zones.filter((z) => z.keepout).length
  return [keepouts ? `${keepouts} keepout${keepouts === 1 ? "" : "s"}` : "", zones.length - keepouts ? `${zones.length - keepouts} pour${zones.length - keepouts === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ")
}

/** The holes of a selection by zone, leaving out those of zones selected whole. */
function zoneHolesByZone(selection: string[], zoneIds: string[]): Map<string, number[]> {
  const out = new Map<string, number[]>()
  for (const h of selectedZoneHoles(selection)) if (!zoneIds.includes(h.zone)) out.set(h.zone, [...(out.get(h.zone) ?? []), h.ring])
  return out
}

export function Inspector() {
  const project = useProjectStore((s) => s.project)!
  const selection = useUi((s) => s.selection)
  const view = useUi((s) => s.view)
  // The net of a selected trace or via comes from the analysis, which is asked again when a refill of the pours finishes.
  useFillTick((s) => s.tick)
  const comps = selectionIds(selection, "c")
  const wires = selectionIds(selection, "w")
  const labels = selectionIds(selection, "l")
  const traces = selectionIds(selection, "t")
  const vias = selectionIds(selection, "v")
  const blocks = selectionIds(selection, "b")
  const drawn = selectionIds(selection, "d")
  const drawings = selectedGraphicIds(project, selection)
  const dimSel = selectionIds(selection, "m")
  const imgSel = selectionIds(selection, "i")
  const dimensions = dimSel.length ? (project.dimensions ?? []).filter((d) => dimSel.includes(d.id)) : []
  const images = imgSel.length ? (project.images ?? []).filter((m) => imgSel.includes(m.id)) : []
  const textSel = new Set(selection.filter((s) => parseTextId(s) !== null))
  const texts = textSel.size ? worldTexts(project).filter((t) => textSel.has(t.id)) : []
  // The drawings of one part picked from its panel's list: that part's panel stays open on them.
  const landOwner = landSelectionOwner(selection)

  if (drawn.length && drawn.length === selection.length) {
    const list = drawn.flatMap((id) => project.drawings?.find((d) => d.id === id) ?? [])
    if (list.length === 1 && isExact(list[0])) return <ExactDrawingInspector drawing={list[0]} />
    // Several, one of them exact (a KiCad drawing): the tools' Inspector would overwrite a drawing with fields it does not read, so these change each in its own way.
    if (list.length > 1 && list.some(isExact)) return <ExactDrawingsInspector drawings={list} />
    if (list.length) return <DrawingInspector drawings={list} />
  }
  const sheetIds = selectionIds(selection, "h")
  if (selection.length === 1 && sheetIds.length === 1) {
    const sym = project.sheetSymbols?.find((x) => x.id === sheetIds[0])
    if (sym) return <SheetSymbolInspector sym={sym} project={project} />
  }
  const hole = selection.length === 1 ? parseZoneHoleSelectionId(selection[0]) : null
  const holeZone = hole ? project.zones.find((x) => x.id === hole.zone) : undefined
  // A hole an undo took away is no hole to inspect.
  if (hole && holeZone && zoneRingPath(holeZone, hole.ring)) return <ZoneHoleInspector project={project} zone={holeZone} ring={hole.ring} />
  const zoneIds = selectionIds(selection, "z")
  if (selection.length === 1 && zoneIds.length === 1) {
    const z = project.zones.find((x) => x.id === zoneIds[0])
    if (z) return <ZoneInspector project={project} zone={z} />
  }
  if (selection.length === 1 && blocks.length === 1) {
    const b = project.blocks?.find((x) => x.id === blocks[0])
    if (b) return <BlockInspector block={b} project={project} />
  }
  if (landOwner) {
    const c = project.components.find((x) => x.id === landOwner)
    if (c) return <ComponentInspector c={c} project={project} />
  }
  if (selection.length === 1 && comps.length === 1) {
    const c = project.components.find((x) => x.id === comps[0])
    if (c) return <ComponentInspector c={c} project={project} />
  }
  if (selection.length === 1 && labels.length === 1) {
    const l = project.labels.find((x) => x.id === labels[0])
    if (l) return <LabelInspector l={l} project={project} />
  }
  const entries = selectionIds(selection, "e")
  if (selection.length === 1 && entries.length === 1) {
    const [symbolId, pinId] = entries[0].split(":")
    const sym = project.sheetSymbols?.find((x) => x.id === symbolId)
    const pin = sym?.pins.find((x) => x.id === pinId)
    if (sym && pin) return <SheetEntryInspector sym={sym} pin={pin} project={project} />
  }
  if (selection.length === 1 && traces.length === 1) {
    const t = project.traces.find((x) => x.id === traces[0])
    if (t) {
      const netId = getLiveAnalysis(project).traceNet.get(t.id)
      const net = getConnectivity(project).nets.find((n) => n.id === netId)
      return <TraceInspector trace={t} net={netId === "short" ? "Short circuit" : (net?.name ?? "Not connected")} project={project} />
    }
  }
  if (selection.length === 1 && vias.length === 1) {
    const v = project.vias.find((x) => x.id === vias[0])
    if (v) {
      const netId = getLiveAnalysis(project).viaNet.get(v.id)
      const net = getConnectivity(project).nets.find((n) => n.id === netId)
      return <ViaInspector via={v} net={netId === "short" ? "Short circuit" : (net?.name ?? "Not connected")} project={project} />
    }
  }
  if (dimensions.length > 0 && dimensions.length === selection.length) return <DimensionInspector dims={dimensions} project={project} />
  if (images.length > 0 && images.length === selection.length) return <ImageInspector images={images} project={project} />
  if (texts.length > 0 && texts.length === selection.length) return <TextInspector texts={texts} project={project} />
  if (drawings.length > 0 && drawings.length === selection.length) {
    const graphics = (project.graphics ?? []).filter((g) => drawings.includes(g.id))
    return <BoardDrawingInspector graphics={graphics} />
  }
  if (selection.length > 0 && selection.every((id) => parseOutlineSelectionId(id) !== null)) return <OutlineInspector project={project} selection={selection} />
  const holes = selectedMountingHoles(selection)
  if (holes.length > 0 && holes.length === selection.length) return <MountingHolesInspector project={project} />
  const pads = selection.filter((id) => parsePadSelectionId(id))
  if (selection.length === 1 && pads.length === 1) {
    const pad = selectedPad(project, getLiveAnalysis(project).items, pads[0])
    if (pad) return <PadInspector selected={pad} project={project} />
  }
  if (selection.length > 0) {

    const counts = [
      [comps.length, "part"],
      [wires.length, "wire"],
      [labels.length, "label"],
      [blocks.length, "block"],
      [drawn.length, "drawing"],
      [traces.length, "trace"],
      [vias.length, "via"],
      [drawings.length, "drawing"],
      [texts.length, "text"],
      [dimensions.length, "dimension"],
      [images.length, "image"],
      [zoneIds.length, "zone"],
      [selectedZoneHoles(selection).length, "cutout"],
      [holes.length, "mounting hole"],
      [pads.length, "pad"],
      [sheetIds.length, "sheet"],
      [entries.length, "sheet entry"],
    ].filter(([n]) => n) as [number, string][]
    // Blocks are drawn on the schematic, so they are only grouped there.
    const schematic = view === "schematic"
    const grouped = comps.some((id) => blockOf(project, id))
    return (
      <Section title={`${selection.length} selected`}>
        <p className="text-[13px] text-ink-2">{counts.map(([n, w]) => `${n} ${n === 1 ? w : w.endsWith("y") ? `${w.slice(0, -1)}ies` : `${w}s`}`).join(", ")}</p>
        {view === "pcb" && vias.length === selection.length && <ViaMachiningSection vias={project.vias.filter((v) => vias.includes(v.id))} project={project} />}
        {view === "pcb" && <GroupSection project={project} />}
        <div className="flex flex-wrap gap-1.5">
          {schematic && (comps.length > 0 || blocks.length > 0) && (
            <Button onClick={groupSelected} title={blocks.length ? "The parts join the first selected block (⌘G)" : "Draw a titled frame around these parts (⌘G)"}>
              <Group size={14} /> {blocks.length ? "Add to block" : "Group as block"}
            </Button>
          )}
          {schematic && (blocks.length > 0 || grouped) && (
            <Button onClick={ungroupSelected} title="Ungroup (⇧⌘G)">
              <Ungroup size={14} /> Ungroup
            </Button>
          )}
          {schematic && (comps.length > 0 || blocks.length > 0) && <MoveToSheetButton />}
          <Button
            variant="danger"
            onClick={() => {
              // In the schematic, what the Del key deletes, on the sheet shown (a sheet used twice loses the part in every use).
              if (uiApi().view === "schematic") return deleteSelectedHere()
              projectApi().commit((p) => {
                let out = removeGraphics(removeItems(p, { components: comps, traces, vias }), drawings)
                if (zoneIds.length) out = removeZones(out, zoneIds)
                // Holes cut in zones (#428) go from zones that stay.
                for (const [zone, rings] of zoneHolesByZone(selection, zoneIds)) out = removeZoneHoles(out, zone, rings)
                out = removeBoardTexts(out, texts.flatMap((t) => (t.kind === "board" ? [(t.source as { id: string }).id] : [])))
                for (const t of texts.filter((x) => x.kind === "user").sort((a, b) => b.index - a.index)) out = removePartText(out, t.owner, t.index)
                if (dimSel.length) out = removeDimensions(out, dimSel)
                if (imgSel.length) out = removeImages(out, imgSel)
                if (holes.length) out = { ...out, board: { ...out.board, mountingHoles: null } }
                return out
              })
              uiApi().clearSelection()
            }}
          >
            <Trash2 size={14} /> Delete selection
          </Button>
        </div>
      </Section>
    )
  }
  // The project's pages; on the schematic, the sheet shown is in Overview, under the project.
  return <ProjectInspector project={project} />
}

/** Whether a net as the Inspector shows it is one: not a short, nor copper on no net. */
const isNetName = (net: string) => net !== "Short circuit" && net !== "Not connected"

/** Puts the selection on a sheet of its own (`moveSelectedToNewSheet`). */
function MoveToSheetButton() {
  return (
    <Button onClick={moveSelectedToNewSheet} title="Put these on a new sheet of their own: a sheet symbol takes their place, and each net that leaves them gets a pin">
      <FilePlus2 size={14} /> Move to new sheet
    </Button>
  )
}

function BlockInspector({ block, project }: { block: SchematicBlock; project: Project }) {
  // Power and ground ports are in a block like any part, but aren't worth listing.
  const refs = block.components
    .map((id) => project.components.find((c) => c.id === id)?.ref)
    .filter((ref): ref is string => !!ref && !ref.startsWith("#"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return (
    <Section title="Block">
      <Field label="Name">
        <CommitInput value={block.name} onCommit={(v) => commitHere((p) => renameBlock(p, block.id, v))} />
      </Field>
      <Row label="Parts" value={refs.length} />
      {refs.length > 0 && <p className="mono text-[12.5px] leading-relaxed text-ink">{refs.join(", ")}</p>}
      <div className="flex flex-wrap gap-1.5">
        <Button onClick={() => uiApi().select(block.components.map((id) => `c:${id}`))}>
          <MousePointer2 size={14} /> Select parts
        </Button>
        <Button onClick={ungroupSelected} title="The frame goes; the parts stay where they are (⇧⌘G)">
          <Ungroup size={14} /> Ungroup
        </Button>
        <MoveToSheetButton />
      </div>
      <p className="text-[12px] text-ink-2">Drag the title to move the block. Its frame follows its parts.</p>
    </Section>
  )
}

const setTrace = (id: string, patch: Partial<Trace>) =>
  projectApi().commit((p) => ({ ...p, updatedAt: Date.now(), traces: p.traces.map((x) => (x.id === id ? { ...x, ...patch } : x)) }))

function TraceInspector({ trace: t, net, project }: { trace: Trace; net: string; project: Project }) {
  const unit = useLengthUnit()
  const { minTraceWidth, preferredWidths } = project.rules
  const isArc = isArcTrace(t)
  const length = isArc ? arcLength(arcOf(t.points)) : t.points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - t.points[i].x, p.y - t.points[i].y), 0)
  const stack = copperLayers(project.board)
  const arc = isArc ? arcOf(t.points).circle : null
  return (
    <Section title={isArc ? "Arc trace" : "Trace"}>
      <Row label="Net" value={net} mono />
      {t.net && net === "Short circuit" && <p className="text-[12px] text-danger">This trace is on {t.net}, but it touches copper of another net. Checks lists the short.</p>}
      {t.net && net !== "Short circuit" && net !== t.net && <p className="text-[12px] text-ink-2">The board it came from puts this trace on {t.net}.</p>}
      <Row label="Length" value={formatLength(length, unit, true)} />
      <NetLengthSection project={project} net={net} />
      {isNetName(net) && <NetLookFields project={project} net={net} />}
      {isArc && arc && <Row label="Radius" value={`${formatLength(arc.r, unit, true)}, ${Math.abs(Math.round((arc.sweep * 18000) / Math.PI) / 100)}°`} />}
      {isArc && (
        <div className="flex flex-wrap gap-1.5">
          <Button onClick={() => projectApi().commit((p) => setArc(p, t.id, false))} title="Make this the straight track between its ends">
            Straighten
          </Button>
          <Button onClick={() => projectApi().commit((p) => reverseArc(p, t.id))} title="Run the arc the other way round, ends swapped">
            Reverse
          </Button>
        </div>
      )}
      {!isArc && t.points.length === 2 && (
        <Button onClick={() => projectApi().commit((p) => setArc(p, t.id, true))} title="Bend this track into an arc: drag its middle point afterwards">
          Bend into an arc
        </Button>
      )}
      <Field label="Width">
        <LengthInput min={0.05} value={t.width} onCommit={(v) => v !== null && setTrace(t.id, { width: v })} />
      </Field>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Preferred widths">
        {preferredWidths.map((w) => (
          <button
            key={w}
            type="button"
            aria-pressed={Math.abs(w - t.width) < 1e-6}
            onClick={() => setTrace(t.id, { width: w })}
            className={`mono h-6 rounded-full border px-2 text-[11.5px] transition-colors ${Math.abs(w - t.width) < 1e-6 ? "border-select bg-select-soft text-ink" : "border-line text-ink-2 hover:border-ink-3 hover:text-ink"}`}
          >
            {formatLength(w, unit)}
          </button>
        ))}
      </div>
      {t.width < minTraceWidth - 1e-6 && <p className="text-[12px] text-danger">Narrower than the {formatLength(minTraceWidth, unit, true)} minimum in the design rules.</p>}
      <Field label="Layer">
        <Select value={t.layer} options={stack.map((l) => ({ value: l, label: `${layerLabel(project.board, l)} copper` }))} onValueChange={(v) => setTrace(t.id, { layer: v as CopperLayer })} />
      </Field>
      {t.net && <ForgetNet project={project} from={{ trace: t.id }} />}
      {/* A group of one track (a tuning pattern of 45° corners is one track): its block (name, Tune again, Remove meanders, Take apart) is here. */}
      {selectedGroups(project, [`t:${t.id}`]).length > 0 && <GroupSection project={project} />}
    </Section>
  )
}

/**
 * "Use the net it touches": forgets the net the board it came from put the item on, for every trace and via of the same
 * connected copper that names the same net (a KiCad track is several editor traces), and says how many that is.
 */
function ForgetNet({ project, from }: { project: Project; from: { trace: string } | { via: string } }) {
  const [done, setDone] = useState<number | null>(null)
  const ids = sameStoredNet(project, getLiveAnalysis(project).island, from)
  const count = ids.traces.length + ids.vias.length
  const noun = (n: number) => `${n} item${n === 1 ? "" : "s"}`
  return (
    <div className="flex flex-col gap-1">
      <Button
        onClick={() => {
          projectApi().commit((p) => forgetStoredNets(p, sameStoredNet(p, getPcbAnalysis(p).island, from)))
          setDone(count)
        }}
        title="Forget the net the board it came from put this copper on: its net is then the one it touches"
      >
        Use the net it touches{count > 1 ? ` (${noun(count)})` : ""}
      </Button>
      <p className="text-[12px] text-ink-2">{done !== null ? `Changed ${noun(done)}.` : count > 1 ? `Changes ${noun(count)}: every trace and via of this connected copper that names the same net.` : "Changes this item."}</p>
    </div>
  )
}

const setVia = (id: string, patch: Partial<Via>) =>
  projectApi().commit((p) => ({ ...p, updatedAt: Date.now(), vias: p.vias.map((x) => (x.id === id ? { ...x, ...patch } : x)) }))

const VIA_KINDS = [
  { value: "through", label: "Through" },
  { value: "partial", label: "Blind or buried" },
  { value: "micro", label: "Micro" },
]
const TENTING = [
  { value: "rules", label: "By the rules" },
  { value: "tented", label: "Tented" },
  { value: "open", label: "Open" },
]
const UNUSED_LAYERS = [
  { value: "keep", label: "Keep every layer" },
  { value: "remove", label: "Remove it" },
  { value: "keepEnds", label: "Remove it, keep both ends" },
  { value: "startEnd", label: "Both ends only" },
]
const MOUNTINGS = [
  { value: "", label: "Not set" },
  { value: "smd", label: "Surface mount" },
  { value: "through_hole", label: "Through-hole" },
]

/** A via of a via fence (#437): how many it has, and its vias selected or removed together. */
function FenceRow({ project, fence }: { project: Project; fence: string }) {
  const count = project.vias.filter((x) => x.fence === fence).length
  return (
    <div className="flex items-center justify-between gap-2 text-[12.5px] text-ink-2">
      <span>Part of a via fence of {count}</span>
      <span className="flex gap-1">
        <Button variant="ghost" className="h-7 px-2" onClick={() => selectFence(fence)}>
          Select all
        </Button>
        <Button variant="danger" className="h-7 px-2" onClick={() => uiApi().showNotice(removeFence(fence), "info")}>
          Remove fence
        </Button>
      </span>
    </div>
  )
}

function ViaInspector({ via: v, net, project }: { via: Via; net: string; project: Project }) {
  const { minAnnularRing } = project.rules
  const micro = v.kind === "micro"
  const minDrill = micro ? (project.rules.minMicroVia?.drill ?? 0) : (project.rules.minViaDrill ?? project.rules.minDrill)
  const ring = (v.diameter - v.drill) / 2
  const stack = copperLayers(project.board)
  const layerChoices = stack.map((l) => ({ value: l, label: layerLabel(project.board, l) }))
  const span = viaLayers(project.board, v)
  const spanName = v.kind ? `${v.kind[0].toUpperCase()}${v.kind.slice(1)}, ${layerLabel(project.board, span[0])} to ${layerLabel(project.board, span[span.length - 1])}` : "Through the board"
  const tentOf = (side: "front" | "back") => (v.tent?.[side] === undefined ? "rules" : v.tent[side] ? "tented" : "open")
  const setTent = (side: "front" | "back", value: string) =>
    projectApi().commit((p) => ({
      ...p,
      updatedAt: Date.now(),
      vias: p.vias.map((x) => {
        if (x.id !== v.id) return x
        const tent = { ...x.tent }
        if (value === "rules") delete tent[side]
        else tent[side] = value === "tented"
        const { tent: _t, ...rest } = x
        return Object.keys(tent).length ? { ...rest, tent } : rest
      }),
    }))
  return (
    <Section title="Via">
      <Row label="Kind" value={spanName} />
      <Row label="Net" value={v.net ? `${v.net} (stitching)` : net} mono />
      {v.fence && <FenceRow project={project} fence={v.fence} />}
      {v.routedNet && net === "Short circuit" && <p className="text-[12px] text-danger">This via is on {v.routedNet}, but it touches copper of another net. Checks lists the short.</p>}
      {v.routedNet && net !== "Short circuit" && net !== v.routedNet && <p className="text-[12px] text-ink-2">The board it came from puts this via on {v.routedNet}.</p>}
      {isNetName(v.net ?? net) && <NetLookFields project={project} net={v.net ?? net} />}
      {stack.length > 2 && (
        <div className="grid grid-cols-3 gap-2">
          <Field label="Type">
            <Select
              aria-label="Via type"
              value={v.kind === "micro" ? "micro" : v.kind ? "partial" : "through"}
              options={VIA_KINDS}
              onValueChange={(kind) => projectApi().commit((p) => setViaKind(p, v.id, kind as "through" | "partial" | "micro"))}
            />
          </Field>
          {v.kind && (
            <>
              <Field label="From">
                <Select aria-label="Via from" value={v.from ?? ""} options={layerChoices} onValueChange={(l) => projectApi().commit((p) => setViaSpan(p, v.id, l as CopperLayer, v.to!))} />
              </Field>
              <Field label="To">
                <Select aria-label="Via to" value={v.to ?? ""} options={layerChoices} onValueChange={(l) => projectApi().commit((p) => setViaSpan(p, v.id, v.from!, l as CopperLayer))} />
              </Field>
            </>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Field label="Diameter">
          <LengthInput min={0.1} value={v.diameter} onCommit={(d) => d !== null && setVia(v.id, { diameter: d })} />
        </Field>
        <Field label="Drill">
          <LengthInput min={0.05} value={v.drill} onCommit={(d) => d !== null && setVia(v.id, { drill: d })} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Mask, front">
          <Select aria-label="Via mask on the front" value={tentOf("front")} options={TENTING} onValueChange={(t) => setTent("front", t)} />
        </Field>
        <Field label="Mask, back">
          <Select aria-label="Via mask on the back" value={tentOf("back")} options={TENTING} onValueChange={(t) => setTent("back", t)} />
        </Field>
      </div>
      <Field label="Teardrops">
        <TeardropChoice label="Via teardrops" value={v.teardrops} board={!!project.rules.teardrops?.vias} onChange={(t) => projectApi().commit((p) => setViaTeardrops(p, [v.id], t))} />
      </Field>
      {stack.length > 2 && (
        <Field label="Copper on layers nothing joins">
          <Select
            aria-label="Unused layers"
            value={v.unused ?? "keep"}
            options={UNUSED_LAYERS}
            onValueChange={(u) => setVia(v.id, { unused: u === "keep" ? undefined : (u as NonNullable<Via["unused"]>) })}
          />
        </Field>
      )}
      <ViaMachiningSection vias={[v]} project={project} />
      {v.drill < minDrill - 1e-6 && <p className="text-[12px] text-danger">Drill is under the design rules' minimum{micro ? " for a micro via" : ""}.</p>}
      {ring < minAnnularRing - 1e-6 && <p className="text-[12px] text-danger">The copper ring is under the design rules' minimum.</p>}
      <div className="flex flex-wrap gap-1.5">
        {v.routedNet && <ForgetNet project={project} from={{ via: v.id }} />}
        <Button
          variant="danger"
          onClick={() => {
            projectApi().commit((p) => removeItems(p, { vias: [v.id] }))
            uiApi().clearSelection()
          }}
        >
          <Trash2 size={14} /> Delete selection
        </Button>
      </div>
    </Section>
  )
}

/** The flags a part can have in the Flags section: the switch's label, what it does, its key, and whether only a part with a footprint has it. */
const FLAG_SWITCHES: { key: Exclude<keyof PartFlags, "mount" | "netTies" | "jumperGroups" | "jumperDuplicates">; label: string; hint: string; footprint?: true }[] = [
  { key: "dnp", label: "Do not populate", hint: "Drawn, wired and on the board (its solder paste is still plotted), but left out of the BOM and the position file" },
  { key: "excludeFromBom", label: "Not in the BOM", hint: "Left out of the bill of materials" },
  { key: "excludeFromPos", label: "Not in the position file", hint: "Left out of the pick and place file" },
  { key: "notOnBoard", label: "Not on the board", hint: "The symbol has no footprint on the board. Taking a part off the board also removes the traces and vias that touch its pads", footprint: true },
  { key: "excludeFromSim", label: "Left out of simulation", hint: "A simulation leaves the part out" },
  { key: "boardOnly", label: "Board only", hint: "Has no schematic symbol in KiCad; it stays in the BOM unless it is also not in the BOM", footprint: true },
  { key: "virtual", label: "Virtual", hint: "A board feature, not a part to buy or place: left out of the BOM and the position file", footprint: true },
  { key: "allowMissingCourtyard", label: "Missing courtyard allowed", hint: "KiCad's allow missing courtyard", footprint: true },
  { key: "allowMaskBridges", label: "Mask bridges allowed", hint: "KiCad's allow solder mask bridges between this part's pads", footprint: true },
]

const groupText = (groups: string[][] | undefined) => (groups ?? []).map((g) => g.join(",")).join("; ")

/**
 * A part's flags, in either view: what KiCad keeps on its symbol (do not populate, in the BOM, on the board, in the
 * position file, simulated) and on its footprint (mounting, board only, virtual, courtyard and mask allowances, net
 * ties). One set, `PartFlags`; a symbol with no footprint has the first ones only.
 */
function FlagsSection({ c, physical, project }: { c: ComponentInstance; physical: boolean; project: Project }) {
  const flags = c.flags
  const origin = flagOrigins(project, c)
  const set = (patch: Parameters<typeof setFlags>[2]) => projectApi().commit((p) => setFlags(p, c.id, patch))
  const pads = new Set(pcbPads(c).flatMap((p) => (p.padNumber ? [p.padNumber] : [])))
  // "1,2; 3,4": groups of pad numbers, keeping the pads the footprint has.
  const parseGroups = (text: string) => cleanFlags({ netTies: text.split(";").map((g) => g.split(",").map((x) => x.trim()).filter((x) => pads.has(x))) })?.netTies
  return (
    <Section title="Flags" id="flags">
      {physical && (
        <Field label="Mounting">
          <Select
            aria-label="Mounting"
            value={flags?.mount ?? ""}
            options={MOUNTINGS}
            onValueChange={(m) => set({ mount: m === "smd" || m === "through_hole" ? m : false })}
          />
        </Field>
      )}
      {FLAG_SWITCHES.filter((f) => physical || !f.footprint).map((f) => (
        <div key={f.key} className="flex items-center justify-between gap-3">
          <span className="text-[12.5px] text-ink-2" title={origin[f.key as keyof typeof origin] ? `${f.hint}. Set on this part by its ${origin[f.key as keyof typeof origin]}, not by this switch` : f.hint}>
            {f.label}
            {origin[f.key as keyof typeof origin] ? ` (from ${origin[f.key as keyof typeof origin]})` : ""}
          </span>
          <Switch label={f.label} checked={!!flags?.[f.key]} onChange={(on) => set({ [f.key]: on || false })} />
        </div>
      ))}
      {physical && (
        <>
          <Field label="Net tie pads">
            <CommitInput mono placeholder="e.g. 1,2; 3,4" value={groupText(flags?.netTies)} onCommit={(v) => set({ netTies: parseGroups(v) ?? false })} ariaLabel="Net tie pads" />
          </Field>
          <p className="text-[12px] text-ink-2">Pads of one group may be on different nets, and copper of those nets may touch them, without Checks calling it a short.</p>
          {flags?.jumperGroups?.length ? <Row label="Jumper pads" value={groupText(flags.jumperGroups)} mono /> : null}
          {flags?.jumperDuplicates ? <p className="text-[12px] text-ink-2">Pads that share a number are jumpers.</p> : null}
        </>
      )}
    </Section>
  )
}

/** "Power, Fast" as a list of class names: trimmed, none empty, each once. */
export const parseClasses = (text: string): string[] => [...new Set(text.split(",").map((x) => x.trim()).filter(Boolean))]

/**
 * X20: a part's component classes, which a placement area can pick it by, the sheet it is on, and the placement area (if any) that holds it, with whether it
 * sits there; X23: the units its footprint lists and how many PCB points it has. Classes are names KiCad keeps on a footprint (set from schematic directives and design rules there); here they are typed.
 */
function PlacementSection({ c, project }: { c: ComponentInstance; project: Project }) {
  const areas = areasOfPart(project, c)
  const inside = !c.pcb.placed || partInAreas(c, areas)
  return (
    <Section title="Placement" id="placement">
      <Field label="Component classes">
        <CommitInput
          mono
          placeholder="e.g. Power, Fast"
          value={(c.classes ?? []).join(", ")}
          onCommit={(v) => {
            const classes = parseClasses(v)
            if (classes.join("|") !== (c.classes ?? []).join("|")) projectApi().commit((p) => updateComponent(p, c.id, { classes: classes.length ? classes : undefined }))
          }}
          ariaLabel="Component classes"
        />
      </Field>
      <Row label="Sheet" value={partSheet(project, c)} mono />
      {areas.length > 0 && <Row label="Placement area" value={`${areaNames(areas)}${inside ? "" : ": the part is outside it"}`} />}
      {c.units && <Row label="Footprint units" value={c.units.map((u) => `${u.name}: ${u.pins.join(" ")}`).join("; ")} mono />}
      {c.points && <Row label="PCB points" value={String(c.points.length)} />}
    </Section>
  )
}

/** The block picker's choice that puts a part in a block of its own. */
const NEW_BLOCK = "__new"

/** Where a project part's pins and land came from, with the credit its data asks for. */
function PartSourceLine({ spec }: { spec: Parameters<typeof partSourceLine>[0] }) {
  const line = partSourceLine(spec)
  if (!line || !spec) return null
  return (
    <>
      <p className="-mt-0.5 text-[11.5px] leading-snug text-ink-3" title={line.credit}>
        <span className="font-[600] text-ink-2">{line.label}</span>
        {line.detail ? `. ${line.detail}` : ""}
        {line.credit && <span className="mt-0.5 block text-[10.5px]">{line.credit}</span>}
      </p>
      {/* Where its pinout came from, the unverified mark Checks has for it, Fix pinout and I checked this (issue #230). */}
      <PinoutTrust spec={spec} />
    </>
  )
}

function ComponentInspector({ c, project }: { c: ComponentInstance; project: Project }) {
  const part = findPart(c.partId)
  const conn = getConnectivity(project)
  const view = useUi((s) => s.view)
  const [customFp, setCustomFp] = useState("")
  const [fpError, setFpError] = useState(false)
  if (!part) return <Section title="Unknown part">This part isn't in the library.</Section>
  // The project part it is placed from, if it is one (a lone unit is placed as the part's twin).
  const spec = project.parts?.find((s) => s.id === c.partId.replace(/@sub$/, ""))
  const physical = isPhysical(part)
  const update = (patch: Parameters<typeof updateComponent>[2]) => commitFor(c.id, (p) => updateComponent(p, c.id, patch))
  // The same turn as the R key: labels and wires follow the pins, or it is refused and says why.
  const turnSymbol = (id: string) => {
    uiApi().clearNotice()
    const res = rotateSelection(viewFor(c.id), { components: [id], labels: [] }, { conn: getConnectivity })
    if (res.ok) {
      commitFor(c.id, () => res.project)
      if (res.note) uiApi().showNotice(res.note)
    } else uiApi().showNotice(res.message)
  }
  const mirror = (axis: "x" | "y") => {
    uiApi().clearNotice()
    const res = mirrorSelection(viewFor(c.id), { components: [c.id] }, axis, { conn: getConnectivity })
    if (res.ok) commitFor(c.id, () => res.project)
    else uiApi().showNotice(res.message)
  }
  const setFunction = (pin: string, alternate: string | null) => {
    uiApi().clearNotice()
    const res = setSymbolVariant(viewFor(c.id), c.id, { pinAlt: { pin, alternate } }, { conn: getConnectivity })
    if (res.ok) commitFor(c.id, () => res.project)
    else uiApi().showNotice(res.message)
  }
  const pins = schematicPins(c, part)
  const isPower = !!part.powerNet
  const setNc = (pin: string, on: boolean) =>
    commitFor(c.id, (p) => ({
      ...p,
      updatedAt: Date.now(),
      components: p.components.map((x) => {
        if (x.id !== c.id) return x
        const nc = new Set(x.nc ?? [])
        if (on) nc.add(pin)
        else nc.delete(pin)
        return { ...x, nc: nc.size ? [...nc].sort((a, b) => Number(a) - Number(b)) : undefined }
      }),
    }))
  const setBlock = (value: string) =>
    commitFor(c.id, (p) =>
      value === NEW_BLOCK ? createBlock(p, nextBlockName(p), [c.id]).project : value ? addToBlock(p, value, [c.id]) : removeFromBlocks(p, [c.id]),
    )
  // Focus first: a change of view drops the selection, so select the part again after it.
  const focusOn = (target: "schematic" | "pcb", at: Vec2, box?: Box) => {
    uiApi().focus(target, at.x, at.y, box)
    uiApi().select([`c:${c.id}`])
  }

  return (
    <div>
      <Section
        title={part.name}
        action={
          <span className="flex items-center">
            {spec && (
              <Tooltip label="Edit part" hint="The project part it is placed from: its symbol, pins, footprint and parameters, for every component placed from it">
                <button className="rounded p-1 text-ink-3 hover:bg-chrome-2 hover:text-ink" aria-label={`Edit part ${part.name}`} onClick={() => uiApi().openPartEditor(spec.id)}>
                  <Pencil size={14} />
                </button>
              </Tooltip>
            )}
            <Tooltip label="Delete part" shortcut="Del">
              <button
                className="rounded p-1 text-ink-3 hover:bg-danger-soft hover:text-danger"
                aria-label={`Delete ${c.ref}`}
                onClick={() => {
                  commitFor(c.id, (p) => removeItems(p, { components: [c.id] }))
                  uiApi().clearSelection()
                }}
              >
                <Trash2 size={14} />
              </button>
            </Tooltip>
          </span>
        }
      >
        <p className="-mt-1 text-[12px] text-ink-2">{part.description}</p>
        <PartSourceLine spec={spec} />
        {!isPower && (
          <Field label="Designator">
            <CommitInput
              mono
              value={c.ref}
              onCommit={(v) => {
                const ref = v.trim()
                // The units of one part share its designator, so they are not another part that has it.
                const mine = (x: ComponentInstance) => unitCount(part) > 1 && x.ref === c.ref && !!findPart(x.partId)?.units
                if (ref && !project.components.some((x) => x.ref === ref && x.id !== c.id && !mine(x))) commitFor(c.id, (p) => renameReference(p, c.id, ref))
              }}
            />
          </Field>
        )}
        {/* A model taken off a part that carries one by default is written empty: nothing to say. */}
        {Object.entries(c.props).filter(([key, value]) => key !== SIM_ORIGINAL && !(key === SIM_TEXT && !value)).map(([key, value]) =>
          // A maker's SPICE model is many lines: said in a few words here, edited in the Simulation panel.
          key === SIM_TEXT ? (
            <Field key={key} label="SPICE model">
              <span className="truncate text-[12px] text-ink-2">{c.props["Sim.Name"] || "attached"}, edited in Simulation</span>
            </Field>
          ) : (
          <Field key={key} label={propLabel(key)}>
            <CommitInput
              mono={key === "net" || key === "mpn"}
              value={value}
              onCommit={(v) => update({ props: { ...c.props, [key]: key === "net" && !project.netNames ? v.trim().toUpperCase() : v.trim() } })}
            />
          </Field>
          ),
        )}
        {view === "schematic" && (
          <Field label="Block">
            <Select
              value={blockOf(project, c.id)?.id ?? ""}
              options={[{ value: "", label: "None" }, ...(project.blocks ?? []).map((b) => ({ value: b.id, label: b.name })), { value: NEW_BLOCK, label: "New block" }]}
              onValueChange={setBlock}
            />
          </Field>
        )}
      </Section>

      {physical && (
        <Section title="Footprint">
          {/* A footprint that is none of the part's own shows, quieter, and is not in the list. */}
          <Select
            mono
            aria-label="Footprint"
            value={c.footprint}
            placeholder={c.footprint}
            options={part.footprints.map((f) => ({ value: f, label: f }))}
            onValueChange={(f) => update({ footprint: f })}
          />
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              const f = customFp.trim()
              if (!isValidFootprint(f)) {
                setFpError(true)
                return
              }
              setFpError(false)
              setCustomFp("")
              update({ footprint: f })
            }}
          >
            <input
              className="field mono h-8"
              placeholder="Custom, e.g. soic8 or pinrow5"
              value={customFp}
              onChange={(e) => {
                setCustomFp(e.target.value)
                setFpError(false)
              }}
              aria-label="Custom footprint"
            />
            <Button type="submit" disabled={!customFp.trim()}>
              Use
            </Button>
          </form>
          {fpError && <p className="text-[12px] text-danger">Footprinter can't build that footprint. Check the name and pin count.</p>}
          {(componentFootprint(c)?.zones?.length ?? 0) > 0 && (
            <p className="text-[12px] text-ink-3">
              {zonesInPart(c)} drawn inside this footprint ({zoneKinds(c)}): they move, turn and flip with the part. Change them by changing the footprint.
            </p>
          )}
        </Section>
      )}

      {(physical || (view === "schematic" && !isPower && (c.flags || project.netNames))) && <FlagsSection c={c} physical={physical} project={project} />}

      {physical && <PlacementSection c={c} project={project} />}

      {(physical || (view === "schematic" && !isPower)) && <ComponentVariantsSection c={c} project={project} />}

      {physical && <PartPadsSection key={`pads:${c.id}`} c={c} project={project} />}

      {physical && <PartDrawingsSection c={c} project={project} />}

      {physical && <PartTextsSection c={c} project={project} />}

      {/* Keyed so a search, a problem or a busy button doesn't carry over to the next part selected. */}
      {physical && <ModelSection key={c.id} c={c} part={part} project={project} />}

      {view === "schematic" && (unitCount(part) > 1 || bodyStyleCount(part) > 1 || hasFieldPlaces(part)) && (
        <SymbolSection c={c} part={part} project={project} />
      )}

      <Section title="Placement">
        <div className="flex flex-wrap gap-1.5">
          <Button onClick={() => turnSymbol(c.id)}>
            <RotateCw size={14} /> Rotate symbol
          </Button>
          <Tooltip label="Flip top to bottom" shortcut="X">
            <Button onClick={() => mirror("x")} aria-label="Mirror top to bottom">
              <FlipVertical2 size={14} />
            </Button>
          </Tooltip>
          <Tooltip label="Flip left to right" shortcut="Y">
            <Button onClick={() => mirror("y")} aria-label="Mirror left to right">
              <FlipHorizontal2 size={14} />
            </Button>
          </Tooltip>
          <Button onClick={() => focusOn("schematic", c.sch, schematicBounds(c, part))}>
            <Spline size={14} /> Schematic
          </Button>
          {physical && (
            <Button onClick={() => focusOn("pcb", c.pcb, pcbCourtyard(c) ?? undefined)} disabled={!c.pcb.placed}>
              <CircuitBoard size={14} /> PCB
            </Button>
          )}
        </div>
        {physical && c.pcb.placed && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label="PCB X">
                <LengthInput min={-1e4} value={c.pcb.x} onCommit={(v) => v !== null && update({ pcb: { x: v } })} />
              </Field>
              <Field label="PCB Y">
                <LengthInput min={-1e4} value={c.pcb.y} onCommit={(v) => v !== null && update({ pcb: { y: v } })} />
              </Field>
            </div>
            <div className="flex gap-1.5">
              <Button onClick={() => update({ pcb: { rot: normalizeAngle(c.pcb.rot + 90) } })}>
                <RotateCw size={14} /> {Number(c.pcb.rot.toFixed(4))}°
              </Button>
              <Button onClick={() => update({ pcb: { side: c.pcb.side === "top" ? "bottom" : "top" } })}>
                <FlipHorizontal2 size={14} /> {c.pcb.side === "top" ? "Top side" : "Bottom side"}
              </Button>
            </div>
            <Field label="Angle (degrees)">
              <input
                key={String(c.pcb.rot)}
                type="number"
                className="field mono h-8"
                aria-label="Part angle"
                step={1}
                defaultValue={Number(c.pcb.rot.toFixed(4))}
                onBlur={(e) => e.target.value !== "" && Number.isFinite(Number(e.target.value)) && Number(e.target.value) !== c.pcb.rot && update({ pcb: { rot: normalizeAngle(Number(e.target.value)) } })}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              />
            </Field>
          </>
        )}
      </Section>

      {!isPower && (
        <Section
          title="Pins"
          action={
            importedNoConnectCount(project, c.id) > 0 && (
              <Tooltip label="Check imported no-connect pins" hint="The pins the KiCad import marked no connect, because the file puts no net on them, go back to being checked">
                <button className="text-[12px] text-ink-2 hover:text-ink hover:underline" onClick={() => commitFor(c.id, (p) => clearImportedNoConnect(p, [c.id]))}>
                  Check imported no-connect pins
                </button>
              </Tooltip>
            )
          }
        >
          {pins.length === 0 && <p className="text-[12.5px] text-ink-3">No pins</p>}
          <table className="w-full text-[12.5px]">
            <tbody>
              {pins
                .slice()
                .sort((a, b) => Number(a.pin) - Number(b.pin))
                .map((pin) => {
                  const netId = conn.pinNet.get(pinKey(c.id, pin.pin))
                  const net = conn.nets.find((n) => n.id === netId)
                  return (
                    <tr key={pin.pin} className="border-b border-chrome-2 last:border-0">
                      <td className="mono w-8 py-1 text-ink-3">{pin.pin}</td>
                      <td className="mono py-1 text-ink">
                        {part.pins.find((q) => q.number === pin.pin)?.alternates?.length ? (
                          <Select
                            mono
                            className="h-7"
                            aria-label={`Function of pin ${pin.pin}`}
                            value={c.pinAlt?.[pin.pin] ?? ""}
                            options={[
                              { value: "", label: part.pins.find((q) => q.number === pin.pin)?.name ?? "" },
                              ...(part.pins.find((q) => q.number === pin.pin)?.alternates ?? []).map((a) => ({ value: a.name, label: a.name })),
                            ]}
                            onValueChange={(f) => setFunction(pin.pin, f || null)}
                          />
                        ) : (
                          pin.name
                        )}
                        {pin.hidden && <span className="ml-1 text-[11px] text-ink-3" title="Not drawn: a hidden power pin is on the net of its name">hidden</span>}
                      </td>
                      <td className="py-1 text-right">
                        {net ? (
                          <button className="mono text-brand hover:underline" onClick={() => uiApi().setHighlightNet(useUi.getState().highlightNet === net.id ? null : net.id)}>
                            {net.name}
                          </button>
                        ) : c.nc?.includes(pin.pin) ? (
                          <Tooltip label="Clear the no-connect flag">
                            <button className="text-ink-2 hover:text-ink hover:underline" onClick={() => setNc(pin.pin, false)}>
                              No connect
                            </button>
                          </Tooltip>
                        ) : (
                          <Tooltip label="Mark as unused on purpose" hint="Checks then skip this pin">
                            <button className="text-ink-3 hover:text-ink hover:underline" onClick={() => setNc(pin.pin, true)}>
                              Not connected
                            </button>
                          </Tooltip>
                        )}
                      </td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        </Section>
      )}
    </div>
  )
}

/** Unit, body style and fields of a symbol that has them: what KiCad's symbols add to a part. */
function SymbolSection({ c, part, project }: { c: ComponentInstance; part: NonNullable<ReturnType<typeof findPart>>; project: Project }) {
  const units = unitCount(part)
  const styles = bodyStyleCount(part)
  const change = (patch: { unit?: number; bodyStyle?: number }) => {
    uiApi().clearNotice()
    const res = setSymbolVariant(viewFor(c.id), c.id, patch, { conn: getConnectivity })
    if (res.ok) commitFor(c.id, () => res.project)
    else uiApi().showNotice(res.message)
  }
  const names = part.units
  const placed = new Set(project.components.filter((x) => x.ref === c.ref && !!findPart(x.partId)?.units).map((x) => x.unit ?? 1))
  const missing = Array.from({ length: units }, (_, i) => i + 1).filter((u) => !placed.has(u))
  const fieldNames = [...new Set([...Object.keys(part.fieldPlaces ?? {}), ...Object.keys(c.fields ?? {})])]
  const place = (name: string) => fieldPlaceOf(c, part, name)
  const put = (name: string, patch: Parameters<typeof setFieldPlace>[3]) => commitFor(c.id, (p) => setFieldPlace(p, c.id, name, patch))
  return (
    <Section title="Symbol">
      {units > 1 && (
        <Field label="Unit">
          <Select
            aria-label="Unit"
            value={String(c.unit ?? 1)}
            options={Array.from({ length: units }, (_, i) => i + 1).map((u) => ({ value: String(u), label: `${unitLetters(u)}${names?.unitNames?.[u] ? `: ${names.unitNames[u]}` : ""}` }))}
            onValueChange={(u) => change({ unit: Number(u) })}
          />
        </Field>
      )}
      {units > 1 && missing.length > 0 && (
        <Button
          onClick={() => {
            uiApi().clearNotice()
            const b = schematicBounds(c, part)
            const res = addUnit(viewFor(c.id), c.id, missing[0], { x: Math.round((b.maxX + 0.6) * 10) / 10, y: c.sch.y }, { conn: getConnectivity })
            if (res.ok) {
              commitFor(c.id, () => res.project)
              uiApi().select([`c:${res.component.id}`])
            } else uiApi().showNotice(res.message)
          }}
        >
          <Plus size={14} /> Place unit {unitLetters(missing[0])}
        </Button>
      )}
      {styles > 1 && (
        <Field label="Body style">
          <Select
            aria-label="Body style"
            value={String(c.bodyStyle ?? 1)}
            options={Array.from({ length: styles }, (_, i) => i + 1).map((b) => ({ value: String(b), label: names?.bodyStyleNames?.[b - 1] ?? (b === 1 ? "Normal" : b === 2 ? "Alternate (De Morgan)" : `Style ${b}`) }))}
            onValueChange={(b) => change({ bodyStyle: Number(b) })}
          />
        </Field>
      )}
      {fieldNames.length > 0 && (
        <table className="w-full text-[12.5px]">
          <tbody>
            {fieldNames.map((name) => {
              const f = place(name)
              if (!f) return null
              return (
                <tr key={name} className="border-b border-chrome-2 last:border-0">
                  <td className="py-1 text-ink-2">{name}</td>
                  <td className="py-1">
                    <CommitInput mono value={String(f.x)} onCommit={(v) => Number.isFinite(Number(v)) && put(name, { x: Number(v) })} aria-label={`${name} x`} />
                  </td>
                  <td className="py-1">
                    <CommitInput mono value={String(f.y)} onCommit={(v) => Number.isFinite(Number(v)) && put(name, { y: Number(v) })} aria-label={`${name} y`} />
                  </td>
                  <td className="py-1 text-right">
                    <Tooltip label={f.hidden ? "Show on the sheet" : "Hide on the sheet"}>
                      <button className="rounded p-1 text-ink-3 hover:text-ink" aria-label={f.hidden ? `Show ${name}` : `Hide ${name}`} onClick={() => put(name, { hidden: f.hidden ? undefined : true })}>
                        {f.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </Tooltip>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </Section>
  )
}

function propLabel(key: string) {
  const labels: Record<string, string> = {
    resistance: "Resistance",
    capacitance: "Capacitance",
    inductance: "Inductance",
    voltage: "Voltage",
    frequency: "Frequency",
    color: "Colour",
    mpn: "Part number",
    net: "Net name",
  }
  return labels[key] ?? key.charAt(0).toUpperCase() + key.slice(1)
}
