import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { cannotInstallOnMac, downloadUrl, errorCode, signedWithCertificate, updateMode, Updater, type MessageBox, type UpdateCheck, type UpdateMode, type UpdaterHost } from "../main/updater"

const HOUR = 60 * 60 * 1000

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

/** A deferred promise, to settle a download when the test says. */
function later<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface FakeOptions {
  mode?: UpdateMode
  platform?: NodeJS.Platform
  /** Each check's answer, in turn; the last repeats. An Error is thrown. */
  checks?: (UpdateCheck | null | Error)[]
  /** The button each message box picks: by message, else 1 ("Later") or 0 for one-button boxes. */
  answer?: (box: MessageBox) => number
  /** The install can't start as the app quits (an AppImage in a folder that can't be written). */
  installFails?: boolean
}

/** The app around the updater: what it showed, opened, sent and quit. */
function fakeHost(options: FakeOptions = {}) {
  const checks = [...(options.checks ?? [null])]
  const seen = {
    boxes: [] as MessageBox[],
    notes: [] as { title: string; body: string; onClick(): void }[],
    opened: [] as string[],
    events: [] as { event: string; properties: Record<string, unknown> }[],
    checks: [] as boolean[],
    /** The last check's download progress, to move by hand. */
    progress: undefined as ((percent: number) => void) | undefined,
    quits: 0,
    installs: 0,
    /** Windows noted at a restart, and kept for the next start as the app went. */
    remembered: 0,
    kept: 0,
    relaunches: 0,
  }
  let willQuit: (() => void) | null = null
  const host: UpdaterHost = {
    platform: options.platform ?? "win32",
    version: "1.0.0",
    downloadUrl: "https://example.test/download",
    mode: async () => options.mode ?? { kind: "install" },
    engine: async () => ({
      async check(download, progress) {
        seen.checks.push(download)
        seen.progress = progress
        const next = checks.length > 1 ? checks.shift()! : checks[0]
        if (next instanceof Error) throw next
        return next
      },
      installAndRelaunch() {
        seen.installs++
        return !options.installFails
      },
    }),
    ask: async (box) => {
      seen.boxes.push(box)
      return options.answer ? options.answer(box) : box.buttons.length > 1 ? 1 : 0
    },
    notify: (note) => void seen.notes.push(note),
    open: (url) => void seen.opened.push(url),
    quit: () => void seen.quits++,
    rememberWindows() {
      seen.remembered++
      return () => void seen.kept++
    },
    relaunch: () => void seen.relaunches++,
    onWillQuit: (listener) => void (willQuit = listener),
    capture: (event, properties = {}) => void seen.events.push({ event, properties }),
  }
  /** The app quitting: every window closed. */
  const quitNow = () => willQuit?.()
  return { host, seen, quitNow }
}

/** A download that failed, before the updater waits on it. */
function failed(error: Error): Promise<void> {
  const download = Promise.reject(error)
  download.catch(() => {})
  return download
}

const found = (version: string, downloaded: Promise<void> | null = Promise.resolve()): UpdateCheck => ({ version, downloaded })
const events = (seen: ReturnType<typeof fakeHost>["seen"]) => seen.events.map((e) => e.event)

// ---------- Which platforms update how ----------

test("only installed builds update: in place on Windows and in an AppImage, by download on a Mac signed ad hoc and outside an AppImage", () => {
  const packaged = { isPackaged: true, env: {} }
  expect(updateMode({ ...packaged, platform: "win32", isPackaged: false })).toEqual({ kind: "off", reason: "development" })
  expect(updateMode({ ...packaged, platform: "win32" })).toEqual({ kind: "install" })
  expect(updateMode({ ...packaged, platform: "linux", env: { APPIMAGE: "/home/ada/Cherry-Blossom-linux-x86_64.AppImage" } })).toEqual({ kind: "install" })
  expect(updateMode({ ...packaged, platform: "linux" })).toEqual({ kind: "download" })
  expect(updateMode({ ...packaged, platform: "darwin" })).toEqual({ kind: "download" })
  expect(updateMode({ ...packaged, platform: "darwin", macSigned: true })).toEqual({ kind: "install" })
  expect(updateMode({ ...packaged, platform: "freebsd" })).toEqual({ kind: "off", reason: "unsupported" })
  // The opt-out, read as DO_NOT_TRACK is.
  for (const value of ["1", "true", "yes"]) expect(updateMode({ ...packaged, platform: "win32", env: { CHERRYBLOSSOM_DISABLE_UPDATES: value } })).toEqual({ kind: "off", reason: "disabled" })
  for (const value of ["", "0", "false"]) expect(updateMode({ ...packaged, platform: "win32", env: { CHERRYBLOSSOM_DISABLE_UPDATES: value } })).toEqual({ kind: "install" })
})

test("a Mac updates in place only when signed with a certificate: codesign's word on ad hoc, Developer ID and self-signed signatures", () => {
  const adHoc = ["Executable=/Applications/Cherry Blossom.app/Contents/MacOS/Cherry Blossom", "Identifier=com.trycherryblossom.desktop", "Format=app bundle with Mach-O thin (arm64)", "CodeDirectory v=20400 size=511 flags=0x2(adhoc) hashes=5+7 location=embedded", "Signature=adhoc", "Info.plist entries=33", "TeamIdentifier=not set", "Sealed Resources version=2 rules=13 files=4"].join("\n")
  const developerId = ["Identifier=com.trycherryblossom.desktop", "Authority=Developer ID Application: Cherry Blossom (AB12CD34EF)", "Authority=Developer ID Certification Authority", "Authority=Apple Root CA", "TeamIdentifier=AB12CD34EF"].join("\n")
  // A certificate of one's own: Squirrel.Mac holds the next version to that same certificate, as it does a Developer ID's.
  const selfSigned = ["Identifier=com.trycherryblossom.desktop", "CodeDirectory v=20500 size=511 flags=0x10000(runtime) hashes=5+7 location=embedded", "Authority=Cherry Blossom Test Signing", "TeamIdentifier=not set"].join("\n")
  expect(signedWithCertificate(adHoc)).toBe(false)
  expect(signedWithCertificate(developerId)).toBe(true)
  expect(signedWithCertificate(selfSigned)).toBe(true)
  expect(signedWithCertificate("TeamIdentifier=not set")).toBe(false)
  expect(signedWithCertificate("code object is not signed at all")).toBe(false)
})

test("updating by hand gets the DMG for the Mac's chip, under the names the README links, or the latest release", () => {
  expect(downloadUrl("darwin", "arm64")).toBe("https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg")
  expect(downloadUrl("darwin", "x64")).toBe("https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg")
  expect(downloadUrl("linux", "x64")).toBe("https://github.com/cherryblossomhq/pcb-editor/releases/latest")
})

test("usage data gets a failure's code, never its message", () => {
  expect(errorCode(Object.assign(new Error("Cannot find latest-mac.yml in https://…"), { code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" }))).toBe("ERR_UPDATER_CHANNEL_FILE_NOT_FOUND")
  expect(errorCode(new Error("net::ERR_INTERNET_DISCONNECTED"))).toBe("net::ERR_INTERNET_DISCONNECTED")
  expect(errorCode(Object.assign(new Error("x"), { code: "a path /Users/ada" }))).toBe("unknown")
  expect(errorCode("boom")).toBe("unknown")
})

// ---------- When it looks ----------

test("it looks shortly after launch, then every four hours, and stops once an update waits to install", async () => {
  const download = later()
  const { host, seen } = fakeHost({ checks: [null, null, found("1.1.0", download.promise)] })
  const updater = new Updater(host)
  await updater.start()

  await vi.advanceTimersByTimeAsync(9_000)
  expect(seen.checks).toEqual([])
  await vi.advanceTimersByTimeAsync(1_000)
  expect(seen.checks).toEqual([true])
  await vi.advanceTimersByTimeAsync(4 * HOUR)
  expect(seen.checks).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(4 * HOUR)
  expect(seen.checks).toHaveLength(3)
  expect(updater.current).toEqual({ kind: "downloading", version: "1.1.0" })

  download.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(updater.current).toEqual({ kind: "ready", version: "1.1.0" })
  await vi.advanceTimersByTimeAsync(24 * HOUR)
  expect(seen.checks).toHaveLength(3)
  expect(seen.events.find((e) => e.event === "desktop_update_available")?.properties).toEqual({ to_version: "1.1.0", mode: "install", trigger: "periodic" })
})

test("a build that doesn't update never looks, and says why when asked", async () => {
  const { host, seen } = fakeHost({ mode: { kind: "off", reason: "development" } })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(48 * HOUR)
  expect(seen.checks).toEqual([])

  expect(updater.menuItem().label).toBe("Check for Updates…")
  await updater.check("manual")
  expect(seen.checks).toEqual([])
  expect(seen.boxes.map((b) => b.message)).toEqual(["Updates are off"])
  expect(seen.boxes[0].detail).toContain("isn't an installed release")
})

// ---------- In place (Windows, Linux) ----------

test("in the background, a new version downloads and a notification (never a dialog) says it installs on quit", async () => {
  const { host, seen } = fakeHost({ checks: [found("1.1.0")] })
  const updater = new Updater(host)
  const menus: string[] = []
  updater.onChanged(() => menus.push(String(updater.menuItem().label)))
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)

  // The first: the mode known, for the pages.
  expect(menus).toEqual(["Check for Updates…", "Checking for Updates…", "Downloading Update…", "Restart to Update"])
  expect(seen.boxes).toEqual([])
  expect(seen.notes).toHaveLength(1)
  expect(seen.notes[0]).toMatchObject({ title: "Cherry Blossom 1.1.0 is ready", body: "It installs when you quit, or click to restart now." })
  expect(events(seen)).toEqual(["desktop_update_available", "desktop_update_downloaded"])
  expect(seen.quits).toBe(0)

  // Clicking it asks first; Later keeps working.
  seen.notes[0].onClick()
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.boxes.map((b) => b.buttons)).toEqual([["Restart Now", "Later"]])
  expect(seen.quits).toBe(0)
})

test("a plain quit leaves the install to electron-updater; a restart installs and opens the new version as the app goes", async () => {
  const { host, seen, quitNow } = fakeHost({ checks: [found("1.1.0")], answer: (box) => (box.buttons[0] === "Restart Now" ? 0 : 1) })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(updater.current.kind).toBe("ready")

  seen.notes[0].onClick()
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.quits).toBe(1)
  expect(events(seen)).toContain("desktop_update_restart")
  quitNow()
  expect(seen.installs).toBe(1)
  expect(seen.relaunches).toBe(0)
})

test("a restart says so until the windows close, is asked for once, and has the next start open the windows that were open", async () => {
  const { host, seen, quitNow } = fakeHost({ checks: [found("1.1.0")] })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)
  const told: string[] = []
  updater.onChanged(() => told.push(updater.status().status.kind))

  updater.act("restart")
  expect(updater.status().status).toEqual({ kind: "restarting", version: "1.1.0" })
  expect(updater.menuItem()).toMatchObject({ label: "Restarting to Update…", enabled: false })
  // Clicked again, or looked for again, while it saves: nothing more.
  updater.act("restart")
  await updater.check("manual")
  expect(seen).toMatchObject({ quits: 1, remembered: 1, kept: 0, boxes: [] })
  expect(seen.checks).toHaveLength(1)

  quitNow()
  expect(seen).toMatchObject({ installs: 1, kept: 1, relaunches: 0 })
  expect(told).toEqual(["restarting"])
})

test("a restart whose install can't start opens this version again, rather than nothing", async () => {
  const { host, seen, quitNow } = fakeHost({ platform: "linux", checks: [found("1.1.0")], installFails: true })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)
  updater.restart()
  quitNow()
  expect(seen).toMatchObject({ installs: 1, kept: 1, relaunches: 1 })
})

test("a plain quit with an update waiting doesn't relaunch", async () => {
  const { host, seen, quitNow } = fakeHost({ checks: [found("1.1.0")] })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)
  quitNow()
  expect(seen.installs).toBe(0)
})

test("a window still saving keeps the app open: the restart asks once more, then gives up and says so, and a later quit doesn't relaunch", async () => {
  const { host, seen, quitNow } = fakeHost({ checks: [found("1.1.0")] })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)

  updater.restart()
  expect(seen.quits).toBe(1)
  await vi.advanceTimersByTimeAsync(4_000)
  expect(seen.quits).toBe(2)
  await vi.advanceTimersByTimeAsync(4_000)
  expect(seen.quits).toBe(2)
  expect(seen.boxes.map((b) => b.message)).toEqual(["Cherry Blossom didn't restart"])
  // Offered again.
  expect(updater.status().status).toEqual({ kind: "ready", version: "1.1.0" })

  quitNow()
  expect(seen).toMatchObject({ installs: 0, kept: 0, relaunches: 0 })
})

test("a user who chose to stay with edits not yet sent isn't asked again: the restart is off, and a later quit doesn't relaunch", async () => {
  const { host, seen, quitNow } = fakeHost({ checks: [found("1.1.0")] })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)

  updater.restart()
  expect(seen.quits).toBe(1)
  // The window asked Stay or Leave, and the user stayed.
  updater.quitCancelled()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(seen.quits).toBe(1)
  expect(seen.boxes).toEqual([])

  quitNow()
  expect(seen.installs).toBe(0)
  // Restart to update still works afterwards.
  expect(updater.current.kind).toBe("ready")
})

test("a restart that the second try gets through installs", async () => {
  const { host, seen, quitNow } = fakeHost({ checks: [found("1.1.0")] })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)
  updater.restart()
  await vi.advanceTimersByTimeAsync(4_000)
  quitNow()
  expect(seen.installs).toBe(1)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(seen.boxes).toEqual([])
})

// ---------- Check for Updates… by hand ----------

test("by hand: up to date and failures are told, and only by hand", async () => {
  const offline = Object.assign(new Error("net::ERR_INTERNET_DISCONNECTED"), {})
  const { host, seen } = fakeHost({ checks: [offline, offline, offline, null] })
  const updater = new Updater(host)
  await updater.start()

  // In the background a failure is silent, and counted once.
  await vi.advanceTimersByTimeAsync(10_000)
  await vi.advanceTimersByTimeAsync(4 * HOUR)
  expect(seen.checks).toHaveLength(2)
  expect(seen.boxes).toEqual([])
  expect(seen.events.filter((e) => e.event === "desktop_update_failed").map((e) => e.properties)).toEqual([{ stage: "check", trigger: "launch", error_code: "net::ERR_INTERNET_DISCONNECTED" }])

  await updater.check("manual")
  expect(seen.boxes.at(-1)).toMatchObject({ message: "Couldn't check for updates", buttons: ["OK"] })
  expect(seen.boxes.at(-1)?.detail).toContain("net::ERR_INTERNET_DISCONNECTED")
  expect(updater.menuItem().label).toBe("Check for Updates…")

  await updater.check("manual")
  expect(seen.boxes.at(-1)).toMatchObject({ message: "You're up to date", detail: "Cherry Blossom 1.0.0 is the newest version." })
  expect(seen.events.filter((e) => e.event === "desktop_update_checked").map((e) => e.properties)).toEqual([{ outcome: "up_to_date", to_version: null, trigger: "manual" }])
})

test("by hand: a new version says it's downloading, then offers the restart", async () => {
  const download = later()
  const { host, seen } = fakeHost({ checks: [found("1.1.0", download.promise)] })
  const updater = new Updater(host)
  await updater.start()

  const checking = updater.check("manual")
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.boxes.map((b) => b.message)).toEqual(["Downloading Cherry Blossom 1.1.0"])
  expect(updater.menuItem()).toMatchObject({ label: "Downloading Update…", enabled: false })
  download.resolve()
  await checking
  expect(seen.boxes.map((b) => b.message)).toEqual(["Downloading Cherry Blossom 1.1.0", "Cherry Blossom 1.1.0 is ready to install"])
  // By hand, the dialog says it: no notification as well.
  expect(seen.notes).toEqual([])

  // Asked again while it waits: the same offer, with no new check.
  await updater.check("manual")
  expect(seen.checks).toHaveLength(1)
  expect(seen.boxes.at(-1)?.message).toBe("Cherry Blossom 1.1.0 is ready to install")
})

test("the same message box never shows twice at once, and the next waits for the one showing", async () => {
  const answered = later<number>()
  const { host, seen } = fakeHost({ mode: { kind: "off", reason: "disabled" } })
  host.ask = (box) => {
    seen.boxes.push(box)
    return answered.promise
  }
  const updater = new Updater(host)
  await updater.start()
  void updater.check("manual")
  void updater.check("manual")
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.boxes).toHaveLength(1)
  answered.resolve(0)
  await vi.advanceTimersByTimeAsync(0)
  void updater.check("manual")
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.boxes).toHaveLength(2)
})

// ---------- By download (a Mac signed ad hoc) ----------

test("by download: a notification once per version, the menu offers the download, and nothing is fetched", async () => {
  const { host, seen } = fakeHost({ mode: { kind: "download" }, platform: "darwin", checks: [found("1.1.0", null)] })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)
  await vi.advanceTimersByTimeAsync(4 * HOUR)

  expect(seen.checks).toEqual([false, false])
  expect(seen.notes.map((n) => n.title)).toEqual(["Cherry Blossom 1.1.0 is available"])
  expect(seen.boxes).toEqual([])
  expect(events(seen)).toEqual(["desktop_update_available"])
  const item = updater.menuItem()
  expect(item.label).toBe("Download Cherry Blossom 1.1.0…")

  item.click?.({} as never, undefined, {} as never)
  expect(seen.opened).toEqual(["https://example.test/download"])
  expect(events(seen)).toContain("desktop_update_download_opened")
})

test("by download, by hand: the dialog says how to replace the app and opens the download", async () => {
  const { host, seen } = fakeHost({ mode: { kind: "download" }, platform: "darwin", checks: [found("1.1.0", null)], answer: () => 0 })
  const updater = new Updater(host)
  await updater.start()
  await updater.check("manual")
  expect(seen.boxes[0]).toMatchObject({ message: "Cherry Blossom 1.1.0 is available", buttons: ["Download", "Later"] })
  expect(seen.boxes[0].detail).toContain("drag the new one to Applications")
  expect(seen.opened).toEqual(["https://example.test/download"])
  // The launch's check finds the same version: told already, so no notification.
  await vi.advanceTimersByTimeAsync(10_000)
  expect(seen.checks).toEqual([false, false])
  expect(seen.notes).toEqual([])
})

test("a Mac whose in-place update Squirrel.Mac refuses offers the download instead, and stops downloading", async () => {
  const refused = Object.assign(new Error("Code signature at URL … did not pass validation"), { domain: "SQRLCodeSignatureErrorDomain" })
  const { host, seen } = fakeHost({ platform: "darwin", checks: [found("1.1.0", failed(refused)), found("1.1.0", null)] })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)

  expect(seen.checks).toEqual([true])
  expect(updater.current).toEqual({ kind: "available", version: "1.1.0" })
  expect(updater.currentMode).toEqual({ kind: "download" })
  expect(seen.notes.map((n) => n.title)).toEqual(["Cherry Blossom 1.1.0 is available"])
  expect(seen.events.find((e) => e.event === "desktop_update_failed")?.properties).toEqual({ stage: "download", trigger: "launch", error_code: "SQRLCodeSignatureErrorDomain" })

  await vi.advanceTimersByTimeAsync(4 * HOUR)
  expect(seen.checks).toEqual([true, false])
  expect(seen.notes).toHaveLength(1)
})

test("on Windows a failed download is tried again at the next check", async () => {
  const { host, seen } = fakeHost({ checks: [found("1.1.0", failed(new Error("net::ERR_CONNECTION_RESET"))), found("1.1.0")] })
  const updater = new Updater(host)
  await updater.start()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(updater.current).toEqual({ kind: "idle" })
  expect(seen.notes).toEqual([])
  await vi.advanceTimersByTimeAsync(4 * HOUR)
  expect(seen.checks).toEqual([true, true])
  expect(updater.current).toEqual({ kind: "ready", version: "1.1.0" })
})

// ---------- The Settings menu (the pages' `AppUpdates`) ----------

test("the Settings menu shows nothing to do until the mode is known, and why a build doesn't update, in short", async () => {
  const { host } = fakeHost({ mode: { kind: "off", reason: "development" } })
  const updater = new Updater(host)
  expect(updater.status()).toEqual({ version: "1.0.0", status: { kind: "idle" } })
  const told: unknown[] = []
  updater.onChanged(() => told.push(updater.status().status))
  await updater.start()
  expect(told).toEqual([{ kind: "off", note: "A build from source: no updates" }])
})

test("from the Settings menu, a look is told in the menu, never in a dialog: up to date, or why it didn't get through", async () => {
  const offline = new Error("net::ERR_INTERNET_DISCONNECTED")
  const { host, seen } = fakeHost({ checks: [null, offline, offline, null] })
  const updater = new Updater(host)
  await updater.start()
  const told: string[] = []
  updater.onChanged(() => told.push(updater.status().status.kind))

  await updater.check("settings")
  expect(told).toEqual(["checking", "current"])
  expect(updater.status().status).toEqual({ kind: "current" })

  await updater.check("settings")
  expect(updater.status().status).toEqual({ kind: "failed", message: "Couldn't reach the update server. Try again later." })
  expect(seen.boxes).toEqual([])

  // In the background a failure is out of sight: the menu offers a look, as before any.
  await vi.advanceTimersByTimeAsync(10_000)
  expect(updater.status().status).toEqual({ kind: "idle" })
  await updater.check("settings")
  expect(updater.status().status).toEqual({ kind: "current" })
  expect(seen.boxes).toEqual([])
  expect(seen.events.filter((e) => e.event === "desktop_update_checked").map((e) => e.properties)).toEqual([
    { outcome: "up_to_date", to_version: null, trigger: "settings" },
    { outcome: "up_to_date", to_version: null, trigger: "settings" },
  ])
})

test("from the Settings menu, a new version shows its download a whole percent at a time, then Restart to update, with no notification", async () => {
  const download = later()
  const { host, seen, quitNow } = fakeHost({ checks: [found("1.1.0", download.promise)] })
  const updater = new Updater(host)
  await updater.start()
  const told: unknown[] = []
  updater.onChanged(() => told.push(updater.status().status))

  const checking = updater.check("settings")
  await vi.advanceTimersByTimeAsync(0)
  expect(updater.status().status).toEqual({ kind: "downloading", version: "1.1.0", percent: null })
  for (const percent of [0.4, 12.2, 12.9, 57.5, 100]) seen.progress?.(percent)
  download.resolve()
  await checking
  expect(told).toEqual([
    { kind: "checking" },
    { kind: "downloading", version: "1.1.0", percent: null },
    { kind: "downloading", version: "1.1.0", percent: 0 },
    { kind: "downloading", version: "1.1.0", percent: 12 },
    { kind: "downloading", version: "1.1.0", percent: 57 },
    { kind: "downloading", version: "1.1.0", percent: 100 },
    { kind: "ready", version: "1.1.0" },
  ])
  expect(seen.boxes).toEqual([])
  expect(seen.notes).toEqual([])
  // The launch's look finds it waiting: nothing more to tell, nothing fetched again.
  await vi.advanceTimersByTimeAsync(10_000)
  expect(seen.checks).toEqual([true])
  expect(seen.notes).toEqual([])

  // Restart to update quits as the user would, and installs as the app goes.
  updater.act("restart")
  expect(seen.quits).toBe(1)
  quitNow()
  expect(seen.installs).toBe(1)
})

test("from the Settings menu, by download: Download update says how to replace the app, then opens the download", async () => {
  const { host, seen } = fakeHost({ mode: { kind: "download" }, platform: "darwin", checks: [found("1.1.0", null)], answer: () => 0 })
  const updater = new Updater(host)
  await updater.start()
  await updater.check("settings")
  expect(updater.status().status).toEqual({ kind: "available", version: "1.1.0" })
  expect(seen.boxes).toEqual([])
  expect(seen.notes).toEqual([])

  updater.act("download")
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.boxes.map((b) => b.message)).toEqual(["Cherry Blossom 1.1.0 is available"])
  expect(seen.boxes[0].detail).toContain("drag the new one to Applications")
  expect(seen.opened).toEqual(["https://example.test/download"])
  // Nothing to restart into.
  updater.act("restart")
  expect(seen.quits).toBe(0)
})

test("from the Settings menu, a download that fails is said in the menu, and a Mac that Squirrel.Mac refuses is offered the download", async () => {
  const reset = new Error("net::ERR_CONNECTION_RESET")
  const windows = fakeHost({ checks: [found("1.1.0", failed(reset))] })
  const onWindows = new Updater(windows.host)
  await onWindows.start()
  await onWindows.check("settings")
  expect(onWindows.status().status).toEqual({ kind: "failed", message: "The update didn't download. It's tried again later." })
  expect(windows.seen.boxes).toEqual([])

  const refused = Object.assign(new Error("Code signature … did not pass validation"), { domain: "SQRLCodeSignatureErrorDomain" })
  const mac = fakeHost({ platform: "darwin", checks: [found("1.1.0", failed(refused))] })
  const onMac = new Updater(mac.host)
  await onMac.start()
  await onMac.check("settings")
  expect(onMac.status().status).toEqual({ kind: "available", version: "1.1.0" })
  expect(mac.seen.boxes).toEqual([])
  expect(mac.seen.notes).toEqual([])
})

test("a Mac signed with the Developer ID tries a download the network broke again, and only a refusal or a release with no zip hands over the DMG", async () => {
  const reset = new Error("net::ERR_CONNECTION_RESET")
  const noZip = Object.assign(new Error("ZIP file not provided"), { code: "ERR_UPDATER_ZIP_FILE_NOT_FOUND" })
  expect(cannotInstallOnMac(reset)).toBe(false)
  expect(cannotInstallOnMac(noZip)).toBe(true)
  expect(cannotInstallOnMac(Object.assign(new Error("x"), { domain: "SQRLCodeSignatureErrorDomain" }))).toBe(true)
  expect(cannotInstallOnMac(Object.assign(new Error("x"), { domain: "NSURLErrorDomain" }))).toBe(false)

  const { host, seen } = fakeHost({ platform: "darwin", checks: [found("1.1.0", failed(reset)), found("1.1.0"), found("1.2.0", failed(noZip)), found("1.2.0", null)] })
  const updater = new Updater(host)
  await updater.start()
  await updater.check("settings")
  expect(updater.status().status).toEqual({ kind: "failed", message: "The update didn't download. It's tried again later." })
  expect(updater.currentMode).toEqual({ kind: "install" })
  await updater.check("settings")
  expect(updater.status().status).toEqual({ kind: "ready", version: "1.1.0" })

  // A later release built without the Developer ID: nothing to install in place from.
  const again = new Updater(fakeHost({ platform: "darwin", checks: [found("1.2.0", failed(noZip))] }).host)
  await again.start()
  await again.check("settings")
  expect(again.status().status).toEqual({ kind: "available", version: "1.2.0" })
  expect(again.currentMode).toEqual({ kind: "download" })
  expect(seen.boxes).toEqual([])
})

test("a look asked for before the mode is known waits for it, rather than doing nothing", async () => {
  let decide!: (mode: UpdateMode) => void
  const { host, seen } = fakeHost({ checks: [null] })
  host.mode = () => new Promise((resolve) => (decide = resolve))
  const updater = new Updater(host)
  const starting = updater.start()
  const looking = updater.check("settings")
  await vi.advanceTimersByTimeAsync(0)
  expect(seen.checks).toEqual([])
  decide({ kind: "install" })
  await looking
  await starting
  expect(seen.checks).toEqual([true])
  expect(updater.status().status).toEqual({ kind: "current" })
})
