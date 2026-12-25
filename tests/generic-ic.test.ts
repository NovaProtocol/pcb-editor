import { describe, expect, it } from "vitest"
import { buildCustomPart, customPartProblems, registerProjectParts } from "../src/model/customParts"
import { getFootprint, registerProjectFootprints } from "../src/model/footprints"
import {
  addGenericIcToProject,
  checkFootprintPins,
  DEFAULT_GENERIC_IC_NAME,
  defaultGenericIcInput,
  findGenericIcPackage,
  genericIcCatalog,
  genericIcPackages,
  genericIcPreview,
  isGenericIcQuery,
  parseGenericIcPinNames,
  validateGenericIcInput,
  type GenericIcPackage,
} from "../src/model/genericIc"
import { findPart } from "../src/model/library"
import { libraryModel } from "../src/model/libraryModels"
import { createProject } from "../src/model/ops"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import { schematicPins } from "../src/model/instances"
import type { FootprintDef, PadDef } from "../src/model/types"

const pkg = (footprint: string): GenericIcPackage => {
  const found = findGenericIcPackage(footprint)
  if (!found) throw new Error(`catalog is missing ${footprint}`)
  return found
}

const inputFor = (footprint: string, extra: Partial<Parameters<typeof validateGenericIcInput>[0]> = {}) => {
  const p = pkg(footprint)
  return { name: DEFAULT_GENERIC_IC_NAME, footprint: p.footprint, pinCount: p.pinCount, ...(p.padAlias && { padAlias: p.padAlias }), packageLabel: p.label, family: p.family, keywords: p.keywords, ...extra }
}

const land = (name: string, pins: (string | null)[]): FootprintDef => {
  const pads: PadDef[] = pins.map((pin, i) => ({
    pin,
    shape: "rect",
    x: i * 1.27,
    y: 0,
    width: 1,
    height: 0.6,
    layer: "top",
  }))
  return { name, pads, silk: [], courtyard: { minX: -2, minY: -2, maxX: 12, maxY: 2 } }
}

describe("the Generic IC package catalog", () => {
  it("groups the common packages with human readable labels and unique footprints", () => {
    const groups = genericIcCatalog()
    expect(groups.map((g) => g.label)).toEqual(expect.arrayContaining(["DIP", "SOIC", "SSOP", "TSSOP", "QFN", "DFN", "TQFP / QFP", "SOT-23", "SOT-223", "TO-220"]))
    const all = genericIcPackages()
    expect(all.length).toBeGreaterThan(50)
    expect(new Set(all.map((p) => p.footprint)).size).toBe(all.length)
    for (const p of all) {
      expect(p.label.trim(), p.footprint).not.toBe("")
      expect(p.pinCount).toBeGreaterThan(0)
      expect(p.keywords.length).toBeGreaterThan(0)
    }
  })

  it("covers the requested package families and pin counts", () => {
    const has = (family: string, count: number) => genericIcPackages().some((p) => p.family === family && p.pinCount === count)
    for (const n of [4, 6, 8, 14, 16, 18, 20, 24, 28, 40]) expect(has("DIP", n), `DIP-${n}`).toBe(true)
    for (const n of [24, 28, 32, 40]) expect(pkg(`dip${n}_w15.24mm`).pinCount).toBe(n)
    for (const n of [8, 14, 16, 18, 20, 24, 28]) expect(has("SOIC", n), `SOIC-${n}`).toBe(true)
    for (const family of ["SSOP", "TSSOP"]) for (const n of [8, 14, 16, 20, 24, 28]) expect(has(family, n), `${family}-${n}`).toBe(true)
    for (const family of ["QFN", "DFN"]) for (const n of [16, 20, 24, 28, 32, 36, 40, 44, 48]) expect(has(family, n), `${family}-${n}`).toBe(true)
    for (const n of [32, 44, 48, 64, 100]) expect(has("TQFP", n), `TQFP-${n}`).toBe(true)
    for (const n of [3, 5, 6, 8]) expect(has("SOT-23", n), `SOT-23-${n}`).toBe(true)
    expect(has("SOT-223", 3)).toBe(true)
    expect(has("TO-220", 3)).toBe(true)
  })

  it("builds every entry as a valid footprint whose pads cover pins 1..N exactly", () => {
    for (const p of genericIcPackages()) {
      const res = validateGenericIcInput(inputFor(p.footprint))
      expect(res.ok, `${p.footprint}: ${!res.ok ? res.problems.join("; ") : ""}`).toBe(true)
      const fp = getFootprint(p.footprint)
      const numbers = fp.pads.filter((pad) => pad.plated !== false).map((pad) => pad.pin)
      if (p.padAlias) {
        const expectedPads = new Set([...Array.from({ length: p.pinCount }, (_, i) => String(i + 1)), ...Object.keys(p.padAlias)])
        expect(new Set(numbers).size, p.footprint).toBe(expectedPads.size)
        expect(new Set(numbers), p.footprint).toEqual(expectedPads)
        expect(checkFootprintPins(p.footprint, p.pinCount, p.padAlias).ok).toBe(true)
      } else {
        expect(numbers.length, p.footprint).toBe(p.pinCount)
        expect(numbers).not.toContain(null)
        expect([...numbers].sort((a, b) => Number(a) - Number(b))).toEqual(Array.from({ length: p.pinCount }, (_, i) => String(i + 1)))
        expect(new Set(numbers).size).toBe(p.pinCount)
      }
      const draft = res.ok ? res.draft : null
      expect(draft, p.footprint).not.toBeNull()
      expect(customPartProblems({ ...draft!, id: "x" })).toEqual([])
      const built = buildCustomPart({ ...draft!, id: "x" })
      expect(built.pins).toHaveLength(p.pinCount)
      expect(built.symbol.ports).toHaveLength(p.pinCount)
    }
  })

  it("has a KiCad model for every mapped catalog footprint, with the few unsupported ones left without", () => {
    const noModel = new Set([
      "dip40",
      "dfn28_p0.5mm_w4.8mm",
      "dfn36_p0.4mm_w4.8mm",
      "dfn40_p0.4mm_w4.8mm",
      "dfn48_p0.4mm_w5.6mm",
    ])
    for (const p of genericIcPackages()) {
      const model = libraryModel("generic-ic-test", p.footprint)
      if (noModel.has(p.footprint)) expect(model, p.footprint).toBeNull()
      else expect(model?.id, p.footprint).toMatch(/\.step$/)
    }
    expect(libraryModel("anything", "dip8")?.id).toBe("10.0.7/Package_DIP.3dshapes/DIP-8_W7.62mm.step")
    expect(libraryModel("anything", "soic14")?.id).toBe("10.0.7/Package_SO.3dshapes/SOIC-14_3.9x8.7mm_P1.27mm.step")
    expect(libraryModel("anything", "qfn32")?.id).toBe("10.0.7/Package_DFN_QFN.3dshapes/QFN-32-1EP_5x5mm_P0.5mm_EP3.3x3.3mm.step")
    expect(libraryModel("anything", "tqfp32_p0.8mm_w7_h7mm")?.id).toBe("10.0.7/Package_QFP.3dshapes/TQFP-32_7x7mm_P0.8mm.step")
    expect(libraryModel("anything", "sot23_8_p0.65mm")?.id).toBe("10.0.7/Package_TO_SOT_SMD.3dshapes/SOT-23-8.step")
    expect(libraryModel("anything", "sot223")?.id).toBe("10.0.7/Package_TO_SOT_SMD.3dshapes/SOT-223.step")
  })

  it("defaults to the DIP-8 Generic IC with the builder fields ready", () => {
    const initial = defaultGenericIcInput()
    expect(initial).toMatchObject({ name: DEFAULT_GENERIC_IC_NAME, footprint: "dip8", pinCount: 8, pinNames: "" })
    expect(validateGenericIcInput(initial).ok).toBe(true)
    for (const q of ["generic ic", "IC", "generic", "chips", "generic ic builder", "my generic chip", "custom ic"]) {
      expect(isGenericIcQuery(q), q).toBe(true)
    }
    for (const q of ["ne555", "pic", "microchip", "bme280"]) expect(isGenericIcQuery(q), q).toBe(false)
  })
})

describe("building a Generic IC part", () => {
  it.each([
    ["dip8", 8],
    ["soic14", 14],
    ["tqfp32_p0.8mm_w7_h7mm", 32],
    ["qfn32", 32],
    ["sot23_5", 5],
  ])("makes a box-symbol project part for %s with %i passive pins", (footprint, count) => {
    const res = validateGenericIcInput(inputFor(footprint, { value: "TEST-VALUE", mpn: "TEST-MPN" }))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.draft).toMatchObject({
      name: DEFAULT_GENERIC_IC_NAME,
      category: "ICs",
      refPrefix: "U",
      footprint,
      valueProp: "value",
      props: { value: "TEST-VALUE", mpn: "TEST-MPN" },
    })
    expect(res.draft.pins).toHaveLength(count)
    expect(res.draft.pins.map((p) => p.number)).toEqual(Array.from({ length: count }, (_, i) => String(i + 1)))
    expect(res.draft.pins.every((p) => p.kind === "passive")).toBe(true)
    expect(res.draft.keywords).toEqual(expect.arrayContaining(["generic ic", "ic", "chip"]))
    const part = buildCustomPart({ id: "test", ...res.draft })
    expect(part.symbol.ports).toHaveLength(count)
    const dirs = new Set(part.symbol.ports.map((p) => p.dir))
    expect(dirs).toEqual(new Set(["left", "right"]))
    expect(part.symbol.ports.every((p) => p.dir === "left" || p.dir === "right")).toBe(true)
    expect(part.symbol.ports.filter((p) => p.dir === "left")).toHaveLength(Math.round(count / 2))
    expect(part.symbol.ports.filter((p) => p.dir === "right")).toHaveLength(count - Math.round(count / 2))
  })

  it("uses custom comma-separated pin names, and defaults to pin numbers", () => {
    const names = "VCC, GND, EN, GPIO, TX, RX, IO, NC"
    const named = validateGenericIcInput(inputFor("dip8", { pinNames: names }))
    expect(named.ok).toBe(true)
    if (!named.ok) return
    expect(named.pinNames).toEqual(names.split(", "))
    expect(named.draft.pins.map((p) => p.name)).toEqual(names.split(", "))
    const part = buildCustomPart({ id: "named", ...named.draft })
    expect(part.pins.map((p) => p.name)).toEqual(names.split(", "))
    expect(part.symbol.ports.map((p) => p.pin)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"])

    const plain = validateGenericIcInput(inputFor("dip8"))
    expect(plain.ok).toBe(true)
    if (plain.ok) expect(plain.draft.pins.map((p) => p.name)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"])
    const preview = genericIcPreview(inputFor("dip8", { pinNames: names }))
    expect(preview.ok).toBe(true)
    expect(preview.problems).toEqual([])
    expect(preview.symbol).toEqual({ pinCount: 8, left: 4, right: 4, top: 0, bottom: 0 })
    expect(preview.part?.pins).toHaveLength(8)
  })

  it("maps the SOT-223 tab to pin 2 and builds a valid part", () => {
    const p = pkg("sot223")
    expect(p.pinCount).toBe(3)
    expect(p.padAlias).toEqual({ "4": "2" })
    const res = validateGenericIcInput(inputFor("sot223", { pinNames: "GND, OUT, IN" }))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.draft.padAlias).toEqual({ "4": "2" })
    expect(res.draft.pins.map((x) => x.name)).toEqual(["GND", "OUT", "IN"])
    expect(customPartProblems({ ...res.draft, id: "sot" })).toEqual([])
    const part = buildCustomPart({ id: "sot", ...res.draft })
    expect(part.padAlias).toEqual({ "4": "2" })
  })

  it("rejects unknown footprints, mismatched pad counts, bad pin names and invalid pin counts", () => {
    const unknown = validateGenericIcInput({ name: "X", footprint: "nope99", pinCount: 8 })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.problems.join(" ")).toContain('"nope99" is not a valid editor footprint')

    const tooManyPins = validateGenericIcInput({ name: "X", footprint: "sot23_5", pinCount: 6 })
    expect(tooManyPins.ok).toBe(false)
    if (!tooManyPins.ok) expect(tooManyPins.problems.join(" ")).toContain("missing pad(s) 6")

    const tooFewPins = validateGenericIcInput({ name: "X", footprint: "sot23_5", pinCount: 4 })
    expect(tooFewPins.ok).toBe(false)
    if (!tooFewPins.ok) expect(tooFewPins.problems.join(" ")).toContain("extra pad(s) 5")

    const badNames = validateGenericIcInput(inputFor("dip8", { pinNames: "VCC, GND" }))
    expect(badNames.ok).toBe(false)
    if (!badNames.ok) expect(badNames.problems.join(" ")).toContain("has 2 name(s), but the package has 8 pin(s)")

    const emptyName = validateGenericIcInput(inputFor("dip8", { pinNames: "VCC,,GND,4,5,6,7,8" }))
    expect(emptyName.ok).toBe(false)
    if (!emptyName.ok) expect(emptyName.problems.join(" ")).toContain("non-empty")

    expect(validateGenericIcInput({ name: "", footprint: "dip8", pinCount: 8 }).ok).toBe(false)
    expect(validateGenericIcInput({ name: "X", footprint: "dip8", pinCount: 0 }).ok).toBe(false)
    expect(validateGenericIcInput({ name: "X", footprint: "dip8", pinCount: 2.5 }).ok).toBe(false)

    const strictSot = validateGenericIcInput({ name: "X", footprint: "sot223", pinCount: 3 })
    expect(strictSot.ok).toBe(false)
    if (!strictSot.ok) expect(strictSot.problems.join(" ")).toContain("extra pad(s) 4")
    expect(parseGenericIcPinNames("", 3)).toEqual({ ok: true, names: ["1", "2", "3"] })
    expect(parseGenericIcPinNames("A,B,C", 2).ok).toBe(false)
  })

  it("rejects lettered, duplicate, missing and extra pads on project footprints", () => {
    registerProjectFootprints({
      footprints: [
        land("generic_letter_land", ["A1", "A2"]),
        land("generic_dup_land", ["1", "1", "2"]),
        land("generic_few_land", ["1"]),
        land("generic_extra_land", ["1", "2", "3"]),
      ],
    })
    const lettered = checkFootprintPins("generic_letter_land", 2)
    expect(lettered.ok).toBe(false)
    expect(lettered.problems.join(" ")).toMatch(/lettered pad\(s\) A1, A2/)
    const dup = checkFootprintPins("generic_dup_land", 2)
    expect(dup.ok).toBe(false)
    expect(dup.problems.join(" ")).toMatch(/more than one pad numbered 1/)
    const few = checkFootprintPins("generic_few_land", 2)
    expect(few.ok).toBe(false)
    expect(few.problems.join(" ")).toContain("missing pad(s) 2")
    const extra = checkFootprintPins("generic_extra_land", 2)
    expect(extra.ok).toBe(false)
    expect(extra.problems.join(" ")).toContain("extra pad(s) 3")
  })
})

describe("adding a Generic IC to a project", () => {
  it("stores the part, places a usable component, and survives a save and reload", () => {
    const p = createProject("generic")
    const res = addGenericIcToProject(p, inputFor("dip8", { value: "NE555", mpn: "NE555P" }))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.addedPart).toBe(true)
    expect(res.spec.id).toMatch(/^generic_ic-[0-9a-z]{6}$/)
    expect(res.project.parts).toHaveLength(1)
    expect(res.project.parts![0]).toEqual(res.spec)
    expect(res.project.components).toHaveLength(1)
    expect(res.component).toMatchObject({ partId: res.spec.id, ref: "U1", footprint: "dip8", props: { value: "NE555", mpn: "NE555P" } })
    expect(res.component.sch).toEqual({ x: 0, y: 0, rot: 0 })
    expect(findPart(res.spec.id)).toMatchObject({ custom: true, category: "ICs", refPrefix: "U", name: "Generic IC" })
    expect(schematicPins(res.component)).toHaveLength(8)

    const reopened = parseProjectFile(serializeProject(res.project), { id: res.project.id })
    expect(reopened.parts).toHaveLength(1)
    expect(reopened.parts![0].id).toBe(res.spec.id)
    expect(reopened.components).toHaveLength(1)
    expect(reopened.components[0].partId).toBe(res.spec.id)
    registerProjectParts(reopened)
    registerProjectFootprints(reopened)
    const part = findPart(res.spec.id)
    expect(part?.custom).toBe(true)
    expect(part?.symbol.ports).toHaveLength(8)
    const reopenedPins = schematicPins(reopened.components[0])
    expect(reopenedPins.map((pin) => pin.pin)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"])
    expect(reopenedPins.map((pin) => pin.name)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"])
    expect(reopened.parts![0].pins.every((pin) => pin.kind === "passive")).toBe(true)
  })

  it("reuses the same part for another placement and makes a new stable id for a different definition", () => {
    const first = addGenericIcToProject(createProject("generic"), inputFor("soic14"))
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const second = addGenericIcToProject(first.project, inputFor("soic14"))
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.addedPart).toBe(false)
    expect(second.spec.id).toBe(first.spec.id)
    expect(second.project.parts).toHaveLength(1)
    expect(second.project.components).toHaveLength(2)
    expect(second.project.components.map((c) => c.ref)).toEqual(["U1", "U2"])
    expect(second.project.components[1].partId).toBe(first.spec.id)
    expect(second.project.components[1].sch).not.toEqual(second.project.components[0].sch)

    const third = addGenericIcToProject(second.project, inputFor("soic14", { pinNames: "1,2,3,4,5,6,7,8,9,10,11,12,13,14".split(",").map((n) => `P${n}`).join(", ") }))
    expect(third.ok).toBe(true)
    if (!third.ok) return
    expect(third.addedPart).toBe(true)
    expect(third.spec.id).not.toBe(first.spec.id)
    expect(third.project.parts).toHaveLength(2)
    expect(third.project.components).toHaveLength(3)
    expect(third.spec.pins.map((pin) => pin.name)).toEqual(Array.from({ length: 14 }, (_, i) => `P${i + 1}`))
  })

  it("adds a custom footprint part and reports validation problems without changing the project", () => {
    const p = createProject("generic")
    const ok = addGenericIcToProject(p, { name: "My Chips", footprint: "to220_3_vertical", pinCount: 3, pinNames: "G, D, S", value: "IRLZ44N" })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(ok.spec).toMatchObject({ name: "My Chips", category: "ICs", refPrefix: "U", footprint: "to220_3_vertical" })
    expect(ok.spec.keywords).toEqual(expect.arrayContaining(["generic ic", "ic", "chip", "to220"]))
    expect(ok.component.props).toMatchObject({ value: "IRLZ44N" })

    const bad = addGenericIcToProject(p, { name: "Bad", footprint: "dip8", pinCount: 7 })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.problems.join(" ")).toContain("extra pad(s) 8")
    expect(p.parts).toBeUndefined()
    expect(p.components).toHaveLength(0)
  })

  it("builds a preview summary with pads and symbol pin counts", () => {
    const preview = genericIcPreview(inputFor("sot23_5"))
    expect(preview.ok).toBe(true)
    expect(preview.check?.ok).toBe(true)
    expect(preview.check?.padNumbers).toEqual(["1", "2", "3", "4", "5"])
    expect(preview.symbol?.pinCount).toBe(5)
    expect(preview.packageLabel).toBe(pkg("sot23_5").label)
    expect(preview.model?.id).toBe("10.0.7/Package_TO_SOT_SMD.3dshapes/SOT-23-5.step")
    const bad = genericIcPreview({ name: "Bad", footprint: "sot23_5", pinCount: 4 })
    expect(bad.ok).toBe(false)
    expect(bad.problems.length).toBeGreaterThan(0)
    expect(bad.symbol).toBeNull()
  })

  it("reports when the selected footprint has no built-in 3D model", () => {
    expect(genericIcPreview(inputFor("dip8")).model?.id).toBe("10.0.7/Package_DIP.3dshapes/DIP-8_W7.62mm.step")
    expect(genericIcPreview(inputFor("dip40")).model).toBeNull()
    expect(genericIcPreview(inputFor("dfn48_p0.4mm_w5.6mm")).model).toBeNull()
    expect(genericIcPreview({ name: "Bad", footprint: "nope99", pinCount: 8 }).model).toBeNull()
  })
})
