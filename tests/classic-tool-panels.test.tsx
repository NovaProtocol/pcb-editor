// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { drawToolForKey } from "../src/editor/pcb/shapeEditing"
import { Dock } from "../src/panels/ClassicDock"
import { ShortcutsDialog } from "../src/panels/ShortcutsDialog"
import { ClassicTopBar as TopBar } from "../src/panels/ClassicTopBar"
import { panelForKey } from "../src/panels/toolPanels"
import { ToolsMenu } from "../src/panels/ToolsMenu"
import { defaultLayout, dockApi, groupOf, groups, useDock } from "../src/store/classicDock"
import { connectProjectStorage } from "../src/store/projectStore"
import type { SharingSource } from "../src/store/sharing"
import { uiApi, useUi } from "../src/store/uiStore"
import { memoryStorage } from "./memoryStorage"
import { turnOnClassic } from "./workstation"

// The classic layout, which the user gets back by turning New layout off; the workstation layout is the default.
turnOnClassic()

// The classic layout's tool panels (Parts, Inspect, Checks, version history): tabs of the right panel's dock, each
// opened from the top bar's Tools menu, a group's + menu or (version history) its own button beside
// Share. Everyone's layout until they turn the workstation layout's preview on (`tool-panels.test.tsx`).

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// No tool open: the right panel is gone.
beforeEach(() => {
  dockApi().setLayout(null)
  useDock.setState({ lastGroup: {} })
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

  it("open as tabs of one group, and a toggle brings one behind another to the front before closing it", () => {
    uiApi().openPanel("parts")
    uiApi().openPanel("inspect")
    const tools = groupOf(useDock.getState().root, "parts")!
    expect(tools.tabs).toEqual(["parts", "inspect"])
    expect(tools.active).toBe("inspect")
    expect(groups(useDock.getState().root)).toHaveLength(1)
    uiApi().togglePanel("parts")
    expect(uiApi().panels).toEqual(["inspect", "parts"])
    expect(groupOf(useDock.getState().root, "parts")!.active).toBe("parts")
    uiApi().togglePanel("parts")
    expect(uiApi().panels).toEqual(["inspect"])
  })

  it("open where they were last closed", () => {
    dockApi().setLayout({ kind: "split", id: "c", dir: "col", sizes: [0.5, 0.5], children: [
      { kind: "group", id: "top", tabs: ["inspect", "checks"], active: "inspect" },
      { kind: "group", id: "bottom", tabs: ["parts"], active: "parts" },
    ] })
    dockApi().moveTo("checks", "bottom")
    uiApi().closePanel("checks")
    uiApi().openPanel("checks")
    expect(groupOf(useDock.getState().root, "checks")).toMatchObject({ id: "bottom", active: "checks" })
  })
})

describe("the Tools menu", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => root.render(<ToolsMenu />))
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const open = () => act(() => host.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!.click())
  const items = () => [...host.querySelectorAll<HTMLButtonElement>("[role=menuitemcheckbox]")]

  it("lists the tools, Inspect first, checks the open ones, and shows or hides one per click", () => {
    uiApi().openPanel("inspect")
    open()
    // No version history here: it is a button of its own.
    expect(items().map((b) => [b.textContent, b.getAttribute("aria-checked")])).toEqual([
      ["InspectI", "true"],
      ["PartsP", "false"],
      ["Rule checks", "false"],
      ["Simulation", "false"],
    ])
    act(() => items()[2].click())
    expect(uiApi().panels).toEqual(["inspect", "checks"])
    expect(host.querySelector("[role=menu]")).toBeNull()
    // Inspect is behind Rule checks now: a click brings it to the front, the next closes it.
    open()
    act(() => items()[0].click())
    expect(groupOf(useDock.getState().root, "inspect")!.active).toBe("inspect")
    open()
    act(() => items()[0].click())
    expect(uiApi().panels).toEqual(["checks"])
  })

  it("ends with Reset layout, which puts the right panel back as it first opens", () => {
    open()
    const reset = host.querySelector<HTMLButtonElement>("[role=menuitem]")!
    expect(reset.textContent).toBe("Reset layout")
    expect(host.querySelector("[role=menu]")!.lastElementChild).toBe(reset)
    act(() => reset.click())
    expect(groups(useDock.getState().root).map((g) => g.tabs)).toEqual(groups(defaultLayout()).map((g) => g.tabs))
  })
})

describe("the top bar beside Tools", () => {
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

  // A button by its name: its label, or the words on it (Tools, Share).
  const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("header button")]
  const nameOf = (b: HTMLButtonElement) => b.getAttribute("aria-label") ?? b.textContent
  const button = (name: string) => buttons().find((b) => nameOf(b) === name) ?? null
  const order = () => buttons().map(nameOf)
  const lineBetween = (a: Element, b: Element) =>
    [...host.querySelectorAll("header span.w-px")].some((s) => a.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING && s.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

  it("puts Tools, then Search, Version history and Export on the right, a line, Undo and Redo, a line, then Share before Settings", () => {
    connectProjectStorage({ ...memoryStorage().storage, sharing: {} as SharingSource })
    act(() => root.render(<TopBar />))
    const names = order()
    const tools = names.indexOf("Tools")
    expect(names.indexOf("3D")).toBeLessThan(tools)
    expect(names.slice(tools, tools + 8)).toEqual(["Tools", "Search commands", "Version history", "Export", "Undo", "Redo", "Share", "Settings"])
    // The Tools button has no outline of its own, as the icon buttons beside it have none.
    expect(button("Tools")!.className).not.toMatch(/\bborder\b/)
    expect(lineBetween(button("Export")!, button("Undo")!)).toBe(true)
    expect(lineBetween(button("Redo")!, button("Share")!)).toBe(true)
    // Share is the one cherry button, as the way to bring someone in.
    expect(button("Share")!.className).toMatch(/\bbg-brand\b/)
  })

  it("has Share, Version history and Export as buttons of their own, where storage keeps a history and shares", () => {
    dockApi().setLayout({ kind: "split", id: "c", dir: "col", sizes: [0.5, 0.5], children: [
      { kind: "group", id: "top", tabs: ["inspect"], active: "inspect" },
      { kind: "group", id: "bottom", tabs: ["parts"], active: "parts" },
    ] })
    connectProjectStorage({ ...memoryStorage().storage, sharing: {} as SharingSource })
    act(() => root.render(<TopBar />))
    const at = order()
    expect(at.indexOf("Export") - at.indexOf("Version history")).toBe(1)
    expect(at.indexOf("Settings") - at.indexOf("Share")).toBe(1)
    // Version history opens in the right panel, lit while it shows.
    const history = button("Version history")!
    expect(history.getAttribute("aria-pressed")).toBe("false")
    act(() => history.click())
    expect(groupOf(useDock.getState().root, "history")!.id).toBe("top")
    expect(history.getAttribute("aria-pressed")).toBe("true")
    act(() => history.click())
    expect(uiApi().panels).toEqual(["inspect", "parts"])
    expect(history.getAttribute("aria-pressed")).toBe("false")
    // None is in a menu.
    act(() => host.querySelector<HTMLButtonElement>("button[aria-haspopup=menu]")!.click())
    const tools = host.querySelector("[role=menu][aria-label=Tools]")!.textContent
    expect(tools).not.toContain("Version history")
    expect(tools).not.toContain("Export")
    act(() => button("Settings")!.click())
    expect(host.querySelector("[role=menu][aria-label=Settings]")!.textContent).not.toContain("Share")
  })

  it("has Export alone where this browser keeps the projects", () => {
    act(() => root.render(<TopBar />))
    expect(button("Version history")).toBeNull()
    expect(button("Share")).toBeNull()
    expect(button("Export")).not.toBeNull()
  })
})

describe("a group's + menu", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    dockApi().setLayout({ kind: "split", id: "c", dir: "col", sizes: [0.5, 0.5], children: [
      { kind: "group", id: "top", tabs: ["checks", "parts"], active: "checks" },
      { kind: "group", id: "tools", tabs: ["inspect"], active: "inspect" },
    ] })
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => root.render(<Dock Body={() => null} available={(t) => t !== "history"} />))
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const plus = (group: number) => host.querySelectorAll<HTMLButtonElement>('button[aria-label="Add a tab"]')[group]
  const menu = () => document.querySelector("[role=menu][aria-label='Add a tab']")
  const item = (name: string) => [...menu()!.querySelectorAll<HTMLButtonElement>("[role=menuitemcheckbox]")].find((b) => b.textContent?.startsWith(name))!

  it("follows each group's tabs, lists the tool panels with this group's checked, and opens a pick here", () => {
    act(() => plus(1).click())
    expect([...menu()!.querySelectorAll("[role=menuitemcheckbox]")].map((b) => [b.textContent, b.getAttribute("aria-checked")])).toEqual([
      ["InspectI", "true"],
      ["PartsP", "false"],
      ["Rule checks", "false"],
      ["Simulation", "false"],
    ])
    // Open in another group: it comes here, in front.
    act(() => item("Parts").click())
    expect(menu()).toBeNull()
    expect(groupOf(useDock.getState().root, "parts")).toMatchObject({ id: "tools", tabs: ["inspect", "parts"], active: "parts" })
    // Already here: it comes to the front, where it is.
    act(() => plus(1).click())
    act(() => item("Inspect").click())
    expect(groupOf(useDock.getState().root, "inspect")).toMatchObject({ tabs: ["inspect", "parts"], active: "inspect" })
    // The last tab of a group taken away: the group goes, and the other holds every tab.
    act(() => plus(0).click())
    act(() => item("Parts").click())
    act(() => plus(0).click())
    act(() => item("Inspect").click())
    expect(groups(useDock.getState().root).map((g) => [g.id, g.tabs])).toEqual([["top", ["checks", "parts", "inspect"]]])
  })

  it("closes on Escape or a press outside it", () => {
    act(() => plus(0).click())
    expect(menu()).not.toBeNull()
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })))
    expect(menu()).toBeNull()
    act(() => plus(0).click())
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
    expect(keysOf("Show or hide Inspect")).toBe("I")
    expect(keysOf("Show or hide Parts")).toBe("P")
    expect(keysOf("Line")).toBe("⇧P")
    expect(keysOf("Polygon")).toBe("⇧P")
    // Escape closes it.
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(host.querySelector("[role=dialog]")).toBeNull()
  })
})
