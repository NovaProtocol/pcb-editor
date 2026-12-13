import type { ConvexReactClient } from "convex/react"
import type { ModelFileStore } from "../../../src"
import { api } from "./api"

// The 3D model files added to the account's projects, kept in the account beside the projects that name them, as the
// hosted app keeps them: a file is named by the SHA-256 of its bytes, uploaded only when the account doesn't keep it
// already, and goes to the account of the project's owner. Failures are sentences for the user.

type ModelFileFormat = "step" | "obj" | "wrl" | "stl" | "glb" | "png" | "jpg" | "zip"

const BY_EXTENSION: Record<string, ModelFileFormat> = {
  step: "step",
  stp: "step",
  obj: "obj",
  wrl: "wrl",
  vrml: "wrl",
  stl: "stl",
  glb: "glb",
  png: "png",
  jpg: "jpg",
  jpeg: "jpg",
  zip: "zip",
}

/** A model file's format, from its name's extension; null for one the editor can't draw. */
export function modelFileFormat(name: string): ModelFileFormat | null {
  const extension = name.trim().toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]
  return (extension && BY_EXTENSION[extension]) || null
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

async function reach<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch {
    throw new Error("Couldn't reach your account's model files. Check your connection, or sign in again.")
  }
}

export function cloudModelFiles(convex: ConvexReactClient): ModelFileStore {
  return {
    async put({ name, bytes }, signal, projectId) {
      const format = modelFileFormat(name)
      if (!format) throw new Error("A model file has to be STEP, OBJ, WRL, STL or GLB, and an image PNG or JPEG.")
      const id = await sha256Hex(bytes)
      signal?.throwIfAborted()
      if (await reach(() => convex.query(api.modelFiles.has, { id, projectId }))) return id
      signal?.throwIfAborted()
      const upload = await reach(() => convex.mutation(api.modelFiles.generateUploadUrl, { size: bytes.byteLength, projectId }))
      if (!upload.ok) throw new Error(upload.message)
      let res: Response
      try {
        res = await fetch(upload.url, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes, signal })
      } catch (error) {
        if (signal?.aborted) throw error
        throw new Error("Couldn't upload the model file. Check your connection.")
      }
      const sent = res.ok ? ((await res.json().catch(() => null)) as { storageId?: unknown } | null) : null
      if (typeof sent?.storageId !== "string") throw new Error(`Couldn't upload the model file (${res.status}).`)
      // Registered even when the caller has given up by now: an upload nothing names stays in storage for good.
      const storageId = sent.storageId
      const kept = await reach(() => convex.mutation(api.modelFiles.register, { storageId, id, name, format, projectId }))
      if (!kept.ok) throw new Error(kept.message)
      return id
    },
    async get(id, signal, projectId) {
      const file = await reach(() => convex.query(api.modelFiles.get, { id, projectId }))
      if (!file) return null
      let res: Response
      try {
        res = await fetch(file.url, { signal })
      } catch (error) {
        if (signal?.aborted) throw error
        throw new Error("Couldn't download the model file. Check your connection.")
      }
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`Couldn't download the model file (${res.status}).`)
      return await res.arrayBuffer()
    },
  }
}
