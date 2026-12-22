import { CircleAlert, CircleCheck, CircleDashed, TriangleAlert, X } from "lucide-react"
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react"
import { CHECKS_HEIGHT } from "../store/settings"
import { useUi } from "../store/uiStore"
import { IconButton } from "../ui/controls"
import { ChecksPanel, useCheckCounts, type CheckCounts } from "./ChecksPanel"

/**
 * The checks drawer, docked under the canvas as a workstation's messages panel: the checks' table (`ChecksPanel` dense), as tall as its top
 * edge is dragged, with the errors, the warnings and (on the PCB) the connections left to route counted live in its header. Closed, it is
 * gone, the canvas reaching the status bar (whose counts still say how the checks stand); Design > Rule checks opens it.
 */
export function ChecksDrawer() {
  const open = useUi((s) => s.checksOpen)
  if (!open) return null
  return <OpenDrawer />
}

function OpenDrawer() {
  const saved = useUi((s) => s.settings.checksHeight)
  const pcb = useUi((s) => s.view === "pcb")
  const [drag, setDrag] = useState<number | null>(null)
  const counts = useCheckCounts()
  const height = drag ?? saved
  return (
    <section aria-label="Checks" className="relative flex shrink-0 flex-col border-t border-line bg-surface" style={{ height }}>
      <HeightGrip height={height} onResize={setDrag} />
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line pl-2.5 pr-1.5 text-[12px]">
        <h2 className="mr-1 font-[600] text-ink">Rule checks</h2>
        <Counts counts={counts} pcb={pcb} />
        <span className="flex-1" />
        <IconButton label="Close the checks" hint="Design > Rule checks opens them again" className="!h-6 !w-6" onClick={() => useUi.getState().setChecksOpen(false)}>
          <X size={14} />
        </IconButton>
      </div>
      <aside id="checks-drawer" aria-label="Rule checks" className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <ChecksPanel dense />
      </aside>
    </section>
  )
}

/** The counts after the drawer's name: errors, warnings, and on the PCB the connections left. */
function Counts({ counts, pcb }: { counts: CheckCounts | null; pcb: boolean }) {
  if (!counts) return <span className="px-1.5 text-ink-3">Checking…</span>
  const { errors, warnings, unrouted } = counts
  const cell = "flex h-6 items-center gap-1 px-1.5"
  return (
    <div className="flex items-center gap-0.5 text-ink-2">
      <span className={cell} title="Errors block fabrication">
        {errors ? <CircleAlert size={13} className="text-danger" /> : <CircleCheck size={13} className="text-ok" />}
        <span className="mono">{errors}</span> {errors === 1 ? "error" : "errors"}
      </span>
      <span className={cell}>
        <TriangleAlert size={13} className={warnings ? "text-warn" : "text-ink-3"} />
        <span className="mono">{warnings}</span> {warnings === 1 ? "warning" : "warnings"}
      </span>
      {pcb && unrouted !== null && (
        <span className={cell} title="Connections still to route">
          {unrouted ? <CircleDashed size={13} className="text-warn" /> : <CircleCheck size={13} className="text-ok" />}
          <span className="mono">{unrouted}</span> unrouted
        </span>
      )}
    </div>
  )
}

/**
 * The drawer's top edge: dragged up it grows, down it shrinks; a double-click puts back the first height; focused, the arrow keys move it. The
 * height is kept in this browser's settings once let go.
 */
function HeightGrip({ height, onResize }: { height: number; onResize: (h: number | null) => void }) {
  const drag = useRef<{ y: number; from: number; last: number; max: number } | null>(null)
  // The canvas above keeps some room, however tall the drawer is dragged.
  const maxNow = (el: HTMLElement) => Math.max(CHECKS_HEIGHT.min, Math.min(CHECKS_HEIGHT.max, (el.closest("[data-canvas-column]")?.clientHeight ?? 800) - 160))
  const clamp = (h: number, max: number) => Math.round(Math.min(max, Math.max(CHECKS_HEIGHT.min, h)))
  const done = (h: number) => {
    onResize(null)
    useUi.getState().updateSettings({ checksHeight: h })
  }
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { y: e.clientY, from: height, last: height, max: maxNow(e.currentTarget) }
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const h = clamp(d.from - (e.clientY - d.y), d.max)
    if (h === d.last) return
    d.last = h
    onResize(h)
  }
  const up = () => {
    const d = drag.current
    if (!d) return
    drag.current = null
    done(d.last)
  }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16
    const to = e.key === "ArrowUp" ? height + step : e.key === "ArrowDown" ? height - step : null
    if (to === null) return
    e.preventDefault()
    done(clamp(to, maxNow(e.currentTarget)))
  }
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the checks"
      aria-valuenow={height}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      className="group absolute inset-x-0 -top-[4px] z-20 h-[8px] cursor-row-resize touch-none outline-none"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onLostPointerCapture={up}
      onDoubleClick={() => done(CHECKS_HEIGHT.initial)}
      onKeyDown={key}
    >
      <div className="my-auto h-[2px] w-full translate-y-[3px] bg-select opacity-0 transition-opacity delay-75 group-hover:opacity-100 group-focus-visible:opacity-100 group-active:opacity-100" />
    </div>
  )
}
