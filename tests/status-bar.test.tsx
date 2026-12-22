// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { addComponent, createProject } from "../src/model/ops"
import { StatusBar } from "../src/panels/StatusBar"
import { useProjectStore } from "../src/store/projectStore"
import { uiApi, useUi } from "../src/store/uiStore"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The status bar on the schematic says its grid and the pointer in the units the user picked, as the Inspector says the schematic's sizes:
// a schematic unit is half an inch (its grid of 0.1 is KiCad's 50 mil), so a raw "0.1" beside "mm" read as a tenth of a millimetre.

describe("the status bar on the schematic", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    useProjectStore.getState().open(createProject("status"))
    uiApi().setView("schematic")
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => root.render(<StatusBar />))
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    uiApi().updateSettings({ units: "mm" })
    useUi.setState({ cursor: null, selection: [] })
  })

  const text = () => host.textContent ?? ""
  const position = () => host.querySelector("[aria-label='Cursor position']")?.textContent

  it("says the grid and the pointer in millimetres, or in mils", () => {
    act(() => uiApi().updateSettings({ units: "mm" }))
    act(() => useUi.setState({ cursor: { x: 1, y: -0.5 } }))
    expect(text()).toContain("Grid 1.27 mm")
    expect(position()).toBe("X12.70Y-6.35")
    act(() => uiApi().updateSettings({ units: "mil" }))
    expect(text()).toContain("Grid 50 mil")
    expect(position()).toBe("X500Y-250")
  })

  it("names what is selected, and not what an undo took away", () => {
    const { project, component } = addComponent(createProject("status"), "resistor", { sch: { x: 0, y: 0 } })
    act(() => useProjectStore.getState().open(project))
    act(() => useUi.setState({ selection: [`c:${component.id}`] }))
    expect(text()).toContain(`${component.ref} selected`)
    act(() => useUi.setState({ selection: ["c:gone"] }))
    expect(text()).toContain("Nothing selected")
  })
})
