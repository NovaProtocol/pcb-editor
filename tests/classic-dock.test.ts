import { describe, expect, it } from "vitest"
import { defaultLayout, groupOf, groups, moveToGroup, openTab, readLayout, removeTab, splitGroup, type DockGroup, type DockNode } from "../src/store/classicDock"

// The classic layout's right panel: tool panel tabs in groups, groups in rows and columns (`store/classicDock.ts`).

const g = (id: string, ...tabs: DockGroup["tabs"]): DockGroup => ({ kind: "group", id, tabs, active: tabs[0] })
const row = (...children: DockNode[]): DockNode => ({ kind: "split", id: "r", dir: "row", children, sizes: children.map(() => 1 / children.length) })
const col = (...children: DockNode[]): DockNode => ({ kind: "split", id: "c", dir: "col", children, sizes: children.map(() => 1 / children.length) })

/** The layout as text: groups by their tabs, rows as [a | b], columns as [a / b]. */
function shape(n: DockNode | null): string {
  if (!n) return "-"
  if (n.kind === "group") return n.tabs.join(",")
  return `[${n.children.map(shape).join(n.dir === "row" ? " | " : " / ")}]`
}

describe("the right panel's layout", () => {
  it("starts with Inspect, Parts and Rule checks in one group", () => {
    expect(shape(defaultLayout())).toBe("inspect,parts,checks")
  })

  it("splits a group at an edge, going the way of the split it is in", () => {
    const base = col(g("a", "inspect", "parts"), g("b", "checks"))
    expect(shape(splitGroup(base, "parts", "a", "bottom"))).toBe("[inspect / parts / checks]")
    expect(shape(splitGroup(base, "parts", "a", "right"))).toBe("[[inspect | parts] / checks]")
    expect(shape(splitGroup(base, "checks", "a", "top"))).toBe("[checks / inspect,parts]")
    // A group's only tab can't split away from itself.
    expect(splitGroup(base, "checks", "b", "top")).toBe(base)
  })

  it("keeps the shares of a split summing to one", () => {
    const out = splitGroup(col(g("a", "inspect", "parts"), g("b", "checks")), "parts", "a", "bottom")!
    expect(out.kind === "split" && out.sizes.reduce((a, b) => a + b, 0)).toBeCloseTo(1)
    expect(out.kind === "split" && out.sizes[0]).toBeCloseTo(0.25)
  })

  it("moves a tab into a group, or within it, and drops the group it left empty", () => {
    const base = col(g("a", "inspect", "parts", "checks"), g("b", "history"))
    expect(shape(moveToGroup(base, "history", "a", 1))).toBe("inspect,history,parts,checks")
    // Within the group: before the tab at the index it had.
    expect(shape(moveToGroup(base, "inspect", "a", 2))).toBe("[parts,inspect,checks / history]")
    expect(shape(moveToGroup(base, "checks", "a", 0))).toBe("[checks,inspect,parts / history]")
    expect(groupOf(moveToGroup(base, "parts", "b"), "parts")!.active).toBe("parts")
  })

  it("closes a tab, showing its neighbour, and folds a split left with one group; the last tab closes the panel", () => {
    const base = row(g("a", "inspect", "parts"), g("b", "checks"))
    expect(shape(removeTab(base, "checks"))).toBe("inspect,parts")
    expect(groupOf(removeTab(base, "inspect"), "parts")!.active).toBe("parts")
    expect(removeTab(g("a", "inspect"), "inspect")).toBeNull()
  })

  it("opens a closed tab where it was, else in the first group, else as the whole panel", () => {
    const base = col(g("a", "inspect"), g("b", "parts"))
    expect(shape(openTab(base, "checks", "b"))).toBe("[inspect / parts,checks]")
    expect(shape(openTab(base, "checks"))).toBe("[inspect,checks / parts]")
    // A group that is gone is no place to go back to.
    expect(shape(openTab(base, "checks", "gone"))).toBe("[inspect,checks / parts]")
    expect(shape(openTab(null, "parts"))).toBe("parts")
    expect(groupOf(openTab(base, "parts"), "parts")!.active).toBe("parts")
  })

  it("reads a stored layout leniently: unknown, repeated and old tabs (the views, Sakura) dropped, empty groups gone", () => {
    const raw = {
      kind: "split",
      dir: "row",
      children: [{ kind: "group", tabs: ["schematic", "pcb", "3d"] }, { kind: "group", tabs: ["inspect", "nope", "parts"], active: "nope" }, { kind: "group", tabs: ["parts", "sakura"] }, { kind: "group", tabs: ["checks"] }],
      sizes: [5, 2, 1, "x"],
    }
    const read = readLayout(raw)!
    expect(shape(read)).toBe("[inspect,parts | checks]")
    expect(groups(read)[0].active).toBe("inspect")
    expect(read.kind === "split" && read.sizes[0]).toBeCloseTo(2 / 3)
    expect(readLayout("junk")).toBeNull()
  })
})
