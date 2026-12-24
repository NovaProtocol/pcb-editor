import { lazy, Suspense, useMemo, useState } from "react"
import { useProjectStore } from "../../store/projectStore"
import { AfterPaint } from "../../ui/AfterPaint"
import { Bone } from "../../ui/Bone"
import { LoadingNote } from "../../ui/LoadingNote"
import { backdropCss, faceColor, homeOutline } from "./home"

const importBoard3D = () => import("./Board3D")
// three.js is large: loaded when the view first opens, or as the pointer reaches its tab (`preloadBoard3D`).
const Board3D = lazy(() => importBoard3D().then((m) => ({ default: m.Board3D })))

/** Starts loading the 3D view's code, ahead of the click that opens it. */
export const preloadBoard3D = () => void importBoard3D().catch(() => undefined)

/**
 * The 3D view in the workstation layout: there at once, as the board's outline where the board will be, which gives way to the board when its
 * first frame is drawn.
 */
export function View3D() {
  const [ready, setReady] = useState(false)
  const [gone, setGone] = useState(false)
  return (
    <div className="absolute inset-0" style={{ background: backdropCss }}>
      <AfterPaint>
        <Suspense>
          <Board3D onReady={() => setReady(true)} />
        </Suspense>
      </AfterPaint>
      {!gone && (
        <div className={`pointer-events-none absolute inset-0 transition-opacity duration-300 ease-out ${ready ? "opacity-0" : ""}`} onTransitionEnd={(e) => ready && e.target === e.currentTarget && setGone(true)}>
          <BoardPlaceholder />
        </div>
      )}
    </div>
  )
}

function BoardPlaceholder() {
  const board = useProjectStore((s) => s.project?.board)
  const outline = useMemo(() => board && homeOutline(board), [board])
  return (
    <div data-board-placeholder className="absolute inset-0">
      {board && (
        <svg viewBox="-1 -1 2 2" className="absolute inset-0 size-full animate-pulse overflow-visible" aria-hidden>
          <path d={outline} fillRule="evenodd" fill={faceColor(board)} fillOpacity={0.4} stroke="#fff" strokeOpacity={0.22} strokeWidth={1} vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      {/* The view's toolbar, which covers this one. */}
      <div aria-hidden className="absolute left-3 top-3 flex h-[42px] w-[435px] max-w-[calc(100%_-_1.5rem)] items-center justify-between gap-2 overflow-hidden rounded-[10px] border border-line bg-surface px-3">
        {["w-4", "w-4", "w-4", "w-4", "w-4", "w-4", "w-24", "w-4", "w-4"].map((w, i) => (
          <Bone key={i} className={`h-4 shrink-0 ${w}`} round="rounded-[5px]" />
        ))}
      </div>
      <div className="absolute inset-0 flex items-center justify-center text-white/85">
        <LoadingNote>Loading the 3D view</LoadingNote>
      </div>
    </div>
  )
}
