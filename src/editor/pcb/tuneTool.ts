import { create } from "zustand"
import { DEFAULT_TUNE_SETTINGS, patternOf, tuneNet, tuneTrack, type TuneBoard, type TuneResult, type TuneSettings } from "../../model/lengthTuning"
import type { Project, Vec2 } from "../../model/types"
import { getConnectivity, getLiveAnalysis } from "../../store/analysis"
import { projectApi } from "../../store/projectStore"
import { uiApi } from "../../store/uiStore"

// #433: the tune tool's settings and what it did last. Its own store, not the editor's settings: they are the tool's and last the session.

interface TuneState {
  settings: TuneSettings
  /** The tuning pattern (its group) the tool made last: changing a setting draws it again. */
  last: string | null
  /** What the last tuning said, for the hint line. */
  said: string | null
  set: (s: Partial<TuneSettings>) => void
}

export const useTune = create<TuneState>((set) => ({
  settings: DEFAULT_TUNE_SETTINGS,
  last: null,
  said: null,
  set: (s) => set((st) => ({ settings: { ...st.settings, ...s } })),
}))
export const tuneApi = () => useTune.getState()

/** The board as the tuner reads it, from the views' analysis. Null while a big board's connections are still being found. */
export function tuneBoard(p: Project): TuneBoard | null {
  const a = getLiveAnalysis(p)
  if (a.opening) return null
  return { project: p, conn: getConnectivity(p), items: a.items, traceNet: a.traceNet, viaNet: a.viaNet }
}

const WAIT = "The board's connections are still being found: try again in a moment"

/** Puts a tuning down as one edit, selects its pattern, and keeps what it said. */
function apply(r: TuneResult, select: boolean): string {
  if (r.project !== projectApi().project) projectApi().commit(() => r.project)
  const g = r.groups.length === 1 ? projectApi().project?.groups?.find((x) => x.id === r.groups[0]) : undefined
  if (r.status !== "none") useTune.setState({ last: g?.id ?? null })
  if (select && g) uiApi().select(g.members.map((id) => `t:${id}`))
  else dropGoneTracks()
  useTune.setState({ said: r.message })
  return r.message
}

/** Takes the tracks an edit took away (a pattern drawn again or taken out) out of the selection, which would name tracks that are gone. */
export function dropGoneTracks() {
  const p = projectApi().project
  const sel = uiApi().selection
  if (!p || !sel.some((s) => s.startsWith("t:"))) return
  const ids = new Set(p.traces.map((t) => `t:${t.id}`))
  const kept = sel.filter((s) => !s.startsWith("t:") || ids.has(s))
  if (kept.length !== sel.length) uiApi().select(kept)
}

/** The tune tool's click on a straight piece (`seg`) of a track: meanders there to the target (a pattern clicked is drawn again with the settings). */
export function tuneAt(traceId: string, seg: number, at: Vec2 | null): string {
  const p = projectApi().project
  const b = p && tuneBoard(p)
  if (!b) return WAIT
  return apply(tuneTrack(b, traceId, seg, at, tuneApi().settings), true)
}

/** Draws the tool's last pattern again with the settings now: what changing a setting in the tool's bar does. Nothing when it is gone (undone, deleted). */
export function retuneLast(): string | null {
  const { last } = tuneApi()
  const p = projectApi().project
  const g = last ? p?.groups?.find((x) => x.id === last && x.gen?.kind === "tuning_pattern") : undefined
  const first = g && p?.traces.find((t) => g.members.includes(t.id))
  if (!p || !first) {
    useTune.setState({ last: null })
    return null
  }
  const b = tuneBoard(p)
  if (!b) return WAIT
  // The pattern drawn again is new tracks: a selection of the old one (what the click selected) goes to them rather than to tracks that are gone.
  const was = new Set(g.members.map((id) => `t:${id}`))
  return apply(tuneTrack(b, first.id, 0, null, tuneApi().settings), uiApi().selection.some((s) => was.has(s)))
}

/** A selected tuning pattern drawn again to the numbers it keeps (its target, bends and spacing): the generator block's Tune again. */
export function retunePattern(groupId: string): string {
  const p = projectApi().project
  const g = p?.groups?.find((x) => x.id === groupId)
  const first = g && p?.traces.find((t) => g.members.includes(t.id))
  if (!p || !first || !patternOf(p, first.id)) return "That tuning pattern is gone"
  const b = tuneBoard(p)
  if (!b) return WAIT
  return apply(tuneTrack(b, first.id, 0, null, { ...DEFAULT_TUNE_SETTINGS, target: null }, { keepStyle: true }), true)
}

/** A whole net to its class's target (or the tool's target), with the tool's style: the Inspector's Tune length. */
export function tuneNetNow(net: string): string {
  const p = projectApi().project
  const b = p && tuneBoard(p)
  if (!b) return WAIT
  return apply(tuneNet(b, net, tuneApi().settings), false)
}
