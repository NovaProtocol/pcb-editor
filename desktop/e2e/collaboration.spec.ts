import type { ElectronApplication, Page } from "@playwright/test"
import { expect, test } from "./launch"

/**
 * Two people on one project, as two windows of the app (File > New Window): the main process keeps
 * the project's file and sends each window the other's edits, as the hosted app's server sends a
 * collaborator's, and the windows see each other's faces, cursors and selections through a
 * `BroadcastChannel` (`renderer/storage.ts`). So the live sync and presence run here as they do
 * between two accounts, with no backend. What the hosted app adds (access, invitations) is tested
 * there.
 */

type Hook = {
  __cherryblossom: {
    projectApi: () => {
      project: { name: string; components: { id: string; ref: string }[] }
      commit: (fn: (p: unknown) => unknown) => void
      undo: () => void
    }
    uiApi: () => { select: (ids: string[]) => void; view: string }
    projectStore: { setState: (s: { role: string }) => void }
  }
}

const hook = (page: Page) => page.waitForFunction(() => "__cherryblossom" in window)

async function newProject(page: Page) {
  await page.getByRole("button", { name: "New project" }).click()
  await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible()
  await hook(page)
}

/** A second window from the File menu, as the user opens one; it opens on the dashboard. */
async function newWindow(app: ElectronApplication): Promise<Page> {
  const [window] = await Promise.all([
    app.waitForEvent("window"),
    app.evaluate(({ Menu }) => {
      const file = Menu.getApplicationMenu()!.items.find((item) => item.label === "File")!
      file.submenu!.items.find((item) => item.label === "New Window")!.click()
    }),
  ])
  await expect(window.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible({ timeout: 30_000 })
  return window
}

/** A new project in the first window, and open in a second one too. */
async function openTwice(app: ElectronApplication, page: Page) {
  await newProject(page)
  const other = await newWindow(app)
  await other.goto(page.url())
  await expect(other.getByRole("textbox", { name: "Project name" })).toBeVisible()
  await hook(other)
  return other
}

const addResistor = (page: Page, id: string) =>
  page.evaluate((id) => {
    ;(window as unknown as Hook).__cherryblossom.projectApi().commit((p) => {
      const project = p as { components: unknown[] }
      return {
        ...project,
        components: [
          ...project.components,
          { id, partId: "resistor", ref: "R1", props: { value: "10k" }, footprint: "0603", sch: { x: 0, y: 0, rot: 0 }, pcb: { x: 0, y: 0, rot: 0, side: "top", placed: false } },
        ],
      }
    })
  }, id)

test.describe("working on one project together", () => {
  test("each sees the other's edits, cursor and selection, and undo takes back only your own", async ({ app, page }) => {
    test.slow()
    const other = await openTwice(app, page)
    await expect(page.getByLabel("People on this project")).toBeVisible({ timeout: 10_000 })
    await expect(other.getByLabel("People on this project")).toBeVisible()

    await addResistor(page, "c_e2e")
    await expect.poll(() => other.evaluate(() => (window as unknown as Hook).__cherryblossom.projectApi().project.components.length)).toBe(1)

    // A pointer moving over one window's canvas is a cursor on the other's.
    await page.evaluate(() => (window as unknown as Hook).__cherryblossom.uiApi().select(["c:c_e2e"]))
    const canvas = (await page.locator("main").first().boundingBox())!
    for (let i = 0; i < 8; i++) {
      await page.mouse.move(canvas.x + canvas.width / 2 + i * 10, canvas.y + canvas.height / 2)
      await page.waitForTimeout(50)
    }
    await expect(other.locator("[data-peer-cursor]")).toHaveCount(1)

    // A rename in the other window lands here.
    await other.getByRole("textbox", { name: "Project name" }).fill("Shared board")
    await other.getByRole("textbox", { name: "Project name" }).press("Enter")
    await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue("Shared board")

    // Undo here takes back this window's resistor and leaves the other's rename.
    await page.evaluate(() => (window as unknown as Hook).__cherryblossom.projectApi().undo())
    await expect.poll(() => other.evaluate(() => (window as unknown as Hook).__cherryblossom.projectApi().project.components.length)).toBe(0)
    await expect(other.getByRole("textbox", { name: "Project name" })).toHaveValue("Shared board")
  })

  test("a part someone else deletes leaves your selection, and you're told", async ({ app, page }) => {
    const other = await openTwice(app, page)
    await addResistor(page, "c_gone")
    await expect.poll(() => other.evaluate(() => (window as unknown as Hook).__cherryblossom.projectApi().project.components.length)).toBe(1)
    await page.evaluate(() => (window as unknown as Hook).__cherryblossom.uiApi().select(["c:c_gone"]))
    await other.evaluate(() =>
      (window as unknown as Hook).__cherryblossom.projectApi().commit((p) => ({ ...(p as object), components: [] })),
    )
    await expect(page.getByText(/deleted R1, which you had selected/)).toBeVisible()
  })

  test("following someone takes you to their view", async ({ app, page }) => {
    const other = await openTwice(app, page)
    await expect(other.getByRole("button", { name: /^Follow / })).toBeVisible({ timeout: 10_000 })
    await other.getByRole("button", { name: /^Follow / }).click()
    await expect(other.getByText(/^Following /)).toBeVisible()
    await page.getByRole("tab", { name: "PCB" }).click()
    await expect.poll(() => other.evaluate(() => (window as unknown as Hook).__cherryblossom.uiApi().view)).toBe("pcb")
    // Esc hands the view back.
    await other.keyboard.press("Escape")
    await expect(other.getByText(/^Following /)).toHaveCount(0)
  })

  test("opening the PCB places this window's new parts, and leaves someone else's for a click", async ({ app, page }) => {
    // An assistant over MCP placed parts a call at a time, and the user's window, opening its PCB view between two of its calls,
    // put every part the assistant hadn't reached yet on the board.
    const other = await openTwice(app, page)
    const placed = (p: Page) =>
      p.evaluate(() => (window as unknown as Hook).__cherryblossom.projectApi().project.components.map((c) => `${c.ref} ${(c as unknown as { pcb: { placed: boolean } }).pcb.placed}`))
    await addResistor(page, "c_mine")
    await expect.poll(() => placed(other)).toEqual(["R1 false"])

    await other.getByRole("tab", { name: "PCB" }).click()
    await expect(other.locator("[data-unplaced]")).toHaveText(/R1 isn't on the board yet/)
    await other.waitForTimeout(500)
    expect(await placed(other)).toEqual(["R1 false"])

    // The window that added it places it when it opens the PCB, and the note goes in both.
    await page.getByRole("tab", { name: "PCB" }).click()
    await expect.poll(() => placed(other)).toEqual(["R1 true"])
    await expect(other.locator("[data-unplaced]")).toHaveCount(0)

    // A part added elsewhere while the PCB is open waits too, until Place it.
    await other.evaluate(() =>
      (window as unknown as Hook).__cherryblossom.projectApi().commit((p) => {
        const project = p as { components: unknown[] }
        const r2 = { id: "c_theirs", partId: "resistor", ref: "R2", props: { value: "1k" }, footprint: "0603", sch: { x: 4, y: 0, rot: 0 }, pcb: { x: 0, y: 0, rot: 0, side: "top", placed: false } }
        return { ...project, components: [...project.components, r2] }
      }),
    )
    const note = page.locator("[data-unplaced]")
    await expect(note).toHaveText(/R2 isn't on the board yet/)
    expect(await placed(page)).toEqual(["R1 true", "R2 false"])
    await note.getByRole("button", { name: "Place it" }).click()
    await expect.poll(() => placed(other)).toEqual(["R1 true", "R2 true"])
    await expect(note).toHaveCount(0)
  })
})

// The Share dialog and a signed-out visitor need an account (`account`, `storage.sharing`), which
// the app has none of: the hosted app's own suite covers them.
test.describe("addresses and viewers", () => {
  test("a project's address opens on the view it names, and follows the view shown", async ({ page }) => {
    // Several loads of the editor and the 3D view, which is slow on software WebGL.
    test.slow()
    await newProject(page)
    const address = page.url()
    await page.goto(`${address}?view=pcb`)
    await expect(page.getByRole("tab", { name: "PCB", exact: true })).toHaveAttribute("aria-selected", "true")
    await page.getByRole("tab", { name: "Schematic", exact: true }).click()
    await expect(page).toHaveURL(address)
    await page.getByRole("tab", { name: "PCB", exact: true }).click()
    await expect(page).toHaveURL(`${address}?view=pcb`)
    // 3D last: on software WebGL, navigating away from the 3D view can stall past the test's timeout.
    await page.goto(`${address}?view=sch`)
    await expect(page.getByRole("tab", { name: "Schematic", exact: true })).toHaveAttribute("aria-selected", "true")
    await page.getByRole("tab", { name: "3D", exact: true }).click()
    await expect(page).toHaveURL(`${address}?view=3d`)
  })

  test("a viewer looks, and is told when they try to change something", async ({ page }) => {
    // The projects folder has no viewers (every project there is the user's own), so the hook puts the editor in a viewer's
    // state, as the browser suite's did.
    await newProject(page)
    await page.evaluate(() => (window as unknown as Hook).__cherryblossom.projectStore.setState({ role: "viewer" }))
    await expect(page.getByText("View only")).toBeVisible()
    await expect(page.getByRole("button", { name: "Wire", exact: true })).toBeDisabled()
    await page.evaluate(() => (window as unknown as Hook).__cherryblossom.projectApi().commit((p) => ({ ...(p as object), name: "Changed" })))
    await expect(page.getByText(/You can view this project, not change it/)).toBeVisible()
    await expect(page.getByRole("textbox", { name: "Project name" })).not.toHaveValue("Changed")
  })
})
