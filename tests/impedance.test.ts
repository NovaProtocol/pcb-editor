import { describe, expect, it } from "vitest"
import { coupledMicrostrip, coupledStripline, geometryOf, impedanceOf, layerSurround, microstrip, stripline, structuresOf, widthFor, type Geometry } from "../src/model/impedance"
import { boardFab, FABS } from "../src/model/fabs"
import { defaultStackup, plainStack } from "../src/model/stack"
import type { BoardDef } from "../src/model/types"

// #432: the impedance calculator's closed forms against published values and a field solve. Each case names its source and holds the form to
// what it does.
//
//  - Steer, "Microwave and RF Design: Transmission Lines" (NC State, 3rd ed.): Example 3.2 (p. 145), Table 3-3 (p. 147), Example 3.6 (p. 153),
//    Tables 5-2 and 5-3 (p. 232), Example 5.2 (p. 222). Closed-form values (Hammerstad and Jensen for microstrip and coupled microstrip, the exact
//    zero-thickness stripline).
//  - referencedesigner.com, "IPC, Wadell and 2D field solver comparison": a centred stripline solved by HSPICE's 2D field solver.
//  - rfnetwork (readthedocs), "Coupled Stripline" example: Cohn's coupled stripline as wcalc computes it.
//  - Polar Si9000 field solver values for JLCPCB's 4-layer stackup JLC04161H-7628 (7628 prepreg 0.2104 mm, εr 4.4, 1.6 mil outer copper; solder mask
//    0.6 mil over copper, 1.0 mil between tracks, εr 3.8), read from JLCPCB's impedance calculator, which runs Si9000, in December 2026. Si9000
//    etches the top of a track 0.5 mil narrower; the forms here take it square, which for a narrow pair reads about 2 % lower.
//  - FS: a 2D field solve of the same cross-sections with square tracks (December 2026, for this calculator): finite volumes on a graded mesh,
//    the capacitance from the field's energy with and without the dielectrics, the mesh refined three times and extrapolated. It gives Cohn's exact
//    zero-thickness stripline (42.44 ohm) and coupled stripline (72.90 and 48.55 ohm) to 0.05 %, Steer's microstrip to 0.15 %, and with Si9000's
//    trapezoid its values above to 0.3 %. Masks are conformal (as thick over the board as given, and up the tracks' sides).

const MIL = 0.0254
/** How far `got` is from `want`, as a fraction. */
const off = (got: number, want: number) => Math.abs(got - want) / want

describe("microstrip (Hammerstad and Jensen)", () => {
  it("is Steer's Example 3.2 to 0.5 % (75.3 ohm, εeff 2.967)", () => {
    const r = microstrip({ w: 0.6, h: 0.635, t: 0, er: 4.1 })
    expect(off(r.z0, 75.3)).toBeLessThan(0.005)
    expect(off(r.eff, 2.967)).toBeLessThan(0.002)
  })

  it("gives Steer's Table 3-3 widths for 50 ohm to 0.5 %", () => {
    for (const [er, u, eff] of [
      [4, 2.056, 3.077],
      [10, 0.954, 6.679],
      [11.9, 0.8, 7.763],
    ]) {
      const r = microstrip({ w: u, h: 1, t: 0, er })
      expect(off(r.z0, 50), `εr ${er}`).toBeLessThan(0.005)
      expect(off(r.eff, eff), `εr ${er}`).toBeLessThan(0.002)
      expect(off(widthFor({ structure: "microstrip", t: 0, h: 1, er, plane: "bottom" }, 50)!, u), `εr ${er}`).toBeLessThan(0.01)
    }
  })

  it("gives Si9000's 50 ohm width on JLC04161H-7628 to 1.5 % bare (14.63 mil) and 1 % under its mask (13.77 mil)", () => {
    const g: Geometry = { structure: "microstrip", t: 1.6 * MIL, h: 0.2104, er: 4.4, plane: "in1" }
    expect(off(widthFor(g, 50)!, 14.63 * MIL)).toBeLessThan(0.015)
    const coated = { ...g, cover: { thickness: 0.6 * MIL, gap: 1 * MIL, er: 3.8 } }
    expect(off(widthFor(coated, 50)!, 13.77 * MIL)).toBeLessThan(0.01)
    // and the impedance of a 12 mil track under it: Si9000 says 53.63 ohm
    expect(off(impedanceOf(coated, 12 * MIL).z, 53.63)).toBeLessThan(0.01)
  })

  it("is FS under a 0.6 mil mask to 2 % (Wadell's embedded blend, which this replaced, read 3.3 % and 2.4 % high)", () => {
    const mask = { thickness: 0.6 * MIL, er: 3.8 }
    expect(off(microstrip({ w: 0.05, h: 0.1, t: 0.0178, er: 4.2, cover: mask }).z0, 80.88)).toBeLessThan(0.02)
    expect(off(microstrip({ w: 0.18, h: 0.36, t: 0.0178, er: 4.6, cover: mask }).z0, 87.1)).toBeLessThan(0.02)
  })

  it("is FS under a flat dielectric (embedded) to 2.5 %", () => {
    // 0.21 mm wide, 1 oz, on 0.21 mm of εr 4.4, under 0.063 and 0.147 mm more of it over the track (0.035 mm more beside it)
    for (const [c, z] of [
      [0.06312, 59.63],
      [0.14728, 57.75],
    ]) {
      expect(off(microstrip({ w: 0.2104, h: 0.2104, t: 0.035, er: 4.4, cover: { thickness: c, gap: c + 0.035, er: 4.4 } }).z0, z), `${c} mm`).toBeLessThan(0.025)
    }
  })

  it("narrows as the dielectric thins, and a coating lowers the impedance", () => {
    const thick = widthFor({ structure: "microstrip", t: 0.035, h: 0.2, er: 4.4, plane: "in1" }, 50)!
    const thin = widthFor({ structure: "microstrip", t: 0.035, h: 0.1, er: 4.4, plane: "in1" }, 50)!
    expect(thin).toBeLessThan(thick)
    const bare = microstrip({ w: 0.3, h: 0.2, t: 0.035, er: 4.4 }).z0
    expect(microstrip({ w: 0.3, h: 0.2, t: 0.035, er: 4.4, cover: { thickness: 0.02, er: 3.8 } }).z0).toBeLessThan(bare)
    // embedded deep, it is near a stripline's permittivity
    expect(microstrip({ w: 0.3, h: 0.2, t: 0.035, er: 4.4, cover: { thickness: 5, er: 4.4 } }).eff).toBeCloseTo(4.4, 3)
  })
})

describe("stripline (Wheeler, as Wadell and IPC-2141A give it)", () => {
  it("is HSPICE's 2D field solver to 1 % (εr 4.5, planes 20 mil apart, 6 mil by 1.37 mil centred: 51.95 ohm)", () => {
    const h = (20 * MIL - 1.37 * MIL) / 2
    expect(off(stripline({ w: 6 * MIL, h1: h, h2: h, t: 1.37 * MIL, er: 4.5 }).z0, 51.95)).toBeLessThan(0.01)
  })

  it("is Steer's Example 3.6 to 1 % (b 1 mm, w 0.5 mm, εr 5.6: 42.77 ohm)", () => {
    expect(off(stripline({ w: 0.5, h1: 0.5, h2: 0.5, t: 0, er: 5.6 }).z0, 42.77)).toBeLessThan(0.01)
  })

  it("off centre is FS to 0.5 % (the image method, the two centred striplines in parallel, read 7 % high on a 4-layer board's Inner 1)", () => {
    // Inner 1 of JLC04161H-7628: 0.2104 mm of prepreg to Top, 1.065 mm of core to Inner 2
    expect(off(stripline({ w: 0.127, h1: 0.2104, h2: 1.065, t: 0.0178, er: 4.4 }).z0, 67.47)).toBeLessThan(0.005)
    expect(off(stripline({ w: 0.2, h1: 0.2104, h2: 1.065, t: 0.035, er: 4.4 }).z0, 54.66)).toBeLessThan(0.005)
    expect(off(stripline({ w: 0.1, h1: 0.1, h2: 0.5, t: 0.0178, er: 4.2 }).z0, 54.53)).toBeLessThan(0.005)
    // and the far plane 20 times as far: nearly a microstrip in the dielectric
    expect(off(stripline({ w: 0.1, h1: 0.1, h2: 2, t: 0, er: 4 }).z0, 63.07)).toBeLessThan(0.005)
  })

  it("off centre lies between the two centred striplines it is in, and is the centred one when centred", () => {
    const a = stripline({ w: 0.15, h1: 0.2, h2: 0.2, t: 0.0175, er: 4.3 }).z0
    const b = stripline({ w: 0.15, h1: 0.6, h2: 0.6, t: 0.0175, er: 4.3 }).z0
    const off = stripline({ w: 0.15, h1: 0.2, h2: 0.6, t: 0.0175, er: 4.3 }).z0
    expect(off).toBeGreaterThan(a)
    expect(off).toBeLessThan(b)
  })
})

describe("edge-coupled microstrip (Kirschning and Jansen)", () => {
  it("is Steer's Tables 5-2 and 5-3 to 1.5 % (zero thickness; his are Hammerstad and Jensen's coupled forms)", () => {
    const a = coupledMicrostrip({ w: 1.9, s: 0.5, h: 1, t: 0, er: 4 })
    expect(off(a.even, 61.26)).toBeLessThan(0.015)
    expect(off(a.odd, 40.74)).toBeLessThan(0.015)
    expect(off(a.effEven, 3.27)).toBeLessThan(0.01)
    expect(off(a.effOdd, 2.72)).toBeLessThan(0.01)
    const b = coupledMicrostrip({ w: 0.93, s: 1, h: 1, t: 0, er: 10 })
    expect(off(b.even, 57.19)).toBeLessThan(0.01)
    expect(off(b.odd, 43.57)).toBeLessThan(0.01)
  })

  it("is Steer's Example 5.2 to 2 % (εr 10, h 500 µm, w 500 µm, s 250 µm: 59 and 37 ohm, read off his charts)", () => {
    const r = coupledMicrostrip({ w: 0.5, s: 0.25, h: 0.5, t: 0, er: 10 })
    expect(off(r.even, 59)).toBeLessThan(0.02)
    expect(off(r.odd, 37)).toBeLessThan(0.02)
  })

  it("is FS for 1 oz tracks close together, bare and under a mask, to 1 % (Jansen's thickness terms read 6 % and 8 % high)", () => {
    // JLC04161H-7628's outer layer: 8 mil tracks 5 mil apart
    const g = { w: 8 * MIL, s: 5 * MIL, h: 0.2104, t: 1.6 * MIL, er: 4.4 }
    const bare = coupledMicrostrip(g)
    expect(off(bare.odd, 48.42)).toBeLessThan(0.01)
    expect(off(bare.even, 82.4)).toBeLessThan(0.01)
    const coated = coupledMicrostrip({ ...g, cover: { thickness: 0.6 * MIL, gap: 1 * MIL, er: 3.8 } })
    expect(off(coated.odd, 44.75)).toBeLessThan(0.01)
    expect(off(coated.even, 79.88)).toBeLessThan(0.01)
  })

  it("is FS from 0.5 to 2 oz, gaps 0.4 to 1.6 h, to 1 % odd and 1.5 % even (Jansen's terms: up to 14 % odd)", () => {
    for (const [w, s, h, t, er, odd, even] of [
      [0.3366, 0.1052, 0.2104, 0.0178, 4.4, 40.39, 64.41],
      [0.1052, 0.1683, 0.2104, 0.0711, 4.4, 59.27, 101.46],
      [0.075, 0.075, 0.075, 0.0178, 3.9, 55.38, 80.12],
      [0.381, 0.0508, 0.127, 0.035, 4.0, 26.9, 43.67],
      [0.3, 0.1, 0.5, 0.07, 3.6, 44.25, 124.65],
    ]) {
      const r = coupledMicrostrip({ w, s, h, t, er })
      expect(off(r.odd, odd), `${w} by ${t} at ${s} on ${h}`).toBeLessThan(0.01)
      expect(off(r.even, even), `${w} by ${t} at ${s} on ${h}`).toBeLessThan(0.015)
    }
  })

  it("is FS under masks 0.5 to 0.7 mil thick to 3 %", () => {
    for (const [w, s, h, t, er, c, gap, ec, odd, even] of [
      [0.16832, 0.1052, 0.2104, 0.0178, 4.4, 0.01524, 0.0254, 3.8, 48.8, 91.11],
      [0.1052, 0.16832, 0.2104, 0.0178, 4.4, 0.01778, 0.03048, 4.0, 63.52, 102.72],
      [0.075, 0.075, 0.075, 0.035, 3.9, 0.01524, 0.0254, 3.8, 43.66, 72.91],
    ]) {
      const r = coupledMicrostrip({ w, s, h, t, er, cover: { thickness: c, gap, er: ec } })
      expect(off(r.odd, odd), `${w} at ${s} on ${h}`).toBeLessThan(0.03)
      expect(off(r.even, even), `${w} at ${s} on ${h}`).toBeLessThan(0.03)
    }
  })

  it("is Si9000 on JLC04161H-7628 to 2 % bare and 3 % under its mask (8 mil tracks 5 mil apart: 98.39 and 91.27 ohm; square tracks read lower)", () => {
    const g = { w: 8 * MIL, s: 5 * MIL, h: 0.2104, t: 1.6 * MIL, er: 4.4 }
    expect(off(coupledMicrostrip(g).diff, 98.39)).toBeLessThan(0.02)
    expect(off(coupledMicrostrip({ ...g, cover: { thickness: 0.6 * MIL, gap: 1 * MIL, er: 3.8 } }).diff, 91.27)).toBeLessThan(0.03)
  })

  it("gives the 90 and 100 ohm USB widths on JLC04161H-7628 to 2.5 % of FS's, and Si9000's widths within 3 % of their impedance", () => {
    const cover = { thickness: 0.6 * MIL, gap: 1 * MIL, er: 3.8 }
    const g: Geometry = { structure: "pair-microstrip", t: 1.6 * MIL, h: 0.2104, er: 4.4, plane: "in1", cover }
    // Target, gap, Si9000's width (its trapezoid), FS's width (square), in mil. Jansen's terms gave 12 to 31 % wider than FS.
    for (const [z, gap, si, fs] of [
      [90, 5, 8.34, 7.87],
      [90, 6, 9.57, 9.17],
      [90, 8, 11.33, 11.0],
      [100, 5, 5.99, 5.54],
      [100, 6, 7.1, 6.72],
      [100, 8, 8.71, 8.41],
    ]) {
      expect(off(widthFor(g, z, gap * MIL)! / MIL, fs), `${z} ohm at ${gap} mil`).toBeLessThan(0.025)
      expect(off(impedanceOf(g, si * MIL, gap * MIL).z, z), `${z} ohm, ${si} mil at ${gap} mil`).toBeLessThan(0.03)
    }
  })

  it("is two microstrips when the strips are far apart", () => {
    const pair = coupledMicrostrip({ w: 0.35, s: 20, h: 0.2104, t: 0.035, er: 4.4 })
    const one = microstrip({ w: 0.35, h: 0.2104, t: 0.035, er: 4.4 }).z0
    expect(off(pair.odd, one)).toBeLessThan(0.002)
    expect(off(pair.even, one)).toBeLessThan(0.002)
  })
})

describe("edge-coupled stripline (Cohn)", () => {
  it("is rfnetwork's coupled stripline to 1 % (b 60 mil, w 22 mil, s 13 mil, εr 3.66: 72.5 and 48.2 ohm)", () => {
    const r = coupledStripline({ w: 22 * MIL, s: 13 * MIL, h1: 30 * MIL, h2: 30 * MIL, t: 0, er: 3.66 })
    expect(off(r.even, 72.5)).toBeLessThan(0.01)
    expect(off(r.odd, 48.2)).toBeLessThan(0.01)
  })

  it("is FS with the strips' thickness, centred and off centre, to 1.5 % (Cohn's thickness terms and the image method: up to 9 %)", () => {
    for (const [w, s, h1, h2, t, er, odd, even] of [
      [0.1, 0.1, 0.2, 0.2, 0.035, 4.4, 40.48, 70.46],
      [0.127, 0.127, 0.1, 0.1, 0.0178, 4.2, 36.12, 40.75],
      // Inner 1 of JLC04161H-7628, and a thinner board's
      [0.127, 0.127, 0.2104, 1.065, 0.0178, 4.4, 47.02, 86.22],
      [0.2, 0.2, 0.2104, 1.065, 0.035, 4.4, 42.53, 65.63],
      [0.1, 0.15, 0.1, 0.5, 0.035, 4.2, 42.94, 59.11],
    ]) {
      const r = coupledStripline({ w, s, h1, h2, t, er })
      expect(off(r.odd, odd), `${w} at ${s}, ${h1} and ${h2}`).toBeLessThan(0.015)
      expect(off(r.even, even), `${w} at ${s}, ${h1} and ${h2}`).toBeLessThan(0.015)
    }
  })

  it("is two striplines when the strips are far apart, with their thickness", () => {
    const pair = coupledStripline({ w: 0.15, s: 20, h1: 0.2, h2: 0.2, t: 0.0175, er: 4.3 })
    const one = stripline({ w: 0.15, h1: 0.2, h2: 0.2, t: 0.0175, er: 4.3 }).z0
    expect(off(pair.odd, one)).toBeLessThan(0.005)
    expect(off(pair.even, one)).toBeLessThan(0.005)
  })
})

describe("the stackup's geometry", () => {
  const jlc4 = (): BoardDef => {
    const board = { width: 50, height: 40, x: 0, y: 0, thickness: 1.6, cornerRadius: 0, stack: plainStack(4) } as unknown as BoardDef
    const fab = FABS.find((f) => f.id === "jlcpcb")!
    const s = fab.stackups(4)[0]
    return { ...board, stack: { ...board.stack!, rows: s.rows({ thickness: 1.6 }) } }
  }

  it("reads an outer layer over the plane next to it, under its mask, and an inner one between its two", () => {
    const board = jlc4()
    const top = layerSurround(board, "top")!
    expect(top.above).toBeNull()
    expect(top.below).toMatchObject({ plane: "in1", er: 4.4 })
    expect(top.below!.thickness).toBeCloseTo(0.2104, 4)
    expect(top.mask).not.toBeNull()
    expect(structuresOf(top)).toEqual(["microstrip", "pair-microstrip"])
    const in1 = layerSurround(board, "in1")!
    expect(in1.above).toMatchObject({ plane: "top" })
    expect(in1.below).toMatchObject({ plane: "in2" })
    const g = geometryOf(in1, "stripline")!
    expect(g.h).toBeCloseTo(0.2104, 4)
    expect(g.h2).toBeCloseTo(1.065, 3)
    expect(geometryOf(top, "stripline")).toBeNull()
    expect(geometryOf(in1, "microstrip")).toBeNull()
  })

  it("takes the standard stackup for a board with none of its own", () => {
    const board = { width: 50, height: 40, x: 0, y: 0, thickness: 1.6, cornerRadius: 0 } as unknown as BoardDef
    const top = layerSurround(board, "top")!
    expect(top.own).toBe(false)
    const rows = defaultStackup(2, 1.6)
    expect(top.below!.thickness).toBeCloseTo(rows.find((r) => r.type === "core")!.thickness!, 4)
    // 50 ohm on a 1.6 mm two-layer board is about 3 mm wide
    expect(widthFor(geometryOf(top, "microstrip")!, 50)!).toBeGreaterThan(2.6)
    expect(widthFor(geometryOf(top, "microstrip")!, 50)!).toBeLessThan(3.2)
    expect(boardFab(board)).toBeNull()
  })

  it("finds no width for an impedance no track can have", () => {
    const g = geometryOf(layerSurround(jlc4(), "top")!, "microstrip")!
    expect(widthFor(g, 400)).toBeNull()
    expect(widthFor(g, 0.5)).toBeNull()
  })
})
