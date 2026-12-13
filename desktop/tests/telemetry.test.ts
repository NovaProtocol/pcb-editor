import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { Telemetry, type TelemetryOptions } from "../main/telemetry"

let root: string
let sent: { url: string; body: { api_key: string; batch: { event: string; distinct_id: string; properties: Record<string, unknown> }[] } }[]

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "cb-telemetry-"))
  sent = []
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  sent.push({ url: String(input), body: JSON.parse(String(init?.body)) })
  return new Response("{}")
}) as typeof globalThis.fetch

const make = (options: Partial<TelemetryOptions> = {}) =>
  new Telemetry({
    key: { token: "phc_test", host: "https://us.i.posthog.com" },
    file: path.join(root, "telemetry.json"),
    enabled: true,
    fetch,
    appVersion: "1.2.3",
    platform: "darwin",
    osVersion: "25.0.0",
    arch: "arm64",
    ...options,
  })

test("events are sent in one batch under this install's id, then the account's once signed in", async () => {
  const telemetry = make()
  await telemetry.load()
  expect(telemetry.isFirstRun).toBe(true)
  const { installId } = JSON.parse(await readFile(path.join(root, "telemetry.json"), "utf8")) as { installId: string }

  telemetry.capture("desktop_app_opened", { first_run: true })
  telemetry.identify("user_01")
  telemetry.capture("desktop_agent_turn", { agent: "claude" })
  await telemetry.flush()

  expect(sent).toHaveLength(1)
  expect(sent[0].url).toBe("https://us.i.posthog.com/batch/")
  expect(sent[0].body.api_key).toBe("phc_test")
  const [opened, turn] = sent[0].body.batch
  expect(opened).toMatchObject({ event: "desktop_app_opened", distinct_id: installId, properties: { first_run: true, surface: "desktop", $app_version: "1.2.3", $os: "Mac OS X", $process_person_profile: false } })
  expect(turn).toMatchObject({ event: "desktop_agent_turn", distinct_id: "user_01", properties: { agent: "claude", install_id: installId } })
  expect(turn.properties).not.toHaveProperty("$process_person_profile")

  // The same install the next time.
  const again = make()
  await again.load()
  expect(again.isFirstRun).toBe(false)
  expect(again.info().installId).toBe(installId)
})

test("nothing is sent with the setting off, without a key (a build from source) or with DO_NOT_TRACK", async () => {
  for (const options of [{ enabled: false }, { key: { token: "", host: "https://us.i.posthog.com" } }, { forbidden: true }]) {
    const telemetry = make(options)
    await telemetry.load()
    telemetry.capture("desktop_app_opened")
    await telemetry.flush()
    expect(telemetry.info()).toMatchObject({ enabled: false, token: "" })
  }
  expect(sent).toHaveLength(0)
  expect(make({ enabled: false }).available).toBe(true)
  expect(make({ forbidden: true }).available).toBe(false)
})

test("turning it off drops what waits", async () => {
  const telemetry = make()
  await telemetry.load()
  telemetry.capture("desktop_app_opened")
  telemetry.setEnabled(false)
  await telemetry.flush()
  expect(sent).toHaveLength(0)
  expect(telemetry.pending).toBe(false)
})
