import { registerBrowserRenderer } from "../../src/ai/vision/encode"
import { useScopeStorage, type Scope } from "../../src/model/scope"
import { registerBrowserSimEngine } from "../../src/sim/engine"
import { browserModelFiles, connectModelFiles } from "../../src/store/modelFiles"
import { connectPartModels } from "../../src/store/partModels"
import { callTool, type CallHost } from "../mcp/calls"
import { desktopPartModels } from "./partModels"
import "./desktop.css"

// The hidden window the MCP server's tool calls run in (`main/toolRunner.ts`): the editor's code on
// a page, with no editor shown. `look` draws on this page, as Sakura's does in the editor's.

registerBrowserRenderer(async () => (await import("../../src/ai/vision/browserRenderer")).browserRenderer)
// `simulate`'s ngspice, in a Web Worker of this page, loaded the first time a circuit is simulated.
registerBrowserSimEngine(async () => (await import("../../src/sim/browserEngine")).browserSimEngine)
// The 3D model files the user added, and KiCad's, which `look`'s 3D board and the STEP export read.
connectModelFiles(browserModelFiles())
connectPartModels(desktopPartModels(window.desktop.models))

/**
 * Scopes for one call at a time: the main process sends the next call only once this one has
 * answered, so the scope a call runs in is the page's until it ends.
 */
let current: Scope | undefined
useScopeStorage({
  getStore: () => current,
  run(store, fn) {
    current = store
    let result
    try {
      result = fn()
    } catch (error) {
      current = undefined
      throw error
    }
    if (result instanceof Promise) void result.finally(() => current === store && (current = undefined)).catch(() => {})
    else current = undefined
    return result
  },
})

const desktop = window.desktop
const host: CallHost = {
  projects: desktop.projects,
  projectUrl: (id) => `cherryblossom://p/${id}`,
  saveExport: (name, bytes) => desktop.tools.saveExport(name, bytes),
}

const running = new Map<number, AbortController>()
desktop.tools.onCancel((id) => running.get(id)?.abort())
desktop.tools.onCall(async ({ id, name, args }) => {
  const controller = new AbortController()
  running.set(id, controller)
  try {
    return await callTool(host, name, args, controller.signal)
  } finally {
    running.delete(id)
  }
})
