import { boardTeardropsOn, setTeardropRules, teardropCount, teardropSettings } from "../model/teardrops"
import type { Project, TeardropRules } from "../model/types"
import { projectApi } from "../store/projectStore"
import { CommitInput, LengthInput, RuleRow, Section, Switch } from "../ui/form"
import { Select } from "../ui/select"

const set = (patch: Partial<TeardropRules>) => projectApi().commit((p) => setTeardropRules(p, patch))

/** A ratio typed as a percentage of the pad's size: a positive number up to 500%, or the value stays. */
function RatioInput({ label, value, onCommit }: { label: string; value: number; onCommit: (ratio: number) => void }) {
  return (
    <CommitInput
      ariaLabel={label}
      type="number"
      step={5}
      value={Number((value * 100).toFixed(2))}
      onCommit={(v) => {
        const n = Number(v)
        if (Number.isFinite(n) && n > 0 && n <= 500) onCommit(n / 100)
      }}
    />
  )
}

/**
 * The board's teardrops (Copper page): where they are made, on pads and on vias, and how big. They are made again as the tracks move
 * (`model/teardrops.ts`), so there is nothing to run: switching one on makes them, switching both off takes the editor's away.
 */
export function TeardropsSection({ project }: { project: Project }) {
  const r = teardropSettings(project.rules)
  const own = project.rules.teardrops
  const on = boardTeardropsOn(project.rules)
  const count = teardropCount(project)
  return (
    <Section title="Teardrops" id="teardrops" action={count.made + count.other > 0 && <span className="text-[12px] text-ink-3 tabular-nums">{count.made + count.other}</span>}>
      <p className="text-[11.5px] text-ink-3">Copper flares where tracks meet pads and vias. They follow the tracks as you edit, and are checked and exported as copper.</p>
      <div className="space-y-1">
        <RuleRow label="On pads" hint="A teardrop where a track leaves a pad of a part; a pad can say otherwise in its own settings">
          <Switch label="Teardrops on pads" checked={!!own?.pads} onChange={(pads) => set({ pads })} />
        </RuleRow>
        <RuleRow label="On vias" hint="A teardrop where a track leaves a via; a via can say otherwise">
          <Switch label="Teardrops on vias" checked={!!own?.vias} onChange={(vias) => set({ vias })} />
        </RuleRow>
        {on && (
          <>
            <RuleRow label="Length (%)" hint="How far a teardrop runs along its track past the pad's edge, as a share of the pad's size (its smaller side, or the via's diameter)">
              <RatioInput label="Teardrop length" value={r.lengthRatio} onCommit={(lengthRatio) => set({ lengthRatio })} />
            </RuleRow>
            <RuleRow label="Longest" hint="The longest a teardrop may be, whatever the pad's size">
              <LengthInput ariaLabel="Longest teardrop" min={0.05} value={r.maxLength} onCommit={(v) => v !== null && set({ maxLength: v })} />
            </RuleRow>
            <RuleRow label="Width (%)" hint="How wide a teardrop is where it leaves the pad, as a share of the pad's size; never wider than the pad">
              <RatioInput label="Teardrop width" value={r.widthRatio} onCommit={(widthRatio) => set({ widthRatio })} />
            </RuleRow>
            <RuleRow label="Widest" hint="The widest a teardrop may be, whatever the pad's size">
              <LengthInput ariaLabel="Widest teardrop" min={0.05} value={r.maxWidth} onCommit={(v) => v !== null && set({ maxWidth: v })} />
            </RuleRow>
            <RuleRow label="Curved sides" hint="Sides that curve in to meet the track along it; off: straight sides">
              <Switch label="Curved teardrop sides" checked={r.curved} onChange={(curved) => set({ curved })} />
            </RuleRow>
          </>
        )}
      </div>
      {count.other > 0 && (
        <p className="text-[11.5px] text-ink-3">
          {count.other} {count.other === 1 ? "teardrop" : "teardrops"} from the imported board {on ? "stay as they were: they are locked or at track ends." : "stay as they were. Switching teardrops on replaces those at pads and vias with ones that follow the tracks."}
        </p>
      )}
      {on && count.made === 0 && project.traces.length > 0 && <p className="text-[11.5px] text-ink-3">No track end fits one: the tracks are as wide as their pads, or bend as they leave them.</p>}
    </Section>
  )
}

/** A pad's or a via's own teardrops: as the board's rule says (shown with what it says), or on, or off. */
export function TeardropChoice({ label, value, board, onChange }: { label: string; value: boolean | undefined; board: boolean; onChange: (v: boolean | null) => void }) {
  return (
    <Select
      aria-label={label}
      value={value === undefined ? "rules" : value ? "on" : "off"}
      options={[
        { value: "rules", label: `By the board (${board ? "on" : "off"})` },
        { value: "on", label: "On" },
        { value: "off", label: "Off" },
      ]}
      onValueChange={(v) => onChange(v === "rules" ? null : v === "on")}
    />
  )
}
