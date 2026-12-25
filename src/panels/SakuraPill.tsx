import { ArrowUp, Sparkles } from "lucide-react"
import { agentBridgeCapability } from "../store/agentBridge"
import { useUi, useWorkstation } from "../store/uiStore"

/**
 * Sakura's way in while its panel is closed: a round pill floating at the canvas's bottom-left,
 * drawn as the chat's own placeholder so it reads as "this opens the chat". A click opens the
 * panel with the focus in the real composer. The classic layout's is drawn as the chat's whole
 * composer (placeholder, send button), the send button left out on a phone, for room.
 */
export function SakuraPill() {
  const workstation = useWorkstation()
  if (agentBridgeCapability()) return null
  return (
    <button
      onClick={() => useUi.getState().setCopilotOpen(true)}
      aria-label="Ask Sakura"
      data-tip="sakura"
      className={`group pointer-events-auto flex h-11 items-center gap-2.5 rounded-full border border-line bg-surface pl-3.5 pr-4 shadow-float transition hover:-translate-y-px hover:border-ink-3 ${workstation ? "" : "sm:pr-1.5"}`}
    >
      <Sparkles size={16} className="text-brand" />
      <span className={`text-[13px] text-ink-3 group-hover:text-ink-2 ${workstation ? "" : "sm:pr-3"}`}>Ask Sakura</span>
      {!workstation && (
        <span className="hidden h-8 w-8 items-center justify-center rounded-full bg-brand text-white sm:flex">
          <ArrowUp size={16} />
        </span>
      )}
    </button>
  )
}
