import { pcbPads } from "../src/model/instances"
import { addComponent, createProject, labelPin, resolvePinSpec, updateComponent } from "../src/model/ops"
import type { NetClass, Project, Trace, Vec2 } from "../src/model/types"

// #433: a small routed board for the length tests: two nets of two resistors each, one straight track apiece.

/** The pad of a pin on the board. */
export const padOf = (p: Project, spec: string): Vec2 => {
  const [ref, pin] = spec.split(".")
  const pad = pcbPads(p.components.find((c) => c.ref === ref)!).find((x) => x.pin === pin)!
  return { x: pad.x, y: pad.y }
}

/**
 * Four 0603 resistors: R1.2 to R2.1 is CLK, a straight track 30 mm long along y = 0; R3.2 to R4.1 is DATA, along y = `dataY` (and longer by a jog when
 * `jog`). Every other pin is a net of its own, on no track.
 */
export function bus({ dataY = 6, clkY = 0, jog = 0, classes = [] as NetClass[] } = {}): Project {
  let p = createProject("tune")
  p = { ...p, board: { ...p.board, width: 60, height: 30 } }
  for (const [ref, x, y] of [["R1", 0, 0], ["R2", 10, 0], ["R3", 0, 10], ["R4", 10, 10]] as const) p = addComponent(p, "resistor", { ref, sch: { x, y, rot: 0 } }).project
  for (const [pin, net] of [["R1.1", "A"], ["R1.2", "CLK"], ["R2.1", "CLK"], ["R2.2", "B"], ["R3.1", "C"], ["R3.2", "DATA"], ["R4.1", "DATA"], ["R4.2", "D"]]) p = labelPin(p, resolvePinSpec(p, pin)!, net)
  const place = (q: Project, ref: string, x: number, y: number) => updateComponent(q, q.components.find((c) => c.ref === ref)!.id, { pcb: { x, y, rot: 0, side: "top", placed: true } })
  p = place(p, "R1", -16, clkY)
  p = place(p, "R2", 16, clkY)
  p = place(p, "R3", -16, dataY)
  p = place(p, "R4", 16, dataY)
  const clk = [padOf(p, "R1.2"), padOf(p, "R2.1")]
  const a = padOf(p, "R3.2")
  const b = padOf(p, "R4.1")
  const data = jog ? [a, { x: -5, y: a.y }, { x: -5, y: a.y + jog }, { x: 5, y: a.y + jog }, { x: 5, y: a.y }, b] : [a, b]
  const traces: Trace[] = [
    { id: "clk", layer: "top", width: 0.25, points: clk },
    { id: "data", layer: "top", width: 0.25, points: data },
  ]
  return { ...p, traces, rules: { ...p.rules, ...(classes.length ? { netClasses: classes } : {}) } }
}
