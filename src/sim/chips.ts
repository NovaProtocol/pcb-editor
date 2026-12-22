// Chips the simulation has a model for: linear regulators (positive and negative), op-amps, comparators, 555
// timers, phototransistor optocouplers and shunt voltage references. Each family is one behavioural subcircuit of our own (`CHIP_LIBRARY`),
// given the numbers of a part number from its datasheet's typical column: not any maker's model, so
// what it shows is how a part of that family behaves, not one part's spread. A chip is matched by its
// value, name, part number or library symbol, and its pins by their names in its own symbol (and the
// unit they are drawn in): pins with no names are read only from KiCad's own library symbol, whose
// pinout is the symbol's, and otherwise the chip is left out and said why.

import type { ComponentInstance, PartDef, PinDef, Project } from "../model/types"
import { namedPin, plainPin } from "./attached"

/** One behavioural subcircuit's ports, in the order its `.subckt` line names them. */
const PORTS = {
  cb_ldo: ["in", "out", "gnd", "en"],
  cb_ladj: ["in", "out", "adj"],
  cb_opamp: ["inp", "inn", "out", "vp", "vn"],
  cb_cmp: ["inp", "inn", "out", "vp", "vn"],
  cb_555: ["gnd", "trig", "out", "rst", "ctrl", "thr", "dis", "vcc"],
  cb_opto: ["a", "k", "c", "e"],
  cb_nldo: ["in", "out", "gnd"],
  cb_nladj: ["in", "out", "adj"],
  cb_431: ["k", "ref", "a"],
} as const

export type ChipModel = keyof typeof PORTS
type Port<M extends ChipModel> = (typeof PORTS)[M][number]

/**
 * The subcircuits, our own: B sources and passives, nothing taken from a maker's model. Every one draws its supply current
 * from its supply pins, so what a supply gives counts what the chip passes on. Values are typical, from the families' datasheets.
 * - `cb_ldo`: a pass element that sources current (never sinks) into its output until it reaches the set voltage, or the input
 *   less a dropout that grows with the load; at most its current limit; off below 0.9 V on EN. A regulator with no input gives
 *   nothing, rather than holding its output at 0 V against whatever else drives it. Its limits are smooth (`sp` is a soft max
 *   with zero), as hard min/max left a board with two of them, a few op-amps and big capacitors with no operating point.
 * - `cb_ladj`: an LM317: 1.25 V from OUT to ADJ, 50 µA out of ADJ (none with no input: a current source on a node nothing else
 *   holds would push it to megavolts), the same pass element.
 * - `cb_opamp`: one pole at `gbw / a0`, slew-limited, output clamped `dhi` under V+ and `dlo` over V−, `rout` in series. The
 *   limits are smooth (tanh, and a soft clamp 50 mV wide): with hard min/max a follower's operating point found no solution.
 * - `cb_cmp`: open collector to V−, sinking up to `isink`, deciding in about 300 ns; 5 pF on its output (with none, a
 *   transient's first step could find no solution on a pulled-up output).
 * - `cb_555`: the three-resistor divider, the set/reset latch (trigger wins, reset wins over both), the discharge switch.
 *   `live=0` holds it at rest (output low), for the operating point: an astable has no DC point to settle on.
 * - `cb_opto`: an infrared LED and a phototransistor passing `ctr` times the LED's current, saturating under 0.2 V.
 * - `cb_nldo`: a 79xx, `cb_ldo` turned over: it sinks current out of its output (never sources) until the output is `vset`
 *   under GND, or the input plus a dropout; at most its current limit. Its quiescent current flows from GND into the input.
 * - `cb_nladj`: an LM337: 1.25 V from ADJ down to OUT, 65 µA into ADJ, the same pass element.
 * - `cb_431`: a shunt reference (TL431): from K to A it sinks what holds REF at `vref` over A, `gm` amps a volt (the
 *   datasheet's dynamic impedance), at most `ilim`, and stops as K comes down to `vmin` over A; turned round, it conducts
 *   from A to K as a diode, as the real ones do. A two-pin reference (LM4040, LM385) is one with REF on K.
 */
export const CHIP_LIBRARY = `
.subckt cb_ldo in out gnd en params: vset=3.3 vdo=1 rdo=0.1 ilim=1 iq=5m
.func sp(x) {max(x,0)+ln(1+exp(-abs(x)))}
Rdo in in2 {max(rdo,1m)}
Btg tg 0 V = v(gnd)+vset - sp(50*(v(gnd)+vset - v(in2)+vdo))/50
Bpass in2 out I = 0.5*(1+tanh(20*(v(en,gnd)-0.9))) * ilim*tanh(sp(1e5*(v(tg) - v(out)))/1000/ilim)
Bq in gnd I = iq*tanh(max(v(in,gnd),0)/0.5)
.ends
.subckt cb_ladj in out adj params: vref=1.25 vdo=1.5 rdo=0.2 ilim=1.5 iadj=50u
.func sp(x) {max(x,0)+ln(1+exp(-abs(x)))}
Rdo in in2 {max(rdo,1m)}
Btg tg 0 V = v(adj)+vref - sp(50*(v(adj)+vref - v(in2)+vdo))/50
Bpass in2 out I = ilim*tanh(sp(1e5*(v(tg) - v(out)))/1000/ilim)
Badj in adj I = iadj*tanh(max(v(in,adj),0)/0.5)
.ends
.subckt cb_opamp inp inn out vp vn params: a0=1e5 gbw=1e6 sr=0.5e6 dhi=1.5 dlo=0.02 rout=50 iq=0.5m
Bmid mid 0 V = (v(vp)+v(vn))/2
Bg mid x I = sr*a0/(6.2832*gbw*1e6) * tanh((a0/1e6)*v(inp,inn) / (sr*a0/(6.2832*gbw*1e6)))
R1 x mid 1e6
C1 x mid {a0/(6.2832*gbw*1e6)}
Bhi hi 0 V = v(vp) - dhi
Blo lo 0 V = v(vn) + dlo
D1 x hi cb_dclamp
D2 lo x cb_dclamp
Bo oi 0 V = v(x) - (max(v(x)-v(hi),0) + ln(1+exp(-20*abs(v(x)-v(hi))))/20) + (max(v(lo)-v(x),0) + ln(1+exp(-20*abs(v(lo)-v(x))))/20)
Ro oi o2 {rout}
Vsense o2 out 0
Bp vp 0 I = max(i(vsense), 0)
Bn 0 vn I = max(-i(vsense), 0)
Bq vp vn I = iq*tanh(max(v(vp,vn),0)/0.5)
.model cb_dclamp D(IS=1e-15 N=1)
.ends
.subckt cb_cmp inp inn out vp vn params: isink=16m iq=0.4m
Bd d 0 V = 0.5*(1 - tanh(1e4*v(inp,inn)))
Rd d d2 1k
Cd d2 0 300p
Bo out vn I = isink * max(0, min(1, v(d2))) * tanh(max(v(out,vn),0)/0.05)
Co out vn 5p
Bq vp vn I = iq*tanh(max(v(vp,vn),0)/0.5)
.ends
.subckt cb_555 gnd trig out rst ctrl thr dis vcc params: live=1 dhi=1.5 rdiv=5k rout=10 rdis=15 iq=3m
R1 vcc ctrl {rdiv}
R2 ctrl lo {rdiv}
R3 lo gnd {rdiv}
Bs s 0 V = live * (v(rst,gnd) < 0.7 ? 0 : (v(trig) < v(lo) ? 1 : (v(thr) > v(ctrl) ? 0 : (v(q) > 0.5 ? 1 : 0))))
Rq s q 1k
Cq q 0 10p
Bo oi 0 V = v(gnd) + (v(q) > 0.5 ? max(v(vcc,gnd) - dhi, 0) : 0)
Ro oi o2 {rout}
Vsense o2 out 0
Bdis dis gnd I = (v(q) > 0.5 ? 0 : max(v(dis,gnd), 0) / rdis)
Bp vcc 0 I = max(i(vsense), 0)
Bq vcc gnd I = iq*tanh(max(v(vcc,gnd),0)/0.5)
.ends
.subckt cb_opto a k c e params: ctr=1
Vsense a a2 0
D1 a2 k cb_dir
Bc c e I = ctr * max(i(vsense),0) * tanh(max(v(c,e),0)/0.2)
.model cb_dir D(IS=1.7e-12 N=2 RS=1 CJO=20p)
.ends
.subckt cb_nldo in out gnd params: vset=5 vdo=1.4 ilim=1.5 iq=4m
.func sp(x) {max(x,0)+ln(1+exp(-abs(x)))}
Btg tg 0 V = v(gnd)-vset + sp(50*(v(in)+vdo - (v(gnd)-vset)))/50
Bpass out in I = ilim*tanh(sp(1e5*(v(out) - v(tg)))/1000/ilim)
Bq gnd in I = iq*tanh(max(v(gnd,in),0)/0.5)
.ends
.subckt cb_nladj in out adj params: vref=1.25 vdo=2 ilim=2.2 iadj=65u
.func sp(x) {max(x,0)+ln(1+exp(-abs(x)))}
Btg tg 0 V = v(adj)-vref + sp(50*(v(in)+vdo - (v(adj)-vref)))/50
Bpass out in I = ilim*tanh(sp(1e5*(v(out) - v(tg)))/1000/ilim)
Badj adj in I = iadj*tanh(max(v(adj,in),0)/0.5)
.ends
.subckt cb_431 k ref a params: vref=2.495 gm=5 ilim=0.1 vmin=2
.func sp(x) {max(x,0)+ln(1+exp(-abs(x)))}
Bk k a I = ilim*tanh(gm*sp(2e4*(v(ref,a)-vref))/2e4/ilim) * 0.5*(1+tanh(10*(v(k,a)-vmin)))
D1 a k cb_d431
.model cb_d431 D(IS=1e-14 N=1 RS=1)
.ends
`.trim()

/** The node inside a 555 instance that holds its latch: a transient starts it at rest (`.ic`). */
export const LATCH_NODE = "q"

type Params = Record<string, number>

interface Family {
  model: ChipModel
  /** What the part is, in a few words, for the notes. */
  what: (p: Params) => string
  params: Params
  /** A shunt reference with two pins (K and A): its REF is its cathode. */
  twoPin?: boolean
  /** A comparator whose output transistor's emitter is a pin of its own (the LM311's GND): the output switches to it, not to V-. */
  emitter?: boolean
}

/** A two-digit voltage code ("33" is 3.3 V, "50" 5 V, "18" 1.8 V) or a written one ("3.3", "3V3", "5"). */
const codeVolts = (code: string) => (/^\d[Vv]\d$/.test(code) ? Number(code.replace(/v/i, ".")) : code.includes(".") || code.length === 1 ? Number(code) : Number(code) / 10)

const ldo = (vset: number, vdo: number, rdo: number, ilim: number, iq: number): Family => ({
  model: "cb_ldo",
  params: { vset, vdo, rdo, ilim, iq },
  what: (p) => `${p.vset} V regulator: ${p.vdo ? `${p.vdo} V` : `${Math.round(p.rdo * 1000)} mV per amp`} dropout, ${p.ilim} A limit`,
})
const adjustable = (vdo: number, ilim: number, iadj: number): Family => ({
  model: "cb_ladj",
  params: { vref: 1.25, vdo, rdo: 0.2, ilim, iadj },
  what: (p) => `adjustable regulator: 1.25 V from OUT to ADJ, ${p.vdo} V dropout, ${p.ilim} A limit`,
})
const opamp = (gbw: number, sr: number, dhi: number, dlo: number, iq: number, a0 = 1e5): Family => ({
  model: "cb_opamp",
  params: { a0, gbw, sr, dhi, dlo, rout: 50, iq },
  what: (p) => `op-amp: ${p.gbw / 1e6} MHz gain-bandwidth, ${p.sr / 1e6} V/µs, output from ${p.dlo} V over V− to ${p.dhi} V under V+`,
})
const timer = (cmos: boolean): Family => ({
  model: "cb_555",
  params: cmos ? { live: 1, dhi: 0.05, rdiv: 100e3, rout: 50, rdis: 30, iq: 1e-4 } : { live: 1, dhi: 1.5, rdiv: 5e3, rout: 10, rdis: 15, iq: 3e-3 },
  what: () => `${cmos ? "CMOS " : ""}555 timer: the operating point shows it at rest (output low); a transient shows it run`,
})
const negative = (vset: number, vdo: number, ilim: number, iq: number): Family => ({
  model: "cb_nldo",
  params: { vset, vdo, ilim, iq },
  what: (p) => `-${p.vset} V regulator: ${p.vdo} V dropout, ${p.ilim} A limit`,
})
const negativeAdjustable = (ilim: number): Family => ({
  model: "cb_nladj",
  params: { vref: 1.25, vdo: 2, ilim, iadj: 65e-6 },
  what: (p) => `negative adjustable regulator: 1.25 V from ADJ down to OUT, ${p.ilim} A limit, 2 V dropout assumed (the datasheet specifies 3 V in to out)`,
})
/** A shunt reference: `vref` from REF to A, `ohms` its dynamic impedance, `ilim` the most it sinks. A two-pin one has REF on K. */
const shunt = (vref: number, ohms: number, ilim: number, twoPin: boolean): Family => ({
  model: "cb_431",
  twoPin,
  params: { vref, gm: 1 / ohms, ilim, vmin: 0.8 * vref },
  what: (p) => (twoPin ? `${p.vref} V shunt reference, sinking up to ${p.ilim * 1000} mA` : `shunt reference: ${p.vref} V from REF to A, sinking up to ${p.ilim * 1000} mA`),
})
/** An LM4040's voltage from its part number: "-2.5", "-4.1" (4.096 V), or TI's two-digit code (B25 is 2.5 V, 41 is 4.096 V). */
const LM4040_CODES: Record<string, number> = { "20": 2.048, "25": 2.5, "30": 3, "41": 4.096, "50": 5, "82": 8.192, "10": 10, "2": 2.048, "2.0": 2.048, "4.1": 4.096, "8.2": 8.192 }
const lm4040Volts = (written: string | undefined, code: string | undefined) => {
  const key = code ?? written
  return key === undefined ? NaN : (LM4040_CODES[key] ?? Number(key))
}
const opto = (ctr: number, range: string): Family => ({
  model: "cb_opto",
  params: { ctr },
  what: (p) => `optocoupler: ${Math.round(p.ctr * 100)} % current transfer ratio assumed (datasheets give ${range})`,
})

/**
 * Part numbers by family, tried in order on each of a part's texts: the first that matches gives the model. A regulator's
 * voltage is read from its part number (AMS1117-3.3, LD1117S33, MCP1700-3302, XC6206P332, L7805).
 */
const FAMILIES: [RegExp, (m: RegExpExecArray, pins: string[]) => Family | null][] = [
  // Exar's SPX1117M3-L-3-3 or SPX1117M3-3.3: its voltage after the package code (M3) and an optional -L; none is the adjustable one.
  [/\bSPX1117[A-Z]*\d?(?:-L)?(?:-(\d)[.-](\d))?/i, (m, pins) => (m[1] ? ldo(Number(`${m[1]}.${m[2]}`), 1.1, 0.1, 0.8, 5e-3) : pins.includes("ADJ") && !pins.includes("GND") ? adjustable(1.1, 0.8, 60e-6) : null)],
  // The 1117s: AMS1117-3.3, LM1117MP-3.3, LD1117S33TR, TLV1117-33, AP1117D50, NCP1117ST33, AZ1117CH2-3.3 (a package digit
  // before the dash). -ADJ is the adjustable one; with no voltage written, so is one whose symbol has an ADJ pin and no GND, and
  // another text of the part may still say its voltage. onsemi's NCP1117 12 is 12 V (NCP1117ST12T3G), not 1.2.
  [/\b(AMS|LM|LD|TLV|AP|AZ|NCP|BL)1117[A-Z]*(?:\d(?=-))?[-_]?(ADJ|\d\.\d{1,2}|\dV\d|\d{2}(?!\d)|\d(?![\d.V]))?/i, (m, pins) => {
    if (m[2] && !/adj/i.test(m[2])) return ldo(m[1].toUpperCase() === "NCP" && m[2] === "12" ? 12 : codeVolts(m[2]), 1.1, 0.1, m[1].toUpperCase() === "LD" ? 0.8 : 1, 5e-3)
    return m[2] || (pins.includes("ADJ") && !pins.includes("GND")) ? adjustable(1.1, 1, 60e-6) : null
  }],
  [/\bAP2112[A-Z]*-(\d\.\d|\dV\d)/i, (m) => ldo(codeVolts(m[1]), 0, 0.42, 0.8, 55e-6)],
  [/\bMCP1700[A-Z]*-?(\d{2})/i, (m) => ldo(codeVolts(m[1]), 0, 0.71, 0.4, 1.6e-6)],
  [/\bXC620[0-9]P?(\d{2})/i, (m) => ldo(codeVolts(m[1]), 0, 2.5, 0.3, 1e-6)],
  [/\bME6211[A-Z]?(\d{2})/i, (m) => ldo(codeVolts(m[1]), 0, 1, 0.6, 40e-6)],
  [/\bHT7([35])(\d{2})/i, (m) => ldo(codeVolts(m[2]), 0, 2, m[1] === "3" ? 0.25 : 0.1, 4e-6)],
  [/\bRT9013-(\d{2})/i, (m) => ldo(codeVolts(m[1]), 0, 0.5, 0.75, 25e-6)],
  [/\bMIC5(?:219|205|504)-(\d\.\d{1,2}|\dV\d)/i, (m) => ldo(codeVolts(m[1]), 0, 1, 0.7, 1e-4)],
  [/\bSPX3819[A-Z0-9]*-L-(\d)-(\d)/i, (m) => ldo(Number(`${m[1]}.${m[2]}`), 0, 0.7, 0.8, 9e-5)],
  [/\bAP7361[A-Z]*-(\d{2})/i, (m) => ldo(codeVolts(m[1]), 0, 0.36, 1.5, 6e-5)],
  // LP2985-10 (TI) and -10.0 (KiCad) are 10 V; LP2985-33 is 3.3 V.
  [/\bLP298[05][A-Z]*-(\d{1,2}\.\d|\d{2})/i, (m) => ldo(m[1] === "10" ? 10 : codeVolts(m[1]), 0, 1.85, 0.35, 8.5e-4)],
  [/\bTLV7(?:00|02|05|33|55)(\d{2})/i, (m) => ldo(codeVolts(m[1]), 0, 0.9, 0.3, 3.5e-5)],
  // 78xx: L7805, LM7812, MC78L05, 78M33; the code is whole volts.
  [/\b(?:L|LM|MC|UA|KA|NJM|AN|CJ)?78(L|M)?(05|06|08|09|10|12|15|18|24|33)(?!\d)/i, (m) => {
    const size = (m[1] ?? "").toUpperCase()
    return ldo(m[2] === "33" ? 3.3 : Number(m[2]), size === "L" ? 1.7 : 2, 0, size === "L" ? 0.14 : size === "M" ? 0.7 : 1.5, size === "L" ? 3e-3 : 5e-3)
  }],
  [/\bLM317(L|M)?/i, (m) => {
    const size = (m[1] ?? "").toUpperCase()
    return adjustable(1.5, size === "L" ? 0.2 : size === "M" ? 0.7 : 1.5, 50e-6)
  }],
  // 79xx, negative: L7905, MC7912, LM79L05, MC79M15 (ST's and onsemi's datasheets: 1.1 to 1.4 V dropout at 1 A, 1.7 V for the
  // 79L at 40 mA, 1.1 V for the 79M at 500 mA; 3 to 6 mA quiescent). LM337, adjustable (TI: 2.2 A limit, 65 µA from ADJ).
  [/\b(?:L|LM|MC|UA|KA|NJM|AN|CJ)?79(L|M)?(05|06|08|09|10|12|15|18|24)(?!\d)/i, (m) => {
    const size = (m[1] ?? "").toUpperCase()
    const vset = Number(m[2])
    return size === "L" ? negative(vset, 1.7, 0.14, 3e-3) : size === "M" ? negative(vset, 1.1, 0.7, 4.3e-3) : negative(vset, 1.4, 1.5, 4.3e-3)
  }],
  [/\bLM337(L|M)?(?!\d)/i, (m) => negativeAdjustable(m[1]?.toUpperCase() === "L" ? 0.2 : m[1]?.toUpperCase() === "M" ? 0.7 : 2.2)],
  // Shunt references (TI's datasheets): the TL431 family (2.495 V, 0.2 Ω, 100 mA), TLV431 and LMV431 (1.24 V, 0.25 Ω, 15 mA),
  // and two-pin ones: LM4040 (2.048 to 10 V, 0.3 Ω, 15 mA), LM4041-1.2 (1.225 V), LM385 (1.235 or 2.5 V, 0.4 Ω, 20 mA).
  // An adjustable LM4041 or LM385 has no model: its feedback isn't the TL431's.
  // ST's TS431 and the AZ432, AS432 and CJ432 are 1.24 V parts; the TL432 is the TL431 in another pinout.
  [/\b(?:TLV|LMV|TS)431(?!\d)|\b(?:AZ|AS|CJ)432(?!\d)/i, () => shunt(1.24, 0.25, 0.015, false)],
  [/\b(?:TL|KA|AZ|ATL|NCP|SC|LM|AS|CJ)431(?!\d)|\bTL432(?!\d)/i, () => shunt(2.495, 0.2, 0.1, false)],
  [/\bLM4040[A-Z0-9]*?(?:-(\d{1,2}(?:\.\d{1,3})?)(?![\d.])|(20|25|30|41|50|82|10)(?=[A-Z]|$))/i, (m) => {
    const v = lm4040Volts(m[1], m[2])
    return Number.isFinite(v) && v > 1 && v <= 10 ? shunt(v, 0.3, 0.015, true) : null
  }],
  // TI writes them LM4041CIM3-1.2, LM4041B12IDBZR, LM385LP-2-5, LM385BLP-1-2.
  [/\bLM4041[A-Z0-9]*?(?:-1[.-]2|12(?=[A-Z]|$))/i, () => shunt(1.225, 0.3, 0.012, true)],
  [/\bLM[123]85[A-Z0-9]*?-(1[.-]2|2[.-]5)/i, (m) => shunt(m[1].startsWith("1") ? 1.235 : 2.5, 0.4, 0.02, true)],
  // 555s: NE555, NA555, SE555, LM555, MC1455; ICM7555, TLC555, LMC555, TS555 are CMOS. The 556 (two in one) has no model.
  [/\b(ICM7|TLC|LMC|TS|ALD7?)555/i, () => timer(true)],
  [/\b(?:NE|NA|SA|SE|LM|KA|UA)?555(?!\d)|\bMC1455/i, () => timer(false)],
  // Comparators (open collector): LM393, LM339, LM2903, LM2901, LM293, LM239. The LM311 (and LM211, LM111) switches its
  // output to its own GND pin, the emitter of its output transistor, which its symbol names before V- (TI: 50 mA, 5.1 mA supply).
  [/\bLM(?:393|339|2903|2901|293|239|193|139)(?!\d)/i, () => ({ model: "cb_cmp", params: { isink: 0.016, iq: 4e-4 }, what: () => "comparator: open collector, sinks up to 16 mA" })],
  [/\bLM[123]11(?!\d)/i, () => ({ model: "cb_cmp", params: { isink: 0.05, iq: 5.1e-3 }, emitter: true, what: () => "comparator: open collector to its GND pin, sinks up to 50 mA; strobe and balance left open" })],
  // Op-amps, by family, with their makers' typical numbers (gain-bandwidth, slew, how near each rail the output gets, supply
  // current per amplifier).
  [/\bLMV(?:321|358|324|931|932|934)|\bMCP6(?:00[124]|L0[124])|\bOPA(?:2|4)?344|\bTSV91[124]/i, () => opamp(1e6, 0.6e6, 0.02, 0.02, 1e-4)],
  [/\bOPA(?:2|4)?340/i, () => opamp(5.5e6, 6e6, 0.01, 0.01, 7.5e-4)],
  [/\bMCP60[1248](?!\d)/i, () => opamp(2.8e6, 2.3e6, 0.02, 0.015, 2.3e-4)],
  [/\bMCP602[1-4]/i, () => opamp(10e6, 7e6, 0.02, 0.015, 1e-3)],
  [/\bTLV906[124]/i, () => opamp(10e6, 6.5e6, 0.02, 0.02, 5.4e-4)],
  [/\bTLV900[124]/i, () => opamp(1e6, 2e6, 0.01, 0.01, 6e-5)],
  [/\bTLV237[1-4]/i, () => opamp(3e6, 2.4e6, 0.07, 0.05, 5.5e-4)],
  [/\bLMC648[24]/i, () => opamp(1.5e6, 1.3e6, 0.1, 0.1, 5e-4)],
  [/\bOPA[24]?333/i, () => opamp(350e3, 0.16e6, 0.03, 0.03, 1.7e-5)],
  [/\bOPA[24]?365/i, () => opamp(50e6, 25e6, 0.01, 0.01, 4.6e-3)],
  [/\bOPA[24]?376/i, () => opamp(5.5e6, 2e6, 0.04, 0.04, 7.6e-4)],
  [/\bOPA[24]?197/i, () => opamp(10e6, 20e6, 0.095, 0.095, 1e-3)],
  [/\bOPA161[12]/i, () => opamp(40e6, 27e6, 0.2, 0.2, 3.6e-3)],
  [/\bOPA167[89]/i, () => opamp(16e6, 9e6, 0.8, 0.8, 2e-3)],
  [/\bLM4562|\bLME4972\d/i, () => opamp(55e6, 20e6, 0.9, 0.9, 5e-3)],
  [/\bOP0?7(?!\d)/i, () => opamp(0.6e6, 0.3e6, 2, 2, 2.7e-3, 4e5)],
  [/\bCA3140/i, () => opamp(4.5e6, 9e6, 2, 0.6, 4e-3)],
  [/\bTS91[24](?!\d)/i, () => opamp(1e6, 0.7e6, 0.05, 0.04, 2.3e-4)],
  [/\bAD860[568]/i, () => opamp(10e6, 5e6, 0.02, 0.02, 1e-3)],
  [/\bAD854[124]/i, () => opamp(1e6, 0.9e6, 0.035, 0.025, 4.5e-5)],
  [/\bLM(?:358|324|2904|2902|158|258|321|224)(?!\d)/i, () => opamp(1e6, 0.3e6, 1.5, 0.01, 3.5e-4)],
  [/\bTL0(?:7|8)[124](?!\d)|\bLF(?:353|412)/i, () => opamp(3e6, 13e6, 1.5, 1.5, 1.4e-3, 2e5)],
  [/\bTL06[124](?!\d)/i, () => opamp(1e6, 3.5e6, 1.5, 1.5, 2e-4, 2e5)],
  [/\b(?:NE|SA)553[24]|\bLM833/i, () => opamp(10e6, 9e6, 2, 2, 4e-3)],
  [/\b(?:RC|NJM|JRC)?4558(?!\d)/i, () => opamp(3e6, 1.7e6, 1.5, 1.5, 2.5e-3)],
  [/\b(?:UA|LM|MC)741(?!\d)/i, () => opamp(1e6, 0.5e6, 1.5, 1.5, 1.7e-3, 2e5)],
  [/\bOPA[24]?134/i, () => opamp(8e6, 20e6, 1, 1, 4e-3, 1e6)],
  // Phototransistor optocouplers.
  [/\b(?:K?PC|EL|LTV-?|FOD|CT)8[1-4]7|\b(?:PC|EL|LTV-?)357|\bSFH617|\bTLP(?:185|291|281)/i, () => opto(1, "50 to 600 %")],
  [/\b4N(25|26|27|28|35|36|37)\b|\bCNY17/i, (m) => opto(m[1] && Number(m[1]) < 30 ? 0.5 : 1, m[1] && Number(m[1]) < 30 ? "20 % and up" : "100 % and up")],
]

/**
 * Chips met on real boards that have no model, and why, said instead of "no model" (the owner's call, December 2026: these
 * cost more than they give). What they power still runs from their output net's name, or from a source set on it.
 */
const NOT_SIMULATED: [RegExp, string][] = [
  [/\b(?:NE|NA|SA|SE|LM|ICM7|TLC|LMC)?556(?!\d)/i, "a dual 555 (556), no model here (a maker's model can be added in the Simulation panel)"],
  [/\bMCP738[34]\d|\bTP405[46]|\bLTC4054|\bBQ2407\d|\bBQ2405\d/i, "a battery charger, not simulated (its output net's name or a source set there powers what it feeds)"],
  [
    /\bLM25(?:96|76|75)|\bLM2577|\bMT3608|\bMP1584|\bMP23(?:07|15)|\bXL(?:4015|6009|1509)|\bSX1308|\bMC34063|\bAP3012|\bTPS(?:54|56|61|62|63)\d{3}|\bRT8059|\bSY8089|\bAOZ12\d\d/i,
    "a switching regulator, not simulated: it switches at kHz to MHz (its output net's name or a source set there powers what it feeds)",
  ],
  [/\bLM13[67]00|\bCA3080|\bNE5517/i, "a transconductance amplifier (OTA), no model here (a maker's model can be added in the Simulation panel)"],
]

/**
 * An op-amp of KiCad's op-amp library with no family above: typical numbers for a general-purpose part, the output reaching a
 * rail only when its symbol's description says rail-to-rail, and said as assumed.
 */
function genericOpamp(description: string): Family {
  // "Rail-to-rail input" alone says nothing of the output.
  const rail = /rail[- ]to[- ]rail|\bRRI?O\b/i.test(description) && !/rail[- ]to[- ]rail input(?![- ]*(?:\/|and|&)[- ]*output)/i.test(description)
  const family = opamp(1e6, 1e6, rail ? 0.05 : 1.5, rail ? 0.05 : 1.5, 1e-3)
  return { ...family, what: (p) => `op-amp with no datasheet numbers here: ${family.what(p).replace(/^op-amp: /, "")} assumed` }
}

/**
 * The family a part's texts name, and the text that named it. The texts are tried in order (value, part numbers, then the
 * symbol it was drawn with): an HT7550 drawn with KiCad's MCP1700 symbol is an HT7550. `pins` are its pin names, as `norm` writes them.
 */
function familyOf(texts: string[], pins: string[]): { family: Family; name: string } | null {
  for (const t of texts) {
    for (const [re, make] of FAMILIES) {
      const m = re.exec(t)
      const family = m && make(m, pins)
      if (family) return { family, name: m[0] }
    }
  }
  return null
}

const ROLE_NAMES = {
  in: ["VI", "VIN", "IN", "INPUT"],
  out: ["VO", "VOUT", "OUT", "OUTPUT"],
  gnd: ["GND", "GNDADJ", "ADJGND", "VSS", "COM", "GNDTAB"],
  adj: ["ADJ", "ADJUST", "ADJGND", "GNDADJ"],
  en: ["EN", "CE", "SHDN", "ONOFF", "ON", "ENABLE", "SD"],
  vp: ["V+", "VCC", "VDD", "VS+", "+VS", "VCC+", "VPOS", "V+IN"],
  vn: ["V-", "VEE", "VSS", "GND", "VS-", "-VS", "VCC-", "VNEG"],
  trig: ["TR", "TRIG", "TRIGGER", "TRG"],
  q555: ["Q", "OUT", "OUTPUT", "O"],
  rst: ["R", "RST", "RESET", "RES"],
  ctrl: ["CV", "CONT", "CTRL", "CONTROL", "CON", "VC"],
  thr: ["THR", "THRES", "THRESH", "THRESHOLD", "TH"],
  dis: ["DIS", "DISCH", "DISCHARGE"],
  ref: ["REF", "VREF", "R"],
  // A shunt reference's cathode and anode: its + is its cathode (a diode's + is its anode).
  refK: ["K", "CATHODE", "CAT", "KA", "+"],
  refA: ["A", "ANODE", "AN", "-"],
  // The emitter of a comparator's output transistor, as the LM311 names it.
  emit: ["GND", "EMIT", "EMITTER", "E"],
  a: ["A", "ANODE", "AN", "+"],
  k: ["K", "CATHODE", "CAT", "KA", "-"],
  c: ["C", "COLLECTOR", "COL"],
  e: ["E", "EMITTER", "EM"],
} as const

/** The first pin whose name is one of `names`. */
const pinNamed = (pins: PinDef[], names: readonly string[]) => pins.find((p) => namedPin(p) && names.includes(plainPin(p.name)))?.number ?? null

/** Pinouts of KiCad's own optocoupler symbols, whose pins have no names (`Isolator:PC817`): the symbol's documented pinout. */
const KICAD_OPTO_PINS: [RegExp, Record<Port<"cb_opto">, string>][] = [
  // Single channels only: a dual or quad (LTV-827, LTV-847, TLP291-4) has its second LED on 3 and 4.
  [/^Isolator:(?:PC817|EL817|LTV-?817|FOD817|KPC817|PC357|EL357N?|LTV-357T|SFH617A-\d|TLP291(?!-))/i, { a: "1", k: "2", e: "3", c: "4" }],
  [/^Isolator:TLP185/i, { a: "1", k: "3", e: "4", c: "6" }],
  [/^Isolator:(?:4N2[5-8]|4N3[5-7]|CNY17-\d)/i, { a: "1", k: "2", e: "4", c: "5" }],
]

/** A KiCad library id, with a rescued copy read as its original: `proj-rescue:PC817-Isolator` is `Isolator:PC817`. */
function kicadLibId(libId: string | undefined): string | undefined {
  const rescued = libId && /^[^:]*-rescue:(.+)-([^-]+)$/.exec(libId)
  return rescued ? `${rescued[2]}:${rescued[1]}` : libId
}

/**
 * What a chip no family names is: a reason it isn't simulated (one of `NOT_SIMULATED`, or a part number that gives no voltage),
 * a general op-amp when KiCad's op-amp library drew it or its symbol says it is one, or null (no model).
 */
function unknownChip(texts: string[], part: PartDef, libId: string | undefined): { family: Family; name: string } | { skip: string } | null {
  const reason = NOT_SIMULATED.find(([re]) => texts.some((t) => re.test(t)))?.[1]
  if (reason) return { skip: reason }
  if (texts.some((t) => /\b[A-Z]{0,4}1117/i.test(t))) return { skip: "a 1117 regulator whose part number gives no output voltage" }
  if (texts.some((t) => /\bLM4040/i.test(t))) return { skip: "an LM4040 whose part number gives no voltage" }
  if (kicadLibId(libId)?.startsWith("Amplifier_Operational:") || /\boperational amplifier|\bop[- ]?amps?\b/i.test(part.description)) return { family: genericOpamp(part.description), name: texts[0] }
  return null
}

/** One instance of a subcircuit: its ports as the part's pin numbers (null: not on any pin), and which output to meter. */
export interface ChipUnit {
  ports: (string | null)[]
  /** The port index whose current is reported (out of the chip), and the pin's name to report it by. */
  metered?: { port: number; pin: string }
  /** The port index of an output that powers its net (a regulator's): its net's name gives no supply of its own. */
  drives?: number
  /** The port index of a regulator's input, to say when nothing powers it. */
  input?: number
}

export type ChipPlan = { model: ChipModel; params: Params; name: string; what: string; units: ChipUnit[] } | { skip: string }

/**
 * The model a chip is simulated with and how its pins meet the model's ports, or why it can't be (`skip`), or null when no
 * family matches (the chip has no model). `libId` is the KiCad symbol it was drawn from, where known.
 */
export function chipPlan(part: PartDef, c: ComponentInstance, libId: string | undefined): ChipPlan | null {
  const symbolName = libId?.slice(libId.indexOf(":") + 1)
  const texts = [c.props.value, c.props.mpn, c.props["Part Number"], c.props.MPN, part.mpn, part.name, symbolName].filter((t): t is string => !!t)
  const found = familyOf(texts, part.pins.filter(namedPin).map((p) => plainPin(p.name))) ?? unknownChip(texts, part, libId)
  if (!found || "skip" in found) return found
  const { family, name } = found
  const what = family.what(family.params)
  const plan = (units: ChipUnit[]): ChipPlan => ({ model: family.model, params: family.params, name, what, units })
  const pins = part.pins
  const unresolved = (roles: string) => ({ skip: `${name}: its symbol doesn't name the ${roles} pins, so they can't be told apart` })

  switch (family.model) {
    case "cb_ldo": {
      const [vin, out, gnd] = [pinNamed(pins, ROLE_NAMES.in), pinNamed(pins, ROLE_NAMES.out), pinNamed(pins, ROLE_NAMES.gnd)]
      if (!vin || !out || !gnd) return unresolved("input, output and ground")
      // An enable pin left open is taken as on, and said; one wired is followed.
      const en = pinNamed(pins, ROLE_NAMES.en)
      return plan([{ ports: [vin, out, gnd, en], metered: { port: 1, pin: pinName(pins, out) }, drives: 1, input: 0 }])
    }
    case "cb_ladj":
    case "cb_nladj":
    case "cb_nldo": {
      // The third port is the adjust pin, or a fixed 79xx's ground.
      const third = family.model === "cb_nldo" ? "gnd" : "adj"
      const [vin, out, ref] = [pinNamed(pins, ROLE_NAMES.in), pinNamed(pins, ROLE_NAMES.out), pinNamed(pins, ROLE_NAMES[third])]
      if (!vin || !out || !ref) return unresolved(`input, output and ${third === "gnd" ? "ground" : "adjust"}`)
      return plan([{ ports: [vin, out, ref], metered: { port: 1, pin: pinName(pins, out) }, drives: 1, input: 0 }])
    }
    case "cb_431": {
      const [k, a] = [pinNamed(pins, ROLE_NAMES.refK), pinNamed(pins, ROLE_NAMES.refA)]
      // A two-pin reference is the shunt with REF on K; a TL431 names its REF pin.
      const ref = family.twoPin ? k : pinNamed(pins, ROLE_NAMES.ref)
      if (!k || !a || !ref) return unresolved("cathode, anode and reference")
      // The cathode is held at the reference's voltage: its net's name gives no supply against it.
      return plan([{ ports: [k, ref, a], metered: { port: 0, pin: pinName(pins, k) }, drives: 0 }])
    }
    case "cb_555": {
      const role = (r: keyof typeof ROLE_NAMES) => pinNamed(pins, ROLE_NAMES[r])
      const [gnd, trig, out, rst, ctrl, thr, dis, vcc] = [role("gnd"), role("trig"), role("q555"), role("rst"), role("ctrl"), role("thr"), role("dis"), role("vp")]
      if (!gnd || !trig || !out || !thr || !vcc) return unresolved("supply, trigger, threshold and output")
      return plan([{ ports: [gnd, trig, out, rst, ctrl, thr, dis, vcc], metered: { port: 2, pin: pinName(pins, out) }, drives: 2 }])
    }
    case "cb_opto": {
      const byName = { a: pinNamed(pins, ROLE_NAMES.a), k: pinNamed(pins, ROLE_NAMES.k), c: pinNamed(pins, ROLE_NAMES.c), e: pinNamed(pins, ROLE_NAMES.e) }
      const id = kicadLibId(libId)
      const pinout = byName.a && byName.k && byName.c && byName.e ? byName : id ? KICAD_OPTO_PINS.find(([re]) => re.test(id))?.[1] : undefined
      if (!pinout) return { skip: `${name}: its pins have no names to tell the LED's from the transistor's` }
      if (!["a", "k", "c", "e"].every((r) => pins.some((p) => p.number === pinout[r as Port<"cb_opto">]))) return { skip: `${name}: its symbol has none of the pins its pinout names` }
      return plan([{ ports: [pinout.a, pinout.k, pinout.c, pinout.e] }])
    }
    case "cb_opamp":
    case "cb_cmp": {
      const found = amplifiersOf(part)
      if (typeof found === "string") return { skip: `${name}: ${found}` }
      // The LM311's output goes to its GND pin, wherever the symbol lists it among its pins.
      const emitter = family.emitter ? pinNamed(pins, ROLE_NAMES.emit) : null
      if (family.emitter && !emitter) return { skip: `${name}: its symbol doesn't name the GND (emitter) pin its output switches to` }
      const amps = emitter ? { ...found, vn: emitter } : found
      return plan(amps.units.map((u) => ({ ports: [u.inp, u.inn, u.out, amps.vp, amps.vn], metered: { port: 2, pin: pinName(pins, u.out) }, ...(family.model === "cb_opamp" && { drives: 2 }) })))
    }
  }
}

const pinName = (pins: PinDef[], number: string) => {
  const p = pins.find((x) => x.number === number)
  return p && namedPin(p) ? p.name : number
}

/** A pin of an op-amp or comparator by its name: its role and its channel (A or 1 is 1). Null for a name that is neither. */
function amplifierPin(name: string): { role: "out" | "inp" | "inn"; channel: number } | { role: "vp" | "vn" } | null {
  const n = plainPin(name)
  if ((ROLE_NAMES.vp as readonly string[]).includes(n)) return { role: "vp" }
  if ((ROLE_NAMES.vn as readonly string[]).includes(n)) return { role: "vn" }
  const role = /OUT/.test(n) ? "out" : /\+|NONINV/.test(n) ? "inp" : /-|INV/.test(n) ? "inn" : null
  if (!role) return null
  // Microchip's VOUTA, VINA+ and VINA- are OUTA, INA+ and INA-; a maker's A_OUTPUT and A_-INPUT, OUTA and INA-.
  const rest = n.replace(/V?OUTPUT|V?OUT|NONINV|INV|INPUT|V?IN|[+-]/g, "")
  if (rest === "") return { role, channel: 0 }
  if (/^[1-4]$/.test(rest)) return { role, channel: Number(rest) }
  if (/^[A-D]$/.test(rest)) return { role, channel: rest.charCodeAt(0) - 64 }
  return null
}

type Amplifiers = { vp: string; vn: string; units: { inp: string; inn: string; out: string }[] }

/** Every dual (8 pins) and quad (14 pins) op-amp and comparator of the usual pinout, by pin number: each amplifier's +, − and output, then V+ and V−. */
const STANDARD_PINOUTS = [
  { pins: 8, units: [["3", "2", "1"], ["5", "6", "7"]], vp: "8", vn: "4" },
  { pins: 14, units: [["3", "2", "1"], ["5", "6", "7"], ["10", "9", "8"], ["12", "13", "14"]], vp: "4", vn: "11" },
].map((std) => ({ ...std, units: std.units as [string, string, string][], numbers: Array.from({ length: std.pins }, (_, i) => String(i + 1)) }))

/**
 * A dual or quad drawn with + and − on its inputs but nothing that tells the amplifiers apart (two "+" in one piece) or its supply
 * pins unnamed (a schematic's own copy of an LME49720): the usual pinout, when every pin it names agrees with it. Null otherwise.
 */
function standardPinout(part: PartDef): Amplifiers | null {
  const byNumber = new Map(part.pins.map((p) => [p.number, p]))
  for (const std of STANDARD_PINOUTS) {
    const numbers = std.numbers
    // Its own pins, and at most a pad or no-connects besides.
    if (!numbers.every((n) => byNumber.has(n)) || part.pins.some((p) => !numbers.includes(p.number) && namedPin(p) && !/^(PAD|EP|EPAD|NC|DNC)$/.test(plainPin(p.name)))) continue
    const is = (number: string, ok: (name: string) => boolean) => {
      const p = byNumber.get(number)!
      return !namedPin(p) || ok(plainPin(p.name))
    }
    const inputs = std.units.every(([inp, inn]) => namedPin(byNumber.get(inp)!) && namedPin(byNumber.get(inn)!) && is(inp, (n) => n === "+" || amplifierPin(n)?.role === "inp") && is(inn, (n) => n === "-" || amplifierPin(n)?.role === "inn"))
    const outputs = std.units.every(([, , out]) => is(out, (n) => amplifierPin(n)?.role === "out"))
    const supplies = is(std.vp, (n) => (ROLE_NAMES.vp as readonly string[]).includes(n)) && is(std.vn, (n) => (ROLE_NAMES.vn as readonly string[]).includes(n))
    if (inputs && outputs && supplies) return { vp: std.vp, vn: std.vn, units: std.units.map(([inp, inn, out]) => ({ inp, inn, out })) }
  }
  return null
}

/**
 * The amplifiers in an op-amp's or comparator's symbol, each its inputs and output, and the supply pins they share. A symbol drawn
 * in units (KiCad's) gives each unit's pins: its + and −, and its output, the one pin of the unit that is neither (KiCad leaves
 * it unnamed). A symbol in one piece names its channels (1IN+, OUTA). Failing names, the usual dual or quad pinout
 * (`standardPinout`). A string says what can't be read.
 */
function amplifiersOf(part: PartDef): Amplifiers | string {
  const named = amplifiersByName(part)
  return typeof named === "string" ? (standardPinout(part) ?? named) : named
}

function amplifiersByName(part: PartDef): Amplifiers | string {
  const vp = pinNamed(part.pins, ROLE_NAMES.vp)
  const vn = pinNamed(part.pins, ROLE_NAMES.vn)
  if (!vp || !vn) return "its symbol doesn't name the supply pins (V+ and V−)"
  const found: { inp: string; inn: string; out: string }[] = []
  const symbols = part.units?.symbols
  if (symbols && part.units!.count > 1) {
    for (let u = 1; u <= part.units!.count; u++) {
      const inUnit = new Set((symbols[`${u}:1`]?.ports ?? []).map((p) => p.pin))
      const pins = part.pins.filter((p) => inUnit.has(p.number) && p.number !== vp && p.number !== vn)
      const inp = pins.find((p) => plainPin(p.name) === "+" || amplifierPin(p.name)?.role === "inp")
      const inn = pins.find((p) => plainPin(p.name) === "-" || amplifierPin(p.name)?.role === "inn")
      if (!inp && !inn) continue
      const rest = pins.filter((p) => p !== inp && p !== inn)
      const out = rest.find((p) => amplifierPin(p.name)?.role === "out") ?? (rest.length === 1 ? rest[0] : undefined)
      if (!inp || !inn || !out) return `its unit ${u} doesn't name its inputs and output`
      found.push({ inp: inp.number, inn: inn.number, out: out.number })
    }
  } else {
    const channels = new Map<number, { inp?: string; inn?: string; out?: string }>()
    for (const p of part.pins) {
      const read = namedPin(p) ? amplifierPin(p.name) : null
      if (!read || !("channel" in read)) continue
      const ch = channels.get(read.channel) ?? {}
      ch[read.role] ??= p.number
      channels.set(read.channel, ch)
    }
    // A single amplifier whose symbol leaves its output unnamed (KiCad's LM741, MCP6001): the one unnamed pin.
    const unnamed = part.pins.filter((p) => !namedPin(p))
    const only = channels.size === 1 ? [...channels.values()][0] : undefined
    if (only && !only.out && unnamed.length === 1) only.out = unnamed[0].number
    for (const [, ch] of [...channels].sort(([a], [b]) => a - b)) {
      if (!ch.inp || !ch.inn || !ch.out) return "its symbol doesn't name each amplifier's inputs and output"
      found.push({ inp: ch.inp, inn: ch.inn, out: ch.out })
    }
  }
  if (!found.length) return "its symbol doesn't name the amplifier's inputs and output"
  return { vp, vn, units: found }
}

/** The library symbol a project part was drawn from (`Device:R`, `Isolator:PC817`), where it says: some pinouts only the symbol gives. */
export function libIdOf(project: Project, partId: string): string | undefined {
  const source = project.parts?.find((p) => p.id === partId)?.source
  return source?.imported?.libId ?? source?.database?.key ?? source?.file?.symbol ?? undefined
}
