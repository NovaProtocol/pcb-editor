import { ArrowLeftRight, Plus, Trash2 } from "lucide-react"
import { useState } from "react"
import { addPair, pairNameTaken, pairSize, pairsTakenApart, projectPairs, removePair, renamePair, restorePair, swapPair, type Pair } from "../model/diffPairs"
import { formatLength } from "../model/rules"
import type { Project } from "../model/types"
import { projectApi } from "../store/projectStore"
import { Button, IconButton } from "../ui/controls"
import { CommitInput, Section, useLengthUnit } from "../ui/form"
import { Select } from "../ui/select"
import { netNames } from "./NetClassesSection"

// #436: the board's differential pairs in the Nets page: the ones the net names give and the ones paired by hand, each with its two nets and
// the width and gap its class routes it at. A pair is added from two nets, renamed, turned round (positive and negative) or taken apart.

const commit = (fn: (p: Project) => Project) => projectApi().commit((p) => ({ ...fn(p), updatedAt: Date.now() }))

export function DiffPairsSection({ project }: { project: Project }) {
  const unit = useLengthUnit()
  const pairs = projectPairs(project)
  const apart = pairsTakenApart(project)
  const names = netNames(project)
  const inPair = new Set(pairs.filter((x) => !x.stale).flatMap((x) => [x.p, x.n]))
  const free = names.filter((n) => !inPair.has(n))
  const [p, setP] = useState("")
  const [n, setN] = useState("")
  const size = (pair: Pair) => {
    const s = pairSize(project.rules, pair)
    const text = `${formatLength(s.width, unit)} / ${formatLength(s.gap, unit, true)}`
    return s.fromClass ? (
      <span title={`${s.className}'s pair width and gap`}>
        {text} ({s.className})
      </span>
    ) : (
      <span className="text-warn" title={`${s.className} sets no pair width and gap: the route tool uses its trace width and clearance. Set them in Rules › Net classes, or from the impedance calculator in Layers.`}>
        {text} (no pair size)
      </span>
    )
  }
  return (
    <Section title="Differential pairs" id="diff-pairs" action={<span className="text-[12px] text-ink-3">{pairs.length || ""}</span>}>
      <p className="text-[11.5px] text-ink-3">
        Two nets the route tool lays side by side at their class&apos;s pair width and gap, and Checks holds to that gap. Found by their names (USB_DP and USB_DM, TX_P and TX_N, D+ and D-), or paired here.
      </p>
      {pairs.length === 0 && <p className="text-[12.5px] text-ink-2">{apart.length ? "No pairs." : <>No pairs: no two nets&apos; names make one.</>}</p>}
      <ul className="space-y-1.5" aria-label="Differential pairs">
        {pairs.map((pair) => (
          <li key={`${pair.p}\u0000${pair.n}`} className={`space-y-0.5 rounded-[7px] border border-line px-2 py-1.5 ${pair.stale ? "opacity-60" : ""}`} aria-label={`Pair ${pair.name}`}>
            <div className="flex items-center gap-1">
              <CommitInput
                ariaLabel={`Name of the pair ${pair.name}`}
                mono
                value={pair.name}
                className="min-w-0 flex-1"
                onCommit={(v) => {
                  if (!pairNameTaken(project, v, pair)) commit((x) => renamePair(x, pair, v))
                }}
              />
              <IconButton label={`Swap ${pair.p} and ${pair.n}`} hint="Positive and negative the other way round" onClick={() => commit((x) => swapPair(x, pair))}>
                <ArrowLeftRight size={14} />
              </IconButton>
              <IconButton label={`Take the pair ${pair.name} apart`} onClick={() => commit((x) => removePair(x, pair))}>
                <Trash2 size={14} />
              </IconButton>
            </div>
            <div className="flex items-baseline justify-between gap-2 text-[12px]">
              <span className="mono min-w-0 truncate text-ink" title="Positive and negative net">
                {pair.p} <span className="text-ink-3">+</span> {pair.n} <span className="text-ink-3">−</span>
              </span>
              <span className="shrink-0 text-[11px] text-ink-3">{pair.stale ? "a net is gone" : pair.by === "name" ? "by name" : "set here"}</span>
            </div>
            {!pair.stale && <div className="mono text-[11.5px] text-ink-2">{size(pair)}</div>}
          </li>
        ))}
      </ul>
      {apart.length > 0 && (
        <div className="space-y-1" role="group" aria-label="Pairs taken apart">
          <span className="block text-[12px] text-ink-2">Taken apart</span>
          {apart.map((e) => (
            <div key={`${e.p}\u0000${e.n}`} className="flex items-center justify-between gap-2 text-[12px]">
              <span className="mono min-w-0 truncate text-ink-2">
                {e.p}, {e.n}
              </span>
              <Button className="h-6 px-2 text-[12px]" onClick={() => commit((x) => restorePair(x, e))}>
                Pair again
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-1">
        <Select aria-label="Positive net of a new pair" className="min-w-0 flex-1" value={p} options={[{ value: "", label: "Positive net..." }, ...free.map((x) => ({ value: x, label: x }))]} onValueChange={setP} />
        <Select
          aria-label="Negative net of a new pair"
          className="min-w-0 flex-1"
          value={n}
          options={[{ value: "", label: "Negative net..." }, ...free.filter((x) => x !== p).map((x) => ({ value: x, label: x }))]}
          onValueChange={setN}
        />
        <Button
          className="px-2"
          aria-label="Pair the two nets"
          disabled={!p || !n || p === n}
          onClick={() => {
            commit((x) => addPair(x, p, n))
            setP("")
            setN("")
          }}
        >
          <Plus size={14} />
        </Button>
      </div>
    </Section>
  )
}
