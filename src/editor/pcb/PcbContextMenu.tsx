import { revealComponent } from "../schematic/sheetActions"
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Ban,
  Check,
  ChevronRight,
  CircleDot,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  Fence,
  FlipHorizontal2,
  Grid2x2Plus,
  Grid3x3,
  Hexagon,
  Highlighter,
  Layers,
  LayoutGrid,
  Maximize,
  PaintBucket,
  Palette,
  PanelRight,
  Pencil,
  RotateCw,
  Scissors,
  Search,
  Spline,
  Stamp,
  Trash2,
  Waypoints,
} from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { selectedChannel } from "../../model/channelLayout"
import { partEditorEntry } from "../../panels/partMenu"
import type { PcbAnalysis } from "../../model/pcb"
import { copperLayers, layerLabel } from "../../model/stack"
import type { CopperLayer, Project } from "../../model/types"
import type { FenceAlong } from "../../model/viaFence"
import { takesCutout } from "../../model/zoneCutouts"
import { updateZone } from "../../model/zoneOps"
import { isWholeBoardPour } from "../../model/zones"
import { NET_COLORS, netColorName, netColorSource, netLooks, setNetColor, setNetRatsnest } from "../../model/netColors"
import { groundNetName, pourNetOnLayer } from "../../panels/copperActions"
import { deleteZoneHoles, startZoneCutout, zoneWords } from "../../panels/cutoutActions"
import { fenceAlongSelection, removeFence, selectFence } from "../../panels/fenceActions"
import { openFenceDialog } from "../../store/fenceUi"
import { projectApi } from "../../store/projectStore"
import type { PourLook } from "../../store/settings"
import { isWorkstation, uiApi, useUi } from "../../store/uiStore"
import { canvasInsets } from "../../ui/canvasInset"
import { useDismiss } from "../../ui/controls"
import { onMenuKeyDown } from "../../ui/menuKeys"
import { copperColor } from "../theme"
import { netCopper } from "./hitIndex"
import { copyBoardSelection, duplicateBoardSelection, hasBoardClip, layOutOtherChannels, openArrayDialog } from "./boardClipboard"
import {
  ALIGN_CHOICES,
  alignSelected,
  deleteSelected,
  DISTRIBUTE_CHOICES,
  distributeSelected,
  flipBoardView,
  flipSelected,
  gridChoices,
  gridLabel,
  PCB_GRIDS_MIL,
  pcbGrid,
  rotateSelected,
  sameGrid,
  selectedParts,
  setPcbGrid,
} from "./pcbActions"
import { KEEPOUT_TOOL_KEY, ZONE_TOOL_KEY } from "./zoneEditing"
import { MeanderIcon } from "../../panels/TuneOptions"
import { tuneNetNow } from "./tuneTool"

// The PCB canvas's right-click menu: what can be done with what is under the pointer, each row doing what its key or toolbar button does.

/** A row of the menu: an action, a flyout of more rows, a line between groups, or a heading over a group. */
export type MenuEntry =
  | { kind: "item"; label: string; icon?: ReactNode; shortcut?: string; danger?: boolean; checked?: boolean; disabled?: boolean; run: () => void }
  | { kind: "sub"; label: string; icon?: ReactNode; detail?: string; items: MenuEntry[] }
  | { kind: "separator" }
  | { kind: "header"; label: string }

/** What a right click was on: the board itself, parts, a track or a via, a zone, or anything else the Inspector shows. */
export type MenuTarget =
  | { kind: "board" }
  /** `netId` is the net of the pad clicked, when the click was on a pad. */
  | { kind: "parts"; clicked: string; netId?: string | null }
  /** `id` is the track's or the via's own. */
  | { kind: "copper"; what: "track" | "via"; netId: string | null; id?: string }
  | { kind: "zone"; id: string }
  /** A hole cut in a zone (#428): its zone and ring. */
  | { kind: "zoneHole"; zone: string; ring: number }
  | { kind: "other"; id: string }

/** What the menu needs of the PCB view it is open on. */
export interface MenuEnv {
  project: Project
  pcb: PcbAnalysis
  /** The copper layer drawn on now. */
  layer: CopperLayer
  viewer: boolean
  netName: (id: string | null) => string | null
  fit: () => void
  note: (text: string) => void
  inspect: () => void
  /** ⌘V where the menu was opened. */
  paste?: () => void
}

const ICON = 13
const item = (label: string, icon: ReactNode, run: () => void, more: Partial<Extract<MenuEntry, { kind: "item" }>> = {}): MenuEntry => ({ kind: "item", label, icon, run, ...more })
const separator: MenuEntry = { kind: "separator" }
const say = (text: string) => text && uiApi().showNotice(text, "info")
const fenceItem = (label: string, along: FenceAlong) => item(label, <Fence size={ICON} />, () => openFenceDialog(along))

/** The copper layers, the one drawn on checked: a pick makes it the active layer. */
function layerItems(project: Project, active: CopperLayer): MenuEntry[] {
  return copperLayers(project.board).map((l) =>
    item(layerLabel(project.board, l), <span className="block size-2 rounded-full" style={{ background: copperColor(l) }} />, () => uiApi().setActiveLayer(l), { checked: l === active }),
  )
}

const POUR_LOOKS: { value: PourLook; label: string }[] = [
  { value: "filled", label: "Filled" },
  { value: "outline", label: "Outline" },
  { value: "hidden", label: "Off" },
]

function pourItems(): MenuEntry[] {
  const look = uiApi().settings.pours
  return POUR_LOOKS.map((c) => item(c.label, null, () => uiApi().updateSettings({ pours: c.value }), { checked: look === c.value }))
}

/** The snap grids, the one in use checked: those of the user's unit first, the others under a line. */
export function gridItems(): MenuEntry[] {
  const { units, pcbGrid } = uiApi().settings
  const choices = gridChoices(units)
  const split = choices.findIndex((g, i) => i > 0 && PCB_GRIDS_MIL.includes(g) !== PCB_GRIDS_MIL.includes(choices[0]))
  return choices.flatMap((g, i) => [...(i === split ? [separator] : []), item(gridLabel(g), null, () => setPcbGrid(g), { checked: sameGrid(g, pcbGrid) })])
}

/** Copy, duplicate and repeat what is selected (`boardClipboard.ts`); a viewer can only copy. */
function copyItems(viewer: boolean): MenuEntry[] {
  return [
    item("Copy", <Copy size={ICON} />, () => void copyBoardSelection(), { shortcut: "⌘C" }),
    ...(viewer
      ? []
      : [
          item("Duplicate", <CopyPlus size={ICON} />, () => void duplicateBoardSelection(pcbGrid()), { shortcut: "⌘D" }),
          item("Array…", <Grid2x2Plus size={ICON} />, () => void openArrayDialog()),
        ]),
  ]
}

function arrangeItems(count: number): MenuEntry[] {
  if (count < 2) return []
  return [
    { kind: "sub", label: "Align", icon: <LayoutGrid size={ICON} />, items: ALIGN_CHOICES.map((a) => item(a.label, null, () => alignSelected(a.edge))) },
    ...(count >= 3 ? [{ kind: "sub" as const, label: "Distribute", icon: <Waypoints size={ICON} />, items: DISTRIBUTE_CHOICES.map((d) => item(d.label, null, () => distributeSelected(d.axis))) }] : []),
  ]
}

/**
 * What can be done with a net from the board (#434): its colour, which its copper and ratsnest are drawn in (a flyout of the colours, its own
 * checked), and its ratsnest shown or hidden. Nothing for a viewer, who cannot change the project.
 */
function netLookItems(project: Project, name: string | null, viewer: boolean): MenuEntry[] {
  if (!name || viewer) return []
  const source = netColorSource(project.rules, name)
  const own = source?.from === "net" ? source.color : null
  const setColor = (hex: string | null) => projectApi().commit((p) => ({ ...p, rules: setNetColor(p.rules, name, hex), updatedAt: Date.now() }))
  const dot = (hex: string) => <span className="block size-2 rounded-full" style={{ background: hex }} />
  const shown = netLooks(project.rules).ratsnestShown(name)
  const byClass = !shown && !project.rules.hiddenRatsnest?.includes(name)
  return [
    {
      kind: "sub",
      label: "Net colour",
      icon: <Palette size={ICON} />,
      detail: source ? netColorName(source.color) : undefined,
      items: [
        item(source?.from === "class" ? `Its class's (${source.className})` : "None", source?.from === "class" ? dot(source.color) : null, () => setColor(null), { checked: !own }),
        separator,
        ...NET_COLORS.map((c) => item(c.name, dot(c.hex), () => setColor(c.hex), { checked: own === c.hex })),
        ...(own && !NET_COLORS.some((c) => c.hex === own) ? [item(own.toUpperCase(), dot(own), () => undefined, { checked: true })] : []),
      ],
    },
    item(
      shown ? "Hide ratsnest for this net" : byClass ? "Ratsnest hidden with its class" : "Show ratsnest for this net",
      shown ? <EyeOff size={ICON} /> : <Eye size={ICON} />,
      () => projectApi().commit((p) => ({ ...p, rules: setNetRatsnest(p.rules, name, !shown), updatedAt: Date.now() })),
      { disabled: byClass },
    ),
  ]
}

/** The rows of the menu for what was right-clicked. */
export function menuEntries(target: MenuTarget, env: MenuEnv): MenuEntry[] {
  const { project, viewer } = env
  const inspect = item(isWorkstation() ? "Properties" : "Inspect", <PanelRight size={ICON} />, env.inspect)
  const remove = (label = "Delete") =>
    item(
      label,
      <Trash2 size={ICON} />,
      () => {
        const res = deleteSelected({ parts: target.kind === "parts" })
        if (res.note) env.note(res.note)
      },
      { danger: true, ...(target.kind !== "parts" && { shortcut: "Del" }) },
    )

  if (target.kind === "board") {
    const ground = groundNetName(project)
    const layer = env.layer
    const pour = project.zones.find((z) => isWholeBoardPour(z) && !z.keepout && z.layer === layer)
    return [
      ...(viewer
        ? []
        : [
            item("Draw copper zone", <Hexagon size={ICON} />, () => uiApi().setPcbTool("zone"), { shortcut: ZONE_TOOL_KEY }),
            item("Draw keepout", <Ban size={ICON} />, () => uiApi().setPcbTool("keepout"), { shortcut: KEEPOUT_TOOL_KEY }),
            ...(ground && !project.zones.some((z) => isWholeBoardPour(z) && z.net === ground && z.layer === layer) ? [item(`Pour ${ground} on ${layerLabel(project.board, layer)}`, <PaintBucket size={ICON} />, () => say(pourNetOnLayer(ground, layer)))] : []),
            ...(pour ? [item(`Add cutout to ${zoneWords(project, pour).replace(/^the /, "")}`, <Scissors size={ICON} />, () => startZoneCutout(pour.id))] : []),
            item("Place via", <CircleDot size={ICON} />, () => uiApi().setPcbTool("via"), { shortcut: "V" }),
            ...(hasBoardClip() && env.paste ? [item("Paste", <ClipboardPaste size={ICON} />, env.paste, { shortcut: "⌘V" })] : []),
            ...(project.zones.some((z) => !z.keepout && z.net) ? [fenceItem("Via fence along board edge…", { kind: "edge" })] : []),
            ...(selectedParts().length >= 2 ? [separator, ...arrangeItems(selectedParts().length)] : []),
            separator,
          ]),
      { kind: "sub", label: "Active layer", icon: <Layers size={ICON} />, detail: layerLabel(project.board, layer), items: layerItems(project, env.layer) },
      { kind: "sub", label: "Pours", icon: <PaintBucket size={ICON} />, items: pourItems() },
      { kind: "sub", label: "Grid", icon: <Grid3x3 size={ICON} />, detail: gridLabel(uiApi().settings.pcbGrid), items: gridItems() },
      separator,
      item("Fit board", <Maximize size={ICON} />, env.fit, { shortcut: "F" }),
      item(uiApi().boardFlipped ? "View from the top" : "View from the bottom", <FlipHorizontal2 size={ICON} />, () => flipBoardView(), { shortcut: "⇧F" }),
      item("Search commands", <Search size={ICON} />, () => uiApi().setPaletteOpen(true), { shortcut: "⌘K" }),
    ]
  }

  if (target.kind === "parts") {
    const count = selectedParts().length
    const c = project.components.find((x) => x.id === target.clicked)
    const showInSchematic = () => c && revealComponent(c)
    // A right click on a pad: its net, as a right click on a track offers it.
    const padNet = target.netId ?? null
    const padNetName = env.netName(padNet)
    const lit = !!padNet && useUi.getState().highlightNet === padNet
    const padNetItems: MenuEntry[] = padNet && padNetName
      ? [
          separator,
          { kind: "header", label: `Net · ${padNetName}` },
          item(lit ? "Clear highlight" : "Highlight net", <Highlighter size={ICON} />, () => uiApi().setHighlightNet(lit ? null : padNet)),
          ...netLookItems(project, padNetName, viewer),
        ]
      : []
    return [
      { kind: "header", label: count > 1 ? `${count} parts` : (c?.ref ?? "Part") },
      ...(viewer
        ? []
        : [
            item("Rotate", <RotateCw size={ICON} />, () => {
              const said = rotateSelected()
              if (said) env.note(said)
            }, { shortcut: "R" }),
            item("Flip side", <FlipHorizontal2 size={ICON} />, () => void flipSelected(), { shortcut: "F" }),
            ...arrangeItems(count),
            separator,
          ]),
      ...copyItems(viewer),
      ...(!viewer && selectedChannel(project, uiApi().selection)
        ? [item("Copy layout to other channels", <Stamp size={ICON} />, () => void layOutOtherChannels(pcbGrid()))]
        : []),
      separator,
      inspect,
      ...(c ? [item("Show in schematic", <Spline size={ICON} />, showInSchematic)] : []),
      // Its project part's editor: on its pins when Checks says its pinout is unverified (issue #230).
      ...(c && count <= 1 ? partEditorEntry(project, c.partId, (label, run) => item(label, <Pencil size={ICON} />, run), viewer) : []),
      ...padNetItems,
      ...(viewer ? [] : [separator, remove(count > 1 ? `Delete ${count} parts` : "Delete part")]),
    ]
  }

  if (target.kind === "copper") {
    const name = env.netName(target.netId)
    const net = target.netId
    const lit = !!net && useUi.getState().highlightNet === net
    const fence = target.what === "via" ? project.vias.find((v) => v.id === target.id)?.fence : undefined
    const along = target.what === "track" ? (fenceAlongSelection(project, uiApi().selection) ?? (target.id ? { kind: "traces" as const, ids: [target.id] } : null)) : null
    const fenceRows: MenuEntry[] = viewer
      ? []
      : fence
        ? [separator, item("Select via fence", <Fence size={ICON} />, () => selectFence(fence)), item("Remove via fence", <Trash2 size={ICON} />, () => say(removeFence(fence)), { danger: true })]
        : along
          ? [separator, fenceItem("Add via fence…", along)]
          : []
    return [
      { kind: "header", label: `${target.what === "track" ? "Track" : "Via"}${name ? ` · ${name}` : ""}` },
      ...(net
        ? [
            item(lit ? "Clear highlight" : "Highlight net", <Highlighter size={ICON} />, () => uiApi().setHighlightNet(lit ? null : net)),
            item("Select whole net", <Waypoints size={ICON} />, () => {
              const copper = netCopper(project, env.pcb, net)
              if (copper) uiApi().select([...copper.traces.map((t) => `t:${t.id}`), ...copper.vias.map((v) => `v:${v.id}`)])
            }),
            // #433: the net's meanders to its class's length target (or the tune tool's), and the tune tool to go on with.
            ...(name && !viewer && target.what === "track"
              ? [
                  item("Tune length", <MeanderIcon size={ICON} />, () => {
                    tuneNetNow(name)
                    uiApi().setPcbTool("tune")
                  }),
                ]
              : []),
            ...netLookItems(project, name, viewer),
          ]
        : []),
      ...copyItems(viewer),
      inspect,
      ...fenceRows,
      ...(viewer ? [] : [separator, remove()]),
    ]
  }

  if (target.kind === "zoneHole") {
    const z = project.zones.find((x) => x.id === target.zone)
    return [
      { kind: "header", label: `Cutout${z ? ` · ${z.keepout ? "keepout" : z.net || "zone"}` : ""}` },
      inspect,
      ...(viewer || !z
        ? []
        : [
            ...(z.keepout ? [] : [fenceItem("Add via fence around it…", { kind: "hole", zone: target.zone, ring: target.ring })]),
            item("Add another cutout", <Scissors size={ICON} />, () => startZoneCutout(target.zone)),
            separator,
            item("Delete cutout", <Trash2 size={ICON} />, () => say(deleteZoneHoles([{ zone: target.zone, ring: target.ring }])), { danger: true, shortcut: "Del" }),
          ]),
    ]
  }

  if (target.kind === "zone") {
    const z = project.zones.find((x) => x.id === target.id)
    const priority = z?.priority ?? 0
    const setPriority = (to: number) => projectApi().commit((p) => updateZone(p, target.id, { priority: to > 0 ? to : undefined }))
    const copper = !!z && !z.keepout && !z.placement
    return [
      { kind: "header", label: z?.keepout ? "Keepout" : z?.placement ? "Placement area" : `Zone${z?.net ? ` · ${z.net}` : ""}` },
      ...(z?.outline ? copyItems(viewer) : []),
      inspect,
      ...(copper && z?.net ? netLookItems(project, z.net, viewer) : []),
      ...(copper && !viewer
        ? [
            item("Raise priority", <ArrowUpToLine size={ICON} />, () => setPriority(priority + 1), { shortcut: String(priority + 1) }),
            item("Lower priority", <ArrowDownToLine size={ICON} />, () => setPriority(priority - 1), { disabled: priority <= 0, ...(priority > 0 && { shortcut: String(priority - 1) }) }),
          ]
        : []),
      ...(z && takesCutout(z) && !viewer ? [item("Add cutout", <Scissors size={ICON} />, () => startZoneCutout(z.id))] : []),
      ...(viewer ? [] : [separator, remove()]),
    ]
  }

  // A piece of the board's outline: a fence can follow it.
  const edge = target.id.startsWith("o:") && !viewer ? fenceAlongSelection(project, uiApi().selection) : null
  // Texts, drawings and dimensions copy as copper does; anything else (a pad, a piece of the outline) does not.
  const copyable = /^[xgm]:/.test(target.id)
  return [...(copyable ? copyItems(viewer) : []), inspect, ...(edge ? [fenceItem("Add via fence along edge…", edge)] : []), ...(viewer ? [] : [separator, remove()])]
}

/**
 * The menu a right click opens at the pointer (`at`, in the canvas's pixels), in the canvas's dark chrome as the double-click list (`PickMenu`)
 * is. A row with more opens beside it on hover or →. Escape, a press elsewhere, a scroll or a zoom closes it; a press on the board elsewhere does
 * nothing else, as a click outside a menu doesn't.
 */
export function PcbContextMenu({ at, entries, onClose }: { at: { x: number; y: number }; entries: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [sub, setSub] = useState<number | null>(null)

  // Beside the point, turned to the other side of it where the view's edge would cut it.
  useLayoutEffect(() => {
    const el = ref.current
    const box = el?.offsetParent
    if (!el || !box) return
    const inset = canvasInsets(box)
    const w = el.offsetWidth
    const h = el.offsetHeight
    const left = at.x + 2 + w > box.clientWidth - inset.right - 8 ? at.x - 2 - w : at.x + 2
    const top = at.y + 2 + h > box.clientHeight - 8 ? Math.max(8, at.y - 2 - h) : at.y + 2
    el.style.left = `${Math.max(inset.left + 8, left)}px`
    el.style.top = `${Math.max(8, top)}px`
  }, [at])

  useEffect(() => {
    if (ref.current) rowsOf(ref.current)[0]?.focus()
    const board = ref.current?.closest("[data-pick-board]")
    const away = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return
      onClose()
      if (board?.contains(e.target as Node) && e.button === 0) e.stopPropagation()
    }
    const close = () => onClose()
    // A scroll or a zoom of the view moves the board from under the menu; one over a long flyout scrolls the flyout.
    const wheel = (e: WheelEvent) => !ref.current?.contains(e.target as Node) && onClose()
    document.addEventListener("pointerdown", away, true)
    window.addEventListener("wheel", wheel, { capture: true, passive: true })
    window.addEventListener("resize", close)
    window.addEventListener("blur", close)
    return () => {
      document.removeEventListener("pointerdown", away, true)
      window.removeEventListener("wheel", wheel, { capture: true })
      window.removeEventListener("resize", close)
      window.removeEventListener("blur", close)
    }
  }, [onClose])

  const run = (f: () => void) => {
    onClose()
    f()
  }

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Actions here"
      className="pointer-events-auto absolute z-30 min-w-[216px] max-w-[320px] animate-pop-in rounded-[9px] border border-white/10 bg-[#1f1d25]/95 p-1 text-[12px] shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
      style={{ left: at.x + 2, top: at.y + 2 }}
      // The pointer over the menu is not over the board: what is under it is neither lit nor picked.
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      // The menu keeps its keys: the board's shortcuts (R, Delete...) would act on the selection behind it.
      onKeyDown={(e) => {
        e.stopPropagation()
        if (ref.current) moveInMenu(e, ref.current, onClose, () => setSub(null))
      }}
    >
      <Rows entries={entries} run={run} sub={sub} setSub={setSub} />
    </div>
  )
}

/** The rows of a menu itself, not of a flyout open inside it, that can be picked. */
const rowsOf = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>("[role^=menuitem]:not([aria-disabled=true])")].filter((el) => el.parentElement?.closest("[role=menu]") === menu)

/** ↑ and ↓ (Home, End) move between a menu's rows, closing a flyout open beside them; Escape and Tab close it. */
function moveInMenu(e: ReactKeyboardEvent<HTMLElement>, menu: HTMLElement, close: () => void, leaveFlyout?: () => void) {
  const items = rowsOf(menu)
  const at = items.indexOf(document.activeElement as HTMLElement)
  const to = e.key === "ArrowDown" ? (at + 1) % items.length : e.key === "ArrowUp" ? (at - 1 + items.length) % items.length : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null
  if (to !== null) {
    e.preventDefault()
    leaveFlyout?.()
    items[to]?.focus()
  } else if (e.key === "Escape" || e.key === "Tab") {
    e.preventDefault()
    close()
  }
}

const ROW = "flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-left outline-none focus:bg-white/10"
const ROW_INK = "text-white/85 focus:text-white"

function Rows({ entries, run, sub, setSub }: { entries: MenuEntry[]; run: (f: () => void) => void; sub: number | null; setSub: (i: number | null) => void }) {
  return (
    <>
      {entries.map((e, i) => {
        if (e.kind === "separator") return <div key={i} role="separator" className="mx-1 my-1 h-px bg-white/10" />
        if (e.kind === "header") return <div key={i} className="mono truncate px-2 pb-1 pt-1 text-[11px] font-medium text-white/45">{e.label}</div>
        if (e.kind === "sub") return <SubRow key={i} entry={e} index={i} open={sub === i} run={run} setSub={setSub} />
        return (
          <button
            key={i}
            type="button"
            role={e.checked === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={e.checked}
            aria-disabled={e.disabled || undefined}
            className={`${ROW} ${e.disabled ? "cursor-default opacity-40" : ""} ${e.danger ? "text-[#ff9b9b] focus:text-[#ffb8b8]" : ROW_INK}`}
            onMouseEnter={(ev) => {
              setSub(null)
              ev.currentTarget.focus()
            }}
            onClick={() => !e.disabled && run(e.run)}
          >
            <span className={`flex w-4 shrink-0 justify-center ${e.danger ? "" : "text-white/55"}`}>{e.checked ? <Check size={ICON} /> : e.icon}</span>
            <span className="min-w-0 flex-1 truncate">{e.label}</span>
            {e.shortcut && <span className="mono shrink-0 pl-3 text-[11px] text-white/40">{e.shortcut}</span>}
          </button>
        )
      })}
    </>
  )
}

/** A row that opens more rows beside it: on hover, a click or →; ← or Escape takes the focus back to it. */
function SubRow({ entry, index, open, run, setSub }: { entry: Extract<MenuEntry, { kind: "sub" }>; index: number; open: boolean; run: (f: () => void) => void; setSub: (i: number | null) => void }) {
  const row = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [focusFirst, setFocusFirst] = useState(false)

  // Beside the row, on its left where the canvas has no room on its right, and up where it would run off the bottom.
  useLayoutEffect(() => {
    const el = panel.current
    const host = el?.closest("[data-pick-board]")
    if (!el || !host || !row.current) return
    const bounds = host.getBoundingClientRect()
    const inset = canvasInsets(host)
    const r = row.current.getBoundingClientRect()
    el.style.left = r.right + 4 + el.offsetWidth > bounds.right - inset.right - 8 ? `${-el.offsetWidth - 4}px` : "calc(100% + 4px)"
    const over = r.top - 4 + el.offsetHeight - (bounds.bottom - 8)
    el.style.top = `${-4 - Math.max(0, over)}px`
    if (focusFirst) {
      el.querySelector<HTMLElement>("[role^=menuitem]:not([aria-disabled=true])")?.focus()
      setFocusFirst(false)
    }
  }, [open, focusFirst])

  const openKeyed = () => {
    setSub(index)
    setFocusFirst(true)
  }

  return (
    <div className="relative">
      <button
        ref={row}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        data-sub={index}
        className={`${ROW} ${open ? "bg-white/10 text-white" : ROW_INK}`}
        onMouseEnter={(ev) => {
          setSub(index)
          ev.currentTarget.focus()
        }}
        onClick={openKeyed}
        onKeyDown={(ev) => {
          if (ev.key === "ArrowRight" || ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault()
            ev.stopPropagation()
            openKeyed()
          }
        }}
      >
        <span className="flex w-4 shrink-0 justify-center text-white/55">{entry.icon}</span>
        <span className="min-w-0 flex-1 truncate">{entry.label}</span>
        {entry.detail && <span className="mono shrink-0 truncate pl-2 text-[11px] text-white/40">{entry.detail}</span>}
        <ChevronRight size={12} className="shrink-0 text-white/40" />
      </button>
      {open && (
        <div
          ref={panel}
          role="menu"
          aria-label={entry.label}
          className="absolute z-10 max-h-[60vh] min-w-[168px] overflow-y-auto rounded-[9px] border border-white/10 bg-[#1f1d25] p-1 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
          style={{ left: "calc(100% + 4px)", top: -4 }}
          onKeyDown={(ev: ReactKeyboardEvent<HTMLDivElement>) => {
            ev.stopPropagation()
            const back = () => {
              setSub(null)
              row.current?.focus()
            }
            if (ev.key === "ArrowLeft") {
              ev.preventDefault()
              return back()
            }
            if (panel.current) moveInMenu(ev, panel.current, back)
          }}
        >
          <Rows entries={entry.items} run={run} sub={null} setSub={() => {}} />
        </div>
      )}
    </div>
  )
}

/**
 * The status bar's "Grid 0.25 mm", a button: a click opens the snap grids to pick from, as the right-click menu's Grid and the command palette
 * offer them. With `classicLayer`, the classic layout's floating status: "grid 0.25 mm, top layer", the grid the button.
 */
export function PcbGridStatus({ className = "", classicLayer }: { className?: string; classicLayer?: string }) {
  const grid = useUi((s) => s.settings.pcbGrid)
  const units = useUi((s) => s.settings.units)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useDismiss(ref, open, () => setOpen(false))
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>("[aria-checked=true]")?.focus()
  }, [open])
  const choices = gridChoices(units)
  return (
    <span ref={ref} className="pointer-events-auto relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Snap grid"
        onClick={() => setOpen(!open)}
        className={`${classicLayer === undefined ? className : "-mx-1 rounded-[5px] px-1 transition-colors hover:bg-chrome-2 hover:text-ink"} ${open ? "bg-chrome-2 text-ink" : ""}`}
      >
        {classicLayer === undefined ? (
          <>
            Grid <span className="mono">{gridLabel(grid)}</span>
          </>
        ) : (
          `grid ${gridLabel(grid)}`
        )}
      </button>
      {classicLayer !== undefined && `, ${classicLayer} layer`}
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label="Snap grid"
          className={`absolute right-0 w-[148px] ${classicLayer === undefined ? "bottom-[calc(100%+6px)] z-50" : "bottom-[calc(100%+10px)]"} origin-bottom-right animate-pop-in rounded-[10px] border border-line bg-surface p-1 font-sans shadow-menu`}
          onKeyDown={(e) => onMenuKeyDown(e, menu.current, () => setOpen(false))}
        >
          <div className="px-2.5 pb-1 pt-1 text-[11px] font-medium uppercase tracking-wide text-ink-3">Snap grid</div>
          {choices.map((g, i) => (
            <div key={g}>
              {i > 0 && PCB_GRIDS_MIL.includes(g) !== PCB_GRIDS_MIL.includes(choices[i - 1]) && <div role="separator" className="mx-1 my-1 h-px bg-line" />}
              <button
                type="button"
                role="menuitemradio"
                aria-checked={sameGrid(g, grid)}
                onClick={() => {
                  setPcbGrid(g)
                  setOpen(false)
                }}
                className="flex h-7 w-full items-center gap-2 rounded-[7px] px-2.5 text-left text-[12.5px] text-ink outline-none hover:bg-chrome focus:bg-chrome"
              >
                <span className="flex w-3.5 justify-center text-ink-2">{sameGrid(g, grid) && <Check size={13} />}</span>
                {gridLabel(g)}
              </button>
            </div>
          ))}
        </div>
      )}
    </span>
  )
}
