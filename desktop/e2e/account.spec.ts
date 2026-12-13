import type { ElectronApplication, Page } from "@playwright/test"
import { expect, HOME, test, type Desktop } from "./launch"

/**
 * The account at the top right of the dashboard and the editor, as on the website, and the account's projects beside
 * the ones on this computer. The sign-in service is a stand-in behind the main process's `net.fetch`, and the browser's
 * part of signing in is the test's: it hands the app's own server on 127.0.0.1 the code. The account's projects
 * themselves are the hosted app's, which this suite has no network to reach; the unit tests (`tests/cloud.test.ts`) hold
 * the app to the backend's shapes.
 */

const SITE = "https://www.trycherryblossom.com"

/** The sign-in service as the main process reaches it, signing in as Ada; everything else is offline, as in the rest of the suite. */
async function standInSignIn(app: ElectronApplication) {
  await app.evaluate(({ net }) => {
    const token = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, sid: "session_e2e" })).toString("base64url")}.s`
    net.fetch = async (input, init) => {
      const request = new Request(input, init)
      if (request.url === "https://api.workos.com/user_management/authenticate") {
        return Response.json({ user: { id: "user_e2e", email: "ada@example.com", first_name: "Ada", last_name: "Lovelace" }, access_token: token, refresh_token: "refresh-e2e" })
      }
      if (request.url.startsWith("https://api.workos.com/user_management/sessions/logout")) return new Response(null, { status: 302 })
      throw new TypeError("Failed to fetch: the e2e suite has no network.")
    }
  })
}

/** The browser's part: the sign-in page the app opened answers its server on 127.0.0.1. */
async function finishSignIn(desktop: Desktop) {
  await expect.poll(async () => (await desktop.opened()).filter((u) => u.includes("/user_management/authorize")).length).toBe(1)
  const authorize = new URL((await desktop.opened()).find((u) => u.includes("/user_management/authorize"))!)
  const back = new URL(authorize.searchParams.get("redirect_uri")!)
  back.search = new URLSearchParams({ code: "code-e2e", state: authorize.searchParams.get("state")! }).toString()
  expect(await (await fetch(back)).text()).toContain("You're signed in")
}

const header = (page: Page) => page.locator("header").first()

test("signed out, the top right offers to sign in, and the account's projects say how to get them", async ({ page }) => {
  await expect(header(page).getByRole("button", { name: "Sign in" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Account" })).toHaveCount(0)
  await expect(page.getByRole("tab", { name: "This computer" })).toHaveAttribute("aria-selected", "true")

  await page.getByRole("tab", { name: "Cloud" }).click()
  await expect(page).toHaveURL(`${HOME}cloud`)
  await expect(page.getByRole("heading", { name: "Your Cherry Blossom projects" })).toBeVisible()
  await page.getByRole("button", { name: "Back to the projects on this computer" }).click()
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible()
  await expect(page).toHaveURL(HOME)
})

test("signing in from the top right puts the account there, in the dashboard and the editor, with its pages and a way out", async ({ page, app, desktop }) => {
  await standInSignIn(app)
  await header(page).getByRole("button", { name: "Sign in" }).click()
  // Waiting for the browser, the button says so.
  await expect(header(page).getByRole("button", { name: "Signing in…" })).toBeVisible()
  await finishSignIn(desktop)

  const account = header(page).getByRole("button", { name: "Account" })
  await expect(account).toBeVisible()
  await expect(header(page).getByRole("button", { name: "Sign in" })).toHaveCount(0)

  // The same menu in the editor's top bar.
  await page.getByRole("button", { name: "New project" }).click()
  await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible()
  await page.getByRole("button", { name: "Account" }).click()
  const menu = page.getByRole("menu", { name: "Account" })
  await expect(menu.getByText("Ada Lovelace")).toBeVisible()
  await expect(menu.getByText("ada@example.com")).toBeVisible()

  // The account's settings are the website's, in the browser; the window stays on the project.
  const url = page.url()
  await menu.getByRole("menuitem", { name: "Account settings" }).click()
  await expect.poll(async () => (await desktop.opened()).at(-1)).toBe(`${SITE}/account`)
  expect(page.url()).toBe(url)

  // All projects is the app's own dashboard.
  await page.getByRole("button", { name: "Account" }).click()
  await page.getByRole("menu", { name: "Account" }).getByRole("menuitem", { name: "All projects" }).click()
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible()
  await expect(page).toHaveURL(HOME)

  // Signing out, from the menu: the top right offers to sign in again.
  await header(page).getByRole("button", { name: "Account" }).click()
  await page.getByRole("menu", { name: "Account" }).getByRole("menuitem", { name: "Sign out" }).click()
  await expect(header(page).getByRole("button", { name: "Sign in" })).toBeVisible()
})

test("signed in, the account's projects are a page of their own; with no way to reach them, it says so and leads back", async ({ page, app, desktop }) => {
  await standInSignIn(app)
  await header(page).getByRole("button", { name: "Sign in" }).click()
  await finishSignIn(desktop)
  await expect(header(page).getByRole("button", { name: "Account" })).toBeVisible()

  await page.getByRole("tab", { name: "Cloud" }).click()
  await expect(page).toHaveURL(`${HOME}cloud`)
  // The suite has no network: the hosted app can't say where the account's projects are.
  await expect(page.getByText("Couldn't reach Cherry Blossom to open your account's projects. Check your connection.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible()
  await page.getByRole("button", { name: "Back to the projects on this computer" }).click()
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible()
})

test("a project on this computer offers a copy to the account, once signed in", async ({ page, app, desktop }) => {
  await page.getByRole("button", { name: "New project" }).click()
  await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible()
  await page.getByRole("button", { name: "All projects" }).click()
  const more = page.getByRole("button", { name: /^More actions for / }).first()
  await more.click()
  await expect(page.getByRole("menuitem", { name: "Copy to Cloud" })).toHaveCount(0)
  await page.keyboard.press("Escape")

  await standInSignIn(app)
  await header(page).getByRole("button", { name: "Sign in" }).click()
  await finishSignIn(desktop)
  await expect(header(page).getByRole("button", { name: "Account" })).toBeVisible()
  await more.click()
  await expect(page.getByRole("menuitem", { name: "Copy to Cloud" })).toBeVisible()
})

test("a page with edits still on their way asks, through the app, before it goes", async ({ page, app }) => {
  await page.getByRole("button", { name: "New project" }).click()
  await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible()
  const project = page.url()
  // Edits that haven't landed, as offline in the account's place: the editor asks the page to stay.
  await page.evaluate(() => window.addEventListener("beforeunload", (e) => e.preventDefault()))
  const answer = (choice: number) =>
    app.evaluate(({ dialog }, choice) => {
      const asked = ((globalThis as { __asked?: string[] }).__asked ??= [])
      dialog.showMessageBoxSync = ((_window: unknown, options: { message: string }) => (asked.push(options.message), choice)) as typeof dialog.showMessageBoxSync
    }, choice)
  const asked = () => app.evaluate(() => (globalThis as { __asked?: string[] }).__asked ?? [])

  // Stay: the page is kept.
  await answer(0)
  await page.evaluate(() => window.location.assign("/cloud"))
  await expect.poll(asked).toEqual(["Your latest edits aren't saved yet"])
  expect(page.url()).toBe(project)

  // Leave: it goes.
  await answer(1)
  await page.evaluate(() => window.location.assign("/cloud"))
  await expect(page).toHaveURL(`${HOME}cloud`)
  expect(await asked()).toHaveLength(2)
})

test("a window closed while its page is still sending edits waits for them, then closes, without asking", async ({ page, app }) => {
  await page.getByRole("button", { name: "New project" }).click()
  await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible()
  // A second window, so closing one leaves the app running.
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.flatMap((m) => m.submenu?.items ?? []).find((i) => i.label === "New Window")!.click())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length)).toBe(2)
  // Edits that land a second from now.
  await page.evaluate(() => {
    const landed = Date.now() + 1_000
    window.addEventListener("beforeunload", (e) => {
      if (Date.now() < landed) e.preventDefault()
    })
  })
  await app.evaluate(({ dialog }) => {
    const asked: string[] = ((globalThis as { __asked?: string[] }).__asked = [])
    dialog.showMessageBoxSync = ((_window: unknown, options: { message: string }) => (asked.push(options.message), 0)) as typeof dialog.showMessageBoxSync
  })
  const closed = page.waitForEvent("close")
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/p/"))!.close())
  await closed
  expect(await app.evaluate(() => (globalThis as { __asked?: string[] }).__asked)).toEqual([])
})
