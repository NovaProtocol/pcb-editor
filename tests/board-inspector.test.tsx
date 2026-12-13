// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it } from "vitest"
import { cornerHoleInset, MOUNTING_HOLE_PRESETS } from "../src/model/board"
import { createProject } from "../src/model/ops"
import { ProjectInspector } from "../src/panels/ProjectInspector"
import { projectApi } from "../src/store/projectStore"
import { uiApi } from "../src/store/uiStore"

// The Inspector's board section rounds the corners as set_board does: holes under the new arcs move in to keep the edge clearance.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  projectApi().close()
})

const type = (input: HTMLInputElement, value: string) => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  act(() => void input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })))
}

it("moves the corner mounting holes in when the corners are rounded under them", () => {
  const holes = MOUNTING_HOLE_PRESETS[0].holes
  const p = createProject("corners")
  projectApi().open({ ...p, board: { ...p.board, width: 60, height: 40, cornerRadius: 0, mountingHoles: holes } })
  uiApi().setProjectPage("board")
  act(() => root.render(<ProjectInspector project={projectApi().project!} />))
  type(document.querySelector('input[aria-label="Corner radius"]') as HTMLInputElement, "5")
  const board = projectApi().project!.board
  expect(board.cornerRadius).toBe(5)
  const inset = cornerHoleInset(holes, 5, projectApi().project!.rules.edgeClearance)
  expect(inset).toBeGreaterThan(holes.inset)
  expect(board.mountingHoles?.inset).toBe(inset)
})
