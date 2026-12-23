import { beforeEach, describe, expect, it } from "vitest"
import { activate, defaultLayout, dockApi, moveTab, openTab, readLayout, readLayouts, removeTab, useDock, type DockLayout } from "../src/store/dock"
import { uiApi } from "../src/store/uiStore"

// The right panel: one strip of tool panel tabs, never split, one strip per view (`store/dock.ts`).

const s = (...tabs: DockLayout["tabs"]): DockLayout => ({ tabs, active: tabs[0] })

/** A strip as text: its tabs, the shown one starred. */
function shape(l: DockLayout | null): string {
  if (!l) return "-"
  return l.tabs.map((t) => (t === l.active ? `*${t}` : t)).join(",")
}

describe("the right panel's strip", () => {
  it("starts per view: the PCB's layers, nets, rules, copper and board as tabs beside Properties; the schematic's nets and simulation; 3D on Fabrication", () => {
    expect(shape(defaultLayout("pcb"))).toBe("*inspect,layers,nets,rules,copper,board")
    expect(shape(defaultLayout("schematic"))).toBe("*inspect,nets,simulate")
    expect(shape(defaultLayout("3d"))).toBe("inspect,board,*fab")
  })

  it("moves a tab along the strip, counted before it leaves its place, and shows it", () => {
    const base = s("inspect", "layers", "nets", "rules")
    expect(shape(moveTab(base, "rules", 1))).toBe("inspect,*rules,layers,nets")
    expect(shape(moveTab(base, "inspect", 3))).toBe("layers,nets,*inspect,rules")
    expect(shape(moveTab(base, "layers"))).toBe("inspect,nets,rules,*layers")
  })

  it("closes a tab, showing its neighbour; the last tab closes the panel", () => {
    const base = s("inspect", "layers", "nets")
    expect(shape(removeTab(base, "nets"))).toBe("*inspect,layers")
    expect(shape(removeTab(base, "inspect"))).toBe("*layers,nets")
    expect(shape(removeTab({ ...base, active: "nets" }, "nets"))).toBe("inspect,*layers")
    expect(removeTab(s("inspect"), "inspect")).toBeNull()
  })

  it("opens a closed tab in its place among the others, and shows an open one", () => {
    expect(shape(openTab(s("inspect", "nets", "board"), "rules"))).toBe("inspect,nets,*rules,board")
    expect(shape(openTab(s("nets", "board"), "inspect"))).toBe("*inspect,nets,board")
    expect(shape(openTab(s("inspect"), "history"))).toBe("inspect,*history")
    expect(shape(openTab(null, "simulate"))).toBe("*simulate")
    expect(shape(openTab(s("inspect", "nets"), "nets"))).toBe("inspect,*nets")
    expect(activate(s("inspect"), "nets")).toEqual(s("inspect"))
  })

  it("reads a stored strip leniently: unknown and repeated tabs (the views, Parts, Sakura, Rule checks) dropped", () => {
    expect(shape(readLayout({ tabs: ["schematic", "inspect", "parts", "nets", "inspect", "sakura", "checks"], active: "nope" }))).toBe("*inspect,nets")
    expect(shape(readLayout({ tabs: ["nets", "layers"], active: "layers" }))).toBe("nets,*layers")
    expect(readLayout({ tabs: ["parts"] })).toBeNull()
    // A layout of groups in rows and columns, as kept before, is no strip.
    expect(readLayout({ kind: "split", dir: "col", children: [{ kind: "group", tabs: ["inspect"] }] })).toBeNull()
    expect(readLayout("junk")).toBeNull()
  })

  it("reads every view's strip: a view missing opens on its default, one stored with every tab closed stays closed", () => {
    const read = readLayouts({ pcb: { tabs: ["nets", "layers"], active: "layers" }, "3d": null })
    expect(shape(read.pcb)).toBe("nets,*layers")
    expect(shape(read.schematic)).toBe("*inspect,nets,simulate")
    expect(read["3d"]).toBeNull()
    expect(Object.values(readLayouts("junk")).map(shape)).toEqual(["*inspect,nets,simulate", "*inspect,layers,nets,rules,copper,board", "inspect,board,*fab"])
  })
})

describe("the right panel per view", () => {
  beforeEach(() => {
    dockApi().resetLayouts()
    dockApi().showView("schematic")
  })

  it("keeps a strip for each view: a tab closed on the PCB is still open on the schematic", () => {
    dockApi().showView("pcb")
    dockApi().close("nets")
    expect(shape(useDock.getState().layout)).toBe("*inspect,layers,rules,copper,board")
    dockApi().showView("schematic")
    expect(shape(useDock.getState().layout)).toBe("*inspect,nets,simulate")
    dockApi().showView("pcb")
    expect(shape(useDock.getState().layout)).toBe("*inspect,layers,rules,copper,board")
  })

  it("follows the editor's view, and Reset layout puts every view back", () => {
    uiApi().setView("3d")
    expect(useDock.getState().view).toBe("3d")
    expect(shape(useDock.getState().layout)).toBe("inspect,board,*fab")
    dockApi().setLayout(null)
    uiApi().setView("schematic")
    expect(shape(useDock.getState().layout)).toBe("*inspect,nets,simulate")
    dockApi().resetLayouts()
    expect(shape(useDock.getState().layouts["3d"])).toBe("inspect,board,*fab")
  })

  it("brings Properties in front for a selection, and back to the tab it covered once nothing is selected", () => {
    dockApi().showView("pcb")
    dockApi().reveal("layers")
    dockApi().peekInspect()
    expect(useDock.getState().layout!.active).toBe("inspect")
    // A second pick keeps the tab to go back to.
    dockApi().peekInspect()
    dockApi().endPeek()
    expect(useDock.getState().layout!.active).toBe("layers")
    // A tab picked meanwhile is where the user is: nothing to go back to.
    dockApi().peekInspect()
    dockApi().reveal("rules")
    dockApi().endPeek()
    expect(useDock.getState().layout!.active).toBe("rules")
    dockApi().reveal("inspect")
    dockApi().endPeek()
    expect(useDock.getState().layout!.active).toBe("inspect")
  })
})
