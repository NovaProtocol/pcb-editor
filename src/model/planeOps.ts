import { uid } from "../lib/id"
import { getConnectivity } from "./connectivityCache"
import { refitFab } from "./fabs"
import { setCopperLayer, setCopperLayerCount } from "./layerOps"
import { boardAreaMm2, signedArea } from "./outline"
import { planeLayers, PLANE_SHARE } from "./planes"
import { copperLayers, isInner, layerType } from "./stack"
import { removeStitching, stitchVias } from "./stitch"
import type { CopperLayer, Net, Project, Vec2, Zone } from "./types"
import { makeZone } from "./zoneOps"
import { isWholeBoardPour, zoneLayers, zoneRings } from "./zones"

// Planes and pours as whole-board actions: layer templates that type and pour the planes, ground poured on every layer it belongs on, the
// whole-board pours taken off again, and a split plane drawn over a plane. Each is a pure function returning a new project, so the toolbar's
// Copper menu, the Inspector's planes manager, the command palette and the context menu share one set of rules and each is one undo step.
// The pour, stitch and router algorithms are left as they are: this only adds zones and calls `stitchVias`.

// ---------- the board's ground and main supply ----------

/** Names a ground net goes by, most usual first. */
export const GROUND_NAMES = ["GND", "GROUND", "VSS", "0V"]

const GROUND_RE = /^(A|D|P|S|CHASSIS)?(GND|GROUND|VSS)[A-Z0-9_]*$|^0V$/i
const SUPPLY_RE = /^\+?(\d+(\.\d+)?V\d*|\d+V\d+|V(CC|DD|BUS|BAT|BATT|SYS|IN|S|PP|MOT|IO|CORE)[A-Z0-9_.]*|(A|D|IO)V(CC|DD)[A-Z0-9_]*|PWR|POWER)$/i
/** Supplies a board's logic usually runs from: the tie-break between nets of as many pins. */
const SUPPLY_ORDER = ["3V3", "+3V3", "3.3V", "+3.3V", "VCC", "VDD", "5V", "+5V"]

const bare = (name: string) => name.replace(/^\//, "")
const live = (nets: readonly Net[]) => nets.filter((n) => n.pins.length > 0)

/** Whether a net's name reads as ground. */
export const isGroundName = (name: string): boolean => GROUND_RE.test(bare(name))

/** The board's ground net among these nets (one with pins): GND, else GROUND, VSS or 0V. Null when it has none. */
export function groundNetOf(nets: readonly Net[]): string | null {
  const names = live(nets).map((n) => n.name)
  return GROUND_NAMES.find((g) => names.includes(g)) ?? null
}

/** The project's ground net (see `groundNetOf`). */
export const groundNet = (project: Project): string | null => groundNetOf(getConnectivity(project).nets)

/**
 * The board's main supply among these nets: the most connected net named as a supply (3V3, 3.3V, 5V, VCC, VDD, VBUS...) or given its name
 * by a power symbol, never a ground. Ties go to the usual logic supply (3V3 before 5V). Null when there is none.
 */
export function mainSupplyNetOf(nets: readonly Net[]): string | null {
  const rank = (name: string) => {
    const i = SUPPLY_ORDER.indexOf(bare(name).toUpperCase())
    return i < 0 ? SUPPLY_ORDER.length : i
  }
  const supplies = live(nets).filter((n) => !isGroundName(n.name) && (SUPPLY_RE.test(bare(n.name)) || (!!n.power && /^\+|V/i.test(bare(n.name)))))
  supplies.sort((a, b) => b.pins.length - a.pins.length || rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
  return supplies[0]?.name ?? null
}

/** The project's main supply net (see `mainSupplyNetOf`). */
export const mainSupplyNet = (project: Project): string | null => mainSupplyNetOf(getConnectivity(project).nets)

// ---------- layer templates ----------

/** What a layer of a template is for. */
export type LayerRole = "signal" | "ground" | "power"

export interface LayerTemplate {
  id: string
  /** Its layers by role, front to back: "Signal · GND · Power · Signal". */
  label: string
  count: number
  /** One role per copper layer, front to back. */
  roles: LayerRole[]
}

const S: LayerRole = "signal"
const G: LayerRole = "ground"
const P: LayerRole = "power"
const ROLE_WORD: Record<LayerRole, string> = { signal: "Signal", ground: "GND", power: "Power" }
const template = (id: string, roles: LayerRole[]): LayerTemplate => ({ id, label: roles.map((r) => ROLE_WORD[r]).join(" · "), count: roles.length, roles })

/** The usual stackups with planes: a ground plane next to each outer signal layer, the supply as a plane of its own. */
export const LAYER_TEMPLATES: readonly LayerTemplate[] = [
  template("4-sgps", [S, G, P, S]),
  template("4-sggs", [S, G, G, S]),
  template("6-sgssps", [S, G, S, S, P, S]),
  template("6-sgspgs", [S, G, S, P, G, S]),
  template("8-sgsgpsgs", [S, G, S, G, P, S, G, S]),
]

export const findLayerTemplate = (id: string): LayerTemplate | undefined => LAYER_TEMPLATES.find((t) => t.id === id)

/** The template the board's layers follow now (its planes typed `power`, a ground plane named as ground), or null. */
export function currentLayerTemplate(project: Pick<Project, "board">): LayerTemplate | null {
  const layers = copperLayers(project.board)
  const fits = (t: LayerTemplate) =>
    t.count === layers.length &&
    t.roles.every((r, i) => {
      const plane = layerType(project.board, layers[i]) === "power"
      if (r === "signal") return !plane
      const label = project.board.stack?.copper[i]?.label
      return plane && (!label || isGroundName(label) === (r === "ground"))
    })
  return LAYER_TEMPLATES.find(fits) ?? null
}

const hasWholePour = (project: Pick<Project, "zones">, net: string, layer: CopperLayer) => project.zones.some((z) => isWholeBoardPour(z) && z.net === net && z.layer === layer)

/**
 * The project with a template's layers: the count changed as the Inspector changes it (with the fab's stackup for it), each plane layer typed
 * `power` and named for its net, and a whole-board pour of that net on it unless one is there. A signal layer that was a plane goes back to a
 * signal layer with no name. On an inner layer, a whole-board pour of another net than the template's plane is taken off (it would make a signal
 * layer a plane, or overlap the plane). With no ground net the ground planes are typed and named and left unpoured; likewise the power plane with
 * no supply net (`power` null), named "Power". The nets default to the project's ground and main supply. The project itself for an unknown template.
 */
export function applyLayerTemplate(project: Project, templateId: string, nets: { ground?: string | null; power?: string | null } = {}): Project {
  const t = findLayerTemplate(templateId)
  if (!t) return project
  const ground = nets.ground === undefined ? groundNet(project) : nets.ground
  const power = nets.power === undefined ? mainSupplyNet(project) : nets.power
  const had = copperLayers(project.board).length
  let next = project
  if (had !== t.count) next = refitFab(setCopperLayerCount(next, t.count).project, had)
  const layers = copperLayers(next.board)
  const netOf = (r: LayerRole) => (r === "ground" ? ground : r === "power" ? power : null)
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i]
    const r = t.roles[i]
    if (r === "signal") {
      if (layerType(next.board, l) === "power") next = setCopperLayer(next, l, { type: "signal", label: "" })
      continue
    }
    next = setCopperLayer(next, l, { type: "power", label: netOf(r) ?? (r === "ground" ? "GND" : "Power") })
  }
  // The pours: off the inner layers where they no longer belong, then on each plane.
  const want = new Map<CopperLayer, string | null>(layers.map((l, i) => [l, netOf(t.roles[i])]))
  const zones = next.zones.filter((z) => !(isWholeBoardPour(z) && isInner(z.layer) && want.has(z.layer) && z.net !== want.get(z.layer)))
  for (const [l, net] of want) if (net && !zones.some((z) => isWholeBoardPour(z) && z.net === net && z.layer === l)) zones.push({ id: uid("z"), net, layer: l })
  if (zones.length !== next.zones.length || zones.some((z, i) => z !== next.zones[i])) next = { ...next, zones, updatedAt: Date.now() }
  return next
}

// ---------- ground on every layer ----------

/** Each inner layer's plane nets: the nets whose pours cover at least `PLANE_SHARE` of the board there (a whole-board pour covers all of it). */
export function layerPlaneNets(project: Pick<Project, "board" | "zones">): Map<CopperLayer, Set<string>> {
  const out = new Map<CopperLayer, Set<string>>()
  const board = boardAreaMm2(project.board)
  const poured = new Map<string, number>()
  for (const z of project.zones) {
    if (!z.net || z.keepout || z.teardrop) continue
    const whole = isWholeBoardPour(z)
    const rings = whole ? [] : zoneRings(z)
    const area = whole ? board : rings.length ? Math.abs(signedArea(rings[0])) : 0
    if (!(area > 0)) continue
    for (const l of zoneLayers(z)) {
      const key = `${l}\n${z.net}`
      poured.set(key, (poured.get(key) ?? 0) + area)
    }
  }
  for (const [key, area] of poured) {
    if (!(board > 0) || area < PLANE_SHARE * board) continue
    const [l, net] = key.split("\n") as [CopperLayer, string]
    if (!out.has(l)) out.set(l, new Set())
    out.get(l)!.add(net)
  }
  return out
}

/**
 * The layers ground belongs on: the two outer layers and every inner layer that is a plane (typed `power`, or mostly poured), leaving out a
 * layer that is already another net's (a whole-board pour of another net, or a plane of another net and not of this one).
 */
export function groundLayers(project: Pick<Project, "board" | "zones">, net: string): CopperLayer[] {
  const layers = copperLayers(project.board)
  const planes = planeLayers(project)
  const planeNets = layerPlaneNets(project)
  return layers.filter((l) => {
    if (isInner(l) && !planes.has(l) && layerType(project.board, l) !== "power") return false
    if (project.zones.some((z) => isWholeBoardPour(z) && z.layer === l && z.net !== net)) return false
    const owners = planeNets.get(l)
    return !owners || owners.has(net)
  })
}

/**
 * Ground poured on every layer it belongs on (`groundLayers`) where it is not yet, and the ground pours stitched together again. `layers` are
 * the layers newly poured, `added` the stitching vias; nothing changes (the same project) when ground is on all of them already, or there is no ground net.
 */
export function pourGroundEverywhere(project: Project, net: string | null = groundNet(project)): { project: Project; layers: CopperLayer[]; added: number } {
  if (!net) return { project, layers: [], added: 0 }
  const layers = groundLayers(project, net).filter((l) => !hasWholePour(project, net, l))
  if (!layers.length) return { project, layers, added: 0 }
  const poured: Project = { ...project, zones: [...project.zones, ...layers.map((l): Zone => ({ id: uid("z"), net, layer: l }))], updatedAt: Date.now() }
  const res = stitchVias(poured, net)
  return { project: res.project, layers, added: res.added }
}

/**
 * The project without its whole-board pours and without the stitching vias of their nets, as `removeStitching` takes them off. Polygon zones,
 * keepouts and vias of other nets stay. `pours` and `vias` count what went; the same project when it had no whole-board pour.
 */
export function removeWholeBoardPours(project: Project): { project: Project; pours: number; vias: number } {
  const whole = project.zones.filter(isWholeBoardPour)
  if (!whole.length) return { project, pours: 0, vias: 0 }
  let next: Project = { ...project, zones: project.zones.filter((z) => !isWholeBoardPour(z)), updatedAt: Date.now() }
  for (const net of new Set(whole.map((z) => z.net).filter(Boolean))) next = removeStitching(next, net)
  return { project: next, pours: whole.length, vias: project.vias.length - next.vias.length }
}

/** A whole-board pour of `net` on `layer`; the same project when there is one. */
export function pourNet(project: Project, net: string, layer: CopperLayer): Project {
  if (!net || !copperLayers(project.board).includes(layer) || hasWholePour(project, net, layer)) return project
  return { ...project, zones: [...project.zones, { id: uid("z"), net, layer }], updatedAt: Date.now() }
}

// ---------- split planes ----------

/** The priority a zone drawn on `layer` needs to be filled before every zone there: one more than the highest. */
export function splitPriority(project: Pick<Project, "zones">, layer: CopperLayer): number {
  let top = 0
  for (const z of project.zones) if (!z.keepout && zoneLayers(z).includes(layer)) top = Math.max(top, z.priority ?? 0)
  return top + 1
}

/**
 * A split of a plane: a polygon zone of `net` on `layer` drawn through `points`, with a priority above every zone there (`splitPriority`) unless
 * one is given, so it is filled first and the plane keeps out of it. Null when the points make no polygon.
 */
export function splitPlaneZone(project: Project, layer: CopperLayer, net: string, points: Vec2[], priority = splitPriority(project, layer)): { project: Project; zone: Zone } | null {
  const zone = makeZone(points, { layers: [layer], net, priority: Math.max(1, priority) })
  if (!zone) return null
  return { project: { ...project, zones: [...project.zones, zone], updatedAt: Date.now() }, zone }
}
