// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { drawToolForKey } from "../src/editor/pcb/shapeEditing"
import { ChecksDrawer } from "../src/panels/ChecksDrawer"
import { Dock } from "../src/panels/Dock"
import { ShortcutsDialog } from "../src/panels/ShortcutsDialog"
import { MenuBar } from "../src/panels/MenuBar"
import { panelForKey } from "../src/panels/toolPanels"
import { TopBar } from "../src/panels/TopBar"
import { defaultLayout, dockApi, hasTab, useDock } from "../src/store/dock"
import { connectProjectStorage } from "../src/store/projectStore"
import type { SharingSource } from "../src/store/sharing"
import { uiApi, useUi } from "../src/store/uiStore"
import { memoryStorage } from "./memoryStorage"
import { turnOnWorkstation } from "./workstation"

// The tool panels (Properties, Layers, Nets, Rules, Copper, Board, Simulation, version history): tabs of the right panel's one strip, each
// opened from the View menu, the strip's + menu or (version history) its own button in the top bar; Parts, the library in the left column;
// and Rule checks, the drawer under the canvas.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The workstation layout's (its preview on); the classic layout's are in `classic-tool-panels.test.tsx`.
turnOnWorkstation()

// No tool open: the right panel is gone, on the schematic, with nothing selected.
beforeEach(() => {
  uiApi().setView("schematic")
  uiApi().clearSelection()
  dockApi().setLayout(null)
  uiApi().setChecksOpen(false)
  uiApi().setRightOpen(true)
  uiApi().setLeftPanel(null)
  uiApi().setCopilotOpen(false)
  dockApi().setLayout(null)
})

describe("tool panels", () => {
  it("are shown or hidden by I and P, while ⇧P is the polygon (and the schematic's line)", () => {
    expect(panelForKey("i")).toBe("inspect")
    expect(panelForKey("p")).toBe("parts")
    expect(panelForKey("[")).toBeUndefined()
    expect(drawToolForKey("p", true)).toBe("polygon")
    expect(drawToolForKey("p", false)).toBeUndefined()
    expect(drawToolForKey("d", false)).toBe("line")
  })

  it("open and close one at a time, each on its own", () => {
    uiApi().openPanel("inspect")
    uiApi().openPanel("checks")
    expect(uiApi().panels).toEqual(["inspect", "checks"])
    uiApi().closePanel("inspect")
    expect(uiApi().panels).toEqual(["checks"])
    uiApi().togglePanel("checks")
    expect(uiApi().panels).toEqual([])
  })

  it("open as tabs of one strip, and a toggle brings one behind another to the front before closing it", () => {
    uiApi().openPanel("nets")
    uiApi().openPanel("inspect")
    // In their places among the others: Properties first.
    expect(useDock.getState().layout).toEqual({ tabs: ["inspect", "nets"], active: "inspect" })
    uiApi().togglePanel("nets")
    expect(uiApi().panels).toEqual(["inspect", "nets"])
    expect(useDock.getState().layout!.active).toBe("nets")
    uiApi().togglePanel("nets")
    expect(uiApi().panels).toEqual(["inspect"])
  })

  it("put Parts in the left column: P shows the library there, in front of Sakura, and hides it again", () => {
    uiApi().setCopilotOpen(true)
    uiApi().togglePanel("parts")
    expect([uiApi().copilotOpen, uiApi().leftPanel]).toEqual([false, "parts"])
    expect(uiApi().panels).toEqual(["parts"])
    // Not a tab of the right panel's.
    expect(useDock.getState().layout).toBeNull()
    uiApi().togglePanel("parts")
    expect(uiApi().leftPanel).toBeNull()
    expect(uiApi().panels).toEqual([])
    // Behind Sakura it isn't shown: P brings it in front rather than closing it.
    uiApi().setLeftPanel("parts")
    uiApi().setCopilotOpen(true)
    expect(uiApi().panels).toEqual([])
    uiApi().togglePanel("parts")
    expect([uiApi().copilotOpen, uiApi().leftPanel]).toEqual([false, "parts"])
  })

  it("fold the left column when Sakura is put away (its rail button, ⌃L, View > Sakura), not show the panel it was in front of", () => {
    uiApi().setLeftPanel("parts")
    uiApi().toggleCopilot()
    expect([uiApi().copilotOpen, uiApi().leftPanel]).toEqual([true, "parts"])
    uiApi().toggleCopilot()
    expect([uiApi().copilotOpen, uiApi().leftPanel]).toEqual([false, null])
    expect(uiApi().panels).toEqual([])
  })

  it("bring Properties in front when something is selected, back to the tab it covered when nothing is, and never open it", () => {
    dockApi().setLayout({ tabs: ["inspect", "layers", "nets"], active: "nets" })
    uiApi().select(["c:a"])
    expect(useDock.getState().layout!.active).toBe("inspect")
    uiApi().select(["c:b"])
    uiApi().clearSelection()
    expect(useDock.getState().layout!.active).toBe("nets")
    // A tab picked while something is selected stays.
    uiApi().select(["c:a"])
    dockApi().reveal("layers")
    uiApi().clearSelection()
    expect(useDock.getState().layout!.active).toBe("layers")
    uiApi().closePanel("inspect")
    uiApi().select(["c:b"])
    expect(hasTab(useDock.getState().layout, "inspect")).toBe(false)
    expect(useDock.getState().layout!.active).toBe("layers")
  })

  it("put back the tab Properties covered on a view left with something selected", () => {
    uiApi().setView("pcb")
    dockApi().setLayout({ tabs: ["inspect", "layers", "nets"], active: "layers" })
    uiApi().select(["t:a"])
    expect(useDock.getState().layout!.active).toBe("inspect")
    // Switching view clears the selection: the PCB's strip is Layers again when it comes back, and as stored.
    uiApi().setView("schematic")
    uiApi().setView("pcb")
    expect(useDock.getState().layout!.active).toBe("layers")
    expect(useDock.getState().layouts.pcb!.active).toBe("layers")
  })

  it("keep a right panel per view: the PCB's layers, nets, rules, copper and board; the schematic's nets and simulation", () => {
    dockApi().resetLayouts()
    uiApi().setView("pcb")
    expect(useDock.getState().layout!.tabs).toEqual(["inspect", "layers", "nets", "rules", "copper", "board"])
    uiApi().closePanel("nets")
    uiApi().setView("schematic")
    expect(useDock.getState().layout!.tabs).toEqual(["inspect", "nets", "simulate"])
    expect(uiApi().panels).toEqual(["inspect", "nets", "simulate"])
    uiApi().setView("pcb")
    expect(uiApi().panels).toEqual(["inspect", "layers", "rules", "copper", "board"])
  })

  it("open a page of the project's settings as its tab: Overview is Properties with nothing selected, the stackup and pours are the PCB's", () => {
    dockApi().resetLayouts()
    uiApi().select(["c:a"])
    uiApi().openProjectPage("rules", "net-classes")
    expect(useDock.getState().layout!.active).toBe("rules")
    expect(uiApi().selection).toEqual(["c:a"])
    expect(uiApi().flashSection?.id).toBe("net-classes")
    uiApi().openProjectPage("overview")
    expect(useDock.getState().layout!.active).toBe("inspect")
    expect(uiApi().selection).toEqual([])
    uiApi().openProjectPage("copper", "teardrops")
    expect(uiApi().view).toBe("pcb")
    expect(useDock.getState().layout!.active).toBe("copper")
  })

  it("show the right panel again when one opens while it is hidden, its tabs kept; shown with none, it opens as it first did", () => {
    uiApi().openPanel("nets")
    uiApi().setRightOpen(false)
    expect(useDock.getState().layout!.tabs).toEqual(["nets"])
    uiApi().openPanel("inspect")
    expect(uiApi().rightOpen).toBe(true)
    expect(useDock.getState().layout!.tabs).toEqual(["inspect", "nets"])
    dockApi().setLayout(null)
    uiApi().setRightOpen(false)
    uiApi().setRightOpen(true)
    expect(useDock.getState().layout).toEqual(defaultLayout())
  })
})

describe("the right panel", () => {
  it("opens on a window with room for it beside the canvas, until the user shows or hides it", async () => {
    const key = "cherryblossom:editor:settings"
    const saved = localStorage.getItem(key)
    const opensIn = async (width: number, stored?: boolean) => {
      const settings = JSON.parse(saved ?? "{}")
      delete settings.rightPanel
      if (stored !== undefined) settings.rightPanel = stored
      localStorage.setItem(key, JSON.stringify(settings))
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
      vi.resetModules()
      return (await import("../src/store/uiStore")).uiApi().rightOpen
    }
    try {
      expect(await opensIn(1280)).toBe(true)
      expect(await opensIn(800)).toBe(false)
      expect(await opensIn(800, true)).toBe(true)
      expect(await opensIn(1280, false)).toBe(false)
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 })
      if (saved === null) localStorage.removeItem(key)
      else localStorage.setItem(key, saved)
    }
  })
})

describe("the View menu", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => root.render(<MenuBar host={{ visitor: false }} />))
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const open = () => act(() => [...host.querySelectorAll<HTMLButtonElement>("[role=menubar] > div > button")].find((b) => b.textContent === "View")!.click())
  const panels = () => {
    const all = [...host.querySelectorAll<HTMLButtonElement>("[role=menu][aria-label=View] [role=menuitemcheckbox]")]
    return all.slice(0, all.findIndex((b) => b.textContent === "Simulation") + 1)
  }

  it("lists the panels, the left column's first in the rail's order, checks the open ones, and shows or hides one per click", () => {
    uiApi().openPanel("inspect")
    open()
    expect(panels().map((b) => [b.textContent, b.getAttribute("aria-checked")])).toEqual([
      ["Sakura⌃L", "false"],
      ["Project", "false"],
      ["PartsP", "false"],
      ["Right panel", "true"],
      ["PropertiesI", "true"],
      ["Layers", "false"],
      ["Nets", "false"],
      ["Rules", "false"],
      ["Copper", "false"],
      ["Board", "false"],
      ["Fabrication", "false"],
      ["Rule checks", "false"],
      ["Simulation", "false"],
    ])
    // Layers and Copper are the PCB's: greyed on the schematic.
    expect([5, 8].map((i) => panels()[i].getAttribute("aria-disabled"))).toEqual(["true", "true"])
    act(() => panels()[11].click())
    expect(uiApi().checksOpen).toBe(true)
    expect(uiApi().panels).toEqual(["inspect", "checks"])
    expect(host.querySelector("[role=menu]")).toBeNull()
    open()
    act(() => panels()[2].click())
    expect(uiApi().leftPanel).toBe("parts")
    expect(uiApi().panels).toEqual(["parts", "inspect", "checks"])
    open()
    act(() => panels()[4].click())
    expect(uiApi().panels).toEqual(["parts", "checks"])
    act(() => uiApi().setView("pcb"))
    open()
    expect(panels()[5].getAttribute("aria-disabled")).toBeNull()
  })

  it("hides and shows the right panel as a whole, its tabs kept, as the layout switch does on a window too narrow for it", () => {
    // Shown with no tab, it opens as the view first had it.
    act(() => uiApi().setRightOpen(true))
    open()
    expect(panels()[3].getAttribute("aria-checked")).toBe("true")
    act(() => panels()[3].click())
    expect(uiApi().rightOpen).toBe(false)
    expect(useDock.getState().layout).toEqual(defaultLayout())
    open()
    expect(panels()[3].getAttribute("aria-checked")).toBe("false")
    act(() => panels()[3].click())
    expect(uiApi().rightOpen).toBe(true)
  })

  it("has Reset layout, which puts every panel back as the editor first opens it", () => {
    uiApi().setChecksOpen(true)
    uiApi().setRightOpen(false)
    open()
    const reset = [...host.querySelectorAll<HTMLButtonElement>("[role=menu] [role=menuitem]")].find((b) => b.textContent === "Reset layout")!
    act(() => reset.click())
    expect(useDock.getState().layout).toEqual(defaultLayout())
    expect(useDock.getState().layouts.pcb).toEqual(defaultLayout("pcb"))
    expect(uiApi().rightOpen).toBe(true)
    expect(uiApi().leftPanel).toBe("project")
    expect(uiApi().checksOpen).toBe(false)
  })

  it("opens from the keyboard and moves between menus with the arrows", () => {
    const titles = () => [...host.querySelectorAll<HTMLButtonElement>("[role=menubar] > div > button")]
    expect(titles().map((b) => b.textContent)).toEqual(["File", "Edit", "View", "Place", "Design", "Help"])
    act(() => void titles()[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })))
    expect(host.querySelector("[role=menu]")!.getAttribute("aria-label")).toBe("View")
    act(() => void host.querySelector("[role=menu]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })))
    expect(host.querySelector("[role=menu]")!.getAttribute("aria-label")).toBe("Place")
    act(() => void host.querySelector("[role=menu]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(host.querySelector("[role=menu]")).toBeNull()
  })
})

describe("the menus folded into one button", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => root.render(<MenuBar folded host={{ visitor: false }} />))
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const fold = () => host.querySelector<HTMLButtonElement>("[role=menubar] > button[aria-label=Menu]")!
  const list = () => [...host.querySelectorAll<HTMLButtonElement>("[role=menu][aria-label=Menus] [role=menuitem]")]

  it("lists the menus, opens one in the list's place with a way back, and runs what is picked in it", () => {
    expect(host.querySelectorAll("[role=menubar] [role=menuitem]")).toHaveLength(1)
    act(() => fold().click())
    expect(fold().getAttribute("aria-expanded")).toBe("true")
    expect(list().map((b) => b.textContent)).toEqual(["File", "Edit", "View", "Place", "Design", "Help"])
    act(() => list()[2].click())
    expect(list()).toHaveLength(0)
    const back = host.querySelector<HTMLButtonElement>("[role=menu][aria-label=View] [data-back]")!
    expect(back.textContent).toBe("View")
    act(() => back.click())
    expect(list()).toHaveLength(6)
    act(() => list()[2].click())
    act(() => [...host.querySelectorAll<HTMLButtonElement>("[role=menu][aria-label=View] [role=menuitemradio]")].find((b) => b.textContent === "PCB")!.click())
    expect(uiApi().view).toBe("pcb")
    expect(host.querySelector("[role=menu]")).toBeNull()
    act(() => uiApi().setView("schematic"))
  })
})

describe("the checks drawer", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    act(() =>
      root.render(
        <>
          <MenuBar host={{ visitor: false }} />
          <ChecksDrawer />
        </>,
      ),
    )
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("starts closed on every load, even after it was left open", async () => {
    act(() => uiApi().openPanel("checks"))
    // What older builds stored for it is ignored.
    localStorage.setItem("cherryblossom:editor:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("cherryblossom:editor:settings") ?? "{}"), checksPanel: true }))
    vi.resetModules()
    const fresh = await import("../src/store/uiStore")
    expect(fresh.uiApi().checksOpen).toBe(false)
    expect(fresh.uiApi().panels).not.toContain("checks")
    act(() => uiApi().setChecksOpen(false))
  })

  it("is nothing at all while closed; Design > Rule checks opens it and its close button puts it away", () => {
    expect(host.querySelector("[aria-label=Checks]")).toBeNull()
    act(() => [...host.querySelectorAll<HTMLButtonElement>("[role=menubar] > div > button")].find((b) => b.textContent === "Design")!.click())
    const item = [...host.querySelectorAll<HTMLButtonElement>("[role=menu][aria-label=Design] [role=menuitemcheckbox]")].find((b) => b.textContent === "Rule checks")!
    expect(item.getAttribute("aria-checked")).toBe("false")
    act(() => item.click())
    expect(uiApi().checksOpen).toBe(true)
    expect(host.querySelector("aside[aria-label='Rule checks']")).not.toBeNull()
    act(() => host.querySelector<HTMLButtonElement>("button[aria-label='Close the checks']")!.click())
    expect(uiApi().checksOpen).toBe(false)
    expect(host.querySelector("[aria-label=Checks]")).toBeNull()
  })
})

describe("the top bar", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    connectProjectStorage(null)
  })

  // A button by its name: its label, or the words on it (the menus, Share).
  const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("header button")]
  const nameOf = (b: HTMLButtonElement) => b.getAttribute("aria-label") ?? b.textContent
  const button = (name: string) => buttons().find((b) => nameOf(b) === name) ?? null
  const order = () => buttons().map(nameOf)
  const lineBetween = (a: Element, b: Element) =>
    [...host.querySelectorAll("header span.w-px")].some((s) => a.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING && s.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

  it("puts the menus after the logo, the views in the middle, then Search, the layout switches, a line, Version history, a line, Undo and Redo, a line, then Order and Share before Settings", () => {
    connectProjectStorage({ ...memoryStorage().storage, sharing: {} as SharingSource })
    act(() => root.render(<TopBar />))
    const names = order()
    expect(names.slice(0, 7)).toEqual(["All projects", "File", "Edit", "View", "Place", "Design", "Help"])
    const search = names.indexOf("Search commands")
    expect(names.indexOf("3D")).toBeLessThan(search)
    expect(names.slice(search, search + 10)).toEqual([
      "Search commands",
      "Show the left panel",
      "Show the checks",
      "Show the right panel",
      "Version history",
      "Undo",
      "Redo",
      "Order",
      "Share",
      "Settings",
    ])
    expect(lineBetween(button("Version history")!, button("Undo")!)).toBe(true)
    expect(lineBetween(button("Redo")!, button("Order")!)).toBe(true)
    expect(lineBetween(button("Order")!, button("Share")!)).toBe(false)
    // Share is the one cherry button, as the way to bring someone in; Order is its shape without the colour.
    expect(button("Share")!.className).toMatch(/\bbg-brand\b/)
    expect(button("Order")!.className).not.toMatch(/\bbg-brand\b/)
  })

  it("shows the views in a glass capsule, one pill sliding to the one shown, and switches on a click", () => {
    // jsdom lays nothing out: the words' places, as a browser would give them.
    const place: Record<string, [number, number]> = { Schematic: [2, 90], PCB: [92, 50], "3D": [142, 40] }
    const left = vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      return place[this.textContent ?? ""]?.[0] ?? 0
    })
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return place[this.textContent ?? ""]?.[1] ?? 0
    })
    act(() => uiApi().setView("schematic"))
    act(() => root.render(<TopBar />))
    const views = () => [...host.querySelectorAll<HTMLButtonElement>("[role=tablist][aria-label=Views] [role=tab]")]
    const shown = () => views().filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.textContent)
    expect(views().map((t) => t.textContent)).toEqual(["Schematic", "PCB", "3D"])
    expect(shown()).toEqual(["Schematic"])
    const pill = host.querySelector<HTMLElement>("[data-view-pill]")!
    expect(pill.style.transform).toBe("translateX(2px)")
    act(() => views()[1].click())
    expect(uiApi().view).toBe("pcb")
    expect(shown()).toEqual(["PCB"])
    // The same pill, moved, so it slides rather than being drawn anew.
    expect(host.querySelector("[data-view-pill]")).toBe(pill)
    expect([pill.style.transform, pill.style.width]).toEqual(["translateX(92px)", "50px"])
    act(() => uiApi().setView("schematic"))
    left.mockRestore()
    width.mockRestore()
  })

  it("folds the menus into one button, then puts the project's name away, as its left end runs out of room, and unfolds as the room comes back", () => {
    let room = 300
    const leftEnd = (el: HTMLElement) => el.parentElement?.tagName === "HEADER" && el === el.parentElement.firstElementChild
    const holds = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return leftEnd(this) ? 500 : 0
    })
    const has = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return leftEnd(this) ? room : 0
    })
    const name = () => host.querySelector("input[aria-label='Project name']")!
    try {
      act(() => root.render(<TopBar />))
      expect([button("Menu"), button("File")]).toEqual([expect.anything(), null])
      expect(name().className).toMatch(/\bhidden\b/)
      room = 600
      // Any render measures again, as the window's resizing does.
      act(() => uiApi().setView("pcb"))
      expect([button("Menu"), button("File")]).toEqual([null, expect.anything()])
      expect(name().className).not.toMatch(/\bhidden\b/)
    } finally {
      holds.mockRestore()
      has.mockRestore()
      act(() => uiApi().setView("schematic"))
    }
  })

  it("shows and hides the side panels and the checks from the layout switches", () => {
    act(() => root.render(<TopBar />))
    act(() => button("Show the right panel")!.click())
    expect(useDock.getState().layout).toEqual(defaultLayout())
    expect(button("Hide the right panel")!.getAttribute("aria-pressed")).toBe("true")
    act(() => button("Hide the right panel")!.click())
    expect(uiApi().rightOpen).toBe(false)
    // Hidden, it keeps its tabs.
    expect(useDock.getState().layout).not.toBeNull()
    act(() => button("Show the checks")!.click())
    expect(uiApi().checksOpen).toBe(true)
    act(() => button("Hide the checks")!.click())
    expect(uiApi().checksOpen).toBe(false)
    act(() => button("Show the left panel")!.click())
    expect(uiApi().leftPanel).toBe("project")
    // The switch puts away what the column shows, and brings that back: the library...
    act(() => uiApi().openPanel("parts"))
    act(() => button("Hide the left panel")!.click())
    expect(uiApi().leftPanel).toBeNull()
    act(() => button("Show the left panel")!.click())
    expect(uiApi().leftPanel).toBe("parts")
    // ...or Sakura, the whole column put away.
    act(() => uiApi().setCopilotOpen(true))
    act(() => button("Hide the left panel")!.click())
    expect([uiApi().copilotOpen, uiApi().leftPanel]).toEqual([false, null])
    act(() => button("Show the left panel")!.click())
    expect(uiApi().copilotOpen).toBe(true)
  })

  it("has Order, Share and Version history as buttons of their own, where storage keeps a history and shares", () => {
    dockApi().setLayout({ tabs: ["inspect", "nets"], active: "inspect" })
    connectProjectStorage({ ...memoryStorage().storage, sharing: {} as SharingSource })
    act(() => root.render(<TopBar />))
    const at = order()
    expect(at.indexOf("Share") - at.indexOf("Order")).toBe(1)
    expect(at.indexOf("Settings") - at.indexOf("Share")).toBe(1)
    // Version history opens in the right panel, lit while it shows.
    const history = button("Version history")!
    expect(history.getAttribute("aria-pressed")).toBe("false")
    act(() => history.click())
    expect(useDock.getState().layout).toEqual({ tabs: ["inspect", "nets", "history"], active: "history" })
    expect(history.getAttribute("aria-pressed")).toBe("true")
    act(() => history.click())
    expect(uiApi().panels).toEqual(["inspect", "nets"])
    expect(history.getAttribute("aria-pressed")).toBe("false")
    // The File menu has them too, as a workstation's does: Export by format, and Share….
    act(() => button("File")!.click())
    const file = host.querySelector("[role=menu][aria-label=File]")!.textContent
    expect(file).toContain("Version history")
    expect(file).toContain("Fabrication files…")
    expect(file).toContain("Share…")
    act(() => button("File")!.click())
    act(() => button("Settings")!.click())
    expect(host.querySelector("[role=menu][aria-label=Settings]")!.textContent).not.toContain("Share")
  })

  it("has Order alone where this browser keeps the projects", () => {
    act(() => root.render(<TopBar />))
    expect(button("Version history")).toBeNull()
    expect(button("Share")).toBeNull()
    expect(button("Order")).not.toBeNull()
  })
})

describe("the strip of tabs", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    dockApi().setLayout({ tabs: ["inspect", "nets", "simulate"], active: "nets" })
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => root.render(<Dock Body={({ tab }) => <p data-body={tab} />} available={(t) => t !== "history" && t !== "layers" && t !== "copper"} />))
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const plus = () => host.querySelector<HTMLButtonElement>('button[aria-label="Add a tab"]')!
  const menu = () => document.querySelector("[role=menu][aria-label='Add a tab']")
  const item = (name: string) => [...menu()!.querySelectorAll<HTMLButtonElement>("[role=menuitemcheckbox]")].find((b) => b.textContent?.startsWith(name))!
  const tabs = () => [...host.querySelectorAll("[role=tab]")].map((t) => `${t.getAttribute("aria-selected") === "true" ? "*" : ""}${t.getAttribute("aria-label")}`)

  it("is one strip, never split: its tabs and the one shown, and nothing to split it with", () => {
    expect(host.querySelectorAll("[role=tablist]")).toHaveLength(1)
    expect(tabs()).toEqual(["Properties", "*Nets", "Simulation"])
    expect(host.querySelector("[data-body]")!.getAttribute("data-body")).toBe("nets")
    expect(host.querySelector("[role=separator]")).toBeNull()
    act(() => host.querySelector<HTMLElement>("[role=tab][aria-label=Simulation]")!.click())
    expect(host.querySelector("[data-body]")!.getAttribute("data-body")).toBe("simulate")
    // A middle click closes a tab, as in a browser.
    act(() => void host.querySelector("[role=tab][aria-label=Simulation]")!.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 })))
    expect(tabs()).toEqual(["Properties", "*Nets"])
  })

  it("closes a focused tab on Delete or Backspace, the key kept from the canvas, which would delete what is selected", () => {
    const canvas = vi.fn()
    window.addEventListener("keydown", canvas)
    try {
      const key = (name: string, key: string) =>
        act(() => void host.querySelector(`[role=tab][aria-label=${name}]`)!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })))
      key("Simulation", "Backspace")
      key("Nets", "Delete")
      expect(tabs()).toEqual(["*Properties"])
      expect(canvas).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener("keydown", canvas)
    }
  })

  it("lists the tabs this view can have with the open ones checked, opens a pick in its place, and closes the one shown", () => {
    act(() => plus().click())
    expect([...menu()!.querySelectorAll("[role=menuitemcheckbox]")].map((b) => [b.textContent, b.getAttribute("aria-checked")])).toEqual([
      ["PropertiesI", "true"],
      ["Nets", "true"],
      ["Rules", "false"],
      ["Board", "false"],
      ["Fabrication", "false"],
      ["Simulation", "true"],
    ])
    act(() => item("Rules").click())
    expect(menu()).toBeNull()
    expect(tabs()).toEqual(["Properties", "Nets", "*Rules", "Simulation"])
    // Open behind another: it comes to the front.
    act(() => plus().click())
    act(() => item("Properties").click())
    expect(tabs()).toEqual(["*Properties", "Nets", "Rules", "Simulation"])
    // Shown: it closes, as the tick says.
    act(() => plus().click())
    act(() => item("Properties").click())
    expect(tabs()).toEqual(["*Nets", "Rules", "Simulation"])
  })

  it("closes its menu on Escape or a press outside it", () => {
    act(() => plus().click())
    expect(menu()).not.toBeNull()
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })))
    expect(menu()).toBeNull()
    act(() => plus().click())
    act(() => void document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })))
    expect(menu()).toBeNull()
  })
})

describe("keyboard shortcuts", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    useUi.setState({ shortcutsOpen: false })
    act(() =>
      root.render(
        <>
          <TopBar />
          <ShortcutsDialog />
        </>,
      ),
    )
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("open from the Settings menu, list every canvas's keys, and close on Escape", () => {
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click())
    const row = [...host.querySelectorAll<HTMLButtonElement>("[role=menuitem]")].find((b) => b.textContent?.startsWith("Keyboard shortcuts"))!
    expect(row.getAttribute("aria-keyshortcuts")).toBe("?")
    act(() => row.click())
    const dialog = host.querySelector("[role=dialog]")!
    expect(dialog.getAttribute("aria-labelledby")).toBe("shortcuts-title")
    expect([...dialog.querySelectorAll("section")].map((s) => s.getAttribute("aria-label"))).toEqual(["Everywhere", "Schematic", "PCB", "While routing"])
    const keysOf = (does: string) => [...dialog.querySelectorAll("dt")].find((d) => d.textContent === does)!.nextElementSibling!.textContent
    expect(keysOf("Show or hide Properties")).toBe("I")
    expect(keysOf("Show or hide Parts")).toBe("P")
    expect(keysOf("Line")).toBe("⇧P")
    expect(keysOf("Polygon")).toBe("⇧P")
    // Escape closes it.
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(host.querySelector("[role=dialog]")).toBeNull()
  })
})
