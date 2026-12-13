import { randomUUID } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import type { TelemetryInfo } from "../shared/api"

// Usage analytics for the desktop app: which features are used and what fails, so we know what to
// fix. Events go to the hosted app's analytics project, under an id made for this install and,
// once the user signs in, their account's id. They carry names, counts, durations and outcomes,
// never what is typed, a project's content or a file's name. Off when the user says so (Help >
// Share Usage Data), when `DO_NOT_TRACK` is set, and in any build made without the project's key
// (builds from source): the key is given only to the release builds.
//
// The editor's pages send their own through the same project (`renderer/telemetry.ts`); this sends
// what only the main process sees: the app opening, signing in, agents' requests, MCP calls.

export interface TelemetryKey {
  /** The analytics project's public key; empty in builds made without it. */
  token: string
  /** Its ingestion host. */
  host: string
}

export interface TelemetryOptions {
  key: TelemetryKey
  /** Where this install's id is kept. */
  file: string
  /** The user's choice (settings). */
  enabled: boolean
  /** `DO_NOT_TRACK` and the like: off whatever the setting says. */
  forbidden?: boolean
  fetch: typeof fetch
  appVersion: string
  platform: NodeJS.Platform
  osVersion: string
  arch: string
  /** Sends at most this often, in ms. */
  flushEveryMs?: number
}

type Properties = Record<string, string | number | boolean | null | string[]>

interface Queued {
  event: string
  distinct_id: string
  properties: Properties
  timestamp: string
}

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { darwin: "Mac OS X", win32: "Windows", linux: "Linux" }
const MAX_QUEUE = 500

export class Telemetry {
  private readonly options: TelemetryOptions
  private enabled: boolean
  private installId = ""
  private userId: string | null = null
  private firstRun = false
  private queue: Queued[] = []
  private timer: NodeJS.Timeout | null = null
  private sending: Promise<void> | null = null

  constructor(options: TelemetryOptions) {
    this.options = options
    this.enabled = options.enabled
  }

  /** Reads this install's id, or makes one on the first run. */
  async load(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(this.options.file, "utf8")) as { installId?: unknown }
      if (typeof saved.installId === "string" && saved.installId) this.installId = saved.installId
    } catch {
      // the first run, or a file that can't be read: a new id
    }
    if (!this.installId) {
      this.installId = randomUUID()
      this.firstRun = true
      await mkdir(path.dirname(this.options.file), { recursive: true }).catch(() => undefined)
      await writeFile(this.options.file, JSON.stringify({ installId: this.installId })).catch(() => undefined)
    }
  }

  /** Whether this is the install's first run. */
  get isFirstRun() {
    return this.firstRun
  }

  /** Whether events are sent: a key, the user's yes, and nothing forbidding it. */
  get active(): boolean {
    return !!this.options.key.token && this.enabled && !this.options.forbidden
  }

  /** Whether the user's setting can turn it on: a build with no key, or `DO_NOT_TRACK`, has nothing to turn on. */
  get available(): boolean {
    return !!this.options.key.token && !this.options.forbidden
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled
    if (!this.active) this.queue = []
  }

  /** Who the events are about from now on: the account's id once signed in, this install's otherwise. */
  identify(userId: string | null) {
    this.userId = userId
  }

  /** What the editor's pages need to send their own events as the same person. */
  info(): TelemetryInfo {
    return {
      enabled: this.active,
      available: this.available,
      token: this.active ? this.options.key.token : "",
      host: this.options.key.host,
      installId: this.installId,
      appVersion: this.options.appVersion,
    }
  }

  capture(event: string, properties: Properties = {}) {
    if (!this.active || !this.installId) return
    if (this.queue.length >= MAX_QUEUE) this.queue.shift()
    this.queue.push({
      event,
      distinct_id: this.userId ?? this.installId,
      properties: {
        ...properties,
        surface: "desktop",
        install_id: this.installId,
        $lib: "cherryblossom-desktop",
        $lib_version: this.options.appVersion,
        $app_version: this.options.appVersion,
        $os: OS_NAMES[this.options.platform] ?? this.options.platform,
        $os_version: this.options.osVersion,
        arch: this.options.arch,
        // An install nobody has signed in on is counted, not made a person.
        ...(this.userId ? {} : { $process_person_profile: false }),
      },
      timestamp: new Date().toISOString(),
    })
    this.timer ??= setTimeout(() => void this.flush(), this.options.flushEveryMs ?? 10_000)
  }

  /** Whether events wait to be sent. */
  get pending(): boolean {
    return this.queue.length > 0 || this.sending !== null
  }

  /** Sends what waits, in one request. Failures drop the events: analytics never retries into the user's network. */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.sending) return this.sending.then(() => this.flush())
    if (!this.queue.length || !this.active) {
      this.queue = []
      return Promise.resolve()
    }
    const batch = this.queue
    this.queue = []
    this.sending = this.options
      .fetch(new URL("/batch/", this.options.key.host), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ api_key: this.options.key.token, batch }),
      })
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => (this.sending = null))
    return this.sending
  }

  close() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
