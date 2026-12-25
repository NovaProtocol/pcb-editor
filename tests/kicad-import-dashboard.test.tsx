// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ProjectFileError } from "../src/model/projectFile"
import { Dashboard } from "../src/pages/Dashboard"
import { actionFailure } from "../src/store/projectActions"
import { stubLocalStorage, fakeStorage } from "./kicad-import-helpers"

// The editor's own dashboard (the development harness's home): what a drop and the new button do.

const actions = vi.hoisted(() => ({ importProjectFile: vi.fn(async () => "imported-id") }))
vi.mock("../src/store/projectActions", async (orig) => ({ ...(await orig<typeof import("../src/store/projectActions")>()), ...actions }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
beforeEach(() => {
  stubLocalStorage()
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const drop = (files: File[]) => {
  const e = new Event("drop", { bubbles: true, cancelable: true })
  Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], files, items: files.map(() => ({ kind: "file", webkitGetAsEntry: () => null })) } })
  act(() => void host.querySelector("[data-scroll-root]")!.dispatchEvent(e))
}

describe("the editor's dashboard", () => {
  it("has one Import menu offering a project file, KiCad, Altium and EAGLE, each opening the picker on its own files", () => {
    act(() => root.render(<Dashboard storage={fakeStorage().storage} />))
    const importButton = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Import")!
    expect(importButton.getAttribute("aria-haspopup")).toBe("menu")
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.includes("Import KiCad"))).toBe(false)
    act(() => importButton.click())
    const items = [...host.querySelectorAll('[role="menuitem"]')]
    expect(items.map((i) => i.querySelector("span span")?.textContent)).toEqual(["Cherry Blossom project", "KiCad", "Altium Designer", "EAGLE"])
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Design files"]')!
    expect(input.multiple).toBe(true)
    const clicked = vi.spyOn(input, "click").mockImplementation(() => {})
    const pick = (label: string) => {
      act(() => importButton.click())
      const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((i) => i.querySelector("span span")?.textContent === label)!
      act(() => item.click())
      return input.accept
    }
    act(() => importButton.click())
    expect(pick("Altium Designer")).toBe(".PrjPcb,.PcbDoc,.SchDoc,.zip")
    expect(pick("EAGLE")).toBe(".brd,.sch,.zip")
    const kicad = pick("KiCad")
    expect(kicad).toContain(".kicad_pcb")
    expect(kicad).toContain(".zip")
    expect(clicked).toHaveBeenCalledTimes(3)
    expect(host.querySelector('[role="menu"]')).toBeNull()
  })

  it("a dropped .json goes to the project file import, as before", () => {
    act(() => root.render(<Dashboard storage={fakeStorage().storage} />))
    const json = new File(["{}"], "project.json")
    drop([json])
    expect(actions.importProjectFile).toHaveBeenCalledWith(expect.anything(), json)
  })

  it("two dropped .json files still go to the project file import", () => {
    act(() => root.render(<Dashboard storage={fakeStorage().storage} />))
    const a = new File(["{}"], "a.json")
    drop([a, new File(["{}"], "b.json")])
    expect(actions.importProjectFile).toHaveBeenCalledWith(expect.anything(), a)
  })

  it("a dropped board goes to the KiCad import: its progress shows, not the project file import", () => {
    act(() => root.render(<Dashboard storage={fakeStorage().storage} />))
    drop([new File(["x"], "board.kicad_pcb")])
    expect(actions.importProjectFile).not.toHaveBeenCalled()
    // The tool is said once the files have said it; a drop starts with no menu choice to go by.
    expect(document.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toMatch(/^Importing (your design|from KiCad)$/)
  })

  it("a drop with a .json among KiCad files is KiCad's", () => {
    act(() => root.render(<Dashboard storage={fakeStorage().storage} />))
    drop([new File(["{}"], "a.json"), new File(["x"], "b.kicad_pcb")])
    expect(actions.importProjectFile).not.toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it("says where projects are kept: this browser, or the desktop app's projects folder, never a browser there", () => {
    act(() => root.render(<Dashboard storage={fakeStorage().storage} />))
    expect(host.textContent).toContain("all in the browser")
    expect(host.textContent).toContain("Projects are saved in this browser.")
    act(() => root.render(<Dashboard storage={fakeStorage({ location: "folder" }).storage} />))
    expect(host.textContent).toContain("all on your computer")
    expect(host.textContent).toContain("each a file in your projects folder on this computer")
    expect(host.textContent).not.toMatch(/browser/i)
  })

  it("describes the self-hosted server storage and backups, never a projects folder on this computer", () => {
    act(() => root.render(<Dashboard storage={fakeStorage({ location: "server" }).storage} />))
    expect(host.textContent).toContain("all saved on this server")
    expect(host.textContent).toContain("Projects are saved on this server as you work.")
    expect(host.textContent).toContain("Use Export (or Download project file) to back one up")
    expect(host.textContent).not.toMatch(/your computer|projects folder on this computer|in this browser/i)

    const failing = fakeStorage({
      location: "server",
      watchList: (_listener, onError) => {
        onError(new Error("offline"))
        return () => {}
      },
    }).storage
    act(() => root.render(<Dashboard storage={failing} />))
    expect(host.textContent).toContain("Couldn't load projects from the server. Check that it is running and reload the page.")
    expect(host.textContent).not.toMatch(/projects folder|your computer/i)
  })

  it("asks a desktop user to install a newer Cherry Blossom, and a browser's to reload", () => {
    const tooNew = new ProjectFileError("too_new", "")
    expect(actionFailure(tooNew, "open it", "folder")).toContain("Install the latest version")
    expect(actionFailure(tooNew, "open it", "browser")).toContain("Reload the page")
    // The desktop app's account projects: a newer editor is installed there too, not reloaded.
    expect(actionFailure(tooNew, "open it", "account", true)).toContain("Install the latest version")
    expect(actionFailure(new Error("x"), "rename it", "folder")).toBe("Couldn't rename it. Check that the projects folder is still there and try again.")
    expect(actionFailure(new Error("x"), "rename it")).toBe("Couldn't rename it. Check your connection and try again.")
    expect(actionFailure(new Error("x"), "rename it", "server")).toBe("Couldn't rename it. Check that the server is running and try again.")
    expect(actionFailure(tooNew, "open it", "server")).toContain("Reload the page")
  })
})
