import TABLE from "./libraryModels.json"
import type { Model3D, ModelAssignment, ModelMount } from "./types"

// The KiCad models the built-in parts are drawn with (`libraryModelSources.ts` says which, and
// `tests/library-models.generate.test.ts` placed each on our footprint). A project that gives a
// part on a footprint a model of its own (`Project.models`) is drawn with that instead.
//
// A host may also register packaged built-in models (`customModels.ts` in the web app); they fill
// in parts the KiCad table has no model for and never replace one of its entries. The desktop app
// never registers any, so it keeps resolving the KiCad table alone.

const BY_KEY = new Map(TABLE.models.map((m) => [`${m.part}\n${m.footprint}`, m.model as Model3D]))

let registered: Map<string, Model3D> | null = null
let registeredVariants: Map<string, Model3D> | null = null

/** Adds packaged built-in models for parts the KiCad table has none for, and their mount variants. */
export function registerLibraryModels(entries: readonly ModelAssignment[]): void {
  const models = registered ?? (registered = new Map())
  const variants = registeredVariants ?? (registeredVariants = new Map())
  for (const { part, footprint, model } of entries) {
    if (model.mount && model.mount !== "pins_under") {
      variants.set(`${part}\n${footprint}\n${model.mount}`, model)
      continue
    }
    models.set(`${part}\n${footprint}`, model)
  }
}

/** Clears the packaged built-in models a host registered (for tests and reloads). */
export function resetLibraryModels(): void {
  registered = null
  registeredVariants = null
}

/** A registered built-in mount variant for a part on a footprint, or null when the host has none. */
export function libraryMountVariant(part: string, footprint: string, mount: ModelMount): Model3D | null {
  if (mount === "pins_under" || !registeredVariants) return null
  return registeredVariants.get(`${part}\n${footprint}\n${mount}`) ?? registeredVariants.get(`*\n${footprint}\n${mount}`) ?? null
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
    BY_KEY.get(key) ??
    BY_KEY.get(`*\n${footprint}`) ??
    registered?.get(key) ??
    registered?.get(`*\n${footprint}`) ??
    null
  )
}
