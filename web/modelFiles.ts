import { modelFileId, type ModelFileStore } from "../src/store/modelFiles"

/** The server's model files: content-addressed by SHA-256 and kept under `DATA_DIR/models`. */
export function serverModelFiles(): ModelFileStore {
  return {
    async put(file, signal) {
      const id = await modelFileId(file.bytes)
      const response = await fetch(`/api/models/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: file.bytes,
        signal,
      })
      if (!response.ok) {
        const body = await response.text().catch(() => "")
        throw new Error(body || `Couldn't save the 3D model file (${response.status}).`)
      }
      return id
    },
    async get(id, signal) {
      const response = await fetch(`/api/models/${encodeURIComponent(id)}`, { signal })
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`Couldn't load the 3D model file (${response.status}).`)
      return await response.arrayBuffer()
    },
  }
}
