import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { saveWindows, takeWindows, type OpenWindow } from "../main/reopen"

let dir: string
let file: string

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "cb-reopen-"))
  file = path.join(dir, "reopen.json")
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const window = (page: string, state: OpenWindow["state"] = "normal"): OpenWindow => ({ path: page, bounds: { x: -200, y: 40, width: 1200, height: 800 }, state })

test("a restart's windows open again once: the start after that opens the dashboard", () => {
  const windows = [window("/p/abc?view=pcb"), window("/cloud/p/def", "fullscreen")]
  saveWindows(file, windows)
  expect(takeWindows(file)).toEqual(windows)
  expect(existsSync(file)).toBe(false)
  expect(takeWindows(file)).toEqual([])
})

test("left behind by an update that didn't install, they don't open a day later", () => {
  saveWindows(file, [window("/p/abc")], Date.now() - 24 * 60 * 60 * 1000)
  expect(takeWindows(file)).toEqual([])
  expect(existsSync(file)).toBe(false)
})

test("a file that isn't what was written opens nothing, and only pages of the app are opened", () => {
  writeFileSync(file, "not json")
  expect(takeWindows(file)).toEqual([])
  expect(existsSync(file)).toBe(false)
  writeFileSync(file, JSON.stringify({ savedAt: Date.now(), windows: [null, { path: "/p/abc" }, { ...window("/p/abc"), path: "https://example.test/" }, window("/p/ok")] }))
  expect(takeWindows(file)).toEqual([window("/p/ok")])
})

test("a folder that can't be written is no reason not to quit", () => {
  expect(() => saveWindows(path.join(dir, "missing", "reopen.json"), [window("/")])).not.toThrow()
})
