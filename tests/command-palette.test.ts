import { beforeEach, describe, expect, it } from "vitest"
import { DRAW_TOOL_KEYS } from "../src/editor/pcb/shapeEditing"
import { setCopperLayerCount } from "../src/model/layerOps"
import { copperLayers } from "../src/model/stack"
import { addComponent, createProject } from "../src/model/ops"
import type { Project } from "../src/model/types"
import { availableCommands, buildCommands, GROUPS, matchCommand, matchToken, paletteSections, pushRecent, RECENT_SHOWN, type Command, type CommandContext } from "../src/panels/commands"
import { useProjectStore } from "../src/store/projectStore"
import { uiApi, useUi } from "../src/store/uiStore"

/** A board with three placed parts, the ids of them in order. */
function board(): { project: Project; ids: string[] } {
  let project = createProject("palette")
  const ids: string[] = []
  for (const [x, y] of [
    [0, 0],
    [6, 3],
    [14, -2],
  ]) {
    const added = addComponent(project, "resistor", { sch: { x: 0, y: 0 }, pcb: { x, y, rot: 0, side: "top", placed: true } })
    project = added.project
    ids.push(added.component.id)
  }
  return { project, ids }
}

const ctxOf = (project: Project | null, more: Partial<CommandContext> = {}): CommandContext => ({ view: "pcb", project, selection: [], viewer: false, parts: [], ...more })
const ids = (commands: Command[]) => commands.map((c) => c.id)
const byId = (commands: Command[], id: string) => commands.find((c) => c.id === id)
const cmd = (id: string, label: string, group: string, more: Partial<Command> = {}): Command => ({ id, label, group, run: () => {}, ...more })

describe("matching a query", () => {
  it("prefers the start of a word, then anywhere in it, then its letters in order", () => {
    const prefix = matchToken("keep", "Draw keepout")
    const inside = matchToken("eep", "Draw keepout")
    const spread = matchToken("dk", "Draw keepout")
    expect(prefix && inside && spread).toBeTruthy()
    expect(prefix!.score).toBeGreaterThan(inside!.score)
    expect(inside!.score).toBeGreaterThan(spread!.score)
    // The letters in order go to the starts of words where they can: D(raw) k(eepout).
    expect(spread!.positions).toEqual([0, 5])
    expect(prefix!.positions).toEqual([5, 6, 7, 8])
    expect(matchToken("zq", "Draw keepout")).toBeNull()
    expect(matchToken("ROUTE", "Route trace")!.positions).toEqual([0, 1, 2, 3, 4])
  })

  it("needs every word of the query, from the label, a keyword or the heading", () => {
    const pour = cmd("p", "Pour GND on Top", "Copper", { keywords: ["plane", "fill"] })
    expect(matchCommand("pour top", pour)).not.toBeNull()
    expect(matchCommand("fill gnd", pour)).not.toBeNull()
    expect(matchCommand("copper top", pour)).not.toBeNull()
    expect(matchCommand("pour bottom", pour)).toBeNull()
    // Only the label's characters are lit.
    expect(matchCommand("fill top", pour)!.positions).toEqual([12, 13, 14])
    // A label beats a keyword.
    const label = matchCommand("plane", cmd("a", "Pours and planes", "Settings"))!
    const keyword = matchCommand("plane", pour)!
    expect(label.score).toBeGreaterThan(keyword.score)
  })
})

describe("the palette's list", () => {
  const commands = [
    cmd("route", "Route trace", "Tools", { shortcut: "W" }),
    cmd("via", "Place via", "Tools", { shortcut: "V" }),
    cmd("ratsnest", "Hide ratsnest", "Show"),
    cmd("thermal", "Thermal relief", "Settings", { searchOnly: true, keywords: ["spokes"] }),
    cmd("export", "Export files", "Panels", { keywords: ["gerber"] }),
    cmd("rules", "Design rules", "Settings", { keywords: ["drc", "clearance"] }),
  ]

  it("lists the recent commands first with nothing typed, then each heading in its order, without the search-only ones", () => {
    const sections = paletteSections(commands, "", ["export", "gone", "route"])
    expect(sections.map((s) => s.title)).toEqual(["Recent", "Tools", "Show", "Settings"])
    expect(sections[0].items.map((i) => i.command.id)).toEqual(["export", "route"])
    expect(sections.flatMap((s) => s.items.map((i) => i.command.id))).not.toContain("thermal")
    expect(sections.flatMap((s) => s.items).filter((i) => i.command.id === "route")).toHaveLength(1)
    expect(GROUPS.indexOf("Tools")).toBeLessThan(GROUPS.indexOf("Settings"))
    // No more than a handful of recent ones.
    const many = Array.from({ length: 9 }, (_, i) => cmd(`c${i}`, `Command ${i}`, "Tools"))
    expect(paletteSections(many, "", many.map((c) => c.id))[0].items).toHaveLength(RECENT_SHOWN)
  })

  it("ranks the matches best first under their headings, search-only ones included", () => {
    const sections = paletteSections(commands, "the", [])
    expect(sections[0].items[0].command.id).toBe("thermal")
    expect(paletteSections(commands, "gerber", [])[0].items[0].command.id).toBe("export")
    expect(paletteSections(commands, "drc", [])[0].items[0].command.id).toBe("rules")
    expect(paletteSections(commands, "xyz", [])).toEqual([])
    // A recent command goes ahead of an equal match.
    const two = [cmd("a", "Pour GND on Top", "Copper"), cmd("b", "Pour GND on Bottom", "Copper")]
    expect(paletteSections(two, "pour gnd", [])[0].items[0].command.id).toBe("a")
    expect(paletteSections(two, "pour gnd", ["b"])[0].items[0].command.id).toBe("b")
  })

  it("keeps the recent commands newest first, each once", () => {
    expect(pushRecent(["a", "b", "c"], "b")).toEqual(["b", "a", "c"])
    expect(pushRecent(["a", "b"], "c", 2)).toEqual(["c", "a"])
  })
})

describe("the commands", () => {
  beforeEach(() => {
    useUi.setState({ view: "pcb", pcbTool: "select", activeLayer: "top", selection: [] })
    uiApi().updateSettings({ pcbGrid: 0.25, units: "mm" })
  })

  it("offers every PCB tool with its key on the PCB, and only Select to a viewer", () => {
    const { project } = board()
    const all = availableCommands(ctxOf(project))
    const keys = Object.fromEntries(all.filter((c) => c.id.startsWith("pcb-tool-")).map((c) => [c.id.slice("pcb-tool-".length), c.shortcut]))
    expect(keys).toEqual({ select: "S", route: "W", via: "V", zone: "Z", keepout: "K", placement: "J", ...DRAW_TOOL_KEYS, slot: "O", dimension: "M", text: "T" })
    expect(keys.polygon).toBe("⇧P")
    const viewer = availableCommands(ctxOf(project, { viewer: true }))
    expect(ids(viewer).filter((id) => id.startsWith("pcb-tool-"))).toEqual(["pcb-tool-select"])
    expect(ids(viewer)).not.toContain("pcb-autoroute")
    expect(ids(viewer)).toContain("panel-checks")
    // The schematic's tools are the schematic's.
    expect(ids(all).some((id) => id.startsWith("sch-tool-"))).toBe(false)
    const sch = availableCommands(ctxOf(project, { view: "schematic" }))
    expect(ids(sch)).toEqual(expect.arrayContaining(["sch-tool-wire", "sch-tool-label", "sch-tool-bus", "sch-tidy", "view-pcb", "view-3d"]))
    expect(ids(sch)).not.toContain("view-schematic")
    expect(ids(sch).some((id) => id.startsWith("pcb-"))).toBe(false)
  })

  it("has a layer for each copper layer of the board, the active one checked, and keeps the far ones for a search", () => {
    const { project } = board()
    const six = setCopperLayerCount(project, 6).project
    useUi.setState({ activeLayer: "in1" })
    const layers = availableCommands(ctxOf(six)).filter((c) => /^pcb-layer-(top|bottom|in\d+)$/.test(c.id))
    expect(layers.map((c) => c.label)).toEqual(["Work on Top", "Work on Inner 1", "Work on Inner 2", "Work on Inner 3", "Work on Inner 4", "Work on Bottom"])
    expect(layers.filter((c) => c.checked).map((c) => c.id)).toEqual(["pcb-layer-in1"])
    expect(layers.filter((c) => !c.searchOnly).map((c) => c.id)).toEqual(["pcb-layer-top", "pcb-layer-in1", "pcb-layer-in2"])
  })

  it("aligns two parts or more, distributes three or more", () => {
    const { project, ids: parts } = board()
    const align = (n: number) => ids(availableCommands(ctxOf(project, { parts: parts.slice(0, n) }))).filter((id) => id.startsWith("pcb-align-") || id.startsWith("pcb-distribute-"))
    expect(align(1)).toEqual([])
    expect(align(2)).toEqual(["pcb-align-left", "pcb-align-right", "pcb-align-top", "pcb-align-bottom", "pcb-align-centerX", "pcb-align-centerY"])
    expect(align(3)).toContain("pcb-distribute-x")
  })

  it("runs what the keys and menus run", () => {
    const { project, ids: parts } = board()
    useProjectStore.getState().open(project)
    useUi.setState({ selection: parts.map((id) => `c:${id}`) })
    const ctx = ctxOf(project, { parts })
    const commands = buildCommands(ctx)
    byId(commands, "pcb-tool-route")!.run(ctx)
    expect(useUi.getState().pcbTool).toBe("route")
    byId(commands, "pcb-grid-0.127")!.run(ctx)
    expect(useUi.getState().settings.pcbGrid).toBe(0.127)
    expect(byId(buildCommands(ctx), "pcb-grid-0.127")!.label).toBe("Snap grid 5 mil")
    expect(byId(buildCommands(ctx), "pcb-grid-0.127")!.checked).toBe(true)
    byId(commands, "pcb-align-bottom")!.run(ctx)
    const ys = useProjectStore.getState().project!.components.map((c) => c.pcb.y)
    expect(new Set(ys).size).toBe(1)
    // One undo step.
    useProjectStore.getState().undo()
    expect(useProjectStore.getState().project!.components.map((c) => c.pcb.y)).toEqual([0, 3, -2])
    byId(commands, "dialog-export")!.run(ctx)
    expect(useUi.getState().exportOpen).toBe(true)
    useUi.setState({ exportOpen: false })
  })

  it("copies, duplicates and pastes on the schematic as ⌘C, ⌘D and ⌘V do there, from the same Edit menu as the board's", () => {
    const { project, ids: parts } = board()
    useProjectStore.getState().open(project)
    useUi.setState({ view: "schematic", sheet: "", selection: [] })
    const none = ctxOf(project, { view: "schematic" })
    expect(ids(availableCommands(none))).not.toContain("sch-copy")
    expect(ids(availableCommands(none))).not.toContain("sch-paste")
    useUi.setState({ selection: [`c:${parts[0]}`] })
    const ctx = ctxOf(project, { view: "schematic", selection: [`c:${parts[0]}`] })
    const on = ids(availableCommands(ctx))
    expect(on).toEqual(expect.arrayContaining(["sch-copy", "sch-duplicate"]))
    expect(on.some((id) => /^pcb-(copy|duplicate|paste)$/.test(id))).toBe(false)
    byId(buildCommands(ctx), "sch-duplicate")!.run(ctx)
    expect(useProjectStore.getState().project!.components).toHaveLength(4)
    expect(ids(availableCommands(ctx))).toContain("sch-paste")
    byId(buildCommands(ctx), "sch-paste")!.run(ctx)
    expect(useProjectStore.getState().project!.components).toHaveLength(5)
    // A viewer copies but changes nothing.
    const viewer = ids(availableCommands({ ...ctx, viewer: true }))
    expect(viewer).toContain("sch-copy")
    expect(viewer).not.toContain("sch-paste")
    expect(viewer).not.toContain("sch-duplicate")
    useUi.setState({ view: "pcb", selection: [] })
  })

  it("says what a layer template with fewer layers deleted, as the Inspector warns before it", () => {
    const { project } = board()
    const six = setCopperLayerCount(project, 6).project
    const traced = { ...six, traces: [...six.traces, { id: "t-in3", layer: "in3" as const, width: 0.2, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] }] }
    useProjectStore.getState().open(traced)
    const ctx = ctxOf(traced)
    byId(buildCommands(ctx), "copper-template-4-sgps")!.run(ctx)
    expect(copperLayers(useProjectStore.getState().project!.board)).toHaveLength(4)
    expect(useUi.getState().notice?.text).toMatch(/^4 layers: .*Deleted what was on the layers that went: 1 trace\. Undo brings it back$/)
    useProjectStore.getState().undo()
    expect(useProjectStore.getState().project!.traces.some((t) => t.id === "t-in3")).toBe(true)
  })
})
