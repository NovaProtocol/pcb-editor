import { Pipette } from "lucide-react"
import { useEffect, useRef } from "react"
import { NET_COLORS, netColorName, netColorSource, parseNetColor, ratsnestHiddenBy, setClassColor, setClassRatsnest, setNetColor, setNetRatsnest } from "../model/netColors"
import type { DesignRules, NetClass, Project } from "../model/types"
import { projectApi } from "../store/projectStore"
import { Group, Switch } from "../ui/form"

// #434: a net's or a net class's colour on the board and whether the board draws its ratsnest, as the Nets page, the Net classes section and
// the Inspector of a selected track, via, pad or zone set them (`model/netColors.ts`).

const commitRules = (fn: (r: DesignRules) => DesignRules) =>
  projectApi().commit((p) => {
    const rules = fn(p.rules)
    return rules === p.rules ? p : { ...p, rules, updatedAt: Date.now() }
  })

/**
 * The colours a net or a class can have, as swatches: none, the offered ones, and any other from the system picker (its last swatch). `inherited`
 * is the colour the net has without one of its own (its class's), which None shows.
 */
export function NetColorSwatches({ label, value, inherited, onPick }: { label: string; value: string | null; inherited?: string | null; onPick: (hex: string | null) => void }) {
  const ring = (on: boolean) => (on ? "ring-2 ring-select ring-offset-1 ring-offset-surface" : "hover:scale-110")
  const custom = value !== null && !NET_COLORS.some((c) => c.hex === value)
  const picker = useRef<HTMLInputElement>(null)
  const latest = useRef(onPick)
  latest.current = onPick
  useEffect(() => {
    const el = picker.current
    if (!el) return
    // React's onChange is the input event, which fires on every move of the picker; "change" fires once it closes.
    const done = () => {
      const hex = parseNetColor(el.value)
      if (hex) latest.current(hex)
    }
    el.addEventListener("change", done)
    return () => el.removeEventListener("change", done)
  }, [])
  return (
    <Group label={label}>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-label={`${label}: none`}
          aria-pressed={value === null}
          title={inherited ? `None of its own: its class's ${netColorName(inherited)}` : "None: the layer's colour"}
          onClick={() => onPick(null)}
          className={`relative h-5 w-5 overflow-hidden rounded-full border border-line bg-surface transition-transform ${ring(value === null)}`}
        >
          {inherited ? <span className="absolute inset-[5px] rounded-full" style={{ background: inherited }} /> : <span className="absolute left-1/2 top-[-2px] h-[24px] w-px -translate-x-1/2 rotate-45 bg-danger" />}
        </button>
        {NET_COLORS.map((c) => (
          <button
            key={c.hex}
            type="button"
            aria-label={`${label}: ${c.name}`}
            aria-pressed={value === c.hex}
            title={c.name}
            onClick={() => onPick(c.hex)}
            className={`relative h-5 w-5 overflow-hidden rounded-full border border-line transition-transform ${ring(value === c.hex)}`}
          >
            <span className="absolute inset-0" style={{ background: c.hex }} />
          </button>
        ))}
        <label
          title={custom && value ? `Other colour: ${value.toUpperCase()}` : "Another colour"}
          className={`relative flex h-5 w-5 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-line text-ink-2 transition-transform ${ring(custom)}`}
          style={custom && value ? { background: value } : undefined}
        >
          {!custom && <Pipette size={11} />}
          <input ref={picker} type="color" aria-label={`${label}: another colour`} className="absolute inset-0 cursor-pointer opacity-0" defaultValue={value ?? NET_COLORS[0].hex} />
        </label>
      </div>
    </Group>
  )
}

/** One net's colour and ratsnest: for the Inspector of a selected track, via, pad or zone, and the Nets page's highlighted net. */
export function NetLookFields({ project, net }: { project: Project; net: string }) {
  const rules = project.rules
  const source = netColorSource(rules, net)
  const own = source?.from === "net" ? source.color : null
  const inherited = source?.from === "class" ? source.color : null
  const hiddenBy = ratsnestHiddenBy(rules, net)
  const byClass = hiddenBy?.by === "class" ? hiddenBy.className : null
  return (
    <div className="space-y-2">
      <NetColorSwatches label={`Colour of ${net}`} value={own} inherited={inherited} onPick={(hex) => commitRules((r) => setNetColor(r, net, hex))} />
      {source?.from === "class" && <p className="text-[11.5px] text-ink-3">{`${netColorName(source.color)} from its class ${source.className}. A colour here wins over it.`}</p>}
      {byClass ? (
        // Hidden by its class: the class shows it again, for all its nets.
        <div className="flex items-center justify-between gap-3">
          <span className="text-[12.5px] text-ink-2">Ratsnest hidden with its class {byClass}</span>
          <button type="button" className="text-[12px] font-medium text-brand hover:underline" onClick={() => commitRules((r) => setClassRatsnest(r, byClass, true))}>
            Show for {byClass}
          </button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <span className="text-[12.5px] text-ink-2" title="Draw this net's unrouted connections">
            Ratsnest
          </span>
          <Switch label={`Ratsnest of ${net}`} checked={!hiddenBy} onChange={(on) => commitRules((r) => setNetRatsnest(r, net, on))} />
        </div>
      )}
    </div>
  )
}

/** A net class's colour and ratsnest, in its card of the Net classes section. */
export function ClassLookFields({ cls }: { cls: NetClass }) {
  return (
    <div className="space-y-2 pt-1">
      <NetColorSwatches label={`Colour of ${cls.name}`} value={cls.color ?? null} onPick={(hex) => commitRules((r) => setClassColor(r, cls.name, hex))} />
      <div className="flex items-center justify-between gap-3">
        <span className="text-[12.5px] text-ink-2" title="Draw the unrouted connections of the nets in this class">
          Ratsnest
        </span>
        <Switch label={`Ratsnest of ${cls.name}`} checked={!cls.hideRatsnest} onChange={(on) => commitRules((r) => setClassRatsnest(r, cls.name, on))} />
      </div>
    </div>
  )
}
