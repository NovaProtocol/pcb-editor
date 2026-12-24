import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import type { Box } from "../lib/geometry"
import type { TextExtent } from "../model/symbols"
import type { Vec2 } from "../model/types"
import { isWorkstation } from "../store/uiStore"
import { canvasInsets } from "../ui/canvasInset"
import { isTyping } from "../ui/keys"
import { wheelAction } from "./wheel"

export interface ViewTransform {
  /** pixels per world unit */
  scale: number
  tx: number
  ty: number
  /**
   * The view mirrored left to right: the board seen from below (the PCB view's bottom view, `Viewport`'s `flipped`). World x then grows to the
   * left on screen. Only the view is mirrored: every point the view hands out (`toWorld`) is in the world's own frame, so what is picked, drawn,
   * saved and exported is the same either way.
   */
  flip?: boolean
}

/** -1 when the view is mirrored left to right (`ViewTransform.flip`), else 1: what world x is multiplied by on its way to the screen. */
const sx = (t: ViewTransform) => (t.flip ? -1 : 1)

// The one place the view maps the world to the screen and back. Everything on the canvas goes through these and `matrixOf`, so a mirrored view
// mirrors every tool at once.
export const toScreen = (t: ViewTransform, p: Vec2): Vec2 => ({ x: sx(t) * p.x * t.scale + t.tx, y: -p.y * t.scale + t.ty })
export const toWorld = (t: ViewTransform, p: Vec2): Vec2 => ({ x: (sx(t) * (p.x - t.tx)) / t.scale, y: -(p.y - t.ty) / t.scale })

/** A world box on screen, in pixels: its corners land the other way round in a mirrored view. */
export function screenBox(t: ViewTransform, b: Box): Box {
  const a = toScreen(t, { x: b.minX, y: b.maxY })
  const c = toScreen(t, { x: b.maxX, y: b.minY })
  return { minX: Math.min(a.x, c.x), minY: Math.min(a.y, c.y), maxX: Math.max(a.x, c.x), maxY: Math.max(a.y, c.y) }
}

/** The world box the screen's rectangle from (0, 0) to `size` shows. */
export function worldBox(t: ViewTransform, size: { w: number; h: number }): Box {
  const a = toWorld(t, { x: 0, y: 0 })
  const b = toWorld(t, { x: size.w, y: size.h })
  return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) }
}

/** The view zoomed to `scale` about a point of the screen: the world point under it stays under it. */
export function zoomAt(t: ViewTransform, screen: Vec2, scale: number): ViewTransform {
  const w = toWorld(t, screen)
  return { ...t, scale, tx: screen.x - sx(t) * w.x * scale, ty: screen.y + w.y * scale }
}

/** The view centred on world point `p` at `scale`, the centre at screen x `cx`, y `cy`. */
export function centredAt(t: ViewTransform, p: Vec2, scale: number, cx: number, cy: number): ViewTransform {
  return { ...t, scale, tx: cx - sx(t) * p.x * scale, ty: cy + p.y * scale }
}

/** The view turned over left to right (or back) about the screen's vertical line at x `midX`: what is on that line stays there, the rest mirrored across it. */
export function flippedAbout(t: ViewTransform, midX: number, flip: boolean): ViewTransform {
  if (!!t.flip === flip) return t
  return { ...t, tx: 2 * midX - t.tx, flip }
}

export interface ViewportHandle {
  fit: (box: Box, padding?: number) => void
  centerOn: (p: Vec2, scale?: number) => void
  /** Centres on a box with room around it to see where it is: about a third of the view, zoomed in no further than `maxScale`. */
  frame: (box: Box, maxScale: number) => void
  transform: () => ViewTransform
  element: () => HTMLDivElement | null
}

/**
 * A layer drawn under or over the view's `children`, in a layer of the page's own that a pan or a zoom moves and scales on the graphics card, without
 * drawing it again (`Viewport`). For what is costly to draw and changes rarely: a board of 100,000 shapes took the page 0.4 s to draw again for
 * each step of a pan, and for each move of the pointer, when it was one drawing with the rest.
 */
export interface StillLayer {
  key: string
  /** Drawn over `children` instead of under them. */
  over?: boolean
  /**
   * When it is drawn again at the view: `zoom` once a zoom stops (a pan never draws it again, so it must not depend on what is on screen), `view` once
   * any move of the view stops (it may leave out what is off screen: labels, say).
   */
  follows: "zoom" | "view"
  /** What it draws, at the transform it is drawn at and with the world box on screen there. Called on every frame: return kept elements. */
  draw: (t: ViewTransform, view: Box) => ReactNode
}

/** How long a pan or a zoom has to stop before the still layers are drawn again at the view. */
const STILL_SETTLE_MS = 250

export interface ViewportPointerEvent {
  world: Vec2
  screen: Vec2
  native: PointerEvent | React.PointerEvent
}

interface ViewportProps {
  initialScale: number
  minScale: number
  maxScale: number
  grid: number
  gridColor: string
  /** The grid as thin square lines, as Altium rules a schematic sheet, rather than dots. */
  gridLines?: boolean
  /** Optional line grid every `every` world units, under the dot grid. */
  majorGrid?: { every: number; color: string }
  background: string
  fitBox: Box | null
  cursor?: string
  children: (t: ViewTransform) => ReactNode
  /** Layers moved and scaled with the view without being drawn again (`StillLayer`). */
  stills?: StillLayer[]
  overlay?: (t: ViewTransform) => ReactNode
  onPointerDown?: (e: ViewportPointerEvent) => void
  onPointerMove?: (e: ViewportPointerEvent) => void
  onPointerUp?: (e: ViewportPointerEvent) => void
  onDoubleClick?: (e: ViewportPointerEvent) => void
  onContextMenu?: (e: ViewportPointerEvent) => void
  onLeave?: () => void
  onDrop?: (world: Vec2, data: DataTransfer) => void
  /** The pointer in world units on every move over the canvas, and null when it leaves: what collaborators see. */
  onWorldPointer?: (world: Vec2 | null) => void
  /** What the canvas shows, in world units, whenever that changes. */
  onVisible?: (box: Box) => void
  /** The user panned, zoomed or pressed on the canvas: whatever was steering the view should stop. */
  onUserMove?: () => void
  /** Mirror the view left to right (`ViewTransform.flip`); a change turns it over about the middle of the visible canvas. */
  flipped?: boolean
  className?: string
}

/**
 * Pan/zoom canvas. Children render in world space (y-up) inside a flipped <g>, mirrored left to
 * right too when `flipped`: one transform on the group, never one per element.
 * A mouse wheel and a pinch zoom, two-finger scroll pans (`wheelAction`). Middle-drag
 * or Space+drag pans.
 */
export const Viewport = forwardRef<ViewportHandle, ViewportProps>(function Viewport(props, ref) {
  const { initialScale, minScale, maxScale, grid, gridColor, background, fitBox } = props
  const hostRef = useRef<HTMLDivElement>(null)
  const [t, setT] = useState<ViewTransform>(() => ({ scale: initialScale, tx: 0, ty: 0, ...(props.flipped && { flip: true }) }))
  const tRef = useRef(t)
  tRef.current = t
  // The transforms the still layers are drawn at (`StillLayer`): a pan or a zoom changes `t` only, and the layers follow it a moment after it stops.
  const [drawnZoom, setDrawnZoom] = useState(t)
  const [drawnView, setDrawnView] = useState(t)
  /** Set the view at once, the still layers drawn there too: a jump (fit, centre on), not a gesture, so there is nothing to wait for. */
  const jump = useCallback((next: ViewTransform) => {
    setT(next)
    setDrawnZoom(next)
    setDrawnView(next)
  }, [])
  const [size, setSize] = useState({ w: 0, h: 0 })
  const fitted = useRef(false)
  const panning = useRef<{ start: Vec2; t: ViewTransform; pointerId: number } | null>(null)
  const spaceDown = useRef(false)
  const [spaceHeld, setSpaceHeld] = useState(false)

  // A view placed before the first fit (a focus request from another view, say) is kept.
  const fit = useCallback(
    (box: Box, padding = 60) => {
      const el = hostRef.current
      if (!el) return
      fitted.current = true
      // The room Sakura's panel and the right panel leave: they lie over the canvas's sides.
      const { left, right } = canvasInsets(el)
      const w = el.clientWidth - left - right
      const h = el.clientHeight
      const bw = Math.max(box.maxX - box.minX, 1e-3)
      const bh = Math.max(box.maxY - box.minY, 1e-3)
      const scale = Math.min(maxScale, Math.max(minScale, Math.min((w - padding * 2) / bw, (h - padding * 2) / bh)))
      jump(centredAt(tRef.current, { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }, scale, left + w / 2, h / 2))
    },
    [minScale, maxScale, jump],
  )

  const centerOn = useCallback(
    (p: Vec2, scale?: number) => {
      const el = hostRef.current
      if (!el) return
      fitted.current = true
      const s = scale ?? tRef.current.scale
      const { left, right } = canvasInsets(el)
      jump(centredAt(tRef.current, p, s, left + (el.clientWidth - left - right) / 2, el.clientHeight / 2))
    },
    [jump],
  )

  const frame = useCallback(
    (box: Box, cap: number) => {
      const el = hostRef.current
      if (!el) return
      const bw = Math.max(box.maxX - box.minX, 1e-3)
      const bh = Math.max(box.maxY - box.minY, 1e-3)
      const { left, right } = canvasInsets(el)
      const scale = Math.min(cap, maxScale, Math.max(minScale, Math.min((el.clientWidth - left - right) / bw, el.clientHeight / bh) / 3))
      centerOn({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }, scale)
    },
    [centerOn, minScale, maxScale],
  )

  useImperativeHandle(ref, () => ({ fit, centerOn, frame, transform: () => tRef.current, element: () => hostRef.current }), [fit, centerOn, frame])

  useLayoutEffect(() => {
    const el = hostRef.current
    if (!el) return
    // The workstation layout's panels are docked beside the canvas: opening, closing or resizing one resizes it. The drawing at the canvas's
    // middle stays at its middle, so a panel opening never pushes what the user was looking at under it or off the other side. Not while
    // hidden (no size). The classic layout's lie over the canvas, which keeps its top left as the window resizes.
    let last = { w: el.clientWidth, h: el.clientHeight }
    const ro = new ResizeObserver(() => {
      const next = { w: el.clientWidth, h: el.clientHeight }
      if (isWorkstation() && fitted.current && last.w && last.h && next.w && next.h && (next.w !== last.w || next.h !== last.h)) {
        const cur = tRef.current
        jump({ ...cur, tx: cur.tx + (next.w - last.w) / 2, ty: cur.ty + (next.h - last.h) / 2 })
      }
      if (next.w && next.h) last = next
      setSize(next)
    })
    ro.observe(el)
    setSize(last)
    return () => ro.disconnect()
  }, [jump])

  // Before the first paint, so no frame shows the drawing at the scale it starts from and then jumps.
  useLayoutEffect(() => {
    if (fitted.current || !size.w || !size.h) return
    fitted.current = true
    if (fitBox) fit(fitBox)
    else jump({ ...tRef.current, scale: initialScale, tx: size.w / 2, ty: size.h / 2 })
  }, [size, fitBox, fit, initialScale, jump])

  // Turning the view over (the board seen from below, or from above again) keeps the middle of the visible canvas where it is. Before the page is
  // painted, so no frame shows the board turned with the view still where it was.
  const flipped = !!props.flipped
  useLayoutEffect(() => {
    const el = hostRef.current
    const cur = tRef.current
    if (!!cur.flip === flipped) return
    const { left, right } = el ? canvasInsets(el) : { left: 0, right: 0 }
    jump(flippedAbout(cur, el ? left + (el.clientWidth - left - right) / 2 : 0, flipped))
  }, [flipped, jump])

  // The still layers follow the view once it stops moving: a zoom draws the `zoom` ones again at its scale (until then they are the drawing of the
  // last, scaled), any move the `view` ones. A pan alone leaves the `zoom` ones as they are: they are moved, not drawn again.
  const hasStills = !!props.stills?.length
  useEffect(() => {
    if (!hasStills) return
    const timer = setTimeout(() => {
      setDrawnZoom((d) => (d.scale === t.scale && !!d.flip === !!t.flip ? d : t))
      setDrawnView(t)
    }, STILL_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [t, size, hasStills])

  const onVisible = props.onVisible
  useEffect(() => {
    if (!onVisible || !size.w || !size.h) return
    onVisible(worldBox(t, size))
  }, [t, size, onVisible])

  const userMove = useRef(props.onUserMove)
  userMove.current = props.onUserMove

  // Wheel must be non-passive to prevent page zoom.
  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      userMove.current?.()
      // `deltaMode` is read first: Firefox gives a mouse's deltas in lines only to a page that asks for it before `deltaY`.
      const action = wheelAction({
        deltaMode: e.deltaMode,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        wheelDeltaY: (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY,
      })
      const cur = tRef.current
      if (action.kind === "pan") {
        setT({ ...cur, tx: cur.tx - action.dx, ty: cur.ty - action.dy })
        return
      }
      const rect = el.getBoundingClientRect()
      const sp = { x: e.clientX - rect.left, y: e.clientY - rect.top }
      setT(zoomAt(cur, sp, Math.min(maxScale, Math.max(minScale, cur.scale * action.factor))))
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [minScale, maxScale])

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === "Space" && !isTyping(e)) {
        spaceDown.current = true
        setSpaceHeld(true)
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        spaceDown.current = false
        setSpaceHeld(false)
      }
    }
    window.addEventListener("keydown", down)
    window.addEventListener("keyup", up)
    return () => {
      window.removeEventListener("keydown", down)
      window.removeEventListener("keyup", up)
    }
  }, [])

  const toEvent = (e: React.PointerEvent | React.MouseEvent): ViewportPointerEvent => {
    const rect = hostRef.current!.getBoundingClientRect()
    const screen = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    return { screen, world: toWorld(tRef.current, screen), native: e as React.PointerEvent }
  }

  const gridPx = grid * t.scale
  const lines = (every: number, color: string) => {
    const size = `${every}px ${every}px`
    const pos = `${t.tx}px ${t.ty}px`
    return [
      { image: `linear-gradient(to right, ${color} 1px, transparent 1px)`, size, pos },
      { image: `linear-gradient(to bottom, ${color} 1px, transparent 1px)`, size, pos },
    ]
  }
  const dots = () => {
    const step = gridPx < 7 ? (gridPx * 10 < 7 ? gridPx * 100 : gridPx * 10) : gridPx
    return [{ image: `radial-gradient(circle, ${gridColor} 1px, transparent 1.2px)`, size: `${step}px ${step}px`, pos: `${t.tx - step / 2}px ${t.ty - step / 2}px` }]
  }
  // Squares under 8 px would read as a grey wash: zoomed out, every 5th line is drawn, then every 25th.
  const square = gridPx >= 8 ? gridPx : gridPx * 5 >= 8 ? gridPx * 5 : gridPx * 25
  const major = props.majorGrid
  const layers = [...(major && major.every * t.scale >= 40 ? lines(major.every * t.scale, major.color) : []), ...(props.gridLines ? lines(square, gridColor) : dots())]
  // Longhands only: a `background` shorthand would reset the dot size and position whenever
  // the colour changes (theme switch) while React leaves the unchanged longhands alone.
  const gridStyle: CSSProperties = {
    backgroundColor: background,
    backgroundImage: layers.map((l) => l.image).join(", "),
    backgroundSize: layers.map((l) => l.size).join(", "),
    backgroundPosition: layers.map((l) => l.pos).join(", "),
  }

  return (
    <div
      ref={hostRef}
      className={`absolute inset-0 overflow-hidden select-none touch-none ${props.className ?? ""}`}
      style={{ ...gridStyle, cursor: panning.current ? "grabbing" : spaceHeld ? "grab" : props.cursor }}
      onPointerDown={(e) => {
        props.onUserMove?.()
        if (e.button === 1 || (e.button === 0 && spaceDown.current)) {
          e.preventDefault()
          ;(e.target as Element).setPointerCapture?.(e.pointerId)
          panning.current = { start: { x: e.clientX, y: e.clientY }, t: tRef.current, pointerId: e.pointerId }
          return
        }
        // Focusing makes the page bring its styles up to date first: not again on every click, when the canvas has the focus already.
        if (document.activeElement !== hostRef.current) hostRef.current?.focus({ preventScroll: true })
        if (e.button === 0) {
          // Captured so a drag released over a panel still ends, rather than following the cursor.
          hostRef.current?.setPointerCapture?.(e.pointerId)
          // A click on the canvas leaves page text behind; ⌘C and ⌘A are the canvas's again.
          window.getSelection()?.removeAllRanges()
        }
        props.onPointerDown?.(toEvent(e))
      }}
      onPointerMove={(e) => {
        const pan = panning.current
        if (pan) {
          setT({ ...pan.t, tx: pan.t.tx + e.clientX - pan.start.x, ty: pan.t.ty + e.clientY - pan.start.y })
          return
        }
        const ev = toEvent(e)
        props.onWorldPointer?.(ev.world)
        props.onPointerMove?.(ev)
      }}
      onPointerUp={(e) => {
        if (panning.current) {
          panning.current = null
          return
        }
        props.onPointerUp?.(toEvent(e))
      }}
      onPointerCancel={(e) => {
        if (panning.current) {
          panning.current = null
          return
        }
        props.onPointerUp?.(toEvent(e))
      }}
      onPointerLeave={() => {
        props.onWorldPointer?.(null)
        props.onLeave?.()
      }}
      onDoubleClick={(e) => props.onDoubleClick?.(toEvent(e))}
      onContextMenu={(e) => {
        e.preventDefault()
        props.onContextMenu?.(toEvent(e))
      }}
      onDragOver={(e) => {
        if (props.onDrop) e.preventDefault()
      }}
      onDrop={(e) => {
        if (!props.onDrop) return
        e.preventDefault()
        props.onDrop(toEvent(e).world, e.dataTransfer)
      }}
      tabIndex={0}
    >
      {props.stills?.filter((s) => !s.over).map((s) => <Still key={s.key} layer={s} t={t} drawn={s.follows === "zoom" ? drawnZoom : drawnView} size={size} />)}
      <svg className="absolute inset-0 h-full w-full" width={size.w} height={size.h}>
        <g transform={matrixOf(t)}>{props.children(t)}</g>
      </svg>
      {props.stills?.filter((s) => s.over).map((s) => <Still key={s.key} layer={s} t={t} drawn={s.follows === "zoom" ? drawnZoom : drawnView} size={size} />)}
      {props.overlay?.(t)}
    </div>
  )
})

const matrixOf = (t: ViewTransform) => `matrix(${sx(t) * t.scale},0,0,${-t.scale},${t.tx},${t.ty})`

/**
 * A still layer: its drawing at `drawn`, in a layer of its own (`will-change: transform`) that the view's transform since then moves and scales. A
 * pan or a zoom changes only that CSS transform, which the graphics card applies to what it has already drawn; the drawing is made again only
 * when its content or `drawn` changes. It takes no pointer events: the view's own handlers do the picking.
 */
function Still({ layer, t, drawn, size }: { layer: StillLayer; t: ViewTransform; drawn: ViewTransform; size: { w: number; h: number } }) {
  const k = t.scale / drawn.scale
  const view = useMemo(() => worldBox(drawn, size), [drawn, size])
  return (
    <div
      className="pointer-events-none absolute left-0 top-0"
      style={{ transformOrigin: "0 0", transform: `translate(${t.tx - k * drawn.tx}px, ${t.ty - k * drawn.ty}px) scale(${k})`, willChange: "transform" }}
    >
      {/* What lies off the view at `drawn` is drawn too (overflow), so a pan shows it without drawing anything again. */}
      <svg width={size.w} height={size.h} style={{ overflow: "visible", display: "block" }}>
        <g transform={matrixOf(drawn)}>{layer.draw(drawn, view)}</g>
      </svg>
    </div>
  )
}

/** Text the user highlighted on the page (a copilot reply, say), which ⌘C and ⌘A belong to. */
export function hasTextSelection(): boolean {
  const s = window.getSelection()
  return !!s && !s.isCollapsed && s.toString() !== ""
}

// ---------- World-space text ----------

/** KiCad's text markup: `~{RESET}` is overlined, `V_{IN}` is a subscript, `x^{2}` a superscript. */
function markupRuns(text: string): { text: string; kind: "plain" | "over" | "sub" | "sup" }[] {
  const out: { text: string; kind: "plain" | "over" | "sub" | "sup" }[] = []
  const re = /([~_^])\{([^{}]*)\}/g
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), kind: "plain" })
    out.push({ text: m[2], kind: m[1] === "~" ? "over" : m[1] === "_" ? "sub" : "sup" })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: "plain" })
  return out
}

export function WorldText({
  x,
  y,
  text,
  size,
  extent,
  vertical = false,
  fill,
  weight = 500,
  mono = false,
  opacity,
  italic = false,
  markup = false,
}: {
  x: number
  y: number
  text: string
  size: number
  extent: TextExtent
  vertical?: boolean
  fill: string
  weight?: number
  mono?: boolean
  opacity?: number
  italic?: boolean
  /** Draw KiCad's `~{overbar}`, `_{sub}` and `^{super}` markup instead of showing it. */
  markup?: boolean
}) {
  // In the text's own frame: forward is +x (or world up when vertical), up is world up (or world left).
  const forward = vertical ? extent.y : extent.x
  const up = vertical ? -extent.x : extent.y
  const anchor = forward > 0 ? "start" : forward < 0 ? "end" : "middle"
  const baseline = up > 0 ? "text-after-edge" : up < 0 ? "text-before-edge" : "central"
  return (
    <text
      transform={`translate(${x},${y}) scale(1,-1)${vertical ? " rotate(-90)" : ""}`}
      fontSize={size}
      textAnchor={anchor}
      dominantBaseline={baseline}
      fill={fill}
      fontWeight={weight}
      fontStyle={italic ? "italic" : undefined}
      opacity={opacity}
      style={{ fontVariationSettings: mono ? '"MONO" 1' : '"MONO" 0', pointerEvents: "none" }}
    >
      {markup && /[~_^]\{/.test(text)
        ? markupRuns(text).map((r, i) => (
            <tspan key={i} textDecoration={r.kind === "over" ? "overline" : undefined} baselineShift={r.kind === "sub" ? "sub" : r.kind === "sup" ? "super" : undefined} fontSize={r.kind === "sub" || r.kind === "sup" ? size * 0.75 : undefined}>
              {r.text}
            </tspan>
          ))
        : text}
    </text>
  )
}
