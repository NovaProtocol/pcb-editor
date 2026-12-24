// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SettingsMenu } from "../src/panels/SettingsMenu"
import { AppUpdatesContext, type AppUpdates, type AppUpdateStatus } from "../src/store/appUpdates"

// An installed app's updates in the Settings menu (the desktop app's `AppUpdates`): the version and what to do next as
// the menu's last row, and once an update is found, a pill beside the gear.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function updatesWith(status: AppUpdateStatus): AppUpdates {
  return { version: "0.7.0", status, check: vi.fn(), restart: vi.fn(), download: vi.fn() }
}

function show(updates?: AppUpdates) {
  act(() =>
    root.render(
      <AppUpdatesContext.Provider value={updates}>
        <SettingsMenu />
      </AppUpdatesContext.Provider>,
    ),
  )
}

const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name)
const openMenu = () => act(() => button("Settings")!.click())
/** The menu's last row: its two lines. */
const updateRow = () => {
  const items = host.querySelectorAll('[role="menu"] [role="menuitem"]')
  return items[items.length - 1] as HTMLButtonElement | undefined
}
const pill = () => button("Restart to update") ?? button("Update available")

describe("updates in the Settings menu", () => {
  it("aren't there where the host isn't an installed app (the website)", () => {
    show()
    openMenu()
    expect(host.textContent).not.toContain("Check for updates")
    expect(updateRow()).toBeUndefined()
    expect(pill()).toBeUndefined()
  })

  it("offer a look, which keeps the menu open to show how it goes", () => {
    const updates = updatesWith({ kind: "idle" })
    show(updates)
    openMenu()
    expect(updateRow()?.textContent).toBe("Check for updatesVersion 0.7.0")
    act(() => updateRow()!.click())
    expect(updates.check).toHaveBeenCalledOnce()
    expect(host.querySelector('[role="menu"]')).not.toBeNull()
    expect(pill()).toBeUndefined()
  })

  it("say each step of a look and a download, and offer another look once up to date or after a failure", () => {
    const steps: [AppUpdateStatus, string, boolean][] = [
      [{ kind: "checking" }, "Checking for updates…Version 0.7.0", false],
      [{ kind: "current" }, "Up to dateVersion 0.7.0. Check again", true],
      [{ kind: "failed", message: "Couldn't reach the update server. Try again later." }, "Check for updatesCouldn't reach the update server. Try again later.", true],
      [{ kind: "downloading", version: "0.7.1", percent: null }, "Downloading update…Version 0.7.1", false],
      [{ kind: "downloading", version: "0.7.1", percent: 42.7 }, "Downloading update… 42%Version 0.7.1", false],
      [{ kind: "downloading", version: "0.7.1", percent: 100 }, "Preparing update…Version 0.7.1", false],
      [{ kind: "off", note: "A build from source: no updates" }, "Version 0.7.0A build from source: no updates", false],
    ]
    for (const [status, text, acts] of steps) {
      const updates = updatesWith(status)
      show(updates)
      if (!host.querySelector('[role="menu"]')) openMenu()
      expect(updateRow()?.textContent).toBe(text)
      expect(updateRow()?.getAttribute("aria-disabled")).toBe(String(!acts))
      act(() => updateRow()!.click())
      expect(updates.check).toHaveBeenCalledTimes(acts ? 1 : 0)
      expect(pill()).toBeUndefined()
    }
  })

  it("once an update is downloaded: Restart to update, in the menu and beside the gear", () => {
    const updates = updatesWith({ kind: "ready", version: "0.7.1" })
    show(updates)
    expect(pill()?.textContent).toBe("Restart to update")
    act(() => pill()!.click())
    expect(updates.restart).toHaveBeenCalledOnce()

    openMenu()
    expect(updateRow()?.textContent).toBe("Restart to updateVersion 0.7.1 is ready")
    act(() => updateRow()!.click())
    expect(updates.restart).toHaveBeenCalledTimes(2)
    // It closes the menu: the app is going.
    expect(host.querySelector('[role="menu"]')).toBeNull()
  })

  it("once the restart is asked for: says so beside the gear and in the menu, with nothing more to click", () => {
    const updates = updatesWith({ kind: "restarting", version: "0.7.1" })
    show(updates)
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Restarting…")
    expect(pill()).toBeUndefined()
    openMenu()
    expect(updateRow()?.textContent).toBe("Restarting to update…Version 0.7.1 opens by itself")
    act(() => updateRow()!.click())
    expect(updates.restart).not.toHaveBeenCalled()
  })

  it("where the app can't install it itself: Update available beside the gear, and Download update in the menu", () => {
    const updates = updatesWith({ kind: "available", version: "0.7.1" })
    show(updates)
    expect(pill()?.textContent).toBe("Update available")
    act(() => pill()!.click())
    expect(updates.download).toHaveBeenCalledOnce()

    openMenu()
    expect(updateRow()?.textContent).toBe("Download updateVersion 0.7.1 is out")
    act(() => updateRow()!.click())
    expect(updates.download).toHaveBeenCalledTimes(2)
    expect(updates.restart).not.toHaveBeenCalled()
  })
})
