import { buildCustomPart, customPartId, customPartProblems } from "./customParts"
import { DIGIKEY_PART_NUMBER_PATTERN } from "./digikey"
import { registerSharedFootprints } from "./footprints"
import { registerLibraryModels, resetLibraryModels } from "./libraryModels"
import { setRepositoryPartDefs, unitTwinId } from "./library"
import { MODEL_FORMATS, modelAssignment, setModel } from "./models3d"
import { footprintSupportsMount, MODEL_MOUNTS } from "./mounts"
import type { CustomPartSpec, FootprintDef, Model3D, ModelAssignment, ModelMount, PartDef, Project, SymbolDrawing } from "./types"

/**
 * A part in the shared parts repository: the same plain-data definition a project part keeps,
 * with its land pattern(s), any symbol drawing and its 3D model. Repository parts are visible to
 * every project on this server and can be added by a person in the editor or an agent link.
 * Nothing here is compiled into the application: a part registered while the server runs is
 * available to the next project opened.
 */
export interface DigiKeyLink {
  /** Canonical DigiKey part number (e.g. "296-1234-5-ND"), the cache key. */
  partNumber: string
  /** Manufacturer part number as DigiKey returned it. */
  mpn: string
  manufacturer?: string
  /** The MPN or DigiKey number the user typed when linking. */
  query: string
  linkedAt: number
  recheckedAt?: number
  /** If the product's datasheet PDF is cached: its SHA-256 (also in product cache). */
  datasheetSha256?: string
  /** Canonical DigiKey product page from the resolved product. */
  productUrl?: string
  /** Source datasheet URL from the resolved product. */
  datasheetUrl?: string
  /** Last recheck error, null/absent when the last recheck succeeded. */
  lastError?: string | null
}

export interface RepositoryPartEntry {
  /** The part's id: `spec.id` (a slug plus hash of the definition). */
  id: string
  /** The part definition, stored as a project part would be. */
  spec: CustomPartSpec
  /** Own land patterns the definition needs, beyond the library and footprinter. */
  footprints?: FootprintDef[]
  /** Symbol drawings the definition names (usually one `drawing` entry). */
  symbols?: Record<string, SymbolDrawing>
  /** The part's default 3D model on `spec.footprint`, when it has one. */
  model?: Model3D | null
  /** Extra mounted models by mount mode (e.g. `female_socket` for a module on socket strips). */
  mountModels?: Partial<Record<ModelMount, Model3D>>
  /** Optional cached DigiKey product link; ignored when the part is built for the editor. */
  digikey?: DigiKeyLink
  createdAt?: number
  updatedAt?: number
}

const SHA256 = /^[a-f0-9]{64}$/
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

function bad(message: string): never {
  throw new Error(message)
}

function vector3(value: unknown, field: string): { x: number; y: number; z: number } {
  if (!isRecord(value)) bad(`${field} must be an object with x, y and z.`)
  const out = { x: value.x, y: value.y, z: value.z }
  for (const axis of ["x", "y", "z"] as const) {
    if (typeof out[axis] !== "number" || !Number.isFinite(out[axis])) bad(`${field}.${axis} must be a finite number.`)
  }
  return { x: out.x as number, y: out.y as number, z: out.z as number }
}

/** Parse and validate one model reference stored in a repository entry. */
export function parseRepositoryModel(raw: unknown, field = "model"): Model3D {
  if (!isRecord(raw)) bad(`${field} must be an object.`)
  if (raw.source !== "file" && raw.source !== "supplier" && raw.source !== "kicad") bad(`${field}.source is invalid.`)
  if (typeof raw.id !== "string" || !raw.id.trim()) bad(`${field}.id must be a non-empty string.`)
  if (raw.source === "file" && !SHA256.test(raw.id)) bad(`${field}.id must be the lowercase hex SHA-256 of the model file.`)
  if (typeof raw.name !== "string" || !raw.name.trim()) bad(`${field}.name must be a non-empty string.`)
  if (typeof raw.format !== "string" || !MODEL_FORMATS.includes(raw.format as never)) bad(`${field}.format is invalid.`)
  if (raw.origin !== "model" && raw.origin !== "center") bad(`${field}.origin must be "model" or "center".`)
  const model: Model3D = {
    source: raw.source as Model3D["source"],
    id: raw.id,
    name: raw.name.trim(),
    format: raw.format as Model3D["format"],
    origin: raw.origin as Model3D["origin"],
    offset: vector3(raw.offset, `${field}.offset`),
    rotation: vector3(raw.rotation, `${field}.rotation`),
  }
  if (raw.scale !== undefined) {
    if (typeof raw.scale !== "number" || !Number.isFinite(raw.scale) || raw.scale <= 0) bad(`${field}.scale must be a positive number.`)
    model.scale = raw.scale
  }
  if (raw.stretch !== undefined) {
    const s = vector3(raw.stretch, `${field}.stretch`)
    if (s.x <= 0 || s.y <= 0 || s.z <= 0) bad(`${field}.stretch must be positive.`)
    model.stretch = s
  }
  if (raw.named !== undefined) {
    if (typeof raw.named !== "string") bad(`${field}.named must be a string.`)
    model.named = raw.named
  }
  if (raw.attribution !== undefined) {
    if (typeof raw.attribution !== "string") bad(`${field}.attribution must be a string.`)
    model.attribution = raw.attribution
  }
  if (raw.mount !== undefined) {
    if (typeof raw.mount !== "string" || !(MODEL_MOUNTS as readonly string[]).includes(raw.mount)) bad(`${field}.mount is invalid.`)
    model.mount = raw.mount as ModelMount
  }
  if (raw.preMounted !== undefined) {
    if (raw.preMounted !== true) bad(`${field}.preMounted must be true when present.`)
    model.preMounted = true
  }
  return model
}

function parseDigiKeyLink(raw: unknown): DigiKeyLink {
  if (!isRecord(raw)) bad("digikey must be an object.")
  if (typeof raw.partNumber !== "string" || !raw.partNumber.trim()) bad("digikey.partNumber must be a non-empty string.")
  const partNumber = raw.partNumber.trim()
  if (partNumber.length > 100 || /[\u0000-\u001f\u007f]/.test(partNumber)) bad("digikey.partNumber must be at most 100 characters with no control characters.")
  if (!DIGIKEY_PART_NUMBER_PATTERN.test(partNumber)) bad("digikey.partNumber must be a valid DigiKey part number.")
  if (typeof raw.mpn !== "string") bad("digikey.mpn must be a string.")
  if (raw.manufacturer !== undefined && typeof raw.manufacturer !== "string") bad("digikey.manufacturer must be a string.")
  if (raw.query !== undefined && typeof raw.query !== "string") bad("digikey.query must be a string.")
  if (typeof raw.linkedAt !== "number" || !Number.isFinite(raw.linkedAt)) bad("digikey.linkedAt must be a finite number.")
  if (raw.recheckedAt !== undefined && (typeof raw.recheckedAt !== "number" || !Number.isFinite(raw.recheckedAt))) bad("digikey.recheckedAt must be a finite number.")
  if (raw.datasheetSha256 !== undefined && (typeof raw.datasheetSha256 !== "string" || !SHA256.test(raw.datasheetSha256))) bad("digikey.datasheetSha256 must be a lowercase hex SHA-256.")
  if (raw.lastError !== undefined && raw.lastError !== null && typeof raw.lastError !== "string") bad("digikey.lastError must be a string or null.")
  const linkUrl = (value: unknown, field: string): string => {
    if (typeof value !== "string") bad(`${field} must be a string.`)
    const trimmed = value.trim()
    if (!trimmed || trimmed.length > 500 || /[\u0000-\u001f\u007f]/.test(trimmed)) bad(`${field} must be 1 to 500 characters with no control characters.`)
    if (!/^https?:\/\//i.test(trimmed)) bad(`${field} must start with http:// or https://.`)
    return trimmed
  }
  const link: DigiKeyLink = {
    partNumber,
    mpn: raw.mpn,
    query: typeof raw.query === "string" ? raw.query : raw.mpn || partNumber,
    linkedAt: raw.linkedAt,
  }
  if (typeof raw.manufacturer === "string") link.manufacturer = raw.manufacturer
  if (typeof raw.recheckedAt === "number") link.recheckedAt = raw.recheckedAt
  if (typeof raw.datasheetSha256 === "string") link.datasheetSha256 = raw.datasheetSha256
  if (raw.productUrl !== undefined) link.productUrl = linkUrl(raw.productUrl, "digikey.productUrl")
  if (raw.datasheetUrl !== undefined) link.datasheetUrl = linkUrl(raw.datasheetUrl, "digikey.datasheetUrl")
  if (raw.lastError === null || typeof raw.lastError === "string") link.lastError = raw.lastError
  return link
}

function parseFootprint(raw: unknown, index: number): FootprintDef {
  const at = `footprints[${index}]`
  if (!isRecord(raw)) bad(`${at} must be an object.`)
  if (typeof raw.name !== "string" || !raw.name.trim()) bad(`${at}.name is required.`)
  if (!Array.isArray(raw.pads)) bad(`${at}.pads must be a list.`)
  for (const [i, pad] of raw.pads.entries()) {
    if (!isRecord(pad)) bad(`${at}.pads[${i}] must be an object.`)
    if (typeof pad.x !== "number" || !Number.isFinite(pad.x) || typeof pad.y !== "number" || !Number.isFinite(pad.y)) bad(`${at}.pads[${i}] needs numeric x and y.`)
    if (typeof pad.width !== "number" || !Number.isFinite(pad.width) || typeof pad.height !== "number" || !Number.isFinite(pad.height)) bad(`${at}.pads[${i}] needs numeric width and height.`)
  }
  const box = raw.courtyard
  if (box !== undefined && box !== null && (!isRecord(box) || !["minX", "maxX", "minY", "maxY"].every((k) => typeof box[k] === "number"))) bad(`${at}.courtyard is invalid.`)
  return raw as unknown as FootprintDef
}

function parseSpec(raw: unknown): CustomPartSpec {
  if (!isRecord(raw)) bad("spec must be an object.")
  if (typeof raw.name !== "string" || !raw.name.trim()) bad("spec.name is required.")
  if (typeof raw.description !== "string") bad("spec.description must be a string.")
  if (typeof raw.category !== "string") bad("spec.category is required.")
  if (typeof raw.refPrefix !== "string") bad("spec.refPrefix is required.")
  if (typeof raw.footprint !== "string") bad("spec.footprint must be a string.")
  if (!Array.isArray(raw.pins)) bad("spec.pins must be a list.")
  for (const [i, pin] of raw.pins.entries()) {
    if (!isRecord(pin) || typeof pin.number !== "string" || typeof pin.name !== "string") bad(`spec.pins[${i}] needs number and name.`)
  }
  if (raw.props !== undefined && !isRecord(raw.props)) bad("spec.props must be an object.")
  if (raw.props && Object.values(raw.props).some((v) => typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean")) bad("spec.props values must be strings.")
  return raw as unknown as CustomPartSpec
}

/** Parse, validate and normalise one repository entry from JSON or an API call. Throws with a reason. */
export function parseRepositoryEntry(raw: unknown, forceId?: string): RepositoryPartEntry {
  if (!isRecord(raw)) bad("The repository entry must be an object.")
  const specIn = isRecord(raw.spec) ? raw.spec : raw
  const spec = parseSpec(specIn)
  const rawId = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : undefined
  if (forceId && rawId && rawId !== forceId) bad("The entry id must match the part id.")
  const givenId = forceId ?? rawId ?? (typeof spec.id === "string" && spec.id.trim() ? spec.id.trim() : undefined)
  if (givenId && typeof spec.id === "string" && spec.id && spec.id !== givenId) bad("The entry id must match the part id.")
  const baseSpec: Omit<CustomPartSpec, "id"> = {
    ...spec,
    name: spec.name.trim(),
    description: spec.description.trim(),
    refPrefix: spec.refPrefix.trim().toUpperCase(),
    footprint: spec.footprint.trim(),
  }
  if (!baseSpec.category) bad("spec.category is required.")
  const computed = customPartId(baseSpec)
  const id = givenId ?? computed
  const entrySpec: CustomPartSpec = { ...baseSpec, id }
  if (entrySpec.props === undefined) entrySpec.props = {}
  const cleanProps: Record<string, string> = {}
  for (const [k, v] of Object.entries(entrySpec.props)) cleanProps[k.trim()] = String(v).trim()
  entrySpec.props = cleanProps
  if (entrySpec.keywords !== undefined) {
    if (!Array.isArray(entrySpec.keywords) || entrySpec.keywords.some((k) => typeof k !== "string")) bad("spec.keywords must be a list of strings.")
    entrySpec.keywords = [...new Set(entrySpec.keywords.map((k) => k.trim()).filter(Boolean))]
  }
  if (entrySpec.padAlias !== undefined) {
    if (!isRecord(entrySpec.padAlias) || Object.values(entrySpec.padAlias).some((v) => typeof v !== "string")) bad("spec.padAlias must be an object of strings.")
  }
  if (entrySpec.symbol !== undefined && typeof entrySpec.symbol !== "string") bad("spec.symbol must be a string.")
  if (entrySpec.drawing !== undefined && typeof entrySpec.drawing !== "string") bad("spec.drawing must be a string.")
  if (entrySpec.valueProp !== undefined && typeof entrySpec.valueProp !== "string") bad("spec.valueProp must be a string.")
  const footprints = raw.footprints === undefined ? [] : Array.isArray(raw.footprints) ? raw.footprints.map(parseFootprint) : bad("footprints must be a list.")
  const symbols = raw.symbols === undefined ? {} : isRecord(raw.symbols) ? (raw.symbols as Record<string, SymbolDrawing>) : bad("symbols must be an object.")
  const model = raw.model === undefined || raw.model === null ? null : parseRepositoryModel(raw.model, "model")
  // Validate the definition with its own land patterns and symbol drawings available.
  try {
    registerSharedFootprints(footprints)
  } catch {
    bad("footprints could not be registered.")
  }
  const mountModels: Partial<Record<ModelMount, Model3D>> = {}
  if (raw.mountModels !== undefined) {
    if (!isRecord(raw.mountModels)) bad("mountModels must be an object.")
    for (const [mount, value] of Object.entries(raw.mountModels)) {
      if (!(MODEL_MOUNTS as readonly string[]).includes(mount)) bad(`mountModels.${mount} is not a mount mode.`)
      if (value === undefined || value === null) continue
      const parsed = parseRepositoryModel(value, `mountModels.${mount}`)
      if (!footprintSupportsMount(entrySpec.footprint, mount as ModelMount) && mount !== "pins_under" && mount !== "pins_over") {
        bad(`mountModels.${mount} needs a footprint with plated through-hole pads.`)
      }
      mountModels[mount as ModelMount] = { ...parsed, mount: mount as ModelMount, preMounted: true }
    }
  }
  const problems = customPartProblems(entrySpec, symbols)
  if (problems.length) bad(`The part can't be built: ${problems.join("; ")}.`)
  try {
    buildCustomPart(entrySpec, symbols)
  } catch (error) {
    bad(`The part can't be built: ${error instanceof Error ? error.message : String(error)}.`)
  }
  const digikey = raw.digikey === undefined ? undefined : parseDigiKeyLink(raw.digikey)
  const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : undefined
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : undefined
  return {
    id,
    spec: entrySpec,
    ...(footprints.length && { footprints }),
    ...(Object.keys(symbols).length && { symbols }),
    model,
    ...(Object.keys(mountModels).length && { mountModels }),
    ...(digikey && { digikey }),
    ...(createdAt !== undefined && { createdAt }),
    ...(updatedAt !== undefined && { updatedAt }),
  }
}

export function parseRepositoryEntries(raw: unknown): RepositoryPartEntry[] {
  const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.entries) ? raw.entries : bad("The repository file must hold an entries list.")
  const entries = list.map((item, index) => {
    try {
      return parseRepositoryEntry(item)
    } catch (error) {
      throw new Error(`entries[${index}]: ${error instanceof Error ? error.message : String(error)}`)
    }
  })
  const seen = new Set<string>()
  for (const entry of entries) {
    if (seen.has(entry.id)) bad(`The repository lists ${entry.id} twice.`)
    seen.add(entry.id)
  }
  return entries
}

let currentEntries: RepositoryPartEntry[] = []

/** The entries installed in this process, as the library and the editor show them. */
export const repositoryEntries = (): readonly RepositoryPartEntry[] => currentEntries

export const repositoryEntry = (id: string): RepositoryPartEntry | null => currentEntries.find((e) => e.id === id) ?? null

/**
 * Make a set of repository entries the ones the editor resolves: build their parts, register
 * their land patterns and models, and replace the process-wide repository registry. Returns the
 * entries that could be built; a broken entry is skipped rather than taking the library down.
 */
export function installRepositoryEntries(entries: readonly RepositoryPartEntry[]): RepositoryPartEntry[] {
  const installed: RepositoryPartEntry[] = []
  const defs: PartDef[] = []
  const models: ModelAssignment[] = []
  for (const raw of entries) {
    let entry: RepositoryPartEntry
    try {
      entry = parseRepositoryEntry(raw)
    } catch {
      continue
    }
    try {
      registerSharedFootprints(entry.footprints ?? [])
      const part = buildCustomPart(entry.spec, entry.symbols ?? {})
      installed.push(entry)
      defs.push(part)
      if (part.units && part.units.count > 1 && !part.powerNet && !part.unitOf) {
        defs.push({ ...part, id: unitTwinId(part.id), footprints: [], unitOf: part.id })
      }
      if (entry.model) models.push({ part: entry.spec.id, footprint: entry.spec.footprint, model: entry.model })
      for (const [mount, model] of Object.entries(entry.mountModels ?? {})) {
        if (model) models.push({ part: entry.spec.id, footprint: entry.spec.footprint, model: { ...model, mount: mount as ModelMount, preMounted: true } })
      }
    } catch {
      // Skip a definition that cannot be built.
    }
  }
  currentEntries = installed
  setRepositoryPartDefs(defs)
  resetLibraryModels()
  registerLibraryModels(models, true)
  return installed
}

/** An entry for a project part, carrying its own land pattern, symbol drawing and model. */
export function repositoryEntryFromSpec(
  project: Pick<Project, "footprints" | "symbols">,
  spec: CustomPartSpec,
  model: Model3D | null | undefined,
): RepositoryPartEntry {
  const footprints = (project.footprints ?? []).filter((f) => f.name === spec.footprint)
  const symbols = spec.drawing && project.symbols?.[spec.drawing] ? { [spec.drawing]: project.symbols[spec.drawing] } : undefined
  const existing = repositoryEntry(spec.id)
  return {
    id: spec.id,
    spec,
    ...(footprints.length && { footprints }),
    ...(symbols && { symbols }),
    model: model ?? null,
    // Saving an edited repository part from a project keeps its DigiKey link; unlink is its own action.
    ...(existing?.digikey && { digikey: existing.digikey }),
  }
}

/** An entry for one of the project's own parts, with the model assigned to it in the project. */
export function repositoryEntryFromProject(project: Project, partId: string): RepositoryPartEntry | null {
  const id = partId.endsWith("@sub") ? partId.slice(0, -4) : partId
  const spec = project.parts?.find((s) => s.id === id)
  if (!spec) return null
  const model = modelAssignment(project, id, spec.footprint)
  return repositoryEntryFromSpec(project, spec, model)
}

/**
 * Add a repository entry's definition to a project as a project part, with its model and own
 * land/symbols, if the project doesn't already have that part. The project keeps its own copy, so
 * it opens on its own later even if the repository entry changes; a model already assigned in the
 * project is left alone. Pure: returns the next project and the part id.
 */
export function addRepositoryEntryToProject(project: Project, entry: RepositoryPartEntry): { project: Project; spec: CustomPartSpec; added: boolean } | { error: string } {
  try {
    registerSharedFootprints(entry.footprints ?? [])
  } catch {
    return { error: `The land pattern of ${entry.spec.name} could not be registered.` }
  }
  const problems = customPartProblems(entry.spec, entry.symbols ?? {})
  if (problems.length) return { error: `Can't place ${entry.spec.name}: ${problems.join("; ")}.` }
  const existing = project.parts?.find((s) => s.id === entry.spec.id)
  if (existing) {
    const model = entry.model
    const assigned = modelAssignment(project, existing.id, existing.footprint)
    const next = model && !assigned ? setModel(project, existing.id, existing.footprint, model) : project
    return { project: next, spec: existing, added: false }
  }
  const own = entry.footprints ?? []
  const footprints = [...(project.footprints ?? [])]
  for (const def of own) if (!footprints.some((f) => f.name === def.name)) footprints.push(def)
  const symbols = { ...(project.symbols ?? {}) }
  for (const [key, drawing] of Object.entries(entry.symbols ?? {})) symbols[key] = drawing
  let next: Project = {
    ...project,
    parts: [...(project.parts ?? []), entry.spec],
    ...(footprints.length && { footprints }),
    ...(Object.keys(symbols).length && { symbols }),
    updatedAt: Date.now(),
  }
  if (entry.model && !modelAssignment(next, entry.spec.id, entry.spec.footprint)) {
    next = setModel(next, entry.spec.id, entry.spec.footprint, entry.model)
  }
  return { project: next, spec: entry.spec, added: true }
}

/** Make sure parts used by a project from the repository are copied into the project file (and its model assignment). */
export function attachRepositoryParts(project: Project): Project {
  if (!currentEntries.length) return project
  let next = project
  const missing = new Set<string>()
  for (const c of project.components) {
    const id = c.partId.endsWith("@sub") ? c.partId.slice(0, -4) : c.partId
    if (!next.parts?.some((s) => s.id === id) && repositoryEntry(id)) missing.add(id)
  }
  for (const id of missing) {
    const entry = repositoryEntry(id)
    if (!entry) continue
    const added = addRepositoryEntryToProject(next, entry)
    if ("project" in added) next = added.project
  }
  // A repository model variant chosen in the project for a repository part should carry its model on that footprint too.
  return next
}
