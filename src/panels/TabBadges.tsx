import type { DockTab } from "../store/dock"
import { useSim } from "../store/simStore"
import { useUi } from "../store/uiStore"
import { useCheckCounts } from "./ChecksPanel"

/**
 * What a tab of the right panel says of its panel from its strip, so a tab behind another still tells its news: Nets (on the PCB) the
 * connections left to route, Simulation a run going. Each reads only what it shows, from what the editor already works out (the checks'
 * counts): a tab costs nothing to keep open. Each is small, so the strip keeps room for every name.
 */
export function TabBadge({ tab }: { tab: DockTab }) {
  if (tab === "nets") return <UnroutedBadge />
  if (tab === "simulate") return <SimBadge />
  return null
}

function UnroutedBadge() {
  const pcb = useUi((s) => s.view === "pcb")
  const unrouted = useCheckCounts()?.unrouted
  if (!pcb || !unrouted) return null
  return (
    <span title={`${unrouted} ${unrouted === 1 ? "connection" : "connections"} left to route`} className="mono shrink-0 text-[10.5px] font-medium leading-none text-warn">
      {unrouted}
    </span>
  )
}

function SimBadge() {
  const status = useSim((s) => s.status)
  if (status === "idle") return null
  return <span title={status === "loading" ? "Starting the simulator" : "Simulating"} className="size-1.5 shrink-0 animate-pulse rounded-full bg-select" />
}
