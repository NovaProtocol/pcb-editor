import { FileUp, TriangleAlert, X } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import { findPart } from "../model/library"
import { updateComponent } from "../model/ops"
import type { ComponentInstance, Project } from "../model/types"
import { autoPinMap, pinUnits, SIM_DEVICES, SIM_FIELDS, SIM_ORIGINAL, SIM_TEXT, simFields } from "../sim/attached"
import { checkModel, MAX_MODEL_CHARS, parsePinMap, writePinMap } from "../sim/spiceText"
import { projectApi, useProjectStore } from "../store/projectStore"
import { Button, Segmented } from "../ui/controls"
import { Select } from "../ui/select"

/** A `.model` as a choice: the `Sim.Device` its type is for, and its terminals. A VDMOS (a maker's power MOSFET) says its polarity in its model. */
function modelChoice(m: { name: string; type: string }) {
  const device = m.type === "VDMOS" ? "NMOS" : Object.keys(SIM_DEVICES).find((d) => SIM_DEVICES[d].model === m.type)
  return device ? [{ name: m.name, ports: SIM_DEVICES[device].terminals, device }] : []
}

/** The part a reference names: the symbol that holds the part, not another unit of it. */
const ownerOf = (p: Project, ref: string) => p.components.find((c) => c.ref === ref && !findPart(c.partId)?.unitOf)

/** The fields a model is made of: all but KiCad's Sim.Enable (whether to simulate the part) and the kept originals. */
const MODEL_KEYS = SIM_FIELDS.filter((k) => k !== "Sim.Enable" && k !== SIM_ORIGINAL)

/**
 * The fields the attach flow writes, set on a component, or (null) taken off. The fields of a model it had before go while the
 * maker's model is on it (a KiCad part's Sim.Params would be passed to the new subcircuit), kept in `Sim.Original` and put back
 * when it comes off: an imported part's own model is the user's. One its part sets by default is written empty, which reads as
 * absent and hides the default, and is cleared again when the model comes off.
 */
function withFields(c: ComponentInstance, fields: Partial<Record<(typeof SIM_FIELDS)[number], string>> | null): Record<string, string> {
  const props = { ...c.props }
  const defaults = findPart(c.partId)?.defaultProps ?? {}
  if (!fields) {
    const original = props[SIM_ORIGINAL]
    for (const k of MODEL_KEYS) delete props[k]
    delete props[SIM_ORIGINAL]
    if (original) Object.assign(props, JSON.parse(original) as Record<string, string>)
    // A model the part itself carries (picked from the parts database with its stored model) is hidden, as a default is.
    if (defaults[SIM_TEXT] !== undefined) for (const k of MODEL_KEYS) if (defaults[k] !== undefined && props[k] === undefined) props[k] = ""
    return props
  }
  const own = Object.fromEntries(MODEL_KEYS.flatMap((k) => (c.props[k] ? [[k, c.props[k]]] : [])))
  if (props[SIM_TEXT] === undefined && Object.keys(own).length) props[SIM_ORIGINAL] = JSON.stringify(own)
  for (const k of MODEL_KEYS) {
    if (defaults[k] !== undefined) props[k] = ""
    else delete props[k]
  }
  return { ...props, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v)) }
}

/**
 * A maker's SPICE model for one part: pasted or opened from a file, checked as it is typed (`checkModel`), its ports met with
 * the part's pins (filled in by name, every one editable), and saved on the part or on every part of its kind, as KiCad keeps a
 * model: in the part's Sim fields.
 */
export function SimModelEditor({ refName, onClose }: { refName: string; onClose: () => void }) {
  const project = useProjectStore((s) => s.project)!
  const c = ownerOf(project, refName)
  const part = c && findPart(c.partId)
  const existing = c && part ? simFields(c, part) : null
  const [text, setText] = useState(existing?.text ?? "")
  // The file name a maker's model was opened from; a KiCad part's own Sim.Library is a path to its model, not this.
  const [file, setFile] = useState(existing?.text !== undefined ? existing.library : undefined)
  const [fileError, setFileError] = useState<string | null>(null)
  const [pick, setPick] = useState(existing?.name ?? "")
  const [pins, setPins] = useState<Map<string, string> | null>(existing?.pins ? parsePinMap(existing.pins) : null)
  const [scope, setScope] = useState<"one" | "all">("one")
  const fileInput = useRef<HTMLInputElement>(null)
  const opened = useRef(false)
  const checked = useMemo(() => (text.trim() ? checkModel(text) : null), [text])
  const siblings = useMemo(() => (c ? project.components.filter((x) => x.partId === c.partId) : []), [project, c])

  if (!c || !part) return null
  const ok = checked && !("error" in checked) ? checked : null
  /** What the text offers: its subcircuits, then its models of a device type a part can be. */
  const choices = ok ? [...[...ok.subckts.values()].map((s) => ({ name: s.name, ports: s.ports, device: "SUBCKT" })), ...[...ok.models.values()].flatMap(modelChoice)] : []
  const chosen = choices.find((x) => x.name.toLowerCase() === pick.toLowerCase()) ?? choices[0]
  // The map shown: the one set by hand while it names only ports of what's chosen (a typo fixed in the text keeps it), else the
  // one the names give.
  const handMap = pins && chosen && [...pins.values()].every((port) => chosen.ports.includes(port)) ? pins : null
  const map = handMap ?? (chosen ? autoPinMap(part.pins, chosen.ports, pinUnits(part)) : new Map<string, string>())
  const pinOfPort = (port: string) => [...map].find(([, p]) => p === port)?.[0] ?? ""
  const unmapped = chosen ? chosen.ports.filter((port) => !pinOfPort(port)) : []
  const setPort = (port: string, pin: string) => {
    const next = new Map([...map].filter(([number, p]) => p !== port && number !== pin))
    if (pin) next.set(pin, port)
    setPins(next)
  }

  const open = async (f: File) => {
    if (f.size > MAX_MODEL_CHARS) return setFileError(`That file is ${Math.round(f.size / 1024)} KB; a model can be at most ${MAX_MODEL_CHARS / 1024} KB.`)
    try {
      setText(await f.text())
    } catch {
      return setFileError(`${f.name} couldn't be read.`)
    }
    setFileError(null)
    setFile(f.name)
    setPins(null)
  }
  const save = () => {
    if (!chosen || unmapped.length) return
    const fields = { "Sim.Device": chosen.device, "Sim.Name": chosen.name, "Sim.Pins": writePinMap(map), [SIM_TEXT]: text, ...(file && { "Sim.Library": file }) }
    const targets = scope === "all" ? siblings : [c]
    projectApi().commit((p) => targets.reduce((next, x) => updateComponent(next, x.id, { props: withFields(x, fields) }), p))
    onClose()
  }
  const remove = () => {
    // As the scope says: this part, or every part like it that has this same model.
    const targets = scope === "all" ? siblings.filter((x) => x.props[SIM_TEXT] !== undefined && x.props[SIM_TEXT] === c.props[SIM_TEXT]) : [c]
    projectApi().commit((p) => targets.reduce((next, x) => updateComponent(next, x.id, { props: withFields(x, null) }), p))
    onClose()
  }
  const pinOptions = [{ value: "", label: "Not connected" }, ...part.pins.map((p) => ({ value: p.number, label: p.name === p.number ? `Pin ${p.number}` : `${p.number} ${p.name}` }))]

  return (
    <section
      aria-label={`SPICE model for ${c.ref}`}
      className="border-b border-line bg-raised px-4 py-3"
      ref={(el) => {
        // Opened from a row below, it comes into view with its text box focused.
        if (el && !opened.current) {
          opened.current = true
          el.scrollIntoView?.({ block: "nearest" })
          el.querySelector("textarea")?.focus()
        }
      }}
      onKeyDown={(e) => {
        // Escape closes it, but not over text pasted and not saved: that would throw the model away with no undo.
        if (e.key === "Escape" && text === (existing?.text ?? "")) {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-[12.5px] font-[600] text-ink">
          SPICE model for <span className="mono">{c.ref}</span>
        </h3>
        <button type="button" aria-label="Close" className="rounded p-1 text-ink-2 hover:bg-chrome-2 hover:text-ink" onClick={onClose}>
          <X size={13} />
        </button>
      </div>
      <p className="mt-1 text-[11.5px] text-ink-2">Paste the maker's .subckt or .model, or open its .lib file. Only the model's own lines are used.</p>
      <textarea
        aria-label={`SPICE model text for ${c.ref}`}
        rows={7}
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder=".subckt LM358 IN+ IN- VCC VEE OUT"
        className="mono mt-2 w-full resize-y rounded-[var(--radius-ctl)] border border-line bg-field px-2.5 py-2 text-[11.5px] leading-[16px] text-ink outline-none placeholder:text-ink-3 focus:border-select"
      />
      <div className="mt-1.5 flex items-center gap-2">
        <Button variant="ghost" onClick={() => fileInput.current?.click()}>
          <FileUp size={13} /> Open a file…
        </Button>
        <input ref={fileInput} type="file" accept=".lib,.sub,.cir,.mod,.sp,.spi,.ckt,.txt" className="hidden" onChange={(e) => {
            const f = e.target.files?.[0]
            // Cleared, so opening the same file again (after editing it elsewhere) reads it again.
            e.target.value = ""
            if (f) void open(f)
          }} />
        {file && <span className="mono min-w-0 truncate text-[11px] text-ink-2">{file}</span>}
      </div>
      {(fileError || (checked && "error" in checked)) && (
        <p role="alert" className="mt-1.5 text-[11.5px] text-danger">
          {fileError ?? (checked as { error: string }).error}
        </p>
      )}
      {ok && !choices.length && (
        <p role="alert" className="mt-1.5 text-[11.5px] text-danger">
          It has no .subckt, and no .model of a part this could be (D, NPN, PNP, NMOS, PMOS, NJF, PJF).
        </p>
      )}
      {chosen && (
        <>
          {choices.length > 1 && (
            <label className="mt-2 flex flex-col gap-0.5">
              <span className="text-[11px] text-ink-2">Use</span>
              <Select
                aria-label="Model to use"
                value={chosen.name}
                options={choices.map((x) => ({ value: x.name, label: `${x.name} (${x.device === "SUBCKT" ? "subcircuit" : x.device})` }))}
                onValueChange={(name) => {
                  setPick(name)
                  setPins(null)
                }}
              />
            </label>
          )}
          <table className="mt-2 w-full text-[12px]">
            <caption className="mb-1 text-left text-[11px] text-ink-2">
              {chosen.device === "SUBCKT" ? `Ports of ${chosen.name}` : `Terminals of ${chosen.name}`} and the pins of {c.ref} they go to
            </caption>
            <tbody>
              {chosen.ports.map((port) => (
                <tr key={port}>
                  <th scope="row" className="mono w-1/3 py-0.5 pr-2 text-left font-normal text-ink">
                    {port}
                  </th>
                  <td className="py-0.5">
                    <Select aria-label={`Pin for ${port}`} value={pinOfPort(port)} options={pinOptions} onValueChange={(pin) => setPort(port, pin)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {unmapped.length > 0 && (
            <p className="mt-1 flex items-center gap-1 text-[11.5px] text-ink">
              <TriangleAlert size={12} className="shrink-0 text-warn" />
              Pick a pin for {unmapped.join(", ")}.
            </p>
          )}
          {siblings.length > 1 && (
            <div className="mt-2">
              <Segmented
                size="sm"
                value={scope}
                onChange={setScope}
                options={[
                  { value: "one", label: `${c.ref} only` },
                  { value: "all", label: `All ${siblings.length} like it` },
                ]}
              />
            </div>
          )}
        </>
      )}
      <div className="mt-3 flex items-center gap-2">
        <Button variant="primary" disabled={!chosen || unmapped.length > 0} onClick={save}>
          Use this model
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        {existing?.text !== undefined && (
          <Button variant="danger" className="ml-auto" onClick={remove}>
            {scope === "all" ? `Remove from all ${siblings.filter((x) => x.props[SIM_TEXT] === c.props[SIM_TEXT]).length}` : "Remove model"}
          </Button>
        )}
      </div>
    </section>
  )
}
