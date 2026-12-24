import { LoaderCircle } from "lucide-react"

/**
 * A spinner and what is loading, in the text colour around it. It waits before it shows (`.loading-note` in index.css), so what is ready
 * sooner never flashes it, and moves by transform and opacity alone, which go on while the page is busy making what it stands for. A `pill`
 * has a background of its own, to be read over a drawing.
 */
export function LoadingNote({ children, pill }: { children: string; pill?: boolean }) {
  return (
    <div role="status" className={`loading-note flex items-center gap-2 text-[12.5px] font-medium ${pill ? "rounded-full border border-line bg-surface px-3.5 py-2 shadow-sm" : ""}`}>
      <LoaderCircle size={14} className="animate-spin" />
      {children}
    </div>
  )
}
