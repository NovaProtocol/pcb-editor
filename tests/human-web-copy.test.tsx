// @vitest-environment jsdom
import { act, type ReactElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { addComponent, createProject } from "../src/model/ops"
import { CleanupButton } from "../src/panels/CleanupButton"
import { ExportDialog } from "../src/panels/ExportDialog"
import { OwnAiNotice } from "../src/panels/OwnAiNotice"
import { SakuraPill } from "../src/panels/SakuraPill"
import { CopilotSkeleton } from "../src/panels/CopilotSkeleton"
import { connectAgentBridge } from "../src/store/agentBridge"
import { projectApi } from "../src/store/projectStore"

// The web host's bridge mode hides hosted Sakura, managed AI, plans and credits from the editor controls.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const mount = (ui: ReactElement) => act(() => root.render(ui))
const bridgeOn = () => connectAgentBridge({ Panel: () => null, TopBar: () => null, open: () => {}, toggle: () => {} })

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  bridgeOn()
})
afterEach(() => {
  connectAgentBridge(null)
  act(() => root.unmount())
  host.remove()
  projectApi().close()
})

describe("human-first web editor copy", () => {
  it("shows the free Clean up control and no hosted AI or Pro wording under the agent bridge", () => {
    const placed = addComponent(createProject("Cleanup Board"), "resistor")
    projectApi().open(placed.project)
    mount(<CleanupButton />)
    const label = document.querySelector("button")?.getAttribute("aria-label")
    expect(label).toBe("Clean up")
    expect(document.body.textContent).not.toMatch(/Sakura|Pro\b|AI\b|credits/i)
    expect(document.body.textContent).not.toContain("Clean up with AI")
    // Open the preview too: the free plan hint must not come back inside the preview card.
    const clean = document.querySelector<HTMLButtonElement>('button[aria-label="Clean up"]')!
    act(() => void clean.dispatchEvent(new MouseEvent("click", { bubbles: true })))
    const preview = document.querySelector('[role="dialog"][aria-label="Clean up"]')
    expect(preview).toBeTruthy()
    expect(preview!.textContent).not.toMatch(/AI version on Pro|Sakura|Pro\b/i)
  })

  it("describes the project export file without accounts or account-owned models", () => {
    mount(<ExportDialog onClose={() => {}} onDone={() => {}} />)
    const project = document.querySelector('[data-format="project"]')!
    act(() => void project.dispatchEvent(new MouseEvent("click", { bubbles: true })))
    expect(document.body.textContent).toContain("another project or editor")
    expect(document.body.textContent).toContain("kept by the host")
    expect(document.body.textContent).not.toMatch(/account/i)
  })

  it("hides the hosted assistant pill, notice and loading skeleton on the agent bridge", () => {
    mount(
      <>
        <SakuraPill />
        <OwnAiNotice page="/docs/mcp" prompt="Use this" />
        <CopilotSkeleton />
      </>,
    )
    expect(document.body.textContent?.trim()).toBe("")
    expect(document.querySelector('[aria-label="Ask Sakura"]')).toBeNull()
    expect(document.querySelector('[aria-label="Bring your own AI"]')).toBeNull()
  })
})
