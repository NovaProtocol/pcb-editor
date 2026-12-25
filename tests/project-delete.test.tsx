// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { connectAgents, type AgentSource, type ChatFolder } from "../src/ai/agents"
import { ConfirmDelete } from "../src/pages/Dashboard"
import { removeStoredProject } from "../src/store/projectActions"
import type { ProjectStorage, StoredProjectSummary } from "../src/store/storage"

// Deleting a project where the host runs the user's own agents (the desktop app): the folders they worked in for its
// chats can go to the Trash with it.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const folders: Record<string, ChatFolder[]> = {
  lamp: [
    { path: "~/.cherryblossom/chats/2026-12-16-a-blinky-board-0000000a", items: 3 },
    { path: "~/.cherryblossom/chats/2026-12-16-route-it-0000000b", items: 1 },
  ],
}
const forgetProject = vi.fn()
const source: AgentSource = { watch: () => () => {}, refresh: () => {}, run: async () => {}, projectFolders: async (project) => folders[project] ?? [], forgetProject }
const meta = (id: string): StoredProjectSummary => ({ id, name: "Desk lamp", description: "", componentCount: 4, createdAt: 1, updatedAt: 1 })

let root: Root
let host: HTMLElement
beforeEach(() => {
  connectAgents(source)
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  connectAgents(null)
  vi.clearAllMocks()
})

/** The dialog for a project, once the host said what its chats' folders hold. */
async function open(id: string) {
  const onConfirm = vi.fn()
  await act(async () => root.render(<ConfirmDelete meta={meta(id)} location="folder" onCancel={() => {}} onConfirm={onConfirm} />))
  return onConfirm
}
const confirm = () => act(() => void [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Delete project"))!.click())

describe("deleting a project", () => {
  it("says a server-host delete is permanent and offers a download first, without Trash wording", async () => {
    connectAgents(null)
    const onConfirm = vi.fn()
    const onDownload = vi.fn()
    await act(async () => root.render(<ConfirmDelete meta={meta("lamp")} location="server" onCancel={() => {}} onConfirm={onConfirm} onDownload={onDownload} />))
    expect(host.textContent).toContain("It is permanently deleted from this server and can't be brought back.")
    expect(host.textContent).toContain("Download the project file first to keep a copy.")
    expect(host.textContent).not.toMatch(/trash|projects folder/i)
    const download = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Download project file"))!
    act(() => void download.click())
    expect(onDownload).toHaveBeenCalledTimes(1)
    confirm()
    expect(onConfirm).toHaveBeenCalledWith({ chatFolders: false })
  })

  it("keeps the desktop folder's Trash wording where the file really goes to the Trash", async () => {
    await act(async () => root.render(<ConfirmDelete meta={meta("lamp")} location="folder" onCancel={() => {}} onConfirm={() => {}} />))
    expect(host.textContent).toContain("Its file is moved from your projects folder to the trash.")
  })

  it("asks whether its chats' folders go to the Trash too, ticked", async () => {
    const onConfirm = await open("lamp")
    const label = host.querySelector("label")!
    expect(label.textContent).toBe("Also move its chats' folders to the Trash(2 folders, 4 items)")
    expect(label.title).toBe("~/.cherryblossom/chats/2026-12-16-a-blinky-board-0000000a\n~/.cherryblossom/chats/2026-12-16-route-it-0000000b")
    expect(label.querySelector("input")!.checked).toBe(true)
    confirm()
    expect(onConfirm).toHaveBeenCalledWith({ chatFolders: true })
  })

  it("keeps them when the box is unticked", async () => {
    const onConfirm = await open("lamp")
    act(() => host.querySelector("input")!.click())
    confirm()
    expect(onConfirm).toHaveBeenCalledWith({ chatFolders: false })
  })

  it("asks nothing more when its chats left nothing", async () => {
    const onConfirm = await open("empty")
    expect(host.querySelector("label")).toBeNull()
    confirm()
    expect(onConfirm).toHaveBeenCalledWith({ chatFolders: false })
  })

  it("has the agents forget its chats once it is deleted, and not when it couldn't be", async () => {
    const storage = { remove: vi.fn(async () => {}) } as unknown as ProjectStorage
    await removeStoredProject(storage, "lamp", { chatFolders: true })
    expect(forgetProject).toHaveBeenCalledWith("lamp", { folders: true })
    await removeStoredProject(storage, "other")
    expect(forgetProject).toHaveBeenLastCalledWith("other", { folders: false })

    forgetProject.mockClear()
    const refusing = { remove: vi.fn(async () => Promise.reject(new Error("offline"))) } as unknown as ProjectStorage
    await expect(removeStoredProject(refusing, "lamp", { chatFolders: true })).rejects.toThrow("offline")
    expect(forgetProject).not.toHaveBeenCalled()
  })
})
