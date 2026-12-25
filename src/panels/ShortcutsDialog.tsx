import { X } from "lucide-react"
import { useEffect, useRef } from "react"
import { DIMENSION_TOOL_KEY } from "../editor/pcb/boardObjectEditing"
import { DRAW_TOOL_KEYS } from "../editor/pcb/shapeEditing"
import { TEXT_TOOL_KEY } from "../editor/pcb/textEditing"
import { KEEPOUT_TOOL_KEY, PLACEMENT_TOOL_KEY, ZONE_TOOL_KEY } from "../editor/pcb/zoneEditing"
import { isTyping } from "../ui/keys"
import { AGENT_UI, agentBridgeCapability } from "../store/agentBridge"
import { useUi, useWorkstation } from "../store/uiStore"
import { IconButton, Kbd } from "../ui/controls"
import { toolShortcut } from "./toolPanels"

type Row = { does: string; keys: string[] }
type Section = { title: string; rows: Row[] }

const key = (k: string | undefined) => (k ? [k] : [])

/** The Properties row, which the classic layout names Inspect (`sectionsFor`). */
const INSPECT_ROW = "Show or hide Properties"

/**
 * Every key, as the key handlers read them (`pages/EditorSession.tsx`, `SchematicEditor.tsx`,
 * `PcbEditor.tsx`, `CommandPalette.tsx`); the tool panels' and the PCB tools' come from the constants those handlers use.
 * The website's `/docs/shortcuts` lists the same, and a key changed here is a row to change there.
 */
const SECTIONS: Section[] = [
  {
    title: "Everywhere",
    rows: [
      { does: "Search commands", keys: ["⌘K"] },
      { does: INSPECT_ROW, keys: key(toolShortcut("inspect")) },
      { does: "Show or hide Parts", keys: key(toolShortcut("parts")) },
      { does: "Open or close Sakura", keys: ["⌃L"] },
      { does: "Menu of sheets", keys: ["⌘B"] },
      { does: "Undo", keys: ["⌘Z"] },
      { does: "Redo", keys: ["⇧⌘Z"] },
      { does: "Delete", keys: ["Del"] },
      { does: "Cancel", keys: ["Esc"] },
      { does: "Group, ungroup", keys: ["⌘G", "⇧⌘G"] },
      { does: "Pan (hold and drag)", keys: ["Space"] },
      { does: "Keyboard shortcuts", keys: ["?"] },
    ],
  },
  {
    title: "Schematic",
    rows: [
      { does: "Select", keys: ["V"] },
      { does: "Wire", keys: ["W"] },
      { does: "Label, next kind", keys: ["L", "Tab"] },
      { does: "Block", keys: ["B"] },
      { does: "Bus, bus entry", keys: ["U", "/"] },
      { does: "Text", keys: ["⇧T"] },
      { does: "Line", keys: ["⇧P"] },
      { does: "Rectangle", keys: ["⇧R"] },
      { does: "Rotate, the other way", keys: ["R", "⇧R"] },
      { does: "Mirror", keys: ["X", "Y"] },
      { does: "Copy, paste", keys: ["⌘C", "⌘V"] },
      { does: "Duplicate", keys: ["⌘D"] },
      { does: "Select all", keys: ["⌘A"] },
      { does: "Tidy", keys: ["T"] },
      { does: "Fit the page", keys: ["F"] },
      { does: "Sheet above", keys: ["⌥↑"] },
    ],
  },
  {
    title: "PCB",
    rows: [
      { does: "Select", keys: ["S"] },
      { does: "Route", keys: ["W"] },
      { does: "Via", keys: ["V"] },
      { does: "Next layer, previous", keys: ["L", "⇧L"] },
      { does: "Layer down, up", keys: ["PgDn", "PgUp"] },
      { does: "Other layers", keys: ["⇧S"] },
      { does: "Rotate, the other way", keys: ["R", "⇧R"] },
      { does: "Flip side, or fit the board", keys: ["F"] },
      { does: "Copy, paste", keys: ["⌘C", "⌘V"] },
      { does: "Duplicate", keys: ["⌘D"] },
      { does: "View from the bottom, or the top", keys: ["⇧F"] },
      { does: "Find a part, net or pad", keys: ["⌘F"] },
      { does: "Find: next match, previous", keys: ["⌘G", "⇧⌘G"] },
      { does: "Copper zone", keys: [ZONE_TOOL_KEY] },
      { does: "Keepout", keys: [KEEPOUT_TOOL_KEY] },
      { does: "Placement area", keys: [PLACEMENT_TOOL_KEY] },
      { does: "Slot", keys: ["O"] },
      { does: "Dimension", keys: [DIMENSION_TOOL_KEY] },
      { does: "Text", keys: [TEXT_TOOL_KEY] },
      { does: "Line, arc", keys: [DRAW_TOOL_KEYS.line, DRAW_TOOL_KEYS.arc] },
      { does: "Circle, rectangle", keys: [DRAW_TOOL_KEYS.circle, DRAW_TOOL_KEYS.rect] },
      { does: "Polygon", keys: [DRAW_TOOL_KEYS.polygon] },
    ],
  },
  {
    title: "While routing",
    rows: [
      { does: "Via, on to the next layer", keys: ["V"] },
      { does: "Next preferred width", keys: ["W"] },
      { does: "Arc", keys: ["A"] },
      { does: "Flip the bend", keys: ["/"] },
      { does: "Undo the last corner", keys: ["⌫"] },
      { does: "Done", keys: ["Esc"] },
    ],
  },
]

function ShortcutSection({ section }: { section: Section }) {
  return (
    <section aria-label={section.title}>
      <h3 className="mb-1.5 text-[11.5px] font-[650] uppercase tracking-[0.04em] text-ink-3">{section.title}</h3>
      <dl>
        {section.rows.map((row) => (
          <div key={row.does} className="flex h-7 items-center justify-between gap-3">
            <dt className="truncate text-[12.5px] text-ink-2">{row.does}</dt>
            <dd className="flex shrink-0 items-center gap-1">
              {row.keys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** The keys, with the classic layout's name for Properties (Inspect) where that layout is shown. */
const sectionsFor = (workstation: boolean, bridge: boolean) =>
  SECTIONS.map((s) => ({
    ...s,
    rows: s.rows.map((r) => {
      if (r.does === INSPECT_ROW && !workstation) return { ...r, does: "Show or hide Inspect" }
      if (bridge && r.does === "Open or close Sakura") return { ...r, does: AGENT_UI.shortcut }
      return r
    }),
  }))

/** Every keyboard shortcut, from the Settings menu or `?`: the keys shared by both canvases, the schematic's and the PCB's. */
export function ShortcutsDialog() {
  const open = useUi((s) => s.shortcutsOpen)
  const workstation = useWorkstation()
  const close = () => useUi.getState().setShortcutsOpen(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "?") {
        e.preventDefault()
        e.stopPropagation()
        close()
      } else if (!isTyping(e)) {
        // The canvases' keys listen on the window: none is for this dialog, and a tool picked
        // behind it, or a Delete, would be a surprise once it closes.
        e.stopPropagation()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [open])
  if (!open) return null
  const [everywhere, schematic, pcb, routing] = sectionsFor(workstation, !!agentBridgeCapability())
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-[8vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        className="w-full max-w-[880px] animate-pop-in rounded-[var(--radius-panel)] border border-line bg-surface shadow-dialog outline-none"
      >
        <div className="flex items-center justify-between border-b border-line py-2.5 pl-5 pr-2.5">
          <div className="flex items-baseline gap-3">
            <h2 id="shortcuts-title" className="text-[14px] font-[650] text-ink">
              Keyboard shortcuts
            </h2>
            <span className="text-[12px] text-ink-3">⌘ is Ctrl on Windows and Linux</span>
          </div>
          <IconButton label="Close" shortcut="Esc" onClick={close}>
            <X size={15} />
          </IconButton>
        </div>
        <div className="grid gap-x-8 gap-y-5 px-5 py-4 md:grid-cols-3">
          <ShortcutSection section={everywhere} />
          <ShortcutSection section={schematic} />
          <div className="flex flex-col gap-5">
            <ShortcutSection section={pcb} />
            <ShortcutSection section={routing} />
          </div>
        </div>
      </div>
    </div>
  )
}
