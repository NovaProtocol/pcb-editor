// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { SettingsMenu } from "../src/panels/SettingsMenu"
import { useDock as useClassicDock } from "../src/store/classicDock"
import { useDock } from "../src/store/dock"
import { DEFAULT_SETTINGS, loadSettings } from "../src/store/settings"
import { isWorkstation, uiApi, useUi } from "../src/store/uiStore"

// The workstation layout is the desktop app's default: New layout in the Settings menu turns it off, back to the classic layout, and on again.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const set = (on: boolean) => useUi.setState((s) => ({ settings: { ...s.settings, workstationLayout: on } }))

beforeEach(() => set(false))

describe("which layout shows", () => {
  it("is the workstation one unless the user turned it off", () => {
    expect(DEFAULT_SETTINGS.workstationLayout).toBe(true)
    localStorage.removeItem("cherryblossom:editor:settings")
    expect(loadSettings().workstationLayout).toBe(true)
    // Settings kept before the layout was a choice say nothing of it: the workstation one.
    localStorage.setItem("cherryblossom:editor:settings", JSON.stringify({ projectsView: "list" }))
    expect(loadSettings().workstationLayout).toBe(true)
    localStorage.setItem("cherryblossom:editor:settings", JSON.stringify({ workstationLayout: false }))
    expect(loadSettings().workstationLayout).toBe(false)
    localStorage.removeItem("cherryblossom:editor:settings")
  })

  it("is the classic one while the user has it off", () => {
    expect(isWorkstation()).toBe(false)
    act(() => set(true))
    expect(isWorkstation()).toBe(true)
  })

  it("keeps the panels open of the layout shown, and each layout's own right panel as it was", () => {
    useClassicDock.getState().setLayout({ kind: "group", id: "g", tabs: ["inspect", "parts"], active: "inspect" })
    useDock.getState().resetLayouts()
    expect(uiApi().panels).toEqual(["inspect", "parts"])
    act(() => set(true))
    expect(uiApi().panels).toEqual(expect.arrayContaining(["inspect", "nets", "simulate"]))
    expect(uiApi().panels).not.toContain("checks")
    act(() => set(false))
    expect(uiApi().panels).toEqual(["inspect", "parts"])
  })

  it("opens a board setting as a page of Inspect in the classic layout, and as its tab in the workstation one", () => {
    uiApi().openPanel("nets")
    expect(uiApi().projectPage).toBe("nets")
    expect(uiApi().panels).toContain("inspect")
    // The classic layout keeps the differential pairs on its Nets page.
    uiApi().openProjectPage("rules", "diff-pairs")
    expect(uiApi().projectPage).toBe("nets")
    act(() => set(true))
    uiApi().setView("schematic")
    uiApi().openPanel("nets")
    expect(useDock.getState().layout?.active).toBe("nets")
  })
})

describe("the switch in the Settings menu", () => {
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
  })
  const open = (previews = true) => {
    act(() => root.render(<SettingsMenu previews={previews} />))
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click())
  }
  const row = () => host.querySelector<HTMLButtonElement>('[role=menuitemcheckbox][aria-label="New layout"]')

  it("is in the editor's Settings menu, checked while the workstation layout shows", () => {
    open()
    expect(row()?.getAttribute("aria-checked")).toBe("false")
    act(() => set(true))
    expect(row()?.getAttribute("aria-checked")).toBe("true")
  })

  it("is never on the dashboard's Settings menu", () => {
    open(false)
    expect(row()).toBeNull()
  })

  it("turns the workstation layout on and off, and keeps it in this browser", () => {
    open()
    act(() => row()!.click())
    expect(isWorkstation()).toBe(true)
    expect(JSON.parse(localStorage.getItem("cherryblossom:editor:settings")!).workstationLayout).toBe(true)
    // The menu closed with the pick; open again, the switch turns it off.
    open()
    act(() => row()!.click())
    expect(isWorkstation()).toBe(false)
    expect(JSON.parse(localStorage.getItem("cherryblossom:editor:settings")!).workstationLayout).toBe(false)
  })
})
