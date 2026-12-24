import { FolderTree, Link2, Package, Sparkles } from "lucide-react"
import type { ReactNode } from "react"
import { agentBridgeCapability } from "../store/agentBridge"
import { useUi } from "../store/uiStore"
import { Tooltip } from "../ui/Tooltip"
import { toggleProject } from "./MenuBar"

/**
 * The rail at the editor's left edge: what the left column holds, one at a time, as a workstation's tool stripe. Sakura first, cherry
 * whether shown or not, then the Project navigator and the parts library. A click shows one there; on the one shown, it folds the column
 * away, the rail staying, so the canvas has the room.
 */
export function ActivityRail() {
  const bridge = agentBridgeCapability()
  const sakura = useUi((s) => s.copilotOpen)
  const project = useUi((s) => s.leftPanel === "project" && !s.copilotOpen)
  const parts = useUi((s) => s.leftPanel === "parts" && !s.copilotOpen)
  return (
    <nav aria-label="Left panels" className="flex w-10 shrink-0 flex-col items-center gap-1 border-r border-line bg-chrome py-1.5">
      <RailButton
        label={bridge ? "Agents" : "Sakura"}
        hint={bridge ? "Temporary link for an agent on the open project" : "Your AI copilot"}
        shortcut="⌃L"
        active={sakura}
        onClick={() => (bridge ? bridge.toggle() : useUi.getState().toggleCopilot())}
      >
        {bridge ? <Link2 size={16} className="text-ink-2" /> : <Sparkles size={16} className="text-brand" />}
      </RailButton>
      <RailButton label="Project" hint="Sheets, blocks, components and outputs" active={project} onClick={toggleProject}>
        <FolderTree size={16} />
      </RailButton>
      <RailButton label="Parts" hint="The parts library: search, drag onto the schematic" shortcut="P" active={parts} onClick={() => useUi.getState().togglePanel("parts")}>
        <Package size={16} />
      </RailButton>
    </nav>
  )
}

function RailButton({ label, hint, shortcut, active, onClick, children }: { label: string; hint: string; shortcut?: string; active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip label={active ? `Hide ${label}` : label} hint={hint} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        onClick={onClick}
        className={`relative flex h-8 w-8 items-center justify-center rounded-[var(--radius-ctl)] transition-colors ${active ? "bg-surface text-ink shadow-chip" : "text-ink-2 hover:bg-chrome-2 hover:text-ink"}`}
      >
        {active && <span aria-hidden className="absolute -left-[5px] top-1.5 h-5 w-[2px] rounded-full bg-ink" />}
        {children}
      </button>
    </Tooltip>
  )
}
