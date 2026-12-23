import { mkdir, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { _electron as electron, test as base, expect, type ElectronApplication, type Page } from "@playwright/test"

// The app as the suites launch it: a development build (`npm run test:e2e` makes one), so the
// editor's `window.__cherryblossom` hook is there, with throwaway folders for its data, its projects
// and its downloads, and any free port for its MCP server. Hermetic, as the editor's own tests are:
//
// - None of the user's coding agents: the app looks for them on the login shell's PATH and in the
//   folders their installers use, under the home folder, so it gets a bare PATH, a shell that
//   answers nothing and a home folder of its own. The AI panel then finds them all missing.
// - No network from the main process: KiCad's 3D models (`main/kicadModels.ts`) are fetched with
//   `net.fetch`, which here fails at once, as with no connection.
// - Web links go to the system browser through `shell.openExternal`, which here only notes them.
// - A download asks where to save it, with the system's dialog; here it is saved to the downloads
//   folder at once, under the name the page gave it, as if that dialog were accepted.
// - WebGL on a machine with no GPU (a Linux CI runner, a container): Chromium falls back to its
//   software renderer, SwiftShader, only when asked (`--enable-unsafe-swiftshader`), as Playwright
//   asks for its own Chromium. Without it the 3D view says it needs WebGL. A GPU, where there is
//   one, is still used.

/** Without a trailing separator: on Windows a quoted argument ending in a backslash escapes its closing quote. */
export const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
/** The binary `electron` resolves to, the way its own CLI finds it. */
export const ELECTRON = (await import("electron")).default as unknown as string
/** The editor's dashboard, at the root of the app's own origin. */
export const HOME = "app://cherryblossom/"

export interface Folders {
  root: string
  user: string
  projects: string
  downloads: string
}

export interface Download {
  /** The name the page gave the file. */
  name: string
  file: string
  state: "completed" | "cancelled" | "interrupted"
}

export interface Desktop {
  app: ElectronApplication
  /** The first window, on the dashboard. */
  page: Page
  dirs: Folders
  /** The web addresses the app handed to the system browser, in order. */
  opened(): Promise<string[]>
  /** The downloads that have finished, in order. */
  downloads(): Promise<Download[]>
  close(): Promise<void>
}

/** What the main process notes for the tests, on its `globalThis`. */
type Notes = { __e2e: { opened: string[]; downloads: Download[] } }

/**
 * The first-time tips show the first time a project opens (`AppProps.tips`), which would put a card
 * over every other test: marked as seen before any project opens, unless a test is about them.
 */
const TIPS_SEEN_KEY = "cherryblossom:editor:tips-seen"

/** The editor's settings, where the layout is kept (`workstationLayout`, the Settings menu's New layout). */
const SETTINGS_KEY = "cherryblossom:editor:settings"

/**
 * `tips`: the first-time tips, which the other tests have marked as seen. `classic`: the classic layout, as for someone who turned New layout
 * off in the Settings menu; without it, the workstation layout, the app's default.
 */
export async function launch(options: { tips?: boolean; classic?: boolean } = {}): Promise<Desktop> {
  const root = await mkdtemp(path.join(os.tmpdir(), "cb-desktop-e2e-"))
  const dirs: Folders = { root, user: path.join(root, "user"), projects: path.join(root, "Projects"), downloads: path.join(root, "Downloads") }
  const home = path.join(root, "home")
  await mkdir(home, { recursive: true })
  const env = { ...(process.env as Record<string, string>) }
  // On Windows the app reads no login shell, and the CI's runners have none of the agents: its environment is left as it is.
  if (process.platform !== "win32") Object.assign(env, { HOME: home, SHELL: "/usr/bin/false", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" })
  const app = await electron.launch({
    executablePath: ELECTRON,
    args: [APP, `--user-data=${dirs.user}`, `--projects-dir=${dirs.projects}`, `--downloads=${dirs.downloads}`, "--mcp-port=0", "--enable-unsafe-swiftshader"],
    env,
  })
  await app.evaluate(({ net, session, shell }, { downloads, sep }) => {
    const notes: Notes["__e2e"] = { opened: [], downloads: [] }
    ;(globalThis as unknown as Notes).__e2e = notes
    shell.openExternal = async (url: string) => void notes.opened.push(url)
    net.fetch = async () => {
      throw new TypeError("Failed to fetch: the e2e suite has no network.")
    }
    session.defaultSession.on("will-download", (_event, item) => {
      const name = item.getFilename()
      const file = `${downloads}${sep}${name}`
      item.setSavePath(file)
      item.once("done", (_done, state) => void notes.downloads.push({ name, file, state }))
    })
  }, { downloads: dirs.downloads, sep: path.sep })
  const page = await app.firstWindow()
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible({ timeout: 30_000 })
  // A runner's screen smaller than the window the app asks for (Windows' is 1024 × 768) shrinks the window, and one under 1,024 wide opens the
  // editor with its right panel put away (`roomForRight` in the editor's UI store). Made as wide as a laptop's and loaded again, the page opens
  // the editor every runner and every test expects.
  if ((await page.evaluate(() => window.innerWidth)) < 1024) {
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) if (window.isVisible()) window.setContentSize(1280, 720)
    })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1280)
    await page.reload()
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible({ timeout: 30_000 })
  }
  if (!options.tips) await page.evaluate((key) => localStorage.setItem(key, "1"), TIPS_SEEN_KEY)
  if (options.classic) {
    // The page reads its settings as it loads: the dashboard loads again with the classic layout's.
    await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ workstationLayout: false })), SETTINGS_KEY)
    await page.reload()
    await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible({ timeout: 30_000 })
  }
  return {
    app,
    page,
    dirs,
    opened: () => app.evaluate(() => [...(globalThis as unknown as Notes).__e2e.opened]),
    downloads: () => app.evaluate(() => [...(globalThis as unknown as Notes).__e2e.downloads]),
    async close() {
      await app.close().catch(() => {})
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    },
  }
}

/**
 * The editor's suites: a fresh app for each test, with its own folders, as the browser suite had a
 * fresh browser context for each. `page` is its first window. A test about the first-time tips asks
 * for them with `test.use({ tips: true })`, one about the classic layout for it with `test.use({ classic: true })`.
 */
export const test = base.extend<{ tips: boolean; classic: boolean; desktop: Desktop; app: ElectronApplication; dirs: Folders }>({
  tips: [false, { option: true }],
  classic: [false, { option: true }],
  desktop: async ({ tips, classic }, use) => {
    const desktop = await launch({ tips, classic })
    await use(desktop)
    await desktop.close()
  },
  app: async ({ desktop }, use) => use(desktop.app),
  page: async ({ desktop }, use) => use(desktop.page),
  dirs: async ({ desktop }, use) => use(desktop.dirs),
})

export { expect }
