import { ChevronDown, ChevronUp, CircleDot, Cpu, Search, Waypoints, X, type LucideIcon } from "lucide-react"
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { getConnectivity, getLiveAnalysis } from "../../store/analysis"
import { projectApi, useProjectStore } from "../../store/projectStore"
import { uiApi, useUi } from "../../store/uiStore"
import type { Box } from "../../lib/geometry"
import { AT_RIGHT, canvasInsets } from "../../ui/canvasInset"
import { IconButton, Kbd } from "../../ui/controls"
import { isTyping } from "../../ui/keys"
import { findIndex, findOnBoard, findTarget, type FindEntry, type FindKind, type FindMatch } from "./boardFind"

// Find on the board (#430): ⌘F on the PCB opens a box over the canvas's top right that finds parts by designator or value, nets by name and
// pads as REF.PAD or REF.PIN (`boardFind.ts`). Enter goes to the match (zoomed to, and selected; a net lit whole), Enter again or ⌘G and ↓ to
// the next, ⇧Enter, ⇧⌘G and ↑ to the one before. Escape closes it and leaves what it selected. The schematic has no find of its own yet.

/** The row a match shows in the list, at most this many at once around the one at hand: a search for "R" on a big board matches thousands. */
const ROWS = 80

const KINDS: Record<FindKind, { icon: LucideIcon; name: string }> = {
  part: { icon: Cpu, name: "Part" },
  net: { icon: Waypoints, name: "Net" },
  pad: { icon: CircleDot, name: "Pad" },
}

const count = (n: number) => n.toLocaleString("en")

/** The find box's own element, which holds its keys. */
const FIND_ATTR = "data-board-find"
const inFind = (target: EventTarget | null) => target instanceof Element && target.closest(`[${FIND_ATTR}]`) !== null

/** ⌘F (Ctrl+F) opens the find box over the PCB, or takes the focus back to it; leaving the PCB closes it. */
export const BoardFind = memo(function BoardFind() {
  const open = useUi((s) => s.findOpen)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f") return
      // A field elsewhere keeps the browser's own find.
      if (isTyping(e) && !inFind(e.target)) return
      e.preventDefault()
      if (!uiApi().findOpen) uiApi().setFindOpen(true)
      else document.querySelector<HTMLInputElement>(`[${FIND_ATTR}] input`)?.select()
    }
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("keydown", onKey)
      uiApi().setFindOpen(false)
    }
  }, [])
  return open ? <FindBox onClose={() => uiApi().setFindOpen(false)} /> : null
})

/** The query's characters lit in a text. */
function Lit({ text, at }: { text: string; at: number[] }) {
  if (!at.length) return <>{text}</>
  const from = at[0]
  const to = at[at.length - 1] + 1
  return (
    <>
      {text.slice(0, from)}
      <span className="font-[650] text-ink">{text.slice(from, to)}</span>
      {text.slice(to)}
    </>
  )
}

/**
 * The box to fit so that a match is framed in the canvas to the left of the find box rather than under it: as large as the room left of the box
 * lets it be, in the middle of that room. The whole canvas when that room is narrow (Sakura and the right panel both open), or not known. Seen from
 * below (`flipped`), the board's x grows to the left on screen, so the room left of the box is at the board's larger x.
 */
export function besideFind(box: Box, find: HTMLElement | null, flipped = uiApi().boardFlipped): Box {
  const canvas = find?.offsetParent
  if (!find || !(canvas instanceof HTMLElement)) return box
  // The room the view fits into, as the viewport works it out (`fit`): between Sakura's panel and the right panel.
  const { left, right } = canvasInsets(canvas)
  const w = canvas.clientWidth - left - right
  const h = canvas.clientHeight
  const free = find.getBoundingClientRect().left - canvas.getBoundingClientRect().left - left - 12
  if (w <= 0 || h <= 0 || free < w / 2) return box
  const s = Math.min(free / Math.max(box.maxX - box.minX, 1e-3), h / Math.max(box.maxY - box.minY, 1e-3))
  const cx = (box.minX + box.maxX) / 2
  const cy = (box.minY + box.maxY) / 2
  const y = { minY: cy - h / 2 / s, maxY: cy + h / 2 / s }
  if (flipped) {
    const maxX = cx + free / 2 / s
    return { minX: maxX - w / s, maxX, ...y }
  }
  const minX = cx - free / 2 / s
  return { minX, maxX: minX + w / s, ...y }
}

/** Go to a match: zoom to it on the board as it is now, select it, and light a net's copper whole. False when an edit has taken it away since. */
function jumpTo(entry: FindEntry, find: HTMLElement | null): boolean {
  const p = projectApi().project
  if (!p) return false
  const target = findTarget(p, getLiveAnalysis(p), entry)
  const ui = uiApi()
  if (!target) {
    ui.showNotice(`${entry.label} is no longer on the board`)
    return false
  }
  const box = besideFind(target.box, find)
  // Focus first: it clears the selection when it changes the view.
  ui.focus("pcb", (box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, box, true)
  ui.setHighlightNet(target.net)
  ui.select(target.select)
  return true
}

function FindBox({ onClose }: { onClose: () => void }) {
  // The board a drag began on while one is under way: the list is not made again for each frame of it.
  const project = useProjectStore((s) => s.transientBase ?? s.project)!
  const [query, setQuery] = useState("")
  /** The match at hand, and whether the board has gone to it: Enter goes to it first, and to the next after. */
  const [active, setActive] = useState(0)
  const [shown, setShown] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const index = useMemo(() => findIndex(project, getConnectivity(project), getLiveAnalysis(project).items), [project])
  const matches = useMemo(() => findOnBoard(index, query), [index, query])
  const at = Math.min(active, Math.max(0, matches.length - 1))

  useEffect(() => input.current?.focus(), [])
  // The list alone scrolls to the match at hand: `scrollIntoView` would scroll the canvas's clipped boxes round the box too.
  useEffect(() => {
    const box = list.current
    const row = box?.querySelector<HTMLElement>(`[data-index="${at}"]`)
    if (!box || !row) return
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight
  }, [at, matches])

  const go = (i: number) => {
    const m = matches[i]
    if (!m) return
    setActive(i)
    setShown(true)
    jumpTo(m.entry, root.current)
  }
  const n = matches.length
  const next = () => n && go(shown ? (at + 1) % n : at)
  const prev = () => n && go((at - 1 + n) % n)
  const keys = useRef({ next, prev })
  keys.current = { next, prev }

  // ⌘G and ⇧⌘G go to the next and the previous match while the box is open, wherever the focus is on the board, before the board's own ⌘G (group).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "g" || (isTyping(e) && !inFind(e.target))) return
      e.preventDefault()
      e.stopPropagation()
      if (e.shiftKey) keys.current.prev()
      else keys.current.next()
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [])

  const search = (q: string) => {
    setQuery(q)
    setActive(0)
    setShown(false)
  }

  // The rows drawn: the first ones, or a window that ends at the match at hand once it is past them.
  const from = at < ROWS ? 0 : at - ROWS + 1
  const rows = matches.slice(from, from + ROWS)
  const status = !query.trim() ? null : n ? `${count(at + 1)} of ${count(n)}` : "No match"

  return (
    <div
      ref={root}
      {...{ [FIND_ATTR]: "" }}
      role="search"
      aria-label="Find on the board"
      className={`absolute ${AT_RIGHT} top-14 z-30 flex w-[360px] max-w-[calc(100%_-_24px)] animate-pop-in flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface shadow-dialog`}
      // The board's pointer handlers stay off the box: a press in it neither picks nor pans what is under it.
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="flex h-10 shrink-0 items-center gap-1.5 pl-3 pr-1">
        <Search size={14} className="shrink-0 text-ink-3" />
        <input
          ref={input}
          role="combobox"
          aria-expanded={n > 0}
          aria-controls="board-find-list"
          aria-autocomplete="list"
          aria-activedescendant={n ? `board-find-${at}` : undefined}
          aria-label="Find a part, net or pad"
          placeholder="Find a part, net or pad…"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            const k = e.key
            if (k === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (e.shiftKey) prev()
              else next()
            } else if (k === "ArrowDown" || k === "ArrowUp") {
              e.preventDefault()
              if (k === "ArrowDown") next()
              else prev()
            } else if (k === "Escape") {
              e.preventDefault()
              e.stopPropagation()
              onClose()
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-3"
        />
        {status && (
          <span role="status" className="shrink-0 px-1 text-[11.5px] tabular-nums text-ink-3">
            {status}
          </span>
        )}
        <IconButton label="Previous match" shortcut="⇧⌘G" className="h-7 w-7" disabled={!n} onClick={prev}>
          <ChevronUp size={15} />
        </IconButton>
        <IconButton label="Next match" shortcut="⌘G" className="h-7 w-7" disabled={!n} onClick={next}>
          <ChevronDown size={15} />
        </IconButton>
        <IconButton label="Close" shortcut="Esc" className="h-7 w-7" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
      {query.trim() ? (
        n > 0 && (
          // A press in the list keeps the focus in the field, where the keys are read.
          <div ref={list} id="board-find-list" role="listbox" aria-label="Matches" className="max-h-[min(46vh,340px)] overflow-y-auto border-t border-line p-1" onMouseDown={(e) => e.preventDefault()}>
            {rows.map((m, k) => (
              <Row key={`${m.entry.kind}:${m.entry.id}`} m={m} index={from + k} on={from + k === at && shown} current={from + k === at} onPick={go} />
            ))}
            {from + rows.length < n && <p className="px-2.5 py-1.5 text-[11.5px] text-ink-3">{count(n - from - rows.length)} more: type more to narrow them down</p>}
          </div>
        )
      ) : (
        <p className="border-t border-line px-3 py-2 text-[11.5px] text-ink-3">
          Designators, values, nets and pads: <span className="mono">U1</span>, <span className="mono">10k</span>, <span className="mono">GND</span>, <span className="mono">U1.3</span>
        </p>
      )}
      {n > 0 && (
        <div className="flex shrink-0 items-center gap-3 border-t border-line px-3 py-1.5 text-[11px] text-ink-3">
          <Hint keys={["↵"]}>go</Hint>
          <Hint keys={["↑", "↓"]}>previous, next</Hint>
          <Hint keys={["Esc"]}>close</Hint>
        </div>
      )}
    </div>
  )
}

function Hint({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1">
      {keys.map((k) => (
        <Kbd key={k}>{k}</Kbd>
      ))}
      {children}
    </span>
  )
}

/** A match in the list: what it is, its name, and what else it has (a value, a pin and net, a pad count). */
function Row({ m, index, on, current, onPick }: { m: FindMatch; index: number; on: boolean; current: boolean; onPick: (i: number) => void }) {
  const { icon: Icon, name } = KINDS[m.entry.kind]
  return (
    <div
      id={`board-find-${index}`}
      data-index={index}
      role="option"
      aria-selected={current}
      onClick={() => onPick(index)}
      className={`flex h-8 cursor-default items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] ${current ? "bg-chrome text-ink" : "text-ink-2 hover:bg-chrome/60"}`}
    >
      <Icon size={13} className={`shrink-0 ${on ? "text-brand" : "text-ink-3"}`} aria-label={name} />
      <span className="mono min-w-0 shrink truncate">
        <Lit text={m.entry.label} at={m.lit} />
      </span>
      <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">
        <Lit text={m.entry.detail} at={m.litDetail} />
      </span>
      <span className="shrink-0 text-[11px] text-ink-3">{name}</span>
    </div>
  )
}
