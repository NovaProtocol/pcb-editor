import { X } from "lucide-react"
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { copilotAccess, useAccount } from "../store/accountStore"
import { AGENT_UI, agentBridgeCapability } from "../store/agentBridge"
import { useProjectStore } from "../store/projectStore"
import { tipsApi, useTips } from "../store/tips"
import { isWorkstation, uiApi, useUi } from "../store/uiStore"
import { Kbd } from "../ui/controls"
import { placeLoose, placeTip, type TipSide } from "../ui/tipPlacement"
import type { Box } from "../ui/tooltipPlacement"

/** What a card points at: the first of its targets on screen (`data-tip` on the control). */
interface Target {
  selector: string
  /** The side of the control the card goes on, or which, worked out as the card shows (the parts library's turns on the layout). */
  side: TipSide | (() => TipSide)
  /** The control is a pill, so its highlight is too. */
  round?: boolean
}

interface Tip {
  title: string
  body: ReactNode
  targets: Target[]
  /** Brings what the card points at into view as it shows. */
  enter?: () => void
}

const AGENT_TIP: Tip = {
  title: AGENT_UI.enable,
  body: (
    <>
      Open a temporary link for an agent to work in this editor tab on whichever project is open here. The Agents button is in the
      top bar; the link can list, open or create projects visibly and ends when the popover closes or the page leaves. <Kbd>⌃L</Kbd> opens it.
    </>
  ),
  targets: [
    { selector: '[data-tip="agents"]', side: "bottom" },
    { selector: "[data-agent-panel]", side: "left" },
  ],
}

const TIPS: Tip[] = [
  {
    title: "Place a part",
    body: "Search the library or paste a part number, like a 10k 0603 or a 555. Click a part, then click the sheet to drop it.",
    // The workstation layout's library is in the left column, the card to its right; the classic one's a tab of the right panel, the card to its left.
    targets: [{ selector: '[data-tip="parts"]', side: () => (isWorkstation() ? "right" : "left") }],
    enter: () => uiApi().openPanel("parts"),
  },
  {
    title: "Wire it up",
    body: (
      <>
        Press <Kbd>W</Kbd>, then click a pin and another pin to connect them.
      </>
    ),
    targets: [{ selector: '[data-tip="wire"]', side: "bottom" }],
  },
  {
    title: "Ask Sakura",
    body: (
      <>
        Describe what you&apos;re building. Sakura picks real parts, wires the schematic, and lays out and routes the board. <Kbd>⌃L</Kbd> opens it.
      </>
    ),
    // The pill while Sakura is closed; its panel while open.
    targets: [
      { selector: '[data-tip="sakura"]', side: "top", round: true },
      { selector: 'aside[aria-label="Sakura"]', side: "right" },
    ],
  },
]

const boxOf = (r: DOMRect): Box => ({ left: r.left, top: r.top, width: r.width, height: r.height })

function findTarget(targets: Target[]): { box: Box; target: Target } | null {
  for (const target of targets) {
    const el = document.querySelector(target.selector)
    const r = el?.getBoundingClientRect()
    if (r && r.width > 0 && r.height > 0) return { box: boxOf(r), target }
  }
  return null
}

/**
 * The first-time tips: a card at a time beside what it is about, with Back and Next, over the
 * schematic the first time someone opens a project (`store/tips.ts`). Nothing behind it is dimmed or
 * blocked, so the editor works as usual while it shows. Not for a viewer, who can do none of it.
 */
export function FirstTips({ area }: { area: RefObject<HTMLElement | null> }) {
  const step = useTips((s) => s.step)
  const view = useUi((s) => s.view)
  const projectId = useProjectStore((s) => s.project?.id ?? null)
  const viewer = useProjectStore((s) => s.role === "viewer")
  const ready = !!projectId && !viewer && view === "schematic"

  useEffect(() => {
    if (ready) tipsApi.offer()
  }, [ready])

  const tips = agentBridgeCapability() ? [TIPS[0], TIPS[1], AGENT_TIP] : TIPS
  if (step === null || !tips[step] || !ready) return null
  return <TipCard key={step} step={step} area={area} tips={tips} />
}

type Placed = { left: number; top: number; side: TipSide | null; caret: number; ring: Box | null; round: boolean }

/** Placed the same: measured every frame, it draws again only when something moved. */
const samePlace = (a: Placed | null, b: Placed) => !!a && JSON.stringify(a) === JSON.stringify(b)

function TipCard({ step, area, tips }: { step: number; area: RefObject<HTMLElement | null>; tips: Tip[] }) {
  const tip = tips[step]
  const last = step === tips.length - 1
  const id = useId()
  const card = useRef<HTMLDivElement>(null)
  const [placed, setPlaced] = useState<Placed | null>(null)
  // Sakura comes with Pro: a Free account is told so on its card. Not on the web host's agent link card.
  const pro = useAccount((s) => !!s.account && copilotAccess(s.account) === "upgrade") && !agentBridgeCapability()

  useEffect(() => tip.enter?.(), [tip])

  // Measured before paint, then every frame: the control moves as panels open, resize and close.
  useLayoutEffect(() => {
    let frame = 0
    const measure = () => {
      const el = card.current
      const bounds = area.current?.getBoundingClientRect()
      if (!el || !bounds) return
      const size = { width: el.offsetWidth, height: el.offsetHeight }
      const found = findTarget(tip.targets)
      const next: Placed = found
        ? { ...placeTip(found.box, size, boxOf(bounds), typeof found.target.side === "function" ? found.target.side() : found.target.side), ring: found.box, round: !!found.target.round }
        : { ...placeLoose(size, boxOf(bounds)), side: null, caret: 0, ring: null, round: false }
      setPlaced((cur) => (samePlace(cur, next) ? cur : next))
    }
    measure()
    const tick = () => {
      measure()
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [area, tip])

  const ring = placed?.ring
  return (
    <>
      {ring && (
        <div
          aria-hidden
          className={`pointer-events-none fixed z-50 border-2 border-brand motion-safe:animate-pulse ${placed.round ? "rounded-full" : "rounded-[10px]"}`}
          style={{ left: ring.left - 4, top: ring.top - 4, width: ring.width + 8, height: ring.height + 8 }}
        />
      )}
      <div
        ref={card}
        role="dialog"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        data-first-tip={step + 1}
        className="fixed z-50 w-[280px] max-w-[calc(100vw-16px)] animate-pop-in rounded-[12px] border border-line bg-surface p-3.5 shadow-menu"
        style={{ left: placed?.left ?? 0, top: placed?.top ?? 0, visibility: placed ? "visible" : "hidden" }}
      >
        {placed?.side && <Caret side={placed.side} at={placed.caret} />}
        <div className="flex items-center gap-2">
          <h2 id={`${id}-title`} className="flex min-w-0 flex-1 items-center gap-1.5 text-[13.5px] font-semibold text-ink">
            {tip.title}
            {last && pro && <span className="rounded-full bg-brand-soft px-1.5 py-px text-[10.5px] font-semibold text-brand">Pro</span>}
          </h2>
          <button type="button" aria-label="Close tips" onClick={tipsApi.close} className="-mr-1 rounded-[6px] p-1 text-ink-3 transition-colors hover:bg-chrome hover:text-ink">
            <X size={14} />
          </button>
        </div>
        <p id={`${id}-body`} className="mt-1 text-[12.5px] leading-[1.55] text-ink-2">
          {tip.body}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <span className="flex gap-1" aria-label={`Tip ${step + 1} of ${tips.length}`} role="img">
            {tips.map((t, i) => (
              <span key={t.title} className={`h-1.5 rounded-full transition-all ${i === step ? "w-3.5 bg-brand" : "w-1.5 bg-chrome-2"}`} />
            ))}
          </span>
          <span className="ml-auto flex gap-1.5">
            {step > 0 && (
              <button type="button" onClick={() => tipsApi.go(step - 1)} className="h-7 rounded-[var(--radius-ctl)] px-2.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-chrome hover:text-ink">
                Back
              </button>
            )}
            <button
              type="button"
              onClick={() => (last ? tipsApi.close() : tipsApi.go(step + 1))}
              className="h-7 rounded-[var(--radius-ctl)] bg-brand px-3 text-[12.5px] font-medium text-white transition-colors hover:bg-brand/90"
            >
              {last ? "Done" : "Next"}
            </button>
          </span>
        </div>
      </div>
    </>
  )
}

/** The point on the card's edge toward the control: a square turned 45°, bordered on its two outer sides. */
function Caret({ side, at }: { side: TipSide; at: number }) {
  const edges = { left: "border-t border-r", right: "border-b border-l", top: "border-r border-b", bottom: "border-l border-t" }[side]
  const along = side === "left" || side === "right" ? { top: at - 5 } : { left: at - 5 }
  const across = { left: { right: -6 }, right: { left: -6 }, top: { bottom: -6 }, bottom: { top: -6 } }[side]
  return <span aria-hidden className={`absolute h-2.5 w-2.5 rotate-45 border-line bg-surface ${edges}`} style={{ ...along, ...across }} />
}
