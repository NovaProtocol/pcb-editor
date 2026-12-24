import { useEffect, useState, type ReactNode } from "react"

/** Runs `then` once what React has just drawn is on screen; returns what calls it off. */
export function afterPaint(then: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  // A frame's callback runs before it is painted, a timer set there after.
  const frame = requestAnimationFrame(() => (timer = setTimeout(then)))
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }
}

/**
 * Draws nothing, then `children` once what is around them is on screen. For what takes long enough to draw that the click asking for it would
 * seem to do nothing: a canvas is mounted in one go, and the page shows no change until it is done.
 */
export function AfterPaint({ children }: { children: ReactNode }) {
  const [painted, setPainted] = useState(false)
  useEffect(() => afterPaint(() => setPainted(true)), [])
  return painted ? children : null
}
