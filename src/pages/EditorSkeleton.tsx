import { PROJECT_WIDTH, TOOLS_WIDTH } from "../store/settings"
import { Bone } from "../ui/Bone"

/** A thin rule between groups of the top bar's buttons, as the top bar draws it (from a tablet's width). */
const Rule = () => <span className="mx-1 hidden h-4 w-px shrink-0 bg-line md:block" />

/** The same rule in the classic layout's top bar, from a phone's width. */
const ClassicRule = () => <span className="mx-1 hidden h-4 w-px shrink-0 bg-line sm:block" />

/**
 * What the editor shows while it gets ready: the sign-in check and the editor's code arriving (the website's
 * `editor-mount.tsx`), then the project loading (`App`). It is one picture from the first paint to the open project, where
 * those three waits each showed an empty page.
 *
 * Shaped like the layout it precedes: the classic one, everyone's, unless `workstation` (the editor passes it once it knows the
 * user turned that preview on; the website, before the editor has loaded, can't know). It is markup and nothing else, because
 * the website renders it on the server and imports it without starting the editor (`@cherryblossom/editor/skeleton`): no store,
 * and nothing that reads the browser.
 */
export function EditorSkeleton({ workstation = false }: { workstation?: boolean }) {
  return workstation ? <WorkstationSkeleton /> : <ClassicSkeleton />
}

/**
 * The classic layout's skeleton, shaped like it: the top bar, the canvas, the right panel as it starts (`TOOLS_WIDTH`), and
 * Sakura's pill.
 */
function ClassicSkeleton() {
  return (
    <div role="status" className="flex h-full flex-col bg-chrome">
      <span className="sr-only">Opening the project…</span>
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="flex h-8 shrink-0 items-center px-1.5">
            <img src="/logo.svg" alt="" className="size-5" />
          </span>
          <span className="mx-1 h-4 w-px shrink-0 bg-line" />
          <Bone className="h-4 w-32 min-w-0" />
        </div>
        <Bone className="h-8 w-[172px] shrink-0" round="rounded-[8px]" />
        <div className="flex flex-1 items-center justify-end gap-1.5">
          <Bone className="hidden h-7 w-14 shrink-0 sm:block" round="rounded-[6px]" />
          <Bone className="hidden size-8 shrink-0 sm:block" round="rounded-[6px]" />
          <Bone className="hidden size-8 shrink-0 sm:block" round="rounded-[6px]" />
          <ClassicRule />
          <Bone className="hidden size-8 shrink-0 sm:block" round="rounded-[6px]" />
          <Bone className="hidden size-8 shrink-0 sm:block" round="rounded-[6px]" />
          <ClassicRule />
          <Bone className="h-8 w-[72px] shrink-0" />
          <Bone className="size-7 shrink-0" />
        </div>
      </header>
      <div className="relative min-h-0 flex-1">
        <div className="absolute bottom-3 left-3 flex h-11 items-center gap-2.5 rounded-full border border-line bg-surface pl-3.5 pr-1.5 shadow-float">
          <Bone className="size-4" />
          <Bone className="h-3 w-20" />
          <Bone className="size-8" />
        </div>
        <aside
          aria-hidden
          className="absolute inset-y-0 right-0 hidden max-w-[45%] flex-col border-l border-line bg-surface shadow-float md:flex"
          style={{ width: TOOLS_WIDTH.initial }}
        >
          <div className="flex h-9 shrink-0 items-center gap-4 border-b border-line bg-chrome px-3">
            <Bone className="h-3 w-14" />
            <Bone className="h-3 w-10" />
            <Bone className="h-3 w-[72px]" />
          </div>
          <div className="flex flex-col gap-4 p-4">
            <Bone className="h-3 w-20" />
            {["w-28", "w-20", "w-24", "w-16", "w-22"].map((label) => (
              <div key={label} className="flex items-center justify-between gap-4">
                <Bone className={`h-3 ${label}`} />
                <Bone className="h-7 w-40" round="rounded-[6px]" />
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  )
}

/**
 * The workstation layout's skeleton, shaped like it: the top bar with its menus, the left rail, the Project panel on a wide window
 * (`PROJECT_WIDTH`), the canvas, the right panel as it starts (`TOOLS_WIDTH`), and the status bar.
 */
function WorkstationSkeleton() {
  return (
    <div role="status" className="flex h-full flex-col bg-chrome">
      <span className="sr-only">Opening the project…</span>
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <span className="flex h-8 shrink-0 items-center px-1.5">
            <img src="/logo.svg" alt="" className="size-5" />
          </span>
          {/* The menus, folded into one button in a narrow window. */}
          <Bone className="size-7 shrink-0 lg:hidden" round="rounded-[6px]" />
          <div className="hidden items-center gap-3 px-1.5 lg:flex">
            {["w-7", "w-7", "w-8", "w-8", "w-10", "w-7"].map((w, i) => (
              <Bone key={i} className={`h-2.5 ${w}`} />
            ))}
          </div>
          <span className="mx-1 h-4 w-px shrink-0 bg-line" />
          <Bone className="h-3.5 w-28 min-w-0" />
        </div>
        <div className="flex shrink-0 items-center gap-6 px-2.5">
          {["w-16", "w-7", "w-5"].map((w, i) => (
            <Bone key={i} className={`h-2.5 ${w}`} />
          ))}
        </div>
        <div className="flex flex-1 items-center justify-end gap-1">
          {/* Search, with its word in a wide window. */}
          <Bone className="h-7 w-14 shrink-0 xl:w-[122px]" round="rounded-[6px]" />
          <Rule />
          <Bone className="hidden size-7 shrink-0 md:block" round="rounded-[6px]" />
          <Bone className="hidden size-7 shrink-0 md:block" round="rounded-[6px]" />
          <Bone className="hidden size-7 shrink-0 md:block" round="rounded-[6px]" />
          <Rule />
          <Bone className="hidden size-8 shrink-0 md:block" round="rounded-[6px]" />
          <Bone className="hidden size-8 shrink-0 md:block" round="rounded-[6px]" />
          <Rule />
          <Bone className="hidden h-8 w-[72px] shrink-0 sm:block" />
          <Bone className="size-7 shrink-0" />
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav aria-hidden className="flex w-10 shrink-0 flex-col items-center gap-2 border-r border-line bg-surface pt-2">
          <Bone className="size-6" round="rounded-[6px]" />
          <Bone className="size-6" round="rounded-[6px]" />
          <Bone className="size-6" round="rounded-[6px]" />
        </nav>
        <aside aria-hidden className="hidden shrink-0 flex-col gap-3 border-r border-line bg-surface p-3 min-[1600px]:flex" style={{ width: PROJECT_WIDTH.initial }}>
          <Bone className="h-3 w-16" />
          <Bone className="h-7 w-full" round="rounded-[6px]" />
          {["w-24", "w-32", "w-20", "w-28", "w-24", "w-16", "w-28"].map((w, i) => (
            <Bone key={i} className={`h-3 ${w}`} />
          ))}
        </aside>
        <div className="min-w-0 flex-1" />
        {/* Shown from the width the right panel opens at (`roomForRight`). */}
        <aside aria-hidden className="hidden shrink-0 flex-col border-l border-line bg-surface lg:flex" style={{ width: TOOLS_WIDTH.initial }}>
          {/* The strip of tabs: Inspect, then the view's panels. */}
          <div className="flex h-9 shrink-0 items-center gap-4 border-b border-line bg-surface px-2.5">
            {["w-11", "w-10", "w-7", "w-8"].map((w, i) => (
              <Bone key={i} className={`h-2.5 ${w}`} />
            ))}
          </div>
          <div className="flex flex-col gap-4 p-4">
            <Bone className="h-3 w-20" />
            {["w-28", "w-20", "w-24", "w-16", "w-22"].map((label) => (
              <div key={label} className="flex items-center justify-between gap-4">
                <Bone className={`h-3 ${label}`} />
                <Bone className="h-7 w-40" round="rounded-[6px]" />
              </div>
            ))}
          </div>
        </aside>
      </div>
      <footer aria-hidden className="flex h-6 shrink-0 items-center gap-4 border-t border-line bg-chrome px-3">
        <Bone className="h-2.5 w-16" />
        <Bone className="h-2.5 w-12" />
        <Bone className="h-2.5 w-12" />
      </footer>
    </div>
  )
}
