import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { DEFAULT_DAILY_CHECK_INTERVAL_MS, KicadModelCache } from "../server/src/kicadModels"
import type { KicadModelFetch } from "../src/model/supplier/kicadModelFetch"

const RELEASE = "10.0.7"
const ID1 = "10.0.7/Resistor_SMD.3dshapes/R_0603_1608Metric.step"
const ID2 = "10.0.7/Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.step"
const STEP1 = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('R_0603'),'2;1');\nENDSEC;\nEND-ISO-10303-21;\n"
const STEP1_NEW = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('R_0603 updated'),'2;1');\nENDSEC;\nEND-ISO-10303-21;\n"
const STEP2 = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('SOIC-8'),'2;1');\nENDSEC;\nEND-ISO-10303-21;\n"
const STEP2_NEW = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('SOIC-8 updated'),'2;1');\nENDSEC;\nEND-ISO-10303-21;\n"

const RAW = "https://gitlab.com/kicad/libraries/kicad-packages3D/-/raw"
const TAG_BASE = "https://gitlab.com/api/v4/projects/kicad%2Flibraries%2Fkicad-packages3D/repository/tags"
const rawUrl = (id: string) => `${RAW}/${id.split("/").map(encodeURIComponent).join("/")}`
const tagUrl = (release: string) => `${TAG_BASE}/${encodeURIComponent(release)}`

const tagAnswer = (commit: string) =>
  new Response(JSON.stringify({ commit: { id: commit } }), { status: 200, headers: { "content-type": "application/json" } })

type FetchInit = { signal: AbortSignal; headers?: Record<string, string> }
interface Call {
  url: string
  headers: Record<string, string>
}

function fakeFetch(handler: (url: string, init: FetchInit) => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetch: KicadModelFetch = async (url, init) => {
    calls.push({ url, headers: { ...(init.headers ?? {}) } })
    return await handler(url, init)
  }
  return { fetch, calls }
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

let root: string
let now: number

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "cb-kicad-models-"))
  now = 1_000_000_000_000
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const cacheFile = (...segments: string[]) => path.join(root, "kicad-models", ...segments)
const stateFile = () => path.join(root, "kicad-models-state.json")
const cachedPath = (id: string) => cacheFile(...id.split("/"))
const readState = async () => JSON.parse(await readFile(stateFile(), "utf8"))
const seedCached = async (id: string, text: string) => {
  const file = cachedPath(id)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text)
}

test("a cache miss fetches once, validates, writes the model atomically and records its ETag", async () => {
  const { fetch, calls } = fakeFetch(() => new Response(STEP1, { status: 200, headers: { etag: '"e1"' } }))
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  const outcome = await cache.get(ID1)
  expect("bytes" in outcome && Buffer.from(outcome.bytes).toString("utf8")).toBe(STEP1)
  expect(calls).toEqual([{ url: rawUrl(ID1), headers: {} }])
  expect(await readFile(cachedPath(ID1), "utf8")).toBe(STEP1)
  const state = await readState()
  expect(state.releases[RELEASE].etags[ID1]).toBe('"e1"')
  expect(await readdir(path.dirname(cachedPath(ID1)))).toEqual([path.basename(cachedPath(ID1))])
  expect(await readFile(stateFile(), "utf8")).toMatch(/\n$/)
})

test("a cached model is served without calling upstream, even offline", async () => {
  await seedCached(ID1, STEP1)
  const { fetch, calls } = fakeFetch(() => Promise.reject(new TypeError("offline")))
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  const outcome = await cache.get(ID1)
  expect("bytes" in outcome && Buffer.from(outcome.bytes).toString("utf8")).toBe(STEP1)
  expect(calls).toEqual([])
})

test("concurrent requests for the same id share one fetch", async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const { fetch, calls } = fakeFetch(async () => {
    await gate
    return new Response(STEP1, { status: 200 })
  })
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  const pending = Promise.all([cache.get(ID1), cache.get(ID1), cache.get(ID1)])
  await new Promise((resolve) => setTimeout(resolve, 0))
  release()
  const outcomes = await pending
  expect(outcomes.every((outcome) => "bytes" in outcome && Buffer.from(outcome.bytes).toString("utf8") === STEP1)).toBe(true)
  expect(calls).toHaveLength(1)
})

test("invalid ids and path traversals are refused without fetching or touching files", async () => {
  const { fetch, calls } = fakeFetch(() => new Response(STEP1, { status: 200 }))
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  const invalid = [
    "../../etc/passwd",
    "10.0.7/../secret.step",
    "10.0.7/Resistor_SMD.3dshapes/x.wrl",
    "main/Resistor_SMD.3dshapes/x.step",
    "10.0.7/a/b.step",
    "10.0.7/Resistor_SMD.3dshapes/..%2fsecret.step",
  ]
  for (const id of invalid) {
    expect(await cache.get(id)).toEqual({ error: "That isn't a model of KiCad's 3D library.", reason: "invalid" })
  }
  expect(calls).toEqual([])
  await expect(readdir(path.join(root, "kicad-models"))).rejects.toThrow()
})

test("baseline check records the release commit and downloads no models; 24h gating skips early checks", async () => {
  await seedCached(ID1, STEP1)
  const { fetch, calls } = fakeFetch((url) => {
    if (url === tagUrl(RELEASE)) return tagAnswer("commit-a")
    throw new Error(`unexpected URL ${url}`)
  })
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  const first = await cache.maybeCheck()
  expect(first.ran).toBe(true)
  expect(first.baselined).toEqual([RELEASE])
  expect(calls.map((call) => call.url)).toEqual([tagUrl(RELEASE)])
  expect(calls.some((call) => call.url.startsWith(`${RAW}/`))).toBe(false)
  expect(await readState()).toMatchObject({
    lastCheckAt: now,
    lastSuccessAt: now,
    lastError: null,
    releases: { [RELEASE]: { refCommit: "commit-a", checkedAt: now } },
  })

  now += DEFAULT_DAILY_CHECK_INTERVAL_MS - 1
  const early = await cache.maybeCheck()
  expect(early.ran).toBe(false)
  expect(calls).toHaveLength(1)

  now += 1
  const due = await cache.maybeCheck()
  expect(due.ran).toBe(true)
  expect(due.unchanged).toEqual([RELEASE])
  expect(calls.map((call) => call.url)).toEqual([tagUrl(RELEASE), tagUrl(RELEASE)])
  expect(calls.some((call) => call.url.startsWith(`${RAW}/`))).toBe(false)
})

test("an unchanged release commit makes no model requests at all", async () => {
  await seedCached(ID1, STEP1)
  await seedCached(ID2, STEP2)
  const { fetch, calls } = fakeFetch((url) => {
    if (url === tagUrl(RELEASE)) return tagAnswer("commit-a")
    throw new Error(`unexpected URL ${url}`)
  })
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  await cache.checkNow()
  calls.length = 0
  now += DEFAULT_DAILY_CHECK_INTERVAL_MS
  const result = await cache.checkNow()
  expect(result.releases).toEqual([RELEASE])
  expect(result.unchanged).toEqual([RELEASE])
  expect(calls).toEqual([{ url: tagUrl(RELEASE), headers: {} }])
})

test("a changed commit revalidates cached models with If-None-Match: 304 skips, 200 replaces only the changed file", async () => {
  let tagCommit = "commit-a"
  const { fetch, calls } = fakeFetch((url, init) => {
    if (url === tagUrl(RELEASE)) return tagAnswer(tagCommit)
    if (url === rawUrl(ID1)) {
      if (init.headers?.["if-none-match"]) return new Response(null, { status: 304, headers: { etag: '"e1"' } })
      return new Response(STEP1, { status: 200, headers: { etag: '"e1"' } })
    }
    if (url === rawUrl(ID2)) {
      if (init.headers?.["if-none-match"]) return new Response(STEP2_NEW, { status: 200, headers: { etag: '"e2b"' } })
      return new Response(STEP2, { status: 200, headers: { etag: '"e2"' } })
    }
    throw new Error(`unexpected URL ${url}`)
  })
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  await cache.get(ID1)
  await cache.get(ID2)
  await cache.checkNow()
  calls.length = 0

  tagCommit = "commit-b"
  now += DEFAULT_DAILY_CHECK_INTERVAL_MS
  const result = await cache.maybeCheck()
  expect(result.ran).toBe(true)
  expect(result.updated).toEqual([RELEASE])
  expect(calls[0]).toEqual({ url: tagUrl(RELEASE), headers: {} })
  const modelCalls = calls.slice(1)
  expect(modelCalls).toHaveLength(2)
  expect(modelCalls.find((call) => call.url === rawUrl(ID1))?.headers["if-none-match"]).toBe('"e1"')
  expect(modelCalls.find((call) => call.url === rawUrl(ID2))?.headers["if-none-match"]).toBe('"e2"')

  expect(await readFile(cachedPath(ID1), "utf8")).toBe(STEP1)
  expect(await readFile(cachedPath(ID2), "utf8")).toBe(STEP2_NEW)
  const state = await readState()
  expect(state.releases[RELEASE].refCommit).toBe("commit-b")
  expect(state.releases[RELEASE].checkedAt).toBe(now)
  expect(state.releases[RELEASE].etags[ID1]).toBe('"e1"')
  expect(state.releases[RELEASE].etags[ID2]).toBe('"e2b"')
})

test("a changed release revalidates only the cached models of that release", async () => {
  const otherRelease = "9.0.7"
  const otherId = `${otherRelease}/Resistor_SMD.3dshapes/R_0603_1608Metric.step`
  await seedCached(ID1, STEP1)
  await seedCached(otherId, STEP1)
  const commits: Record<string, string> = { [RELEASE]: "commit-a", [otherRelease]: "commit-x" }
  const { fetch, calls } = fakeFetch((url, init) => {
    for (const release of [RELEASE, otherRelease]) {
      if (url === tagUrl(release)) return tagAnswer(commits[release])
    }
    if (url === rawUrl(ID1)) {
      if (init.headers?.["if-none-match"]) return new Response(null, { status: 304, headers: { etag: '"e1"' } })
      return new Response(STEP1, { status: 200, headers: { etag: '"e1"' } })
    }
    throw new Error(`unexpected URL ${url}`)
  })
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  await cache.get(ID1)
  await cache.checkNow()
  calls.length = 0

  commits[RELEASE] = "commit-b"
  now += DEFAULT_DAILY_CHECK_INTERVAL_MS
  const result = await cache.maybeCheck()
  expect(result.updated).toEqual([RELEASE])
  expect(result.unchanged).toEqual([otherRelease])
  expect(calls.map((call) => call.url).sort()).toEqual([tagUrl(RELEASE), tagUrl(otherRelease), rawUrl(ID1)].sort())
})

test("upstream failures keep their reason and leave no cached file", async () => {
  const answers: Response[] = [
    new Response("Not found", { status: 404 }),
    new Response("Busy", { status: 503 }),
    new Response("<html>sign in</html>", { status: 200 }),
  ]
  let index = 0
  const { fetch } = fakeFetch(() => answers[index++])
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  expect(await cache.get(ID1)).toMatchObject({ reason: "not_found", error: /has no such model/ })
  expect(await cache.get(ID1)).toMatchObject({ reason: "upstream", upstreamStatus: 503, error: /\(503\)/ })
  expect(await cache.get(ID1)).toMatchObject({ reason: "invalid_file", error: /isn't a STEP file/ })
  await expect(readFile(cachedPath(ID1))).rejects.toThrow()
})

test("a revalidation error keeps the old file and commit, then retries and advances next day", async () => {
  let tagCommit = "commit-a"
  let failUpdate = false
  let updated = false
  const { fetch, calls } = fakeFetch((url, init) => {
    if (url === tagUrl(RELEASE)) return tagAnswer(tagCommit)
    if (url === rawUrl(ID1)) {
      if (!init.headers?.["if-none-match"]) return new Response(STEP1, { status: 200, headers: { etag: '"e1"' } })
      if (failUpdate) return new Response("Busy", { status: 503 })
      if (updated) return new Response(STEP1_NEW, { status: 200, headers: { etag: '"e1b"' } })
      return new Response(null, { status: 304, headers: { etag: '"e1"' } })
    }
    throw new Error(`unexpected URL ${url}`)
  })
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  await cache.get(ID1)
  await cache.checkNow()
  calls.length = 0
  const baselineSuccess = now

  tagCommit = "commit-b"
  failUpdate = true
  now += DEFAULT_DAILY_CHECK_INTERVAL_MS
  const failed = await cache.maybeCheck()
  expect(failed.ran).toBe(true)
  expect(failed.success).toBe(false)
  expect(failed.errors.join(" ")).toMatch(/\(503\)/)
  expect(await readFile(cachedPath(ID1), "utf8")).toBe(STEP1)
  let state = await readState()
  expect(state.releases[RELEASE].refCommit).toBe("commit-a")
  expect(state.lastCheckAt).toBe(now)
  expect(state.lastSuccessAt).toBe(baselineSuccess)
  expect(state.lastError).toMatch(/\(503\)/)

  failUpdate = false
  updated = true
  calls.length = 0
  now += DEFAULT_DAILY_CHECK_INTERVAL_MS
  const retried = await cache.maybeCheck()
  expect(retried.ran).toBe(true)
  expect(retried.success).toBe(true)
  expect(retried.updated).toEqual([RELEASE])
  expect(calls.map((call) => call.url)).toEqual([tagUrl(RELEASE), rawUrl(ID1)])
  expect(calls[1].headers["if-none-match"]).toBe('"e1"')
  expect(await readFile(cachedPath(ID1), "utf8")).toBe(STEP1_NEW)
  state = await readState()
  expect(state.releases[RELEASE].refCommit).toBe("commit-b")
  expect(state.lastSuccessAt).toBe(now)
  expect(state.lastError).toBeNull()
})

test("a sync failure keeps cached files served and updates status error fields", async () => {
  await seedCached(ID1, STEP1)
  const { fetch } = fakeFetch(() => Promise.reject(new TypeError("offline")))
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  const result = await cache.maybeCheck()
  expect(result.ran).toBe(true)
  expect(result.success).toBe(false)
  expect(result.errors.length).toBe(1)
  const status = await cache.status()
  expect(status.lastCheckAt).toBe(now)
  expect(status.lastSuccessAt).toBeNull()
  expect(status.lastError).toContain("offline")
  expect(status.releases[RELEASE].refCommit).toBeNull()
  expect(status.cachedCount).toBe(1)
  expect(status.cachedBytes).toBe(Buffer.byteLength(STEP1))
  const served = await cache.get(ID1)
  expect("bytes" in served && Buffer.from(served.bytes).toString("utf8")).toBe(STEP1)
})

test("status reports totals and per-release refCommit, checkedAt, count and bytes read-only", async () => {
  await seedCached(ID1, STEP1)
  const { fetch, calls } = fakeFetch((url) => {
    if (url === tagUrl(RELEASE)) return tagAnswer("commit-a")
    throw new Error(`unexpected URL ${url}`)
  })
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  await cache.checkNow()
  const before = calls.length
  const status = await cache.status()
  expect(Object.keys(status).sort()).toEqual(["cachedBytes", "cachedCount", "lastCheckAt", "lastError", "lastSuccessAt", "releases"])
  expect(status).toEqual({
    lastCheckAt: now,
    lastSuccessAt: now,
    lastError: null,
    cachedCount: 1,
    cachedBytes: Buffer.byteLength(STEP1),
    releases: {
      [RELEASE]: {
        refCommit: "commit-a",
        checkedAt: now,
        cachedCount: 1,
        cachedBytes: Buffer.byteLength(STEP1),
      },
    },
  })
  expect(calls).toHaveLength(before)
})

test("the scheduler runs on startup when due, honours an overridden interval, and stop clears the timer", async () => {
  await seedCached(ID1, STEP1)
  const { fetch, calls } = fakeFetch((url) => {
    if (url === tagUrl(RELEASE)) return tagAnswer("commit-a")
    throw new Error(`unexpected URL ${url}`)
  })
  const timeoutSpy = vi.spyOn(globalThis, "setTimeout")
  const clearSpy = vi.spyOn(globalThis, "clearTimeout")
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  cache.schedule({ intervalMs: 10 })
  try {
    await waitFor(() => calls.length >= 1)
    await waitForState(async () => (await cache.status()).lastCheckAt === now)
    expect(calls).toHaveLength(1)
    await waitFor(() => timeoutSpy.mock.calls.some((call) => call[1] === 10))
    now += 10
    await waitFor(() => calls.length >= 2)
    await waitForState(async () => (await cache.status()).lastCheckAt === now)
    await waitFor(() => timeoutSpy.mock.calls.filter((call) => call[1] === 10).length >= 2)
    expect(calls.every((call) => call.url === tagUrl(RELEASE))).toBe(true)
    cache.stop()
    expect(clearSpy).toHaveBeenCalled()
  } finally {
    cache.stop()
    timeoutSpy.mockRestore()
    clearSpy.mockRestore()
  }
  const afterStop = calls.length
  now += 10_000
  await new Promise((resolve) => setTimeout(resolve, 40))
  expect(calls.length).toBe(afterStop)
})

test("a startup before the next due time waits only the remaining time, not a full interval", async () => {
  const interval = 10_000
  const remaining = 3_000
  await seedCached(ID1, STEP1)
  await writeFile(stateFile(), JSON.stringify({ lastCheckAt: now - (interval - remaining), releases: {} }))
  const { fetch, calls } = fakeFetch((url) => {
    throw new Error(`unexpected URL ${url}`)
  })
  const timeoutSpy = vi.spyOn(globalThis, "setTimeout")
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  cache.schedule({ intervalMs: interval })
  try {
    await waitFor(() => timeoutSpy.mock.calls.some((call) => call[1] === remaining))
    expect(timeoutSpy.mock.calls.some((call) => call[1] === interval)).toBe(false)
    expect(calls).toHaveLength(0)
    cache.stop()
  } finally {
    cache.stop()
    timeoutSpy.mockRestore()
  }
})

test("the scheduler does not overlap checks", async () => {
  await seedCached(ID1, STEP1)
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const { fetch, calls } = fakeFetch(async (url) => {
    if (url === tagUrl(RELEASE)) {
      await gate
      return tagAnswer("commit-a")
    }
    throw new Error(`unexpected URL ${url}`)
  })
  const cache = new KicadModelCache({ dataDir: root, fetch, now: () => now, log: () => {} })
  cache.schedule({ intervalMs: 5 })
  try {
    await waitFor(() => calls.length >= 1)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(calls).toHaveLength(1)
    release()
    await waitForState(async () => (await cache.status()).lastCheckAt === now)
    expect(calls).toHaveLength(1)
  } finally {
    cache.stop()
  }
})

async function waitForState(check: () => Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for state")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
