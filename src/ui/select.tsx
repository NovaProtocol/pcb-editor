import { Select as Base } from "@base-ui/react/select"
import { Check, ChevronDown } from "lucide-react"
import { useState, type KeyboardEvent } from "react"
import { DROPDOWN_ATTR } from "./keys"

/** One choice. */
export interface SelectOption {
  value: string
  label: string
  /** Shown, and not chosen (a fab whose profile has no stackup for this board). */
  disabled?: boolean
  /** Said on hover, as an `<option>`'s title. */
  title?: string
}

/** Choices under a heading, as an `<optgroup>`. */
export interface SelectGroup {
  label: string
  options: readonly SelectOption[]
}

const isGroup = (entry: SelectOption | SelectGroup): entry is SelectGroup => "options" in entry

/**
 * The editor's dropdown, in place of the browser's `<select>` (whose open list is the operating system's, square and blue,
 * and can't be styled): a field that opens a rounded list under it. Built on Base UI's Select, so the keyboard (arrows,
 * Home and End, typing to jump, Enter, Escape), screen readers and touch work as a native one's do.
 *
 * Its button and its list are marked `data-dropdown` (`ui/keys.ts`): while it has focus or its list is open, the canvases'
 * shortcuts leave the keys to it, and Escape closes the list alone, not the dialog or the tool behind it. The list is in a
 * portal at the end of the page, above the dialogs, so a scrolling panel or a dialog never clips it.
 */
export function Select({
  value,
  onValueChange,
  options,
  placeholder,
  disabled = false,
  fit = false,
  mono = false,
  className = "",
  title,
  name,
  id,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
}: {
  value: string
  /** The value the user chose: called on their choice only, and only for a value that isn't already the one shown. */
  onValueChange: (value: string) => void
  options: readonly (SelectOption | SelectGroup)[]
  /**
   * Shown, quieter, when `value` is none of the options: the Inspector's "Mixed", for a selection that disagrees. Without
   * one, such a value shows the first option, as a native select does.
   */
  placeholder?: string
  disabled?: boolean
  /** As wide as its longest option, as a native select is (a toolbar's), rather than the width of its row. */
  fit?: boolean
  mono?: boolean
  /** On the button. Utilities here win over its own look (`.dropdown` in index.css): `h-7`, `w-[96px]`, `bg-surface`. */
  className?: string
  title?: string
  /** Sends the value with the form it sits in, as a `<select>`'s name does. */
  name?: string
  id?: string
  "aria-label"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
}) {
  const [open, setOpen] = useState(false)
  const flat = options.flatMap((entry) => (isGroup(entry) ? entry.options : [entry]))
  const chosen = flat.find((o) => o.value === value) ?? (placeholder === undefined ? flat.find((o) => !o.disabled) : undefined)
  const current = chosen?.value ?? null
  const marker = open ? "open" : ""
  // Escape closes the list here, and goes no further: a dialog around it (one whose keys stop at its edge) would keep it from
  // the document, where Base UI listens, and the canvas would cancel a tool with it.
  const closeOnEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !open) return
    e.preventDefault()
    e.stopPropagation()
    setOpen(false)
  }
  const item = (o: SelectOption) => (
    <Base.Item
      key={o.value}
      value={o.value}
      data-value={o.value}
      disabled={o.disabled}
      title={o.title}
      className="flex min-h-7 cursor-default select-none items-center gap-2 rounded-[7px] py-1 pl-2.5 pr-2 outline-none data-[disabled]:text-ink-3 data-[highlighted]:bg-chrome-2"
    >
      <Base.ItemText className="min-w-0 flex-1 truncate">{o.label}</Base.ItemText>
      <Base.ItemIndicator className="flex shrink-0 text-ink">
        <Check size={14} />
      </Base.ItemIndicator>
    </Base.Item>
  )
  return (
    <Base.Root
      value={current}
      onValueChange={(v) => {
        if (typeof v === "string" && v !== current) onValueChange(v)
      }}
      open={open}
      onOpenChange={setOpen}
      disabled={disabled}
      name={name}
      id={id}
    >
      <Base.Trigger
        {...{ [DROPDOWN_ATTR]: marker }}
        data-value={current ?? ""}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        title={title}
        onKeyDown={closeOnEscape}
        className={`dropdown group ${fit ? "w-auto" : ""} ${mono ? "mono" : ""} ${className}`}
      >
        {/* With `fit`, every label sits in the one cell, unseen: the widest sets the width. */}
        <span className="grid min-w-0 flex-1">
          {/* Our own label, not Base UI's Value: that one reads "" as no value, and would show the placeholder for an option whose value is "" (None, Board's default). */}
          <span className={`col-start-1 row-start-1 truncate ${chosen ? "" : "text-ink-2"}`}>{chosen?.label ?? placeholder}</span>
          {fit &&
            [...flat.map((o) => o.label), ...(placeholder === undefined ? [] : [placeholder])].map((label, i) => (
              <span key={i} aria-hidden className="invisible col-start-1 row-start-1 h-0 overflow-hidden">
                {label}
              </span>
            ))}
        </span>
        <Base.Icon className="flex shrink-0 text-ink-3 transition-transform duration-150 group-data-[popup-open]:rotate-180 motion-reduce:transition-none">
          <ChevronDown size={14} />
        </Base.Icon>
      </Base.Trigger>
      <Base.Portal className="relative z-[60]">
        <Base.Positioner {...{ [DROPDOWN_ATTR]: marker }} sideOffset={4} align="start" alignItemWithTrigger={false} collisionPadding={8} className="outline-none">
          <Base.Popup
            onKeyDown={closeOnEscape}
            className={`w-max min-w-[var(--anchor-width)] max-w-[var(--available-width)] origin-[var(--transform-origin)] rounded-[10px] border border-line bg-surface p-1 text-[13px] text-ink shadow-menu outline-none transition-[transform,opacity] duration-[120ms] ease-out data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 motion-reduce:transition-none ${mono ? "mono" : ""}`}
          >
            <Base.List className="scroll-thin max-h-[min(22rem,var(--available-height))] overflow-y-auto outline-none">
              {options.map((entry) =>
                isGroup(entry) ? (
                  <Base.Group key={`group:${entry.label}`}>
                    <Base.GroupLabel className="cursor-default select-none px-2.5 pb-0.5 pt-1.5 text-[11px] font-[650] uppercase tracking-[0.06em] text-ink-3">{entry.label}</Base.GroupLabel>
                    {entry.options.map(item)}
                  </Base.Group>
                ) : (
                  item(entry)
                ),
              )}
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  )
}
