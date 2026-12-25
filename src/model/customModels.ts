import { registerLibraryModels } from "./libraryModels"
import { MODEL_FORMATS } from "./models3d"
import { MODEL_MOUNTS } from "./mounts"
import type { Model3D, Model3DFormat, ModelAssignment, ModelMount } from "./types"

// Parsing for a list of model assignments (a manifest of `{ models: [{ part, footprint, model }] }`):
// used by tests and any host that registers model placements at runtime. Nothing is shipped
// pre-filled in the app; parts and their models live in the shared parts repository.

const SHA256 = /^[a-f0-9]{64}$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} must be a non-empty string.`)
  return value.trim()
}

function vector3(value: unknown, field: string): { x: number; y: number; z: number } {
  if (!isRecord(value)) throw new Error(`${field} must be an object with x, y and z.`)
  const out = { x: value.x, y: value.y, z: value.z }
  for (const axis of ["x", "y", "z"] as const) {
    if (typeof out[axis] !== "number" || !Number.isFinite(out[axis])) {
      throw new Error(`${field}.${axis} must be a finite number.`)
    }
  }
  return { x: out.x as number, y: out.y as number, z: out.z as number }
}

/**
 * Reads and validates a custom-model manifest: `{ models: [{ part, footprint, model }] }`, each
 * model a packaged file by the SHA-256 of its bytes, placed by its own origin. Throws on anything
 * else, naming the entry and field.
 */
export function parseCustomModelManifest(raw: unknown): ModelAssignment[] {
  if (!isRecord(raw) || !Array.isArray(raw.models)) {
    throw new Error("The custom model manifest must be an object with a models array.")
  }
  return raw.models.map((value, index): ModelAssignment => {
    const at = `models[${index}]`
    if (!isRecord(value)) throw new Error(`${at} must be an object.`)
    const part = nonEmpty(value.part, `${at}.part`)
    const footprint = nonEmpty(value.footprint, `${at}.footprint`)
    if (!isRecord(value.model)) throw new Error(`${at}.model must be an object.`)
    const rawModel = value.model
    if (rawModel.source !== "file") throw new Error(`${at}.model.source must be "file".`)
    if (typeof rawModel.id !== "string" || !SHA256.test(rawModel.id)) {
      throw new Error(`${at}.model.id must be the lowercase hex SHA-256 of the model file.`)
    }
    if (typeof rawModel.name !== "string" || !rawModel.name.trim()) {
      throw new Error(`${at}.model.name must be a non-empty string.`)
    }
    if (typeof rawModel.format !== "string" || !MODEL_FORMATS.includes(rawModel.format as Model3DFormat)) {
      throw new Error(`${at}.model.format must be one of ${MODEL_FORMATS.join(", ")}.`)
    }
    if (rawModel.origin !== "model") throw new Error(`${at}.model.origin must be "model".`)
    const offset = vector3(rawModel.offset, `${at}.model.offset`)
    const rotation = vector3(rawModel.rotation, `${at}.model.rotation`)
    let scale: number | undefined
    if (rawModel.scale !== undefined) {
      if (typeof rawModel.scale !== "number" || !Number.isFinite(rawModel.scale) || rawModel.scale <= 0) {
        throw new Error(`${at}.model.scale must be a positive finite number.`)
      }
      scale = rawModel.scale
    }
    let mount: ModelMount | undefined
    if (value.mount !== undefined) {
      if (typeof value.mount !== "string" || !MODEL_MOUNTS.includes(value.mount as ModelMount)) {
        throw new Error(`${at}.mount must be one of ${MODEL_MOUNTS.join(", ")}.`)
      }
      mount = value.mount as ModelMount
    }
    const model: Model3D = {
      source: "file",
      id: rawModel.id,
      name: rawModel.name.trim(),
      format: rawModel.format as Model3DFormat,
      origin: "model",
      offset,
      rotation,
      ...(scale !== undefined ? { scale } : {}),
      ...(mount ? { mount, ...(mount !== "pins_under" ? { preMounted: true as const } : {}) } : {}),
    }
    return { part, footprint, model }
  })
}

/** Registers a parsed manifest's model assignments on the library lookup. */
export function registerCustomModels(raw: unknown): void {
  registerLibraryModels(parseCustomModelManifest(raw))
}
