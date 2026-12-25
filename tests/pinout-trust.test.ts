import { afterEach, describe, expect, it } from "vitest"
import { connectManagedAi } from "../src/ai/managedAi"
import { describeSource, verifyProjectParts } from "../src/ai/partTools"
import { executeTool, runTool } from "../src/ai/tools"
import { customPartId, registerProjectParts } from "../src/model/customParts"
import { addComponent, createProject } from "../src/model/ops"
import { movePinToPad } from "../src/model/padPins"
import { needsCheck, partFindings } from "../src/model/partChecks"
import { checkedText, clearChecked, contradictedBy, markChecked, pinoutSource, untrustedParts } from "../src/model/partTrust"
import { parseProjectFile, serializeProject } from "../src/model/projectFile"
import { draftOf, editPart } from "../src/model/projectParts"
import type { CustomPartSpec, PartSource, Project } from "../src/model/types"
import { PRODUCTION_PARTS } from "./fixtures/supplier/production"
import { recordedSource } from "./fixtures/supplier/source"

// Issue #230: a user whose part Sakura couldn't verify fixes its pins themselves and says they checked it, and Checks and
// Sakura take their word for it. And #297's mark: where a part's pinout came from, shown beside it, and clearable.

const draft = (source?: PartSource): Omit<CustomPartSpec, "id"> => ({
  name: "UJ20-C-V-G-SMT-P16-TR-66",
  description: "USB-C receptacle, vertical, waterproof",
  category: "Connectors",
  refPrefix: "J",
  footprint: "sot563",
  pins: "VBUS CC1 DP DN SBU1 GND".split(" ").map((name, i) => ({ number: String(i + 1), name })),
  props: { mpn: "UJ20-C-V-G-SMT-P16-TR-66" },
  ...(source && { source }),
})

function withPart(source?: PartSource): { project: Project; id: string } {
  const d = draft(source)
  const spec = { id: customPartId(d), ...d }
  let p: Project = { ...createProject("p"), parts: [spec] }
  registerProjectParts(p)
  p = addComponent(p, spec.id).project
  return { project: p, id: spec.id }
}

const memory: PartSource = { pins: "memory", land: "memory", note: "No supplier record for UJ20-C-V-G-SMT-P16-TR-66" }
const contradicted: PartSource = {
  pins: "memory",
  land: "memory",
  check: { at: "2026-11-02T00:00:00.000Z", lcsc: "C45343185", verdict: "contradicted", findings: ["pin 5 is CC2 there, SBU1 here."] },
}
const ME = { name: "Ada Lovelace", id: "user_ada" }

describe("I checked this", () => {
  it("clears a part's unverified finding for good, in Checks and in run_checks", () => {
    const { project, id } = withPart(memory)
    expect(partFindings(project)).toEqual([expect.objectContaining({ partId: id, severity: "warning", trust: true })])
    expect(runTool(project, "run_checks", {}).result).toMatch(/pinout and footprint not verified[\s\S]*Edit part > Pins/)
    const checked = markChecked(project, id, ME, new Date("2026-12-16T10:00:00Z"))
    expect(checked.parts![0].source!.verified).toEqual({ at: "2026-12-16T10:00:00.000Z", by: "Ada Lovelace", userId: "user_ada" })
    expect(partFindings(checked)).toEqual([])
    expect(untrustedParts(checked).size).toBe(0)
    expect(runTool(checked, "run_checks", {}).result).not.toMatch(/not verified|Edit part > Pins/)
    // The part keeps its id: a check says nothing about what it is.
    expect(checked.parts![0].id).toBe(id)
  })

  it("clears a supplier's contradiction too: the record is of another part than the user's own", () => {
    const { project, id } = withPart(contradicted)
    expect(partFindings(project)[0]).toMatchObject({ severity: "error", trust: true })
    expect(partFindings(markChecked(project, id, ME))).toEqual([])
  })

  it("names the supplier record it would overrule, so the editor asks first; none once checked or with no contradiction", () => {
    const { project, id } = withPart(contradicted)
    expect(contradictedBy(project.parts![0])).toBe("LCSC C45343185")
    expect(contradictedBy(markChecked(project, id, ME).parts![0])).toBeNull()
    expect(contradictedBy(withPart(memory).project.parts![0])).toBeNull()
  })

  it("is the user's word: verify_parts and the Checks button leave a checked part alone, unless asked for it", async () => {
    const { project, id } = withPart(memory)
    const checked = markChecked(project, id, ME)
    expect(needsCheck(project.parts![0])).toBe(true)
    expect(needsCheck(checked.parts![0])).toBe(false)
    const out = await verifyProjectParts(checked, recordedSource())
    expect(out.results.size + out.failed.size).toBe(0)
    expect(describeSource(checked.parts![0])).toBe("from memory; the user checked it against its datasheet (Ada Lovelace) and stands by it")
  })

  it("is taken back by Undo, and works on a part made before parts said where they came from", () => {
    const { project, id } = withPart()
    const checked = markChecked(project, id, null)
    expect(checked.parts![0].source).toEqual({ pins: "memory", land: "memory", verified: { at: expect.any(String) } })
    expect(partFindings(checked)).toEqual([])
    const undone = clearChecked(checked, id)
    expect(undone.parts![0].source).toEqual({ pins: "memory", land: "memory" })
    expect(partFindings(undone)).toHaveLength(1)
    expect(clearChecked(project, id)).toBe(project)
  })

  it("is kept in the project file, and a malformed one is dropped", () => {
    const { project, id } = withPart(memory)
    const checked = markChecked(project, id, ME)
    const back = parseProjectFile(serializeProject(checked), { id: "x" })
    expect(back.parts![0].source!.verified).toEqual(checked.parts![0].source!.verified)
    const raw = JSON.parse(serializeProject(checked))
    raw.project.parts[0].source.verified = { by: "nobody" }
    expect(parseProjectFile(JSON.stringify(raw), { id: "x" }).parts![0].source!.verified).toBeUndefined()
  })

  it("is of the pins it was given: changed in the part editor, they are checked again; a new name is not a new pinout", () => {
    const { project, id } = withPart(memory)
    const checked = markChecked(project, id, ME)
    const spec = checked.parts![0]
    const renamed = editPart(checked, id, { ...draftOf(spec), description: "USB-C, waterproof" })
    if (!renamed.ok) throw new Error(renamed.problems.join("; "))
    expect(renamed.project.parts![0].source!.verified).toBeDefined()
    const pins = movePinToPad(draftOf(spec).pins, "5", "2")
    const repinned = editPart(checked, id, { ...draftOf(spec), pins })
    if (!repinned.ok) throw new Error(repinned.problems.join("; "))
    expect(repinned.project.parts![0].source!.verified).toBeUndefined()
    expect(partFindings(repinned.project)).toHaveLength(1)
  })

  it("says who and when, and you for the user reading it or where the editor has no account", () => {
    const v = { at: "2026-12-16T10:00:00.000Z", by: "Ada Lovelace", userId: "user_ada" }
    expect(checkedText(v)).toBe("Checked against its datasheet by Ada Lovelace, 16 Dec 2026")
    expect(checkedText(v, "user_ada")).toBe("Checked against its datasheet by you, 16 Dec 2026")
    expect(checkedText({ at: v.at })).toBe("Checked against its datasheet by you, 16 Dec 2026")
  })
})

describe("where a part's pinout came from", () => {
  afterEach(() => connectManagedAi(null))

  const supplier: PartSource = { pins: "supplier", land: "supplier", supplier: { lcsc: "C2765186", mpn: "TYPE-C-31-M-12", confidence: "consensus", vendors: 2, fetchedAt: "" } }
  const kicad: PartSource = { pins: "database", land: "database", database: { origin: "kicad", key: "Connector_USB:USB_C_Receptacle", licence: "CC-BY-SA-4.0", attribution: "KiCad" } }

  it("names origins neutrally without a Sakura host", () => {
    connectManagedAi(null)
    expect(pinoutSource({ source: memory })).toEqual({ origin: "memory", label: "memory", detail: memory.note })
    expect(pinoutSource({})).toEqual({ origin: "memory", label: "memory" })
    expect(pinoutSource({ source: { ...memory, datasheet: { at: "x", lcsc: "C45343185", pages: [3, 4] } } })).toMatchObject({
      origin: "datasheet",
      detail: "Compared every pin with LCSC C45343185's datasheet, p. 3, 4",
    })
    expect(pinoutSource({ source: supplier })).toEqual({ origin: "supplier", label: "Supplier (LCSC C2765186)", detail: "supplier drawings agree" })
    expect(pinoutSource({ source: kicad })).toEqual({ origin: "database", label: "Parts database", detail: "KiCad library Connector_USB:USB_C_Receptacle" })
    expect(pinoutSource({ source: { ...supplier, pins: "user" } })).toMatchObject({ origin: "user", label: "Set by hand" })
  })

  it("keeps Sakura's wording on the desktop host with managed AI", () => {
    connectManagedAi({ getAccessToken: async () => "token-1" })
    expect(pinoutSource({ source: memory })).toEqual({ origin: "memory", label: "Sakura's memory", detail: memory.note })
    expect(pinoutSource({})).toEqual({ origin: "memory", label: "Sakura's memory" })
    expect(pinoutSource({ source: { ...memory, datasheet: { at: "x", lcsc: "C45343185", pages: [3, 4] } } })).toMatchObject({
      origin: "datasheet",
      detail: "Sakura compared every pin with LCSC C45343185's datasheet, p. 3, 4",
    })
  })
})

describe("the pad table: a pad's pin is picked there", () => {
  const pins = [
    { number: "1", name: "VBUS" },
    { number: "2", name: "CC1" },
    { number: "5", name: "SBU1" },
  ]
  it("moves a pin onto a pad, the pin that was there taking its old one", () => {
    expect(movePinToPad(pins, "5", "2")).toEqual([
      { number: "1", name: "VBUS" },
      { number: "5", name: "CC1" },
      { number: "2", name: "SBU1" },
    ])
  })
  it("moves a pin onto a free pad, leaving its old pad free", () => {
    expect(movePinToPad(pins, "7", "1")).toEqual([{ number: "7", name: "VBUS" }, pins[1], pins[2]])
  })
  it("changes nothing for the pin already there, or a pin that isn't the part's", () => {
    expect(movePinToPad(pins, "2", "2")).toBe(pins)
    expect(movePinToPad(pins, "2", "9")).toBe(pins)
  })
})

describe("Sakura points the user to the part editor, and builds their pinout when they ask", () => {
  const tps = PRODUCTION_PARTS.find((p) => p.name === "TPS61023")!
  const input = { name: tps.name, description: "boost", category: "Power", pins: tps.pins, footprint: "sot563" }
  const run = (call: object) => {
    const project = createProject("p")
    return executeTool(project, () => project, "create_part", call, { parts: recordedSource() })
  }
  const create = (more: object) => run({ ...input, ...more })

  it("a refused pinout says the user can set each pin's pad in Edit part > Pins, and how to build it their way", async () => {
    const refused = await create({})
    expect(refused.isError).toBe(true)
    expect(refused.result).toContain("contradict LCSC C919459")
    expect(refused.result).toContain("set each pin's pad in Edit part > Pins")
    expect(refused.result).toContain("as_given true")
  })

  it("as_given builds it as the user gave it, unverified until they check it", async () => {
    const built = await create({ as_given: true })
    expect(built.isError).toBe(false)
    const spec = built.project.parts![0]
    expect(spec.pins.map((p) => p.name)).toEqual(tps.pins.map((p) => p.name))
    expect(spec.source).toMatchObject({ pins: "memory", land: "memory", note: expect.stringContaining("as the user gave it") })
    expect(built.result).toContain("UNVERIFIED")
    expect(built.result).toContain("Edit part > Pins")
  })

  it("as_given takes the user's pins alone: not with an LCSC number, and not without pins", async () => {
    const withLcsc = await create({ as_given: true, lcsc: "C919459" })
    expect(withLcsc.isError).toBe(true)
    expect(withLcsc.result).toMatch(/leave lcsc and database_id out/)
    const bare = await run({ name: "TPS61023", as_given: true })
    expect(bare.isError).toBe(true)
    expect(bare.result).toMatch(/as_given builds TPS61023 from the user's pins and footprint/)
  })
})
