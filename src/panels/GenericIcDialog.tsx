import { Cpu, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react"
import { SymbolPreview } from "../editor/schematic/SymbolView"
import { registerProjectFootprints } from "../model/footprints"
import {
  addGenericIcToProject,
  DEFAULT_GENERIC_IC_NAME,
  defaultGenericIcInput,
  findGenericIcPackage,
  genericIcCatalog,
  genericIcPreview,
  MAX_GENERIC_IC_PINS,
  type GenericIcInput,
} from "../model/genericIc"
import { projectApi, useProjectStore } from "../store/projectStore"
import { uiApi } from "../store/uiStore"
import { Button, Field, IconButton, Segmented } from "../ui/controls"
import { dropdownOpen } from "../ui/keys"
import { Select } from "../ui/select"

// The Generic IC builder: pick a common package or type any editor-valid footprint, name the pins
// (or keep 1..N), and add a box symbol part placed on the sheet without opening the part editor.

type Mode = "catalog" | "custom"

export function GenericIcDialog({ onClose }: { onClose: () => void }) {
  const project = useProjectStore((s) => s.project)
  const viewer = useProjectStore((s) => s.role === "viewer")
  const initial = useMemo(() => defaultGenericIcInput(), [])
  const catalog = useMemo(() => genericIcCatalog(), [])
  const selectOptions = useMemo(
    () => catalog.map((g) => ({ label: g.label, options: g.packages.map((p) => ({ value: p.footprint, label: p.label })) })),
    [catalog],
  )
  const [mode, setMode] = useState<Mode>("catalog")
  const [name, setName] = useState(DEFAULT_GENERIC_IC_NAME)
  const [value, setValue] = useState("")
  const [mpn, setMpn] = useState("")
  const [pinNames, setPinNames] = useState("")
  const [catalogFootprint, setCatalogFootprint] = useState(initial.footprint)
  const [customFootprint, setCustomFootprint] = useState("")
  const [customPinCount, setCustomPinCount] = useState(String(initial.pinCount))
  const [refused, setRefused] = useState<string[] | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)

  const selected = useMemo(() => findGenericIcPackage(catalogFootprint) ?? catalog[0]?.packages[0], [catalogFootprint, catalog])
  const input: GenericIcInput = useMemo(() => {
    if (mode === "catalog" && selected) {
      return {
        name,
        value,
        mpn,
        pinNames,
        footprint: selected.footprint,
        pinCount: selected.pinCount,
        ...(selected.padAlias && { padAlias: selected.padAlias }),
        packageLabel: selected.label,
        family: selected.family,
        keywords: selected.keywords,
      }
    }
    return {
      name,
      value,
      mpn,
      pinNames,
      footprint: customFootprint,
      pinCount: Number(customPinCount),
      packageLabel: customFootprint.trim() || "custom footprint",
    }
  }, [mode, selected, name, value, mpn, pinNames, customFootprint, customPinCount])

  const preview = useMemo(() => {
    if (project) registerProjectFootprints(project)
    return genericIcPreview(input)
  }, [input, project])
  const problems = refused ?? preview.problems
  const canAdd = preview.ok && !!project && !viewer && !refused

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    nameInput.current?.focus()
    return () => {
      if (previous && previous !== document.body && previous.isConnected) previous.focus()
    }
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || dropdownOpen()) return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [onClose])

  const touch = (fn: () => void) => {
    fn()
    setRefused(null)
  }

  const trapTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (e.key !== "Tab" || dropdownOpen()) return
    const root = box.current
    if (!root) return
    const items = [...root.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')].filter(
      (el) => el.tabIndex >= 0 && !el.hasAttribute("hidden") && !el.closest('[aria-hidden="true"]'),
    )
    if (!items.length) {
      e.preventDefault()
      root.focus()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement as HTMLElement | null
    if (e.shiftKey) {
      if (active === first || !root.contains(active)) {
        e.preventDefault()
        last.focus()
      }
    } else if (active === last || !root.contains(active)) {
      e.preventDefault()
      first.focus()
    }
  }

  const add = () => {
    const live = projectApi().project
    if (!live || !canAdd) return
    const results: ReturnType<typeof addGenericIcToProject>[] = []
    projectApi().commit((p) => {
      const result = addGenericIcToProject(p, input)
      results.push(result)
      return result.ok ? result.project : p
    })
    const outcome = results[0]
    if (!outcome) {
      setRefused(["The project could not be changed right now. Try again when it is ready."])
      return
    }
    if (!outcome.ok) {
      setRefused(outcome.problems)
      return
    }
    if (projectApi().project === live) {
      setRefused(["The project could not be changed right now. Try again when it is ready."])
      return
    }
    const added = outcome
    onClose()
    const ui = uiApi()
    ui.setView("schematic")
    ui.select([`c:${added.component.id}`])
    ui.focus("schematic", added.component.sch.x, added.component.sch.y)
    ui.showNotice(`Added ${added.spec.name} as ${added.component.ref}.`, "info")
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby="generic-ic-title"
        tabIndex={-1}
        onKeyDown={trapTab}
        className="flex max-h-[calc(100vh-2rem)] w-full max-w-[720px] animate-pop-in flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface shadow-dialog outline-none"
      >
        <header className="flex items-center gap-3 border-b border-line px-5 py-4">
          <Cpu size={18} className="shrink-0 text-ink-3" />
          <div className="min-w-0 flex-1">
            <h2 id="generic-ic-title" className="text-[15px] font-semibold">
              Generic IC
            </h2>
            <p className="mt-0.5 text-[12px] text-ink-3">Builds a saved project part from a generated box symbol with numbered pins.</p>
          </div>
          <IconButton label="Close" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </header>

        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Name">
              <input
                ref={nameInput}
                className="field h-8 w-full px-2"
                aria-label="Generic IC name"
                value={name}
                onChange={(e) => touch(() => setName(e.target.value))}
              />
            </Field>
            <div>
              <span className="mb-1 block text-[12px] text-ink-2">Source</span>
              <Segmented<Mode>
                size="md"
                value={mode}
                onChange={(m) => touch(() => setMode(m))}
                options={[
                  { value: "catalog", label: "Common package" },
                  { value: "custom", label: "Custom footprint" },
                ]}
              />
            </div>
            <Field label="Value (optional)">
              <input
                className="field h-8 w-full px-2"
                aria-label="Value"
                placeholder="e.g. NE555"
                value={value}
                onChange={(e) => touch(() => setValue(e.target.value))}
              />
            </Field>
            <Field label="MPN (optional)">
              <input
                className="field h-8 w-full px-2"
                aria-label="MPN"
                placeholder="e.g. NE555P"
                value={mpn}
                onChange={(e) => touch(() => setMpn(e.target.value))}
              />
            </Field>
          </div>

          <div className="mt-4 rounded-[10px] border border-line bg-chrome p-3">
            {mode === "catalog" ? (
              <Field label="Package / footprint">
                <Select
                  aria-label="Package"
                  className="h-8 w-full"
                  value={selected?.footprint ?? ""}
                  onValueChange={(v) => touch(() => setCatalogFootprint(v))}
                  options={selectOptions}
                />
              </Field>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
                <Field label="Footprint" hint="Any editor-valid footprint whose pads are numbered 1..N.">
                  <input
                    className="field mono h-8 w-full px-2"
                    aria-label="Custom footprint"
                    placeholder="e.g. dip8, soic14, qfn32"
                    value={customFootprint}
                    onChange={(e) => touch(() => setCustomFootprint(e.target.value))}
                  />
                </Field>
                <Field label="Pin count">
                  <input
                    className="field h-8 w-full px-2"
                    aria-label="Pin count"
                    type="number"
                    min={1}
                    max={MAX_GENERIC_IC_PINS}
                    value={customPinCount}
                    onChange={(e) => touch(() => setCustomPinCount(e.target.value))}
                  />
                </Field>
              </div>
            )}
            <div className="mt-3">
              <Field label="Pin names (optional)" hint="Comma-separated, one per pin. Leave empty for 1..N.">
                <input
                  className="field h-8 w-full px-2"
                  aria-label="Pin names"
                  placeholder={preview.pinCount > 0 ? Array.from({ length: Math.min(preview.pinCount, 6) }, (_, i) => String(i + 1)).join(", ") + (preview.pinCount > 6 ? ", ..." : "") : "1, 2, 3, ..."}
                  value={pinNames}
                  onChange={(e) => touch(() => setPinNames(e.target.value))}
                />
              </Field>
            </div>
          </div>

          <div className="mt-4 flex gap-4">
            <div className="flex h-[150px] w-[150px] shrink-0 items-center justify-center rounded-[8px] border border-line bg-paper">
              {preview.part ? <SymbolPreview part={preview.part} size={100} /> : <Cpu size={28} className="text-ink-3" />}
            </div>
            <div className="min-w-0 flex-1 text-[12px] leading-snug text-ink-2">
              <p className="font-[600] text-ink">Preview</p>
              <p className="mt-1">
                Symbol:{" "}
                {preview.symbol
                  ? `${preview.symbol.pinCount} ${preview.symbol.pinCount === 1 ? "pin" : "pins"}, ${preview.symbol.left} left and ${preview.symbol.right} right`
                  : "not available"}
              </p>
              <p>
                Footprint: <span className="mono">{preview.footprint || "none"}</span>
                {preview.check
                  ? preview.check.ok
                    ? `, ${preview.check.padNumbers.length} ${preview.check.padNumbers.length === 1 ? "pad" : "pads"}, pins 1..${preview.pinCount} matched`
                    : ", pads do not match the pin count"
                  : ""}
              </p>
              {preview.part && (
                <p className="mt-1 text-ink-3">
                  Reference {preview.part.refPrefix}, category {preview.part.category}, box symbol with passive pins.
                </p>
              )}
              {preview.footprint && preview.check?.ok && !preview.model && (
                <p className="mt-1 text-ink-3">No 3D model; 2D pads only</p>
              )}
              {problems.length > 0 && (
                <ul role="alert" className="mt-2 list-disc space-y-1 pl-4 text-danger">
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!canAdd} onClick={add}>
            Add to schematic
          </Button>
        </footer>
      </div>
    </div>
  )
}
