import { beforeEach, describe, expect, it } from "vitest"
import { labelTransform, layerDrawOrder, readableText } from "../src/editor/pcb/bottomView"
import { hitTest } from "../src/editor/pcb/PcbEditor"
import { alignSelected, flipBoardView, rotateSelected } from "../src/editor/pcb/pcbActions"
import { flippedAbout, screenBox, toScreen, toWorld, worldBox, zoomAt, type ViewTransform } from "../src/editor/viewport"
import { rotateDimension } from "../src/model/boardObjects"
import { computeConnectivity } from "../src/model/connectivity"
import { rotateObjects } from "../src/model/groupMoves"
import { pcbCourtyard } from "../src/model/instances"
import { setCopperLayerCount } from "../src/model/layerOps"
import { addComponent, createProject } from "../src/model/ops"
import { analyzePcb } from "../src/model/pcb"
import { serializeProject } from "../src/model/projectFile"
import { addBoardText } from "../src/model/textOps"
import { boardTextWorld, layerText } from "../src/model/texts"
import type { BoardDimension, CopperLayer, Project, Vec2 } from "../src/model/types"
import { projectApi, useProjectStore } from "../src/store/projectStore"
import { DEFAULT_SETTINGS } from "../src/store/settings"
import { uiApi, useUi } from "../src/store/uiStore"

// The PCB view from below (⇧F): the viewport mirrors the drawing left to right, and everything else (picking, tools, saving, exports) works in the
// board's own frame. These pin the mapping, what is picked there, text that still reads, the layer order and the turn R makes.

const top: ViewTransform = { scale: 12, tx: 640, ty: 400 }
const below: ViewTransform = { ...top, flip: true }

const close = (a: Vec2, b: Vec2) => {
  expect(a.x).toBeCloseTo(b.x, 9)
  expect(a.y).toBeCloseTo(b.y, 9)
}

describe("the view's mapping between the screen and the board", () => {
  const points: Vec2[] = [{ x: 0, y: 0 }, { x: 12.5, y: -3.25 }, { x: -40, y: 71.125 }]

  it("goes there and back the same, from above and from below", () => {
    for (const t of [top, below, { scale: 3.7, tx: -120.5, ty: 33, flip: true }])
      for (const p of points) {
        close(toWorld(t, toScreen(t, p)), p)
        close(toScreen(t, toWorld(t, p)), p)
      }
  })

  it("mirrors x about the origin's column from below, and leaves y alone", () => {
    for (const p of points) {
      const a = toScreen(top, p)
      const b = toScreen(below, p)
      expect(b.y).toBe(a.y)
      expect(b.x - top.tx).toBeCloseTo(-(a.x - top.tx), 9)
    }
    // A point to the right of another on the board is to its left on screen.
    expect(toScreen(below, { x: 5, y: 0 }).x).toBeLessThan(toScreen(below, { x: -5, y: 0 }).x)
  })

  it("zooms about the pointer, which keeps the board point under it", () => {
    for (const t of [top, below]) {
      const pointer = { x: 210, y: 655 }
      const under = toWorld(t, pointer)
      const z = zoomAt(t, pointer, t.scale * 1.2)
      expect(z.flip).toBe(t.flip)
      close(toWorld(z, pointer), under)
    }
  })

  it("pans in screen pixels: a pan from below moves the board with the pointer too", () => {
    const panned: ViewTransform = { ...below, tx: below.tx + 30, ty: below.ty - 10 }
    const p = { x: 4, y: 4 }
    const a = toScreen(below, p)
    const b = toScreen(panned, p)
    expect(b.x - a.x).toBeCloseTo(30, 9)
    expect(b.y - a.y).toBeCloseTo(-10, 9)
  })

  it("turns over about the middle of the canvas: what is there stays, the rest is mirrored across it", () => {
    const mid = 700
    const turned = flippedAbout(top, mid, true)
    expect(turned.flip).toBe(true)
    close(toWorld(turned, { x: mid, y: 123 }), toWorld(top, { x: mid, y: 123 }))
    close(toWorld(turned, { x: mid + 50, y: 0 }), toWorld(top, { x: mid - 50, y: 0 }))
    // And back to the very view it was.
    expect(flippedAbout(turned, mid, false)).toMatchObject({ scale: top.scale, tx: top.tx, ty: top.ty, flip: false })
    expect(flippedAbout(top, mid, false)).toBe(top)
  })

  it("gives boxes with their corners in order, either way up", () => {
    const b = { minX: -2, minY: 1, maxX: 6, maxY: 4 }
    for (const t of [top, below]) {
      const s = screenBox(t, b)
      expect(s.maxX - s.minX).toBeCloseTo(8 * t.scale, 9)
      expect(s.maxY - s.minY).toBeCloseTo(3 * t.scale, 9)
      const w = worldBox(t, { w: 1280, h: 800 })
      expect(w.minX).toBeLessThan(w.maxX)
      expect(w.minY).toBeLessThan(w.maxY)
    }
    // From below the box's right edge is the one on the left of the screen.
    expect(screenBox(below, b).minX).toBeCloseTo(toScreen(below, { x: b.maxX, y: 0 }).x, 9)
  })
})

describe("picking a bottom part seen from below", () => {
  /** A resistor on the top and one on the bottom over the same place, and one on the bottom alone. */
  function board(): { project: Project; topId: string; bottomId: string; aloneId: string } {
    let project = createProject("bottom view")
    const add = (x: number, y: number, side: "top" | "bottom") => {
      const added = addComponent(project, "resistor", { sch: { x: 0, y: 0 }, pcb: { x, y, rot: 0, side, placed: true } })
      project = added.project
      return added.component.id
    }
    const topId = add(0, 0, "top")
    const bottomId = add(0, 0, "bottom")
    const aloneId = add(12, 6, "bottom")
    return { project, topId, bottomId, aloneId }
  }
  const { project, topId, bottomId, aloneId } = board()
  const items = analyzePcb(project, computeConnectivity(project)).items
  const centre = (id: string): Vec2 => {
    const cy = pcbCourtyard(project.components.find((c) => c.id === id)!)!
    return { x: (cy.minX + cy.maxX) / 2, y: (cy.minY + cy.maxY) / 2 }
  }
  /** What a click at a pixel picks, as the PCB view does: the pixel through the view's mapping, the active layer in front. */
  const click = (t: ViewTransform, screen: Vec2) => hitTest(project, toWorld(t, screen), 6 / t.scale, uiApi().activeLayer as CopperLayer, items)

  beforeEach(() => {
    useProjectStore.getState().open(project)
    useUi.setState({ activeLayer: "top", boardFlipped: false, layers: { ...useUi.getState().layers, top: true, bottom: true, silk: true }, hiddenCopper: {}, settings: { ...DEFAULT_SETTINGS } })
  })

  it("picks the bottom part where it is drawn, at the mirrored pixel", () => {
    flipBoardView()
    const at = centre(aloneId)
    const pixel = toScreen(below, at)
    expect(pixel.x).toBeCloseTo(below.tx - at.x * below.scale, 9)
    expect(click(below, pixel)).toMatchObject({ type: "component", id: aloneId })
    // The pixel where it would be from above has nothing there.
    expect(click(below, toScreen(top, at))).toBeNull()
  })

  it("picks the side in front where a top part and a bottom part lie over each other", () => {
    const at = centre(topId)
    expect(click(top, toScreen(top, at))).toMatchObject({ type: "component", id: topId })
    flipBoardView()
    expect(uiApi().activeLayer).toBe("bottom")
    expect(click(below, toScreen(below, at))).toMatchObject({ type: "component", id: bottomId })
  })
})

describe("turning the view over", () => {
  // Four layers, so an inner one can be active.
  const p = setCopperLayerCount(createProject("sides"), 4).project

  beforeEach(() => {
    useProjectStore.getState().open(p)
    useUi.setState({ activeLayer: "top", boardFlipped: false, settings: { ...DEFAULT_SETTINGS } })
  })

  it("brings the bottom in front, and the top back, leaving an inner layer as it is", () => {
    flipBoardView()
    expect(uiApi()).toMatchObject({ boardFlipped: true, activeLayer: "bottom" })
    flipBoardView()
    expect(uiApi()).toMatchObject({ boardFlipped: false, activeLayer: "top" })
    useUi.setState({ activeLayer: "in1" })
    flipBoardView(true)
    expect(uiApi().activeLayer).toBe("in1")
    flipBoardView(true)
    expect(uiApi().boardFlipped).toBe(true)
  })

  it("is a view of this tab's: the project, its file and the saved settings are untouched", () => {
    const before = projectApi().project!
    const file = serializeProject(before)
    const settings = uiApi().settings
    flipBoardView()
    expect(projectApi().project).toBe(before)
    expect(serializeProject(projectApi().project!)).toBe(file)
    expect(uiApi().settings).toBe(settings)
    expect(file).not.toMatch(/flip/i)
  })
})

describe("the copper layers' order", () => {
  const four: CopperLayer[] = ["top", "in1", "in2", "bottom"]

  it("draws the active layer in front, the others as they lie from the eye", () => {
    expect(layerDrawOrder(["top", "bottom"], "top", false)).toEqual(["bottom", "top"])
    expect(layerDrawOrder(["top", "bottom"], "bottom", true)).toEqual(["top", "bottom"])
    expect(layerDrawOrder(four, "top", false)).toEqual(["bottom", "in2", "in1", "top"])
    expect(layerDrawOrder(four, "bottom", true)).toEqual(["top", "in1", "in2", "bottom"])
    expect(layerDrawOrder(four, "in1", true)).toEqual(["top", "in2", "bottom", "in1"])
  })
})

describe("text seen from below", () => {
  /** A text's baseline, start then end, and a point above its middle: a text of length 10 and height 2 at `rot`. */
  const glyph = (rot: number): Vec2[] => {
    const a = (rot * Math.PI) / 180
    const u = { x: Math.cos(a), y: Math.sin(a) }
    const v = { x: -u.y, y: u.x }
    return [
      { x: 3, y: 4 },
      { x: 3 + 10 * u.x, y: 4 + 10 * u.y },
      { x: 3 + 5 * u.x + 2 * v.x, y: 4 + 5 * u.y + 2 * v.y },
    ]
  }
  /** On screen from below (y down): the view's mirror after the text's own map. */
  const seen = (map: ((p: Vec2) => Vec2) | null, p: Vec2) => {
    const q = map ? map(p) : p
    return toScreen(below, q)
  }
  const span = (pts: Vec2[], n: Vec2) => {
    const d = pts.map((p) => p.x * n.x + p.y * n.y)
    return [Math.min(...d), Math.max(...d)]
  }

  it("is left alone from above, and when it is mirrored on the board (the bottom's own text)", () => {
    expect(readableText(0, false, false, glyph(0))).toBeNull()
    expect(readableText(0, true, true, glyph(0))).toBeNull()
    expect(readableText(90, true, true, glyph(90))).toBeNull()
  })

  for (const rot of [0, 30, 90, 135, 180, 270, 315]) {
    it(`reads from left to right (or bottom to top) and upright at ${rot}°, where it stood`, () => {
      const pts = glyph(rot)
      const map = readableText(rot, false, true, pts)!
      expect(map).not.toBeNull()
      const [a, b, up] = pts.map((p) => seen(map, p))
      const read = { x: b.x - a.x, y: -(b.y - a.y) }
      // Left to right, or bottom to top standing upright.
      expect(read.x > 1e-6 || (Math.abs(read.x) <= 1e-6 && read.y > 0)).toBe(true)
      // Not mirrored: its top is to the left of the way it reads (y up).
      const mid = { x: (a.x + b.x) / 2, y: -(a.y + b.y) / 2 }
      const toUp = { x: up.x - mid.x, y: -up.y - mid.y }
      expect(read.x * toUp.y - read.y * toUp.x).toBeGreaterThan(0)
      // It takes the same room on the board, along and across itself.
      const r = (rot * Math.PI) / 180
      for (const n of [{ x: Math.cos(r), y: Math.sin(r) }, { x: -Math.sin(r), y: Math.cos(r) }]) {
        const before = span(pts, n)
        const after = span(pts.map(map), n)
        expect(after[0]).toBeCloseTo(before[0], 9)
        expect(after[1]).toBeCloseTo(before[1], 9)
      }
    })
  }

  it("keeps a silkscreen text's ink box, the box that picks it", () => {
    const made = addBoardText(createProject("text"), { layer: "F.SilkS", text: "REV A", x: 10, y: 5, rot: 0, size: 1, thickness: 0.15 })
    const wt = boardTextWorld(made.text)
    const lt = layerText(made.project, wt)!
    const ink = lt.strokes.flat()
    const map = readableText(wt.drawRot, wt.mirror, true, ink)!
    const moved = ink.map(map)
    expect(Math.min(...moved.map((p) => p.x))).toBeCloseTo(lt.box.minX + lt.pen / 2, 6)
    expect(Math.max(...moved.map((p) => p.x))).toBeCloseTo(lt.box.maxX - lt.pen / 2, 6)
    // The bottom's text is mirrored on the board, so the view from below reads it as it is.
    const back = addBoardText(createProject("text"), { layer: "B.SilkS", text: "REV A", x: 10, y: 5, rot: 0, size: 1, thickness: 0.15, mirror: true })
    const bw = boardTextWorld(back.text)
    expect(readableText(bw.drawRot, bw.mirror, true, layerText(back.project, bw)!.strokes.flat())).toBeNull()
  })

  it("turns labels over the board to read along their line from below", () => {
    // From above, the transform it always had.
    expect(labelTransform(1, 2, 0, false)).toBe("translate(1,2) scale(1,-1)")
    expect(labelTransform(1, 2, 90, false)).toBe("translate(1,2) scale(1,-1) rotate(-90)")
    // From below, mirrored back; a track at 30° is seen at -30°, and its label reads along it.
    expect(labelTransform(1, 2, 0, true)).toBe("translate(1,2) scale(-1,-1)")
    expect(labelTransform(1, 2, 30, true)).toBe("translate(1,2) scale(-1,-1) rotate(30)")
    expect(labelTransform(1, 2, 90, true)).toBe("translate(1,2) scale(-1,-1) rotate(-90)")
  })
})

describe("R seen from below", () => {
  function board() {
    const added = addComponent(createProject("turn"), "resistor", { sch: { x: 0, y: 0 }, pcb: { x: 4, y: 2, rot: 0, side: "top", placed: true } })
    return { project: added.project, id: added.component.id }
  }

  beforeEach(() => useUi.setState({ boardFlipped: false, activeLayer: "top", settings: { ...DEFAULT_SETTINGS } }))

  it("turns counter-clockwise as seen: on the board, clockwise from below (as KiCad does)", () => {
    const { project, id } = board()
    useProjectStore.getState().open(project)
    useUi.setState({ selection: [`c:${id}`] })
    rotateSelected()
    expect(projectApi().project!.components.find((c) => c.id === id)!.pcb.rot).toBe(90)
    flipBoardView()
    rotateSelected()
    rotateSelected()
    expect(projectApi().project!.components.find((c) => c.id === id)!.pcb.rot).toBe(270)
  })

  it("turns a group either way about the same pivot, so one way then the other is no turn", () => {
    const { project, id } = board()
    const sel = [`c:${id}`]
    const there = rotateObjects(project, sel, -90)!.project
    expect(there.components[0].pcb.rot).toBe(270)
    const back = rotateObjects(there, sel, 90)!.project
    expect(back.components[0].pcb).toMatchObject({ x: 4, y: 2, rot: 0 })
  })

  it("turns an orthogonal dimension clockwise as three counter-clockwise turns", () => {
    const d = { id: "d", kind: "orthogonal", layer: "Cmts.User", a: { x: 0, y: 0 }, b: { x: 10, y: 3 }, x: 5, y: 6, rot: 0, height: 4 } as unknown as BoardDimension
    const about = { x: 1, y: 1 }
    expect(rotateDimension(rotateDimension(d, about, -90), about)).toEqual(d)
    expect(rotateDimension(rotateDimension(d, about), about, -90)).toEqual(d)
  })
})

describe("aligning seen from below", () => {
  beforeEach(() => useUi.setState({ boardFlipped: false, activeLayer: "top", settings: { ...DEFAULT_SETTINGS } }))

  it("lines the parts up on the edge the user sees: left and right swap, the rest stay", () => {
    const a = addComponent(createProject("align"), "resistor", { sch: { x: 0, y: 0 }, pcb: { x: 0, y: 0, rot: 0, side: "top", placed: true } })
    const b = addComponent(a.project, "resistor", { sch: { x: 10, y: 0 }, pcb: { x: 10, y: 5, rot: 0, side: "top", placed: true } })
    const sel = [`c:${a.component.id}`, `c:${b.component.id}`]
    const xs = () => projectApi().project!.components.map((c) => c.pcb.x)
    const ys = () => projectApi().project!.components.map((c) => c.pcb.y)
    useProjectStore.getState().open(b.project)
    useUi.setState({ selection: sel })
    // From above, the left edge is the board's: both go to x 0.
    alignSelected("left")
    expect(xs()).toEqual([0, 0])
    // From below the left edge on screen is the board's right: both go to x 10.
    useProjectStore.getState().open(b.project)
    useUi.setState({ selection: sel, boardFlipped: true })
    alignSelected("left")
    expect(xs()).toEqual([10, 10])
    useProjectStore.getState().open(b.project)
    alignSelected("right")
    expect(xs()).toEqual([0, 0])
    // Top and bottom are the same either way.
    useProjectStore.getState().open(b.project)
    alignSelected("top")
    expect(ys()).toEqual([5, 5])
  })
})
