// A part's own simulation fields: KiCad's `Sim.*` (as an imported schematic or a KiCad library part carries
// them), and a maker's model the user attached (`Sim.Text`, with KiCad's `Sim.Device`, `Sim.Name` and
// `Sim.Pins` saying how to use it). They live in the component's properties, as KiCad keeps them, so the
// project file holds them as it holds any field. Only numbers are read from `Sim.Params`, and the text only
// through `checkModel`.

import { parseValue } from "../lib/values"
import type { ComponentInstance, PartDef, PinDef } from "../model/types"
import { parsePinMap } from "./spiceText"

/** The field a maker's model text is kept in. KiCad keeps a path (`Sim.Library`), which a page can't read: the text itself is ours. */
export const SIM_TEXT = "Sim.Text"
/** A part's own Sim fields from before a maker's model was put on it (JSON), put back when the model comes off. */
export const SIM_ORIGINAL = "Sim.Original"
/** KiCad's `Sim.Device` types a maker's `.model` can be for: the `.model` type each needs, and its terminals in SPICE's order (as `Sim.Pins` names them). */
export const SIM_DEVICES: Record<string, { model: string; terminals: string[] }> = {
  D: { model: "D", terminals: ["A", "K"] },
  NPN: { model: "NPN", terminals: ["C", "B", "E"] },
  PNP: { model: "PNP", terminals: ["C", "B", "E"] },
  NMOS: { model: "NMOS", terminals: ["D", "G", "S"] },
  PMOS: { model: "PMOS", terminals: ["D", "G", "S"] },
  NJFET: { model: "NJF", terminals: ["D", "G", "S"] },
  PJFET: { model: "PJF", terminals: ["D", "G", "S"] },
}
/** The fields this module reads and the attach flow writes. */
export const SIM_FIELDS = ["Sim.Device", "Sim.Type", "Sim.Name", "Sim.Pins", "Sim.Params", "Sim.Library", "Sim.Enable", SIM_TEXT, SIM_ORIGINAL] as const

export interface SimFields {
  device?: string
  type?: string
  name?: string
  pins?: string
  params?: string
  library?: string
  text?: string
  /** `Sim.Enable` is 0 (KiCad's "exclude from simulation" before it was a flag). */
  disabled: boolean
}

/** Simulation fields pick no physical part and mean nothing to another tool without their model: exports leave them out. */
export const isSimField = (key: string) => (SIM_FIELDS as readonly string[]).includes(key)

/** Props an assistant gives, without the few words `shownProps` wrote in a model's place (giving them back is no new model). */
export function withoutShownModel(props: Record<string, string>): Record<string, string> {
  if (!isShownModel(props[SIM_TEXT])) return props
  const { [SIM_TEXT]: _, ...rest } = props
  return rest
}

/** A part's properties as text answers show them: a maker's model is said in a few words, not written out (it can be 64 KB). */
export function shownProps(props: Record<string, string>): Record<string, string> {
  const text = props[SIM_TEXT]
  if (text === undefined) return props
  return { ...props, [SIM_TEXT]: `(a SPICE model, ${text.split(/\r\n|\r|\n/).length} lines)` }
}

/** Whether a value is what `shownProps` writes in a model's place: an assistant echoing it back means no change, not that text. */
export const isShownModel = (value: string | undefined) => !!value && /^\(a SPICE model, \d+ lines\)$/.test(value)

/** A part's simulation fields, the component's own over its part's defaults. */
export function simFields(c: ComponentInstance, part: PartDef): SimFields {
  const get = (k: (typeof SIM_FIELDS)[number]) => {
    const v = c.props[k] ?? part.defaultProps[k]
    return v === undefined || v.trim() === "" ? undefined : v
  }
  const enable = get("Sim.Enable")
  return {
    device: get("Sim.Device")?.trim().toUpperCase(),
    type: get("Sim.Type")?.trim().toUpperCase(),
    name: get("Sim.Name")?.trim(),
    pins: get("Sim.Pins"),
    params: get("Sim.Params"),
    library: get("Sim.Library"),
    text: get(SIM_TEXT),
    disabled: !!enable && /^(0|false|no|n)$/i.test(enable.trim()),
  }
}

/** The most of `Sim.Params` read: KiCad's are a few pairs. A longer one is not read at all. */
const MAX_PARAMS_CHARS = 2048

/** `Sim.Params` as numbers by lower-case name ("dc=5 ampl=1 f=1k" or "r=10k"): a value that isn't a plain number is left out. */
export function simParams(text: string | undefined): Map<string, number> {
  const out = new Map<string, number>()
  if (!text || text.length > MAX_PARAMS_CHARS) return out
  // Word by word, each matched whole: one pattern over the whole text would take time growing with its square.
  for (const word of text.replace(/\s+/g, " ").replace(/ ?= ?/g, "=").split(" ")) {
    const m = /^([A-Za-z]\w*)=("?)([^"]+)\2$/.exec(word)
    if (!m) continue
    const raw = m[3]
    const n = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(raw) ? Number(raw) : raw.startsWith("-") ? -(parseValue(raw.slice(1)) ?? NaN) : parseValue(raw)
    if (n !== null && Number.isFinite(n)) out.set(m[1].toLowerCase(), n)
  }
  return out
}

/** What a pin or a port does, from its name: so a model's IN+ meets a symbol's +, and its VCC the symbol's V+. */
const ROLES: [string, RegExp][] = [
  ["inp", /^(\+|IN\+|\+IN|INP|NONINV|VIN\+|NI|IN_?P)$/],
  ["inn", /^(-|IN-|-IN|INN|INV|VIN-|IN_?N)$/],
  ["out", /^(OUT|OUTPUT|VOUT|VO|Y|Q)$/],
  ["vp", /^(V\+|VCC|VDD|VS\+|\+VS|VPOS|\+V|VCC\+|V\+IN)$/],
  ["vn", /^(V-|VEE|VSS|GND|VS-|-VS|VNEG|-V|VCC-|0V)$/],
  ["in", /^(IN|VIN|VI|INPUT)$/],
  ["en", /^(EN|CE|SHDN|ON|ENABLE)$/],
  ["adj", /^(ADJ|FB|ADJUST)$/],
  ["a", /^(A|ANODE|AN)$/],
  ["k", /^(K|CATHODE|KA|CAT)$/],
  ["c", /^(C|COLLECTOR|COL)$/],
  ["b", /^(B|BASE)$/],
  ["e", /^(E|EMITTER|EM)$/],
  ["d", /^(D|DRAIN)$/],
  ["g", /^(G|GATE)$/],
  ["s", /^(S|SOURCE)$/],
]
/** A pin's or a port's name, upper case, without overbar marks, spaces, slashes or underscores: "GND/ADJ" is "GNDADJ", "~{SHDN}" and "RESET#" "SHDN" and "RESET". */
export const plainPin = (name: string) => name.toUpperCase().replace(/~\{([^}]*)\}/g, "$1").replace(/[\s_~{}/\\#*!]/g, "")
/** What a pin or a model's port does, by its name: inp, inn, out, vp, vn, in, en, adj, a, k, c, b, e, d, g, s. */
export const roleOf = (name: string) => ROLES.find(([, re]) => re.test(plainPin(name)))?.[0]
/** Whether the symbol names a pin: KiCad's unnamed pins (`~`) carry their number as a name. */
export const namedPin = (p: PinDef) => !p.unnamed && p.name !== p.number

/** Each pin's unit, for a part drawn in units (a dual op-amp): what tells which unnamed output goes with which inputs. */
export function pinUnits(part: PartDef): Map<string, number> {
  const out = new Map<string, number>()
  for (let u = 1; u <= (part.units?.count ?? 0); u++) for (const port of part.units!.symbols[`${u}:1`]?.ports ?? []) if (!out.has(port.pin)) out.set(port.pin, u)
  return out
}

/**
 * A first pin map for a model's ports: a port meets the pin of its own name, else the pin whose name does the same thing (IN+ and
 * +, VCC and V+). An op-amp's output that the symbol leaves unnamed meets the one pin left, or, on a part drawn in units, the one
 * in the unit of the inputs it was given. A port nothing matches is left out: the user picks it, nothing is guessed from the order.
 */
export function autoPinMap(pins: PinDef[], ports: string[], units: Map<string, number> = new Map()): Map<string, string> {
  const map = new Map<string, string>()
  const taken = new Set<string>()
  const give = (pin: PinDef, port: string) => {
    map.set(pin.number, port)
    taken.add(pin.number)
  }
  for (const port of ports) {
    const pin = pins.find((p) => !taken.has(p.number) && namedPin(p) && plainPin(p.name) === plainPin(port))
    if (pin) give(pin, port)
  }
  for (const port of ports) {
    if ([...map.values()].includes(port)) continue
    const role = roleOf(port)
    const pin = role && pins.find((p) => !taken.has(p.number) && namedPin(p) && roleOf(p.name) === role)
    if (pin) give(pin, port)
  }
  const left = ports.filter((port) => ![...map.values()].includes(port))
  const inputUnit = units.get([...map].find(([, port]) => roleOf(port) === "inp" || roleOf(port) === "inn")?.[0] ?? "")
  const free = pins.filter((p) => !taken.has(p.number) && !namedPin(p) && (inputUnit === undefined || units.get(p.number) === inputUnit))
  if (left.length === 1 && roleOf(left[0]) === "out" && free.length === 1) give(free[0], left[0])
  return map
}

/** The pin map a part's fields give, else the one its names make. */
export function pinMapOf(fields: SimFields, part: PartDef, ports: string[]): Map<string, string> {
  const given = parsePinMap(fields.pins)
  return given.size ? given : autoPinMap(part.pins, ports, pinUnits(part))
}
