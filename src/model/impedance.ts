import { boardStackRows, copperLayers, layerLabel } from "./stack"
import type { BoardStack, CopperLayer, StackRow } from "./types"

// #432: the characteristic impedance of a track, and the width (and a pair's gap) for a target, from closed forms, on the geometry the board's
// stackup gives: the dielectric between the track and the copper layers next to it (its reference planes), the copper's thickness, and for an
// outer layer the solder mask over it. All lengths in mm, impedances in ohms. Tracks are taken square (a fab's etch leaves them narrower on top).
//
//  - Microstrip: Hammerstad and Jensen, "Accurate Models for Microstrip Computer-Aided Design" (IEEE MTT-S 1980), with their correction for
//    the strip's thickness: within 0.6 % of a field solve.
//  - A coating (solder mask, or the dielectric over an embedded track) fills part of the air round the strip: it adds (εc − 1) times the line's
//    air share (1 − q, q its filling factor) times 1 − exp(−2.3 c / (h^0.69 w^0.31)), c its thickness (the mean of over the strip and beside it).
//    The form is the editor's own, fitted to a field solve of conformal masks and planar covers: a mask acts on the fringing near the strip, not
//    in proportion to c / h as Wadell's embedded-microstrip blend has it (that blend read up to 5 % high under a mask, 9 % on a thin cover).
//  - Stripline: Wheeler's formula with his thickness correction ("Transmission-Line Properties of a Strip Line Between Parallel Planes", IEEE
//    MTT 1978), as Wadell and IPC-2141A give it, within 0.5 % of the exact solution. Off centre, between that (both planes at the nearer one's
//    distance) and a microstrip in the dielectric alone (the far plane gone), weighted as a line charge's potential between two planes changes
//    with the far plane: exact for a narrow strip, within 1 % for strips up to twice as wide as the nearer dielectric (3 % at four times). The
//    image method Wadell and IPC-2141A use (the two centred striplines in parallel) reads 7 % high on a 4-layer board's inner layer.
//  - Edge-coupled microstrip: Kirschning and Jansen, "Accurate Wide-Range Design Equations for the Frequency-Dependent Characteristic of
//    Parallel Coupled Microstrip Lines" (IEEE MTT 1984), static values, within 0.3 % of a field solve for strips of no thickness. Thickness:
//    each strip widens by part of a single strip's widening (Hammerstad and Jensen's), from half of it (the outer edge's) when the gap is tight to
//    all of it far apart, 1 − ½·exp(−0.167 (s/t)^0.65), as Jansen's even mode interpolates (his argument refitted to a field solve); the odd mode
//    adds the sidewalls' gap capacitance 2ε0·t/s (Garg and Bahl, "Characteristics of Coupled Microstriplines", IEEE MTT 1979), through the mask
//    where it fills the gap. Jansen's own terms (KiCad's calculator) read up to 14 % high on 1 oz copper 5 mil apart; these hold the odd mode
//    (the differential impedance) to 0.7 % bare and about 2 % under a mask, the even mode to 2.5 %.
//  - Edge-coupled stripline: Cohn's exact zero-thickness forms ("Shielded Coupled-Strip Transmission Line", IEEE MTT 1955) by the ratio of
//    complete elliptic integrals. Thickness as the coupled microstrip's, on capacitances: the single strip's increase (Wheeler's) less its
//    parallel-plate part takes the same fraction in the odd mode, 1 − ½·exp(−2.3 s/b) in the even, plus the odd mode's gap capacitance. Off
//    centre, each mode as the single stripline above, by the mode's line-charge potential (its own and its partner's). Within 2.5 % from 0.5 to
//    2 oz (Cohn's own thickness terms were 7 % off, 9 % off centre).
//
// Every form is checked in `tests/impedance.test.ts` against published values and a 2D field solve (finite volumes on a graded mesh, refined
// three times and extrapolated; within 0.05 % of Cohn's exact stripline and coupled stripline). A fab that makes impedance control fits the width
// to its own process from its own field solver.

/** The impedance of free space, as Hammerstad and Jensen take it. */
const ETA0 = 376.73

const sq = (x: number) => x * x
const coth = (x: number) => 1 / Math.tanh(x)

/** A line's capacitances per length over ε0 (with its dielectric, and in air) from its impedance and effective permittivity, and back. */
const capacitances = (z: number, eff: number) => ({ c: (ETA0 * Math.sqrt(eff)) / z, air: ETA0 / (z * Math.sqrt(eff)) })
const fromCapacitances = (c: number, air: number) => ({ z: ETA0 / Math.sqrt(c * air), eff: c / air })

// ---------- microstrip ----------

/** Hammerstad and Jensen's impedance of a zero-thickness microstrip in air, for u = w / h. */
function z01(u: number): number {
  const f = 6 + (2 * Math.PI - 6) * Math.exp(-((30.666 / u) ** 0.7528))
  return (ETA0 / (2 * Math.PI)) * Math.log(f / u + Math.sqrt(1 + sq(2 / u)))
}

/** Their effective permittivity of a zero-thickness microstrip. */
function effMs(u: number, er: number): number {
  const a = 1 + Math.log((u ** 4 + sq(u / 52)) / (u ** 4 + 0.432)) / 49 + Math.log(1 + (u / 18.1) ** 3) / 18.7
  const b = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053
  return (er + 1) / 2 + ((er - 1) / 2) * (1 + 10 / u) ** (-a * b)
}

/** The width a strip `t` thick behaves as, as a fraction of h (Hammerstad and Jensen's Δu1). */
function thicknessDu(u: number, th: number): number {
  if (th <= 0) return 0
  return (th / Math.PI) * Math.log(1 + (4 * Math.E) / (th * sq(coth(Math.sqrt(6.517 * u)))))
}

/** Their Δur: the widening in a dielectric of permittivity `er`. */
const thicknessDur = (u: number, th: number, er: number) => 0.5 * (1 + 1 / Math.cosh(Math.sqrt(Math.max(0, er - 1)))) * thicknessDu(u, th)

/** A coating: its thickness over the strip, its permittivity, and its thickness on the board beside the strip (`gap`, else the same). */
export interface Cover {
  thickness: number
  er: number
  gap?: number
}

/** How a coating fits the air round a strip: the fitted constants of `coated`. */
const COAT_K = 2.3
const COAT_H = 0.69

/**
 * A line's effective permittivity `eff` (on a dielectric of `er`, strip `w` wide over `h`) with a coating over it: the coating takes the place of
 * air near the strip, so it adds (εc − 1) times the air's share of the field, as far as its thickness reaches into it.
 */
function coated(eff: number, er: number, w: number, h: number, cover: Cover): number {
  const c = (cover.thickness + (cover.gap ?? cover.thickness)) / 2
  if (c <= 0) return eff
  const air = er > 1 ? 1 - (eff - 1) / (er - 1) : 1
  return eff + (cover.er - 1) * air * (1 - Math.exp((-COAT_K * c) / (h ** COAT_H * w ** (1 - COAT_H))))
}

export interface LineResult {
  z0: number
  /** The effective relative permittivity: the line's delay is √εeff / c. */
  eff: number
}

/**
 * A microstrip `w` wide and `t` thick on a dielectric `h` thick of permittivity `er` over its plane. `cover` is what lies over it (solder mask, or
 * the dielectric of an embedded track); absent or 0 thick is air.
 */
export function microstrip(g: { w: number; h: number; t: number; er: number; cover?: Cover }): LineResult {
  const u = g.w / g.h
  const du1 = thicknessDu(u, g.t / g.h)
  const dur = thicknessDur(u, g.t / g.h, g.er)
  const zr = z01(u + dur)
  const effR = effMs(u + dur, g.er)
  let eff = effR * sq(z01(u + du1) / zr)
  // Z0 √εeff is the line's impedance in air: what a coating changes is the permittivity alone.
  const zAir = (zr / Math.sqrt(effR)) * Math.sqrt(eff)
  if (g.cover && g.cover.thickness > 0) eff = coated(eff, g.er, g.w, g.h, g.cover)
  return { z0: zAir / Math.sqrt(eff), eff }
}

/** A microstrip's impedance in air, with its thickness: what a microstrip in a dielectric that fills all round it has, times √εr. */
const microstripAir = (w: number, h: number, t: number) => z01(w / h + thicknessDu(w / h, t / h))

// ---------- stripline ----------

/** Wheeler's symmetric stripline: a strip `w` wide and `t` thick centred between planes `b` apart. */
function wheeler(w: number, b: number, t: number, er: number): number {
  let wEff = w
  if (t > 0) {
    const x = t / b
    const m = 2 / (1 + ((2 / 3) * x) / (1 - x))
    const dw = (x / (Math.PI * (1 - x))) * (1 - 0.5 * Math.log(sq(x / (2 - x)) + ((0.0796 * x) / (w / b + 1.1 * x)) ** m))
    wEff = w + dw * (b - t)
  }
  const a = (4 * (b - t)) / (Math.PI * wEff)
  return ((ETA0 / (4 * Math.PI)) / Math.sqrt(er)) * Math.log(1 + a * (2 * a + Math.sqrt(sq(2 * a) + 6.27)))
}

/**
 * How the potential a line charge at `a` from one plane gives itself changes when the other plane is `b` from the first rather than gone, over
 * 2π: ln(sin(πa/b) / (πa/b)); 0 with the plane gone, ln(2/π) with the line half way.
 */
const selfOffset = (a: number, b: number) => {
  const x = (Math.PI * a) / b
  return Math.log(Math.sin(x) / x)
}

/** The same for the potential it gives a line `d` beside it at the same height. */
function mutualOffset(a: number, b: number, d: number): number {
  const sh = sq(Math.sinh((Math.PI * d) / (2 * b)))
  return 0.5 * Math.log((sh + sq(Math.sin((Math.PI * a) / b))) / sh) - 0.5 * Math.log((d * d + 4 * a * a) / (d * d))
}

/**
 * A line off centre between two planes: between `centred` (both planes at the nearer one's distance) and `alone` (the far plane gone), by how a
 * line charge's potential (`offset`) changes with the far plane, `a` from the nearer plane and `b` between them.
 */
const offCentre = (centred: number, alone: number, offset: (a: number, b: number) => number, a: number, b: number) =>
  alone + ((centred - alone) * offset(a, b)) / offset(a, 2 * a)

/**
 * A stripline `w` wide and `t` thick between two planes, `h1` of dielectric from it to one and `h2` to the other (each from the strip's face to the
 * plane). Equal heights are Wheeler's symmetric stripline; off centre, see `offCentre`.
 */
export function stripline(g: { w: number; h1: number; h2: number; t: number; er: number }): LineResult {
  const near = Math.min(g.h1, g.h2)
  const far = Math.max(g.h1, g.h2)
  const centred = wheeler(g.w, 2 * near + g.t, g.t, g.er)
  if (far - near < 1e-9) return { z0: centred, eff: g.er }
  const alone = microstripAir(g.w, near, g.t) / Math.sqrt(g.er)
  return { z0: offCentre(centred, alone, selfOffset, near + g.t / 2, near + far + g.t), eff: g.er }
}

// ---------- edge-coupled microstrip ----------

export interface PairResult {
  /** Odd and even mode impedances: a differential pair's is twice the odd, its common mode half the even. */
  odd: number
  even: number
  diff: number
  effOdd: number
  effEven: number
}

/** A zero-thickness microstrip's impedance with Hammerstad and Jensen's forms, for the coupled-line forms that build on it. */
const zMs = (u: number, er: number) => z01(u) / Math.sqrt(effMs(u, er))

/**
 * The share of a single strip's widening by its thickness that each strip of a pair `s` apart gets (`t` thick): half (its outer edge's) when the
 * gap is tight, where the inner edges face each other, all of it far apart. Jansen's even-mode interpolation with its argument fitted to a field
 * solve of pairs 0.3 to 2 h apart, 0.5 to 2 oz.
 */
const innerEdge = (s: number, t: number) => 1 - 0.5 * Math.exp(-0.167 * (s / t) ** 0.65)

/** Kirschning and Jansen's static even and odd modes of two zero-thickness strips `ue` and `uo` wide (over h), `gg` = s / h apart. */
function kirschningJansen(ue: number, uo: number, gg: number, er: number): { odd: number; even: number; effOdd: number; effEven: number } {
  // Even mode.
  const effE1 = effMs(ue, er)
  const v = (ue * (20 + gg * gg)) / (10 + gg * gg) + gg * Math.exp(-gg)
  const ae = 1 + Math.log((v ** 4 + sq(v / 52)) / (v ** 4 + 0.432)) / 49 + Math.log(1 + (v / 18.1) ** 3) / 18.7
  const be = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053
  const effEven = (er + 1) / 2 + ((er - 1) / 2) * (1 + 10 / v) ** (-ae * be)
  const q1 = 0.8695 * ue ** 0.194
  const q2 = 1 + 0.7519 * gg + 0.189 * gg ** 2.31
  const q3 = 0.1975 + (16.6 + (8.4 / gg) ** 6) ** -0.387 + Math.log(gg ** 10 / (1 + (gg / 3.4) ** 10)) / 241
  const q4 = (2 * q1) / (q2 * (Math.exp(-gg) * ue ** q3 + (2 - Math.exp(-gg)) * ue ** -q3))
  const zE1 = zMs(ue, er)
  const even = (zE1 * Math.sqrt(effE1 / effEven)) / (1 - (zE1 / ETA0) * Math.sqrt(effE1) * q4)
  // Odd mode.
  const effO1 = effMs(uo, er)
  const ao = 0.7287 * (effO1 - (er + 1) / 2) * (1 - Math.exp(-0.179 * uo))
  const bo = (0.747 * er) / (0.15 + er)
  const co = bo - (bo - 0.207) * Math.exp(-0.414 * uo)
  const d = 0.593 + 0.694 * Math.exp(-0.562 * uo)
  const effOdd = ((er + 1) / 2 + ao - effO1) * Math.exp(-co * gg ** d) + effO1
  const q1o = 0.8695 * uo ** 0.194
  const q4o = (2 * q1o) / (q2 * (Math.exp(-gg) * uo ** q3 + (2 - Math.exp(-gg)) * uo ** -q3))
  const q5 = 1.794 + 1.14 * Math.log(1 + 0.638 / (gg + 0.517 * gg ** 2.43))
  const q6 = 0.2305 + Math.log(gg ** 10 / (1 + (gg / 5.8) ** 10)) / 281.3 + Math.log(1 + 0.598 * gg ** 1.154) / 5.1
  const q7 = (10 + 190 * gg * gg) / (1 + 82.3 * gg ** 3)
  const q8 = Math.exp(-6.5 - 0.95 * Math.log(gg) - (gg / 0.15) ** 5)
  const q9 = Math.log(q7) * (q8 + 1 / 16.5)
  const q10 = (q2 * q4o - q5 * Math.exp(Math.log(uo) * q6 * uo ** -q9)) / q2
  const zO1 = zMs(uo, er)
  const odd = (zO1 * Math.sqrt(effO1 / effOdd)) / (1 - (zO1 / ETA0) * Math.sqrt(effO1) * q10)
  return { odd, even, effOdd, effEven }
}

/**
 * The even and odd modes of two strips `w` wide, `s` apart, on `h` of `er`, `t` thick: Kirschning and Jansen's, with the strips' thickness as
 * `innerEdge` and the gap capacitance. `cover` is a coating: its thickness over the strips, its permittivity and its thickness on the board
 * between them (`gap`, else the same).
 */
export function coupledMicrostrip(g: { w: number; s: number; h: number; t: number; er: number; cover?: Cover }): PairResult {
  const { h, er } = g
  const u = g.w / h
  const widened = g.t > 0 ? u + innerEdge(g.s, g.t) * thicknessDur(u, g.t / h, er) : u
  let { odd, even, effOdd, effEven } = kirschningJansen(widened, widened, g.s / h, er)
  const c = g.cover && g.cover.thickness > 0 ? g.cover : null
  if (g.t > 0) {
    // The two strips' facing sides, each to the plane of symmetry between them in the odd mode: through air, or the mask as high as it fills the gap.
    const fill = c ? Math.min(c.gap ?? c.thickness, g.t) : 0
    const m = capacitances(odd, effOdd)
    const r = fromCapacitances(m.c + (2 * (g.t - fill + (c ? c.er : 1) * fill)) / g.s, m.air + (2 * g.t) / g.s)
    odd = r.z
    effOdd = r.eff
  }
  if (c) {
    // A coating changes each mode's permittivity, as a single line's: its impedance in air stays.
    const coat = (z: number, eff: number) => {
      const next = coated(eff, er, g.w, h, c)
      return { z: z * Math.sqrt(eff / next), eff: next }
    }
    const o = coat(odd, effOdd)
    const e = coat(even, effEven)
    ;[odd, effOdd, even, effEven] = [o.z, o.eff, e.z, e.eff]
  }
  return { odd, even, diff: 2 * odd, effOdd, effEven }
}

// ---------- edge-coupled stripline ----------

/** The arithmetic-geometric mean. */
function agm(a: number, b: number): number {
  for (let i = 0; i < 40 && Math.abs(a - b) > 1e-15 * a; i++) [a, b] = [(a + b) / 2, Math.sqrt(a * b)]
  return a
}

/** K(k') / K(k), for modulus k in (0, 1): K(k) = π / (2 AGM(1, k')). */
const ellipticRatio = (k: number) => agm(1, Math.sqrt(1 - k * k)) / agm(1, k)

/** Cohn's zero-thickness symmetric coupled stripline: strips `w` wide and `s` apart, centred between planes `b` apart. */
function cohn0(w: number, s: number, b: number, er: number): { odd: number; even: number } {
  const a = Math.tanh((Math.PI * w) / (2 * b))
  const c = (Math.PI * (w + s)) / (2 * b)
  const k = (x: number) => ((ETA0 / 4) / Math.sqrt(er)) * ellipticRatio(x)
  return { even: k(a * Math.tanh(c)), odd: k(a * coth(c)) }
}

/** The exact zero-thickness centred stripline (Cohn): Z = η / (4√εr) K(k) / K(k'), k = sech(πw / 2b). */
const stripline0 = (w: number, b: number, er: number) => (ETA0 / 4) / Math.sqrt(er) / ellipticRatio(1 / Math.cosh((Math.PI * w) / (2 * b)))

/** Two strips `w` wide, `s` apart and `t` thick centred between planes `b` apart: Cohn's zero-thickness modes, with the strips' thickness. */
function cohn(w: number, s: number, b: number, t: number, er: number): { odd: number; even: number } {
  const zero = cohn0(w, s, b, er)
  if (t <= 0) return zero
  // Capacitances per length over ε: a single strip's increase by its thickness, and the part of it its faces nearer the planes make.
  const cap = (z: number) => ETA0 / (z * Math.sqrt(er))
  const rise = cap(wheeler(w, b, t, er)) - cap(stripline0(w, b, er))
  const faces = Math.min(rise, (4 * w * t) / (b * (b - t)))
  const odd = cap(zero.odd) + faces + innerEdge(s, t) * (rise - faces) + (2 * t) / s
  const even = cap(zero.even) + faces + (1 - 0.5 * Math.exp((-2.3 * s) / b)) * (rise - faces)
  return { odd: ETA0 / (odd * Math.sqrt(er)), even: ETA0 / (even * Math.sqrt(er)) }
}

/**
 * Two strips `w` wide and `s` apart between planes `h1` and `h2` from them. Off centre, each mode between the centred pair at the nearer plane's
 * distance and the coupled microstrip in the dielectric alone, by the mode's line-charge potential (its own and its partner's, `offCentre`).
 */
export function coupledStripline(g: { w: number; s: number; h1: number; h2: number; t: number; er: number }): PairResult {
  const near = Math.min(g.h1, g.h2)
  const far = Math.max(g.h1, g.h2)
  const centred = cohn(g.w, g.s, 2 * near + g.t, g.t, g.er)
  let { odd, even } = centred
  if (far - near >= 1e-9) {
    const alone = coupledMicrostrip({ w: g.w, s: g.s, h: near, t: g.t, er: 1 })
    const root = Math.sqrt(g.er)
    const d = g.s + g.w
    const [a, b] = [near + g.t / 2, near + far + g.t]
    odd = offCentre(centred.odd, alone.odd / root, (a, b) => selfOffset(a, b) - mutualOffset(a, b, d), a, b)
    even = offCentre(centred.even, alone.even / root, (a, b) => selfOffset(a, b) + mutualOffset(a, b, d), a, b)
  }
  return { odd, even, diff: 2 * odd, effOdd: g.er, effEven: g.er }
}

// ---------- the stackup's geometry ----------

export type Structure = "microstrip" | "embedded" | "stripline" | "pair-microstrip" | "pair-stripline"

export const STRUCTURE_LABEL: Record<Structure, string> = {
  microstrip: "Microstrip",
  embedded: "Embedded microstrip",
  stripline: "Stripline",
  "pair-microstrip": "Edge-coupled microstrip pair",
  "pair-stripline": "Edge-coupled stripline pair",
}

export const isPairStructure = (s: Structure): boolean => s === "pair-microstrip" || s === "pair-stripline"

/** A dielectric's thickness and permittivity, several layers of it taken as one by their thicknesses. */
export interface Dielectric {
  thickness: number
  er: number
}

/** What the stackup says round one copper layer: its copper, and the dielectric and the next copper layer on each side. */
export interface LayerSurround {
  layer: CopperLayer
  /** The copper's thickness. */
  t: number
  /** Toward the front and toward the back: the dielectric to the next copper layer and that layer, or null on the outside. */
  above: (Dielectric & { plane: CopperLayer }) | null
  below: (Dielectric & { plane: CopperLayer }) | null
  /** The solder mask over an outer layer, where the stackup has one. */
  mask: Dielectric | null
  /** Whether the stackup is the board's own rows, else the standard one for its layers and thickness. */
  own: boolean
}

/** FR-4's permittivity where a stackup row gives none. */
export const DEFAULT_ER = 4.5
/** 1 oz copper, where a row gives no thickness. */
const DEFAULT_COPPER = 0.035

/** A run of dielectric rows taken as one: their thicknesses added, their permittivities weighted by thickness. */
function merged(rows: StackRow[]): Dielectric | null {
  let thickness = 0
  let weighted = 0
  for (const r of rows) {
    const parts = [r, ...(r.sub ?? [])]
    for (const p of parts) {
      const th = p.thickness ?? 0
      thickness += th
      weighted += th * (p.epsilonR ?? DEFAULT_ER)
    }
  }
  return thickness > 0 ? { thickness, er: weighted / thickness } : null
}

const isCopperRow = (r: StackRow) => r.type === "copper"
const isMaskRow = (r: StackRow) => /mask/i.test(r.type) || /\.Mask$/.test(r.name)
const isDielectricRow = (r: StackRow) => !isCopperRow(r) && !isMaskRow(r) && !/silk|paste/i.test(r.type) && !/\.(SilkS|Paste)$/.test(r.name)

/** What the board's stackup has round `layer`: the stackup rows (the board's own, else the standard ones), its copper layers in order. */
export function layerSurround(board: { stack?: BoardStack; thickness: number }, layer: CopperLayer): LayerSurround | null {
  const layers = copperLayers(board)
  const index = layers.indexOf(layer)
  if (index < 0) return null
  const rows = boardStackRows(board)
  const copperAt: number[] = []
  rows.forEach((r, i) => isCopperRow(r) && copperAt.push(i))
  if (copperAt.length !== layers.length) return null
  const at = copperAt[index]
  const between = (from: number, to: number) => merged(rows.slice(from + 1, to).filter(isDielectricRow))
  const up = index > 0 ? between(copperAt[index - 1], at) : null
  const down = index < layers.length - 1 ? between(at, copperAt[index + 1]) : null
  const maskRow = index === 0 ? rows.slice(0, at).reverse().find(isMaskRow) : index === layers.length - 1 ? rows.slice(at + 1).find(isMaskRow) : undefined
  const mask = maskRow && (maskRow.thickness ?? 0) > 0 ? { thickness: maskRow.thickness!, er: maskRow.epsilonR ?? 3.8 } : null
  return {
    layer,
    t: rows[at].thickness ?? DEFAULT_COPPER,
    above: up ? { ...up, plane: layers[index - 1] } : null,
    below: down ? { ...down, plane: layers[index + 1] } : null,
    mask,
    own: !!board.stack?.rows?.length,
  }
}

/**
 * The structures a track on this layer can be: on an outer layer, over the plane next to it (under its mask: an embedded microstrip there is the
 * same line); between two copper layers, between them, or over the nearer one where the other is no plane.
 */
export function structuresOf(s: LayerSurround): Structure[] {
  const outer = !s.above || !s.below
  return outer ? ["microstrip", "pair-microstrip"] : ["stripline", "embedded", "pair-stripline"]
}

/** The geometry a structure has on a layer: the heights to its planes, permittivities, the coating. Null where the layer cannot have it. */
export interface Geometry {
  structure: Structure
  t: number
  /** Microstrip: the dielectric to the plane, and what covers the track (beside it as thick as over it, but for an embedded track's dielectric). */
  h: number
  er: number
  plane: CopperLayer
  cover?: Cover
  /** Stripline: the dielectric to the second plane. */
  h2?: number
  plane2?: CopperLayer
}

export function geometryOf(s: LayerSurround, structure: Structure): Geometry | null {
  const sides = [s.above, s.below].filter((x): x is NonNullable<typeof x> => !!x)
  if (!sides.length) return null
  if (structure === "stripline" || structure === "pair-stripline") {
    if (!s.above || !s.below) return null
    // One permittivity for both sides: the two dielectrics by their thickness.
    const er = (s.above.er * s.above.thickness + s.below.er * s.below.thickness) / (s.above.thickness + s.below.thickness)
    return { structure, t: s.t, h: s.above.thickness, h2: s.below.thickness, er, plane: s.above.plane, plane2: s.below.plane }
  }
  if (structure === "embedded") {
    // Over the nearer plane, under the dielectric to the other copper layer (on an outer layer, its mask).
    const [ref, other] = sides.length === 2 ? (sides[0].thickness <= sides[1].thickness ? [sides[0], sides[1]] : [sides[1], sides[0]]) : [sides[0], null]
    // An embedded track's dielectric is flat on top: over the track it is the copper's thickness thinner than beside it.
    const cover = other ? { thickness: Math.max(0, other.thickness - s.t), er: other.er, gap: other.thickness } : (s.mask ?? undefined)
    return { structure, t: s.t, h: ref.thickness, er: ref.er, plane: ref.plane, ...(cover ? { cover } : {}) }
  }
  // Microstrip, single or a pair: only on an outer layer, under its mask.
  if (sides.length !== 1) return null
  return { structure, t: s.t, h: sides[0].thickness, er: sides[0].er, plane: sides[0].plane, ...(s.mask ? { cover: s.mask } : {}) }
}

/** The impedance of a track `w` wide on a geometry: a single line's Z0, or a pair's (`s` apart) differential impedance. */
export function impedanceOf(g: Geometry, w: number, s = 0): { z: number; eff: number; odd?: number; even?: number } {
  switch (g.structure) {
    case "microstrip":
    case "embedded": {
      const r = microstrip({ w, h: g.h, t: g.t, er: g.er, ...(g.cover ? { cover: g.cover } : {}) })
      return { z: r.z0, eff: r.eff }
    }
    case "stripline": {
      const r = stripline({ w, h1: g.h, h2: g.h2!, t: g.t, er: g.er })
      return { z: r.z0, eff: r.eff }
    }
    case "pair-microstrip": {
      const r = coupledMicrostrip({ w, s, h: g.h, t: g.t, er: g.er, ...(g.cover ? { cover: g.cover } : {}) })
      return { z: r.diff, eff: r.effOdd, odd: r.odd, even: r.even }
    }
    case "pair-stripline": {
      const r = coupledStripline({ w, s, h1: g.h, h2: g.h2!, t: g.t, er: g.er })
      return { z: r.diff, eff: r.effOdd, odd: r.odd, even: r.even }
    }
  }
}

/** The narrowest and widest track the solver looks between. */
export const MIN_WIDTH = 0.01
export const MAX_WIDTH = 20

/**
 * The width that has impedance `target` on a geometry (a pair's differential impedance, at gap `s`), to a hundredth of a micrometre, or null
 * when no width from 0.01 to 20 mm has it. Impedance falls as the track widens, so halving finds it.
 */
export function widthFor(g: Geometry, target: number, s = 0): number | null {
  const z = (w: number) => impedanceOf(g, w, s).z
  let lo = MIN_WIDTH
  let hi = MAX_WIDTH
  const zlo = z(lo)
  const zhi = z(hi)
  if (!Number.isFinite(zlo) || !Number.isFinite(zhi) || target > zlo || target < zhi) return null
  for (let i = 0; i < 80 && hi - lo > 1e-8; i++) {
    const mid = Math.sqrt(lo * hi)
    if (z(mid) > target) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** A layer's place in words for the calculator: "Top over Inner 1", "Inner 1 between Top and Inner 2". */
export function geometryWords(board: { stack?: BoardStack }, layer: CopperLayer, g: Geometry): string {
  const name = (l: CopperLayer) => layerLabel(board, l)
  if (g.plane2) return `${name(layer)} between ${name(g.plane)} and ${name(g.plane2)}`
  return `${name(layer)} over ${name(g.plane)}`
}

/** Whether a stripline's two heights are equal (to a micrometre): symmetric, else asymmetric. */
export const symmetric = (g: Geometry): boolean => g.h2 === undefined || Math.abs(g.h - g.h2) < 0.001

/** A width's impedance on one layer, as the Net classes page shows a class's. */
export interface Reading {
  layer: CopperLayer
  structure: Structure
  z: number
}

/**
 * What a track `w` wide (a pair: `pair.w` wide, `pair.s` apart) comes to on the board: over the plane under the front layer, and between the
 * planes round the first inner layer that has copper both sides. Nothing where the stackup gives no geometry.
 */
export function readings(board: { stack?: BoardStack; thickness: number }, w: number, pair?: { w: number; s: number }): Reading[] {
  const layers = copperLayers(board)
  const out: Reading[] = []
  const take = (layer: CopperLayer, single: Structure, coupled: Structure) => {
    const s = layerSurround(board, layer)
    if (!s) return
    const g = geometryOf(s, pair ? coupled : single)
    if (g) out.push({ layer, structure: g.structure, z: pair ? impedanceOf(g, pair.w, pair.s).z : impedanceOf(g, w).z })
  }
  take(layers[0], "microstrip", "pair-microstrip")
  const inner = layers.slice(1, -1).find((l) => {
    const s = layerSurround(board, l)
    return !!s?.above && !!s.below
  })
  if (inner) take(inner, "stripline", "pair-stripline")
  return out
}
