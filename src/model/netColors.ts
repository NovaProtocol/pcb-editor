import { classIndex } from "./netClasses"
import type { DesignRules, NetClass } from "./types"

// Net colours and the ratsnest of each net (#434). A net, or a net class, may have a colour: the board draws the net's copper (tracks, vias,
// pads, pours) and its ratsnest in it, in place of the layer's colour. A net's own colour wins over its class's, and its class's over the
// layer's. A net's ratsnest may be hidden, by the net or by its class. Both are saved with the project, by name as KiCad keeps them: in the
// rules beside the nets' own widths (`DesignRules.netColors`, KiCad's `net_colors`; `DesignRules.hiddenRatsnest`) and on the classes
// (`NetClass.color`, KiCad's `pcb_color`; `NetClass.hideRatsnest`). A board with none of them is drawn as it always was.

/** The colours offered for a net, each readable on the board's black and apart from the others. */
export const NET_COLORS: readonly { name: string; hex: string }[] = [
  { name: "Yellow", hex: "#ffd43b" },
  { name: "Orange", hex: "#ff922b" },
  { name: "Red", hex: "#ff6b6b" },
  { name: "Pink", hex: "#f783ac" },
  { name: "Purple", hex: "#b197fc" },
  { name: "Blue", hex: "#4dabf7" },
  { name: "Cyan", hex: "#3bc9db" },
  { name: "Green", hex: "#51cf66" },
  { name: "Lime", hex: "#c0eb75" },
  { name: "White", hex: "#f1f3f5" },
]

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i

/** A colour as the project keeps it (`#rrggbb`, lowercase) from `#rgb`, `#rrggbb` (with or without the hash) or a name of `NET_COLORS`; null for anything else. */
export function parseNetColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const s = raw.trim()
  const named = NET_COLORS.find((c) => c.name.toLowerCase() === s.toLowerCase())
  if (named) return named.hex
  const m = HEX.exec(s)
  if (!m) return null
  return `#${(m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1]).toLowerCase()}`
}

/** The name of an offered colour, or the colour itself in capitals. */
export const netColorName = (hex: string): string => NET_COLORS.find((c) => c.hex === hex.toLowerCase())?.name ?? hex.toUpperCase()

export interface NetLooks {
  /** The colour a net's copper and ratsnest are drawn in, by the net's name: its own, else its class's; null: its layer's. */
  colorOf(net: string | null | undefined): string | null
  /** Whether the board draws the net's ratsnest: neither the net nor its class hides it. */
  ratsnestShown(net: string | null | undefined): boolean
  /** Whether any net or class has a colour or a hidden ratsnest: with none, every net is drawn as it always was. */
  any: boolean
}

const PLAIN: NetLooks = { colorOf: () => null, ratsnestShown: () => true, any: false }
const looksMemo = new WeakMap<DesignRules, NetLooks>()

/** The looks of a set of rules, made once for each rules object. */
export function netLooks(rules: DesignRules): NetLooks {
  let looks = looksMemo.get(rules)
  if (looks) return looks
  const own = rules.netColors ?? {}
  const hidden = new Set(rules.hiddenRatsnest ?? [])
  const classLooks = !!rules.netClasses?.some((c) => c.color || c.hideRatsnest)
  if (!Object.keys(own).length && !hidden.size && !classLooks) looks = PLAIN
  else {
    const index = classLooks ? classIndex(rules) : null
    looks = {
      colorOf: (net) => (net ? (own[net] ?? index?.classOf(net)?.color ?? null) : null),
      ratsnestShown: (net) => !net || (!hidden.has(net) && !index?.classOf(net)?.hideRatsnest),
      any: true,
    }
  }
  looksMemo.set(rules, looks)
  return looks
}

/** What the board draws for each net, by the net's id: the colour of those that have one and the ids of those whose ratsnest is hidden. */
export interface NetLooksById {
  color: ReadonlyMap<string, string>
  hidden: ReadonlySet<string>
}

const NONE_BY_ID: NetLooksById = { color: new Map(), hidden: new Set() }

/** The looks of the nets by id (as the board's analysis names them), from their names: once for each change of the rules or the nets. */
export function netLooksById(rules: DesignRules, nets: readonly { id: string; name: string }[]): NetLooksById {
  const looks = netLooks(rules)
  if (!looks.any) return NONE_BY_ID
  const color = new Map<string, string>()
  const hidden = new Set<string>()
  for (const n of nets) {
    const c = looks.colorOf(n.name)
    if (c) color.set(n.id, c)
    if (!looks.ratsnestShown(n.name)) hidden.add(n.id)
  }
  return { color, hidden }
}

/** The ratsnest lines the board draws: all of them but those of the nets whose ratsnest is hidden (the very same list when none is). */
export function shownRatsnest<T extends { netId: string }>(lines: readonly T[], looks: NetLooksById): readonly T[] {
  return looks.hidden.size ? lines.filter((l) => !looks.hidden.has(l.netId)) : lines
}

/** Where a net's colour comes from, for the settings to say: its own, or its class's (by the class's name); null when it has none. */
export function netColorSource(rules: DesignRules, net: string): { color: string; from: "net" } | { color: string; from: "class"; className: string } | null {
  const own = rules.netColors?.[net]
  if (own) return { color: own, from: "net" }
  const cls = rules.netClasses?.length ? classIndex(rules).classOf(net) : null
  return cls?.color ? { color: cls.color, from: "class", className: cls.name } : null
}

/** Why a net's ratsnest is hidden: by the net itself, or by its class (by name); null when it is drawn. */
export function ratsnestHiddenBy(rules: DesignRules, net: string): { by: "net" } | { by: "class"; className: string } | null {
  if (rules.hiddenRatsnest?.includes(net)) return { by: "net" }
  const cls = rules.netClasses?.length ? classIndex(rules).classOf(net) : null
  return cls?.hideRatsnest ? { by: "class", className: cls.name } : null
}

// ---------- Editing ----------

const withNetColors = (rules: DesignRules, colors: Record<string, string>): DesignRules => {
  const { netColors: _old, ...rest } = rules
  return Object.keys(colors).length ? { ...rest, netColors: colors } : rest
}

const withHidden = (rules: DesignRules, names: Iterable<string>): DesignRules => {
  const list = [...new Set(names)].sort()
  const { hiddenRatsnest: _old, ...rest } = rules
  return list.length ? { ...rest, hiddenRatsnest: list } : rest
}

/** Give a net its own colour (null: none, so it takes its class's or its layer's). A colour that is not one (`parseNetColor`) changes nothing. */
export function setNetColor(rules: DesignRules, net: string, color: string | null): DesignRules {
  const hex = color === null ? null : parseNetColor(color)
  if (!net || (color !== null && !hex)) return rules
  if ((rules.netColors?.[net] ?? null) === hex) return rules
  const { [net]: _gone, ...rest } = rules.netColors ?? {}
  return withNetColors(rules, hex ? { ...rest, [net]: hex } : rest)
}

/** Edit one class, by name: a class made only by a directive label (`implicit`) is the project's own once it is changed by hand. */
function editClass(rules: DesignRules, name: string, edit: (c: NetClass) => NetClass): DesignRules {
  const classes = rules.netClasses ?? []
  if (!classes.some((c) => c.name === name)) return rules
  return {
    ...rules,
    netClasses: classes.map((c) => {
      if (c.name !== name) return c
      const { implicit: _made, ...own } = c
      return edit(own)
    }),
  }
}

/** Give a class a colour (null: none). A colour that is not one, or a class the rules do not have, changes nothing. */
export function setClassColor(rules: DesignRules, name: string, color: string | null): DesignRules {
  const hex = color === null ? null : parseNetColor(color)
  if (color !== null && !hex) return rules
  if ((rules.netClasses?.find((c) => c.name === name)?.color ?? null) === hex) return rules
  return editClass(rules, name, (c) => {
    const { color: _old, ...rest } = c
    return hex ? { ...rest, color: hex } : rest
  })
}

/** Show or hide one net's ratsnest. A net its class hides stays hidden until the class shows it. */
export function setNetRatsnest(rules: DesignRules, net: string, shown: boolean): DesignRules {
  const list = rules.hiddenRatsnest ?? []
  if (!net || list.includes(net) !== shown) return rules
  return withHidden(rules, shown ? list.filter((n) => n !== net) : [...list, net])
}

/** Show or hide the ratsnest of a class's nets. */
export function setClassRatsnest(rules: DesignRules, name: string, shown: boolean): DesignRules {
  const cls = rules.netClasses?.find((c) => c.name === name)
  if (!cls || !cls.hideRatsnest === shown) return rules
  return editClass(rules, name, (c) => {
    const { hideRatsnest: _old, ...rest } = c
    return shown ? rest : { ...rest, hideRatsnest: true }
  })
}

/** Show the ratsnest of every net and class again. */
export function showAllRatsnest(rules: DesignRules): DesignRules {
  if (!rules.hiddenRatsnest?.length && !rules.netClasses?.some((c) => c.hideRatsnest)) return rules
  const out = withHidden(rules, [])
  return out.netClasses?.some((c) => c.hideRatsnest)
    ? {
        ...out,
        netClasses: out.netClasses.map((c) => {
          if (!c.hideRatsnest) return c
          const { hideRatsnest: _old, ...rest } = c
          return rest
        }),
      }
    : out
}

/** Follow nets that were renamed: a colour and a hidden ratsnest go with the net to its new name. Nothing of them renamed: the very same object. */
export function renameNetLooks(rules: DesignRules, renamed: Record<string, string>): DesignRules {
  const moved = (n: string) => renamed[n] !== undefined && renamed[n] !== n
  let next = rules
  const colors = rules.netColors
  if (colors && Object.keys(colors).some(moved)) next = withNetColors(next, Object.fromEntries(Object.entries(colors).map(([k, v]) => [renamed[k] ?? k, v])))
  const hidden = rules.hiddenRatsnest
  if (hidden?.some(moved)) next = withHidden(next, hidden.map((n) => renamed[n] ?? n))
  return next
}

// ---------- Reading a file ----------

/** The net colours and hidden ratsnest of a stored project's rules, each valid or gone (an absent one is none). Works on a copy `normalizeRules` made. */
export function normalizeNetLooks(rules: DesignRules) {
  const raw = rules.netColors as unknown
  const colors: Record<string, string> = {}
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [net, c] of Object.entries(raw)) {
      const hex = parseNetColor(c)
      if (net && hex) colors[net] = hex
    }
  }
  if (Object.keys(colors).length) rules.netColors = colors
  else delete rules.netColors
  const hidden = Array.isArray(rules.hiddenRatsnest) ? [...new Set(rules.hiddenRatsnest.filter((n): n is string => typeof n === "string" && n !== ""))].sort() : []
  if (hidden.length) rules.hiddenRatsnest = hidden
  else delete rules.hiddenRatsnest
}
