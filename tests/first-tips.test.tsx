// @vitest-environment jsdom
import { act, createRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createProject } from "../src/model/ops"
import { FirstTips } from "../src/panels/FirstTips"
import { connectAgentBridge } from "../src/store/agentBridge"
import { projectApi } from "../src/store/projectStore"
import { connectTips, tipsApi } from "../src/store/tips"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const bridgeOn = () => connectAgentBridge({ Panel: () => null, TopBar: () => null, open: () => {}, toggle: () => {} })

const showTips = () => {
  const area = createRef<HTMLDivElement>()
  act(() => root.render(<><div ref={area} /><FirstTips area={area} /></>))
}
const body = () => document.querySelector('[role="dialog"] p')?.textContent ?? ""
const click = (label: string) => {
  const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)
  act(() => void button!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
}

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  projectApi().open(createProject("Tips board"))
  connectAgentBridge(null)
  connectTips(false)
  tipsApi.start()
})
afterEach(() => {
  tipsApi.close()
  connectAgentBridge(null)
  connectTips(false)
  act(() => root.unmount())
  host.remove()
  projectApi().close()
})

describe("first-time tips copy", () => {
  it("points at the library without promising LCSC search", () => {
    showTips()
    expect(body()).toContain("Search the library or paste a part number")
    expect(document.body.textContent).not.toMatch(/LCSC/i)
  })

  it("uses the agent tip instead of Sakura on the web agent link", () => {
    bridgeOn()
    showTips()
    click("Next")
    click("Next")
    expect(document.body.textContent).toContain("Enable agents")
    expect(document.body.textContent).not.toMatch(/Sakura|Pro\b/i)
  })
})
