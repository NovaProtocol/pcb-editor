import { useProjectStore } from "../store/projectStore"
import { ReadOnly } from "../ui/form"
import { LayerViewOptions } from "./CanvasToolbar"
import { SettingsPage } from "./ProjectInspector"

/**
 * The Layers tab of the right panel, on the PCB: first what the toolbar's Layers menu (the eye) holds, kept open beside the board as a
 * workstation keeps its layers, the copper layers there also choosing the one worked on (L and ⇧L step through them); under it the copper
 * layers themselves, their stackup and the impedance calculator.
 */
export function LayersPanel() {
  const project = useProjectStore((s) => s.project)
  const viewer = useProjectStore((s) => s.role === "viewer")
  if (!project) return null
  return (
    <aside aria-label="Layers" className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="p-1.5">
          <LayerViewOptions pick />
        </div>
        <div className="border-t border-line">
          {/* A viewer reads the stackup and changes none of it; what is shown is theirs to choose. */}
          <ReadOnly.Provider value={viewer}>
            <SettingsPage page="layers" project={project} />
          </ReadOnly.Provider>
        </div>
      </div>
    </aside>
  )
}
