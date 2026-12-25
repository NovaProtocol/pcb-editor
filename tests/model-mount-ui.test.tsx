// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { fileModel } from "../src/model/models3d"
import { ModelControls } from "../src/panels/ModelSection"

// Disabled mounting choices explain themselves visibly and through aria-describedby, not only in a hover title.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const model = fileModel("a".repeat(64), "part.stl", "stl")
const render = (footprint: string) =>
  act(() =>
    root.render(
      <ModelControls
        model={model}
        builtIn={null}
        partId="part-1"
        footprint={footprint}
        lcsc={null}
        searchText="part"
        onChange={() => {}}
      />,
    ),
  )

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("mounting help for disabled choices", () => {
  it("shows both requirements and links the Mounting control to them for an SMD footprint", () => {
    render("soic8")
    const trigger = document.querySelector('[role="combobox"][aria-label="Mounting"]')!
    expect(trigger.getAttribute("aria-describedby")).toBe("mounting-help")
    const help = document.getElementById("mounting-help")!
    expect(help.textContent).toContain("On female socket: needs a footprint with plated through-hole pads.")
    expect(help.textContent).toContain("On IC socket: DIP footprints only.")
  })

  it("shows only the IC socket DIP requirement on a through-hole pin header", () => {
    render("pinrow4")
    const trigger = document.querySelector('[role="combobox"][aria-label="Mounting"]')!
    expect(trigger.getAttribute("aria-describedby")).toBe("mounting-help")
    const help = document.getElementById("mounting-help")!
    expect(help.textContent).toContain("On IC socket: DIP footprints only.")
    expect(help.textContent).not.toContain("female socket")
  })

  it("omits the help and aria-describedby when both choices are available on a DIP footprint", () => {
    render("dip8")
    const trigger = document.querySelector('[role="combobox"][aria-label="Mounting"]')!
    expect(trigger.getAttribute("aria-describedby")).toBeNull()
    expect(document.getElementById("mounting-help")).toBeNull()
  })
})
