// @vitest-environment jsdom
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { connectManagedAi } from "../src/ai/managedAi"
import { createProject } from "../src/model/ops"
import type { CustomPartSpec } from "../src/model/types"
import { PinoutTrust, TrustActions } from "../src/panels/PinoutTrust"
import { connectAgentBridge } from "../src/store/agentBridge"
import { projectApi } from "../src/store/projectStore"

// The web host's human-first copy beside a part's pinout: no Sakura leftovers and grammatical
// "Checks won't report the difference" / "Checks and Sakura will stop reporting it" wording.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const mount = (ui: ReactElement) => act(() => root.render(ui))
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const bridgeOn = () => connectAgentBridge({ Panel: () => null, TopBar: () => null, open: () => {}, toggle: () => {} })

const spec = (source?: CustomPartSpec["source"]): CustomPartSpec => ({
  id: "part-1",
  name: "UJ20-C-V-G-SMT-P16-TR-66",
  description: "USB-C receptacle",
  category: "Connectors",
  refPrefix: "J",
  footprint: "sot563",
  pins: [
    { number: "1", name: "VBUS" },
    { number: "2", name: "GND" },
  ],
  props: { mpn: "UJ20-C-V-G-SMT-P16-TR-66" },
  ...(source && { source }),
})

const contradicted: CustomPartSpec["source"] = {
  pins: "memory",
  land: "memory",
  check: { at: "2026-11-02T00:00:00.000Z", lcsc: "C45343185", verdict: "contradicted", findings: ["pin 1 is VBUS there, GND here."] },
}

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  projectApi().open(createProject("Pinout Board"))
})
afterEach(() => {
  connectAgentBridge(null)
  connectManagedAi(null)
  act(() => root.unmount())
  host.remove()
  projectApi().close()
})

describe("pinout trust copy", () => {
  it("uses the bridge copy and tooltip when the web host has the temporary agent bridge", () => {
    const part = spec(contradicted)
    bridgeOn()
    mount(<TrustActions spec={part} onFix={() => {}} />)
    const checked = button("I checked this")!
    expect(checked.getAttribute("title")).toContain("Checks won't report the difference.")
    expect(checked.getAttribute("title")).not.toMatch(/stops|Sakura/)
    click(checked)
    expect(document.body.textContent).toContain("LCSC C45343185's drawing disagrees with this pinout. Marked checked, your pinout is kept, and Checks won't report the difference.")
    expect(document.body.textContent).not.toContain("Sakura")
  })

  it("keeps the desktop copy and tooltip when there is no bridge and managed AI is present", () => {
    connectAgentBridge(null)
    connectManagedAi({ getAccessToken: async () => "token-1" })
    const part = spec(contradicted)
    mount(<TrustActions spec={part} onFix={() => {}} />)
    const checked = button("I checked this")!
    expect(checked.getAttribute("title")).toContain("Checks and Sakura will stop reporting it.")
    expect(checked.getAttribute("title")).not.toContain("stops")
    click(checked)
    expect(document.body.textContent).toContain("Checks and Sakura will stop reporting it.")
  })

  it("shows a neutral memory source label and detail on the web bridge", () => {
    const part = spec({ pins: "memory", land: "memory", note: "Typed in by hand" })
    bridgeOn()
    mount(<PinoutTrust spec={part} />)
    expect(document.body.textContent).toContain("Pinout from memory")
    expect(document.body.textContent).not.toContain("Sakura")
    expect(document.querySelector('[data-testid="pinout-trust"] span')?.getAttribute("title")).toBe("Typed in by hand")
  })
})
