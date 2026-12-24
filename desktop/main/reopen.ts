import { readFileSync, rmSync, writeFileSync } from "node:fs"

// What a restart to update opens again: the pages that were open, each window where it was. Only that restart leaves the
// file; any other start opens the dashboard.

export interface OpenWindow {
  /** The page, on the app's own origin (`/p/<id>`). */
  path: string
  bounds: { x: number; y: number; width: number; height: number }
  state: "normal" | "maximized" | "fullscreen"
}

/** An update that didn't install leaves the file to a later start: past this, it is a new session, not the restart. */
const KEPT_MS = 60 * 60 * 1000

/** Synchronous: written as the app goes. */
export function saveWindows(file: string, windows: OpenWindow[], now = Date.now()) {
  try {
    writeFileSync(file, JSON.stringify({ savedAt: now, windows }))
  } catch {
    // The next start opens the dashboard instead.
  }
}

/** The windows to open again, once: the file is gone after. */
export function takeWindows(file: string, now = Date.now()): OpenWindow[] {
  try {
    const text = readFileSync(file, "utf8")
    rmSync(file, { force: true })
    const saved = JSON.parse(text) as { savedAt?: unknown; windows?: unknown }
    if (typeof saved.savedAt !== "number" || Math.abs(now - saved.savedAt) > KEPT_MS || !Array.isArray(saved.windows)) return []
    return saved.windows.filter(isOpenWindow)
  } catch {
    return []
  }
}

function isOpenWindow(value: unknown): value is OpenWindow {
  const { path, bounds, state } = (value ?? {}) as Partial<OpenWindow>
  return (
    typeof path === "string" &&
    path.startsWith("/") &&
    !!bounds &&
    [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger) &&
    (state === "normal" || state === "maximized" || state === "fullscreen")
  )
}
