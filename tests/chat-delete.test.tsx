// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { connectAgents, type AgentSource, type ChatFolder } from "../src/ai/agents"
import { ChatHistory } from "../src/panels/CopilotPanel"
import { useCopilot } from "../src/store/copilotStore"

// Deleting a chat in the history, where the host runs the user's own agents (the desktop app): a chat whose
// folder they left something in asks whether that goes to the Trash too.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const folders: Record<string, ChatFolder> = {
  made: { path: "~/.cherryblossom/chats/2026-12-16-a-blinky-board-0000made", items: 3 },
  empty: { path: "~/.cherryblossom/chats/2026-12-16-000empty", items: 0 },
}
const source: AgentSource = { watch: () => () => {}, refresh: () => {}, run: async () => {}, chatFolder: async (chat) => folders[chat] ?? null }
const deleteChat = vi.fn(async () => {})
const original = useCopilot.getState().deleteChat

let root: Root
let host: HTMLElement
beforeEach(() => {
  connectAgents(source)
  deleteChat.mockClear()
  const chat = (id: string, title: string) => ({ id, title, createdAt: 1, updatedAt: 1 })
  useCopilot.setState({ chats: { p: [chat("made", "A blinky board"), chat("empty", "Just a question"), chat("none", "Sakura's")] }, runningChat: null, deleteChat })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(<ChatHistory projectId="p" activeChat={null} onPick={() => {}} />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  connectAgents(null)
  useCopilot.setState({ deleteChat: original })
})

const row = (title: string) => [...host.querySelectorAll("li")].find((li) => li.textContent?.includes(title))!
/** Press the chat's bin, and wait for the host to say what its folder holds. */
async function startDeleting(title: string) {
  await act(async () => (row(title).querySelector("button[aria-label='Delete chat']") as HTMLElement).click())
}
const press = (el: Element | null | undefined) => act(() => void (el as HTMLElement).click())
const deleteButton = (title: string) => [...row(title).querySelectorAll("button")].find((b) => b.textContent === "Delete")

describe("deleting a chat", () => {
  it("asks whether its folder goes to the Trash too, ticked, when the agents left something in it", async () => {
    await startDeleting("A blinky board")
    const label = row("A blinky board").querySelector("label")!
    expect(label.textContent).toBe("Also move its folder to the Trash(3 items)")
    expect(label.title).toBe("~/.cherryblossom/chats/2026-12-16-a-blinky-board-0000made")
    expect(label.querySelector("input")!.checked).toBe(true)
    press(deleteButton("A blinky board"))
    expect(deleteChat).toHaveBeenCalledWith("p", "made", { folder: true })
  })

  it("keeps the folder when the box is unticked", async () => {
    await startDeleting("A blinky board")
    press(row("A blinky board").querySelector("input"))
    expect(row("A blinky board").querySelector("input")!.checked).toBe(false)
    press(deleteButton("A blinky board"))
    expect(deleteChat).toHaveBeenCalledWith("p", "made", { folder: false })
  })

  it("asks nothing more for a chat with an empty folder, or none", async () => {
    for (const [title, id] of [
      ["Just a question", "empty"],
      ["Sakura's", "none"],
    ]) {
      await startDeleting(title)
      expect(row(title).querySelector("label")).toBeNull()
      press(deleteButton(title))
      expect(deleteChat).toHaveBeenLastCalledWith("p", id, { folder: false })
    }
  })

  it("asks again, ticked, the next time", async () => {
    await startDeleting("A blinky board")
    press(row("A blinky board").querySelector("input"))
    await act(async () => (deleteButton("A blinky board") as HTMLElement).dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body })))
    expect(deleteButton("A blinky board")).toBeUndefined()
    await startDeleting("A blinky board")
    expect(row("A blinky board").querySelector("input")!.checked).toBe(true)
  })
})
