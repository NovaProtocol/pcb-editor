import { describe, expect, it } from "vitest"
import { DESIGN_GUIDE, EDITOR_GUIDE, HOSTED_DESIGN_GUIDE, HOSTED_EDITOR_GUIDE } from "../src/ai/designGuide"
import { TOPIC_NAMES, TOPICS, topicsOf } from "../src/ai/topicGuides"
import { runTool, TOOL_DEFINITIONS } from "../src/ai/tools"
import { EXAMPLES } from "../src/model/examples"
import { createProject } from "../src/model/ops"
import type { Project } from "../src/model/types"

const example = (id: string) => EXAMPLES.find((e) => e.id === id)!.project
const step = (p: Project, tool: string, input: object) => {
  const out = runTool(p, tool, input)
  if (out.isError) throw new Error(out.result)
  return out
}

describe("topic guides", () => {
  it("are what the board's parts call for, and nothing for a board without such parts", () => {
    const of = (p: Project) => topicsOf(p).map((t) => `${t.topic}:${t.refs.join(",")}`)
    expect(of(example("esp32-robot"))).toEqual(["power:U3", "microcontrollers:U1", "rf:U1", "motors-and-high-current:U2", "carrier-boards:U1"])
    // An ATmega328P is a microcontroller and no carrier board, though its search keywords name the Arduino.
    expect(of(example("mcu"))).toEqual(["microcontrollers:U1"])
    expect(of(example("blinker"))).toEqual([])
  })

  it("are read with read_guide, and named by the general guide, which holds none of them", () => {
    const out = step(createProject("p"), "read_guide", { guide: "mains-and-relays" })
    expect(out.result).toBe(TOPICS["mains-and-relays"].text)
    expect(runTool(createProject("p"), "read_guide", { guide: "antennas" }).isError).toBe(true)
    const tool = TOOL_DEFINITIONS.find((t) => t.function.name === "read_guide")!
    for (const name of TOPIC_NAMES) {
      expect(tool.function.description).toContain(`${name} (${TOPICS[name].summary})`)
      expect(DESIGN_GUIDE).toContain(name)
    }
    // What one kind of board needs is in its topic, not in every request's prompt.
    expect(DESIGN_GUIDE).not.toMatch(/ESP32|Li-ion|antenna|DW01|DevKit|bootstrap capacitor/)
  })

  it("are self-host safe in the general guides and name no unavailable tools in topic guides", () => {
    const hostedClaim = /Sakura|LCSC|supplier|parts database|\bPro\b|\bsign[ -]?in\b|\baccount\b|\bupgrade\b|\bcredits?\b|\bFree plan\b/i
    expect(DESIGN_GUIDE).not.toMatch(hostedClaim)
    expect(EDITOR_GUIDE).not.toMatch(hostedClaim)
    expect(DESIGN_GUIDE).toContain("built-in library")
    expect(DESIGN_GUIDE).toContain("Generic IC")
    expect(DESIGN_GUIDE).toContain("Import KiCad")
    expect(DESIGN_GUIDE).toMatch(/from memory/)
    expect(EDITOR_GUIDE).toContain("Generic IC")
    expect(EDITOR_GUIDE).toContain("Import KiCad")
    expect(EDITOR_GUIDE).toMatch(/from memory/)
    // The hosted prompt keeps its hosted wording.
    expect(HOSTED_DESIGN_GUIDE).toContain("LCSC")
    expect(HOSTED_EDITOR_GUIDE).toContain("Free plan")
    for (const name of TOPIC_NAMES) expect(TOPICS[name].text, name).not.toMatch(/read_datasheet|web_search|read_web_page/)
  })

  it("are named by add_component for the first part of a kind, and by layout_pcb for the board", () => {
    let p = createProject("p")
    const first = step(p, "add_component", { part_id: "relay_srd05" })
    expect(first.result).toContain("read_guide mains-and-relays (K1)")
    p = first.project
    // The second relay brings nothing new: the guide was named once.
    const second = step(p, "add_component", { part_id: "relay_srd05" })
    expect(second.result).not.toContain("read_guide")
    expect(step(second.project, "add_component", { part_id: "resistor" }).result).not.toContain("read_guide")
    const laid = step(second.project, "layout_pcb", {})
    expect(laid.result).toContain("read_guide mains-and-relays (K1, K2)")
  })
})
