import type { PartModelSource } from "../src/store/partModels"

/** KiCad's 3D library models, fetched and cached by the web host (`/api/kicad-models/...`). */
export function serverPartModels(): PartModelSource {
  return {
    async supplier() {
      throw new Error("The supplier's 3D models are only in Cherry Blossom on the web.")
    },
    async kicad(id, signal) {
      signal?.throwIfAborted()
      const segments = id.split("/").map(encodeURIComponent).join("/")
      const response = await fetch(`/api/kicad-models/${segments}`, { signal })
      signal?.throwIfAborted()
      if (!response.ok) {
        let message = ""
        try {
          const text = await response.text()
          if (text) {
            try {
              const body = JSON.parse(text) as { error?: unknown }
              if (typeof body?.error === "string") message = body.error
            } catch {
              message = text
            }
          }
        } catch {
          // Keep the status message below.
        }
        throw new Error(message || `Couldn't load KiCad's 3D model (${response.status}).`)
      }
      return await response.arrayBuffer()
    },
  }
}
