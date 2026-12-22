// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createProject } from "../src/model/ops"
import { settleEdit } from "../src/model/settleEdit"
import { setTeardropRules } from "../src/model/teardrops"
import { ProjectInspector, SettingsPage } from "../src/panels/ProjectInspector"
import { findSettings, PROJECT_PAGES, PROJECT_SETTINGS, SECTION_TITLES, settingCrumb, settingsIn } from "../src/panels/projectSettingsIndex"
import { dockApi, useDock } from "../src/store/dock"
import { projectApi } from "../src/store/projectStore"
import { uiApi, useUi } from "../src/store/uiStore"
import { built } from "./built"
import { turnOnWorkstation } from "./workstation"

// "Find a setting" over the project's pages: words of a search find settings by name or keyword, best first, and each leads to a page and a section.
// The pages as the workstation layout has them (its preview on); the classic layout's are in `classic-project-settings.test.ts`.
turnOnWorkstation()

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
  it("shows the page's tab, unfolds the section and asks it to flash; Overview is Properties with nothing selected", () => {
    dockApi().resetLayouts()
    const ui = uiApi()
    ui.setView("pcb")
    ui.select(["c:x"])
    ui.toggleFolded("rules")
    ui.toggleFolded("rules-vias")
    uiApi().openProjectPage("rules", "rules-vias")
    const after = uiApi()
    expect(useDock.getState().layout!.active).toBe("rules")
    // What is selected stays: the Rules tab is beside Properties, not in it.
    expect(after.selection).toEqual(["c:x"])
    expect(after.folded.rules).toBe(false)
    expect(after.folded["rules-vias"]).toBe(false)
    expect(after.flashSection?.id).toBe("rules-vias")
    after.openProjectPage("nets")
    expect(useDock.getState().layout!.active).toBe("nets")
    after.openProjectPage("overview")
    expect(useDock.getState().layout!.active).toBe("inspect")
    expect(uiApi().selection).toEqual([])
  })
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe("the project's pages", () => {
  let root: Root
  let host: HTMLElement
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    projectApi().open(createProject("pages"))
    useUi.setState({ flashSection: null })
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    projectApi().close()
  })
  const draw = () => act(() => root.render(createElement(ProjectInspector, { project: projectApi().project! })))
  const page = (p: "board" | "layers" | "rules" | "copper") => act(() => root.render(createElement(SettingsPage, { page: p, project: projectApi().project! })))
  const titles = () => [...host.querySelectorAll("section h3")].map((h) => h.textContent)
  const click = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })))
  const search = (q: string) => {
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Find a setting"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, q)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    return input
  }

  it("puts the project in Properties with nothing selected, with no bar of pages: each other page is a tab of its own", () => {
    uiApi().setView("pcb")
    draw()
    expect(host.querySelector("[role=tablist]")).toBeNull()
    expect(titles()).toEqual(["Project", "Properties"])
    page("copper")
    expect(titles()).toEqual(["Pours and planes", "Pour defaults", "Teardrops"])
    expect(host.querySelector('[aria-label="Thermal gap"], [aria-label="Pour clearance"]')).not.toBeNull()
    page("rules")
    expect(titles()).toEqual(["Design rules", "Net classes", "Clearance rules", "Differential pairs"])
    // The pour rules are on the Copper tab, not in the design rules.
    expect(host.querySelector('[aria-label="Pour clearance"]')).toBeNull()
    page("board")
    expect(titles()).toEqual(["Manufacturer", "Board"])
    expect(host.textContent).not.toMatch(/Stackup/)
    page("layers")
    expect(titles()[0]).toBe("Copper layers")
  })

  it("lists the board's own pours and zones on the Copper tab, not its teardrops", () => {
    const blinker = built("blinker")
    const drops = settleEdit(blinker, setTeardropRules(blinker, { pads: true, vias: true }))
    expect(drops.zones.filter((z) => z.teardrop).length).toBeGreaterThan(10)
    act(() => projectApi().open(drops))
    uiApi().setView("pcb")
    page("copper")
    const chips = [...host.querySelectorAll('[aria-label="Pours by layer"] [role=button]')].map((c) => c.getAttribute("title"))
    expect(chips).toEqual(["GND over the whole board: click to inspect", "GND over the whole board: click to inspect"])
    expect(host.textContent).not.toContain("Zones and keepouts")
  })

  it("on the schematic, puts the search first and the sheet shown under the project", () => {
    uiApi().setView("schematic")
    uiApi().setSheet("")
    draw()
    const input = host.querySelector('input[aria-label="Find a setting"]')!
    const sheet = host.querySelector('section[data-section="sheet"]')!
    expect(input.compareDocumentPosition(sheet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(titles()).toEqual(["Project", "Sheet", "Properties"])
    search("page size")
    expect(host.querySelector("[role=option]")?.textContent).toMatch(/Page size/)
    uiApi().setView("pcb")
    search("")
    draw()
    expect(titles()).toEqual(["Project", "Properties"])
  })

  it("shows one group of the design rules, or all", () => {
    page("rules")
    const groups = () => [...host.querySelectorAll('section[data-section="rules"] [role=group] h4')].map((h) => h.textContent)
    expect(groups()).toEqual(["Traces", "Clearance", "Vias and holes", "Solder mask and paste"])
    click([...host.querySelectorAll("[role=tab]")].find((t) => t.textContent === "Vias")!)
    expect(groups()).toEqual(["Vias and holes"])
  })

  it("finds a setting, and Enter opens its tab on its group", () => {
    dockApi().resetLayouts()
    uiApi().setView("pcb")
    draw()
    const input = search("via drill")
    const options = [...host.querySelectorAll("[role=option]")].map((o) => o.textContent)
    expect(options[0]).toBe("Via drillRules › Design rules › Vias")
    expect(titles()).toEqual([])
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
    expect(useDock.getState().layout!.active).toBe("rules")
    expect(input.value).toBe("")
    expect(uiApi().flashSection?.id).toBe("rules-vias")
    page("rules")
    expect(host.querySelector('[aria-label="Via drill"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Default trace width"]')).toBeNull()
    // Taken by the group it asked for.
    expect(uiApi().flashSection).toBeNull()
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
