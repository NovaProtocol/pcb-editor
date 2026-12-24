import * as THREE from "three"
import { describe, expect, it } from "vitest"
import { FIT_MARGIN, FOV, HOME_DIR, homeOutline } from "../src/editor/three/home"
import { createProject } from "../src/model/ops"
import type { BoardDef } from "../src/model/types"

// The outline the 3D view shows while it loads: where three.js's camera then draws the board, so nothing jumps as one gives way to the other.

const board = (patch: Partial<BoardDef>): BoardDef => ({ ...createProject("b").board, outline: undefined, cornerRadius: 0, ...patch })
const points = (path: string) => [...path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])])

/** The board's corner as the scene's camera draws it from home, y down. */
function seen(b: BoardDef, x: number, y: number) {
  const target = new THREE.Vector3(b.x, b.y, 0)
  const distance = (Math.hypot(b.width, b.height, b.thickness) / 2 / Math.sin(THREE.MathUtils.degToRad(FOV) / 2)) * FIT_MARGIN
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 4000)
  camera.up.set(0, 0, 1)
  camera.position.copy(target).addScaledVector(new THREE.Vector3(...HOME_DIR).normalize(), distance)
  camera.lookAt(target)
  camera.updateMatrixWorld()
  const p = new THREE.Vector3(x, y, b.thickness / 2).project(camera)
  return [p.x, -p.y]
}

describe("the board's outline as the 3D view opens on it", () => {
  it("has its corners where the scene's camera has them, wherever the board is", () => {
    const b = board({ x: 150, y: -100, width: 80, height: 40 })
    const drawn = points(homeOutline(b))
    for (const [x, y] of [[110, -120], [190, -120], [190, -80], [110, -80]]) {
      const [cx, cy] = seen(b, x, y)
      expect(Math.min(...drawn.map(([px, py]) => Math.hypot(px - cx, py - cy)))).toBeLessThan(0.001)
    }
  })

  it("fits the canvas, a tiny board and a long one too", () => {
    for (const b of [board({ width: 4, height: 3 }), board({ width: 300, height: 10 })])
      for (const [x, y] of points(homeOutline(b))) expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThan(1)
  })
})
