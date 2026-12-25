import { boardColors, roundedOutline } from "../../model/board"
import { outlineGeometry } from "../../model/outline"
import type { BoardDef, Vec2 } from "../../model/types"

// How the 3D view first looks at a board, with no three.js: the scene opens on it (`boardScene.ts`), and the view's placeholder draws the
// board's outline there while three.js and the scene are on their way (`View3D.tsx`).

/** The camera's vertical field of view, in degrees. */
export const FOV = 30
/** Default three-quarter view: from the front right, fairly high. */
export const HOME_DIR: readonly [number, number, number] = [0.5, -1.05, 1.15]

/** The named camera views the 3D board and `look` can use (direction from the board toward the camera). */
export const CAMERA_VIEW_DIRS = {
  home: HOME_DIR,
  "three-quarter": HOME_DIR,
  top: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  "front-left": [-1, -1, 1],
  "front-right": [1, -1, 1],
  "back-left": [-1, 1, 1],
  "back-right": [1, 1, 1],
} as const satisfies Record<string, readonly [number, number, number]>

export type CameraPreset = keyof typeof CAMERA_VIEW_DIRS
export const CAMERA_VIEW_NAMES = Object.keys(CAMERA_VIEW_DIRS) as CameraPreset[]
/** The room left round what the camera frames. */
export const FIT_MARGIN = 1.06
/** The smallest radius the camera frames, mm. */
export const FIT_MIN_RADIUS = 5

export const BACKDROP = { center: "#2d2a36", mid: "#1d1b23", edge: "#121116" }
export const backdropCss = `radial-gradient(ellipse 90% 85% at 50% 42%, ${BACKDROP.center} 0%, ${BACKDROP.mid} 55%, ${BACKDROP.edge} 100%)`

type V3 = readonly [number, number, number]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const unit = (v: V3): V3 => {
  const l = Math.hypot(...v)
  return [v[0] / l, v[1] / l, v[2] / l]
}

/**
 * The board's outline as the 3D view opens on it, as an SVG path (even-odd, so cutouts are holes) in a box from -1 to 1 centred on the canvas,
 * as large as the canvas's shorter side.
 */
export function homeOutline(b: BoardDef): string {
  const own = outlineGeometry(b)
  const rings: Vec2[][] = own?.rings.length
    ? own.regions.flatMap((r) => [r.outer, ...r.holes])
    : [roundedOutline(b.x - b.width / 2, b.y - b.height / 2, b.x + b.width / 2, b.y + b.height / 2, b.cornerRadius)]
  const toCamera = unit(HOME_DIR)
  const right = unit([-toCamera[1], toCamera[0], 0])
  const up: V3 = [toCamera[1] * right[2] - toCamera[2] * right[1], toCamera[2] * right[0] - toCamera[0] * right[2], toCamera[0] * right[1] - toCamera[1] * right[0]]
  const half = (FOV * Math.PI) / 360
  const distance = (Math.max(Math.hypot(b.width, b.height, b.thickness) / 2, FIT_MIN_RADIUS) / Math.sin(half)) * FIT_MARGIN
  const project = (q: Vec2) => {
    const p: V3 = [q.x - b.x, q.y - b.y, b.thickness / 2]
    const scale = 1 / ((distance - dot(p, toCamera)) * Math.tan(half))
    return `${(dot(p, right) * scale).toFixed(4)},${(-dot(p, up) * scale).toFixed(4)}`
  }
  return rings.map((ring) => `M${ring.map(project).join("L")}Z`).join("")
}

/** The solder mask's colour: what most of the board's face is. */
export const faceColor = (b: BoardDef) => boardColors(b).mask
