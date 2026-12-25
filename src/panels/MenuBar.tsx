import { Check, ChevronLeft, ChevronRight, Menu as MenuIcon } from "lucide-react"
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { goHome } from "../App"
import { AGENT_UI, agentBridgeCapability } from "../store/agentBridge"
import { dockApi, hasTab, useDock } from "../store/dock"
import { projectStorage } from "../store/projectStore"
import { CHECKS_HEIGHT, OTHER_LAYERS, PARTS_WIDTH, PROJECT_WIDTH, TOOLS_WIDTH, type ExportFormat, type OtherLayers } from "../store/settings"
import { uiApi, type LayerVisibility, type ToolPanel, type View } from "../store/uiStore"
import { onMenuKeyDown } from "../ui/menuKeys"
import { buildCommands, commandContext, type Command, type CommandContext } from "./commands"
import { PANEL_INFO } from "./Dock"
import { FORMATS } from "./ExportDialog"

/**
 * The top bar's menus, as a workstation has them: File, Edit, View, Place, Design and Help. Each item is a command of the command palette
 * (`commands.ts`) wherever one exists, so a menu runs the code its key, its button or ⌘K runs, and shows that key. What doesn't apply now
 * (a PCB command on the schematic, Paste with nothing copied) is listed, greyed, so the menus keep their shape and the commands stay findable.
 * Made when a menu opens, from the state then.
 */

type Row =
  | { kind: "item"; label: string; shortcut?: string; checked?: boolean; radio?: boolean; disabled?: boolean; hint?: string; run: () => void }
  | { kind: "sep" }
  | { kind: "head"; label: string }

export const MENUS = ["File", "Edit", "View", "Place", "Design", "Help"] as const
export type MenuName = (typeof MENUS)[number]

/** What the menus need from the top bar: its share dialog, and whether tips and leaving for the projects make sense here. */
export interface MenuHost {
  onShare?: () => void
  onTips?: () => void
  /** Signed out on a project open to its link: no projects to go back to. */
  visitor: boolean
}

const SEP: Row = { kind: "sep" }
/** A row under a heading that already says what its label starts with: "Push" under Routing, not "Routing: Push". */
const underHeading =
  (heading: string) =>
  (r: Row): Row =>
    r.kind === "item" && r.label.startsWith(`${heading}: `) ? { ...r, label: r.label.slice(heading.length + 2) } : r
const head = (label: string): Row => ({ kind: "head", label })

const OTHER_LAYER_LABEL: Record<OtherLayers, string> = { show: "Other layers shown", dim: "Other layers dimmed", hide: "Other layers hidden" }

/** The board's own switches, as the toolbar's Layers menu has them. */
const SWITCHES: [keyof LayerVisibility, string][] = [
  ["ratsnest", "Ratsnest"],
  ["silk", "Silkscreen"],
  ["courtyard", "Courtyards"],
  ["labels", "Pin and net labels"],
]

/** The rows of one menu for this context. */
export function menuRows(menu: MenuName, ctx: CommandContext, host: MenuHost): Row[] {
  const all = buildCommands(ctx)
  const byId = new Map(all.map((c) => [c.id, c]))
  const ui = uiApi()
  const item = (c: Command, label = c.label): Row => ({ kind: "item", label, shortcut: c.shortcut, checked: c.checked, disabled: !!c.when && !c.when(ctx), run: () => c.run(ctx) })
  const cmd = (id: string, label?: string): Row[] => {
    const c = byId.get(id)
    return c ? [item(c, label)] : []
  }
  const radio = (rows: Row[]): Row[] => rows.map((r) => (r.kind === "item" ? { ...r, radio: true, checked: !!r.checked } : r))
  const group = (name: string, keep: (c: Command) => boolean = () => true) => all.filter((c) => c.group === name && !c.searchOnly && keep(c)).map((c) => item(c))
  const tidy = (rows: Row[]) => {
    // No separator first, last or twice; no heading over nothing.
    const out: Row[] = []
    for (const r of rows) {
      if (r.kind !== "item" && out[out.length - 1]?.kind === "head") out.pop()
      if (r.kind === "sep" && (!out.length || out[out.length - 1].kind === "sep")) continue
      out.push(r)
    }
    while (out.length && out[out.length - 1].kind !== "item") out.pop()
    return out
  }
  const pcb = ctx.view === "pcb"
  const sch = ctx.view === "schematic"

  if (menu === "File") {
    const exportTo = (f: ExportFormat, title: string): Row => ({
      kind: "item",
      label: `${title}…`,
      run: () => ui.openExport(f),
    })
    return tidy([
      head("Export"),
      ...FORMATS.map((f) => exportTo(f.id, f.title)),
      SEP,
      ...cmd("panel-history", "Version history"),
      ...(host.onShare ? [{ kind: "item" as const, label: "Share…", run: host.onShare }] : []),
      SEP,
      ...(host.visitor ? [] : [{ kind: "item" as const, label: "All projects", run: goHome }]),
    ])
  }

  if (menu === "Edit") {
    return tidy([
      ...cmd("undo"),
      ...cmd("redo"),
      SEP,
      // The schematic's own clipboard there (its keys are the same), the board's elsewhere: greyed in 3D, so the menu keeps its shape.
      ...(sch ? [...cmd("sch-copy"), ...cmd("sch-paste"), ...cmd("sch-duplicate")] : [...cmd("pcb-copy"), ...cmd("pcb-paste"), ...cmd("pcb-duplicate"), ...cmd("pcb-array")]),
      SEP,
      ...cmd("pcb-find"),
      { kind: "item", label: "Search commands…", shortcut: "⌘K", run: () => ui.setPaletteOpen(true) },
    ])
  }

  if (menu === "View") {
    const views: [View, string][] = [
      ["schematic", "Schematic"],
      ["pcb", "PCB"],
      ["3d", "3D view"],
    ]
    const dock = useDock.getState().layout
    const panel = (p: ToolPanel): Row => {
      const info = PANEL_INFO[p]
      const open = p === "checks" ? ui.checksOpen : p === "parts" ? ui.leftPanel === "parts" && !ui.copilotOpen : ui.rightOpen && hasTab(dock, p)
      // Layers and Copper are the PCB's: listed elsewhere, greyed, so the menu keeps its shape.
      const off = (p === "layers" || p === "copper") && !pcb
      return { kind: "item", label: info.title, shortcut: info.shortcut, checked: open && !off, disabled: off, ...(off && { hint: "On the PCB" }), run: () => ui.togglePanel(p) }
    }
    const right: ToolPanel[] = ["inspect", "layers", "nets", "rules", "copper", "board", "fab", "checks", "simulate", ...(projectStorage()?.history ? (["history"] as const) : [])]
    const bridge = agentBridgeCapability()
    return tidy([
      ...views.map(([v, label]): Row => ({ kind: "item", label, radio: true, checked: ctx.view === v, run: () => ui.setView(v) })),
      SEP,
      head("Panels"),
      // Sakura fills the left column; on the web host, Agents opens the top-bar popover instead.
      { kind: "item", label: bridge ? AGENT_UI.panel : "Sakura", shortcut: "⌃L", checked: bridge ? ui.agentsOpen : ui.copilotOpen, run: () => (bridge ? bridge.toggle() : ui.toggleCopilot()) },
      { kind: "item", label: "Project", checked: ui.leftPanel === "project" && !ui.copilotOpen, run: () => toggleProject() },
      panel("parts"),
      SEP,
      // The right panel as a whole, as the layout switch in the top bar has it (a narrow window puts that switch away), then its tabs.
      { kind: "item", label: "Right panel", checked: ui.rightOpen && !!dock, run: () => ui.setRightOpen(!(ui.rightOpen && dock)) },
      ...right.map(panel),
      SEP,
      ...(pcb
        ? [
            ...cmd("pcb-fit"),
            ...cmd("pcb-flip-view"),
            ...cmd("pcb-layer-next"),
            ...cmd("pcb-layer-previous"),
            SEP,
            ...radio(OTHER_LAYERS.flatMap((l) => cmd(`pcb-other-${l}`, OTHER_LAYER_LABEL[l]))),
            SEP,
            ...radio(group("Show").filter((r) => r.kind === "item" && /pours/i.test(r.label))),
            SEP,
            head("Show"),
            ...SWITCHES.map(([key, label]): Row => ({ kind: "item", label, checked: ui.layers[key], run: () => uiApi().toggleLayer(key) })),
            SEP,
          ]
        : []),
      head("Units"),
      { kind: "item", label: "Millimetres", radio: true, checked: ui.settings.units === "mm", run: () => ui.updateSettings({ units: "mm" }) },
      { kind: "item", label: "Mils", radio: true, checked: ui.settings.units === "mil", run: () => ui.updateSettings({ units: "mil" }) },
      SEP,
      { kind: "item", label: "Reset layout", hint: "Panels back as the editor first opens", run: () => resetLayout() },
    ])
  }

  if (menu === "Place") {
    if (!pcb && !sch) return [{ kind: "item", label: "Open the schematic or the PCB to place", disabled: true, run: () => {} }]
    const tools = group("Tools", (c) => c.id.startsWith(pcb ? "pcb-tool-" : "sch-tool-") && c.id !== `${pcb ? "pcb" : "sch"}-tool-select`)
    return tidy([...(sch ? cmd("panel-parts", "Part from the library…") : []), SEP, ...tools])
  }

  if (menu === "Design") {
    return tidy([
      ...(sch ? cmd("sch-tidy") : []),
      ...(pcb ? [...cmd("pcb-autoroute"), ...cmd("pcb-repack"), SEP, head("Routing"), ...radio(group("Routing")).map(underHeading("Routing")), SEP, head("Copper"), ...group("Copper")] : []),
      SEP,
      { kind: "item", label: "Rule checks", checked: ui.checksOpen, run: () => ui.togglePanel("checks") },
      SEP,
      head("Project settings"),
      ...group("Settings"),
    ])
  }

  // Help
  return tidy([
    ...cmd("dialog-shortcuts"),
    { kind: "item", label: "Search commands…", shortcut: "⌘K", run: () => ui.setPaletteOpen(true) },
    ...(host.onTips ? [{ kind: "item" as const, label: "Show tips", run: host.onTips }] : []),
  ])
}

/** The Project panel shown, or put away: in front of Sakura when Sakura has the left column. */
export function toggleProject() {
  const ui = uiApi()
  if (ui.copilotOpen) {
    ui.setCopilotOpen(false)
    ui.setLeftPanel("project")
  } else ui.setLeftPanel(ui.leftPanel === "project" ? null : "project")
}

/** Every panel back where the editor first puts it: each view's right panel, the Project panel (behind Sakura if it is open), the checks drawer closed. */
export function resetLayout() {
  const ui = uiApi()
  dockApi().resetLayouts()
  ui.setRightOpen(true)
  ui.setLeftPanel("project")
  ui.setChecksOpen(false)
  ui.updateSettings({ toolsWidth: TOOLS_WIDTH.initial, projectWidth: PROJECT_WIDTH.initial, partsWidth: PARTS_WIDTH.initial, checksHeight: CHECKS_HEIGHT.initial })
}

const ROW = "flex h-7 w-full items-center gap-2 rounded-[6px] pl-1.5 pr-2 text-left text-[12.5px] outline-none"

/** What is open: one menu, the list of them (`menus`, while they are folded into one button), or nothing. */
type Open = MenuName | "menus" | null

const TITLE = "flex h-7 items-center rounded-[6px] text-[12.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-select/40"
const lit = (on: boolean) => (on ? "bg-chrome-2 text-ink" : "text-ink-2 hover:bg-chrome-2 hover:text-ink")

/**
 * The menus' titles across the top bar, or (`folded`, where they don't fit) one button listing them, where each opens in the list's place
 * with a way back to it, as a phone's menus do.
 */
export function MenuBar({ host, folded = false }: { host: MenuHost; folded?: boolean }) {
  const [open, setOpen] = useState<Open>(null)
  const bar = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const titles = useRef<Partial<Record<MenuName, HTMLButtonElement | null>>>({})
  const fold = useRef<HTMLButtonElement>(null)
  // Opened from the keyboard (or a menu opened from the folded list): its first item takes the focus.
  const focusFirst = useRef(false)

  // Nothing stays open across a fold: it would hang from a title that is gone.
  useEffect(() => setOpen(null), [folded])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!bar.current?.contains(e.target as Node)) setOpen(null)
    }
    const onBlur = () => setOpen(null)
    window.addEventListener("pointerdown", onDown)
    window.addEventListener("blur", onBlur)
    window.addEventListener("resize", onBlur)
    return () => {
      window.removeEventListener("pointerdown", onDown)
      window.removeEventListener("blur", onBlur)
      window.removeEventListener("resize", onBlur)
    }
  }, [open])

  const focusFirstItem = () => menu.current?.querySelector<HTMLElement>("[role^='menuitem']:not([aria-disabled='true']):not([data-back])")?.focus()
  useEffect(() => {
    if (!open || !focusFirst.current) return
    focusFirst.current = false
    focusFirstItem()
  }, [open])

  const show = (to: Open, keyboard: boolean) => {
    // Already open (ArrowDown on its title): nothing to render again, so the focus goes in now.
    if (to && to === open) {
      if (keyboard) focusFirstItem()
      return
    }
    focusFirst.current = keyboard
    setOpen(to)
  }

  const step = (from: MenuName, by: number, keyboard: boolean) => {
    const to = MENUS[(MENUS.indexOf(from) + by + MENUS.length) % MENUS.length]
    show(to, keyboard)
    if (!keyboard) return
    titles.current[to]?.focus()
  }

  const onTitleKey = (name: Open, e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault()
      show(name, true)
    } else if (name !== "menus" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault()
      const to = MENUS[(MENUS.indexOf(name!) + (e.key === "ArrowRight" ? 1 : -1) + MENUS.length) % MENUS.length]
      titles.current[to]?.focus()
      if (open) setOpen(to)
    } else if (e.key === "Escape" && open) {
      e.preventDefault()
      setOpen(null)
    }
  }

  const close = (refocus: boolean) => {
    const was = open
    setOpen(null)
    if (refocus && was) (folded ? fold.current : was !== "menus" ? titles.current[was] : null)?.focus()
  }

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!open) return
    if (folded) {
      // Folded: → opens the menu focused in the list, ← goes back to the list.
      if (e.key === "ArrowLeft" && open !== "menus") {
        e.preventDefault()
        show("menus", true)
        return
      }
      if (e.key === "ArrowRight" && open === "menus") {
        e.preventDefault()
        ;(document.activeElement as HTMLElement | null)?.click()
        return
      }
    } else if (open !== "menus" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault()
      step(open, e.key === "ArrowRight" ? 1 : -1, true)
      return
    }
    onMenuKeyDown(e, menu.current, () => close(e.key === "Escape"))
  }

  const rows = open && open !== "menus" ? menuRows(open, commandContext(), host) : []

  const dropdown = (label: string, body: ReactNode) => (
    <div
      ref={menu}
      role="menu"
      aria-label={label}
      onKeyDown={onMenuKey}
      className="scroll-thin absolute left-0 top-[calc(100%+6px)] z-50 max-h-[calc(100vh-72px)] w-max min-w-[232px] max-w-[min(340px,calc(100vw-16px))] origin-top-left animate-pop-in overflow-y-auto rounded-[10px] border border-line bg-surface p-1 shadow-menu"
    >
      {body}
    </div>
  )

  const items = rows.map((r, i) =>
    r.kind === "sep" ? (
      <div key={i} role="separator" className="mx-1.5 my-1 h-px bg-line" />
    ) : r.kind === "head" ? (
      <div key={i} role="presentation" className="px-2 pb-0.5 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-3">
        {r.label}
      </div>
    ) : (
      <button
        key={i}
        type="button"
        role={r.checked === undefined ? "menuitem" : r.radio ? "menuitemradio" : "menuitemcheckbox"}
        aria-checked={r.checked === undefined ? undefined : r.checked}
        aria-disabled={r.disabled || undefined}
        aria-keyshortcuts={r.shortcut ? keyshortcuts(r.shortcut) : undefined}
        title={r.hint}
        tabIndex={-1}
        onClick={() => {
          if (r.disabled) return
          close(false)
          r.run()
        }}
        className={`${ROW} ${r.disabled ? "cursor-default text-ink-3" : "text-ink hover:bg-chrome focus-visible:bg-chrome"}`}
      >
        <span className="flex w-4 shrink-0 justify-center text-ink-2">
          {r.checked && (r.radio ? <span className="h-1.5 w-1.5 rounded-full bg-current" /> : <Check size={13} />)}
        </span>
        <span className="min-w-0 flex-1 truncate">{r.label}</span>
        {r.shortcut && (
          <span aria-hidden className="mono shrink-0 pl-6 text-[11px] text-ink-3">
            {r.shortcut}
          </span>
        )}
      </button>
    ),
  )

  if (folded)
    return (
      <div ref={bar} role="menubar" aria-label="Menus" className="relative flex shrink-0 items-center">
        <button
          ref={fold}
          type="button"
          role="menuitem"
          aria-label="Menu"
          aria-haspopup="menu"
          aria-expanded={!!open}
          onClick={() => show(open ? null : "menus", false)}
          onKeyDown={(e) => onTitleKey("menus", e)}
          className={`${TITLE} w-7 justify-center ${lit(!!open)}`}
        >
          <MenuIcon size={16} />
        </button>
        {open === "menus" &&
          dropdown(
            "Menus",
            MENUS.map((name) => (
              <button key={name} type="button" role="menuitem" aria-haspopup="menu" tabIndex={-1} onClick={() => show(name, true)} className={`${ROW} pl-2.5 text-ink hover:bg-chrome focus-visible:bg-chrome`}>
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <ChevronRight size={14} className="shrink-0 text-ink-3" />
              </button>
            )),
          )}
        {open && open !== "menus" &&
          dropdown(
            open,
            <>
              <button type="button" role="menuitem" data-back tabIndex={-1} onClick={() => show("menus", true)} className={`${ROW} font-[600] text-ink hover:bg-chrome focus-visible:bg-chrome`}>
                <span className="flex w-4 shrink-0 justify-center text-ink-2">
                  <ChevronLeft size={14} />
                </span>
                <span className="min-w-0 flex-1 truncate">{open}</span>
              </button>
              <div role="separator" className="mx-1.5 my-1 h-px bg-line" />
              {items}
            </>,
          )}
      </div>
    )

  return (
    <div ref={bar} role="menubar" aria-label="Menus" className="flex shrink-0 items-center">
      {MENUS.map((name) => (
        <div key={name} className="relative">
          <button
            ref={(el) => void (titles.current[name] = el)}
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open === name}
            onClick={() => show(open === name ? null : name, false)}
            onPointerEnter={() => open && open !== name && setOpen(name)}
            onKeyDown={(e) => onTitleKey(name, e)}
            className={`${TITLE} px-2 ${lit(open === name)}`}
          >
            {name}
          </button>
          {open === name && dropdown(name, items)}
        </div>
      ))}
    </div>
  )
}

/** A key as the Shortcuts dialog writes it (⇧⌘Z, ⌃L), as `aria-keyshortcuts` says it. */
function keyshortcuts(key: string): string {
  const mods: [string, string][] = [
    ["⌘", "Meta+"],
    ["⇧", "Shift+"],
    ["⌃", "Control+"],
    ["⌥", "Alt+"],
  ]
  let out = ""
  let rest = key
  for (;;) {
    const m = mods.find(([sym]) => rest.startsWith(sym))
    if (!m) break
    out += m[1]
    rest = rest.slice(m[0].length)
  }
  return out + rest
}
