// The schematic as a SPICE netlist for ngspice (`sim/engine.ts`). Pure: it reads the project and
// writes text. Nets become our own node names (`n1`, `n2`...) and every value is a number this module
// read, so a net named `.control` or a value with a line break in it can't run an ngspice command. The
// one text of the user's that gets in is a maker's model on a part (`Sim.Text`), and only the lines
// `checkModel` (`spiceText.ts`) rebuilt from it after reading each one.

import { parseFarads, parseValue } from "../lib/values"
import { getConnectivity } from "../model/connectivityCache"
import { pinKey } from "../model/connectivity"
import { groundNetIds } from "../model/decoupling"
import { GROUND_NAME } from "../model/netNames"
import { findPart } from "../model/library"
import { resolvedComponents } from "../model/ruleAreas"
import type { ComponentInstance, PartDef, Project } from "../model/types"
import { pinMapOf, roleOf, SIM_DEVICES, simFields, simParams, type SimFields } from "./attached"
import { CHIP_LIBRARY, chipPlan, LATCH_NODE, libIdOf, type ChipModel, type ChipPlan } from "./chips"
import { si } from "./format"
import { checkModel, MAX_ELEMENTS, MAX_EXPANDED_CHARS, type CheckedModel } from "./spiceText"

/** What drives a net, against ground. Volts and seconds; `freq` in hertz. */
export type Waveform =
  | { kind: "dc"; volts: number }
  | { kind: "step"; from: number; to: number; at: number }
  | { kind: "square"; low: number; high: number; freq: number }
  | { kind: "sine"; offset: number; amplitude: number; freq: number }

/** A source the user (or Sakura) set on a net: it replaces the supply the net's name gives, or drives a net that had none. */
export interface SourceSetting {
  /** The net's name, as the schematic shows it. */
  net: string
  wave: Waveform
}

export type Analysis =
  | { kind: "op" }
  /** `step` is how far apart the points are; absent, a thousandth of `stop`. */
  | { kind: "tran"; stop: number; step?: number }
  /** A sweep from `from` to `to` hertz of a 1 V signal on the `input` net's source. */
  | { kind: "ac"; from: number; to: number; input: string }

export interface SimRequest {
  analysis: Analysis
  sources?: SourceSetting[]
}

/** A supply the simulation drives a net with, and why that voltage. */
export interface SupplyRow {
  net: string
  wave: Waveform
  /** `name`: read from the net's name (5V, 3V3). `assumed`: a usual value for a name with none in it (VCC). `set`: the user's or Sakura's. */
  from: "name" | "assumed" | "set"
}

/** A part the simulation leaves out, and why, in a few words. */
export interface Skipped {
  ref: string
  why: string
}

export interface Netlist {
  /** The netlist, or "" when there is nothing to simulate (see `problems`). */
  text: string
  /** Each simulated net's node in the netlist, by the net's name. */
  nodes: Map<string, string>
  /** The current through each part with one, by reference: the vector to read and its sign (+1: into the part's first pin). */
  currents: Map<string, { vector: string; sign: 1 | -1 } | { volts: [string, string]; ohms: number }>
  /** The current each supply gives, by net name: the vector to read. */
  supplies: SupplyRow[]
  supplyCurrents: Map<string, string>
  skipped: Skipped[]
  /** Why nothing can run, in plain words. Empty when it can. */
  problems: string[]
  /** What the run assumed or changed, in plain words (a step made coarser to keep the run small). */
  notes: string[]
  /** Parts simulated with their maker's model: the first suspects when ngspice stops. */
  makers: string[]
}

/** Each chip model's supply and ground ports: a chip with one of them unwired isn't simulated. */
const SUPPLY_PORTS: Partial<Record<ChipModel, number[]>> = { cb_opamp: [3, 4], cb_cmp: [3, 4], cb_555: [0, 7], cb_ldo: [2], cb_nldo: [2], cb_431: [2] }

/** The most different makers' model texts one netlist reads. */
const MAX_MAKER_TEXTS = 32

/** The most points a transient run keeps; a finer step is made coarser and said. */
export const MAX_POINTS = 10_000
/** Points per decade of an AC sweep. */
export const AC_POINTS_PER_DECADE = 20

/**
 * Typical voltages for supplies whose names don't say one, as the usual parts on them run (reported as assumed). VEE is an
 * analog board's negative rail (a 79xx's, an op-amp's V-): taken as +5 V before, it turned negative references round.
 */
const ASSUMED: Record<string, number> = { VEE: -12, VCC: 5, AVCC: 5, VDD: 3.3, AVDD: 3.3, DVDD: 3.3, VDDA: 3.3, VDDIO: 3.3, VCCIO: 3.3, VBUS: 5, VBAT: 3.7, VBATT: 3.7, VIN: 12, VRAW: 12, VSYS: 5 }
const DEFAULT_ASSUMED = 5

/** A net's own name, without the sheet path a local net carries ("/Power/3V3" is "3V3"). */
const ownName = (name: string) => name.slice(name.lastIndexOf("/") + 1)

/** Words that make a name with a voltage in it a signal about that supply, not the supply: 12V_SENSE, 3V3_EN, PG_3V3. */
const SIGNAL_WORD = /^(?:SENSE|SNS|ISENSE|VSENSE|EN|ENABLE|PG|PGOOD|POK|DIV|PWM|FB|MON|ADC|DET|DETECT|OK|FLT|FAULT|CTRL|ON|OFF|LED|SW)$/i

/**
 * A supply's voltage from its name: 5V, +5V, 3V3, 3.3V, +12V, -12V, 1V8, 5V_USB, MCU_3V3, +3.3VA, +3V3A. Null when the name
 * has none, and for a signal named after a supply (12V_SENSE, 3V3_EN, PG_3V3).
 */
export function voltsOfName(name: string): number | null {
  const bare = ownName(name)
  const m = /(?:^|_)([+-]?)(\d+)(?:\.(\d+))?V(\d+)?(?:[A-Z]*)(?:$|_)/i.exec(bare)
  if (!m || (m[3] && m[4]) || bare.split(/[_-]/).some((w) => SIGNAL_WORD.test(w))) return null
  const v = Number(`${m[2]}.${m[3] ?? m[4] ?? 0}`)
  return m[1] === "-" ? -v : v
}

/** Whether a net reads as a supply: given its name by a power symbol, or named for a voltage or a usual supply. */
const isSupplyNet = (name: string, power: boolean) =>
  power || voltsOfName(name) !== null || /^(?:[AD]?V(?:CC|DD)(?:A|IO)?|VEE|VBUS|VBATT?|VIN|VRAW|VSYS)$/i.test(ownName(name))

/** A zener's voltage from the first of its texts that says one: "5.1", "3.3V", "3V3", "BZX84C3V3". Null when none does. */
function zenerVolts(texts: (string | undefined)[]): number | null {
  for (const t of texts) {
    const m = t && (/^(\d+(?:\.\d+)?)$/.exec(t.trim()) ?? /(\d+(?:\.\d+)?)V(\d+)?/i.exec(t))
    if (m) return Number(m[1]) + (m[2] ? Number(`0.${m[2]}`) : 0)
  }
  return null
}

// ---------- part models ----------

type Kind = "R" | "C" | "L" | "POT" | "D" | "SCHOTTKY" | "ZENER" | "LED" | "NPN" | "PNP" | "NMOS" | "PMOS" | "BAT" | "BUTTON" | "SPDT"

const LIBRARY_KINDS: Record<string, Kind> = {
  resistor: "R",
  capacitor: "C",
  capacitor_polarized: "C",
  capacitor_tantalum: "C",
  inductor: "L",
  potentiometer: "POT",
  diode: "D",
  schottky: "SCHOTTKY",
  zener: "ZENER",
  led: "LED",
  npn: "NPN",
  pnp: "PNP",
  nmos: "NMOS",
  pmos: "PMOS",
  battery: "BAT",
  coin_cell_cr2032: "BAT",
  pushbutton: "BUTTON",
  pushbutton_smd: "BUTTON",
  slide_switch: "SPDT",
}

/** KiCad's own symbols (`Device:R`, `Device:LED`...), for a part brought in from a KiCad schematic or the parts index. */
function kicadKind(libId: string): Kind | null {
  const m = /^Device:(.+)$/.exec(libId)
  if (!m) return null
  const name = m[1]
  if (/^R(_Small|_US)?$/.test(name)) return "R"
  // R_POT in KiCad 5, R_Potentiometer since; _US and _Trim alike.
  if (/^R_Pot/i.test(name)) return "POT"
  if (/^C(P|_Polarized)?(\d*_US)?(_Small)?$/.test(name)) return "C"
  if (/^L(_Small)?$/.test(name)) return "L"
  if (/^LED(_Small)?$/.test(name)) return "LED"
  if (/^D_Schottky(_Small)?$/.test(name)) return "SCHOTTKY"
  if (/^D_Zener(_Small)?$/.test(name)) return "ZENER"
  if (/^D(_Small)?$/.test(name)) return "D"
  if (/^Q_NPN_/.test(name)) return "NPN"
  if (/^Q_PNP_/.test(name)) return "PNP"
  if (/^Q_NMOS_/.test(name)) return "NMOS"
  if (/^Q_PMOS_/.test(name)) return "PMOS"
  if (/^Battery(_Cell)?$/.test(name)) return "BAT"
  return null
}

/** A pin's role by its name: what `pinsByName` matches, so a part read by its pins is wired by them. */
const ANODE = ["A", "+", "ANODE"]
const CATHODE = ["K", "-", "CATHODE"]
const hasPins = (part: PartDef, ...roles: string[][]) => roles.every((alts) => part.pins.some((p) => alts.includes(p.name.toUpperCase())))

/**
 * A part from the parts index or a supplier record (an LCSC resistor, a MOSFET made with create_part), by what it is: its
 * reference letter, its pins and the words in its name. A diode or transistor is read only when its pins are named, since
 * pin order differs between makers; anything it can't tell is left out, and said so.
 */
function kindByPart(part: PartDef, c: ComponentInstance): Kind | null {
  const text = `${part.name} ${part.description} ${c.props.mpn ?? ""} ${c.props.value ?? ""}`
  const prefix = (part.refPrefix || c.ref.replace(/[^A-Z].*$/i, "")).toUpperCase()
  const two = part.pins.length === 2
  if (prefix === "R" && two && !/thermistor|ntc|ptc|varistor|fuse/i.test(text)) return "R"
  if (prefix === "C" && two) return "C"
  if (prefix === "L" && two && !/bead/i.test(text)) return "L"
  if ((prefix === "D" || prefix === "LED") && two && hasPins(part, ANODE, CATHODE)) {
    if (prefix === "LED" || /\bled\b/i.test(text)) return "LED"
    if (/zener/i.test(text)) return "ZENER"
    if (/schottky/i.test(text)) return "SCHOTTKY"
    return /\b(tvs|esd)\b/i.test(text) ? null : "D"
  }
  if (prefix === "Q" && part.pins.length === 3) {
    if (hasPins(part, ["G", "GATE"], ["D", "DRAIN"], ["S", "SOURCE"])) {
      const known = MOSFETS.find(([re]) => re.test(text))?.[1]
      return known ?? (/p-?ch|pmos|p-channel/i.test(text) ? "PMOS" : /n-?ch|nmos|n-channel/i.test(text) ? "NMOS" : null)
    }
    if (hasPins(part, ["B", "BASE"], ["C", "COLLECTOR"], ["E", "EMITTER"])) return /\bpnp\b/i.test(text) ? "PNP" : /\bnpn\b/i.test(text) ? "NPN" : null
  }
  return null
}

function kindOf(c: ComponentInstance, part: PartDef, libId: string | undefined): Kind | null {
  const own = LIBRARY_KINDS[c.partId]
  if (own) return own
  return (libId ? kicadKind(libId) : null) ?? kindByPart(part, c)
}

/** Thermal voltage at ngspice's default 27 °C. */
const VT = 0.025852

/** An LED's forward voltage at 20 mA by colour (typical datasheet values). */
const LED_VF: [RegExp, number][] = [
  [/\b(ir|infra)/i, 1.3],
  [/\b(red|orange)/i, 2.0],
  [/\byellow|amber/i, 2.1],
  [/\bgreen/i, 2.2],
  [/\b(blue|white|pink|purple|violet|uv)/i, 3.0],
]

/** An LED model whose forward voltage at 20 mA is `vf`, with an emission coefficient of 2. */
const ledModel = (vf: number) => `D(IS=${(0.02 / Math.exp(vf / (2 * VT))).toExponential(4)} N=2 RS=1 CJO=20p BV=5 IBV=10u)`

/** Typical models: the 1N4148 and 1N400x as their makers publish them, the 2N3904 and 2N3906 likewise; the rest from datasheet thresholds and on-resistance. */
const MODELS = {
  D1N4148: "D(IS=4.352n N=1.906 RS=0.6458 BV=110 IBV=0.0001 CJO=7.048p VJ=0.869 M=0.03 TT=3.48n)",
  D1N4004: "D(IS=14.11n N=1.984 RS=33.89m IKF=94.81 CJO=25.89p M=0.44 VJ=0.3245 BV=400 IBV=10u TT=5.7u)",
  DSCHOTTKY: "D(IS=3u N=1.05 RS=0.03 CJO=200p BV=40 IBV=1m)",
  Q2N3904: "NPN(IS=6.734f XTI=3 EG=1.11 VAF=74.03 BF=416.4 NE=1.259 ISE=6.734f IKF=66.78m XTB=1.5 BR=0.7371 NC=2 RC=1 CJC=3.638p MJC=0.3085 VJC=0.75 FC=0.5 CJE=4.493p MJE=0.2593 VJE=0.75 TR=239.5n TF=301.2p ITF=0.4 VTF=4 XTF=2 RB=10)",
  Q2N3906: "PNP(IS=1.41f XTI=3 EG=1.11 VAF=18.7 BF=180.7 NE=1.5 IKF=80m XTB=1.5 BR=4.977 NC=2 RC=2.5 CJC=9.728p MJC=0.5776 VJC=0.75 FC=0.5 CJE=8.063p MJE=0.3677 VJE=0.75 TR=33.42n TF=179.3p ITF=0.4 VTF=4 XTF=6 RB=10)",
}

/** A level-1 MOSFET from its threshold and its on-resistance at a gate drive. */
const mosModel = (type: "NMOS" | "PMOS", vth: number, rdsOn: number, vgs: number) =>
  `${type}(LEVEL=1 VTO=${type === "NMOS" ? vth : -vth} KP=${(1 / (rdsOn * (vgs - vth))).toPrecision(4)} LAMBDA=0.01)`
const MOSFETS: [RegExp, "NMOS" | "PMOS", number, number, number][] = [
  // part number, type, |Vth| typ, Rds(on), at |Vgs| (datasheet typical rows)
  [/AO3400/i, "NMOS", 1.05, 0.03, 4.5],
  [/AO3401/i, "PMOS", 0.9, 0.05, 4.5],
  [/2N7002/i, "NMOS", 2.1, 2, 10],
  [/BSS138/i, "NMOS", 1.3, 0.7, 10],
  [/BSS84/i, "PMOS", 1.7, 6, 5],
]

// ---------- netlist ----------

const num = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(6)).toString() : "0")

function waveText(w: Waveform, ac?: boolean): string {
  const acPart = ac ? " AC 1" : ""
  switch (w.kind) {
    case "dc":
      return `DC ${num(w.volts)}${acPart}`
    case "step":
      // Rises in a millionth of a second, then holds: a step for any time scale above microseconds.
      return `DC ${num(w.from)}${acPart} PULSE(${num(w.from)} ${num(w.to)} ${num(w.at)} 1n 1n 1e9 2e9)`
    case "square": {
      const period = 1 / w.freq
      const edge = period / 1000
      return `DC ${num(w.low)}${acPart} PULSE(${num(w.low)} ${num(w.high)} 0 ${num(edge)} ${num(edge)} ${num(period / 2 - edge)} ${num(period)})`
    }
    case "sine":
      return `DC ${num(w.offset)}${acPart} SIN(${num(w.offset)} ${num(w.amplitude)} ${num(w.freq)})`
  }
}

/** The level a waveform reaches (a step's end, a square's high, a sine's peak): what a waveform of another kind starts from. */
export function levelOf(w: Waveform): number {
  return w.kind === "dc" ? w.volts : w.kind === "step" ? w.to : w.kind === "square" ? w.high : w.amplitude
}

/** The value of a waveform at time zero, which an operating point uses. */
export function dcOf(w: Waveform): number {
  return w.kind === "dc" ? w.volts : w.kind === "step" ? w.from : w.kind === "square" ? w.low : w.offset
}

/** Pins of a part by role, matched by the pin's name (A/K, B/C/E, G/D/S, +/-), else by its order. */
function pinsByName(part: PartDef, names: string[][]): (string | null)[] {
  return names.map((alts, i) => part.pins.find((p) => alts.includes(p.name.toUpperCase()))?.number ?? (part.pins.length === names.length ? part.pins[i].number : null))
}

/**
 * The project's schematic as a netlist for `request`. Every part the editor has a model for is in it; any other part is left out with
 * its pins open (`skipped`), as are parts marked not simulated. Supplies come from the nets' names, from batteries, and from
 * `request.sources`, which win.
 */
export function buildNetlist(project: Project, request: SimRequest): Netlist {
  const conn = getConnectivity(project)
  const ground = groundNetIds(project, conn)
  const nodeOfNet = new Map<string, string>()
  const nodes = new Map<string, string>()
  for (const net of conn.nets) {
    if (!net.pins.length) continue
    // Every ground is SPICE's ground, as the checks spell them (AGND, GNDA, SGND, EARTH...): none is a supply at an assumed 5 V.
    const node = ground.has(net.id) || GROUND_NAME.test(ownName(net.name)) ? "0" : `n${nodeOfNet.size + 1}`
    nodeOfNet.set(net.id, node)
    nodes.set(net.name, node)
  }
  /** The node a pin is on, or null when it is on no net. */
  const wired = (c: ComponentInstance, pin: string | null) => {
    const net = pin ? conn.pinNet.get(pinKey(c.id, pin)) : undefined
    return (net && nodeOfNet.get(net)) ?? null
  }
  /** The same, or a node of its own for a pin on no net (left open). */
  let open = 0
  const nodeOf = (c: ComponentInstance, pin: string | null) => wired(c, pin) ?? `open${++open}`

  const lines: string[] = []
  const models = new Map<string, string>()
  const currents: Netlist["currents"] = new Map()
  const skipped: Skipped[] = []
  const notes: string[] = []
  /** The nodes a battery's + side is on. */
  const driven = new Set<string>()
  /**
   * Pairs of nodes a switch (either way), a diode (anode to cathode only: `oneWay`), an inductor or an ammeter join: how far a
   * battery's or a regulator's supply carries.
   */
  const links: [a: string, b: string, oneWay?: true][] = []
  /** Pairs a resistor or a transistor's channel joins: what feeds a regulator's input or enable, beyond `links`. */
  const feeds: [string, string][] = []
  /** Nets a chip's output drives (an op-amp's, a 555's): their names give no supply of their own. */
  const chipDriven = new Set<string>()
  /** Regulators: what powers their input, the net their output drives, and the voltage it settles at, where fixed. */
  const regulators: { ref: string; input: string; output: string; volts?: number; enable?: { node: string; line: number; rewrite: (on: string) => string } }[] = []
  /** The notes of the chips simulated, one a model, with the references using it. */
  const chipNotes = new Map<string, string[]>()
  /** 555 instances, whose latch a transient starts at rest. */
  const latches: string[] = []
  let meters = 0
  /** A 0 V source in series with a pin, to read the current into it (sign 1) or out of it (sign -1), under `key`. */
  const meter = (key: string, node: string, sign: 1 | -1 = 1) => {
    const inner = `m${++meters}`
    links.push([node, inner])
    lines.push(`Vam${meters} ${node} ${inner} DC 0`)
    currents.set(key, { vector: `i(vam${meters})`, sign })
    return inner
  }
  /** Each part's library symbol and each part's chip plan, read once a run: a board has many of one part. */
  const libIds = new Map<string, string | undefined>()
  const symbolOfPart = (partId: string) => {
    if (!libIds.has(partId)) libIds.set(partId, libIdOf(project, partId))
    return libIds.get(partId)
  }
  const plans = new Map<string, ChipPlan | null>()
  const planOf = (c: ComponentInstance, part: PartDef) => {
    const key = JSON.stringify([c.partId, c.props.value, c.props.mpn, c.props["Part Number"], c.props.MPN])
    if (!plans.has(key)) plans.set(key, chipPlan(part, c, symbolOfPart(c.partId)))
    return plans.get(key)!
  }
  /** A chip's output: a regulator's when it has an input, else one that drives its net (its name then gives no supply). */
  const addDriver = (ref: string, output: string, input: string | null, extra: Partial<(typeof regulators)[number]> = {}) => {
    if (input) regulators.push({ ref, input, output, ...extra })
    else chipDriven.add(output)
  }

  /** The sources the user (or Sakura) set, by net name. */
  const set = new Map((request.sources ?? []).map((s) => [s.net, s]))

  /** Makers' models written into the netlist, by their text, and the names they define, so two texts can't define one name. */
  const makerTexts = new Map<string, CheckedModel>()
  const makerNames = new Set<string>()
  /** Each text read once a netlist, however many parts carry it. */
  const readTexts = new Map<string, ReturnType<typeof checkModel>>()
  /** What the makers' subcircuits placed so far come to, written out: the whole netlist is held to the caps one text is. */
  let placedElements = 0
  let placedChars = 0
  /** A part with its maker's model (`Sim.Text`): its element, or why it can't be simulated. */
  const makerPart = (c: ComponentInstance, part: PartDef, sim: SimFields, id: string): string | null => {
    // Each different text is read in full: a board carries a few makers' models, not hundreds.
    if (!readTexts.has(sim.text!) && readTexts.size >= MAX_MAKER_TEXTS) return `more than ${MAX_MAKER_TEXTS} different makers' models are on the board`
    const checked = readTexts.get(sim.text!) ?? checkModel(sim.text!)
    readTexts.set(sim.text!, checked)
    if ("error" in checked) return `its SPICE model can't be used: ${checked.error}`
    // A text goes into the netlist once, with the first part that uses it; one that defines a name another text has is refused.
    const names = [...checked.subckts.keys(), ...checked.models.keys(), ...checked.globals]
    const clash = !makerTexts.has(sim.text!) && names.find((n) => makerNames.has(n))
    if (clash) return `another part's model already defines ${clash}`
    const keep = () => {
      makerTexts.set(sim.text!, checked)
      for (const n of names) makerNames.add(n)
    }
    const device = SIM_DEVICES[sim.device ?? ""]
    if (device) {
      const terminals = device.terminals
      const m = sim.name ? checked.models.get(sim.name.toLowerCase()) : checked.models.size === 1 ? [...checked.models.values()][0] : undefined
      if (!m) return sim.name ? `its model text has no .model named ${sim.name}` : "its model text has several .models: Sim.Name says which"
      // A model of another device (a diode's model on a transistor) is refused here: ngspice would stop on the whole netlist.
      // A VDMOS (a power MOSFET as makers publish it) is either polarity: its model says which.
      const vdmos = m.type === "VDMOS" && (sim.device === "NMOS" || sim.device === "PMOS")
      if (device.model !== m.type && !vdmos) return `its Sim.Device is ${sim.device}, but ${m.name} is a ${m.type} model`
      const map = pinMapOf(sim, part, terminals)
      const byPort = new Map([...map].map(([pin, port]) => [port.toUpperCase(), pin]))
      const missing = terminals.filter((t) => !byPort.has(t) || !part.pins.some((p) => p.number === byPort.get(t)))
      if (missing.length) return `its pin map doesn't say which pin is ${missing.join(", ")}`
      const [first, ...rest] = terminals.map((t) => nodeOf(c, byPort.get(t)!))
      const inner = meter(c.ref, first)
      // A diode carries a battery's supply on, as the built-in one does.
      if (terminals.length === 2) links.push([inner, rest[0], true])
      // A transistor's channel (collector to emitter, drain to source) feeds what is behind it.
      else feeds.push([first, rest[1]])
      // A MOSFET's body is its source; a VDMOS has no body node.
      const nodes = (sim.device === "NMOS" || sim.device === "PMOS") && !vdmos ? [inner, ...rest, rest[1]] : [inner, ...rest]
      lines.push(`${sim.device === "D" ? "D" : sim.device === "NPN" || sim.device === "PNP" ? "Q" : sim.device!.endsWith("JFET") ? "J" : "M"}${id} ${nodes.join(" ")} ${m.name}`)
      keep()
      return null
    }
    const sub = sim.name ? checked.subckts.get(sim.name.toLowerCase()) : checked.subckts.size === 1 ? [...checked.subckts.values()][0] : undefined
    if (!sub) return sim.name ? `its model text has no .subckt named ${sim.name}` : "its model text has several subcircuits: Sim.Name says which"
    const map = pinMapOf(sim, part, sub.ports)
    const byPort = new Map([...map].map(([pin, port]) => [port.toLowerCase(), pin]))
    const missing = sub.ports.filter((port) => !byPort.has(port.toLowerCase()) || !part.pins.some((p) => p.number === byPort.get(port.toLowerCase())))
    if (missing.length) return `its pin map leaves ${missing.join(", ")} of ${sub.name} unconnected`
    // Each part placed is a whole copy of the subcircuit: many parts on one model mustn't add up past what one text may be.
    if (placedElements + sub.elements > MAX_ELEMENTS || placedChars + sub.chars > MAX_EXPANDED_CHARS) return "the makers' models placed come to more than the simulator takes"
    placedElements += sub.elements
    placedChars += sub.chars
    // Only the parameters the subcircuit declares: an old Sim.Params of the part's could name others, which ngspice stops on.
    const params = [...simParams(sim.params)].filter(([k]) => sub.params.includes(k)).map(([k, v]) => `${k}=${num(v)}`)
    lines.push(`X${id} ${sub.ports.map((port) => nodeOf(c, byPort.get(port.toLowerCase())!)).join(" ")} ${sub.name}${params.length ? ` params: ${params.join(" ")}` : ""}`)
    // A maker's regulator, op-amp or 555 drives its output as ours does: its net's name gives no supply against it.
    // A chip we have no model of goes by its ports' names: OUT (VOUT, VO) drives, and with an IN (VIN, VI) it is a regulator.
    const plan = planOf(c, part)
    const roles = (role: string) => sub.ports.filter((port) => roleOf(port) === role).map((port) => wired(c, byPort.get(port.toLowerCase())!))
    const driving =
      plan && !("skip" in plan)
        ? plan.units.map((unit) => ({ out: unit.drives !== undefined ? wired(c, unit.ports[unit.drives]) : null, input: unit.input !== undefined ? wired(c, unit.ports[unit.input]) : null }))
        : roles("out").map((out) => ({ out, input: roles("in")[0] ?? null }))
    for (const { out, input } of driving) if (out) addDriver(c.ref, out, input)
    keep()
    return null
  }
  /** A KiCad source symbol (`Sim.Device` V, as Simulation_SPICE's VDC, VSIN and VPULSE have it): its element, or why not. */
  const kicadSource = (c: ComponentInstance, part: PartDef, sim: SimFields, id: string): string | null => {
    const map = new Map([...pinMapOf(sim, part, ["+", "-"])].map(([pin, port]) => [port, pin]))
    const [plus, minus] = ["+", "-"].map((t) => map.get(t) ?? pinsByName(part, [["+", "1"], ["-", "2"]])[t === "+" ? 0 : 1])
    const p = simParams(sim.params)
    const n = (k: string, fallback = 0) => num(p.get(k) ?? fallback)
    const type = sim.type ?? "DC"
    const dc = p.get("dc") ?? parseValue(c.props.value)
    const wave =
      type === "DC" && dc !== null && dc !== undefined
        ? `DC ${num(dc)}`
        : type === "SIN"
          ? `DC ${n("dc")} SIN(${n("dc")} ${n("ampl")} ${n("f", 1e3)})`
          : type === "PULSE"
            ? `DC ${n("y1")} PULSE(${n("y1")} ${n("y2")} ${n("td")} ${n("tr", 1e-9)} ${n("tf", 1e-9)} ${n("tw")} ${n("per")})`
            : null
    if (!wave) return type === "DC" ? "no voltage read from its Sim.Params" : `its ${type} source isn't read`
    const plusNode = nodeOf(c, plus)
    // A source the user set on its net takes its place: two ideal sources on one net can't be solved.
    const setOn = [...set.keys()].find((name) => nodes.get(name) === plusNode)
    if (setOn) return `replaced by the source set on ${setOn}`
    lines.push(`V${id} ${meter(c.ref, plusNode)} ${nodeOf(c, minus)} ${wave}`)
    driven.add(plusNode)
    notes.push(`${c.ref} is a source from its Sim fields: ${wave}.`)
    return null
  }
  const makerRefs: string[] = []

  let parts = 0
  for (const c of resolvedComponents(project)) {
    const part = findPart(c.partId)
    // Another unit of a part with several is the part itself: its pins are on the part's own nets (`unitOwners`). A part with
    // no pins (a mounting hole, a logo) and KiCad's virtual symbols (#FLG power flags, #LOGO) are in no circuit: not listed.
    if (!part || part.powerNet || part.unitOf || !part.pins.length || c.ref.startsWith("#")) continue
    if (c.flags?.excludeFromSim) {
      skipped.push({ ref: c.ref, why: "marked not simulated" })
      continue
    }
    // The part's own simulation fields first: a maker's model attached to it, a KiCad source, Sim.Enable 0.
    const sim = simFields(c, part)
    if (sim.disabled) {
      skipped.push({ ref: c.ref, why: "marked not simulated (Sim.Enable)" })
      continue
    }
    if (sim.text !== undefined || sim.device === "V") {
      // The element's name is a count of ours, never the reference: a reference is the user's text.
      const id = `p${++parts}`
      const why = sim.text !== undefined ? makerPart(c, part, sim, id) : kicadSource(c, part, sim, id)
      if (why) skipped.push({ ref: c.ref, why: why.slice(0, 160) })
      else if (sim.text !== undefined) makerRefs.push(c.ref)
      continue
    }
    const kind = kindOf(c, part, symbolOfPart(c.partId))
    if (!kind) {
      const plan = planOf(c, part)
      // A part whose Sim fields name a model file: the file is what it needs, and a page can't read it from where it was. Said
      // over why our own model can't read it: the file is the part's own.
      const file = sim.library?.split(/[\\/]/).pop()
      const unattached = file && sim.name ? `its model ${sim.name} is in ${file}, which isn't attached` : null
      if (!plan || ("skip" in plan && unattached)) skipped.push({ ref: c.ref, why: `${unattached ?? "no model"}: pins left open` })
      else if ("skip" in plan) skipped.push({ ref: c.ref, why: `${plan.skip}: pins left open` })
      else {
        if (unattached) notes.push(`${c.ref}: ${unattached}, so it runs on our model of its family.`)
        const id = `p${++parts}`
        const params: Record<string, number> = { ...plan.params, ...(plan.model === "cb_555" && { live: request.analysis.kind === "tran" ? 1 : 0 }) }
        const paramText = Object.entries(params).map(([k, v]) => `${k}=${num(v)}`).join(" ")
        // A chip whose supply or ground isn't wired (a KiCad op-amp's power unit never placed) would run on floating rails.
        const unpowered = plan.units.some((unit) => (SUPPLY_PORTS[plan.model] ?? []).some((i) => wired(c, unit.ports[i]) === null))
        if (unpowered) {
          skipped.push({ ref: c.ref, why: `${plan.name}: its supply or ground pins aren't wired: pins left open` })
          continue
        }
        plan.units.forEach((unit, u) => {
          const name = `X${id}${plan.units.length > 1 ? `u${u + 1}` : ""}`
          const nodes = unit.ports.map((pin) => wired(c, pin))
          // An enable left unwired is on, and a 555's reset left unwired is high: what a datasheet's typical circuit does with them.
          if (plan.model === "cb_ldo" && nodes[3] === null) {
            nodes[3] = nodes[0]
            if (unit.ports[3]) notes.push(`${c.ref}'s enable pin isn't wired: taken as on.`)
          }
          if (plan.model === "cb_555" && nodes[3] === null) {
            nodes[3] = nodes[7]
            if (unit.ports[3]) notes.push(`${c.ref}'s reset pin isn't wired: taken as high.`)
          }
          const ports = nodes.map((n, i) => n ?? nodeOf(c, unit.ports[i]))
          // The current out of the output, through a meter between the pin's net and the chip.
          const output = unit.drives !== undefined ? ports[unit.drives] : undefined
          if (unit.metered) ports[unit.metered.port] = meter(`${c.ref}.${unit.metered.pin}`, ports[unit.metered.port], -1)
          if (plan.model === "cb_555") latches.push(name.toLowerCase())
          const line = (p: string[]) => `${name} ${p.join(" ")} ${plan.model} params: ${paramText}`
          if (output !== undefined) {
            // An enable wired to a net only unsimulated parts drive (a microcontroller's pin) is decided once supplies are known.
            const wiredEnable = plan.model === "cb_ldo" && unit.ports[3] && ports[3] !== ports[0] && ports[3] !== "0"
            addDriver(c.ref, output, unit.input === undefined ? null : ports[unit.input], {
              ...(plan.model === "cb_ldo" && { volts: params.vset }),
              ...(plan.model === "cb_nldo" && { volts: -params.vset }),
              ...(wiredEnable && { enable: { node: ports[3], line: lines.length, rewrite: (on: string) => line(ports.map((x, i) => (i === 3 ? on : x))) } }),
            })
          }
          lines.push(line(ports))
        })
        const key = `${plan.name} ${plan.what}`
        chipNotes.set(key, [...(chipNotes.get(key) ?? []), c.ref])
      }
      continue
    }
    const id = `p${++parts}`
    const value = (prop: string) => c.props[prop] ?? c.props.value ?? part.defaultProps[prop]
    const two = () => pinsByName(part, [["1", "A", "+"], ["2", "K", "-"]]).map((p) => nodeOf(c, p))
    switch (kind) {
      case "R": {
        const ohms = parseValue(value("resistance"))
        if (ohms === null || ohms < 0) {
          skipped.push({ ref: c.ref, why: `no resistance read from "${value("resistance") ?? ""}"`.slice(0, 60) })
          break
        }
        const [a, b] = two()
        const r = Math.max(ohms, 1e-3)
        lines.push(`R${id} ${a} ${b} ${num(r)}`)
        feeds.push([a, b])
        currents.set(c.ref, { volts: [a, b], ohms: r })
        break
      }
      case "C": {
        const farads = parseFarads(value("capacitance"))
        if (farads === null || farads <= 0) {
          skipped.push({ ref: c.ref, why: "no capacitance read" })
          break
        }
        const [a, b] = two()
        lines.push(`C${id} ${meter(c.ref, a)} ${b} ${num(farads)}`)
        break
      }
      case "L": {
        const henries = parseValue(value("inductance"))
        if (henries === null || henries <= 0) {
          skipped.push({ ref: c.ref, why: "no inductance read" })
          break
        }
        const [a, b] = two()
        const inner = meter(c.ref, a)
        links.push([inner, b])
        lines.push(`L${id} ${inner} ${b} ${num(henries)}`)
        break
      }
      case "POT": {
        const ohms = parseValue(value("resistance"))
        if (ohms === null || ohms <= 0) {
          skipped.push({ ref: c.ref, why: "no resistance read" })
          break
        }
        const raw = c.props.position ?? "0.5"
        const read = raw.endsWith("%") ? Number(raw.slice(0, -1)) / 100 : Number(raw)
        const pos = Number.isNaN(read) ? 0.5 : Math.min(1, Math.max(0, read))
        const [a, w, b] = pinsByName(part, [["1"], ["W", "2"], ["3"]]).map((p) => nodeOf(c, p))
        lines.push(`R${id}a ${a} ${w} ${num(Math.max(ohms * pos, 1e-3))}`, `R${id}b ${w} ${b} ${num(Math.max(ohms * (1 - pos), 1e-3))}`)
        break
      }
      case "D":
      case "SCHOTTKY":
      case "ZENER":
      case "LED": {
        const [a, k] = pinsByName(part, [ANODE, CATHODE]).map((p) => nodeOf(c, p))
        let model: string
        if (kind === "LED") {
          const color = `${c.props.color ?? ""} ${c.props.value ?? ""}`
          const vf = LED_VF.find(([re]) => re.test(color))?.[1] ?? 2.0
          model = `cb_DLED${String(vf).replace(".", "V")}`
          models.set(model, ledModel(vf))
        } else if (kind === "ZENER") {
          const read = zenerVolts([c.props.voltage, c.props.value, c.props.mpn, part.defaultProps.voltage])
          if (read === null) notes.push(`${c.ref}: no zener voltage read from its value or part number; 5.1 V assumed.`)
          const bv = read ?? 5.1
          model = `cb_DZ${String(bv).replace(".", "V")}`
          models.set(model, `D(IS=1n N=1 RS=1 BV=${num(bv)} IBV=5m)`)
        } else if (kind === "SCHOTTKY") {
          model = "cb_DSCHOTTKY"
          models.set(model, MODELS.DSCHOTTKY)
        } else {
          const which = /1N400\d/i.test(c.props.mpn ?? c.props.value ?? "") ? "D1N4004" : "D1N4148"
          model = `cb_${which}`
          models.set(model, MODELS[which])
        }
        const inner = meter(c.ref, a)
        links.push([inner, k, true])
        lines.push(`D${id} ${inner} ${k} ${model}`)
        break
      }
      case "NPN":
      case "PNP": {
        const [b, e, col] = pinsByName(part, [["B", "BASE"], ["E", "EMITTER"], ["C", "COLLECTOR"]]).map((p) => nodeOf(c, p))
        const which = kind === "NPN" ? "Q2N3904" : "Q2N3906"
        const model = `cb_${which}`
        models.set(model, MODELS[which])
        lines.push(`Q${id} ${meter(c.ref, col)} ${b} ${e} ${model}`)
        feeds.push([col, e])
        break
      }
      case "NMOS":
      case "PMOS": {
        const [g, s, d] = pinsByName(part, [["G", "GATE"], ["S", "SOURCE"], ["D", "DRAIN"]]).map((p) => nodeOf(c, p))
        const mpn = c.props.mpn ?? c.props.value ?? ""
        const row = MOSFETS.find(([re, type]) => type === kind && re.test(mpn)) ?? MOSFETS.find(([, type]) => type === kind)!
        const model = `cb_M_${row[0].source.replace(/[^A-Z0-9]/gi, "")}`
        models.set(model, mosModel(row[1], row[2], row[3], row[4]))
        lines.push(`M${id} ${meter(c.ref, d)} ${g} ${s} ${s} ${model}`)
        feeds.push([d, s])
        break
      }
      case "BAT": {
        const volts = parseValue(value("voltage"))
        if (volts === null) {
          skipped.push({ ref: c.ref, why: "no voltage read" })
          break
        }
        const [plus, minus] = two()
        // A cell's internal resistance: a coin cell's is far higher.
        const rint = c.partId === "coin_cell_cr2032" ? 15 : 0.1
        lines.push(`V${id} ${meter(c.ref, `b${id}`)} ${minus} DC ${num(volts)}`, `R${id}int ${plus} b${id} ${num(rint)}`)
        // The battery is the supply of the net its + side is on, and of what a switch or diode carries it to.
        driven.add(plus)
        break
      }
      case "BUTTON": {
        const closed = /^(pressed|closed|on|1)$/i.test(c.props.state ?? "")
        const [a, b] = two()
        // Open or closed, what it switches is the battery's to switch: an open switch leaves it unpowered, not on a supply of its own.
        links.push([a, b])
        if (closed) lines.push(`R${id} ${a} ${b} 1m`)
        else notes.push(`${c.ref} is open (not pressed).`)
        break
      }
      case "SPDT": {
        const [p1, com, p3] = pinsByName(part, [["1"], ["C"], ["3"]]).map((p) => nodeOf(c, p))
        const to3 = /^3$/.test((c.props.position ?? "").trim())
        links.push([com, p1], [com, p3])
        lines.push(`R${id} ${com} ${to3 ? p3 : p1} 1m`)
        break
      }
    }
  }

  /** Each node's neighbours through `links` (and `feeds`), built once: a search over them takes time linear in the circuit. */
  const neighbours = (pairs: [string, string, true?][]) => {
    const next = new Map<string, string[]>()
    const add = (a: string, b: string) => (next.get(a) ?? next.set(a, []).get(a)!).push(b)
    for (const [a, b, oneWay] of pairs) {
      if (a === "0" || b === "0") continue
      add(a, b)
      // A diode carries a supply from its anode to its cathode, never back.
      if (!oneWay) add(b, a)
    }
    return next
  }
  const viaLinks = neighbours(links)
  const viaFeeds = neighbours([...links, ...feeds])
  /** What powers a set of nodes reaches: every node a switch, a diode or an inductor (and with `alsoFeeds`, a resistor or a transistor) joins to them. Ground stops it. */
  const reach = (from: Iterable<string>, alsoFeeds = false) => {
    const next = alsoFeeds ? viaFeeds : viaLinks
    const out = new Set(from)
    const todo = [...out]
    while (todo.length) {
      for (const b of next.get(todo.pop()!) ?? []) {
        if (out.has(b)) continue
        out.add(b)
        todo.push(b)
      }
    }
    return out
  }
  const byBattery = reach(driven)
  /** Supply nets by their names (or a power symbol), as nodes, that no battery or chip output powers. */
  const namedSupplies = new Set(conn.nets.flatMap((net) => {
    const node = nodeOfNet.get(net.id)
    return node && node !== "0" && !set.has(net.name) && !byBattery.has(node) && isSupplyNet(net.name, !!net.power) ? [node] : []
  }))
  const setNodes = [...set.keys()].flatMap((name) => (nodes.get(name) && nodes.get(name) !== "0" ? [nodes.get(name)!] : []))
  // A regulator powers its output when something powers its input: a battery, a supply, a source, or another regulator that
  // is powered itself. One whose input nothing powers leaves its output's name to say its voltage, as before it was modelled.
  // What feeds a regulator crosses resistors and transistors too (a series resistor, a reverse-polarity MOSFET), and starts
  // from chip outputs as well (a 555 or an op-amp driving an enable). A regulator's own output never feeds its input: its
  // protection diode (output to input) would otherwise make it power itself.
  let active = new Set<number>()
  const fedBy = (on: Set<number>, without?: string) => {
    const outputs = [...on].map((i) => regulators[i].output)
    return reach([...byBattery, ...setNodes, ...chipDriven, ...[...namedSupplies].filter((n) => !outputs.includes(n)), ...outputs].filter((n) => n !== without), true)
  }
  for (;;) {
    const next = new Set(regulators.flatMap((r, i) => (active.has(i) || fedBy(active, r.output).has(r.input) ? [i] : [])))
    if (next.size === active.size) break
    active = next
  }
  const fed = fedBy(active)
  // An enable nothing simulated drives would read 0 V through the shunt and turn the regulator off: it is taken as on, and said.
  for (const r of regulators) {
    if (!r.enable || fed.has(r.enable.node)) continue
    lines[r.enable.line] = r.enable.rewrite(r.input)
    notes.push(`${r.ref}'s enable is on ${[...nodes].find(([, node]) => node === r.enable!.node)?.[0] ?? "a net"}, which nothing simulated drives: taken as on.`)
  }
  const netOfNode = new Map([...nodes].map(([name, node]) => [node, name]))
  regulators.forEach((r, i) => {
    if (active.has(i)) return
    const out = netOfNode.get(r.output)
    notes.push(
      out && namedSupplies.has(r.output)
        ? `${r.ref}'s input has nothing powering it, so ${out} is held at what its name says: drive the input to simulate ${r.ref}.`
        : `${r.ref}'s input has nothing powering it: drive the input to see its output.`,
    )
  })
  // What a battery drives and what a switch, a diode or an inductor carries it to; what a chip or a powered regulator drives
  // itself (carried no further: a regulator's protection diode back to its input would otherwise take the input's own supply away).
  const powered = new Set([...reach(driven), ...chipDriven, ...[...active].map((i) => regulators[i].output)])

  // Supplies: the user's sources first, then every supply net its name or a power symbol gives, unless something above powers it.
  const supplies: SupplyRow[] = []
  const supplyCurrents = new Map<string, string>()
  const problems: string[] = []
  const acInput = request.analysis.kind === "ac" ? request.analysis.input : null
  let sources = 0
  const addSource = (netName: string, node: string, wave: Waveform, from: SupplyRow["from"]) => {
    const name = `Vs${++sources}`
    lines.push(`${name} ${node} 0 ${waveText(wave, netName === acInput)}`)
    supplies.push({ net: netName, wave, from })
    // The current a source gives out of its + side is minus the current SPICE reads into it.
    supplyCurrents.set(netName, `i(${name.toLowerCase()})`)
  }
  for (const net of conn.nets) {
    const node = nodeOfNet.get(net.id)
    if (!node || node === "0") continue
    const own = set.get(net.name)
    if (own) addSource(net.name, node, own.wave, "set")
    else if (!powered.has(node) && isSupplyNet(net.name, !!net.power)) {
      const named = voltsOfName(net.name)
      const assumed = ASSUMED[ownName(net.name).toUpperCase()] ?? DEFAULT_ASSUMED
      addSource(net.name, node, { kind: "dc", volts: named ?? assumed }, named !== null ? "name" : "assumed")
    }
  }
  for (const s of request.sources ?? []) {
    if (!nodes.has(s.net)) problems.push(`There is no net named ${s.net} to drive.`)
    else if (nodes.get(s.net) === "0") problems.push(`${s.net} is ground; it can't be driven.`)
  }
  if (acInput && !supplies.some((s) => s.net === acInput)) problems.push(`The AC input ${acInput} isn't a supply or a source: set a source on it first.`)
  if (![...nodeOfNet.values()].includes("0")) problems.push("There is no ground: place a ground symbol or name a net GND.")
  if (!sources && !driven.size) problems.push("Nothing powers the circuit: add a supply (a power symbol such as 5V, or a battery), or a source on a net.")
  if (!lines.length) problems.push("No part here can be simulated.")

  const a = request.analysis
  let command: string
  const periodic = supplies.flatMap((s) => (s.wave.kind === "square" || s.wave.kind === "sine" ? [{ net: s.net, freq: s.wave.freq }] : []))
  // Only a transient plays a waveform: an operating point, and the bias an AC sweep is made about, hold a source at its start.
  const held = (what: string) => {
    for (const s of supplies) if (s.wave.kind !== "dc") notes.push(`The ${what} holds ${s.net} at its start, ${si(dcOf(s.wave), "V")}.`)
  }
  if (a.kind === "op") {
    command = ".op"
    held("operating point")
  } else if (a.kind === "tran") {
    if (!(a.stop > 0)) problems.push("The run needs a length over zero.")
    // A thousand points over the run, and at least twenty a period of the fastest wave, so none is drawn flat or slow.
    const fastest = Math.max(0, ...periodic.map((p) => p.freq))
    let step = a.step && a.step > 0 ? a.step : Math.min(a.stop / 1000, fastest > 0 ? 1 / (20 * fastest) : Infinity)
    if (a.stop / step > MAX_POINTS) {
      step = a.stop / MAX_POINTS
      notes.push(`The step was made ${si(step, "s")} to keep the run under ${MAX_POINTS.toLocaleString("en")} points.`)
    }
    for (const p of periodic) if (p.freq * step > 0.25) notes.push(`${p.net} changes faster than this run's ${si(step, "s")} step can show: shorten the run to see its shape.`)
    command = `.tran ${num(step)} ${num(a.stop)}`
  } else {
    if (!(a.from > 0 && a.to > a.from)) problems.push("The sweep needs a start above zero and an end above the start.")
    command = `.ac dec ${AC_POINTS_PER_DECADE} ${num(a.from)} ${num(a.to)}`
    held("AC sweep")
  }

  for (const [what, refs] of chipNotes) notes.push(`${refs.join(", ")} (${what}).`)
  if (makerRefs.length) notes.push(`${makerRefs.join(", ")} ${makerRefs.length > 1 ? "use their" : "uses its"} maker's SPICE model.`)
  // A teraohm from every node to ground, so a net that only a capacitor or open pins reach still has an operating point
  // (ngspice's own `rshunt` option leaves such a matrix singular). Nodes are ours alone: n, m, open and a battery's b.
  const shunted = new Set(lines.flatMap((l) => l.split(" ").slice(1).filter((t) => /^(?:n|m|open|bp)\d+$/.test(t))))
  // Where a powered regulator's output settles: a start for the operating point's search, which then needs no stepping.
  const hints = [...active].flatMap((i) => (regulators[i].volts !== undefined ? [`v(${regulators[i].output})=${num(regulators[i].volts!)}`] : []))
  const text = problems.length
    ? ""
    : [
        "* Cherry Blossom schematic",
        // `interp` keeps a transient's points evenly spaced.
        ".options interp",
        ...lines,
        ...[...shunted].map((node, i) => `Rsh${i + 1} ${node} 0 1e12`),
        ...[...models].map(([name, model]) => `.model ${name} ${model}`),
        ...[...makerTexts.values()].flatMap((m) => m.lines),
        ...(chipNotes.size ? [CHIP_LIBRARY] : []),
        ...(hints.length ? [`.nodeset ${hints.join(" ")}`] : []),
        // A 555 starts at rest, as after power-up: its latch has no one value an operating point could settle on.
        ...(a.kind === "tran" && latches.length ? [`.ic ${latches.map((x) => `v(${x}.${LATCH_NODE})=0`).join(" ")}`] : []),
        command,
        ".end",
        "",
      ].join("\n")
  return { text, nodes, currents, supplies, supplyCurrents, skipped, problems, notes, makers: makerRefs }
}
