import { useEffect, useState } from "react"
import type { ImportStep } from "./protocol"

// How far along a running import is, for the bar every page that runs one draws (#265): the import dialogs and the free tools' page. The worker says only which step it is on, and building is
// one long call that says nothing until it ends, so the bar is made of two things: the steps, which are real, and inside each step the time it
// is expected to take, which is an estimate. Each step owns a stretch of the bar; inside it the bar slows as it nears the stretch's end and,
// if the step runs long, stops there until the next step starts. So it never goes back.

export type { ImportStep }

/**
 * Each step's stretch of the bar, in the order they run. Building is nearly all of an import's time. Saving, the last, ends short of full:
 * a save a dropped connection holds may wait a long time, and only the report, which takes the bar's place, says the import is done.
 */
const STRETCHES: Record<ImportStep, readonly [from: number, to: number]> = {
  reading: [0, 0.08],
  building: [0.08, 0.82],
  matching: [0.82, 0.9],
  saving: [0.9, 0.97],
}

/**
 * How long a step is expected to take, in ms, for `bytes` of files. Building takes about 0.8 ms per KB of board, in Node and in a
 * browser's worker alike (24 real boards and a 20 MB one, December 2026), plus about a second to start (users' imports took 1.4 s for a
 * median board of 345 KB). The same pace is used for a project's schematics and libraries and for Altium and EAGLE files, which were not
 * measured on their own; the 3D model files building also reads are not counted. The other steps are short and not measured by size: reading opens the files, matching looks the parts' LCSC
 * numbers up, and saving sends the project and the files it keeps, at about 2 MB a second.
 */
export function expectedMs(step: ImportStep, bytes = 0): number {
  const kb = bytes / 1024
  if (step === "building") return 1000 + 0.8 * kb
  if (step === "saving") return 1000 + 0.5 * kb
  if (step === "matching") return 2000
  return 600 // reading
}

/**
 * Where the bar is, 0 to 1, `ms` into `step`: 86% across the step's stretch at its expected time, 98% at twice that, and the stretch's
 * end, which is the next step's start, never (`useImportProgress` rounds to thousandths, so the bar gets there and stops).
 */
export function progressAt(step: ImportStep, ms: number, bytes?: number): number {
  const [from, to] = STRETCHES[step]
  return from + (to - from) * (1 - Math.exp((-2 * Math.max(0, ms)) / expectedMs(step, bytes)))
}

/**
 * How often the bar's value moves: twice a second, each move slid over in the same time by the fill's transition (`barFill`), so the page's
 * thread stays quiet beside the worker doing the import.
 */
const TICK_MS = 500

/**
 * The bar's value while an import is at `step`: it starts at the step's start and moves on every tick, never back. Call it from what is
 * drawn only while an import runs, so each import starts again from 0.
 */
export function useImportProgress(step: ImportStep, bytes?: number): number {
  const [at, setAt] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const end = STRETCHES[step][1]
    const timer = setInterval(() => {
      // In thousandths, so the bar gets to its stretch's end and stops there: a step that runs long (a save a dropped connection holds) draws nothing more.
      const next = Math.round(progressAt(step, performance.now() - start, bytes) * 1000) / 1000
      setAt((was) => Math.max(was, next))
      if (next >= end) clearInterval(timer)
    }, TICK_MS)
    return () => clearInterval(timer)
  }, [step, bytes])
  return Math.max(at, STRETCHES[step][0])
}

/**
 * The style of the bar's fill, a full-width box slid left by what is left to do: a transform, which the browser moves without laying the
 * page out again, over the time between two moves.
 */
const barFill = (done: number) => ({ transform: `translateX(${(done - 1) * 100}%)`, transitionDuration: `${TICK_MS}ms` })

/**
 * The bar's value for a screen reader, in tens of percent: one that beeps as a bar moves (NVDA does by default) then beeps about ten times an
 * import, not on every tick. The step, in words, is the bar's `aria-valuetext`.
 */
const barValue = (done: number) => Math.floor(done * 10) * 10

export interface ImportBarProps {
  step: ImportStep
  /** The size the pace is set from (`expectedMs`), when the import has said. */
  bytes?: number
  /** The bar's name for a screen reader: the dialog's title. */
  label: string
  /** The step in words, which a screen reader hears as the bar's value. */
  stepText: string
  /** The track's classes; it must clip the fill (`overflow-hidden`). */
  className: string
  /** The fill's classes: a full-size box that slides (`h-full w-full transition-transform`). */
  fillClassName: string
}

/**
 * The bar itself, for every page that runs an import: a bar with no number shown, named by `label`, with the step in words. Draw it only while an
 * import runs, so each starts at 0; only the bar redraws on a tick. It has no classes of its own: the editor's and the website's stylesheets
 * are separate builds, each made from its own sources, so each page passes its own.
 */
export function ImportBar({ step, bytes, label, stepText, className, fillClassName }: ImportBarProps) {
  const done = useImportProgress(step, bytes)
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={barValue(done)} aria-valuetext={stepText} className={className}>
      <div className={fillClassName} style={barFill(done)} />
    </div>
  )
}
