import { Fence, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { getConnectivity } from "../model/connectivityCache"
import { layerLabel } from "../model/stack"
import type { Project } from "../model/types"
import { fenceDefaults, fencesInTheWay, planViaFence, skippedSentence, type FenceAlong, type FenceSettings, type FenceSides } from "../model/viaFence"
import { getLiveAnalysis, useFillTick } from "../store/analysis"
import { closeFenceDialog, setFencePreview, useFenceUi } from "../store/fenceUi"
import { useProjectStore } from "../store/projectStore"
import { uiApi, useUi } from "../store/uiStore"
import { AT_RIGHT } from "../ui/canvasInset"
import { Button, IconButton, Segmented } from "../ui/controls"
import { LengthInput, RuleRow, switchRow } from "../ui/form"
import { isTyping } from "../ui/keys"
import { Select } from "../ui/select"
import { zoneWords } from "./cutoutActions"
import { fenceIds, placeViaFence } from "./fenceActions"

// The via fence dialog (#437): a card at the canvas's corner rather than a modal, so the vias it would place show on the board as its fields change.

const SIDES: { value: FenceSides; label: string; title: string }[] = [
  { value: "both", label: "Both", title: "A row on each side" },
  { value: "left", label: "Left", title: "The left of the trace, as it was drawn" },
  { value: "right", label: "Right", title: "The right of the trace, as it was drawn" },
]

/** What a fence runs along, in words. */
function alongWords(project: Project, along: FenceAlong): string {
  if (along.kind === "traces") return along.ids.length === 1 ? "Along the selected trace" : `Along ${along.ids.length} traces`
  if (along.kind === "edge") return "Along the board's edge"
  if (along.kind === "outline") return along.pieces.length === 1 ? "Along the selected edge" : `Along ${along.pieces.length} pieces of the edge`
  const z = project.zones.find((x) => x.id === along.zone)
  return z ? `Round a cutout of ${zoneWords(project, z)}` : "Round a cutout"
}

export function ViaFenceDialog() {
  const along = useFenceUi((s) => s.along)
  const project = useProjectStore((s) => s.project)
  if (!along || !project) return null
  return <FenceCard key={JSON.stringify(along)} along={along} project={project} />
}

function FenceCard({ along, project }: { along: FenceAlong; project: Project }) {
  const [s, setS] = useState<FenceSettings>(() => fenceDefaults(project, along, getLiveAnalysis(project)))
  const set = (patch: Partial<FenceSettings>) => setS((x) => ({ ...x, ...patch }))
  const [replace, setReplace] = useState(true)
  // Planned again when the pours are filled again too: the vias go only where the net's pour is.
  const tick = useFillTick((x) => x.tick)
  const { plan, inWay } = useMemo(() => {
    const analysis = getLiveAnalysis(project)
    // A fence laid again where one is (another pitch or gap): the fences its vias would land on, found with every fence out of the way.
    const all = fenceIds(project)
    const inWay = all.size ? fencesInTheWay(project, planViaFence(project, analysis, along, s, all).vias) : new Set<string>()
    return { plan: planViaFence(project, analysis, along, s, replace && inWay.size ? inWay : undefined), inWay }
  }, [project, along, s, replace, tick])
  const gone = useMemo(() => (replace && inWay.size ? project.vias.filter((v) => v.fence && inWay.has(v.fence)) : []), [project, inWay, replace])
  const inWayVias = inWay.size ? project.vias.filter((v) => v.fence && inWay.has(v.fence)).length : 0

  useEffect(
    () => setFencePreview({ at: plan.vias.map((v) => ({ x: v.x, y: v.y })), skipped: plan.skipped.map((k) => k.at), diameter: s.diameter, gone: gone.map((v) => ({ x: v.x, y: v.y, diameter: v.diameter })) }),
    [plan, s.diameter, gone],
  )
  useEffect(() => () => setFencePreview(null), [])
  // The fence is drawn on the board: away from it, the dialog goes.
  const view = useUi((x) => x.view)
  useEffect(() => {
    if (view !== "pcb") closeFenceDialog()
  }, [view])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        closeFenceDialog()
      } else if (e.key === "Enter" && !isTyping(e) && plan.vias.length) {
        e.preventDefault()
        e.stopPropagation()
        place()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  })

  const nets = useMemo(() => {
    const poured = new Set(project.zones.filter((z) => !z.keepout && z.net).map((z) => z.net))
    const names = getConnectivity(project)
      .nets.filter((n) => n.pins.length > 0)
      .map((n) => n.name)
    const list = [...new Set([...names.filter((n) => poured.has(n)), ...names.filter((n) => !poured.has(n)).sort()])]
    if (s.net && !list.includes(s.net)) list.unshift(s.net)
    return list.map((n) => ({ value: n, label: poured.has(n) ? n : `${n} (no pour)` }))
  }, [project, s.net])

  const fillLayers = [...new Set(getLiveAnalysis(project).zoneFills.filter((f) => f.netName === s.net && f.polygons.length).map((f) => f.layer))]
  const left = skippedSentence(plan.skipped)
  const place = () => {
    const said = placeViaFence(along, s, replace && inWay.size ? inWay : undefined)
    if (said) uiApi().showNotice(said, "info")
    closeFenceDialog()
  }

  return (
    <div
      role="dialog"
      aria-labelledby="via-fence-title"
      data-via-fence-dialog
      className={`absolute ${AT_RIGHT} top-3 z-20 w-[300px] animate-pop-in rounded-[var(--radius-panel)] border border-line bg-surface shadow-dialog`}
    >
      <div className="flex items-center justify-between border-b border-line py-2 pl-4 pr-2">
        <div className="flex items-center gap-2">
          <Fence size={14} className="text-ink-3" />
          <h2 id="via-fence-title" className="text-[13.5px] font-[650] text-ink">
            Via fence
          </h2>
        </div>
        <IconButton label="Close" onClick={closeFenceDialog}>
          <X size={14} />
        </IconButton>
      </div>
      <div className="space-y-1 px-4 py-3">
        <p className="pb-1 text-[12px] text-ink-3">{alongWords(project, along)}</p>
        <RuleRow label="Net" hint="The net the vias join: they must land in a pour of it on some layer">
          <Select value={s.net} onValueChange={(net) => set({ net })} options={nets} fit mono aria-label="Net" />
        </RuleRow>
        <RuleRow label="Pitch" hint="Centre to centre along the row">
          <LengthInput value={s.pitch} min={0.1} onCommit={(v) => v && set({ pitch: v })} ariaLabel="Pitch" />
        </RuleRow>
        <RuleRow label={along.kind === "traces" ? "Gap from trace" : "Gap from edge"} hint={along.kind === "traces" ? "From the trace's copper to the via's" : "From the edge to the via's copper"}>
          <LengthInput value={s.gap} onCommit={(v) => v !== null && set({ gap: v })} ariaLabel="Gap" />
        </RuleRow>
        <RuleRow label="Via diameter" hint="The via's copper; the net's class gives the size it starts with">
          <LengthInput value={s.diameter} min={0.1} onCommit={(v) => v && set({ diameter: v })} ariaLabel="Via diameter" />
        </RuleRow>
        <RuleRow label="Drill">
          <LengthInput value={s.drill} min={0.05} onCommit={(v) => v && set({ drill: v })} ariaLabel="Drill" />
        </RuleRow>
        {along.kind === "traces" && (
          <div className="flex min-h-8 items-center justify-between gap-3">
            <span className="text-[12.5px] text-ink-2">Sides</span>
            <Segmented size="sm" value={s.sides} options={SIDES} onChange={(sides) => set({ sides })} />
          </div>
        )}
        {inWayVias > 0 && (
          <div className="min-h-8 pt-1">
            {switchRow(`Replace the fence here (${inWayVias} vias)`, "Its vias are where these would go: placing takes them out, in the same undo step", replace, setReplace)}
          </div>
        )}
        <div className="pt-2 text-[12px] leading-snug" role="status" data-fence-count={plan.vias.length}>
          <p className="text-ink">{plan.vias.length ? `Places ${plan.vias.length} via${plan.vias.length === 1 ? "" : "s"}` : "No via fits here"}</p>
          {left && <p className="text-ink-3">Left out: {left}</p>}
          {!fillLayers.length && <p className="text-ink-3">{s.net} has no pour: pour it first, the vias go only where it is.</p>}
          {fillLayers.length === 1 && plan.vias.length > 0 && <p className="text-ink-3">{s.net} is poured on {layerLabel(project.board, fillLayers[0])} only: Checks will say each via is connected on one layer.</p>}
          {s.drill >= s.diameter && <p className="text-danger">The drill must be smaller than the via.</p>}
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-3 py-2">
        <Button variant="ghost" onClick={closeFenceDialog}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!plan.vias.length} onClick={place} data-place-fence>
          Place {plan.vias.length || ""} vias
        </Button>
      </div>
    </div>
  )
}
