import * as THREE from "three"
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js"
import { effectiveMount, isDipFootprint, mountLift, throughHolePads } from "../../model/mounts"
import type { Model3D, PadDef } from "../../model/types"

// Procedural socket bodies drawn under a model mounted on a female header or a DIP IC socket.
// They are 3D-view decoration at the footprint's own frame: the model placement in
// `files/placement.ts` lifts the model by the same socket height, so all renders and exports
// agree on where the part sits. Socket bodies themselves are not written to STEP/KiCad/Altium.

export interface SocketMaterials {
  body: THREE.Material
  contact: THREE.Material
}

const FEMALE_WIDTH = 2.54
const RAIL_WIDTH = 2.2
const PAD_OVERHANG = 1.27
const CONTACT = 0.72
/** The contacts stand just proud of the moulding, with their tops at the socket height. */
const CONTACT_LIP = 0.05

function box(geometries: THREE.BufferGeometry[], cx: number, cy: number, cz: number, sx: number, sy: number, sz: number) {
  const g = new THREE.BoxGeometry(sx, sy, sz)
  g.translate(cx, cy, cz)
  geometries.push(g)
}

function group(pads: PadDef[], axis: "x" | "y", tolerance = 0.25): PadDef[][] {
  const coord = (p: PadDef) => (axis === "x" ? p.x : p.y)
  const groups: PadDef[][] = []
  const left = new Set(pads)
  for (const p of pads) {
    if (!left.has(p)) continue
    const members = [...left].filter((q) => Math.abs(coord(q) - coord(p)) <= tolerance)
    if (members.length >= 2) {
      for (const q of members) left.delete(q)
      groups.push(members)
    }
  }
  return groups
}

/** A strip of female header sockets for one row of through-hole pads. */
function femaleOverlay(pads: PadDef[], height: number, materials: SocketMaterials): THREE.Group {
  const bodies: THREE.BufferGeometry[] = []
  const contacts: THREE.BufferGeometry[] = []
  const used = new Set<PadDef>()
  const rows: { axis: "x" | "y"; pads: PadDef[] }[] = []
  // Columns of pads first (dual-row modules and DIP-like parts), then rows (1xN headers and OLEDs).
  for (const axis of ["x", "y"] as const) {
    const remaining = pads.filter((p) => !used.has(p))
    for (const members of group(remaining, axis)) {
      for (const p of members) used.add(p)
      rows.push({ axis: axis === "x" ? "y" : "x", pads: members })
    }
  }
  for (const p of pads) if (!used.has(p)) rows.push({ axis: "x", pads: [p] })
  for (const row of rows) {
    const xs = row.pads.map((p) => p.x)
    const ys = row.pads.map((p) => p.y)
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    if (row.axis === "y") {
      const len = Math.max(FEMALE_WIDTH, maxY - minY + 2 * PAD_OVERHANG)
      box(bodies, cx, cy, (height - CONTACT_LIP) / 2, FEMALE_WIDTH, len, height - CONTACT_LIP)
    } else {
      const len = Math.max(FEMALE_WIDTH, maxX - minX + 2 * PAD_OVERHANG)
      box(bodies, cx, cy, (height - CONTACT_LIP) / 2, len, FEMALE_WIDTH, height - CONTACT_LIP)
    }
    for (const p of row.pads) {
      box(contacts, p.x, p.y, height - 0.04, CONTACT, CONTACT, 0.08)
    }
  }
  return assemble("female-socket", bodies, contacts, materials)
}

/** Two socket rails and end bridges under a DIP package, with a contact at every lead. */
function dipOverlay(pads: PadDef[], height: number, materials: SocketMaterials): THREE.Group {
  const bodies: THREE.BufferGeometry[] = []
  const contacts: THREE.BufferGeometry[] = []
  const xs = pads.map((p) => p.x)
  const ys = pads.map((p) => p.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const y0 = minY - PAD_OVERHANG
  const y1 = maxY + PAD_OVERHANG
  if (maxX - minX < 0.3) {
    // One row only: a plain socket body round it.
    box(bodies, (minX + maxX) / 2, (y0 + y1) / 2, (height - CONTACT_LIP) / 2, Math.max(RAIL_WIDTH, maxX - minX + RAIL_WIDTH), y1 - y0, height - CONTACT_LIP)
  } else {
    const len = y1 - y0
    const cy = (y0 + y1) / 2
    box(bodies, minX, cy, (height - CONTACT_LIP) / 2, RAIL_WIDTH, len, height - CONTACT_LIP)
    box(bodies, maxX, cy, (height - CONTACT_LIP) / 2, RAIL_WIDTH, len, height - CONTACT_LIP)
    const bridge = Math.min(1.5, len / 3)
    for (const y of [y0 + bridge / 2, y1 - bridge / 2]) {
      box(bodies, (minX + maxX) / 2, y, (height - CONTACT_LIP) / 2, maxX - minX + RAIL_WIDTH, bridge, height - CONTACT_LIP)
    }
  }
  for (const p of pads) box(contacts, p.x, p.y, height - 0.04, CONTACT + 0.12, CONTACT + 0.12, 0.08)
  return assemble("ic-socket", bodies, contacts, materials)
}

function assemble(name: string, bodies: THREE.BufferGeometry[], contacts: THREE.BufferGeometry[], materials: SocketMaterials): THREE.Group {
  const out = new THREE.Group()
  out.name = name
  out.userData.socketOverlay = true
  const merged = (list: THREE.BufferGeometry[]) => {
    if (!list.length) return null
    if (list.length === 1) return list[0]
    const g = mergeGeometries(list, false)
    if (g) {
      for (const one of list) one.dispose()
      return g
    }
    return list[0]
  }
  const body = merged(bodies)
  if (body) {
    const mesh = new THREE.Mesh(body, materials.body)
    mesh.name = `${name}-body`
    out.add(mesh)
  }
  const contact = merged(contacts)
  if (contact) {
    const mesh = new THREE.Mesh(contact, materials.contact)
    mesh.name = `${name}-contacts`
    out.add(mesh)
  }
  return out
}

/** The procedural socket under a model for its mount mode, or null when it needs none or has no through-hole pads. */
export function socketOverlay(model: Model3D, footprint: string, materials: SocketMaterials): THREE.Group | null {
  const mount = effectiveMount(model, footprint)
  if (mount !== "female_socket" && mount !== "ic_socket") return null
  const pads = throughHolePads(footprint)
  if (!pads.length) return null
  if (mount === "ic_socket") {
    if (!isDipFootprint(footprint)) return null
    return dipOverlay(pads, mountLift(mount), materials)
  }
  return femaleOverlay(pads, mountLift(mount), materials)
}

