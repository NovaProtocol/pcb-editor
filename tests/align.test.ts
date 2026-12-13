import { describe, expect, it } from "vitest"
import { alignParts, distributeParts } from "../src/model/align"
import { pcbCourtyard } from "../src/model/instances"
import { addComponent, createProject } from "../src/model/ops"
import type { ComponentInstance, Project } from "../src/model/types"

type At = { x: number; y: number; rot?: number; side?: "top" | "bottom"; placed?: boolean; locked?: boolean; part?: string }

/** A board with a part at each place, and their ids in that order. */
function board(...at: At[]): { project: Project; ids: string[] } {
  let project = createProject("align")
  const ids: string[] = []
  for (const a of at) {
    const added = addComponent(project, a.part ?? "resistor", { sch: { x: 0, y: 0 }, pcb: { x: a.x, y: a.y, rot: a.rot ?? 0, side: a.side ?? "top", placed: a.placed ?? true, ...(a.locked && { locked: true }) } })
    project = added.project
    ids.push(added.component.id)
  }
  return { project, ids }
}

const part = (p: Project, id: string) => p.components.find((c) => c.id === id)!
const box = (c: ComponentInstance) => pcbCourtyard(c)!
// Positions are kept to 0.1 µm (`round`).
const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 3)

describe("alignParts", () => {
  it("brings every part's edge to the outermost one's, by its courtyard, whatever its turn", () => {
    const { project, ids } = board({ x: 0, y: 0 }, { x: 7, y: 4, rot: 90 }, { x: -3, y: 9 })
    const left = alignParts(project, ids, "left")
    const minX = Math.min(...ids.map((id) => box(part(project, id)).minX))
    for (const id of ids) close(box(part(left, id)).minX, minX)
    // Only x moves.
    for (const id of ids) expect(part(left, id).pcb.y).toBe(part(project, id).pcb.y)

    const top = alignParts(project, ids, "top")
    const maxY = Math.max(...ids.map((id) => box(part(project, id)).maxY))
    for (const id of ids) close(box(part(top, id)).maxY, maxY)
    for (const id of ids) expect(part(top, id).pcb.x).toBe(part(project, id).pcb.x)

    const right = alignParts(project, ids, "right")
    const maxX = Math.max(...ids.map((id) => box(part(project, id)).maxX))
    for (const id of ids) close(box(part(right, id)).maxX, maxX)

    const bottom = alignParts(project, ids, "bottom")
    const minY = Math.min(...ids.map((id) => box(part(project, id)).minY))
    for (const id of ids) close(box(part(bottom, id)).minY, minY)
  })

  it("lines the middles up on the middle of the box around them all", () => {
    const { project, ids } = board({ x: 0, y: 0 }, { x: 10, y: 6, rot: 90 }, { x: 4, y: -2 })
    const boxes = ids.map((id) => box(part(project, id)))
    const cx = (Math.min(...boxes.map((b) => b.minX)) + Math.max(...boxes.map((b) => b.maxX))) / 2
    const cy = (Math.min(...boxes.map((b) => b.minY)) + Math.max(...boxes.map((b) => b.maxY))) / 2
    const across = alignParts(project, ids, "centerX")
    for (const id of ids) close((box(part(across, id)).minX + box(part(across, id)).maxX) / 2, cx)
    const along = alignParts(project, ids, "centerY")
    for (const id of ids) close((box(part(along, id)).minY + box(part(along, id)).maxY) / 2, cy)
  })

  it("moves a locked part too, as a hand moves it, but leaves parts that are not on the board, and needs two", () => {
    const { project, ids } = board({ x: 0, y: 0 }, { x: 5, y: 3, locked: true }, { x: 20, y: 20, placed: false })
    const out = alignParts(project, ids, "bottom")
    expect(part(out, ids[1]).pcb.y).not.toBe(3)
    expect(part(out, ids[2]).pcb).toEqual(part(project, ids[2]).pcb)
    expect(alignParts(project, [ids[0]], "left")).toBe(project)
    expect(alignParts(project, [ids[0], ids[2]], "left")).toBe(project)
  })

  it("returns the project itself when the parts are aligned already, and only touches the selected parts", () => {
    const { project, ids } = board({ x: 0, y: 0 }, { x: 0, y: 5 }, { x: 9, y: 9 })
    expect(alignParts(project, ids.slice(0, 2), "left")).toBe(project)
    const out = alignParts(project, [ids[0], ids[2]], "left")
    expect(part(out, ids[1])).toBe(part(project, ids[1]))
    expect(part(out, ids[2]).pcb.x).toBeCloseTo(0, 6)
  })
})

describe("distributeParts", () => {
  it("makes the gaps between the boxes equal, the outermost two staying", () => {
    const { project, ids } = board({ x: 0, y: 0 }, { x: 2.5, y: 1 }, { x: 4, y: -1, rot: 90 }, { x: 20, y: 2 })
    const out = distributeParts(project, ids, "x")
    expect(part(out, ids[0]).pcb).toEqual(part(project, ids[0]).pcb)
    expect(part(out, ids[3]).pcb).toEqual(part(project, ids[3]).pcb)
    const boxes = ids.map((id) => box(part(out, id))).sort((a, b) => a.minX - b.minX)
    const gaps = boxes.slice(1).map((b, i) => b.minX - boxes[i].maxX)
    for (const g of gaps) close(g, gaps[0])
    expect(gaps[0]).toBeGreaterThan(0)
    // Only x moves.
    for (const id of ids) expect(part(out, id).pcb.y).toBe(part(project, id).pcb.y)
  })

  it("spaces the middles evenly where the boxes don't fit between the outermost two", () => {
    const { project, ids } = board({ x: 0, y: 0 }, { x: 0.3, y: 0.2 }, { x: 0.5, y: 0.6 }, { x: 1, y: 1 })
    const out = distributeParts(project, ids, "y")
    const mids = ids.map((id) => box(part(out, id))).map((b) => (b.minY + b.maxY) / 2).sort((a, b) => a - b)
    const steps = mids.slice(1).map((m, i) => m - mids[i])
    for (const s of steps) close(s, steps[0])
  })

  it("needs three parts on the board", () => {
    const { project, ids } = board({ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 9, y: 0, placed: false })
    expect(distributeParts(project, ids, "x")).toBe(project)
  })
})
