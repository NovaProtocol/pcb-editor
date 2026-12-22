import type { Project } from "../model/types"

/** What a selected thing is called, by its id's prefix (`UiState.selection`), one and many: a part by its designator, a block by its name. */
const KIND: Record<string, [string, string]> = {
  c: ["Part", "parts"],
  w: ["Wire", "wires"],
  l: ["Label", "labels"],
  b: ["Block", "blocks"],
  d: ["Drawing", "drawings"],
  t: ["Track", "tracks"],
  v: ["Via", "vias"],
  g: ["Drawing", "drawings"],
  s: ["Drawing", "drawings"],
  m: ["Dimension", "dimensions"],
  i: ["Image", "images"],
  z: ["Zone", "zones"],
  h: ["Sheet", "sheets"],
  e: ["Sheet pin", "sheet pins"],
}

/** The lists a selected id is looked up in, for the kinds that are a plain list of the project's. */
const LISTS: Record<string, (p: Project) => { id: string }[] | undefined> = {
  c: (p) => p.components,
  w: (p) => p.wires,
  l: (p) => p.labels,
  b: (p) => p.blocks,
  t: (p) => p.traces,
  v: (p) => p.vias,
}

/**
 * Whether a selected id names something still in the project; ids of other kinds are taken as they are. Each list's ids are gathered once a
 * call, so ⌘A on a big design costs the lists' length, not the selection's times theirs.
 */
function presence(project: Project): (id: string) => boolean {
  const ids = new Map<string, Set<string>>()
  return (id) => {
    const prefix = id.slice(0, 1)
    const list = LISTS[prefix]
    if (!list) return true
    let set = ids.get(prefix)
    if (!set) ids.set(prefix, (set = new Set((list(project) ?? []).map((x) => x.id))))
    return set.has(id.slice(2))
  }
}

/**
 * The selection in a word or two, as the Inspect tab and the status bar say it: "R3", "Track", "3 parts", "12 tracks", "5 items"; null with
 * nothing selected. A label or a block by its name, as on the sheet.
 */
export function selectionSummary(project: Project | null | undefined, all: string[]): string | null {
  // What an undo took away stays selected until the next pick: not counted, so "Part selected" never names a part that is gone.
  const selection = project ? all.filter(presence(project)) : all
  if (!selection.length) return null
  const kind = (id: string) => KIND[id.slice(0, 1)]
  if (selection.length > 1) {
    const first = kind(selection[0])
    const alike = !!first && selection.every((id) => kind(id)?.[1] === first[1])
    return `${selection.length} ${alike ? first[1] : "items"}`
  }
  const [prefix, id] = [selection[0].slice(0, 1), selection[0].slice(2)]
  if (prefix === "c") return project?.components.find((c) => c.id === id)?.ref ?? KIND.c[0]
  if (prefix === "l") return project?.labels.find((l) => l.id === id)?.name || KIND.l[0]
  if (prefix === "b") return project?.blocks?.find((b) => b.id === id)?.name || KIND.b[0]
  return kind(selection[0])?.[0] ?? "1 item"
}
