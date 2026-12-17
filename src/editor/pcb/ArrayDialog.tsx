import { Grid3x3, RotateCcw, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { round } from "../../lib/geometry"
import { ARRAY_LIMIT, boxMiddle, type ArraySpec, type BoardClip } from "../../model/boardCopy"
import { Button, Field, IconButton, Segmented } from "../../ui/controls"
import { CommitInput, LengthInput, Switch } from "../../ui/form"
import { isTyping } from "../../ui/keys"
import { closeArrayDialog, makeArray, useArrayDialog } from "./boardClipboard"
import { pcbGrid } from "./pcbActions"

// The Array dialog (right-click Array…, ⌘K "Array"): the selection repeated on a grid or round a circle, in one undo step. Each copy of a part is a
// new part, on the schematic too (`model/boardCopy.ts`).

const snapUp = (n: number, grid: number) => round(Math.ceil(n / grid - 1e-6) * grid, 4)
/** The farthest apart copies go (mm): a board is never bigger, and a typo of 1e9 would put them past where the view can reach. */
const FAR = 1000
const within = (v: number) => Math.min(FAR, Math.max(-FAR, v))

/** A whole number field, kept between 1 and `max`. */
function CountInput({ value, onCommit, label, max }: { value: number; onCommit: (n: number) => void; label: string; max: number }) {
  return (
    <CommitInput
      ariaLabel={label}
      type="number"
      min={1}
      step={1}
      value={value}
      className="tabular-nums"
      onCommit={(v) => {
        const n = Math.round(Number(v))
        if (Number.isFinite(n)) onCommit(Math.min(max, Math.max(1, n)))
      }}
    />
  )
}

/** The Array dialog, open while `useArrayDialog` holds a selection to repeat. On the page's body: inside the board's view, the view would take its
 * pointer. */
export function ArrayDialog() {
  const clip = useArrayDialog((s) => s.clip)
  return clip ? createPortal(<ArrayForm clip={clip} />, document.body) : null
}

function ArrayForm({ clip }: { clip: BoardClip }) {
  const grid = pcbGrid()
  const w = clip.box.maxX - clip.box.minX
  const h = clip.box.maxY - clip.box.minY
  const [kind, setKind] = useState<ArraySpec["kind"]>("grid")
  const [columns, setColumns] = useState(4)
  const [rows, setRows] = useState(1)
  const [pitchX, setPitchX] = useState(() => snapUp(w + 1, grid))
  const [pitchY, setPitchY] = useState(() => snapUp(h + 1, grid))
  const [count, setCount] = useState(8)
  const [radius, setRadius] = useState(() => snapUp(Math.max(5, w, h) * 1.5, grid))
  // Spread evenly round the whole circle until an angle is typed.
  const [angle, setAngle] = useState<number | null>(null)
  const [turn, setTurn] = useState(true)
  // Enter in a field: the field's value is committed (on its blur), then the copies are made with it.
  const [submit, setSubmit] = useState(0)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Escape closes the dialog from a field too, as the other dialogs do.
        e.preventDefault()
        e.stopPropagation()
        closeArrayDialog()
      } else if (e.key === "Enter" && e.target instanceof HTMLInputElement && ref.current?.contains(e.target)) {
        e.preventDefault()
        e.stopPropagation()
        e.target.blur()
        setSubmit((n) => n + 1)
      } else if (!isTyping(e)) {
        // The board's keys listen on the window: a Delete or a tool picked behind the dialog would be a surprise once it closes.
        e.stopPropagation()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [])

  const step = angle ?? round(360 / count, 4)
  const total = kind === "grid" ? columns * rows : count
  const copies = Math.min(ARRAY_LIMIT, total - 1)
  const mid = boxMiddle(clip.box)
  const spec: ArraySpec =
    kind === "grid"
      ? { kind: "grid", columns, rows, pitch: { x: pitchX, y: pitchY } }
      : // The selection sits at the top of the circle; the copies go round counter-clockwise.
        { kind: "circle", count, centre: { x: mid.x, y: round(mid.y - radius, 4) }, angle: step, turn }

  useEffect(() => {
    if (submit && copies >= 1) makeArray(spec)
    // Only on Enter: `spec` is this render's, with the value Enter committed.
  }, [submit])

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-[14vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeArrayDialog()
      }}
    >
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="array-title"
        className="w-full max-w-[400px] animate-pop-in rounded-[var(--radius-panel)] border border-line bg-surface shadow-dialog outline-none"
      >
        <div className="flex items-center justify-between border-b border-line py-2.5 pl-5 pr-2.5">
          <h2 id="array-title" className="text-[14px] font-[650] text-ink">
            Array
          </h2>
          <IconButton label="Close" shortcut="Esc" onClick={closeArrayDialog}>
            <X size={15} />
          </IconButton>
        </div>
        <div className="flex flex-col gap-4 px-5 py-4">
          <Segmented
            value={kind}
            onChange={setKind}
            options={[
              { value: "grid", label: <span className="inline-flex items-center gap-1.5"><Grid3x3 size={13} />Grid</span> },
              { value: "circle", label: <span className="inline-flex items-center gap-1.5"><RotateCcw size={13} />Circle</span> },
            ]}
          />
          {kind === "grid" ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Columns">
                  <CountInput label="Columns" value={columns} max={ARRAY_LIMIT} onCommit={setColumns} />
                </Field>
                <Field label="Rows">
                  <CountInput label="Rows" value={rows} max={ARRAY_LIMIT} onCommit={setRows} />
                </Field>
                <Field label="Column pitch">
                  <LengthInput ariaLabel="Column pitch" value={pitchX} min={-FAR} onCommit={(v) => v !== null && setPitchX(within(v))} />
                </Field>
                <Field label="Row pitch">
                  <LengthInput ariaLabel="Row pitch" value={pitchY} min={-FAR} onCommit={(v) => v !== null && setPitchY(within(v))} />
                </Field>
              </div>
              <p className="text-[12px] text-ink-3">Columns go right and rows go down from the selection, centre to centre.</p>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Count">
                  <CountInput label="Count" value={count} max={ARRAY_LIMIT + 1} onCommit={setCount} />
                </Field>
                <Field label="Radius">
                  <LengthInput ariaLabel="Radius" value={radius} onCommit={(v) => v !== null && setRadius(within(v))} />
                </Field>
                <Field label="Angle between">
                  <div className="relative">
                    <CommitInput
                      ariaLabel="Angle between"
                      type="number"
                      step={1}
                      value={step}
                      className="pr-7 tabular-nums"
                      onCommit={(v) => {
                        const n = Number(v)
                        if (Number.isFinite(n) && n !== 0) setAngle(n)
                      }}
                    />
                    <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-[11.5px] text-ink-3">°</span>
                  </div>
                </Field>
                <div className="flex items-end gap-2 pb-1.5">
                  <Switch checked={turn} onChange={setTurn} label="Turn each copy" />
                  <span className="text-[12px] text-ink-2">Turn each copy</span>
                </div>
              </div>
              <p className="text-[12px] text-ink-3">The selection sits at the top of the circle; the copies go round anticlockwise.</p>
            </>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
          <span className="min-w-0 text-[12px] text-ink-3">{copies > 0 ? "Copied parts are new parts on the schematic too" : "Nothing to repeat"}</span>
          <div className="flex shrink-0 gap-2">
            <Button onClick={closeArrayDialog}>Cancel</Button>
            <Button variant="primary" className="whitespace-nowrap" disabled={copies < 1} onClick={() => makeArray(spec)}>
              {copies === 1 ? "Make 1 copy" : `Make ${copies} copies`}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
