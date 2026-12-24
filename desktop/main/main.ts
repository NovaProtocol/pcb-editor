import { existsSync } from "node:fs"
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { app, autoUpdater, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, Notification, protocol, safeStorage, shell, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from "electron"
import type { AgentAnswer, AgentRequest, AgentToolResult } from "../../src/ai/agents"
import { CHANNELS, type ConnectInfo } from "../shared/api"
import { Account, type SavedSession, type SessionStore } from "./account"
import { AgentManager } from "./agents/manager"
import { ChatStore } from "./chats"
import { openState } from "./db"
import { isApiRequest, proxyApi } from "./apiProxy"
import { cloudFor, type Cloud } from "./cloud"
import { kicadModels } from "./kicadModels"
import { startMcpServer, type RunningMcpServer } from "./mcpServer"
import { fileVersion, ProjectFolder, summaryOf } from "./projects"
import { saveWindows, takeWindows, type OpenWindow } from "./reopen"
import { serveRenderer } from "./serve"
import { Telemetry } from "./telemetry"
import { ToolRunner } from "./toolRunner"
import { electronUpdaterHost, Updater } from "./updater"

// The desktop app: the editor in a window, its projects as files in a folder, the user's own agents
// (Claude Code, Codex and the rest) run in its chat panel, and an MCP server an assistant of the
// user's own connects to. The pages are the editor's own build, served from
// `app://cherryblossom` (a standard, secure origin, so the editor's routes, workers and WebAssembly
// work as on the web), sandboxed, with only `window.desktop` (`preload/preload.ts`) to ask for more.

const SCHEME = "app"
const ORIGIN = `${SCHEME}://cherryblossom`
/** Links that open a project in the app: `cherryblossom://p/<id>`, given to assistants and the user. */
const LINK_SCHEME = "cherryblossom"
/** `appId` in electron-builder.config.js: on Windows, the id the installer gives the Start menu shortcut, which notifications need. */
const APP_ID = "com.trycherryblossom.desktop"
const DEFAULT_MCP_PORT = 47821
const RENDERER = path.join(__dirname, "renderer")
const PRELOAD = path.join(__dirname, "preload.cjs")

/** `--name=value` switches, for the tests: throwaway user data, projects and downloads folders, and any free port. */
const flag = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const userDataFlag = flag("user-data")
if (userDataFlag) app.setPath("userData", path.resolve(userDataFlag))
const downloadsFlag = flag("downloads")
if (downloadsFlag) app.setPath("downloads", path.resolve(downloadsFlag))
const projectsFlag = flag("projects-dir")
const portFlag = flag("mcp-port")

/**
 * The analytics project's public key and host, given to release builds by the Desktop workflow
 * (`CHERRYBLOSSOM_POSTHOG_TOKEN`, written into the build by `build.mjs`). A build without it, as
 * any build from source, sends nothing.
 */
const TELEMETRY_KEY = {
  token: process.env.CHERRYBLOSSOM_POSTHOG_TOKEN ?? "",
  host: process.env.CHERRYBLOSSOM_POSTHOG_HOST || "https://us.i.posthog.com",
}

/** The network, through Chromium's stack, so the system's proxy and certificates apply. */
const netFetch: typeof fetch = (input, init) => net.fetch(input instanceof Request ? input : String(input), init)

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
])

interface Settings {
  mcpEnabled: boolean
  mcpPort: number
  projectsDir: string
  /** Help > Share Usage Data. */
  telemetry: boolean
}

const settingsFile = () => path.join(app.getPath("userData"), "settings.json")
const portFile = () => path.join(app.getPath("userData"), "mcp.json")

async function readSettings(): Promise<Settings> {
  const defaults: Settings = { mcpEnabled: true, mcpPort: DEFAULT_MCP_PORT, projectsDir: path.join(app.getPath("documents"), "Cherry Blossom"), telemetry: true }
  try {
    const saved = JSON.parse(await readFile(settingsFile(), "utf8")) as Partial<Settings>
    return {
      mcpEnabled: typeof saved.mcpEnabled === "boolean" ? saved.mcpEnabled : defaults.mcpEnabled,
      mcpPort: Number.isInteger(saved.mcpPort) ? (saved.mcpPort as number) : defaults.mcpPort,
      projectsDir: typeof saved.projectsDir === "string" && saved.projectsDir ? saved.projectsDir : defaults.projectsDir,
      telemetry: typeof saved.telemetry === "boolean" ? saved.telemetry : defaults.telemetry,
    }
  } catch {
    return defaults
  }
}

async function saveSettings() {
  await mkdir(app.getPath("userData"), { recursive: true })
  await writeFile(settingsFile(), JSON.stringify(settings, null, 2))
}

let settings: Settings
let projects: ProjectFolder
/** The app's own state on this computer (`db.ts`): the chats with the user's agents, and their sessions and folders. */
let state: DatabaseSync
let chats: ChatStore
let tools: ToolRunner
let agents: AgentManager
let cloud: Cloud
let account: Account
let telemetry: Telemetry
let updater: Updater
let mcp: RunningMcpServer | null = null
let mcpError: string | null = null
let connectWindow: BrowserWindow | null = null
/** A link that opened the app before it was ready for it. */
let pendingLink: string | null = process.argv.find((a) => a.startsWith(`${LINK_SCHEME}://`)) ?? null

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on("second-instance", (_event, argv) => {
    const link = argv.find((a) => a.startsWith(`${LINK_SCHEME}://`))
    if (link) openLink(link)
    else focusOrOpen()
  })
  app.on("open-url", (event, url) => {
    event.preventDefault()
    if (app.isReady()) openLink(url)
    else pendingLink = url
  })
  void app.whenReady().then(start)
}

async function start() {
  settings = await readSettings()
  if (projectsFlag) settings.projectsDir = path.resolve(projectsFlag)
  if (portFlag !== undefined) settings.mcpPort = Number(portFlag)
  // Only the installed app answers the links: registering a development build, or one under test, would take them from it.
  if (app.isPackaged && !userDataFlag) app.setAsDefaultProtocolClient(LINK_SCHEME)

  // Another server than production only in a development build: an installed app signs in to production alone.
  cloud = cloudFor(app.isPackaged ? undefined : process.env.CHERRYBLOSSOM_SERVER)
  telemetry = new Telemetry({
    key: TELEMETRY_KEY,
    file: path.join(app.getPath("userData"), "telemetry.json"),
    enabled: settings.telemetry,
    forbidden: doNotTrack(),
    fetch: netFetch,
    appVersion: app.getVersion(),
    platform: process.platform,
    osVersion: os.release(),
    arch: process.arch,
  })
  await telemetry.load()
  if (process.platform === "win32") app.setAppUserModelId(APP_ID)
  updater = new Updater(electronUpdaterHost({ app, autoUpdater, BrowserWindow, dialog, Notification, shell }, (event, properties) => telemetry.capture(event, properties), rememberWindows))
  // The menu's item changes with what the updater is doing, not with each percent of a download; the pages are told of each.
  let updateShown = updater.current.kind
  updater.onChanged(() => {
    broadcast(CHANNELS.updatesChanged, updater.status())
    if (updater.current.kind === updateShown) return
    updateShown = updater.current.kind
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu()))
  })
  account = new Account({ cloud, open: (url) => void shell.openExternal(url), fetch: netFetch, store: sessionStore(path.join(app.getPath("userData"), "account.bin")) })
  await account.load()
  telemetry.identify(account.state().user?.id ?? null)
  account.onChanged((state) => {
    telemetry.identify(state.user?.id ?? null)
    broadcast(CHANNELS.accountChanged, state)
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu()))
  })

  protocol.handle(SCHEME, (request) => (isApiRequest(new URL(request.url)) ? proxyApi(request, cloud.origin, netFetch) : serveRenderer(request, RENDERER)))
  projects = await ProjectFolder.open(settings.projectsDir, {
    indexFile: path.join(app.getPath("userData"), "projects-index.json"),
    trash: (file) => shell.trashItem(file),
    listChanged: () => broadcast(CHANNELS.listChanged),
    projectChanged: (id) => broadcast(CHANNELS.changed, id),
  })
  projects.watch()
  state = openState(path.join(app.getPath("userData"), "state.sqlite"))
  chats = new ChatStore(state, { changed: (project) => broadcast(CHANNELS.chatsChanged, project) })
  tools = new ToolRunner(`${ORIGIN}/tools.html`, PRELOAD)
  // The app's hidden folder in the home folder, for what the user may want to reach outside it (the chats' folders the user's agents work in); inside the throwaway user data for the tests.
  const agentFolder = path.join(userDataFlag ? app.getPath("userData") : app.getPath("home"), ".cherryblossom", "chats")
  agents = new AgentManager({ userData: app.getPath("userData"), db: state, folder: agentFolder, trash: (file) => shell.trashItem(file), appVersion: app.getVersion(), stdioScript: agentStdioScript(), electron: process.execPath })
  agents.onChanged((list) => broadcast(CHANNELS.agentsChanged, list))
  handleIpc()
  guardNavigation()
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu()))
  // After a restart to update, the pages that were open; the dashboard otherwise.
  const [window = openWindow()] = takeWindows(reopenFile()).map((w) => openWindow(w.path, w))
  if (pendingLink) {
    const link = pendingLink
    pendingLink = null
    window.webContents.once("did-finish-load", () => openLink(link))
  }
  if (settings.mcpEnabled) await startMcp()
  telemetry.capture("desktop_app_opened", {
    first_run: telemetry.isFirstRun,
    signed_in: !!account.state().user,
    mcp_enabled: settings.mcpEnabled,
    packaged: app.isPackaged,
  })
  // Installed builds only (`main/updater.ts`).
  void updater.start()

  app.on("activate", () => focusOrOpen())
  app.on("browser-window-focus", () => void projects.rescan())
}

app.on("window-all-closed", () => {
  // On macOS the app stays, as apps do there, and its MCP server with it.
  if (process.platform !== "darwin") app.quit()
})

// The last events are sent before the app goes, for two seconds at most.
let flushedForQuit = false
app.on("before-quit", (event) => {
  if (flushedForQuit || !telemetry?.pending) return
  event.preventDefault()
  flushedForQuit = true
  void Promise.race([telemetry.flush(), new Promise((resolve) => setTimeout(resolve, 2000))]).finally(() => app.quit())
})

app.on("will-quit", () => {
  projects?.close()
  tools?.close()
  agents?.close()
  state?.close()
  telemetry?.close()
  account?.cancelSignIn()
  void mcp?.close()
})

/** `DO_NOT_TRACK=1` (consoledonottrack.com): no usage data, whatever the setting says. */
function doNotTrack(): boolean {
  const value = process.env.DO_NOT_TRACK?.trim().toLowerCase()
  return !!value && value !== "0" && value !== "false"
}

/**
 * Where the session is kept between launches: encrypted by the system's keychain (Keychain,
 * DPAPI, libsecret). Where there is none to encrypt with, it is kept only until the app quits, as
 * it is under test (`--user-data`), where the keychain would ask the person at the computer.
 * The keychain is asked only when there is a session to read or to keep: on macOS, a build that
 * isn't signed is asked for each time.
 */
function sessionStore(file: string): SessionStore {
  let memory: SavedSession | null = null
  const encrypted = () =>
    !userDataFlag && safeStorage.isEncryptionAvailable() && !(process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")
  return {
    async read() {
      if (memory || userDataFlag || !existsSync(file)) return memory
      try {
        return encrypted() ? (JSON.parse(safeStorage.decryptString(await readFile(file))) as SavedSession) : null
      } catch {
        return null
      }
    },
    async write(session) {
      memory = session
      if (!session) return rm(file, { force: true })
      if (!encrypted()) return
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, safeStorage.encryptString(JSON.stringify(session)), { mode: 0o600 })
    },
  }
}

/** Tell every page of the app. */
function broadcast(channel: string, ...args: unknown[]) {
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(channel, ...args)
}

const editorWindows = () => BrowserWindow.getAllWindows().filter((w) => w !== connectWindow && !w.isDestroyed() && w.isVisible())

const reopenFile = () => path.join(app.getPath("userData"), "reopen.json")

/** For a restart to update: the editor's windows as they are now, their pages and places, and a function that has the next start open them again. */
function rememberWindows(): () => void {
  const windows = BrowserWindow.getAllWindows()
    .filter((w) => w !== connectWindow && !w.isDestroyed() && (w.isVisible() || w.isMinimized()) && w.webContents.getURL().startsWith(`${ORIGIN}/`))
    .map((w): OpenWindow => ({
      path: w.webContents.getURL().slice(ORIGIN.length),
      bounds: w.getNormalBounds(),
      state: w.isFullScreen() ? "fullscreen" : w.isMaximized() ? "maximized" : "normal",
    }))
  return () => saveWindows(reopenFile(), windows)
}

function openWindow(pagePath = "/", placed?: Pick<OpenWindow, "bounds" | "state">): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    ...placed?.bounds,
    minWidth: 800,
    minHeight: 560,
    title: "Cherry Blossom",
    backgroundColor: "#faf7f0",
    show: false,
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  window.once("ready-to-show", () => {
    window.show()
    if (placed?.state === "maximized") window.maximize()
    if (placed?.state === "fullscreen") window.setFullScreen(true)
  })
  askBeforeLosingEdits(window)
  void window.loadURL(`${ORIGIN}${pagePath}`)
  return window
}

/** Set when the app is asked to quit, so a window that waited for its last edits quits again rather than only closing. */
let quitting = false
app.on("before-quit", () => {
  quitting = true
})

/** How often, and how long apart, a closing window whose page is still sending edits tries again before it asks. */
const CLOSE_RETRIES = 6
const CLOSE_RETRY_MS = 500

/**
 * A page with edits still on their way asks to stay (the editor's `beforeunload`), and Electron would then cancel the
 * close, the quit or the page change without a word. Edits usually land in a moment (the folder's at once, the account's
 * over the network), so a closing window tries again for a few seconds first, and asks the user only if they still
 * haven't: offline, say, with edits to the account's projects.
 */
function askBeforeLosingEdits(window: BrowserWindow) {
  let closingAt = 0
  let retries = 0
  // One try at a time: a second quit or close while one waits (Quit pressed twice, a restart to update asking again)
  // would start a second round of tries, and a second dialog after the user has answered the first.
  let retry: ReturnType<typeof setTimeout> | null = null
  window.on("close", () => {
    closingAt = Date.now()
  })
  window.webContents.on("will-prevent-unload", (event) => {
    const closing = Date.now() - closingAt < 2_000
    closingAt = 0
    if (closing && retry) return
    if (closing && retries < CLOSE_RETRIES) {
      retries++
      retry = setTimeout(() => {
        retry = null
        if (window.isDestroyed()) return
        if (quitting) app.quit()
        else window.close()
      }, CLOSE_RETRY_MS)
      return
    }
    if (retry) clearTimeout(retry)
    retry = null
    retries = 0
    const choice = dialog.showMessageBoxSync(window, {
      type: "warning",
      buttons: ["Stay", "Leave"],
      defaultId: 0,
      cancelId: 0,
      message: "Your latest edits aren't saved yet",
      detail: "Cherry Blossom can't send them right now. Stay, and they're sent when the connection is back; leave, and they may be lost.",
    })
    // Leaving ignores the page's ask; staying keeps the app open too, and calls off a restart to update.
    if (choice === 1) event.preventDefault()
    else {
      quitting = false
      updater?.quitCancelled()
    }
  })
}

function focusOrOpen(): BrowserWindow {
  const window = BrowserWindow.getFocusedWindow() ?? editorWindows()[0]
  if (!window || window === connectWindow) return openWindow()
  if (window.isMinimized()) window.restore()
  window.focus()
  return window
}

/** Show a page of the app (`/p/<id>`) in the window in front, keeping what is open in it. */
function showPage(pagePath: string) {
  const window = focusOrOpen()
  if (window.webContents.isLoading()) window.webContents.once("did-finish-load", () => window.webContents.send(CHANNELS.navigate, pagePath))
  else window.webContents.send(CHANNELS.navigate, pagePath)
}

/**
 * `cherryblossom://p/<id>`: open that project. `cherryblossom://cloud/p/<id>`: open that project of the account.
 * Anything else just brings the app forward.
 */
function openLink(link: string) {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return focusOrOpen()
  }
  const path = url.pathname.replace(/^\/+/, "")
  if (url.host === "p" && /^[\w-]+$/.test(path)) showPage(`/p/${path}`)
  else if (url.host === "cloud" && /^p\/[\w-]+$/.test(path)) showPage(`/cloud/${path}`)
  else focusOrOpen()
}

/** The pages never leave the app: a link to the web opens in the browser, and no page opens a window of its own. */
function guardNavigation() {
  const external = (url: string) => {
    if (/^https?:\/\//i.test(url) || url.startsWith("mailto:")) void shell.openExternal(url)
  }
  app.on("web-contents-created", (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      external(url)
      return { action: "deny" }
    })
    contents.on("will-navigate", (event, url) => {
      if (url.startsWith(`${ORIGIN}/`)) return
      event.preventDefault()
      external(url)
    })
    contents.on("will-attach-webview", (event) => event.preventDefault())
  })
}

/** Only the app's own pages may ask the main process for anything. */
const fromApp = (event: IpcMainInvokeEvent | IpcMainEvent) => !!event.senderFrame?.url.startsWith(`${ORIGIN}/`)

function handleIpc() {
  const handle = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: never[]) => unknown) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!fromApp(event)) throw new Error("Not allowed.")
      return listener(event, ...(args as never[]))
    })
  const on = (channel: string, listener: (event: IpcMainEvent, ...args: never[]) => void) =>
    ipcMain.on(channel, (event, ...args) => {
      if (fromApp(event)) listener(event, ...(args as never[]))
    })
  handle(CHANNELS.list, () => projects.list())
  handle(CHANNELS.load, (_e, id: string) => projects.load(id))
  handle(CHANNELS.create, (_e, record, dates) => projects.create(record, dates))
  handle(CHANNELS.push, (_e, id: string, batch) => projects.push(id, batch))
  handle(CHANNELS.replace, (_e, id: string, baseRevision: number, record) => projects.replace(id, baseRevision, record))
  handle(CHANNELS.remove, (_e, id: string) => projects.remove(id))
  handle(CHANNELS.since, (_e, id: string, after: number) => projects.since(id, after))
  handle(CHANNELS.chatsList, (_e, project: string) => chats.list(String(project)))
  handle(CHANNELS.chatsLoad, (_e, project: string, chat: string) => chats.load(String(project), String(chat)))
  handle(CHANNELS.chatsSave, (_e, project: string, chat) => chats.save(String(project), chat))
  handle(CHANNELS.chatsRemove, (_e, project: string, chat: string) => chats.remove(String(project), String(chat)))
  handle(CHANNELS.saveExport, (_e, name: string, bytes: Uint8Array) => saveExport(name, bytes))
  // Through Chromium's network stack, so the system's proxy and certificates apply.
  const kicadModel = kicadModels({ cacheDir: path.join(app.getPath("userData"), "models", "kicad"), fetch: (url, init) => net.fetch(url, init) })
  handle(CHANNELS.kicadModel, (_e, id: string) => kicadModel(id))
  handle(CHANNELS.connectInfo, () => connectInfo())
  handle(CHANNELS.connectEnable, async (_e, enabled: boolean) => {
    settings.mcpEnabled = enabled
    await saveSettings()
    if (enabled) await startMcp()
    else await stopMcp()
    return connectInfo()
  })
  handle(CHANNELS.connectClaudeDesktop, () => addToClaudeDesktop())
  handleAgents(handle, on)
  handle(CHANNELS.accountState, () => account.state())
  handle(CHANNELS.accountSignIn, () => signIn())
  handle(CHANNELS.accountSignOut, () => signOut())
  handle(CHANNELS.accountToken, (_event, force: unknown) => account.accessToken(force === true))
  handle(CHANNELS.telemetryInfo, () => telemetry.info())
  handle(CHANNELS.updatesStatus, () => updater.status())
  on(CHANNELS.updatesCheck, () => void updater.check("settings"))
  on(CHANNELS.updatesAct, (_e, action: unknown) => {
    if (action === "restart" || action === "download") updater.act(action)
  })
  on(CHANNELS.copy, (_e, text: string) => clipboard.writeText(String(text)))
  on(CHANNELS.openExternal, (_e, url: string) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url)
  })
}

// ---------- The Cherry Blossom account, and usage data ----------

/** Sign in in the browser, then bring the app back to the front, where Sakura is ready. */
async function signIn() {
  telemetry.capture("desktop_sign_in_started")
  const outcome = await account.signIn()
  if (outcome === "signed_in") {
    telemetry.capture("desktop_signed_in")
    focusOrOpen()
  } else {
    telemetry.capture("desktop_sign_in_ended", { outcome })
  }
  return outcome
}

async function signOut() {
  telemetry.capture("desktop_signed_out")
  await account.signOut()
}

/** One of the hosted app's pages, in the browser: the account, its plan and billing live there. */
const openSite = (pagePath: string) => void shell.openExternal(`${cloud.origin}${pagePath}`)

async function setTelemetry(enabled: boolean) {
  // Said before it stops, so the choice is counted; nothing is sent after it.
  if (!enabled) telemetry.capture("desktop_usage_data_turned_off")
  await telemetry.flush()
  settings.telemetry = enabled
  telemetry.setEnabled(enabled)
  await saveSettings()
  broadcast(CHANNELS.telemetryChanged, telemetry.info())
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu()))
}

/** The account's items, in the app menu on macOS and the File menu elsewhere. */
function accountMenu(): MenuItemConstructorOptions[] {
  const { user, signingIn } = account.state()
  if (!user) return [{ label: signingIn ? "Finish Signing In in Your Browser…" : "Sign In to Cherry Blossom…", click: () => void signIn() }]
  return [
    { label: `Signed In as ${user.email}`, enabled: false },
    { label: "Manage Account…", click: () => openSite("/account") },
    { label: "Plans and Billing…", click: () => openSite("/account/billing") },
    { label: "Sign Out", click: () => void signOut() },
  ]
}

// ---------- The user's own agents ----------

type Handle = (channel: string, listener: (event: IpcMainInvokeEvent, ...args: never[]) => unknown) => void
type On = (channel: string, listener: (event: IpcMainEvent, ...args: never[]) => void) => void

/** Turns the user stopped, until they end: told apart from a failure in usage data. */
const stopped = new Set<string>()

/** The tool calls agents made that a window hasn't answered yet, by call id. */
const agentCalls = new Map<number, (result: AgentToolResult) => void>()
let nextAgentCall = 0

/** The agents' questions to the user that a window hasn't answered yet, by question id. */
const agentAsks = new Map<number, (answer: AgentAnswer) => void>()
let nextAgentAsk = 0
const ANSWERS = new Set<unknown>(["allow", "always", "deny"])

/** Requests to agents run in the main process; their tool calls run in the window that asked, on its open project. */
function handleAgents(handle: Handle, on: On) {
  handle(CHANNELS.agentsList, () => agents.list())
  handle(CHANNELS.agentsRefresh, () => agents.list(true))
  handle(CHANNELS.agentRun, (event, turn: string, request: unknown) => {
    const sender = event.sender
    // One window's turn ids are its own.
    const key = `${sender.id}:${String(turn)}`
    // The page that asked is gone (the window closed, or it reloaded): nobody is left to answer the agent's calls.
    const gone = () => agents.stop(key)
    sender.once("destroyed", gone)
    sender.on("did-navigate", gone)
    const send = (channel: string, ...args: unknown[]) => {
      if (!sender.isDestroyed()) sender.send(channel, ...args)
    }
    // What the turn was, for usage data: which agent and model, how long, how many tool calls, how it ended. Never what was said.
    const started = Date.now()
    const asked = (request && typeof request === "object" ? request : {}) as Partial<AgentRequest>
    const usage = { tool_calls: 0, tool_errors: 0, failed: false }
    stopped.delete(key)
    return agents
      .run(key, request, {
        emit: (agentEvent) => {
          if (agentEvent.type === "error") usage.failed = true
          send(CHANNELS.agentEvent, turn, agentEvent)
        },
        callTool: (name, args, signal) =>
          new Promise<AgentToolResult>((resolve) => {
            usage.tool_calls++
            if (sender.isDestroyed()) return resolve({ content: [{ type: "text", text: "The window closed." }], isError: true })
            // A call the agent made as it was being stopped: an abort listener added now would never fire.
            if (signal.aborted) return resolve({ content: [{ type: "text", text: "Stopped." }], isError: true })
            const id = ++nextAgentCall
            const done = (result: AgentToolResult) => {
              if (result.isError) usage.tool_errors++
              agentCalls.delete(id)
              signal.removeEventListener("abort", cancel)
              resolve(result)
            }
            const cancel = () => {
              send(CHANNELS.agentToolCancel, turn, id)
              done({ content: [{ type: "text", text: "Stopped." }], isError: true })
            }
            agentCalls.set(id, done)
            signal.addEventListener("abort", cancel, { once: true })
            send(CHANNELS.agentToolCall, turn, id, name, args)
          }),
        ask: (ask, signal) =>
          new Promise<AgentAnswer>((resolve) => {
            if (sender.isDestroyed() || signal.aborted) return resolve("deny")
            const id = ++nextAgentAsk
            const done = (answer: AgentAnswer) => {
              agentAsks.delete(id)
              signal.removeEventListener("abort", cancel)
              resolve(answer)
            }
            const cancel = () => {
              send(CHANNELS.agentAskCancel, turn, id)
              done("deny")
            }
            agentAsks.set(id, done)
            signal.addEventListener("abort", cancel, { once: true })
            send(CHANNELS.agentAsk, turn, id, { title: String(ask.title), ...(ask.detail && { detail: String(ask.detail) }), ...(ask.always && { always: true }) })
          }),
      })
      .finally(() => {
        sender.off("destroyed", gone)
        sender.off("did-navigate", gone)
        const outcome = stopped.has(key) ? "stopped" : usage.failed ? "error" : "done"
        stopped.delete(key)
        const agent = typeof asked.agent === "string" ? asked.agent : null
        const model = typeof asked.model === "string" ? asked.model : null
        // A model the agent lists goes by its id; one the user typed is only "custom": what is typed is never sent.
        void agents.list().then(
          (list) => list.find((a) => a.id === agent)?.models.some((m) => m.id === model) ?? false,
          () => false,
        ).then((listed) =>
          telemetry.capture("desktop_agent_turn", {
            agent,
            model: model === null ? null : listed ? model : "custom",
            effort: typeof asked.effort === "string" ? asked.effort : null,
            fast: typeof asked.fast === "boolean" ? asked.fast : null,
            outcome,
            duration_ms: Date.now() - started,
            tool_calls: usage.tool_calls,
            tool_errors: usage.tool_errors,
          }),
        )
      })
  })
  on(CHANNELS.agentToolResult, (_e, id: number, result: AgentToolResult) => {
    const ok = result && Array.isArray(result.content)
    agentCalls.get(id)?.(ok ? { content: result.content, isError: !!result.isError } : { content: [{ type: "text", text: "The tool gave no answer." }], isError: true })
  })
  on(CHANNELS.agentAskAnswer, (_e, id: number, answer: unknown) => agentAsks.get(id)?.(ANSWERS.has(answer) ? (answer as AgentAnswer) : "deny"))
  on(CHANNELS.agentStop, (event, turn: string) => {
    const key = `${event.sender.id}:${String(turn)}`
    stopped.add(key)
    agents.stop(key)
  })
  handle(CHANNELS.agentFolder, (_e, chat: string) => agents.folderOf(String(chat)))
  on(CHANNELS.agentForget, (_e, chat: string, folder: unknown) => agents.forget(String(chat), { folder: folder === true }))
  handle(CHANNELS.agentProjectFolders, (_e, project: string) => agents.projectFolders(String(project)))
  // A project deleted, in either place: its chats with the agents go with it.
  on(CHANNELS.agentForgetProject, (_e, project: string, folders: unknown) => {
    agents.forgetProject(String(project), { folders: folders === true })
    chats.removeProject(String(project))
  })
  // A project moved to the account: its chats with the agents follow it.
  handle(CHANNELS.agentMoveProject, (_e, from: string, to: string) => {
    chats.moveProject(String(from), String(to))
    agents.moveProject(String(from), String(to))
  })
}

/** The agents' stdio bridge, for an agent that only starts local MCP commands. */
const agentStdioScript = () => (app.isPackaged ? path.join(process.resourcesPath, "app.asar.unpacked", "out", "agent-mcp-stdio.cjs") : path.join(__dirname, "agent-mcp-stdio.cjs"))

/** An export an assistant made, written to Downloads under a name no file there has yet. */
async function saveExport(name: string, bytes: Uint8Array): Promise<string> {
  const dir = app.getPath("downloads")
  await mkdir(dir, { recursive: true })
  const safe = path.basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_") || "export"
  const dot = safe.indexOf(".") > 0 ? safe.indexOf(".") : safe.length
  for (let i = 0; ; i++) {
    const file = path.join(dir, i ? `${safe.slice(0, dot)} (${i})${safe.slice(dot)}` : safe)
    try {
      await writeFile(file, bytes, { flag: "wx" })
      return file
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
  }
}

// ---------- The MCP server ----------

async function startMcp() {
  if (mcp) return
  try {
    mcp = await startMcpServer({ port: settings.mcpPort, version: app.getVersion(), call: (name, args, signal) => mcpCall(name, args, signal) })
    mcpError = null
    await writeFile(portFile(), JSON.stringify({ url: mcp.url }))
  } catch (error) {
    mcp = null
    mcpError = error instanceof Error ? error.message : String(error)
  }
}

/** A call from an assistant the user connected, counted by tool and outcome (never its arguments) for usage data. */
async function mcpCall(name: string, args: Record<string, unknown>, signal: AbortSignal) {
  const started = Date.now()
  let outcome = "error"
  try {
    const result = await tools.call(name, args, signal)
    outcome = result.isError ? "error" : "ok"
    return result
  } finally {
    telemetry.capture("desktop_mcp_tool_call", { tool: name.slice(0, 64), outcome: signal.aborted ? "cancelled" : outcome, duration_ms: Date.now() - started })
  }
}

async function stopMcp() {
  const running = mcp
  mcp = null
  mcpError = null
  await running?.close()
  await writeFile(portFile(), JSON.stringify({ url: null })).catch(() => {})
}

/** The stdio bridge's script: outside the archive when installed, so a plain Node can read it. */
const stdioScript = () => (app.isPackaged ? path.join(process.resourcesPath, "app.asar.unpacked", "out", "mcp-stdio.cjs") : path.join(__dirname, "mcp-stdio.cjs"))

function stdioCommand(): ConnectInfo["stdio"] {
  const args = [stdioScript(), "--port-file", portFile()]
  if (app.isPackaged) args.push("--launch", app.getPath("exe"))
  return { command: process.execPath, args, env: { ELECTRON_RUN_AS_NODE: "1" } }
}

function claudeDesktopConfigFile(): string {
  const home = os.homedir()
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
  return path.join(home, ".config", "Claude", "claude_desktop_config.json")
}

function connectInfo(): ConnectInfo {
  const config = claudeDesktopConfigFile()
  return {
    enabled: settings.mcpEnabled,
    url: mcp?.url ?? null,
    error: mcpError,
    stdio: stdioCommand(),
    claudeDesktopConfig: existsSync(path.dirname(config)) ? config : null,
    projectsFolder: projects.dir,
  }
}

/** Add the stdio bridge to Claude Desktop's settings, keeping everything else in them. */
async function addToClaudeDesktop(): Promise<string> {
  const file = claudeDesktopConfigFile()
  if (!existsSync(path.dirname(file))) return "Claude Desktop isn't installed on this computer."
  let config: Record<string, unknown> = {}
  try {
    config = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "Claude Desktop's settings couldn't be read, so they were left as they are. Add the server by hand."
  }
  const servers = config.mcpServers && typeof config.mcpServers === "object" ? (config.mcpServers as Record<string, unknown>) : {}
  config.mcpServers = { ...servers, "cherry-blossom": stdioCommand() }
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`)
  return "Added. Quit and reopen Claude Desktop to connect."
}

function openConnectWindow() {
  if (connectWindow && !connectWindow.isDestroyed()) return connectWindow.focus()
  connectWindow = new BrowserWindow({
    width: 680,
    height: 760,
    title: "Connect your AI",
    backgroundColor: "#faf7f0",
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  connectWindow.on("closed", () => (connectWindow = null))
  void connectWindow.loadURL(`${ORIGIN}/connect.html`)
}

// ---------- Files and the menu ----------

/** File > Open: a project file (the Export dialog's, or the web editor's download) copied into the projects folder and opened. */
async function openProjectFile() {
  const window = BrowserWindow.getFocusedWindow()
  const options = { title: "Open a project file", properties: ["openFile" as const], filters: [{ name: "Cherry Blossom project", extensions: ["json"] }] }
  const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  const file = picked.filePaths[0]
  if (picked.canceled || !file) return
  let content: string
  try {
    if ((await stat(file)).size > 200 * 1024 * 1024) throw new Error("too large")
    content = await readFile(file, "utf8")
  } catch {
    return void dialog.showErrorBox("Couldn't open the file", `${file} couldn't be read.`)
  }
  const summary = summaryOf(content, path.basename(file, path.extname(file)))
  if (!summary) return void dialog.showErrorBox("Not a project file", `${path.basename(file)} isn't a Cherry Blossom project file.`)
  const { id } = await projects.create({ ...summary, content, formatVersion: fileVersion(JSON.parse(content)) })
  showPage(`/p/${id}`)
}

async function chooseProjectsFolder() {
  const picked = await dialog.showOpenDialog({ title: "Choose the projects folder", defaultPath: settings.projectsDir, properties: ["openDirectory", "createDirectory"] })
  const dir = picked.filePaths[0]
  if (picked.canceled || !dir || dir === settings.projectsDir) return
  settings.projectsDir = dir
  await saveSettings()
  app.relaunch()
  app.exit(0)
}

function menu(): MenuItemConstructorOptions[] {
  const mac = process.platform === "darwin"
  const connect: MenuItemConstructorOptions = { label: "Connect Your AI…", click: () => openConnectWindow() }
  const usageData: MenuItemConstructorOptions = {
    label: "Share Usage Data",
    type: "checkbox",
    checked: telemetry.active,
    enabled: telemetry.available,
    click: (item) => void setTelemetry(item.checked),
  }
  return [
    ...(mac
      ? [
          {
            role: "appMenu" as const,
            submenu: [
              { role: "about" as const },
              updater.menuItem(),
              { type: "separator" as const },
              ...accountMenu(),
              { type: "separator" as const },
              connect,
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        { label: "New Window", accelerator: "CmdOrCtrl+Shift+N", click: () => openWindow() },
        { label: "Open Project File…", accelerator: "CmdOrCtrl+O", click: () => void openProjectFile() },
        { type: "separator" },
        { label: "Show Projects Folder", click: () => void shell.openPath(projects.dir) },
        { label: "Change Projects Folder…", click: () => void chooseProjectsFolder() },
        { type: "separator" },
        ...(mac ? [] : [...accountMenu(), { type: "separator" as const }]),
        mac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        connect,
        { type: "separator" },
        { label: "Cherry Blossom on GitHub", click: () => void shell.openExternal("https://github.com/cherryblossomhq/pcb-editor") },
        { label: "Report an Issue", click: () => void shell.openExternal("https://github.com/cherryblossomhq/pcb-editor/issues/new") },
        { type: "separator" },
        usageData,
        { label: "About Usage Data", click: () => openSite("/privacy") },
        ...(mac ? [] : [{ type: "separator" as const }, updater.menuItem()]),
      ],
    },
  ]
}
