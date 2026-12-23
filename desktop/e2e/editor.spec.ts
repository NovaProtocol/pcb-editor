import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { ElectronApplication, Page } from "@playwright/test"
import { expect, HOME, test, type Desktop } from "./launch"

// The editor as the app runs it: bundled by Vite into the app's pages, served from its own origin
// and mounted by `renderer/main.tsx` with the projects folder for storage. What can break there is
// the bundling (the stylesheet, the lazy 3D chunk, the workers and their WebAssembly, the examples'
// JSON) and the host (saving, downloads, links), none of which the editor's unit tests see. Each
// test gets an app of its own (`launch.ts`), as the browser suite this came from had a browser
// context of its own.

/** The slice of the editor's development-only `window.__cherryblossom` hook these specs read. */
type EditorProject = ReturnType<EditorHook["__cherryblossom"]["projectApi"]>["project"]

type EditorHook = {
  __cherryblossom: {
    projectApi: () => {
      transientBase: unknown
      commit: (fn: (p: EditorProject) => EditorProject) => void
      project: {
        id: string
        board: { x: number; y: number }
        components: {
          id: string
          ref: string
          partId: string
          props: Record<string, string>
          footprint: string
          sch: { x: number; y: number }
        }[]
        parts?: { id: string; name: string; footprint: string; source?: { pins: string; land: string; supplier?: { lcsc: string } } }[]
        blocks?: { id: string; name: string; components: string[] }[]
        wires: { id: string; points: { x: number; y: number }[] }[]
        traces: { id: string; points: { x: number; y: number }[]; locked?: boolean }[]
        labels: { id: string; name: string; x: number; y: number; kind?: string; sheet?: string }[]
        sheetSymbols?: { id: string; name: string; pins: { id: string; name: string; x: number; y: number }[] }[]
        models?: { part: string; footprint: string; model: { name: string } }[]
      }
    }
    projectStorage: () => { push: (...args: unknown[]) => Promise<unknown> }
    getConnectivity: (project: EditorProject) => { pinNet: Map<string, string> }
    uiApi: () => { sheet: string; select: (ids: string[]) => void; panels: string[]; closePanel: (p: string) => void }
  }
}

const project = (page: Page) => page.evaluate(() => (window as unknown as EditorHook).__cherryblossom.projectApi().project)

/** Where a schematic point is on the page, through the canvas's own transform. */
const at = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([x, y]) => {
      const g = document.querySelector("main svg g") as SVGGraphicsElement
      const m = g.getCTM()!
      const r = g.ownerSVGElement!.getBoundingClientRect()
      return { x: r.left + m.a * x + m.c * y + m.e, y: r.top + m.b * x + m.d * y + m.f }
    },
    [x, y] as const,
  )

/** Where a board point is on the page, through the PCB view's own transform (the largest SVG in the canvas). */
const onScreen = (page: Page, x: number, y: number) =>
  page.evaluate(([x, y]) => {
    const area = (e: Element) => e.getBoundingClientRect().width * e.getBoundingClientRect().height
    const svg = [...document.querySelectorAll("main svg")].sort((a, b) => area(b) - area(a))[0] as SVGSVGElement
    const m = (svg.querySelector("g") as SVGGraphicsElement).getCTM()!
    const r = svg.getBoundingClientRect()
    return { x: r.left + m.a * x + m.c * y + m.e, y: r.top + m.b * x + m.d * y + m.f }
  }, [x, y] as const)

/** The window's size: an app's window has no emulated viewport (`page.viewportSize()` is null). */
const windowSize = (page: Page) => page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))

/** Sizes the app's window (its page, not its frame), as a hand dragging its corner would. */
async function resizeWindow(app: ElectronApplication, page: Page, width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    for (const window of BrowserWindow.getAllWindows()) if (window.isVisible()) window.setContentSize(w, h)
  }, [width, height] as const)
  await expect.poll(() => windowSize(page)).toEqual({ width, height })
}

const hook = (page: Page) => page.waitForFunction(() => "__cherryblossom" in window)

async function newProject(page: Page) {
  if (page.url() !== HOME) await page.goto(HOME)
  await page.getByRole("button", { name: "New project" }).click()
  await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible()
  await hook(page)
}

/** One of the dashboard's examples, opened as a copy of its own. */
async function openExample(page: Page, name: RegExp) {
  if (page.url() !== HOME) await page.goto(HOME)
  await page.getByRole("button", { name }).click()
  await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible()
  await hook(page)
}

/** The open project's id, from the window's address (`/p/<id>`). */
const projectId = (page: Page) => new URL(page.url()).pathname.split("/").pop()!

/** A project's file in the projects folder, as the app wrote it. */
const projectFile = async (dir: string, id: string) =>
  JSON.parse(await readFile(path.join(dir, `${id}.json`), "utf8")) as { format: string; version: number; project: Record<string, unknown> }

/**
 * What `click` downloads. The app saves a download where the system's save dialog says; here it goes
 * to the downloads folder at once (`launch.ts`), so the file is waited for there rather than as
 * Playwright's `download` event, which an app's window doesn't fire.
 */
async function download(desktop: Desktop, click: () => Promise<unknown>, timeout = 15_000) {
  const before = (await desktop.downloads()).length
  await click()
  await expect.poll(async () => (await desktop.downloads()).length, { timeout }).toBeGreaterThan(before)
  const done = (await desktop.downloads())[before]
  expect(done.state).toBe("completed")
  return done
}

/** The panel each tool shows. */
const TOOL_PANEL = { Parts: "Parts library", Properties: "Properties", "Rule checks": "Rule checks" } as const

/**
 * Shows one of the tool panels from the View menu, which hides it if it is already shown (the right panel opens with some, the left column
 * with Parts). The workstation layout, the app's default; the classic layout's Tools menu is `openClassicTool`.
 */
async function openTool(page: Page, tool: "Parts" | "Properties" | "Rule checks") {
  if (await page.getByRole("complementary", { name: TOOL_PANEL[tool] }).isVisible()) return
  await page.getByRole("menubar", { name: "Menus" }).getByRole("menuitem", { name: "View", exact: true }).click()
  await page.getByRole("menu", { name: "View" }).getByRole("menuitemcheckbox", { name: tool, exact: true }).click()
}

/** The classic layout's tool panels, from the top bar's Tools menu (the right panel opens with some). */
async function openClassicTool(page: Page, tool: "Parts" | "Inspect" | "Rule checks") {
  if (await page.getByRole("complementary", { name: tool === "Parts" ? "Parts library" : tool }).isVisible()) return
  await page.getByRole("button", { name: "Tools", exact: true }).click()
  await page.getByRole("menu", { name: "Tools" }).getByRole("menuitemcheckbox", { name: tool }).click()
}

/** The parts library, in the left column. */
async function openLibrary(page: Page) {
  await openTool(page, "Parts")
  await expect(page.getByRole("complementary", { name: "Parts library" })).toBeVisible()
}

/** The AI panel is closed when a project opens: the pill at the canvas's bottom-left opens it. */
async function openSakura(page: Page) {
  await page.getByRole("button", { name: "Ask Sakura" }).click()
  await expect(page.getByRole("complementary", { name: "Sakura" })).toBeVisible()
}

/** The Inspector, the right panel's Properties tab. */
async function openInspector(page: Page) {
  await openTool(page, "Properties")
  await expect(page.getByRole("complementary", { name: "Properties" })).toBeVisible()
}

/** The Rule checks panel, the drawer under the canvas. */
async function openChecks(page: Page) {
  await openTool(page, "Rule checks")
  await expect(page.getByRole("complementary", { name: "Rule checks" })).toBeVisible()
}

/** The Fabrication panel, which the top bar's Export opens. */
async function openFabrication(page: Page) {
  await page.getByRole("banner").getByRole("button", { name: "Export", exact: true }).click()
  const panel = page.getByRole("complementary", { name: "Fabrication" })
  await expect(panel).toBeVisible()
  return panel
}

/** The Export dialog on one of its files, from the Fabrication panel's. */
async function openExport(page: Page, file: string) {
  await (await openFabrication(page)).getByRole("button", { name: `Export ${file}`, exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Export" })
  await expect(dialog.getByRole("option", { selected: true }).filter({ hasText: file })).toBeVisible()
  return dialog
}

/**
 * Opens the 3D tab and waits for the scene's canvas. The scene draws on a canvas or says WebGL
 * is off, so wait for either: a machine without WebGL then fails saying so, not as a canvas
 * that never came. 30 s, for a software renderer on a CI runner.
 */
async function open3d(page: Page) {
  await page.getByRole("tab", { name: "3D" }).click()
  const noWebGL = page.getByText("The 3D view needs WebGL")
  await expect(page.locator("canvas").or(noWebGL).first()).toBeVisible({ timeout: 30_000 })
  await expect(noWebGL, "the 3D view found no WebGL here").toHaveCount(0)
}

test.describe("editor smoke", () => {
  test("boots with its examples drawn, and opens a project", async ({ page }) => {
    // The 3D chunk loads on demand, which can take a while on a CI runner's software renderer.
    test.slow()
    const pageErrors: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))

    // Loaded again, so the boot itself is watched for errors.
    await page.reload()
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible({ timeout: 15_000 })

    // The examples ship routed, so every card's board is drawn with the page: in the preview worker, as an SVG
    // shown as an image once the card nears view (`LazyPreview`), and decoded, not a broken image.
    const examples = page.getByRole("button", { name: /\d+ parts · / })
    await expect(examples).toHaveCount(5)
    for (const card of await examples.all()) {
      await card.scrollIntoViewIfNeeded()
      const drawn = card.locator("img")
      await expect(drawn).toHaveAttribute("src", /^blob:/, { timeout: 15_000 })
      await expect.poll(() => drawn.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
    }

    await page.getByRole("button", { name: "New project" }).click()
    await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible()
    await open3d(page)

    expect(pageErrors, `unexpected page errors: ${pageErrors.join("\n")}`).toEqual([])
  })

  test("an example opens at once, as a copy of its own", async ({ page, dirs }) => {
    await page.getByRole("button", { name: /ESP32 robot controller/ }).click()
    await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue(/ESP32/i, { timeout: 5_000 })
    // A file of its own in the projects folder.
    const id = projectId(page)
    await expect.poll(async () => (await projectFile(dirs.projects, id).catch(() => null))?.project.name).toMatch(/ESP32/i)
    await page.goto(HOME)
    await expect(page.getByRole("list").getByRole("button", { name: "Open ESP32 robot controller" })).toBeVisible()
  })

  test("the dashboard's logo leads to the dashboard", async ({ page }) => {
    await expect(page.getByRole("link", { name: "Cherry Blossom" })).toHaveAttribute("href", "/")
  })

  test("signed out, the top right offers to sign in rather than an account menu, and the dashboard is the editor's own", async ({ page }) => {
    await openExample(page, /555 LED blinker/)
    await expect(page.getByRole("button", { name: "Account" })).toHaveCount(0)
    await expect(page.getByRole("banner").getByRole("button", { name: "Sign in" })).toBeVisible()
    await page.getByRole("button", { name: "All projects" }).click()
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible()
    await expect(page).toHaveURL(HOME)
    // Back is the project again, without a page load.
    await page.goBack()
    await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue(/555/)
  })

  test("the Settings menu ends with the app's version and its updates, from the main process: none in a build from source", async ({ page, app }) => {
    const version = await app.evaluate(({ app }) => app.getVersion())
    for (const where of ["dashboard", "editor"]) {
      if (where === "editor") await openExample(page, /555 LED blinker/)
      await page.getByRole("button", { name: "Settings" }).click()
      const row = page.getByRole("menu", { name: "Settings" }).getByRole("menuitem").last()
      await expect(row).toHaveText(`Version ${version}A build from source: no updates`)
      await expect(row).toHaveAttribute("aria-disabled", "true")
      await page.keyboard.press("Escape")
      await page.mouse.click(5, 300)
      await expect(page.getByRole("button", { name: /Restart to update|Update available/ })).toHaveCount(0)
    }
  })

  test("a part dragged off the canvas and released over a panel stays where it was dropped", async ({ page }) => {
    await openExample(page, /555 LED blinker/)
    // The hook (src/index.ts) and the canvas's world transform locate a part.
    const part = await page.evaluate(() => {
      const api = (window as unknown as EditorHook).__cherryblossom.projectApi()
      const c = api.project.components.find((x) => !x.ref.startsWith("#"))!
      const g = document.querySelector('svg > g[transform^="matrix"]')!
      const m = g.getAttribute("transform")!.match(/matrix\(([^)]+)\)/)![1].split(",").map(Number)
      const host = g.closest("div")!.getBoundingClientRect()
      return { id: c.id, x: host.left + c.sch.x * m[0] + m[4], y: host.top + c.sch.y * m[3] + m[5] }
    })
    const state = () =>
      page.evaluate((id) => {
        const api = (window as unknown as EditorHook).__cherryblossom.projectApi()
        return { dragging: !!api.transientBase, at: api.project.components.find((c) => c.id === id)!.sch }
      }, part.id)

    await page.mouse.move(part.x, part.y)
    await page.mouse.down()
    await page.mouse.move(part.x + 40, part.y + 10, { steps: 5 })
    await page.mouse.move((await windowSize(page)).width - 20, part.y, { steps: 10 })
    await page.mouse.up()
    const dropped = await state()
    expect(dropped.dragging).toBe(false)

    await page.mouse.move(part.x - 60, part.y - 60, { steps: 5 })
    expect((await state()).at).toEqual(dropped.at)
  })

  test("the net label tool names a pin's net on a click", async ({ page }) => {
    await newProject(page)
    await page.evaluate(() =>
      (window as unknown as EditorHook).__cherryblossom.projectApi().commit((p) => ({
        ...p,
        components: [
          ...p.components,
          {
            id: "c_r1",
            ref: "R1",
            partId: "resistor",
            props: { resistance: "10k" },
            footprint: "0603",
            sch: { x: 0, y: 0, rot: 0 },
            pcb: { x: 0, y: 0, rot: 0, side: "top" },
          } as (typeof p.components)[number],
        ],
      })),
    )
    await page.keyboard.press("f")
    await page.keyboard.press("l")
    // The resistor's pin 1 is at (-0.3, 0).
    const pin = await page.evaluate(() => {
      const g = document.querySelector('svg > g[transform^="matrix"]')!
      const m = g.getAttribute("transform")!.match(/matrix\(([^)]+)\)/)![1].split(",").map(Number)
      const host = g.closest("div")!.getBoundingClientRect()
      return { x: host.left - 0.3 * m[0] + m[4], y: host.top + m[5] }
    })
    // The name box opened on the press used to lose its focus to the canvas at once, and close.
    await page.mouse.click(pin.x, pin.y)
    const name = page.getByPlaceholder("Net name")
    await expect(name).toBeFocused()
    await name.fill("VCC")
    await name.press("Enter")

    await expect.poll(async () => (await project(page)).labels.map((l) => [l.name, l.x, l.y])).toEqual([["VCC", -0.3, 0]])
    const net = await page.evaluate(() => {
      const h = (window as unknown as EditorHook).__cherryblossom
      return h.getConnectivity(h.projectApi().project).pinNet.get("c_r1:1")
    })
    expect(net).toBe("net:VCC")
  })

  test("Tidy redraws the schematic, as one undo step", async ({ page }) => {
    await openExample(page, /555 LED blinker/)
    const status = page.getByRole("status").filter({ hasText: /tidy|Tidied/i })
    // The example ships tidied.
    await page.getByRole("button", { name: "Tidy the schematic" }).click()
    await expect(status).toHaveText("Already tidy.")

    const r1 = async () => (await project(page)).components.find((c) => c.ref === "R1")!.sch
    const tidy = await r1()
    // Move the LED and its resistor, with their wires, labels and ground port, out of place:
    // everything drawn around them, so nothing comes apart.
    await page.evaluate(() => {
      const api = (window as unknown as EditorHook).__cherryblossom.projectApi()
      api.commit((p) => {
        const parts = p.components.filter((c) => c.ref === "R1" || c.ref === "D1")
        const near = (q: { x: number; y: number }) => parts.some((c) => Math.abs(q.x - c.sch.x) < 0.9 && Math.abs(q.y - c.sch.y) < 1.2)
        const by = <T extends { x: number; y: number }>(q: T): T => ({ ...q, x: Math.round((q.x + 2) * 10) / 10, y: Math.round((q.y - 1) * 10) / 10 })
        return {
          ...p,
          components: p.components.map((c) => (near(c.sch) ? { ...c, sch: by(c.sch) } : c)),
          wires: p.wires.map((w) => (w.points.every(near) ? { ...w, points: w.points.map(by) } : w)),
          labels: p.labels.map((l) => (near(l) ? by(l) : l)),
        }
      })
    })
    const moved = await r1()
    expect(moved.x).toBeCloseTo(tidy.x + 2)

    await page.keyboard.press("t")
    await expect(status).toHaveText("Tidied 9 parts into 3 blocks.")
    expect(await r1()).toEqual(tidy)
    await page.keyboard.press("Control+z")
    expect(await r1()).toEqual(moved)
  })

  test("Clean up groups the loose parts into blocks and tidies, as one undo step", async ({ page }) => {
    await openExample(page, /3\.3 V supply/)
    // The example ships in blocks: take them off, so every part is loose.
    await page.evaluate(() => {
      ;(window as unknown as EditorHook).__cherryblossom.projectApi().commit((p) => ({ ...p, blocks: undefined }))
    })
    const blocks = () => page.evaluate(() => (window as unknown as EditorHook).__cherryblossom.projectApi().project.blocks?.map((b) => b.name) ?? [])

    // No AI ready here (none of the user's agents, and Sakura signed out), so the button is the free one, and it asks before it does anything.
    await page.getByRole("button", { name: "Clean up", exact: true }).click()
    const dialog = page.getByRole("dialog", { name: "Clean up" })
    await expect(dialog).toContainText("Group 7 parts into 2 blocks and tidy the sheet?")
    expect(await blocks()).toEqual([])
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    expect(await blocks()).toEqual([])

    await page.getByRole("button", { name: "Clean up", exact: true }).click()
    await dialog.getByRole("button", { name: "Apply" }).click()
    await expect(page.getByRole("status").filter({ hasText: /Grouped/ })).toHaveText("Grouped 7 parts into 2 blocks and tidied the sheet.")
    expect(await blocks()).toEqual(["REGULATOR U1 AMS1117-3.3", "LED D1"])

    await page.keyboard.press("Control+z")
    expect(await blocks()).toEqual([])
  })

  test("Clean up is off on a sheet with no parts, and says why", async ({ page }) => {
    await newProject(page)
    const button = page.getByRole("button", { name: "Clean up", exact: true })
    await expect(button).toBeDisabled()
    await expect(button.locator("xpath=..")).toHaveAttribute("title", /add parts to the sheet first/)
  })

  test("a new project is drawn on a page with its title block, in light and dark, and F brings the page back into view", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" })
    await newProject(page)
    const { name } = (await project(page)) as unknown as { name: string }
    const canvas = page.locator("main svg").first()
    const title = canvas.locator("text", { hasText: `Title: ${name}` })
    const outside = canvas.locator('path[fill-rule="evenodd"]')
    const inView = async () => {
      const [t, c] = await Promise.all([title.boundingBox(), canvas.boundingBox()])
      return !!t && !!c && t.x >= c.x && t.y >= c.y && t.x + t.width <= c.x + c.width && t.y + t.height <= c.y + c.height
    }
    // The whole page is in view when the project opens, its title block naming the project, the canvas round it a step darker.
    await expect(title).toBeVisible()
    expect(await inView()).toBe(true)
    await expect(outside).toHaveAttribute("fill", "#e9e7de")
    await page.emulateMedia({ colorScheme: "dark" })
    await expect(outside).toHaveAttribute("fill", "#0e0c0f")
    await expect(title).toBeVisible()

    // Zoomed in on the page's top-left corner, the title block is out of view; F fits the page again.
    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.15)
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -400)
    await expect.poll(inView).toBe(false)
    await page.keyboard.press("f")
    await expect.poll(inView).toBe(true)
  })

  test("themes through data-theme before the editor loads", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" })
    await page.reload()
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark")
  })

  test("the Settings menu picks system, light or dark", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" })
    await newProject(page)
    const html = page.locator("html")
    const settings = page.getByRole("button", { name: "Settings", exact: true })
    const menu = page.getByRole("menu", { name: "Settings" })
    const theme = (name: string) => menu.getByRole("menuitemradio", { name })
    await settings.click()
    await expect(theme("System")).toHaveAttribute("aria-checked", "true")
    await theme("Light").click()
    await expect(html).toHaveAttribute("data-theme", "light")
    await expect(theme("Light")).toHaveAttribute("aria-checked", "true")
    await theme("Dark").click()
    await expect(html).toHaveAttribute("data-theme", "dark")
    await theme("System").click()
    await expect(html).toHaveAttribute("data-theme", "dark")
    await page.keyboard.press("Escape")
    await expect(menu).toHaveCount(0)
  })

  // Send feedback, in the Settings menu, needs a host that takes what is sent (`feedback`), which the app doesn't pass: the
  // hosted app's own suite covers it.
})

test.describe("first-time tips", () => {
  // The app shows them the first time a project opens; the other tests have them marked as seen (`launch.ts`).
  test.use({ tips: true })

  test("first-time tips point at Parts, the wire tool and Sakura once, without getting in the way", async ({ page }) => {
    const tip = (name: string | RegExp) => page.getByRole("dialog", { name })
    const box = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!

    // Not on the dashboard: the first project to open shows them.
    await expect(page.locator("[data-first-tip]")).toHaveCount(0)
    await newProject(page)
    const parts = tip("Place a part")
    await expect(parts).toBeVisible()
    // The library opens in the left column, with the card to its right, over the canvas.
    const search = page.getByRole("combobox", { name: "Search parts" })
    await expect(search).toBeVisible()
    expect((await box(parts)).x).toBeGreaterThan((await box(search)).x + (await box(search)).width)

    // Nothing is blocked meanwhile: the canvas's keys still work.
    await page.keyboard.press("w")
    const wireButton = page.getByRole("button", { name: "Wire", exact: true })
    await expect(wireButton).toHaveAttribute("aria-pressed", "true")
    await page.keyboard.press("v")

    await parts.getByRole("button", { name: "Next" }).click()
    const wire = tip("Wire it up")
    await expect(wire).toBeVisible()
    expect((await box(wire)).y).toBeGreaterThan((await box(wireButton)).y + (await box(wireButton)).height)

    await wire.getByRole("button", { name: "Next" }).click()
    const sakura = tip(/^Ask Sakura/)
    await expect(sakura).toBeVisible()
    const pill = page.getByRole("button", { name: "Ask Sakura" })
    expect((await box(sakura)).y + (await box(sakura)).height).toBeLessThan((await box(pill)).y)
    await sakura.getByRole("button", { name: "Back" }).click()
    await expect(wire).toBeVisible()
    await wire.getByRole("button", { name: "Next" }).click()
    await sakura.getByRole("button", { name: "Done" }).click()
    await expect(page.locator("[data-first-tip]")).toHaveCount(0)

    // Once per app: not again when the window loads again or another project opens, but the Settings menu brings them back.
    await page.reload()
    await expect(search).toBeVisible()
    await expect(page.locator("[data-first-tip]")).toHaveCount(0)
    await newProject(page)
    await expect(page.locator("[data-first-tip]")).toHaveCount(0)
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await page.getByRole("menu", { name: "Settings" }).getByRole("menuitem", { name: "Show tips" }).click()
    await expect(parts).toBeVisible()
    await parts.getByRole("button", { name: "Close tips" }).click()
    await expect(page.locator("[data-first-tip]")).toHaveCount(0)
  })

  // The tips waiting while a prompt is handed to Sakura need the hosted app's hand-off (`initialPrompt`), which the app doesn't
  // pass: the hosted app's own suite covers it.
})

test.describe("reshaping a trace", () => {
  test("dragging a segment moves it square to itself with its 45° bends following, as one undo step", async ({ page }) => {
    const pageErrors: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))
    await newProject(page)
    await page.getByRole("tab", { name: "PCB" }).click()
    // The board's middle, which the view frames in the room the right panel leaves: the canvas's own middle is under that panel
    // in a small window (a Windows runner's screen is 1024×768).
    const board = (await project(page)).board
    const middle = await onScreen(page, board.x, board.y)
    const c = { x: Math.round(middle.x), y: Math.round(middle.y) }
    // A bump: 45° up, flat, 45° down.
    await page.keyboard.press("w")
    for (const [dx, dy] of [[-200, 60], [-100, -40], [100, -40], [200, 60]]) await page.mouse.click(c.x + dx, c.y + dy)
    await page.keyboard.press("Escape")
    await page.keyboard.press("s")
    await expect.poll(async () => (await project(page)).traces.length).toBe(1)
    const drawn = (await project(page)).traces[0]
    const before = drawn.points
    const top = (pts: { y: number }[]) => Math.max(...pts.map((q) => q.y))

    // Press the flat top and pull it down (and sideways, which does nothing).
    await page.mouse.move(c.x, c.y - 40)
    await page.mouse.down()
    await page.mouse.move(c.x + 30, c.y - 10, { steps: 8 })
    await page.mouse.up()
    // The clicks snap to the grid, so the route may hold a short stub; the drag can swallow it, and the ends stay where they were.
    const after = (await project(page)).traces[0]
    expect(after.points[0]).toEqual(before[0])
    expect(after.points.at(-1)).toEqual(before.at(-1))
    expect(top(after.points)).toBeLessThan(top(before) - 1)
    for (let i = 0; i + 1 < after.points.length; i++) {
      const a = after.points[i]
      const b = after.points[i + 1]
      const turns = Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)
      expect(Math.abs(turns - Math.round(turns)), `segment ${i} keeps a 45° angle`).toBeLessThan(1e-6)
    }
    // Reshaping leaves the lock as it was.
    expect(after.locked).toBe(drawn.locked)

    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(async () => (await project(page)).traces[0].points).toEqual(before)
    expect(pageErrors, `unexpected page errors: ${pageErrors.join("\n")}`).toEqual([])
  })
})

test.describe("picking on the board", () => {
  type BoardHook = {
    __cherryblossom: {
      projectApi: () => {
        project: {
          board: { x: number; y: number; width: number; height: number; mountingHoles?: { drill: number; diameter: number; inset: number } | null }
          traces: { id: string; layer: string; width: number; arc?: unknown; points: { x: number; y: number }[] }[]
          vias: { id: string; x: number; y: number }[]
        }
      }
      uiApi: () => { selection: string[]; panels: string[]; closePanel: (p: string) => void; clearSelection: () => void }
    }
  }
  const board = (page: Page) => page.evaluate(() => (window as unknown as BoardHook).__cherryblossom.projectApi().project)
  const ui = (page: Page) =>
    page.evaluate(() => {
      const u = (window as unknown as BoardHook).__cherryblossom.uiApi()
      return { selection: u.selection, inspectOpen: u.panels.includes("inspect") }
    })
  /** Nothing selected and the Inspector closed, so a double click has to open it. */
  const reset = (page: Page) =>
    page.evaluate(() => {
      const u = (window as unknown as BoardHook).__cherryblossom.uiApi()
      u.clearSelection()
      u.closePanel("inspect")
    })
  test("a double click opens a track, a via or a corner mounting hole in the Inspector, and the holes can be picked and deleted", async ({ page }) => {
    const pageErrors: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))
    await openExample(page, /ESP32 robot controller/)
    await page.getByRole("tab", { name: "PCB" }).click()
    const p = await board(page)

    // A track, by the middle of a long straight piece on the top layer, where it is the only thing: no other track (a bottom one
    // crossing it is listed with it), via or part within reach, and a click there picks the track. Nor a board text: one within a
    // click's reach is picked before the track the pointer is on (`hitsAt` in PcbEditor.tsx), a known bug the browser suite
    // marked this test failing for, on its first track.
    type Point = { x: number; y: number }
    const off = (q: Point, a: Point, b: Point) => {
      const dx = b.x - a.x
      const dy = b.y - a.y
      const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy)))
      return Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy)
    }
    const candidates = p.traces
      .filter((t) => t.layer === "top" && !t.arc)
      .flatMap((t) => t.points.slice(1).map((b, i) => ({ t, a: t.points[i], b })))
      .filter(({ a, b }) => Math.hypot(b.x - a.x, b.y - a.y) > 4)
      .map(({ t, a, b }) => ({ t, at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }))
      .filter(({ t, at }) => p.traces.every((o) => o === t || o.points.every((q, i) => i === 0 || off(at, o.points[i - 1], q) > o.width / 2 + 1.5)))
      .filter(({ at }) => p.vias.every((v) => Math.hypot(v.x - at.x, v.y - at.y) > 2))
    let track: { id: string; x: number; y: number } | null = null
    for (const { t, at } of candidates) {
      await reset(page)
      const spot = await onScreen(page, at.x, at.y)
      await page.mouse.move(spot.x, spot.y)
      if (await page.locator("[data-hover-part]").count()) continue
      await page.mouse.click(spot.x, spot.y)
      if ((await ui(page)).selection.join() === `t:${t.id}`) {
        track = { id: t.id, ...spot }
        break
      }
    }
    expect(track, "a track on its own somewhere on the board").not.toBeNull()
    await reset(page)
    await page.mouse.dblclick(track!.x, track!.y)
    await expect.poll(() => ui(page)).toMatchObject({ inspectOpen: true, selection: [`t:${track!.id}`] })
    await expect(page.getByRole("heading", { name: "Trace", level: 3, exact: true })).toBeVisible()

    // A via: the tracks that end on it are under the pointer too, so the list opens, the via first.
    await reset(page)
    const via = await onScreen(page, p.vias[0].x, p.vias[0].y)
    await page.mouse.dblclick(via.x, via.y)
    const list = page.getByRole("menu", { name: /objects here/ })
    await expect(list.getByRole("menuitem").first()).toHaveText(/Via/)
    await list.getByRole("menuitem").first().click()
    await expect.poll(() => ui(page)).toMatchObject({ inspectOpen: true, selection: [`v:${p.vias[0].id}`] })
    await expect(page.getByRole("heading", { name: "Via", level: 3, exact: true })).toBeVisible()

    // A corner mounting hole: the four are one setting of the board, picked together.
    const m = p.board.mountingHoles!
    await reset(page)
    const hole = await onScreen(page, p.board.x - p.board.width / 2 + m.inset, p.board.y - p.board.height / 2 + m.inset)
    await page.mouse.dblclick(hole.x, hole.y)
    await expect.poll(async () => (await ui(page)).selection.sort()).toEqual(["mh:mh-bl", "mh:mh-br", "mh:mh-tl", "mh:mh-tr"])
    expect((await ui(page)).inspectOpen).toBe(true)
    await expect(page.getByRole("heading", { name: "Mounting holes", level: 3, exact: true })).toBeVisible()

    // Delete takes them away, as one undo step.
    await page.keyboard.press("Delete")
    await expect.poll(async () => (await board(page)).board.mountingHoles ?? null).toBeNull()
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(async () => (await board(page)).board.mountingHoles).toEqual(m)
    expect(pageErrors, `unexpected page errors: ${pageErrors.join("\n")}`).toEqual([])
  })

  /** A new project's board with a slot cut across its middle, 12 mm long and 2 mm wide; the select tool picked again. */
  async function slot(page: Page) {
    await newProject(page)
    await page.getByRole("tab", { name: "PCB" }).click()
    const b = (await board(page)).board
    const a = await onScreen(page, b.x - 6, b.y)
    const z = await onScreen(page, b.x + 6, b.y)
    await page.keyboard.press("o")
    await page.mouse.click(a.x, a.y)
    await page.mouse.click(z.x, z.y)
    await expect(page.getByText("Slot cut into the board.")).toBeVisible()
    await page.keyboard.press("s")
    await reset(page)
    // The middle of the slot: a millimetre from its edges, far more than a click's reach of them.
    return onScreen(page, b.x, b.y)
  }

  test("a slot cut through the board is picked by a click anywhere inside it, not only on its edge", async ({ page }) => {
    const mid = await slot(page)
    await page.mouse.click(mid.x, mid.y)
    await expect.poll(async () => (await ui(page)).selection).toEqual([expect.stringMatching(/^o:\d+:\d+$/)])
  })

  test("a double click inside a slot opens it in the Inspector", async ({ page }) => {
    const mid = await slot(page)
    await page.mouse.dblclick(mid.x, mid.y)
    await expect.poll(() => ui(page)).toMatchObject({ inspectOpen: true, selection: [expect.stringMatching(/^o:\d+:\d+$/)] })
  })

  test("a selected slot's bar sits above the slot, clear of where a click picks it", async ({ page }) => {
    const mid = await slot(page)
    await page.mouse.click(mid.x, mid.y)
    const b = (await board(page)).board
    // The slot's top edge: it is 2 mm wide, round the board's middle.
    const top = await onScreen(page, b.x, b.y + 1)
    const bar = page.getByRole("button", { name: "Add corner", exact: true }).locator("..")
    await expect(bar).toBeVisible()
    const box = (await bar.boundingBox())!
    expect(box.y + box.height).toBeLessThan(top.y)
  })

  test("a double click where several things overlap lists them, as Altium does, and opens the one picked", async ({ page }) => {
    type Edit = {
      __cherryblossom: {
        projectApi: () => {
          project: { components: { id: string; ref: string; pcb: { x: number; y: number } }[] }
          commit: (f: (p: Record<string, unknown> & { traces: unknown[]; vias: unknown[] }) => unknown) => void
        }
      }
    }
    const pageErrors: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))
    await openExample(page, /ESP32 robot controller/)
    await page.getByRole("tab", { name: "PCB" }).click()

    // A track across the body of the DevKit, with a via on it, where nothing else is.
    const u1 = await page.evaluate(() => (window as unknown as Edit).__cherryblossom.projectApi().project.components.find((c) => c.ref === "U1")!)
    const at = { x: u1.pcb.x + 0.4, y: u1.pcb.y + 0.4 }
    await page.evaluate((at) => {
      (window as unknown as Edit).__cherryblossom.projectApi().commit((p) => ({
        ...p,
        traces: [...p.traces, { id: "t-pick", layer: "top", width: 0.3, points: [{ x: at.x - 1.5, y: at.y }, { x: at.x + 1.5, y: at.y }] }],
        vias: [...p.vias, { id: "v-pick", x: at.x + 1, y: at.y, diameter: 0.6, drill: 0.3 }],
      }))
    }, at)

    // The track and the part, the track (what a click picks) first. The Inspector waits for a pick.
    await reset(page)
    const spot = await onScreen(page, at.x, at.y)
    // Where the list's first row will be, the bare body of U1: the pointer there outlines the part.
    await page.mouse.move(spot.x + 22, spot.y + 18)
    await expect(page.locator("[data-hover-part]")).toHaveAttribute("data-hover-part", "U1")
    await page.mouse.dblclick(spot.x, spot.y)
    const menu = page.getByRole("menu", { name: /objects here/ })
    await expect(menu.getByRole("menuitem")).toHaveText([/Track/, /Part\s*U1/])
    expect(await ui(page)).toMatchObject({ inspectOpen: false, selection: ["t:t-pick"] })
    // Over the list, only the row pointed at is drawn: the board under it is not hovered.
    await menu.getByRole("menuitem", { name: /Track/ }).hover({ position: { x: 12, y: 8 } })
    await expect(page.locator("[data-hover-part]")).toHaveCount(0)

    // Pointing at a row changes nothing yet, and the board's keys stay away from the selection behind the list. Escape closes it.
    await menu.getByRole("menuitem", { name: /Part/ }).hover()
    await page.keyboard.press("Delete")
    await page.keyboard.press("Escape")
    await expect(menu).toHaveCount(0)
    expect(await ui(page)).toMatchObject({ inspectOpen: false, selection: ["t:t-pick"] })
    expect(await page.evaluate(() => (window as unknown as BoardHook).__cherryblossom.projectApi().project.traces.some((t) => t.id === "t-pick"))).toBe(true)

    // The part, picked from the list, opens in the Inspector.
    await page.mouse.dblclick(spot.x, spot.y)
    await menu.getByRole("menuitem", { name: /Part/ }).click()
    await expect.poll(() => ui(page)).toMatchObject({ inspectOpen: true, selection: [`c:${u1.id}`] })
    await expect(menu).toHaveCount(0)

    // On the via: the via first, then the track and the part under it.
    const via = await onScreen(page, at.x + 1, at.y)
    await page.mouse.dblclick(via.x, via.y)
    await expect(menu.getByRole("menuitem")).toHaveText([/Via/, /Track/, /Part\s*U1/])
    // A press on the board only closes the list.
    await page.mouse.click(via.x + 220, via.y + 160)
    await expect(menu).toHaveCount(0)
    expect((await ui(page)).selection).toEqual(["v:v-pick"])

    // A pad with a track ending on it: the pad on its own, the track and the pad's part, and the pad opens in the Inspector.
    type Analysis = {
      __cherryblossom: {
        getLiveAnalysis: (p: unknown) => {
          items: ({ kind: "pad"; pad: { componentId: string; x: number; y: number }; layers: string[] } | { kind: "segment"; a: { x: number; y: number }; b: { x: number; y: number }; layers: string[] } | { kind: "other" })[]
        }
      }
    }
    const padSpot = await page.evaluate(() => {
      const hook = (window as unknown as Edit & Analysis).__cherryblossom
      const project = hook.projectApi().project
      const items = hook.getLiveAnalysis(project).items
      for (const it of items) {
        if (it.kind !== "pad" || !it.layers.includes("top") || it.pad.componentId === "#board") continue
        const { x, y } = it.pad
        const ends = items.some((s) => s.kind === "segment" && s.layers.includes("top") && [s.a, s.b].some((e) => Math.hypot(e.x - x, e.y - y) < 1e-6))
        if (ends) return { x, y, ref: project.components.find((c) => c.id === it.pad.componentId)!.ref }
      }
      return null
    })
    expect(padSpot).not.toBeNull()
    await reset(page)
    const pad = await onScreen(page, padSpot!.x, padSpot!.y)
    await page.mouse.dblclick(pad.x, pad.y)
    await expect(menu.getByRole("menuitem").first()).toHaveText(new RegExp(`Pad\\s*${padSpot!.ref}\\.`))
    await expect(menu.getByRole("menuitem", { name: /Track/ }).first()).toBeVisible()
    await expect(menu.getByRole("menuitem", { name: new RegExp(`Part\\s*${padSpot!.ref}\\b`) })).toBeVisible()
    await menu.getByRole("menuitem").first().click()
    await expect.poll(() => ui(page)).toMatchObject({ inspectOpen: true, selection: [expect.stringMatching(/^pd:/)] })
    await expect(page.getByRole("heading", { name: new RegExp(`^Pad ${padSpot!.ref}\\.`), level: 3 })).toBeVisible()
    expect(pageErrors, `unexpected page errors: ${pageErrors.join("\n")}`).toEqual([])
  })
})

test.describe("exports to other tools", () => {
  test("Export opens the Fabrication panel, which says what is left to review and opens the dialog on the file clicked", async ({ page, desktop }) => {
    await openExample(page, /555 LED blinker/)
    const panel = await openFabrication(page)
    await expect(panel.getByTestId("fab-ready")).toHaveText(/to review$|^Ready to order$/)
    // No order on PCBWay here (below): the other fabs come first.
    await expect(panel.getByRole("button", { name: "Order on PCBWay" })).toHaveCount(0)
    // Pressed again, Export keeps the panel open.
    const dialog = await openExport(page, "Bill of materials")
    const bom = await download(desktop, () => dialog.getByRole("button", { name: "Download Bill of materials" }).click())
    expect(bom.name).toBe("555-led-blinker.bom.csv")
    await expect(dialog).toBeHidden()
    await expect(page.getByRole("status").filter({ hasText: "Exported the bill of materials." })).toBeVisible()
  })

  test("the export dialog downloads Circuit JSON that names the parts and says what stays behind", async ({ page, desktop }) => {
    await openExample(page, /555 LED blinker/)
    const dialog = await openExport(page, "Circuit JSON (tscircuit)")
    const saved = await download(desktop, () => dialog.getByRole("button", { name: "Download Circuit JSON (tscircuit)" }).click())
    expect(saved.name).toMatch(/\.circuit\.json$/)
    const elements = JSON.parse(await readFile(saved.file, "utf8")) as { type: string; name?: string }[]
    expect(elements.some((e) => e.type === "source_component" && e.name === "U1")).toBe(true)
    expect(elements.some((e) => e.type === "pcb_board")).toBe(true)
    await expect(page.getByRole("status").filter({ hasText: "Exported Circuit JSON" })).toBeVisible()
  })

  test("the export dialog downloads a KiCad project as a zip, with its 3D models unless told not to", async ({ page, desktop }) => {
    test.slow()
    await openExample(page, /555 LED blinker/)
    const dialog = await openExport(page, "KiCad project")
    const include = dialog.getByRole("checkbox", { name: /Include 3D models/ })
    await expect(include).toBeChecked()
    // The library copy is an option of the models, off with them.
    await include.uncheck()
    await expect(dialog.getByRole("checkbox", { name: /Copy KiCad's library models too/ })).toBeDisabled()
    await include.check()
    const saved = await download(desktop, () => dialog.getByRole("button", { name: "Download KiCad project" }).click(), 60_000)
    expect(saved.name).toMatch(/\.kicad\.zip$/)
    await expect(page.getByRole("status").filter({ hasText: "Exported a KiCad project" })).toBeVisible()
    // From Search the dialog opens on the format exported last, and the arrow keys move through the formats.
    await page.getByRole("banner").getByRole("button", { name: /^Search/ }).click()
    await page.getByRole("dialog", { name: "Search commands" }).getByRole("combobox").fill("Export files")
    await page.keyboard.press("Enter")
    await expect(dialog.getByRole("option", { name: /KiCad project/ })).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("ArrowDown")
    await expect(dialog.getByRole("option", { name: /Altium project/ })).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
  })

  // Order on PCBWay needs a host that sends the board on from its server (`fabQuotes`), which the app doesn't pass: the hosted
  // app's own suite covers it, and here the list starts at JLCPCB.
  test("the fabrication files list JLCPCB and OSH Park with no prices, and Order on OSH Park sends them and opens its page in the browser", async ({ page, desktop }) => {
    // OSH Park's upload is answered here, as it answers: the bare token under a JSON content type. Nothing leaves the test.
    let uploaded = 0
    await page.route("https://oshpark.com/import.json", async (route) => {
      uploaded = route.request().postDataBuffer()?.length ?? 0
      await route.fulfill({ contentType: "application/json; charset=utf-8", headers: { "access-control-allow-origin": "*" }, body: "2RqcXDnd" })
    })
    await openExample(page, /555 LED blinker/)
    const dialog = await openExport(page, "Fabrication files")
    // JLCPCB, then OSH Park, and no prices: each fab prices the board on its own site.
    const fabs = dialog.locator("[data-fab]")
    await expect(fabs).toHaveCount(2)
    expect(await fabs.evaluateAll((rows) => rows.map((r) => r.getAttribute("data-fab")))).toEqual(["jlcpcb", "oshpark"])
    await expect(dialog.getByRole("heading", { name: "Order", exact: true })).toBeVisible()
    await expect(dialog.getByRole("combobox", { name: "How many boards" })).toHaveCount(0)
    await expect(dialog.getByRole("heading", { name: "Prices" })).toHaveCount(0)
    for (const fab of ["jlcpcb", "oshpark"]) await expect(dialog.locator(`[data-fab="${fab}"]`)).not.toContainText("$")
    // The app's windows open no window of their own, so the tab a browser opens on the click isn't there: once the files are
    // sent, a link to the board on OSH Park opens it in the system browser.
    await dialog.getByRole("button", { name: "Order on OSH Park" }).click()
    const link = dialog.getByRole("link", { name: "Open your board on OSH Park" })
    await expect(link).toHaveAttribute("href", "https://oshpark.com/uploads/2RqcXDnd")
    expect(uploaded).toBeGreaterThan(1000)
    await link.click()
    await expect.poll(() => desktop.opened()).toEqual(["https://oshpark.com/uploads/2RqcXDnd"])
    expect(desktop.app.windows()).toHaveLength(1)
    await expect(dialog.getByRole("button", { name: "Order on PCBWay" })).toHaveCount(0)
    // JLCPCB has no cart: its files, in its formats, download instead.
    await expect(dialog.getByTestId("jlcpcb-numbers")).toContainText("No part has an LCSC part number yet")
    const jlc = await download(desktop, () => dialog.getByRole("button", { name: "Download for JLCPCB" }).click())
    expect(jlc.name).toBe("555-led-blinker.jlcpcb.zip")
    await expect(dialog.getByText(/^Downloaded\. Check .+ in JLCPCB's placement preview/)).toBeVisible()
    // Other formats have no fabs to order from.
    await dialog.getByRole("option", { name: /Bill of materials/ }).click()
    await expect(dialog.getByRole("heading", { name: "Order", exact: true })).toBeHidden()
  })
})

test.describe("electrical checks", () => {
  test("a bare LED is warned about, selected from the list, ignored and restored", async ({ page }) => {
    await newProject(page)
    // An LED straight across 3V3: the ports sit with their pins on the LED's, which connects them.
    await page.evaluate(() => {
      type Commit = { commit: (fn: (p: { components: unknown[] }) => unknown) => void }
      const api = (window as unknown as EditorHook).__cherryblossom.projectApi() as unknown as Commit
      const part = (id: string, partId: string, ref: string, x: number, y: number, props: Record<string, string>) => ({
        id,
        partId,
        ref,
        props,
        footprint: partId === "led" ? "0603" : "",
        sch: { x, y, rot: 0 },
        pcb: { x: 0, y: 0, rot: 0, side: "top", placed: false },
      })
      api.commit((p) => ({
        ...p,
        components: [
          part("c_led", "led", "D1", 0, 0, { color: "red" }),
          part("c_pwr", "power", "#PWR1", -0.3, 0.2, { net: "3V3" }),
          part("c_gnd", "ground", "#GND1", 0.3, -0.3, { net: "GND" }),
        ],
      }))
    })

    await openChecks(page)
    const row = page.getByRole("button", { name: /D1 has no resistor between it and 3V3/ })
    await expect(row).toBeVisible()
    await row.click()
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __cherryblossom: { uiApi: () => { selection: string[] } } }).__cherryblossom.uiApi().selection))
      .toEqual(["c:c_led"])

    await page.getByRole("button", { name: "Ignore", exact: true }).click()
    await expect(page.getByText("No problems found")).toBeVisible()
    await expect.poll(async () => (await project(page)) as unknown as { ignoredChecks?: string[] }).toMatchObject({ ignoredChecks: ["bare-led:c_led"] })

    await page.getByRole("button", { name: /Ignored/ }).click()
    await page.getByRole("button", { name: "Restore" }).click()
    await expect(row).toBeVisible()
  })
})

test.describe("parts and Sakura", () => {
  test("search reads values and packages, and placing applies them", async ({ page }) => {
    await newProject(page)
    await openLibrary(page)
    const search = page.getByRole("combobox", { name: "Search parts" })
    await search.fill("10k 0603")
    const first = page.getByRole("option").first()
    await expect(first).toContainText("Resistor")
    await expect(first).toContainText("10k")
    await expect(first).toContainText("0603")
    await search.press("Enter")

    const canvas = await page.evaluate(() => {
      const r = document.querySelector('svg > g[transform^="matrix"]')!.closest("div")!.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    await page.mouse.click(canvas.x, canvas.y)
    await expect.poll(async () => (await project(page)).components.map((c) => [c.ref, c.props.resistance, c.footprint])).toEqual([
      ["R1", "10k", "0603"],
    ])

    await search.fill("bme280")
    await expect(page.getByText('Can\'t find "bme280"?')).toBeVisible()
    await expect(page.getByRole("button", { name: "Create it with Sakura" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Import KiCad files" })).toBeVisible()
  })

  test("the parts library scrolls inside the right panel", async ({ page }) => {
    await newProject(page)
    await openLibrary(page)
    const library = page.getByRole("complementary", { name: "Parts library" })
    // The panel ends inside the window, footer and all, and its list scrolls: it once grew to its whole length under the dock's clip.
    await expect(library.getByText("These are the basic parts.")).toBeInViewport()
    const list = library.locator(".overflow-y-auto")
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await list.hover()
    await page.mouse.wheel(0, 600)
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  })

  test("with none of the user's agents ready, the AI panel says how to get one, and Sakura asks to sign in instead of calling a model", async ({ page, desktop }) => {
    const modelCalls: string[] = []
    page.on("request", (request) => {
      if (/\/api\/v1\/chat\//.test(request.url())) modelCalls.push(request.url())
    })
    await newProject(page)
    // The AI panel and the parts library are closed when a project opens; the pill opens the panel.
    const panel = page.getByRole("complementary", { name: "Sakura" })
    await expect(panel).toHaveCount(0)
    await expect(page.getByRole("complementary", { name: "Parts library" })).toHaveCount(0)
    await openSakura(page)
    await expect(page.getByRole("button", { name: "Ask Sakura" })).toHaveCount(0)
    // The panel runs the user's own agents, and with none of them installed (`launch.ts`), the first, Claude Code, says how to
    // get it.
    await expect(panel.getByText("Install Claude Code")).toBeVisible()
    await expect(panel.getByRole("button", { name: "Look again" })).toBeVisible()
    const composer = panel.getByRole("textbox", { name: "Message Sakura" })
    await expect(composer).toBeDisabled()
    await expect(composer).toHaveAttribute("placeholder", "Claude Code isn't ready yet")

    // Sakura, picked instead, runs on Cherry Blossom's managed AI, on the user's account: signed out, she asks to sign in, which
    // opens the sign-in page in the browser.
    await panel.getByRole("button", { name: /^Agent: Claude Code/ }).click()
    await page.getByRole("dialog", { name: "Agent and model" }).getByRole("tab", { name: /^Sakura/ }).click()
    await expect(panel.getByText("Sign in to use Sakura").first()).toBeVisible()
    await expect(composer).toBeDisabled()
    await panel.getByRole("button", { name: "Sign in" }).click()
    await expect.poll(async () => (await desktop.opened()).map((url) => url.split("?")[0])).toEqual(["https://api.workos.com/user_management/authorize"])
    expect(modelCalls).toEqual([])

    // ⌃L closes and reopens the panel.
    await page.keyboard.press("Control+KeyL")
    await expect(panel).toHaveCount(0)
    await page.keyboard.press("Control+KeyL")
    await expect(panel).toBeVisible()
    await expect(panel.getByText("Sign in to use Sakura").first()).toBeVisible()
  })

  test("signed in in the browser, Sakura has the account's plan from the hosted app, and signing out takes it back", async ({ page, desktop, app }) => {
    // The sign-in service and the hosted app as the main process reaches them, through `net.fetch`.
    const me = {
      user: { id: "user_e2e", email: "ada@example.com", name: "Ada Lovelace" },
      plan: { tier: "pro", name: "Pro", managedAi: true, allowedModels: ["anthropic/claude-opus-5.5"] },
      limits: { maxTokensPerRequest: 64000, monthlyTokens: 4_000_000 },
      usage: { monthlyTokens: 0, monthResetsAt: null },
      credits: { available: true, balance: 0, balanceCents: 0, autoRefill: false, refilling: false },
    }
    await app.evaluate(({ net }, me) => {
      const sent: { url: string; authorization: string | null; surface: string | null; body: string | null }[] = []
      ;(globalThis as unknown as { __sent: typeof sent }).__sent = sent
      const token = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, sid: "session_e2e" })).toString("base64url")}.s`
      net.fetch = async (input, init) => {
        const request = new Request(input, init)
        const body = init?.body ? String(init.body) : null
        sent.push({ url: request.url, authorization: request.headers.get("authorization"), surface: request.headers.get("x-cherryblossom-surface"), body })
        if (request.url === "https://api.workos.com/user_management/authenticate") {
          return Response.json({ user: { id: "user_e2e", email: "ada@example.com", first_name: "Ada", last_name: "Lovelace" }, access_token: token, refresh_token: "refresh-e2e" })
        }
        if (request.url === "https://www.trycherryblossom.com/api/v1/me") {
          return request.headers.get("authorization") === `Bearer ${token}`
            ? Response.json(me)
            : Response.json({ error: { type: "not_authenticated", message: "Sign in to use Cherry Blossom managed AI." } }, { status: 401 })
        }
        if (request.url.startsWith("https://api.workos.com/user_management/sessions/logout")) return new Response(null, { status: 302 })
        throw new TypeError("Failed to fetch: the e2e suite has no network.")
      }
    }, me)
    const sent = () => app.evaluate(() => (globalThis as unknown as { __sent: { url: string; authorization: string | null; surface: string | null; body: string | null }[] }).__sent)
    const menuLabels = () =>
      app.evaluate(({ Menu }) => {
        const labels: string[] = []
        const walk = (items: Electron.MenuItem[]) => items.forEach((i) => (labels.push(i.label), i.submenu && walk(i.submenu.items)))
        walk(Menu.getApplicationMenu()?.items ?? [])
        return labels
      })

    await newProject(page)
    await openSakura(page)
    const panel = page.getByRole("complementary", { name: "Sakura" })
    await panel.getByRole("button", { name: /^Agent: Claude Code/ }).click()
    await page.getByRole("dialog", { name: "Agent and model" }).getByRole("tab", { name: /^Sakura/ }).click()
    await expect(panel.getByText("Sign in to use Sakura").first()).toBeVisible()
    expect(await menuLabels()).toContain("Sign In to Cherry Blossom…")
    await panel.getByRole("button", { name: "Sign in" }).click()

    // The browser comes back to the app's own server on 127.0.0.1 with the code, which the app trades with its PKCE verifier.
    await expect.poll(async () => (await desktop.opened()).length).toBe(1)
    const authorize = new URL((await desktop.opened())[0])
    expect(authorize.searchParams.get("client_id")).toBe("client_01KWXBVDSWTGCJKJXM6N64Q34F")
    const back = new URL(authorize.searchParams.get("redirect_uri")!)
    expect(back.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    back.search = new URLSearchParams({ code: "code-e2e", state: authorize.searchParams.get("state")! }).toString()
    expect(await (await fetch(back)).text()).toContain("You're signed in")

    // Sakura asks the plan again, through the app's own /api/v1, which the main process passes to the hosted app's.
    const composer = panel.getByRole("textbox", { name: "Message Sakura" })
    await expect(composer).toBeEnabled()
    await expect(panel.getByText("Sign in to use Sakura")).toHaveCount(0)
    const asked = await sent()
    const exchange = JSON.parse(asked.find((r) => r.url.endsWith("/user_management/authenticate"))!.body!) as Record<string, string>
    expect(exchange).toMatchObject({ client_id: "client_01KWXBVDSWTGCJKJXM6N64Q34F", grant_type: "authorization_code", code: "code-e2e" })
    expect(exchange.code_verifier).toBeTruthy()
    expect(exchange).not.toHaveProperty("client_secret")
    const plan = asked.find((r) => r.url === "https://www.trycherryblossom.com/api/v1/me" && r.authorization !== null)!
    expect(plan.authorization).toMatch(/^Bearer h\./)
    expect(plan.surface).toBe("desktop")
    expect(await menuLabels()).toEqual(expect.arrayContaining(["Signed In as ada@example.com", "Manage Account…", "Plans and Billing…", "Sign Out"]))

    // Signing out, from the menu: the session ends with the sign-in service, and Sakura asks to sign in again.
    await app.evaluate(({ Menu }) => {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
        for (const item of items) {
          if (item.label === "Sign Out") return item
          const inner = item.submenu && find(item.submenu.items)
          if (inner) return inner
        }
      }
      find(Menu.getApplicationMenu()?.items ?? [])!.click()
    })
    await expect(panel.getByText("Sign in to use Sakura").first()).toBeVisible()
    await expect(composer).toBeDisabled()
    expect((await sent()).some((r) => r.url === "https://api.workos.com/user_management/sessions/logout?session_id=session_e2e")).toBe(true)
  })

  test("Sakura's panel is as wide as its right edge is dragged, and stays so", async ({ page }) => {
    await newProject(page)
    // The right panel closed (and kept closed), so the canvas leaves Sakura room to widen in a small window too (a Windows
    // runner's screen is 1024×768).
    await page.evaluate(() => {
      const ui = (window as unknown as EditorHook).__cherryblossom.uiApi()
      for (const p of ui.panels) ui.closePanel(p)
    })
    await expect(page.getByRole("separator", { name: "Resize tool panels" })).toHaveCount(0)
    await openSakura(page)
    const sakura = page.getByRole("complementary", { name: "Sakura" })
    const grip = page.getByRole("separator", { name: "Resize Sakura" })
    const width = async () => Math.round((await sakura.boundingBox())!.width)
    expect(await width()).toBe(368)

    const box = (await grip.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    expect(await width()).toBe(488)

    // Kept when the window loads again, and never narrower than the panel's minimum.
    await page.reload()
    await openSakura(page)
    expect(await width()).toBe(488)
    const again = (await grip.boundingBox())!
    await page.mouse.move(again.x + again.width / 2, again.y + again.height / 2)
    await page.mouse.down()
    await page.mouse.move(again.x - 600, again.y + again.height / 2, { steps: 6 })
    await page.mouse.up()
    expect(await width()).toBe(280)

    // A double-click puts it back.
    await grip.dblclick()
    expect(await width()).toBe(368)
  })

  test("Sakura docks in the left column beside the canvas, and closes from its button on the rail, folding the column, its header having no x", async ({ page }) => {
    await newProject(page)
    const canvas = page.getByRole("main")
    const rail = page.getByRole("navigation", { name: "Left panels" })
    // The library in the left column first, for Sakura to come in front of.
    await openTool(page, "Parts")
    const library = page.getByRole("complementary", { name: TOOL_PANEL.Parts })
    await expect(library).toBeVisible()
    const before = (await canvas.boundingBox())!
    await openSakura(page)
    const sakura = page.getByRole("complementary", { name: "Sakura" })
    const panel = (await sakura.boundingBox())!
    const after = (await canvas.boundingBox())!
    // Docked: the canvas starts where the panel ends, and keeps its right edge.
    expect(Math.round(after.x)).toBeGreaterThanOrEqual(Math.round(panel.x + panel.width) - 1)
    expect(Math.round(after.x + after.width)).toBe(Math.round(before.x + before.width))
    // The canvas's toolbar is beside the panel, not under it.
    const select = page.getByRole("button", { name: "Select", exact: true })
    expect((await select.boundingBox())!.x).toBeGreaterThan(panel.x + panel.width)
    await expect(sakura.getByRole("button", { name: "Close Sakura" })).toHaveCount(0)
    await rail.getByRole("button", { name: "Sakura" }).click()
    await expect(sakura).toHaveCount(0)
    // The whole column folds, rather than the library Sakura was in front of coming back: the canvas starts at the rail.
    await expect(library).toHaveCount(0)
    const edge = (await rail.boundingBox())!
    const folded = (await canvas.boundingBox())!
    expect(Math.abs(folded.x - (edge.x + edge.width))).toBeLessThanOrEqual(1)
    expect(Math.round(folded.x + folded.width)).toBe(Math.round(before.x + before.width))
  })

  test("the right panel docks beside the canvas, is as wide as its left edge is dragged, stays so, and goes when its last tab closes", async ({ page }) => {
    await newProject(page)
    const strip = page.getByRole("tablist", { name: "Tool panels" })
    const grip = page.getByRole("separator", { name: "Resize the right panel" })
    const width = async () => Math.round((await strip.boundingBox())!.width)
    const first = await width()

    const box = (await grip.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 - 100, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    expect(await width()).toBe(first + 100)

    // Kept when the window loads again; a double-click puts it back.
    await page.reload()
    expect(await width()).toBe(first + 100)
    await grip.dblclick()
    expect(await width()).toBe(first)

    // Docked: the canvas ends where the panel starts, takes the room when the last tab closes, and gives it back when View brings one.
    const canvas = page.getByRole("main")
    const before = (await canvas.boundingBox())!
    const panel = (await strip.boundingBox())!
    expect(Math.round(before.x + before.width)).toBeLessThanOrEqual(Math.round(panel.x))
    // The schematic's: Properties, Nets and Simulation (closed first, so it never comes in front to run).
    for (const name of ["Simulation", "Nets", "Properties"]) await page.getByRole("tab", { name, exact: true }).click({ button: "middle" })
    await expect(grip).toHaveCount(0)
    expect((await canvas.boundingBox())!.width).toBeGreaterThan(before.width)
    await openTool(page, "Properties")
    await expect(page.getByRole("complementary", { name: "Properties" })).toBeVisible()
    expect(await canvas.boundingBox()).toEqual(before)
    // The layout switch hides it, tabs kept.
    await page.getByRole("button", { name: "Hide the right panel" }).click()
    await expect(page.getByRole("complementary", { name: "Properties" })).toHaveCount(0)
    await page.getByRole("button", { name: "Show the right panel" }).click()
    await expect(page.getByRole("complementary", { name: "Properties" })).toBeVisible()
  })

  test("the checks drawer is nothing until Design > Rule checks opens it under the canvas, is as tall as its top edge is dragged, and closes for good", async ({ page }) => {
    await newProject(page)
    const canvas = page.getByRole("main")
    const before = (await canvas.boundingBox())!
    await expect(page.getByRole("region", { name: "Checks" })).toHaveCount(0)
    await page.getByRole("menubar", { name: "Menus" }).getByRole("menuitem", { name: "Design", exact: true }).click()
    await page.getByRole("menu", { name: "Design" }).getByRole("menuitemcheckbox", { name: "Rule checks", exact: true }).click()
    const drawer = page.getByRole("complementary", { name: "Rule checks" })
    await expect(drawer).toBeVisible()
    const open = (await canvas.boundingBox())!
    expect(open.height).toBeLessThan(before.height)
    expect(Math.round(open.y + open.height)).toBeLessThanOrEqual(Math.round((await drawer.boundingBox())!.y))
    const height = async () => Math.round((await drawer.boundingBox())!.height)
    const first = await height()
    const grip = page.getByRole("separator", { name: "Resize the checks" })
    const g = (await grip.boundingBox())!
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2)
    await page.mouse.down()
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 - 80, { steps: 6 })
    await page.mouse.up()
    expect(await height()).toBe(first + 80)
    await page.getByRole("button", { name: "Close the checks" }).click()
    await expect(page.getByRole("region", { name: "Checks" })).toHaveCount(0)
    expect(await canvas.boundingBox()).toEqual(before)
  })

  test("the right panel is one strip of tabs per view, never split: the PCB's layers, nets, rules, copper and board; a tab dragged along it moves", async ({ page }) => {
    await newProject(page)
    const strip = page.getByRole("tablist", { name: "Tool panels" })
    const tabs = () => strip.getByRole("tab").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))
    await expect(page.getByRole("tablist", { name: "Tool panels" })).toHaveCount(1)
    expect(await tabs()).toEqual(["Properties", "Nets", "Simulation"])
    await page.getByRole("tab", { name: "PCB" }).click()
    await expect.poll(tabs).toEqual(["Properties", "Layers", "Nets", "Rules", "Copper", "Board"])
    // Nothing splits it: no line between panels to drag.
    await expect(page.getByRole("separator", { name: "Resize panels" })).toHaveCount(0)
    // Each tab is its panel, whole: Layers has the layers shown and the stackup; Rules the design rules; Board the manufacturer.
    await strip.getByRole("tab", { name: "Layers", exact: true }).click()
    await expect(page.getByRole("complementary", { name: "Layers" }).getByRole("heading", { name: "Copper layers" })).toBeVisible()
    await strip.getByRole("tab", { name: "Rules", exact: true }).click()
    await expect(page.getByRole("tabpanel", { name: "Rules" }).getByRole("heading", { name: "Design rules" })).toBeVisible()
    await strip.getByRole("tab", { name: "Board", exact: true }).click()
    await expect(page.getByRole("tabpanel", { name: "Board" }).getByRole("heading", { name: "Manufacturer" })).toBeVisible()
    // Board dragged before Layers: it moves there, in front.
    await strip.getByRole("tab", { name: "Board", exact: true }).dragTo(strip.getByRole("tab", { name: "Layers", exact: true }), { targetPosition: { x: 4, y: 10 } })
    await expect.poll(tabs).toEqual(["Properties", "Board", "Layers", "Nets", "Rules", "Copper"])
    // The schematic keeps its own strip, untouched by the PCB's.
    await page.getByRole("tab", { name: "Schematic" }).click()
    await expect.poll(tabs).toEqual(["Properties", "Nets", "Simulation"])
    // With nothing selected, Properties is the project: no bar of pages, a search over every setting, which opens the setting's tab.
    await strip.getByRole("tab", { name: "Properties", exact: true }).click()
    const inspect = page.getByRole("complementary", { name: "Properties" })
    await expect(inspect.getByRole("tablist", { name: "Project settings" })).toHaveCount(0)
    await expect(inspect.getByRole("heading", { name: "Project", exact: true })).toBeVisible()
    await inspect.getByRole("combobox", { name: "Find a setting" }).fill("via drill")
    await inspect.getByRole("combobox", { name: "Find a setting" }).press("Enter")
    await expect(strip.getByRole("tab", { name: "Rules", exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(page.getByLabel("Via drill", { exact: true })).toBeVisible()
  })

  test("I and P show and hide Properties and Parts, ⇧P is the line tool, and ? lists every key", async ({ page }) => {
    await newProject(page)
    const inspect = page.getByRole("complementary", { name: "Properties" })
    const parts = page.getByRole("complementary", { name: "Parts" })
    // The right panel opens with the tools, Properties in front.
    await expect(inspect).toBeVisible()
    await page.keyboard.press("i")
    await expect(inspect).toHaveCount(0)
    await page.keyboard.press("i")
    await expect(inspect).toBeVisible()
    // Parts is the library in the left column: P shows it there, beside Properties, then hides it.
    await page.keyboard.press("p")
    await expect(parts).toBeVisible()
    await expect(inspect).toBeVisible()
    await page.keyboard.press("p")
    await expect(parts).toHaveCount(0)

    // ⇧P picks the schematic's line tool and leaves the panels alone.
    await page.keyboard.press("Shift+P")
    await expect(parts).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Line", exact: true })).toHaveAttribute("aria-pressed", "true")

    await page.keyboard.press("?")
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole("region", { name: "PCB" })).toContainText("Polygon⇧P")
    // Keys go to the dialog, not to the canvas behind it.
    await page.keyboard.press("p")
    await expect(parts).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)

    // And from the Settings menu.
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await page.getByRole("menu", { name: "Settings" }).getByRole("menuitem", { name: "Keyboard shortcuts" }).click()
    await expect(dialog).toBeVisible()
  })

  // Not here: what Sakura does on managed AI (a new chat's suggestions, files attached to a message and sent, creating a part,
  // supplier data, the web, the Free, Pro and credit offers, the user's own assistant above the composer, and keeping chats).
  // Each needs a host the app isn't (a managed-AI session, supplier parts, a web source, an account), and the attachments and
  // chats need an AI that answers, which none here does: the composer, its paperclip and New chat stay off. The hosted app's
  // own suite covers them.
})

test.describe("the project's own parts", () => {
  test("a part is edited in the part editor for every component placed from it, and an unused one removed", async ({ page }) => {
    await newProject(page)
    await page.evaluate(() => {
      const pins = (names: string[]) => names.map((name, i) => ({ number: String(i + 1), name }))
      ;(window as unknown as EditorHook).__cherryblossom.projectApi().commit((p) => ({
        ...p,
        parts: [
          { id: "ldo-aaaaaa", name: "TPS7A0233", description: "3.3 V LDO", category: "Power", refPrefix: "U", footprint: "sot23_5", pins: pins(["IN", "GND", "EN", "NC", "OUT"]), props: { mpn: "TPS7A0233" }, valueProp: "mpn" },
          { id: "sht31-bbbbbb", name: "SHT31", description: "Humidity sensor", category: "ICs", refPrefix: "U", footprint: "soic8", pins: pins(["SDA", "ADDR", "ALERT", "SCL", "VDD", "NRESET", "R", "VSS"]), props: {} },
        ],
      }))
    })
    await openLibrary(page)
    await page.getByRole("button", { name: /^TPS7A0233/ }).click()
    const canvas = await page.evaluate(() => {
      const r = document.querySelector('svg > g[transform^="matrix"]')!.closest("div")!.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    await page.mouse.click(canvas.x, canvas.y)
    await expect.poll(async () => (await project(page)).components.map((c) => c.partId)).toEqual(["ldo-aaaaaa"])
    await page.keyboard.press("Escape")

    // Nothing is placed from the sensor: it says so, and goes at once.
    const sensor = page.locator("li", { hasText: "SHT31" })
    await expect(sensor).toContainText("Unused")
    await sensor.hover()
    await page.getByRole("button", { name: "Remove SHT31 from the project" }).click()
    await expect.poll(async () => (await project(page)).parts!.map((s) => s.name)).toEqual(["TPS7A0233"])

    await page.locator("li", { hasText: "TPS7A0233" }).hover()
    await page.getByRole("button", { name: "Edit TPS7A0233" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("Placed as U1")
    await expect(dialog.getByRole("img", { name: "Footprint sot23_5" })).toBeVisible()
    await dialog.getByLabel("Part name").fill("TPS7A02")
    await dialog.getByRole("tab", { name: "Pins (5)" }).click()
    await dialog.getByLabel("Pin 3 name").fill("ENABLE")
    // Its 3D model, chosen in the same draft: drawn on the footprint in the dialog's own 3D view.
    await dialog.getByRole("tab", { name: "3D model" }).click()
    await expect(dialog.locator("canvas")).toBeVisible({ timeout: 30_000 })
    const body = "v -1.45 -0.8 0.1\nv 1.45 -0.8 0.1\nv 1.45 0.8 0.1\nv -1.45 0.8 0.1\nv -1.45 -0.8 1.2\nv 1.45 -0.8 1.2\nv 1.45 0.8 1.2\nv -1.45 0.8 1.2\nf 1 4 3 2\nf 5 6 7 8\nf 1 2 6 5\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\n"
    await dialog.locator('input[type="file"]').setInputFiles({ name: "sot23-5.obj", mimeType: "text/plain", buffer: Buffer.from(body) })
    await expect(dialog).toContainText("OBJ file", { timeout: 20_000 })
    await dialog.getByRole("button", { name: "Save" }).click()
    await expect(dialog).toHaveCount(0)

    const p = await project(page)
    expect(p.parts!.map((s) => s.name)).toEqual(["TPS7A02"])
    expect(p.components.map((c) => c.partId)).toEqual([p.parts![0].id])
    expect(p.models!.map((m) => [m.part, m.footprint, m.model.name])).toEqual([[p.parts![0].id, "sot23_5", "sot23-5.obj"]])
    // Made from memory, it stays unverified however it is edited, and Checks says so under its new name.
    await openChecks(page)
    await expect(page.getByText(/U1 \(TPS7A02\): pinout and footprint not verified against a supplier/).first()).toBeVisible()
  })
})

test.describe("drawing on the schematic", () => {
  type Drawn = { blocks?: { name: string; components: string[] }[]; drawings?: Record<string, unknown>[] }
  const drawn = (page: Page) => project(page) as unknown as Promise<Drawn>

  async function drag(page: Page, from: [number, number], to: [number, number]) {
    const a = await at(page, ...from)
    const b = await at(page, ...to)
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 4 })
    await page.mouse.up()
  }

  /** A new project with two resistors side by side, R1 at (0, 0) and R2 at (1.5, 0). */
  async function twoResistors(page: Page) {
    await newProject(page)
    await page.evaluate(() => {
      type Commit = { commit: (fn: (p: { components: unknown[] }) => unknown) => void }
      const api = (window as unknown as EditorHook).__cherryblossom.projectApi() as unknown as Commit
      const part = (id: string, partId: string, ref: string, x: number) => ({
        id,
        partId,
        ref,
        props: {},
        footprint: "0805",
        sch: { x, y: 0, rot: 0 },
        pcb: { x: 0, y: 0, rot: 0, side: "top", placed: false },
      })
      api.commit((p) => ({ ...p, components: [part("c_r1", "resistor", "R1", 0), part("c_r2", "resistor", "R2", 1.5)] }))
    })
  }

  test("the toolbar frames parts as a block, writes a text and draws a shape the Inspector styles", async ({ page }) => {
    await twoResistors(page)

    // A block: drag around the parts, and name it where its title is.
    await page.getByRole("button", { name: "Block", exact: true }).click()
    await drag(page, [-0.8, 0.8], [2.3, -0.8])
    const name = page.getByRole("textbox", { name: "Block name" })
    await expect(name).toBeFocused()
    await name.fill("LED DRIVER")
    await name.press("Enter")
    await expect.poll(async () => (await drawn(page)).blocks).toEqual([expect.objectContaining({ name: "LED DRIVER", components: ["c_r1", "c_r2"] })])

    // A text, typed where it goes.
    await page.getByRole("button", { name: "Text", exact: true }).click()
    const spot = await at(page, -0.5, 1.8)
    await page.mouse.click(spot.x, spot.y)
    await expect(page.getByRole("textbox", { name: "Text" })).toBeFocused()
    await page.keyboard.type("Blinker")
    await page.keyboard.press("Enter")
    await expect.poll(async () => (await drawn(page)).drawings).toEqual([expect.objectContaining({ type: "text", text: "Blinker", x: -0.5, y: 1.8 })])

    // A rectangle, from the drawing tools' menu, styled from the Inspector, and each change one undo step.
    await page.getByRole("button", { name: "Drawing tools", exact: true }).click()
    await page.getByRole("menuitemradio", { name: "Rectangle", exact: true }).click()
    await drag(page, [3, 1], [4.5, -0.5])
    await openInspector(page)
    await page.getByRole("button", { name: "Colour: blue" }).click()
    await page.getByRole("tab", { name: "Dashed" }).click()
    await expect
      .poll(async () => (await drawn(page)).drawings?.[1])
      .toMatchObject({ type: "rect", x: 3, y: -0.5, width: 1.5, height: 1.5, color: "blue", dash: "dashed" })
    await page.keyboard.press("ControlOrMeta+z")
    await expect.poll(async () => (await drawn(page)).drawings?.[1]).not.toHaveProperty("dash")

    // Dragging it moves it, and Delete removes it.
    await drag(page, [3, 0], [3.5, 0])
    await expect.poll(async () => (await drawn(page)).drawings?.[1]).toMatchObject({ x: 3.5 })
    await page.keyboard.press("Delete")
    await expect.poll(async () => (await drawn(page)).drawings?.length).toBe(1)
  })

  test("the block tool takes two clicks as well as a drag, and keeps its name field focused", async ({ page }) => {
    await twoResistors(page)
    await page.getByRole("button", { name: "Block", exact: true }).click()
    for (const [x, y] of [[-0.8, 0.8], [2.3, -0.8]] as const) {
      const p = await at(page, x, y)
      await page.mouse.click(p.x, p.y)
    }
    const name = page.getByRole("textbox", { name: "Block name" })
    await expect(name).toBeFocused()
    await name.fill("PULL-UPS")
    await name.press("Enter")
    await expect.poll(async () => (await drawn(page)).blocks).toEqual([expect.objectContaining({ name: "PULL-UPS", components: ["c_r1", "c_r2"] })])
  })
})

test.describe("drawing a sheet hierarchy", () => {
  /** A resistor on the use of a sheet at `inst` ("" for Main), put there through the hook. */
  const resistor = (page: Page, id: string, ref: string, x: number, y: number, inst: string) =>
    page.evaluate(
      ([id, ref, x, y, inst]) =>
        (window as unknown as EditorHook).__cherryblossom.projectApi().commit((p) => ({
          ...p,
          components: [
            ...p.components,
            {
              id,
              ref,
              partId: "resistor",
              props: { resistance: "10k" },
              footprint: "0603",
              sch: { x, y, rot: 0 },
              pcb: { x: 0, y: 0, rot: 0, side: "top" },
              ...(inst ? { inst } : {}),
            } as (typeof p.components)[number],
          ],
        })),
      [id, ref, x, y, inst] as const,
    )
  const sameNet = (page: Page, a: string, b: string) =>
    page.evaluate(([a, b]) => {
      const h = (window as unknown as EditorHook).__cherryblossom
      const nets = h.getConnectivity(h.projectApi().project).pinNet
      return !!nets.get(a) && nets.get(a) === nets.get(b)
    }, [a, b] as const)

  test("a port made with the label tool gets its entry, a wire on Main ends on it, the nets join, and the entry slides with its wire", async ({ page }) => {
    await newProject(page)
    // A new sheet, shown, its tab waiting for a name: Escape keeps "Sheet".
    await page.getByRole("button", { name: "New sheet" }).click()
    await page.keyboard.press("Escape")
    const sheet = await page.evaluate(() => (window as unknown as EditorHook).__cherryblossom.uiApi().sheet)
    expect(sheet).not.toBe("")
    await resistor(page, "c_sub", "R1", 0, 0, sheet)
    await page.keyboard.press("f")

    // The label tool, Tab twice to Port (net label, global label, port), and a click on R1's pin 1 at (-0.3, 0).
    await page.keyboard.press("l")
    await page.keyboard.press("Tab")
    await page.keyboard.press("Tab")
    const pin = await at(page, -0.3, 0)
    await page.mouse.click(pin.x, pin.y)
    const name = page.getByPlaceholder("Port name")
    await expect(name).toBeFocused()
    await name.fill("data")
    await name.press("Enter")

    // The port is named as a project drawn here names it, and its entry is on the sheet's symbol.
    await expect.poll(async () => (await project(page)).labels.map((l) => [l.name, l.kind])).toEqual([["DATA", "hierarchical"]])
    await expect.poll(async () => (await project(page)).sheetSymbols?.[0].pins.map((p) => p.name)).toEqual(["DATA"])

    // Up on Main, a part to the left of the symbol, wired with the wire tool from its pin 2 to the entry.
    await page.getByRole("tab", { name: "Main" }).click()
    const entry = (await project(page)).sheetSymbols![0].pins[0]
    await resistor(page, "c_main", "R2", entry.x - 2, entry.y, "")
    await page.keyboard.press("f")
    await page.keyboard.press("w")
    const from = await at(page, entry.x - 1.7, entry.y)
    const to = await at(page, entry.x, entry.y)
    await page.mouse.click(from.x, from.y)
    await page.mouse.click(to.x, to.y)
    await expect.poll(async () => (await project(page)).wires.length).toBe(1)
    expect((await project(page)).wires[0].points.at(-1)).toEqual({ x: entry.x, y: entry.y })
    await expect.poll(() => sameNet(page, "c_main:2", "c_sub:1")).toBe(true)

    // The entry dragged a step down its edge, by its flag: the wire follows, and the pins stay joined.
    await page.keyboard.press("v")
    const flag = await at(page, entry.x + 0.15, entry.y)
    const down = await at(page, entry.x + 0.15, entry.y - 0.1)
    await page.mouse.move(flag.x, flag.y)
    await page.mouse.down()
    await page.mouse.move(down.x, down.y, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => (await project(page)).sheetSymbols![0].pins[0].y).toBeCloseTo(entry.y - 0.1)
    expect((await project(page)).wires[0].points.at(-1)).toEqual({ x: entry.x, y: Math.round((entry.y - 0.1) * 1e4) / 1e4 })
    expect(await sameNet(page, "c_main:2", "c_sub:1")).toBe(true)
  })

  test("a sheet's tab menu deletes it, says so, and undo brings it back", async ({ page }) => {
    await newProject(page)
    await page.getByRole("button", { name: "New sheet" }).click()
    await page.keyboard.press("Escape")
    await page.getByRole("tab", { name: "Sheet", exact: true }).click({ button: "right" })
    await page.getByRole("menuitem", { name: "Delete" }).click()
    await expect(page.getByRole("tab", { name: "Sheet", exact: true })).toHaveCount(0)
    await expect(page.getByText("Deleted the sheet Sheet, and 1 sheet that nothing else uses. Undo brings it back.")).toBeVisible()
    await page.keyboard.press("ControlOrMeta+z")
    await expect(page.getByRole("tab", { name: "Sheet", exact: true })).toBeVisible()
  })
})

test.describe("projects", () => {
  test("an edit is saved as it is made, to the project's file, and is there after a reload", async ({ page, dirs }) => {
    await newProject(page)
    const id = projectId(page)
    const name = page.getByRole("textbox", { name: "Project name" })
    await name.fill("Saved board")
    await name.press("Enter")
    // Autosave waits for a pause in editing; the leave-page guard would otherwise hold the reload while the save is pending.
    await expect.poll(async () => (await projectFile(dirs.projects, id)).project.name).toBe("Saved board")
    await page.reload()
    await expect(name).toHaveValue("Saved board")

    // The file is a project file: the envelope, with the design inside it.
    const stored = await projectFile(dirs.projects, id)
    expect(stored).toMatchObject({ format: "cherryblossom.project", version: 9, project: { name: "Saved board" } })
    expect(stored.project).not.toHaveProperty("id")
  })

  test("the paused strip's Reload keeps the edits saves couldn't take, and sends them", async ({ page, dirs }) => {
    await newProject(page)
    const id = projectId(page)
    const name = page.getByRole("textbox", { name: "Project name" })
    // Saves fail: the window's way to the projects folder refuses them, as when the folder can't be written.
    await page.evaluate(() => {
      const storage = (window as unknown as EditorHook).__cherryblossom.projectStorage()
      storage.push = () => Promise.reject(new Error("Saves are off for this test"))
    })
    await name.fill("Kept board")
    await name.press("Enter")
    // Editing pauses once saves have failed for 8 s, and the strip says what to do.
    await expect(page.getByText("Your latest changes aren't saved yet")).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText("closing the window doesn't")).toBeVisible()
    await expect(page.getByRole("button", { name: "Download a copy" })).toBeVisible()

    // The strip's own Reload asks nothing: the edits go along in the window.
    const dialogs: string[] = []
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type())
      void dialog.dismiss()
    })
    await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: "Reload" }).click()])
    expect(dialogs).toEqual([])
    // The new page has no failing saves: the edit is on screen and lands in the file.
    await expect(name).toHaveValue("Kept board")
    await expect.poll(async () => (await projectFile(dirs.projects, id)).project.name).toBe("Kept board")
    await expect(page.getByText("Your latest changes aren't saved yet")).toHaveCount(0)
  })

  test("a project file from before the file format had a version, put in the projects folder, is listed and opens", async ({ page, dirs }) => {
    const bare = {
      id: "p_legacy",
      name: "Legacy board",
      description: "",
      createdAt: 1,
      updatedAt: 2,
      components: [],
      wires: [],
      labels: [],
      traces: [],
      vias: [],
      zones: [],
      texts: [],
      board: { width: 40, height: 30, x: 0, y: 0, thickness: 1.6, cornerRadius: 1 },
      rules: {},
    }
    // Written by another program: the app follows the folder, and the dashboard lists it.
    await writeFile(path.join(dirs.projects, "p_legacy.json"), JSON.stringify(bare))
    await page.getByRole("button", { name: "Open Legacy board" }).first().click()
    await expect(page.getByRole("textbox", { name: "Project name" })).toHaveValue("Legacy board")
  })
})

test.describe("tooltips", () => {
  test("a toolbar button explains itself on hover, and Escape puts it away", async ({ page }) => {
    await newProject(page)
    const wire = page.getByRole("button", { name: "Wire", exact: true })
    // The styled tooltip replaces the native one (a `title`'s), so there is never a second one.
    await expect(wire).not.toHaveAttribute("title", /.*/)

    await wire.hover()
    const tip = page.getByRole("tooltip")
    await expect(tip).toBeVisible({ timeout: 1_000 })
    await expect(tip).toContainText("Wire")
    await expect(tip).toContainText("W")
    await expect(wire).toHaveAttribute("aria-describedby", (await tip.getAttribute("id"))!)

    // It sits inside the window and takes no clicks.
    const box = (await tip.boundingBox())!
    const view = await windowSize(page)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(view.width)
    expect(box.y + box.height).toBeLessThanOrEqual(view.height)
    expect(await tip.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none")

    await page.keyboard.press("Escape")
    await expect(tip).toBeHidden()
    await expect(wire).not.toHaveAttribute("aria-describedby", /.+/)
  })

  test("the PCB toolbar's re-pack button says what it does, and the next tooltip follows at once", async ({ page }) => {
    await newProject(page)
    await page.getByRole("tab", { name: "PCB" }).click()
    await page.getByRole("button", { name: "Re-pack parts" }).hover()
    const tip = page.getByRole("tooltip")
    await expect(tip).toContainText("Re-pack parts", { timeout: 1_000 })
    await expect(tip).toContainText("Lines up the parts")
    await expect(tip).not.toContainText(/lock/i)

    // Along a toolbar the next tooltip replaces the last without another wait.
    await page.getByRole("button", { name: "Autoroute" }).hover()
    await expect(tip).toContainText("Autoroute", { timeout: 150 })
    await expect(page.getByRole("tooltip")).toHaveCount(1)

    await page.mouse.move(600, 500)
    await expect(tip).toBeHidden()
  })

  test("a click hides the tooltip without changing what the button does", async ({ page }) => {
    await newProject(page)
    const wire = page.getByRole("button", { name: "Wire", exact: true })
    await wire.hover()
    await expect(page.getByRole("tooltip")).toBeVisible()
    await wire.click()
    await expect(page.getByRole("tooltip")).toBeHidden()
    await expect(wire).toHaveAttribute("aria-pressed", "true")
  })

  test("a button's tooltip stays off the menu it opened", async ({ page }) => {
    await newProject(page)
    const tools = page.getByRole("button", { name: "Settings", exact: true })
    // The pointer is still where New project was: off it first, as a hand would be.
    await page.mouse.move(600, 500)
    await tools.hover()
    await expect(page.getByRole("tooltip")).toBeVisible({ timeout: 1_000 })

    // Opening the menu puts the tooltip away.
    await tools.click()
    await expect(page.getByRole("menu", { name: "Settings" })).toBeVisible()
    await expect(page.getByRole("tooltip")).toBeHidden()
    await page.waitForTimeout(500)
    await expect(page.getByRole("tooltip")).toHaveCount(0)

    // Closed again, it explains itself as before.
    await page.keyboard.press("Escape")
    await expect(tools).toHaveAttribute("aria-expanded", "false")
    await page.mouse.move(600, 500)
    await tools.hover()
    await expect(page.getByRole("tooltip")).toBeVisible({ timeout: 1_000 })
  })

  test("only one tooltip is open at a time, even when keyboard focus and the mouse disagree", async ({ page }) => {
    await newProject(page)
    await page.getByRole("tab", { name: "PCB" }).click()
    // Keyboard focus puts a tooltip up on one control...
    const repack = page.getByRole("button", { name: "Re-pack parts" })
    await repack.focus()
    await page.keyboard.press("Shift+Tab")
    await page.keyboard.press("Tab")
    await expect(repack).toBeFocused()
    await expect(page.getByRole("tooltip")).toContainText("Re-pack parts", { timeout: 1_000 })

    // ...and the pointer resting on another replaces it rather than joining it.
    await page.getByRole("button", { name: "Autoroute" }).hover()
    await expect(page.getByRole("tooltip")).toContainText("Autoroute", { timeout: 1_000 })
    for (let i = 0; i < 6; i++) {
      await expect(page.getByRole("tooltip")).toHaveCount(1)
      await page.waitForTimeout(100)
    }
  })
})

// The STEP reader is OpenCascade in WebAssembly, in a Web Worker the bundler has to emit along
// with its WASM file: what can break is the bundling, which the editor's own tests can't see.
test.describe("3D models", () => {
  // A 10 mm cube from the CAx-IF files occt-import-js ships, read where npm put it.
  const CUBE_STEP = fileURLToPath(new URL("../../node_modules/occt-import-js/test/testfiles/cube-10x10mm/Cube 10x10.stp", import.meta.url))

  test("a STEP file added to a part is read in the app and kept for it", async ({ page }) => {
    // The first STEP file of a page fetches and compiles a 7.6 MB WebAssembly file.
    test.slow()
    const pageErrors: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))
    await openExample(page, /555 LED blinker/)
    await open3d(page)
    await page.evaluate(() => {
      const hook = (window as unknown as EditorHook).__cherryblossom
      const u1 = hook.projectApi().project.components.find((c) => c.ref === "U1")!
      hook.uiApi().select([`c:${u1.id}`])
    })
    await openInspector(page)

    await page.locator('input[type="file"][accept*=".step"]:not([accept*=".kicad_mod"])').setInputFiles(CUBE_STEP)
    // Read (or refused) before it is assigned: the name in the Inspector means the worker read it.
    await expect(page.getByText("Cube 10x10.stp")).toBeVisible({ timeout: 45_000 })
    await expect(page.getByText("STEP file", { exact: true })).toBeVisible()
    const models = await page.evaluate(
      () => (window as unknown as { __cherryblossom: { projectApi: () => { project: { models?: { part: string; model: { source: string; format: string; id: string } }[] } } } }).__cherryblossom.projectApi().project.models,
    )
    expect(models).toHaveLength(1)
    // The blinker's 555 is a part of its own, as every chip is: the library holds basic parts only.
    expect(models![0]).toMatchObject({ part: expect.stringMatching(/^ne555_timer-/), model: { source: "file", format: "step" } })
    expect(models![0].model.id).toMatch(/^[0-9a-f]{64}$/)

    // Back to the model a SOIC-8 has built in, KiCad's, which can't be removed; the 3D view keeps drawing.
    await page.getByRole("button", { name: "Remove 3D model" }).click()
    await expect(page.getByText("SOIC-8_3.9x4.9mm_P1.27mm", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Remove 3D model" })).toHaveCount(0)
    expect(pageErrors, `unexpected page errors: ${pageErrors.join("\n")}`).toEqual([])
  })

  test("a KiCad part imported from its files comes in with its model, and places", async ({ page }) => {
    test.slow()
    const pageErrors: string[] = []
    page.on("pageerror", (err) => pageErrors.push(err.message))
    const kicad = (file: string) => fileURLToPath(new URL(`../../tests/fixtures/kicad/${file}`, import.meta.url))
    await newProject(page)
    await openLibrary(page)

    await page.getByLabel("KiCad files to import").setInputFiles([
      kicad("symbols/Regulator_Linear.kicad_symdir/AP2204K-1.5.kicad_sym"),
      kicad("footprints/Package_TO_SOT_SMD.pretty/SOT-23-5.kicad_mod"),
      CUBE_STEP,
    ])
    // The STEP file is read before the part comes in, so the notice waits on the worker.
    await expect(page.getByText("Imported AP2204K-1.5. Click the schematic to place it.")).toBeVisible({ timeout: 45_000 })
    await expect(page.getByRole("button", { name: /^AP2204K-1\.5/ })).toBeVisible()

    const canvas = await page.evaluate(() => {
      const r = document.querySelector('svg > g[transform^="matrix"]')!.closest("div")!.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    await page.mouse.click(canvas.x, canvas.y)
    await expect.poll(async () => (await project(page)).components.map((c) => c.ref)).toEqual(["U1"])
    const doc = await page.evaluate(
      () =>
        (
          window as unknown as {
            __cherryblossom: { projectApi: () => { project: { parts?: { id: string; source?: unknown }[]; models?: { part: string; model: { source: string; name: string } }[] } } }
          }
        ).__cherryblossom.projectApi().project,
    )
    expect(doc.parts).toHaveLength(1)
    expect(doc.parts![0].source).toEqual({ pins: "file", land: "file", file: { symbol: "AP2204K-1.5", footprint: "SOT-23-5" } })
    expect(doc.models).toEqual([expect.objectContaining({ part: doc.parts![0].id, model: expect.objectContaining({ source: "file", name: "Cube 10x10.stp" }) })])
    expect(pageErrors, `unexpected page errors: ${pageErrors.join("\n")}`).toEqual([])
  })
})

test.describe("the layout", () => {
  test("the workstation layout is the default; Settings > New layout turns it off for the classic one, kept on reload, and back on", async ({ page }) => {
    await newProject(page)
    const tools = page.getByRole("button", { name: "Tools", exact: true })
    const menus = page.getByRole("menubar", { name: "Menus" })
    const layoutSwitch = page.getByRole("menu", { name: "Settings" }).getByRole("menuitemcheckbox", { name: "New layout" })
    await expect(menus).toBeVisible()
    await expect(tools).toHaveCount(0)

    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await expect(layoutSwitch).toHaveAttribute("aria-checked", "true")
    await layoutSwitch.click()
    await expect(tools).toBeVisible()
    await expect(menus).toHaveCount(0)
    await expect(page.getByRole("textbox", { name: "Project name" })).toBeVisible()
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("cherryblossom:editor:settings") ?? "{}").workstationLayout)).toBe(false)

    await page.reload()
    await expect(tools).toBeVisible()
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await expect(layoutSwitch).toHaveAttribute("aria-checked", "false")
    await layoutSwitch.click()
    await expect(menus).toBeVisible()
    await expect(tools).toHaveCount(0)
  })
})

test.describe("the workstation layout's top bar", () => {
  test("in a narrow window the menus fold into one button and nothing in the top bar overlaps; in a wider one, Search says its name", async ({ page, app }) => {
    // The right panel waits on a window this narrow when the editor loads: the canvas has it all.
    await resizeWindow(app, page, 820, 700)
    await page.reload()
    await newProject(page)
    const menus = page.getByRole("menubar", { name: "Menus" })
    await expect(menus.getByRole("menuitem")).toHaveCount(1)
    await expect(page.getByRole("complementary", { name: "Properties" })).toBeHidden()
    const overlaps = () =>
      page.evaluate(() => {
        const groups = [...document.querySelector("header")!.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0)
        return groups.some((r, i) => i > 0 && r.left < groups[i - 1].right - 1) || document.documentElement.scrollWidth > innerWidth
      })
    expect(await overlaps()).toBe(false)
    await menus.getByRole("menuitem", { name: "Menu" }).click()
    await page.getByRole("menu", { name: "Menus" }).getByRole("menuitem", { name: "View" }).click()
    await page.getByRole("menu", { name: "View" }).getByRole("menuitemradio", { name: "PCB" }).click()
    await expect(page.getByRole("tab", { name: "PCB", exact: true })).toHaveAttribute("aria-selected", "true")

    await resizeWindow(app, page, 1280, 720)
    await expect(menus.getByRole("menuitem")).toHaveCount(6)
    await expect(page.getByRole("button", { name: "Search commands" })).toContainText("Search")
    expect(await overlaps()).toBe(false)
  })
})

test.describe("the classic layout", () => {
  // Back from the Settings menu (New layout off), kept for whoever prefers it; the rest of the suite runs in the workstation layout, the default.
  test.use({ classic: true })

  test("Sakura opens over the canvas without moving it, and closes with its x", async ({ page }) => {
    await newProject(page)
    const canvas = page.getByRole("main")
    const before = (await canvas.boundingBox())!
    await openSakura(page)
    const sakura = page.getByRole("complementary", { name: "Sakura" })
    // The canvas keeps its place and size; the panel lies over its left side.
    expect(await canvas.boundingBox()).toEqual(before)
    expect(Math.round((await sakura.boundingBox())!.x)).toBe(Math.round(before.x))
    // The canvas's toolbar moves to the room beside the panel.
    const select = page.getByRole("button", { name: "Select", exact: true })
    expect((await select.boundingBox())!.x).toBeGreaterThan((await sakura.boundingBox())!.width)
    await sakura.getByRole("button", { name: "Close Sakura" }).click()
    await expect(sakura).toHaveCount(0)
  })

  test("the right panel lies over the canvas, is as wide as its left edge is dragged, stays so, and goes when its last tab closes", async ({ page }) => {
    await newProject(page)
    const strip = page.getByRole("tablist", { name: "Inspect group" })
    const grip = page.getByRole("separator", { name: "Resize tool panels" })
    const width = async () => Math.round((await strip.boundingBox())!.width)
    const first = await width()

    const box = (await grip.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 - 100, box.y + box.height / 2, { steps: 6 })
    await page.mouse.up()
    expect(await width()).toBe(first + 100)

    // Kept when the window loads again; a double-click puts it back.
    await page.reload()
    expect(await width()).toBe(first + 100)
    await grip.dblclick()
    expect(await width()).toBe(first)

    // It lies over the canvas's right side: the canvas runs under it, and keeps its place and size
    // when every tab closes and when Tools brings one back.
    const canvas = page.getByRole("main")
    const before = (await canvas.boundingBox())!
    const panel = (await strip.boundingBox())!
    expect(Math.round(before.x + before.width)).toBe(Math.round(panel.x + panel.width))
    for (const name of ["Inspect", "Parts", "Rule checks"]) await page.getByRole("tab", { name, exact: true }).getByRole("button", { name: `Close ${name}` }).click({ force: true })
    await expect(grip).toHaveCount(0)
    expect(await canvas.boundingBox()).toEqual(before)
    await openClassicTool(page, "Rule checks")
    await expect(page.getByRole("complementary", { name: "Rule checks" })).toBeVisible()
    expect(await canvas.boundingBox()).toEqual(before)
  })

  test("a tab dragged to a group's edge splits the right panel, and dragged onto a group joins it", async ({ page }) => {
    await newProject(page)
    const tab = (name: string) => page.locator(`[role=tablist][aria-label$=" group"] [role=tab][title^="${name}"]`)
    const groups = page.locator("[role=tablist][aria-label$=\" group\"]")
    await expect(groups).toHaveCount(1)
    // Rule checks onto Inspect's bottom edge: a group of its own, under it.
    const inspect = page.getByRole("tabpanel", { name: "Inspect" })
    const box = (await inspect.boundingBox())!
    await tab("Rule checks").dragTo(inspect, { targetPosition: { x: box.width / 2, y: box.height - 20 } })
    await expect(groups).toHaveCount(2)
    await expect(page.getByRole("complementary", { name: "Rule checks" })).toBeVisible()
    await expect(page.getByRole("complementary", { name: "Inspect" })).toBeVisible()
    const top = (await page.getByRole("tabpanel", { name: "Inspect" }).boundingBox())!
    const below = (await page.getByRole("tabpanel", { name: "Rule checks" }).boundingBox())!
    expect(below.y).toBeGreaterThanOrEqual(top.y + top.height)
    // Parts onto the middle of Rule checks' group: one more tab there, in front.
    const checks = page.getByRole("tabpanel", { name: "Rule checks" })
    const cbox = (await checks.boundingBox())!
    await tab("Parts").dragTo(checks, { targetPosition: { x: cbox.width / 2, y: cbox.height / 2 } })
    await expect(page.getByRole("complementary", { name: "Parts" })).toBeVisible()
    await expect(page.getByRole("complementary", { name: "Rule checks" })).toHaveCount(0)
    await expect(groups).toHaveCount(2)
  })

  test("I and P show and hide Inspect and Parts, ⇧P is the line tool, and ? lists every key", async ({ page }) => {
    await newProject(page)
    const inspect = page.getByRole("complementary", { name: "Inspect" })
    const parts = page.getByRole("complementary", { name: "Parts" })
    // The right panel opens with the tools, Inspect in front.
    await expect(inspect).toBeVisible()
    await page.keyboard.press("i")
    await expect(inspect).toHaveCount(0)
    await page.keyboard.press("i")
    await expect(inspect).toBeVisible()
    // Parts is a tab of the same group: P brings it to the front, then hides it.
    await page.keyboard.press("p")
    await expect(parts).toBeVisible()
    await expect(inspect).toHaveCount(0)
    await page.keyboard.press("p")
    await expect(parts).toHaveCount(0)

    // ⇧P picks the schematic's line tool and leaves the panels alone.
    await page.keyboard.press("Shift+P")
    await expect(parts).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Line", exact: true })).toHaveAttribute("aria-pressed", "true")

    await page.keyboard.press("?")
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole("region", { name: "PCB" })).toContainText("Polygon⇧P")
    // Keys go to the dialog, not to the canvas behind it.
    await page.keyboard.press("p")
    await expect(parts).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)

    // And from the Settings menu.
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await page.getByRole("menu", { name: "Settings" }).getByRole("menuitem", { name: "Keyboard shortcuts" }).click()
    await expect(dialog).toBeVisible()
  })

  test("a button's tooltip stays off the menu it opened", async ({ page }) => {
    await newProject(page)
    const tools = page.getByRole("button", { name: "Tools", exact: true })
    // The pointer is still where New project was, which in the app's window is where Tools comes: off it first, as a hand would be.
    await page.mouse.move(600, 500)
    await tools.hover()
    await expect(page.getByRole("tooltip")).toBeVisible({ timeout: 1_000 })

    // Opening the menu puts the tooltip away.
    await tools.click()
    await expect(page.getByRole("menu", { name: "Tools" })).toBeVisible()
    await expect(page.getByRole("tooltip")).toBeHidden()
    await page.waitForTimeout(500)
    await expect(page.getByRole("tooltip")).toHaveCount(0)

    // Closed again, it explains itself as before.
    await page.keyboard.press("Escape")
    await expect(tools).toHaveAttribute("aria-expanded", "false")
    await page.mouse.move(600, 500)
    await tools.hover()
    await expect(page.getByRole("tooltip")).toBeVisible({ timeout: 1_000 })
  })

  test.describe("first-time tips", () => {
    test.use({ tips: true })

    test("first-time tips point at Parts, the wire tool and Sakura once, without getting in the way", async ({ page }) => {
      const tip = (name: string | RegExp) => page.getByRole("dialog", { name })
      const box = async (locator: ReturnType<Page["locator"]>) => (await locator.boundingBox())!

      // Not on the dashboard: the first project to open shows them.
      await expect(page.locator("[data-first-tip]")).toHaveCount(0)
      await newProject(page)
      const parts = tip("Place a part")
      await expect(parts).toBeVisible()
      // Parts comes to the front of the right panel (Inspect is first), with the card to its left.
      const search = page.getByRole("combobox", { name: "Search parts" })
      await expect(search).toBeVisible()
      expect((await box(parts)).x + (await box(parts)).width).toBeLessThan((await box(search)).x)

      // Nothing is blocked meanwhile: the canvas's keys still work.
      await page.keyboard.press("w")
      const wireButton = page.getByRole("button", { name: "Wire", exact: true })
      await expect(wireButton).toHaveAttribute("aria-pressed", "true")
      await page.keyboard.press("v")

      await parts.getByRole("button", { name: "Next" }).click()
      const wire = tip("Wire it up")
      await expect(wire).toBeVisible()
      expect((await box(wire)).y).toBeGreaterThan((await box(wireButton)).y + (await box(wireButton)).height)

      await wire.getByRole("button", { name: "Next" }).click()
      const sakura = tip(/^Ask Sakura/)
      await expect(sakura).toBeVisible()
      const pill = page.getByRole("button", { name: "Ask Sakura" })
      expect((await box(sakura)).y + (await box(sakura)).height).toBeLessThan((await box(pill)).y)
      await sakura.getByRole("button", { name: "Back" }).click()
      await expect(wire).toBeVisible()
      await wire.getByRole("button", { name: "Next" }).click()
      await sakura.getByRole("button", { name: "Done" }).click()
      await expect(page.locator("[data-first-tip]")).toHaveCount(0)

      // Once per app: not again when the window loads again or another project opens, but the Settings menu brings them back.
      await page.reload()
      await expect(search).toBeVisible()
      await expect(page.locator("[data-first-tip]")).toHaveCount(0)
      await newProject(page)
      await expect(page.locator("[data-first-tip]")).toHaveCount(0)
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      await page.getByRole("menu", { name: "Settings" }).getByRole("menuitem", { name: "Show tips" }).click()
      await expect(parts).toBeVisible()
      await parts.getByRole("button", { name: "Close tips" }).click()
      await expect(page.locator("[data-first-tip]")).toHaveCount(0)
    })
  })
})
