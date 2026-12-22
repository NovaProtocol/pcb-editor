import { CircleAlert, CircleCheck, CloudOff, LoaderCircle, TriangleAlert } from "lucide-react"
import { useMemo, type ReactNode } from "react"
import { PcbGridStatus } from "../editor/pcb/PcbContextMenu"
import { stepActiveLayer } from "../editor/pcb/pcbActions"
import { copperColor } from "../editor/theme"
import { SCH_UNIT_MM } from "../model/drawings"
import type { LengthUnit } from "../model/rules"
import { onBoard } from "../model/partFlags"
import { resolvedComponents } from "../model/ruleAreas"
import { useAt } from "../model/sheets"
import { SCH_GRID } from "../model/symbols"
import { clampLayer, copperLayers, layerLabel } from "../model/stack"
import { useConnectivity } from "../store/analysis"
import { useProjectStore } from "../store/projectStore"
import { useUi, type View } from "../store/uiStore"
import { Tooltip } from "../ui/Tooltip"
import { useCheckCounts } from "./ChecksPanel"
import { selectionSummary } from "./selectionSummary"

/**
 * The status bar, docked at the editor's foot: what a workstation's tells at a glance. On the left the design's counts for the view (parts,
 * nets, tracks, vias, what is left to route; the sheet on the schematic; the board's size in 3D). On the right the cursor, the snap grid, the
 * layer worked on, the units, what is selected, the checks' errors and warnings, and whether the project is saved. The counts and the checks
 * open what they count.
 */

const CELL = "flex h-full shrink-0 items-center gap-1 whitespace-nowrap px-2"
const BUTTON = `${CELL} rounded-none transition-colors hover:bg-chrome-2 hover:text-ink`
const Rule = () => <span aria-hidden className="h-3 w-px shrink-0 bg-line" />

function Fact({ label, value, tone }: { label: string; value: ReactNode; tone?: "warn" }) {
  return (
    <span className={CELL}>
      <span className="text-ink-3">{label}</span>
      <span className={`mono ${tone === "warn" ? "text-warn" : "text-ink-2"}`}>{value}</span>
    </span>
  )
}

/** The pointer's place in the user's units: the only part of the bar that follows the pointer, so a move renders this alone. */
function CursorReadout({ view, units }: { view: View; units: LengthUnit }) {
  const cursor = useUi((s) => s.cursor)
  const toUnits = (mm: number) => (units === "mil" ? (mm / 0.0254).toFixed(0) : mm.toFixed(2))
  // The schematic's own units are half inches (its grid of 0.1 is KiCad's 50 mil): said in the user's units, as the Inspector says them.
  const at = (v: number) => (view === "pcb" ? toUnits(v) : toUnits(v * SCH_UNIT_MM))
  return (
    // Not on a phone: no pointer hovers there.
    <span className={`${CELL} mono w-[150px] justify-end text-ink-2 max-sm:hidden`} aria-label="Cursor position">
      {cursor ? (
        <>
          <span className="text-ink-3">X</span>
          {at(cursor.x)}
          <span className="ml-1.5 text-ink-3">Y</span>
          {at(cursor.y)}
        </>
      ) : (
        <span className="text-ink-3">X – Y –</span>
      )}
    </span>
  )
}

export function StatusBar() {
  const project = useProjectStore((s) => s.project)
  const save = useProjectStore((s) => s.save.state)
  const online = useProjectStore((s) => s.online)
  const viewer = useProjectStore((s) => s.role === "viewer")
  const view = useUi((s) => s.view)
  const sheet = useUi((s) => s.sheet)
  const layer = useUi((s) => s.activeLayer)
  const units = useUi((s) => s.settings.units)
  const selection = useUi((s) => s.selection)
  const conn = useConnectivity()
  const counts = useCheckCounts()
  const nets = useMemo(() => (conn ? conn.nets.filter((n) => n.pins.length > 0).length : 0), [conn])
  // As the Overview counts them: the parts on the board, not the power ports and flags.
  const parts = useMemo(() => (project ? resolvedComponents(project).filter(onBoard).length : 0), [project])
  const summary = useMemo(() => selectionSummary(project, selection), [project, selection])
  if (!project) return null

  const pcb = view === "pcb"
  const sch = view === "schematic"
  const active = clampLayer(project.board, layer)
  const toUnits = (mm: number) => (units === "mil" ? (mm / 0.0254).toFixed(0) : mm.toFixed(2))
  const selected = summary ? `${summary} selected` : "Nothing selected"
  const sheetName = (() => {
    try {
      return useAt(project, sheet).name
    } catch {
      return "Main"
    }
  })()
  const openChecks = () => useUi.getState().openPanel("checks")

  return (
    <footer aria-label="Status bar" className="flex h-6 shrink-0 items-stretch overflow-hidden border-t border-line bg-chrome text-[11.5px] text-ink-2">
      <div className="flex min-w-0 items-center overflow-hidden">
        {sch && <Fact label="Sheet" value={sheetName} />}
        {view !== "3d" && (
          <>
            <Fact label="Parts" value={parts} />
            <Fact label="Nets" value={nets} />
          </>
        )}
        {pcb && (
          <>
            <Fact label="Tracks" value={project.traces.length} />
            <Fact label="Vias" value={project.vias.length} />
            {counts?.unrouted !== null && counts?.unrouted !== undefined && <Fact label="Unrouted" value={counts.unrouted} tone={counts.unrouted ? "warn" : undefined} />}
          </>
        )}
        {view === "3d" && (
          <>
            <Fact label="Board" value={`${toUnits(project.board.width)} × ${toUnits(project.board.height)} ${units}`} />
            <Fact label="Layers" value={copperLayers(project.board).length} />
            <Fact label="Thickness" value={`${project.board.thickness} mm`} />
          </>
        )}
      </div>
      <span className="min-w-4 flex-1" />
      <div className="flex shrink-0 items-center">
        {view !== "3d" && <CursorReadout view={view} units={units} />}
        {pcb && (
          <>
            <Rule />
            <PcbGridStatus className={BUTTON} />
            <Rule />
            <Tooltip label="Layer worked on" hint="Click for the next copper layer" shortcut="L">
              <button type="button" className={BUTTON} onClick={() => stepActiveLayer(1)}>
                <span className="h-2 w-2 rounded-full" style={{ background: copperColor(active) }} aria-hidden />
                {layerLabel(project.board, active)}
              </button>
            </Tooltip>
          </>
        )}
        {sch && (
          <>
            <Rule />
            <span className={CELL}>
              Grid <span className="mono">{units === "mil" ? `${Math.round((SCH_GRID * SCH_UNIT_MM) / 0.0254)} mil` : `${(SCH_GRID * SCH_UNIT_MM).toFixed(2)} mm`}</span>
            </span>
          </>
        )}
        {view !== "3d" && (
          <>
            <Rule />
            <Tooltip label="Units" hint={units === "mm" ? "Click for mils" : "Click for millimetres"}>
              <button type="button" className={BUTTON} onClick={() => useUi.getState().updateSettings({ units: units === "mm" ? "mil" : "mm" })}>
                {units}
              </button>
            </Tooltip>
            <span className="contents max-sm:hidden">
              <Rule />
              <span className={`${CELL} max-w-[180px]`}>
                <span className="truncate">{selected}</span>
              </span>
            </span>
          </>
        )}
        <Rule />
        {counts ? (
          <Tooltip label="Rule checks" hint={counts.board ? "Open the checks" : "Open the PCB once to count its checks too"}>
            <button type="button" className={BUTTON} onClick={openChecks} aria-label={`${counts.errors} errors, ${counts.warnings} warnings: open the checks`}>
              {counts.errors ? <CircleAlert size={12} className="text-danger" /> : <CircleCheck size={12} className="text-ok" />}
              <span className="mono">{counts.errors}</span>
              <TriangleAlert size={12} className={`ml-1 ${counts.warnings ? "text-warn" : "text-ink-3"}`} />
              <span className="mono">{counts.warnings}</span>
            </button>
          </Tooltip>
        ) : (
          <span className={`${CELL} text-ink-3`}>Checking…</span>
        )}
        <Rule />
        <span className={`${CELL} pr-2.5`} aria-live="polite">
          {viewer ? (
            // Nothing here saves; the top bar's pill says why ("View only").
            "Read only"
          ) : !online ? (
            <>
              <CloudOff size={12} className="text-warn" />
              Offline
            </>
          ) : save === "saving" ? (
            <>
              <LoaderCircle size={12} className="animate-spin" />
              Saving
            </>
          ) : save === "saved" ? (
            "Saved"
          ) : (
            <span className="text-danger">Not saved</span>
          )}
        </span>
      </div>
    </footer>
  )
}
