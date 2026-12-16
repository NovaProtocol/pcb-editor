// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createProject } from "../src/model/ops"
import { settleEdit } from "../src/model/settleEdit"
import { setTeardropRules } from "../src/model/teardrops"
import { ProjectInspector } from "../src/panels/ProjectInspector"
import { findSettings, PROJECT_PAGES, PROJECT_SETTINGS, SECTION_TITLES, settingCrumb, settingsIn } from "../src/panels/projectSettingsIndex"
import { projectApi } from "../src/store/projectStore"
import { uiApi, useUi } from "../src/store/uiStore"
import { built } from "./built"

// "Find a setting" over the project's pages: words of a search find settings by name or keyword, best first, and each leads to a page and a section.

const first = (q: string) => findSettings(q)[0]

describe("findSettings", () => {
  it("finds a setting by the start of its name, whatever the case", () => {
    expect(first("thermal")).toMatchObject({ label: "Thermal relief", page: "copper", section: "pour-defaults" })
    expect(first("THERM")?.label).toBe("Thermal relief")
    expect(first("stackup")).toMatchObject({ label: "Stackup", page: "layers", section: "copper-layers" })
  })

  it("needs every word, and puts the name that is the search first", () => {
    const hits = findSettings("via drill")
    expect(hits[0]).toMatchObject({ label: "Via drill", page: "rules", section: "rules-vias" })
    expect(hits.map((h) => h.label)).toContain("Minimum via drill")
    // A word may be in the name, the keywords or the section: Minimum drill is under Vias.
    const text = (h: (typeof hits)[number]) => [h.label, ...h.keywords, settingCrumb(h)].join(" ")
    expect(hits.every((h) => /via/i.test(text(h)) && /drill/i.test(text(h)))).toBe(true)
    expect(hits.map((h) => h.label)).toContain("Minimum drill")
  })

  it("finds by keyword, below a match on the name", () => {
    expect(first("mask colour")).toMatchObject({ label: "Solder mask colour", page: "board", section: "board" })
    expect(first("color")?.label).toBe("Solder mask colour")
    expect(first("enig")?.label).toBe("Surface finish")
    expect(first("tenting")?.label).toBe("Tent vias")
    const spokes = findSettings("thermal").map((h) => h.label)
    expect(spokes.indexOf("Thermal gap")).toBeLessThan(spokes.indexOf("Spoke width"))
  })

  it("finds nothing for an empty search or words no setting has", () => {
    expect(findSettings("")).toEqual([])
    expect(findSettings("   ")).toEqual([])
    expect(findSettings("zebra")).toEqual([])
    expect(findSettings("via zebra")).toEqual([])
  })

  it("matches inside a word last", () => {
    const hits = findSettings("plane").map((h) => h.label)
    expect(hits[0]).toBe("Layer type / plane")
    expect(hits).toContain("Pours and planes")
  })
})

describe("the index", () => {
  it("covers every page, and every entry is in a section with a title", () => {
    expect(PROJECT_SETTINGS.length).toBeGreaterThanOrEqual(50)
    for (const p of PROJECT_PAGES) expect(PROJECT_SETTINGS.some((e) => e.page === p.id)).toBe(true)
    for (const e of PROJECT_SETTINGS) expect(SECTION_TITLES[e.section], e.label).toBeTruthy()
    expect(new Set(PROJECT_SETTINGS.map((e) => e.label)).size).toBe(PROJECT_SETTINGS.length)
  })

  it("finds the sheet's page and title block on the schematic only", () => {
    expect(findSettings("page size", settingsIn("schematic"))[0]).toMatchObject({ label: "Page size", page: "overview", section: "sheet" })
    expect(findSettings("drawn by", settingsIn("schematic"))[0]?.label).toBe("Title block")
    expect(findSettings("page size", settingsIn("pcb")).map((h) => h.section)).not.toContain("sheet")
    expect(settingsIn("pcb").length).toBeLessThan(settingsIn("schematic").length)
  })

  it("says where a setting is as page and section", () => {
    expect(settingCrumb(first("via drill")!)).toBe("Rules › Design rules › Vias")
    expect(settingCrumb(first("thermal relief")!)).toBe("Copper › Pour defaults")
  })
})

describe("openProjectPage", () => {
  it("clears the selection, shows the page, unfolds the section and asks it to flash", () => {
    const ui = uiApi()
    ui.select(["c:x"])
    ui.toggleFolded("rules")
    ui.toggleFolded("rules-vias")
    uiApi().openProjectPage("rules", "rules-vias")
    const after = uiApi()
    expect(after.selection).toEqual([])
    expect(after.projectPage).toBe("rules")
    expect(after.folded.rules).toBe(false)
    expect(after.folded["rules-vias"]).toBe(false)
    expect(after.flashSection?.id).toBe("rules-vias")
    after.openProjectPage("nets")
    expect(uiApi().projectPage).toBe("nets")
  })
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe("the project's pages in the Inspector", () => {
  let root: Root
  let host: HTMLElement
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    projectApi().open(createProject("pages"))
    uiApi().setProjectPage("overview")
    useUi.setState({ flashSection: null })
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    projectApi().close()
  })
  const draw = () => act(() => root.render(createElement(ProjectInspector, { project: projectApi().project! })))
  const titles = () => [...host.querySelectorAll("section h3")].map((h) => h.textContent)
  const tab = (name: string) => host.querySelector<HTMLButtonElement>(`[role=tab][aria-label="${name}"]`)!
  const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })))
  const search = (q: string) => {
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Find a setting"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, q)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    return input
  }

  it("shows one page at a time, picked from its bar", () => {
    uiApi().setView("pcb")
    draw()
    expect(PROJECT_PAGES.map((p) => tab(p.label).getAttribute("aria-selected"))).toEqual(["true", "false", "false", "false", "false", "false"])
    expect(titles()).toEqual(["Project", "Properties"])
    expect(titles()).not.toContain("Design rules")
    click(tab("Copper"))
    expect(uiApi().projectPage).toBe("copper")
    expect(titles()).toEqual(["Pours and planes", "Pour defaults", "Teardrops"])
    expect(host.querySelector('[aria-label="Thermal gap"], [aria-label="Pour clearance"]')).not.toBeNull()
    click(tab("Rules"))
    expect(titles()).toEqual(["Design rules", "Net classes", "Clearance rules"])
    // The pour rules are on the Copper page now, not in the design rules.
    expect(host.querySelector('[aria-label="Pour clearance"]')).toBeNull()
    click(tab("Board"))
    expect(titles()).toEqual(["Manufacturer", "Board"])
    expect(host.textContent).not.toMatch(/Stackup/)
  })

  it("lists the board's own pours and zones on the Copper page, not its teardrops", () => {
    const blinker = built("blinker")
    const drops = settleEdit(blinker, setTeardropRules(blinker, { pads: true, vias: true }))
    expect(drops.zones.filter((z) => z.teardrop).length).toBeGreaterThan(10)
    act(() => projectApi().open(drops))
    uiApi().setView("pcb")
    uiApi().setProjectPage("copper")
    draw()
    const chips = [...host.querySelectorAll('[aria-label="Pours by layer"] [role=button]')].map((c) => c.getAttribute("title"))
    expect(chips).toEqual(["GND over the whole board: click to inspect", "GND over the whole board: click to inspect"])
    expect(host.textContent).not.toContain("Zones and keepouts")
  })

  it("on the schematic, puts the bar first and the sheet shown under the project, on Overview", () => {
    uiApi().setView("schematic")
    uiApi().setSheet("")
    draw()
    const bar = host.querySelector('[role=tablist][aria-label="Project settings"]')!
    const sheet = host.querySelector('section[data-section="sheet"]')!
    expect(bar.compareDocumentPosition(sheet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(titles()).toEqual(["Project", "Sheet", "Properties"])
    expect(tab("Overview").getAttribute("aria-selected")).toBe("true")
    // Find a setting finds the page size there, and leads back to Overview from another page.
    click(tab("Rules"))
    expect(titles()).not.toContain("Sheet")
    search("page size")
    expect(host.querySelector("[role=option]")?.textContent).toMatch(/Page size/)
    uiApi().setView("pcb")
    draw()
    click(tab("Overview"))
    expect(titles()).toEqual(["Project", "Properties"])
  })

  it("shows one group of the design rules, or all", () => {
    uiApi().setProjectPage("rules")
    draw()
    const groups = () => [...host.querySelectorAll('section[data-section="rules"] [role=group] h4')].map((h) => h.textContent)
    expect(groups()).toEqual(["Traces", "Clearance", "Vias and holes", "Solder mask and paste"])
    click([...host.querySelectorAll("[role=tab]")].find((t) => t.textContent === "Vias")!)
    expect(groups()).toEqual(["Vias and holes"])
  })

  it("finds a setting, and Enter opens its page on its group", () => {
    draw()
    const input = search("via drill")
    const options = [...host.querySelectorAll("[role=option]")].map((o) => o.textContent)
    expect(options[0]).toBe("Via drillRules › Design rules › Vias")
    expect(titles()).toEqual([])
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
    expect(uiApi().projectPage).toBe("rules")
    expect(input.value).toBe("")
    expect(host.querySelector('[aria-label="Via drill"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Default trace width"]')).toBeNull()
    // Taken by the group it asked for.
    expect(uiApi().flashSection).toBeNull()
  })

  it("shows a page opened from elsewhere in place of a search left in the box", () => {
    draw()
    search("mask")
    expect(titles()).toEqual([])
    act(() => uiApi().openProjectPage("copper", "pour-defaults"))
    expect(titles()).toEqual(["Pours and planes", "Pour defaults", "Teardrops"])
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Find a setting"]')!.value).toBe("")
  })

  it("says when no setting matches, and Escape clears the search", () => {
    draw()
    const input = search("zebra")
    expect(host.textContent).toContain("No setting matches")
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(input.value).toBe("")
    expect(titles()).toContain("Project")
  })
})
