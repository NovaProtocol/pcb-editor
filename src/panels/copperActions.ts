import { getConnectivity } from "../model/connectivityCache"
import { contentSentence, setCopperLayerCount } from "../model/layerOps"
import {
  applyLayerTemplate,
  findLayerTemplate,
  groundNetOf,
  mainSupplyNetOf,
  pourGroundEverywhere as pourGround,
  pourNet,
  removeWholeBoardPours as removePours,
  splitPriority,
} from "../model/planeOps"
import { copperLayers, layerLabel } from "../model/stack"
import { stitchVias } from "../model/stitch"
import { setTeardropRules, teardropCount } from "../model/teardrops"
import type { CopperLayer, Project } from "../model/types"
import { projectApi } from "../store/projectStore"
import { uiApi } from "../store/uiStore"

// The copper actions the toolbar's Copper menu, the Inspector's planes manager, the command palette and the context menu share: each is one
// commit (one undo step) and answers with a sentence for the user. The rules are `model/planeOps.ts`.

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/** A list of words joined as a sentence says it: "Top, GND and Bottom". */
const listed = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : (words[0] ?? ""))

/** The board's ground net (GND, GROUND, VSS or 0V with pins on it), or null. */
export function groundNetName(project: Project): string | null {
  return groundNetOf(getConnectivity(project).nets)
}

/** Ground on top, bottom and every plane that isn't another net's, stitched together. */
export function pourGroundEverywhere(): string {
  const p = projectApi().project
  if (!p) return ""
  const net = groundNetName(p)
  if (!net) return "Add a GND net in the schematic first"
  let res: ReturnType<typeof pourGround> | null = null
  projectApi().commit((x) => {
    res = pourGround(x, net)
    return res.project
  })
  const done = res as ReturnType<typeof pourGround> | null
  if (!done) return ""
  if (!done.layers.length) return `${net} is already poured on every layer it belongs on`
  const names = done.layers.map((l) => layerLabel(p.board, l))
  const where = names.length > 2 ? `${plural(names.length, "layer")} (${names.join(", ")})` : listed(names)
  return done.added ? `Poured ${net} on ${where}, with ${plural(done.added, "stitching via")}` : `Poured ${net} on ${where}`
}

/** Every whole-board pour off, with its nets' stitching vias; polygon zones and keepouts stay. */
export function removeWholeBoardPours(): string {
  let res: ReturnType<typeof removePours> | null = null
  projectApi().commit((x) => {
    res = removePours(x)
    return res.project
  })
  const done = res as ReturnType<typeof removePours> | null
  if (!done || !done.pours) return "No whole-board pour to remove"
  return `Removed ${plural(done.pours, "pour")}${done.vias ? ` and ${plural(done.vias, "stitching via")}` : ""}`
}

/** A whole-board pour of `net` on `layer`. */
export function pourNetOnLayer(net: string, layer: CopperLayer): string {
  const p = projectApi().project
  if (!p) return ""
  const where = layerLabel(p.board, layer)
  if (!copperLayers(p.board).includes(layer)) return `The board has no ${where} layer`
  let changed = false
  projectApi().commit((x) => {
    const next = pourNet(x, net, layer)
    changed = next !== x
    return next
  })
  return changed ? `Poured ${net} on ${where}` : `${net} is already poured on ${where}`
}

/** The pours of `net` stitched together again with vias (through any supply plane between them). */
export function stitchNet(net: string): string {
  let added = 0
  projectApi().commit((x) => {
    const res = stitchVias(x, net)
    added = res.added
    return res.project
  })
  return added ? `Stitched ${net} with ${plural(added, "via")}` : `No room for ${net} stitching vias: pour ${net} on the top and bottom layers first`
}

/** Arm the zone tool for a split of the plane on `layer`: the next zone drawn there is `net`'s, above every zone of the layer. */
export function startSplitPlane(layer: CopperLayer, net: string): void {
  const p = projectApi().project
  if (!p) return
  const ui = uiApi()
  if (ui.view !== "pcb") ui.setView("pcb")
  ui.setActiveLayer(layer)
  ui.setPcbTool("zone")
  ui.setZoneDraft({ net, priority: splitPriority(p, layer) })
}

/**
 * The board set to a layer template: its layer count, the planes typed and named, and ground and the supply poured on them. A net left out is the
 * board's own (its ground, its main supply); an empty one leaves those planes unpoured.
 */
export function applyLayerTemplateAction(templateId: string, nets?: { ground?: string; power?: string }): string {
  const p = projectApi().project
  const t = findLayerTemplate(templateId)
  if (!p || !t) return ""
  const conn = getConnectivity(p)
  const ground = nets?.ground !== undefined ? nets.ground || null : groundNetOf(conn.nets)
  const power = nets?.power !== undefined ? nets.power || null : mainSupplyNetOf(conn.nets)
  let next: Project | null = null
  // Fewer layers delete what was on the ones that go: said, as the Inspector warns before it (the palette applies a template at once).
  let lost = ""
  projectApi().commit((x) => {
    if (t.count < copperLayers(x.board).length) lost = contentSentence(setCopperLayerCount(x, t.count).removed)
    next = applyLayerTemplate(x, templateId, { ground, power })
    return next
  })
  const made = next as Project | null
  if (!made) return ""
  const names = copperLayers(made.board).map((l) => layerLabel(made.board, l))
  return `${t.count} layers: ${names.join(" · ")}${lost ? `. Deleted what was on the layers that went: ${lost}. Undo brings it back` : ""}`
}

/** The board's teardrops on pads and vias, or off: they are made (or taken away) as the edit is kept (`settleTeardrops`). */
export function switchTeardrops(on: boolean): string {
  if (!projectApi().project) return ""
  projectApi().commit((x) => setTeardropRules(x, { pads: on, vias: on }))
  const p = projectApi().project
  if (!p) return ""
  const n = teardropCount(p).made
  return on ? (n ? `${plural(n, "teardrop")} added; they follow the tracks as you edit` : "Teardrops on: no track end fits one yet") : "Teardrops removed"
}
