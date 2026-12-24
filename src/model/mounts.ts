import { getFootprint } from "./footprints"
import type { FootprintDef, Model3D, ModelMount, PadDef } from "./types"

// Mounting modes for 3D models (`Model3D.mount`): how the model sits on the board beyond its
// offset and rotation. The placement math is in `editor/three/files/placement.ts`; the
// procedural socket bodies are in `editor/three/socketGeometry.ts`.

export const MODEL_MOUNTS: readonly ModelMount[] = ["pins_under", "pins_over", "female_socket", "ic_socket"]

/** Standard 2.54 mm female header height above the board (0.335 in stacking header, e.g. SSQ-1xN). */
export const FEMALE_SOCKET_HEIGHT_MM = 8.5

/** Standard through-hole DIP IC socket body height (0.200 in, e.g. 3M 4808 series). */
export const IC_SOCKET_HEIGHT_MM = 5.08

/** The mount mode of a model; absent means pins under. */
export const mountOf = (m: Pick<Model3D, "mount">): ModelMount => m.mount ?? "pins_under"

/** Whether a model already includes the mounted pose and needs no mount transform or procedural socket. */
export const isPreMounted = (m: Pick<Model3D, "preMounted">): boolean => m.preMounted === true

/** How far a mount mode lifts the model above the board top, in mm. */
export function mountLift(mount: ModelMount): number {
  if (mount === "female_socket") return FEMALE_SOCKET_HEIGHT_MM
  if (mount === "ic_socket") return IC_SOCKET_HEIGHT_MM
  return 0
}

/** Whether a footprint is a through-hole DIP package (`dip8`, `dip14_w15.24mm`, ...). */
export function isDipFootprint(footprint: string): boolean {
  return /^dip\d+(?:_w[\d.]+mm)?$/i.test(footprint)
}

/** Plated through-hole pads with a drill and a pin: what socket strips and IC sockets hold. */
export function throughHolePads(footprint: string): PadDef[] {
  let def: FootprintDef
  try {
    def = getFootprint(footprint)
  } catch {
    return []
  }
  return def.pads.filter((p) => p.layer === "through" && (p.holeDiameter ?? 0) > 0 && p.plated !== false && !!p.pin)
}

/** The footprint frames a mounted model can use its mode on. */
export function footprintSupportsMount(footprint: string, mount: ModelMount): boolean {
  if (mount === "pins_under" || mount === "pins_over") return true
  if (mount === "ic_socket") return isDipFootprint(footprint)
  return throughHolePads(footprint).length > 0
}

/** The mount mode placement actually applies: a built-in pre-mounted variant or an unsupported mode is pins under. */
export function effectiveMount(model: Pick<Model3D, "mount" | "preMounted">, footprint?: string): ModelMount {
  if (isPreMounted(model)) return "pins_under"
  const mount = mountOf(model)
  if (mount === "pins_under") return mount
  if (footprint && !footprintSupportsMount(footprint, mount)) return "pins_under"
  return mount
}
