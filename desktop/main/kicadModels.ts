import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { fetchKicadModel, isKicadModelId, KICAD_MODEL_INVALID_ID_ERROR, type KicadModelFetch } from "../../src/model/supplier/kicadModelFetch"

// KiCad's 3D models, which the built-in parts and imported KiCad boards are drawn with in 3D, in the
// STEP export and in `look`: STEP files of KiCad's 3D library, fetched from its repository at a
// release tag, as the hosted app's server fetches them, and kept in the app's data folder, so a
// model drawn once is drawn again offline.

/** A model's bytes, or why there are none, as a sentence for the user (an Error doesn't cross IPC as it is). */
export type ModelOutcome = { bytes: Uint8Array } | { error: string }

export interface KicadModelsOptions {
  /** Where fetched files are kept: `<dir>/<release>/<Library.3dshapes>/<name>.step`. */
  cacheDir: string
  fetch?: KicadModelFetch
}

/** The model with the parts index's id `<release>/<Library.3dshapes>/<name>.step`, from the copy kept here or from KiCad. */
export function kicadModels({ cacheDir, fetch: fetchImpl = fetch }: KicadModelsOptions): (id: string) => Promise<ModelOutcome> {
  // One fetch per file however many windows and parts ask for it at once.
  const pending = new Map<string, Promise<ModelOutcome>>()

  async function get(id: string): Promise<ModelOutcome> {
    // The id is checked here too: it names a file on disk and a URL, and only a page asked for it.
    if (!isKicadModelId(id)) return { error: KICAD_MODEL_INVALID_ID_ERROR }
    const segments = id.split("/")
    const file = path.join(cacheDir, ...segments)
    try {
      return { bytes: await readFile(file) }
    } catch {
      // Not kept yet.
    }
    const fetched = await fetchKicadModel(id, { fetch: fetchImpl })
    if (fetched.kind !== "ok") return { error: fetched.kind === "error" ? fetched.error : KICAD_MODEL_INVALID_ID_ERROR }
    const { bytes } = fetched
    try {
      await mkdir(path.dirname(file), { recursive: true })
      const partial = `${file}.${process.pid}.partial`
      await writeFile(partial, bytes)
      await rename(partial, file)
    } catch {
      // Drawn this time anyway; fetched again next time.
    }
    return { bytes }
  }

  return (id) => {
    let outcome = pending.get(id)
    if (!outcome) {
      outcome = get(id).finally(() => pending.delete(id))
      pending.set(id, outcome)
    }
    return outcome
  }
}
