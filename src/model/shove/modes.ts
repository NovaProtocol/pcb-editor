/**
 * What a track drawn or dragged by hand does to other nets' copper in its way (KiCad's router modes, Altium's conflict resolution): `push`
 * shoves tracks and vias aside, going round what cannot move; `walk` goes round everything and pushes nothing; `ignore` goes where it is drawn.
 */
export type RouteMode = "push" | "walk" | "ignore"
export const ROUTE_MODES: RouteMode[] = ["push", "walk", "ignore"]
export const ROUTE_MODE_LABEL: Record<RouteMode, string> = { push: "Push", walk: "Walk around", ignore: "Ignore" }
export const ROUTE_MODE_HINT: Record<RouteMode, string> = {
  push: "Pushes other nets' tracks and vias aside, and goes round pads and locked copper",
  walk: "Goes round other nets' copper and moves nothing",
  ignore: "Goes where it is drawn; what it comes too near is shown, and the checks report it",
}
/** The mode after `m`, as ⇧R steps through them. */
export const nextRouteMode = (m: RouteMode): RouteMode => ROUTE_MODES[(ROUTE_MODES.indexOf(m) + 1) % ROUTE_MODES.length]
