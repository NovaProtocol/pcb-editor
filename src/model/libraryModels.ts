import TABLE from "./libraryModels.json"
import type { Model3D, ModelAssignment, ModelMount } from "./types"

// The KiCad models the built-in parts are drawn with (`libraryModelSources.ts` says which, and
// `tests/library-models.generate.test.ts` placed each on our footprint). A project that gives a
// part on a footprint a model of its own (`Project.models`) is drawn with that instead.
//
// A host may also register runtime models (the shared parts repository does): they fill in parts
// the KiCad table has no model for. The repository's own exact part models also beat a package
// wildcard entry, since they were authored for that very part's footprint.

const BY_KEY = new Map(TABLE.models.map((m) => [`${m.part}\n${m.footprint}`, m.model as Model3D]))

let registered: Map<string, Model3D> | null = null
let registeredVariants: Map<string, Model3D> | null = null
let preferred: Map<string, Model3D> | null = null
let preferredVariants: Map<string, Model3D> | null = null

/**
 * Adds runtime models for parts the KiCad table has none for, and their mount variants. With
 * `preferred`, an exact part model also beats a package's wildcard KiCad entry (the shared parts
 * repository's own parts, which were made for that exact footprint); without it the KiCad table
 * keeps priority over a wildcard.
 */
export function registerLibraryModels(entries: readonly ModelAssignment[], preferExact = false): void {
  const models = (preferExact ? (preferred ??= new Map()) : (registered ??= new Map()))
  const variants = (preferExact ? (preferredVariants ??= new Map()) : (registeredVariants ??= new Map()))
  for (const { part, footprint, model } of entries) {
    if (model.mount && model.mount !== "pins_under") {
      variants.set(`${part}\n${footprint}\n${model.mount}`, model)
      continue
    }
    models.set(`${part}\n${footprint}`, model)
  }
}

/** Clears the runtime models a host registered (for tests and reloads). */
export function resetLibraryModels(): void {
  registered = null
  registeredVariants = null
  preferred = null
  preferredVariants = null
}

/** A registered built-in mount variant for a part on a footprint, or null when the host has none. */
export function libraryMountVariant(part: string, footprint: string, mount: ModelMount): Model3D | null {
  if (mount === "pins_under") return null
  const key = `${part}\n${footprint}\n${mount}`
  return preferredVariants?.get(key) ?? preferredVariants?.get(`*\n${footprint}\n${mount}`) ?? registeredVariants?.get(key) ?? registeredVariants?.get(`*\n${footprint}\n${mount}`) ?? null
}

/**
 * The model a part has on a footprint without the project giving it one: a built-in part's own
 * (`resistor` on `0603`), else the package's whatever part is in it (`soic8`), else a host's
 * registered built-in model, else none. With a mount mode, a registered variant for that mode and
 * footprint comes first, falling back to the default model when no variant was registered; the
 * default lookup is unchanged.
 */
export function libraryModel(part: string, footprint: string, mount?: ModelMount): Model3D | null {
  if (mount) {
    const variant = libraryMountVariant(part, footprint, mount)
    if (variant) return variant
  }
  const key = `${part}\n${footprint}`
  return (
    preferred?.get(key) ??
    BY_KEY.get(key) ??
    BY_KEY.get(`*\n${footprint}`) ??
    registered?.get(key) ??
    registered?.get(`*\n${footprint}`) ??
    preferred?.get(`*\n${footprint}`) ??
    null
  )
}
