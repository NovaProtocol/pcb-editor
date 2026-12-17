import { useEffect, useState } from "react"
import { retuneLast, useTune } from "../editor/pcb/tuneTool"
import type { TuneSettings } from "../model/lengthTuning"
import { Segmented } from "../ui/controls"

// #433: the tune tool's bar. A change draws the pattern the tool made last again with it (one edit each), as KiCad's tuning settings do.

const shell = "pointer-events-auto flex items-center gap-1.5 rounded-[10px] border border-line bg-surface/95 p-1 px-2 shadow-float backdrop-blur"

/** The tune tool's icon: a track with a meander in it, drawn as lucide's icons are. */
export function MeanderIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M2 16h3V8h4v8h4V8h4v8h5" />
    </svg>
  )
}

/** A length in mm, or empty for "worked out" (`placeholder`); taken on Enter or when it loses focus. */
function MmInput({ label, value, placeholder, onCommit }: { label: string; value: number | null; placeholder: string; onCommit: (v: number | null) => void }) {
  const [text, setText] = useState(value === null ? "" : String(value))
  useEffect(() => setText(value === null ? "" : String(value)), [value])
  const commit = () => {
    const t = text.trim().replace(",", ".")
    const n = Number(t)
    const next = t === "" ? null : Number.isFinite(n) && n > 0 ? Number(n.toFixed(4)) : value
    if (next !== value) onCommit(next)
    else setText(value === null ? "" : String(value))
  }
  return (
    <input
      aria-label={label}
      inputMode="decimal"
      value={text}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur()
        e.stopPropagation()
      }}
      className="mono h-7 w-16 rounded-[6px] border border-line bg-surface px-1.5 text-[12px] text-ink outline-none placeholder:text-ink-3 focus:border-select"
    />
  )
}

/** The tune tool's target and the shape of its meanders. */
export function TuneOptions() {
  const s = useTune((x) => x.settings)
  const set = (patch: Partial<TuneSettings>) => {
    useTune.getState().set(patch)
    retuneLast()
  }
  return (
    <div className={shell} role="group" aria-label="Tune length settings">
      <span className="text-[12px] text-ink-2" title="The net's length after tuning. Empty: what its net class asks (Net classes, Length), or the longest of its class when the class matches lengths">
        Target
      </span>
      <MmInput label="Target length in millimetres" value={s.target} placeholder="class" onCommit={(v) => set({ target: v })} />
      <span className="text-[12px] text-ink-3">mm</span>
      <span className="mx-0.5 h-5 w-px bg-line" />
      <span className="text-[12px] text-ink-2" title="How far a bend reaches out from the track at most; lower when there is less room. Empty: four track widths, at least 1 mm">
        Bends
      </span>
      <MmInput label="Largest bend in millimetres" value={s.amplitude} placeholder="auto" onCommit={(v) => set({ amplitude: v })} />
      <span className="text-[12px] text-ink-2" title="From one bend to the next; at least the track's width and its clearance. Empty: three track widths, or more for the clearance">
        Spacing
      </span>
      <MmInput label="Spacing of the bends in millimetres" value={s.spacing} placeholder="auto" onCommit={(v) => set({ spacing: v })} />
      <span className="mx-0.5 h-5 w-px bg-line" />
      <Segmented
        size="sm"
        value={s.corner}
        onChange={(v) => set({ corner: v })}
        options={[
          { value: "chamfer", label: "45°", title: "Corners cut at 45°" },
          { value: "round", label: "Round", title: "Round corners" },
        ]}
      />
      <Segmented
        size="sm"
        value={s.sides}
        onChange={(v) => set({ sides: v })}
        options={[
          { value: "both", label: "Both sides", title: "Bends to both sides of the track (accordion)" },
          { value: "one", label: "One side", title: "Bends to one side only (trombone)" },
        ]}
      />
    </div>
  )
}
