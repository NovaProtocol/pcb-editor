import { buildCustomPart, customPartId, customPartProblems } from "./customParts"
import { getFootprint, isValidFootprint, registerProjectFootprints } from "./footprints"
import { PARTS, registerPart } from "./library"
import { libraryModel } from "./libraryModels"
import { addComponent, freeSchematicSpot } from "./ops"
import type { ComponentInstance, CustomPartSpec, Model3D, PartDef, Project } from "./types"

// The Generic IC builder: any chip package as a rectangular box symbol with numbered pins,
// a selected footprint, and no hand-authored part needed. Packages whose pads number 1..N
// have a known KiCad 3D model listed in `libraryModelSources.ts` under the Generic IC section.

export const DEFAULT_GENERIC_IC_NAME = "Generic IC"
export const MAX_GENERIC_IC_PINS = 400

/** A part draft in the shape the project keeps, without its id. */
type GenericIcDraft = Omit<CustomPartSpec, "id">

export interface GenericIcPackage {
  footprint: string
  label: string
  pinCount: number
  family: string
  group: string
  keywords: string[]
  /** Pads shared by a pin, as project parts map them (SOT-223's tab is pad 4 on pin 2). */
  padAlias?: Record<string, string>
}

export interface GenericIcGroup {
  family: string
  label: string
  packages: GenericIcPackage[]
}

interface PackageSeed {
  footprint: string
  pinCount: number
  label: string
  keywords?: string[]
  padAlias?: Record<string, string>
}

interface FamilySeed {
  family: string
  label: string
  keywords: string[]
  packages: PackageSeed[]
}

const dip = (n: number, wide = false): PackageSeed => ({
  footprint: wide ? `dip${n}_w15.24mm` : `dip${n}`,
  pinCount: n,
  label: `${n}-pin DIP ${wide ? "(wide, 15.24 mm)" : "(narrow, 7.62 mm)"}`,
})

const soic = (n: number, wide = false): PackageSeed => ({
  footprint: wide ? `soic${n}_w10.3mm` : `soic${n}`,
  pinCount: n,
  label: `${n}-pin SOIC ${wide ? "(wide, 7.5 mm body)" : "(3.9 mm body)"}`,
})

const ssop = (n: number, footprint: string, pitch: string): PackageSeed => ({
  footprint,
  pinCount: n,
  label: `${n}-pin SSOP (${pitch} pitch)`,
})

const tssop = (n: number): PackageSeed => ({
  footprint: `tssop${n}_p0.65mm_w4.4mm`,
  pinCount: n,
  label: `${n}-pin TSSOP (0.65 mm pitch)`,
})

const qfn = (n: number): PackageSeed => ({
  footprint: `qfn${n}`,
  pinCount: n,
  label: `${n}-pin QFN (0.5 mm pitch)`,
})

const dfn = (n: number, pitch: string, width: string): PackageSeed => ({
  footprint: `dfn${n}_p${pitch}mm_w${width}mm`,
  pinCount: n,
  label: `${n}-pin DFN (${pitch} mm pitch)`,
})

const tqfp = (n: number, size: string, pitch: string): PackageSeed => ({
  footprint: `tqfp${n}_p${pitch}mm_w${size}_h${size}mm`,
  pinCount: n,
  label: `${n}-pin TQFP (${size} x ${size} mm, ${pitch} mm pitch)`,
})

const sot23 = (n: number, footprint: string): PackageSeed => ({
  footprint,
  pinCount: n,
  label: `${n}-pin SOT-23`,
})

const FAMILY_SEEDS: FamilySeed[] = [
  {
    family: "DIP",
    label: "DIP",
    keywords: ["dip", "through-hole", "tht"],
    packages: [
      ...([4, 6, 8, 14, 16, 18, 20, 24, 28, 40] as const).map((n) => dip(n)),
      ...([24, 28, 32, 40] as const).map((n) => dip(n, true)),
    ],
  },
  {
    family: "SOIC",
    label: "SOIC",
    keywords: ["soic", "smd"],
    packages: [...([8, 14, 16] as const).map((n) => soic(n)), ...([18, 20, 24, 28] as const).map((n) => soic(n, true))],
  },
  {
    family: "SSOP",
    label: "SSOP",
    keywords: ["ssop", "smd"],
    packages: [
      ssop(8, "ssop8_p1.27mm_w5.15mm", "1.27 mm"),
      ...([14, 16, 20, 24, 28] as const).map((n) => ssop(n, `ssop${n}_p0.65mm_pw0.4mm_pl1.5mm_w7.05mm`, "0.65 mm")),
    ],
  },
  {
    family: "TSSOP",
    label: "TSSOP",
    keywords: ["tssop", "smd"],
    packages: ([8, 14, 16, 20, 24, 28] as const).map((n) => tssop(n)),
  },
  {
    family: "QFN",
    label: "QFN",
    keywords: ["qfn", "smd"],
    packages: ([16, 20, 24, 28, 32, 36, 40, 44, 48] as const).map((n) => qfn(n)),
  },
  {
    family: "DFN",
    label: "DFN",
    keywords: ["dfn", "smd"],
    packages: [
      dfn(16, "0.5", "4.8"),
      dfn(20, "0.5", "5.5"),
      dfn(24, "0.5", "4.8"),
      dfn(28, "0.5", "4.8"),
      dfn(32, "0.4", "4.8"),
      dfn(36, "0.4", "4.8"),
      dfn(40, "0.4", "4.8"),
      dfn(44, "0.4", "5.6"),
      dfn(48, "0.4", "5.6"),
    ],
  },
  {
    family: "TQFP",
    label: "TQFP / QFP",
    keywords: ["tqfp", "qfp", "lqfp", "quad flat package", "smd"],
    packages: [tqfp(32, "7", "0.8"), tqfp(44, "10", "0.8"), tqfp(48, "7", "0.5"), tqfp(64, "10", "0.5"), tqfp(100, "14", "0.5")],
  },
  {
    family: "SOT-23",
    label: "SOT-23",
    keywords: ["sot23", "sot-23", "sot", "smd"],
    packages: [sot23(3, "sot23"), sot23(5, "sot23_5"), sot23(6, "sot23_6"), sot23(8, "sot23_8_p0.65mm")],
  },
  {
    family: "SOT-223",
    label: "SOT-223",
    keywords: ["sot223", "sot-223", "sot", "smd"],
    packages: [
      {
        footprint: "sot223",
        pinCount: 3,
        label: "3-pin SOT-223 (tab tied to pin 2)",
        keywords: ["tab", "regulator"],
        padAlias: { "4": "2" },
      },
    ],
  },
  {
    family: "TO-220",
    label: "TO-220",
    keywords: ["to220", "to-220", "through-hole", "tht"],
    packages: [
      {
        footprint: "to220_3",
        pinCount: 3,
        label: "3-pin TO-220 (vertical)",
      },
    ],
  },
]

export interface FootprintPinCheck {
  ok: boolean
  problems: string[]
  /** Pad numbers as the footprint draws them. */
  padNumbers: string[]
  /** Pads without a numeric pin number (lettered or unnamed). */
  unnumbered: number
  missing: string[]
  extra: string[]
  duplicates: string[]
}

const list = (items: string[]) => items.join(", ")

function pinRange(n: number): string[] {
  return Array.from({ length: n }, (_, i) => String(i + 1))
}

function isPinCount(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= MAX_GENERIC_IC_PINS
}

/**
 * Check that a footprint's pads cover pins 1..N one-to-one. With a `padAlias`, pads mapped to the
 * same pin (a SOT-223 tab) are allowed; without one every pad must be numbered 1..N exactly once.
 */
export function checkFootprintPins(footprint: string, pinCount: number, padAlias?: Record<string, string>): FootprintPinCheck {
  const empty: FootprintPinCheck = { ok: false, problems: [], padNumbers: [], unnumbered: 0, missing: [], extra: [], duplicates: [] }
  const name = footprint.trim()
  if (!isPinCount(pinCount)) return { ...empty, problems: [`Pin count must be a whole number from 1 to ${MAX_GENERIC_IC_PINS}.`] }
  if (!name) return { ...empty, problems: ["Enter a footprint name."] }
  if (!isValidFootprint(name)) return { ...empty, problems: [`"${name}" is not a valid editor footprint.`] }

  let pads
  try {
    pads = getFootprint(name).pads
  } catch {
    return { ...empty, problems: [`"${name}" is not a valid editor footprint.`] }
  }

  const copper = pads.filter((p) => p.plated !== false)
  const raw = copper.map((p) => (typeof p.pin === "string" ? p.pin.trim() : ""))
  const numbered = raw.filter((pin) => /^\d+$/.test(pin))
  const lettered = raw.filter((pin) => pin && !/^\d+$/.test(pin))
  const unnumbered = raw.filter((pin) => !pin).length
  const expected = pinRange(pinCount)
  const expectedSet = new Set(expected)
  const problems: string[] = []

  if (unnumbered) {
    problems.push(
      `Footprint "${name}" has ${unnumbered} pad(s) without a pin number (unnumbered or lettered pads cannot match pins 1..${pinCount}).`,
    )
  }
  if (lettered.length) {
    problems.push(`Footprint "${name}" has lettered pad(s) ${list(lettered)}; pins 1..${pinCount} need numeric pads.`)
  }

  const counts = new Map<string, number>()
  for (const pin of numbered) counts.set(pin, (counts.get(pin) ?? 0) + 1)
  const duplicates = [...counts].filter(([, count]) => count > 1).map(([pin]) => pin)

  let missing: string[] = []
  let extra: string[] = []

  if (!padAlias || Object.keys(padAlias).length === 0) {
    if (duplicates.length) {
      problems.push(`Footprint "${name}" has more than one pad numbered ${list(duplicates)}; each pin needs exactly one pad.`)
    }
    extra = [...new Set(numbered)].filter((pin) => !expectedSet.has(pin))
    missing = expected.filter((pin) => !counts.has(pin))
  } else {
    for (const [pad, pin] of Object.entries(padAlias)) {
      if (!/^\d+$/.test(pad) || !/^\d+$/.test(pin)) {
        problems.push(`Pad mapping "${pad}=${pin}" must use numbers.`)
      } else if (!expectedSet.has(pin)) {
        problems.push(`Pad mapping "${pad}=${pin}" names pin ${pin}, but pins are 1..${pinCount}.`)
      }
    }
    const effective = new Set(numbered.map((pin) => padAlias[pin] ?? pin))
    missing = expected.filter((pin) => !effective.has(pin))
    extra = [...new Set(numbered.filter((pin) => !expectedSet.has(padAlias[pin] ?? pin)))]
  }

  if (missing.length || extra.length) {
    const bits = [
      missing.length && `missing pad(s) ${list(missing)}`,
      extra.length && `extra pad(s) ${list(extra)}`,
    ].filter(Boolean)
    problems.push(
      `Footprint "${name}" has pads ${numbered.length ? list([...new Set(numbered)]) : "none"}, but ${pinCount} pin(s) need one pad for each pin 1..${pinCount} (${bits.join("; ")}).`,
    )
  }

  return {
    ok: problems.length === 0,
    problems,
    padNumbers: numbered,
    unnumbered,
    missing,
    extra,
    duplicates,
  }
}

/** The default pin names, or the comma-separated names the user typed. */
export function parseGenericIcPinNames(text: string, pinCount: number): { ok: true; names: string[] } | { ok: false; error: string } {
  if (!isPinCount(pinCount)) return { ok: false, error: `Pin count must be a whole number from 1 to ${MAX_GENERIC_IC_PINS}.` }
  const raw = text.trim()
  if (!raw) return { ok: true, names: pinRange(pinCount) }
  const names = raw.split(",").map((s) => s.trim())
  if (names.some((n) => !n)) {
    return { ok: false, error: `Pin names must be ${pinCount} non-empty comma-separated name(s).` }
  }
  if (names.length !== pinCount) {
    return {
      ok: false,
      error: `Pin names has ${names.length} name(s), but the package has ${pinCount} pin(s). Enter exactly ${pinCount} names or leave it empty for 1..${pinCount}.`,
    }
  }
  return { ok: true, names }
}

export interface GenericIcInput {
  name?: string
  value?: string
  mpn?: string
  footprint: string
  pinCount: number
  /** Comma-separated pin names; empty uses 1..pinCount. */
  pinNames?: string
  /** Catalog package pad mapping (none for a custom footprint, which must match 1..N strictly). */
  padAlias?: Record<string, string>
  packageLabel?: string
  family?: string
  keywords?: string[]
}

const packagesCache = { value: null as GenericIcGroup[] | null }

function familyOfFootprint(footprint: string): string[] {
  const name = footprint.toLowerCase()
  const known: [RegExp, string[]][] = [
    [/^to220/, ["to220", "to-220"]],
    [/^sot223/, ["sot223", "sot-223", "sot"]],
    [/^sot23/, ["sot23", "sot-23", "sot"]],
    [/^tqfp/, ["tqfp", "qfp"]],
    [/^lqfp/, ["lqfp", "qfp"]],
    [/^qfp/, ["qfp", "tqfp"]],
    [/^qfn/, ["qfn"]],
    [/^dfn/, ["dfn"]],
    [/^ssop/, ["ssop"]],
    [/^tssop/, ["tssop"]],
    [/^soic/, ["soic"]],
    [/^dip/, ["dip"]],
  ]
  for (const [re, words] of known) if (re.test(name)) return words
  const prefix = name.match(/^[a-z]+/)?.[0]
  return prefix ? [prefix] : ["custom"]
}

/** The common package catalog, grouped for the picker. Only footprints that draw and whose pads fit are kept. */
export function genericIcCatalog(): GenericIcGroup[] {
  if (packagesCache.value) return packagesCache.value
  const groups: GenericIcGroup[] = []
  for (const seed of FAMILY_SEEDS) {
    const packages: GenericIcPackage[] = []
    for (const pkg of seed.packages) {
      let check: FootprintPinCheck
      try {
        check = checkFootprintPins(pkg.footprint, pkg.pinCount, pkg.padAlias)
      } catch {
        continue
      }
      if (!check.ok) continue
      const keywords = [...new Set([...(seed.keywords ?? []), ...(pkg.keywords ?? [])])]
      packages.push({
        footprint: pkg.footprint,
        label: pkg.label,
        pinCount: pkg.pinCount,
        family: seed.family,
        group: seed.label,
        keywords,
        ...(pkg.padAlias && { padAlias: pkg.padAlias }),
      })
    }
    if (packages.length) groups.push({ family: seed.family, label: seed.label, packages })
  }
  packagesCache.value = groups
  return groups
}

export function genericIcPackages(): GenericIcPackage[] {
  return genericIcCatalog().flatMap((g) => g.packages)
}

export function findGenericIcPackage(footprint: string): GenericIcPackage | undefined {
  return genericIcPackages().find((p) => p.footprint === footprint)
}

export function defaultGenericIcInput(): GenericIcInput {
  const packages = genericIcPackages()
  const chosen = findGenericIcPackage("dip8") ?? packages[0]
  return {
    name: DEFAULT_GENERIC_IC_NAME,
    value: "",
    mpn: "",
    footprint: chosen?.footprint ?? "",
    pinCount: chosen?.pinCount ?? 8,
    pinNames: "",
    ...(chosen?.padAlias && { padAlias: chosen.padAlias }),
    ...(chosen && { packageLabel: chosen.label, family: chosen.family, keywords: chosen.keywords }),
  }
}

export type GenericIcValidation =
  | {
      ok: true
      name: string
      pinNames: string[]
      draft: GenericIcDraft
      check: FootprintPinCheck
      packageLabel: string
      keywords: string[]
    }
  | { ok: false; problems: string[]; check?: FootprintPinCheck }

/** Validate a Generic IC request and turn it into the project part draft it describes. */
export function validateGenericIcInput(input: GenericIcInput): GenericIcValidation {
  const problems: string[] = []
  const name = (input.name === undefined ? DEFAULT_GENERIC_IC_NAME : input.name).trim()
  if (!name) problems.push("Enter a name for the part.")
  const footprint = (input.footprint ?? "").trim()
  const pinCount = Number(input.pinCount)
  const countOk = isPinCount(pinCount)
  if (!countOk) problems.push(`Pin count must be a whole number from 1 to ${MAX_GENERIC_IC_PINS}.`)

  const check = countOk && footprint ? checkFootprintPins(footprint, pinCount, input.padAlias) : undefined
  if (check) problems.push(...check.problems)

  let pinNames: string[] = []
  if (countOk) {
    const parsed = parseGenericIcPinNames(input.pinNames ?? "", pinCount)
    if (parsed.ok) pinNames = parsed.names
    else problems.push(parsed.error)
  }

  if (problems.length) return { ok: false, problems, ...(check && { check }) }

  const value = (input.value ?? "").trim()
  const mpn = (input.mpn ?? "").trim()
  const props: Record<string, string> = {}
  if (value) props.value = value
  if (mpn) props.mpn = mpn
  const valueProp = value ? "value" : mpn ? "mpn" : undefined

  const familyKeywords = [...familyOfFootprint(footprint), ...(input.keywords ?? [])]
  const keywords = [...new Set(["generic ic", "generic", "ic", "chip", ...(input.family ? [input.family.toLowerCase()] : []), ...familyKeywords.map((k) => k.toLowerCase())])]
  const packageLabel = input.packageLabel?.trim() || footprint
  const draft: GenericIcDraft = {
    name,
    description: `${pinCount}-pin generic IC in ${packageLabel}`,
    category: "ICs",
    refPrefix: "U",
    footprint,
    pins: pinNames.map((pinName, i) => ({ number: String(i + 1), name: pinName, kind: "passive" as const })),
    ...(input.padAlias && Object.keys(input.padAlias).length ? { padAlias: input.padAlias } : {}),
    props,
    ...(valueProp ? { valueProp } : {}),
    keywords,
  }
  return { ok: true, name, pinNames, draft, check: check!, packageLabel, keywords }
}

export interface GenericIcPreview {
  ok: boolean
  problems: string[]
  pinCount: number
  pinNames: string[]
  packageLabel: string
  footprint: string
  check: FootprintPinCheck | null
  /** Built box symbol's ports by side, when the draft builds. */
  symbol: { pinCount: number; left: number; right: number; top: number; bottom: number } | null
  /** The built-in 3D model the footprint has, or null when it has none (2D pads only). */
  model: Model3D | null
  part: PartDef | null
  draft: GenericIcDraft | null
}

/** What the dialog shows before Add: valid or not, and the symbol/footprint summary. */
export function genericIcPreview(input: GenericIcInput): GenericIcPreview {
  const result = validateGenericIcInput(input)
  const pinCount = Number(input.pinCount)
  const footprint = (input.footprint ?? "").trim()
  const packageLabel = input.packageLabel?.trim() || footprint
  const model = footprint ? libraryModel("generic-ic-preview", footprint) : null
  if (!result.ok) {
    return {
      ok: false,
      problems: result.problems,
      pinCount: Number.isFinite(pinCount) ? pinCount : 0,
      pinNames: [],
      packageLabel,
      footprint,
      check: result.check ?? null,
      symbol: null,
      model,
      part: null,
      draft: null,
    }
  }
  let part: PartDef | null = null
  let symbol: GenericIcPreview["symbol"] = null
  let buildProblems: string[] = []
  try {
    part = buildCustomPart({ id: "generic-ic-preview", ...result.draft })
    const count = (dir: string) => part!.symbol.ports.filter((p) => p.dir === dir).length
    symbol = {
      pinCount: part.symbol.ports.length,
      left: count("left"),
      right: count("right"),
      top: count("top"),
      bottom: count("bottom"),
    }
  } catch (e) {
    part = null
    buildProblems = [e instanceof Error ? e.message : String(e)]
  }
  return {
    ok: part !== null,
    problems: buildProblems,
    pinCount,
    pinNames: result.pinNames,
    packageLabel,
    footprint,
    check: result.check,
    symbol,
    model,
    part,
    draft: result.draft,
  }
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : v,
  )
}

const draftDefinition = (s: Omit<CustomPartSpec, "id"> | CustomPartSpec) => {
  const { id: _id, source: _source, ...rest } = s as CustomPartSpec
  return canonical(rest)
}

function uniqueIdFor(project: Project, draft: GenericIcDraft): { id: string; reuse: boolean } {
  const base = customPartId(draft)
  let id = base
  let n = 2
  for (;;) {
    if (PARTS.some((p) => p.id === id)) {
      id = `${base}-${n++}`
      continue
    }
    const existing = project.parts?.find((p) => p.id === id)
    if (!existing) return { id, reuse: false }
    if (draftDefinition(existing) === draftDefinition(draft)) return { id, reuse: true }
    id = `${base}-${n++}`
  }
}

export type AddGenericIcResult =
  | { ok: true; project: Project; spec: CustomPartSpec; part: PartDef; component: ComponentInstance; addedPart: boolean }
  | { ok: false; problems: string[] }

/**
 * Add a Generic IC to the project as a project part and place one component in free schematic
 * space, as one project change (one undo step in the editor). The same definition reuses the
 * existing project part and adds another placement; a different one gets its own stable id.
 */
export function addGenericIcToProject(project: Project, input: GenericIcInput): AddGenericIcResult {
  registerProjectFootprints(project)
  const valid = validateGenericIcInput(input)
  if (!valid.ok) return valid
  const draft = valid.draft
  const { id, reuse } = uniqueIdFor(project, draft)
  const spec: CustomPartSpec = { id, ...draft }
  const problems = customPartProblems(spec, project.symbols)
  if (problems.length) return { ok: false, problems }
  let part: PartDef
  try {
    part = buildCustomPart(spec, project.symbols)
  } catch (e) {
    return { ok: false, problems: [e instanceof Error ? e.message : String(e)] }
  }
  registerPart(part)
  const existing = project.parts?.find((s) => s.id === id)
  const parts = existing ? project.parts! : [...(project.parts ?? []), spec]
  const withPart: Project = existing
    ? project
    : { ...project, parts, updatedAt: Date.now() }
  const spot = freeSchematicSpot(withPart, part, 0)
  const placed = addComponent(withPart, id, { footprint: spec.footprint, sch: spot })
  return { ok: true, project: placed.project, spec, part, component: placed.component, addedPart: !reuse && !existing }
}

/** Whether a Parts search query is asking for the Generic IC builder: a standalone generic/ic/chip word or phrase. */
export function isGenericIcQuery(query: string): boolean {
  return /\b(?:generic|ics?|chips?)\b/.test(query.trim().toLowerCase())
}
