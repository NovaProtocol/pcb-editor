// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { KicadImportController, ImportState } from "../src/kicadImport/controller"
import { KicadImportDialog } from "../src/kicadImport/KicadImportDialog"
import { expectedMs, progressAt, useImportProgress, type ImportStep } from "../src/kicadImport/progress"

// The import dialog's bar (#265): the rule that turns a step and the time spent in it into how far along the import is, the hook that
// moves it, and the editor's dialog that draws it.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORDER: ImportStep[] = ["reading", "building", "matching", "saving"]
const MB = 1024 * 1024

describe("where the bar is", () => {
  it("each step starts where the one before can never reach, so the bar never goes back", () => {
    expect(progressAt("reading", 0)).toBe(0)
    for (let i = 1; i < ORDER.length; i++) {
      // An hour into the step before, on the biggest board an import reads.
      expect(progressAt(ORDER[i - 1], 3_600_000, 64 * MB)).toBeLessThanOrEqual(progressAt(ORDER[i], 0, 64 * MB))
    }
  })

  it("is never full while the import runs: a save a dropped connection holds stays short of the end, and only the report says done", () => {
    expect(progressAt("saving", 3_600_000, 64 * MB)).toBeLessThan(1)
    expect(progressAt("saving", 3_600_000)).toBeLessThan(0.98)
  })

  it("moves on while a step runs, slowing near its end: 86% across the step's stretch at its expected time", () => {
    const at = (ms: number) => progressAt("building", ms, 3.5 * MB)
    expect(at(1000)).toBeGreaterThan(at(0))
    expect(at(5000)).toBeGreaterThan(at(1000))
    const [from, to] = [progressAt("building", 0), progressAt("matching", 0)]
    expect((at(expectedMs("building", 3.5 * MB)) - from) / (to - from)).toBeCloseTo(1 - Math.exp(-2), 6)
  })

  it("a bigger board moves slower, at the pace measured on real boards", () => {
    expect(progressAt("building", 3000, 20 * MB)).toBeLessThan(progressAt("building", 3000, 100 * 1024))
    // 0.8 ms per KB plus a second to start: about 17 s for the 20 MB board that took 20.6 s in a dev server's worker.
    expect(expectedMs("building", 20 * MB)).toBeCloseTo(1000 + 0.8 * 20 * 1024, 6)
  })
})

let root: Root
let host: HTMLElement
beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const bar = () => document.querySelector<HTMLElement>('[role="progressbar"]')!
const value = () => Number(bar().getAttribute("aria-valuenow"))
const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
/** How far the dialog's fill is drawn, in percent: it is a full-width box slid left by what is left to do. */
const fill = () => 100 + Number(/translateX\((-?[\d.]+)%\)/.exec(bar().querySelector<HTMLElement>("div")!.style.transform)![1])

function Probe({ step, bytes }: { step: ImportStep; bytes?: number }) {
  const done = useImportProgress(step, bytes)
  return <div role="progressbar" aria-valuenow={Math.round(done * 1000)} />
}

describe("the hook", () => {
  it("shows the step's start at once, moves on each tick, and jumps to the next step's start when it begins", () => {
    act(() => root.render(<Probe step="reading" />))
    expect(value()).toBe(0)
    tick(1000)
    const reading = value()
    expect(reading).toBeGreaterThan(0)
    act(() => root.render(<Probe step="building" bytes={3.5 * MB} />))
    expect(value()).toBe(Math.round(progressAt("building", 0) * 1000))
    tick(2000)
    expect(value()).toBeGreaterThan(Math.round(progressAt("building", 0) * 1000))
  })

  it("never goes back, even when the pace slows within a step", () => {
    act(() => root.render(<Probe step="building" />))
    tick(3000)
    const fast = value()
    act(() => root.render(<Probe step="building" bytes={60 * MB} />))
    tick(100)
    expect(value()).toBeGreaterThanOrEqual(fast)
  })

  it("stops ticking at its step's end, so a step that runs long draws nothing more", () => {
    act(() => root.render(<Probe step="building" />))
    tick(60_000)
    expect(value()).toBe(820)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("stops ticking when unmounted", () => {
    act(() => root.render(<Probe step="building" />))
    act(() => root.unmount())
    expect(vi.getTimerCount()).toBe(0)
    root = createRoot(host)
  })
})

describe("the editor's dialog", () => {
  const controller = { choose: vi.fn(), cancel: vi.fn(), close: vi.fn(), retry: vi.fn() } as unknown as KicadImportController
  const render = (state: ImportState) => act(() => root.render(<KicadImportDialog state={state} controller={controller} onOpen={() => {}} />))

  it("a running import has a named bar with the step in words, which fills as the import goes", () => {
    render({ step: "working", phase: "building", format: "kicad", bytes: 3.5 * MB })
    expect(bar().getAttribute("aria-label")).toBe("Importing from KiCad")
    expect(bar().getAttribute("aria-valuetext")).toBe("Building the project and checking its size")
    expect(bar().getAttribute("aria-valuemin")).toBe("0")
    expect(bar().getAttribute("aria-valuemax")).toBe("100")
    const start = fill()
    expect(start).toBeCloseTo(progressAt("building", 0) * 100)
    tick(3000)
    expect(fill()).toBeGreaterThan(start)
    expect(fill()).toBeLessThan(progressAt("saving", 0) * 100)
    // A screen reader hears the value in tens, so one that beeps as a bar moves does not beep on every tick.
    expect(value()).toBe(Math.floor(fill() / 10) * 10)
    render({ step: "working", phase: "saving", format: "kicad", bytes: 3.5 * MB })
    expect(value()).toBe(90)
    expect(bar().getAttribute("aria-valuetext")).toBe("Saving the project")
  })

  it("no bar once the import is over", () => {
    render({ step: "working", phase: "reading" })
    expect(bar()).not.toBeNull()
    render({ step: "idle" })
    expect(document.querySelector('[role="progressbar"]')).toBeNull()
  })
})
