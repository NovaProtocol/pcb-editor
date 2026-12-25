import { ArrowUpRight, Sparkles, X } from "lucide-react"
import { useEffect, useRef } from "react"
import { managedAiHost } from "../ai/managedAi"
import { agentBridgeCapability } from "../store/agentBridge"
import { OwnAiNotice } from "./OwnAiNotice"

/** A shake, for each send while the offer is already open. */
const SHAKE: Keyframe[] = [
  { transform: "translateX(0)" },
  { transform: "translateX(-3px)" },
  { transform: "translateX(3px)" },
  { transform: "translateX(-1.5px)" },
  { transform: "translateX(0)" },
]

/**
 * What a send on Free opens over the composer, in place of a request: Sakura on Pro, the way to it, and under it,
 * smaller, the user's own AI through MCP, which every plan has. The draft stays in the composer to send once the
 * plan has Sakura. `sends` counts the sends it answers.
 */
export function ProOffer({ sends, onClose }: { sends: number; onClose: () => void }) {
  const host = managedAiHost()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (sends < 2 || matchMedia("(prefers-reduced-motion: reduce)").matches) return
    ref.current?.animate(SHAKE, { duration: 320, easing: "ease-out" })
  }, [sends])
  if (agentBridgeCapability()) return null

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Sakura comes with Pro"
      className="absolute inset-x-3 bottom-full z-30 mb-1.5 origin-bottom animate-pop-in overflow-hidden rounded-[12px] border border-line bg-surface shadow-menu"
    >
      <div className="relative overflow-hidden bg-[linear-gradient(135deg,var(--color-brand)_0%,oklch(0.52_0.2_356)_55%,oklch(0.4_0.15_332)_100%)] px-4 pb-4 pt-3.5 text-white">
        <span aria-hidden className="pointer-events-none absolute -right-10 -top-14 size-40 rounded-full bg-white/25 blur-2xl" />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 animate-shine bg-[linear-gradient(110deg,transparent_35%,rgb(255_255_255/0.22)_50%,transparent_65%)] motion-reduce:hidden"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute right-2 top-2 grid size-6 place-items-center rounded-full text-white/75 transition-colors hover:bg-white/15 hover:text-white"
        >
          <X size={14} />
        </button>
        <span className="relative inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide">
          <Sparkles size={11} />
          Pro
        </span>
        <h3 className="relative mt-2 text-[15px] font-semibold leading-tight">Sakura designs it for you</h3>
        <p className="relative mt-1 text-[12px] leading-snug text-white/85">
          Real parts, wiring, layout and routing, live on your board. Your message stays here.
        </p>
        {host?.upgradeUrl && (
          <a
            href={host.upgradeUrl}
            target="_blank"
            rel="noreferrer"
            className="relative mt-3 flex h-9 items-center justify-center gap-1 rounded-full bg-white text-[13px] font-semibold text-brand shadow-chip transition-colors hover:bg-white/90"
          >
            Upgrade to Pro
            <ArrowUpRight size={14} />
          </a>
        )}
      </div>
      {host?.assistantsUrl && <OwnAiNotice page={host.assistantsUrl} prompt={host.assistantPrompt} />}
    </div>
  )
}
