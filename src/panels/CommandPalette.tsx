import { Check, Search } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { uiApi, useUi } from "../store/uiStore"
import { Kbd } from "../ui/controls"
import { isTyping } from "../ui/keys"
import { availableCommands, commandContext, paletteSections, pushRecent, type Command } from "./commands"

/** The commands run last in this browser, most recent first: the list starts with them. */
const RECENT_KEY = "cherryblossom:editor:recent-commands"

function readRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]")
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []
  } catch {
    return []
  }
}

function writeRecent(ids: string[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(ids))
  } catch {
    // storage unavailable: the list forgets them
  }
}

const VIEW_NAMES = { schematic: "the schematic", pcb: "the PCB", "3d": "the 3D view" } as const

/**
 * The command palette: ⌘K (Ctrl+K) or Search in the top bar opens a search over everything the editor does (`commands.ts`): tools, layers,
 * what the board shows, the grid, copper actions, the project's settings, panels and views, each with its key. ↑ and ↓ move, Enter runs,
 * Escape closes. With nothing typed it lists the commands run last first.
 */
export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "k" || isTyping(e)) return
      e.preventDefault()
      uiApi().setPaletteOpen(!uiApi().paletteOpen)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  return open ? <Palette onClose={() => uiApi().setPaletteOpen(false)} /> : null
}

/** The query's characters lit in a label. */
function Lit({ text, positions }: { text: string; positions: number[] }) {
  if (!positions.length) return <>{text}</>
  const lit = new Set(positions)
  const parts: ReactNode[] = []
  let run = ""
  let on = false
  const flush = (key: number) => {
    if (run) parts.push(on ? <span key={key} className="font-[650] text-ink">{run}</span> : run)
    run = ""
  }
  for (let i = 0; i < text.length; i++) {
    if (lit.has(i) !== on) {
      flush(i)
      on = lit.has(i)
    }
    run += text[i]
  }
  flush(text.length)
  return <>{parts}</>
}

function Palette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  // What can be done is worked out as the palette opens, for what is selected and shown then.
  const [ctx] = useState(commandContext)
  const [recent] = useState(readRecent)
  const commands = useMemo(() => availableCommands(ctx), [ctx])
  const sections = useMemo(() => paletteSections(commands, query, recent), [commands, query, recent])
  const flat = useMemo(() => sections.flatMap((s) => s.items.map((i) => i.command)), [sections])
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => input.current?.focus(), [])
  useEffect(() => setActive(0), [query])
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" })
  }, [active])

  const run = (c: Command | undefined) => {
    if (!c) return
    writeRecent(pushRecent(readRecent(), c.id))
    onClose()
    c.run(commandContext())
  }
  const move = (by: number) => flat.length && setActive((a) => (by === Infinity ? flat.length - 1 : by === -Infinity ? 0 : (a + by + flat.length) % flat.length))

  let index = 0
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div role="dialog" aria-modal="true" aria-label="Search commands" className="flex max-h-[76vh] w-full max-w-[600px] animate-pop-in flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface shadow-dialog">
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line pl-4 pr-3">
          <Search size={16} className="shrink-0 text-ink-3" />
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-list"
            aria-autocomplete="list"
            aria-activedescendant={flat.length ? `command-${active}` : undefined}
            aria-label="Search commands"
            placeholder={`Search commands for ${VIEW_NAMES[ctx.view]}…`}
            spellCheck={false}
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              const k = e.key
              if (k === "ArrowDown" || k === "ArrowUp" || k === "PageDown" || k === "PageUp") {
                e.preventDefault()
                move(k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : k === "PageDown" ? 8 : -8)
              } else if ((k === "Home" || k === "End") && e.metaKey) {
                e.preventDefault()
                move(k === "End" ? Infinity : -Infinity)
              } else if (k === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault()
                run(flat[active])
              } else if (k === "Escape" || ((e.metaKey || e.ctrlKey) && k.toLowerCase() === "k")) {
                e.preventDefault()
                e.stopPropagation()
                onClose()
              } else if (k === "Tab") e.preventDefault()
            }}
            className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-3"
          />
          <Kbd>Esc</Kbd>
        </div>
        {/* A press in the list keeps the focus in the field, where the keys are read: the canvas's keys would act behind the palette otherwise. */}
        <div ref={list} id="command-list" role="listbox" aria-label="Commands" className="min-h-0 flex-1 overflow-y-auto p-1.5" onMouseDown={(e) => e.preventDefault()}>
          {flat.length === 0 && <p className="px-3 py-8 text-center text-[13px] text-ink-3">No command matches “{query.trim()}”</p>}
          {sections.map((s) => (
            <div key={s.title} role="group" aria-label={s.title}>
              <div className="px-2.5 pb-1 pt-2.5 text-[11px] font-[650] uppercase tracking-[0.04em] text-ink-3 first:pt-1.5">{s.title}</div>
              {s.items.map(({ command: c, positions }) => {
                const i = index++
                const on = i === active
                return (
                  <div
                    key={c.id}
                    id={`command-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={on}
                    onMouseMove={() => !on && setActive(i)}
                    onClick={() => run(c)}
                    className={`flex h-8 cursor-default items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] ${on ? "bg-chrome text-ink" : "text-ink-2"}`}
                  >
                    <span className="flex w-3.5 shrink-0 justify-center text-ink-2">{c.checked && <Check size={13} />}</span>
                    <span className="min-w-0 flex-1 truncate">
                      <Lit text={c.label} positions={positions} />
                    </span>
                    {c.shortcut && <Kbd>{c.shortcut}</Kbd>}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-4 border-t border-line px-4 py-2 text-[11.5px] text-ink-3">
          <span className="flex items-center gap-1.5">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> move
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>↵</Kbd> run
          </span>
          <span className="ml-auto">⌘K opens this anywhere</span>
        </div>
      </div>
    </div>
  )
}
