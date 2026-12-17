import { applyChanges } from "@cherryblossom/project-changes"
import { describe, expect, it } from "vitest"
import { runTool } from "../src/ai/tools"
import { ratsnestPaths } from "../src/editor/pcb/boardPaths"
import { computeConnectivity } from "../src/model/connectivity"
import { addNetClass, assignNet, renameNetClass, setClassPatterns } from "../src/model/netClasses"
import {
  netColorSource,
  netLooks,
  netLooksById,
  parseNetColor,
  ratsnestHiddenBy,
  renameNetLooks,
  setClassColor,
  setClassRatsnest,
  setNetColor,
  setNetRatsnest,
  showAllRatsnest,
  shownRatsnest,
} from "../src/model/netColors"
import { analyzePcb } from "../src/model/pcb"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import { DEFAULT_RULES, normalizeRules } from "../src/model/rules"
import { renameNets } from "../src/model/tidy"
import type { DesignRules, Project } from "../src/model/types"
import { keptContext } from "../src/model/zoneKeep"
import { projectChanges } from "../src/store/changes"
import { built } from "./built"

const rules = (extra: Partial<DesignRules> = {}): DesignRules => ({ ...DEFAULT_RULES, ...extra })
/** Rules with a Power class holding VBAT and 5V by name and every net named V* by pattern. */
const withPower = (r: DesignRules = rules()) => setClassPatterns(assignNet(assignNet(addNetClass(r, "Power"), "VBAT", "Power"), "5V", "Power"), "Power", ["V*"])

describe("a net's colour", () => {
  it("is its own, else its class's, else none (the layer's)", () => {
    let r = withPower()
    expect(netLooks(r).colorOf("VBAT")).toBeNull()
    r = setClassColor(r, "Power", "#ff922b")
    // By name and by pattern, the class's colour.
    expect(netLooks(r).colorOf("VBAT")).toBe("#ff922b")
    expect(netLooks(r).colorOf("VREF")).toBe("#ff922b")
    expect(netColorSource(r, "VBAT")).toEqual({ color: "#ff922b", from: "class", className: "Power" })
    // A net's own wins over its class's.
    r = setNetColor(r, "VBAT", "#4dabf7")
    expect(netLooks(r).colorOf("VBAT")).toBe("#4dabf7")
    expect(netColorSource(r, "VBAT")).toEqual({ color: "#4dabf7", from: "net" })
    expect(netLooks(r).colorOf("5V")).toBe("#ff922b")
    // A net in no class with no colour of its own: the layer's.
    expect(netLooks(r).colorOf("SDA")).toBeNull()
    expect(netLooks(r).colorOf(null)).toBeNull()
    // Taken away, it is its class's again; the class's taken away, the layer's.
    r = setNetColor(r, "VBAT", null)
    expect(netLooks(r).colorOf("VBAT")).toBe("#ff922b")
    r = setClassColor(r, "Power", null)
    expect(netLooks(r).colorOf("VBAT")).toBeNull()
    expect(r.netColors).toBeUndefined()
    expect(r.netClasses![0].color).toBeUndefined()
  })

  it("is a colour or nothing: hex in either length, or the name of an offered one, kept as lowercase #rrggbb", () => {
    expect(parseNetColor("#F80")).toBe("#ff8800")
    expect(parseNetColor("4DABF7")).toBe("#4dabf7")
    expect(parseNetColor("green")).toBe("#51cf66")
    for (const bad of ["", "red-ish", "#12345", "#gggggg", 7, null]) expect(parseNetColor(bad)).toBeNull()
    const r = rules()
    expect(setNetColor(r, "GND", "not a colour")).toBe(r)
    expect(setNetColor(r, "", "#ffffff")).toBe(r)
    expect(setClassColor(r, "No such class", "#ffffff")).toBe(r)
  })

  it("leaves a board with no colours exactly as it was drawn", () => {
    const looks = netLooks(rules())
    expect(looks.any).toBe(false)
    expect(netLooksById(rules(), [{ id: "n1", name: "GND" }]).color.size).toBe(0)
  })

  it("is found by the analysis's net ids, once for each rules", () => {
    const r = setNetColor(setClassColor(withPower(), "Power", "#ff922b"), "GND", "#51cf66")
    const byId = netLooksById(r, [
      { id: "a", name: "GND" },
      { id: "b", name: "VBAT" },
      { id: "c", name: "SDA" },
    ])
    expect([...byId.color]).toEqual([
      ["a", "#51cf66"],
      ["b", "#ff922b"],
    ])
    expect(netLooks(r)).toBe(netLooks(r))
  })
})

describe("a net's ratsnest", () => {
  const lines = [
    { netId: "a", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } },
    { netId: "b", a: { x: 0, y: 1 }, b: { x: 1, y: 1 } },
    { netId: "c", a: { x: 0, y: 2 }, b: { x: 1, y: 2 } },
  ]
  const nets = [
    { id: "a", name: "GND" },
    { id: "b", name: "VBAT" },
    { id: "c", name: "SDA" },
  ]

  it("is drawn unless the net or its class hides it", () => {
    let r = withPower()
    expect(shownRatsnest(lines, netLooksById(r, nets))).toBe(lines)
    r = setNetRatsnest(r, "GND", false)
    expect(r.hiddenRatsnest).toEqual(["GND"])
    expect(shownRatsnest(lines, netLooksById(r, nets)).map((l) => l.netId)).toEqual(["b", "c"])
    expect(ratsnestHiddenBy(r, "GND")).toEqual({ by: "net" })
    r = setClassRatsnest(r, "Power", false)
    expect(shownRatsnest(lines, netLooksById(r, nets)).map((l) => l.netId)).toEqual(["c"])
    expect(ratsnestHiddenBy(r, "VBAT")).toEqual({ by: "class", className: "Power" })
    // The net's own switch does not show what its class hides; the class does.
    expect(netLooks(setNetRatsnest(r, "VBAT", true)).ratsnestShown("VBAT")).toBe(false)
    r = setClassRatsnest(r, "Power", true)
    expect(netLooks(r).ratsnestShown("VBAT")).toBe(true)
    expect(r.netClasses![0].hideRatsnest).toBeUndefined()
    r = setNetRatsnest(r, "GND", true)
    expect(r.hiddenRatsnest).toBeUndefined()
  })

  it("is shown again for every net and class at once", () => {
    const r = showAllRatsnest(setClassRatsnest(setNetRatsnest(setNetRatsnest(withPower(), "GND", false), "SDA", false), "Power", false))
    expect(r.hiddenRatsnest).toBeUndefined()
    expect(r.netClasses!.some((c) => c.hideRatsnest)).toBe(false)
    expect(shownRatsnest(lines, netLooksById(r, nets))).toBe(lines)
  })

  it("is drawn as one path for each colour, the lit net's over the rest", () => {
    const colorOf = (id: string) => (id === "a" ? "#51cf66" : null)
    const out = ratsnestPaths(lines, 0.1, colorOf, "c") as { key: string; props: { d: string; stroke: string } }[]
    expect(out.map((p) => p.props.stroke)).toEqual(["#51cf66", "rgba(255,255,255,0.72)", "#ffffff"])
    expect(out[2].props.d).toBe("M0,2L1,2")
  })
})

describe("net colours in the project", () => {
  const p = built("esp32-robot")
  const coloured = (q: Project): Project => {
    let r = addNetClass(q.rules, "Bus")
    r = assignNet(assignNet(r, "I2C_SDA", "Bus"), "I2C_SCL", "Bus")
    r = setClassRatsnest(setClassColor(r, "Bus", "#b197fc"), "Bus", false)
    r = setNetRatsnest(setNetColor(setNetColor(r, "GND", "#51cf66"), "VBAT", "#ff922b"), "GND", false)
    return { ...q, rules: r }
  }
  const META = { id: p.id, createdAt: p.createdAt, updatedAt: p.updatedAt }

  it("are saved and read back as they were", () => {
    const q = coloured(p)
    const back = parseProjectFile(serializeProject(q), META)
    expect(back.rules.netColors).toEqual({ GND: "#51cf66", VBAT: "#ff922b" })
    expect(back.rules.hiddenRatsnest).toEqual(["GND"])
    expect(back.rules.netClasses?.find((c) => c.name === "Bus")).toMatchObject({ color: "#b197fc", hideRatsnest: true, nets: ["I2C_SDA", "I2C_SCL"] })
    // A file without them reads as one without them.
    const plain = parseProjectFile(serializeProject(p), META)
    expect(plain.rules.netColors).toBeUndefined()
    expect(plain.rules.hiddenRatsnest).toBeUndefined()
  })

  it("drop what is not a colour or a net name when read", () => {
    const r = normalizeRules({ ...DEFAULT_RULES, netColors: { GND: "#ABC", SIG: "teal-ish", "": "#ffffff" } as Record<string, string>, hiddenRatsnest: ["B", "A", "A", "", 3] as unknown as string[], netClasses: [{ name: "X", nets: [], color: "nope", hideRatsnest: "yes" } as never] })
    expect(r.netColors).toEqual({ GND: "#aabbcc" })
    expect(r.hiddenRatsnest).toEqual(["A", "B"])
    expect(r.netClasses?.[0].color).toBeUndefined()
    expect(r.netClasses?.[0].hideRatsnest).toBeUndefined()
  })

  it("travel to the stored file as an edit, as a whole write of it has them", () => {
    const q = coloured(p)
    const file = JSON.parse(serializeProject(p))
    file.project = applyChanges(file.project, projectChanges(p, q))
    const synced = parseProjectFile(JSON.stringify(file), META)
    expect(synced.rules.netColors).toEqual(q.rules.netColors)
    expect(synced.rules.hiddenRatsnest).toEqual(q.rules.hiddenRatsnest)
    expect(synced.rules.netClasses).toEqual(q.rules.netClasses)
    // One net's colour changed travels as that colour alone.
    const r = { ...q, rules: setNetColor(q.rules, "VBAT", "#4dabf7") }
    const changes = projectChanges(q, r)
    expect(changes).toHaveLength(1)
    expect(JSON.stringify(changes[0])).toContain("netColors")
  })

  it("follow a net that is renamed, and a class that is", () => {
    const q = coloured(p)
    const renamed = renameNets(q, { GND: "GROUND" })
    expect(renamed.rules.netColors).toEqual({ GROUND: "#51cf66", VBAT: "#ff922b" })
    expect(renamed.rules.hiddenRatsnest).toEqual(["GROUND"])
    expect(renameNetLooks(q.rules, { SDA: "DATA" })).toBe(q.rules)
    const r = renameNetClass(q.rules, "Bus", "I2C")
    expect(netLooks(r).colorOf("I2C_SDA")).toBe("#b197fc")
  })

  it("change nothing a pour's kept fill reads: colouring a class or hiding its ratsnest refills no pour", () => {
    const q: Project = { ...p, rules: assignNet(addNetClass(p.rules, "Bus"), "I2C_SDA", "Bus") }
    const sig = (x: Project) => keptContext(x, [], () => null, () => null).sigOf(x.zones[0])
    const looked: Project = { ...q, rules: setClassRatsnest(setClassColor(setNetColor(q.rules, "GND", "#51cf66"), "Bus", "#b197fc"), "Bus", false) }
    expect(sig(looked)).toBe(sig(q))
    // A change the fill does read still changes it.
    expect(sig({ ...q, rules: { ...q.rules, netClasses: q.rules.netClasses!.map((c) => ({ ...c, clearance: 0.5 })) } })).not.toBe(sig(q))
  })

  it("leave the board's checks and copper as they were", () => {
    const q = coloured(p)
    const a = analyzePcb(p, computeConnectivity(p))
    const b = analyzePcb(q, computeConnectivity(q))
    expect(b.violations.length).toBe(a.violations.length)
    expect(b.ratsnest.length).toBe(a.ratsnest.length)
  })
})

describe("Sakura's edit_net colours a net", () => {
  const p = built("esp32-robot")

  it("by a name or a hex code, and takes it away with none", () => {
    const one = runTool(p, "edit_net", { net: "GND", color: "green" })
    expect(one.isError).toBeFalsy()
    expect(one.project.rules.netColors).toEqual({ GND: "#51cf66" })
    expect(one.result).toMatch(/GND/)
    const two = runTool(one.project, "edit_net", { net: "VBAT", color: "#FF922B" })
    expect(two.project.rules.netColors).toEqual({ GND: "#51cf66", VBAT: "#ff922b" })
    const none = runTool(two.project, "edit_net", { net: "GND", color: "none" })
    expect(none.project.rules.netColors).toEqual({ VBAT: "#ff922b" })
  })

  it("refuses what is not a colour, and changes nothing", () => {
    const bad = runTool(p, "edit_net", { net: "GND", color: "sparkly" })
    expect(bad.isError).toBe(true)
    expect(bad.project).toBe(p)
  })

  it("shows or hides its ratsnest", () => {
    const hidden = runTool(p, "edit_net", { net: "GND", ratsnest: "hide" })
    expect(hidden.isError).toBeFalsy()
    expect(hidden.project.rules.hiddenRatsnest).toEqual(["GND"])
    expect(runTool(hidden.project, "edit_net", { net: "GND", ratsnest: "show" }).project.rules.hiddenRatsnest).toBeUndefined()
  })

  it("says what the board draws when the net's class has a colour or hides its ratsnest", () => {
    const classed = { ...p, rules: setClassRatsnest(setClassColor(withPower(p.rules), "Power", "yellow"), "Power", false) }
    const own = runTool(classed, "edit_net", { net: "VBAT", color: "red" }).project
    const cleared = runTool(own, "edit_net", { net: "VBAT", color: "none" })
    expect(cleared.project.rules.netColors).toBeUndefined()
    expect(cleared.result).toMatch(/class Power's yellow/)
    expect(cleared.result).not.toMatch(/layers' colours/)
    const shown = runTool(classed, "edit_net", { net: "VBAT", ratsnest: "show" })
    expect(shown.result).toMatch(/still hides the ratsnest of VBAT: its class Power/)
    expect(netLooks(shown.project.rules).ratsnestShown("VBAT")).toBe(false)
  })

  it("colours several nets in one call", () => {
    const out = runTool(p, "edit_net", { nets: [{ net: "GND", color: "blue" }, { net: "VBAT", ratsnest: "hide" }] })
    expect(out.isError).toBeFalsy()
    expect(out.project.rules.netColors).toEqual({ GND: "#4dabf7" })
    expect(out.project.rules.hiddenRatsnest).toEqual(["VBAT"])
  })
})
