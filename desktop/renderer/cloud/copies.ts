import type { ModelFileStore } from "../../../src"
import { modelFileFormat } from "./modelFiles"

// A project copied between this computer and the account takes the files it names along: 3D models and pictures the
// user added are kept by the place's file store, not in the project, and the other place's store doesn't have them.

/** A file's id: the SHA-256 of its bytes, as lowercase hex. */
const FILE_ID = /^[0-9a-f]{64}$/

/** What the project says of a file it names: a 3D model's name and format; a picture says neither. */
export interface NamedFile {
  name?: string
  format?: string
}

/** The files a project names, by id, with what the project says of each. */
export function filesNamedIn(content: string): Map<string, NamedFile> {
  const found = new Map<string, NamedFile>()
  const walk = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(walk)
    if (!value || typeof value !== "object") return
    const item = value as Record<string, unknown>
    for (const field of Object.values(item)) {
      if (typeof field === "string" && FILE_ID.test(field)) {
        if (!found.has(field))
          found.set(field, {
            name: typeof item.name === "string" && item.name ? item.name : undefined,
            format: typeof item.format === "string" ? item.format : undefined,
          })
      } else walk(field)
    }
  }
  walk(JSON.parse(content))
  return found
}

/** A name to keep a file under that says its kind, as the account's store needs: the project's own, or one from its bytes. */
export function keptName(named: NamedFile, bytes: ArrayBuffer): string {
  const name = named.name ?? "file"
  if (modelFileFormat(name)) return name
  if (named.format) return `${name}.${named.format}`
  const head = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength))
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return `${name}.png`
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return `${name}.jpg`
  return name
}

/**
 * Copy the files a project names from one place's store to the other's, for the copy (`to.projectId`). Best effort: a
 * file the first store doesn't have, or that won't copy, is left, and those parts show their pads, as they would have.
 */
export async function copyFiles(content: string, from: { store: ModelFileStore; projectId: string }, to: { store: ModelFileStore; projectId: string }): Promise<void> {
  for (const [id, named] of filesNamedIn(content)) {
    try {
      const bytes = await from.store.get(id, undefined, from.projectId)
      if (bytes) await to.store.put({ name: keptName(named, bytes), bytes }, undefined, to.projectId)
    } catch {
      // Left out: the copy shows that part's pads, or the picture's placeholder.
    }
  }
}
