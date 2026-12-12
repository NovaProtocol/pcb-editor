// @vitest-environment jsdom
import { AUTO_CHOICE, REPLACED_MODELS } from "@cherryblossom/ai-models"
import { describe, expect, it } from "vitest"
import { attachmentKind, attachmentMessage, cutText, joinPages, MAX_FILE_CHARS, type Attachment } from "../src/ai/attachments"
import { chatTitle, parseChat, serializeChat } from "../src/ai/chatFile"
import { compactHistory } from "../src/ai/compact"
import type { ChatMessage } from "../src/ai/managedAi"
import { autoChoice, chooseModel, effortFor, thinkingFor } from "../src/ai/modelChoice"
import { OMITTED_ATTACHED, pictureMessage, pruneImages } from "../src/ai/vision/messages"
import { AUTO_MODEL, DEFAULT_SETTINGS, loadSettings } from "../src/store/settings"
import type { Entry } from "../src/store/copilotStore"

// Placeholders around Auto's own model, so the tests don't name the roster's.
const MODELS = ["vendor/first", AUTO_CHOICE.model, "vendor/strong"]

describe("Auto", () => {
  it("runs Auto's model at its effort, and on a plan without it the plan's first model", () => {
    expect(autoChoice(MODELS)).toEqual({ ...AUTO_CHOICE, auto: true })
    expect(autoChoice(["vendor/first", "vendor/strong"])).toEqual({ model: "vendor/first", effort: "medium", auto: true })
    expect(autoChoice([])).toBeNull()
  })

  it("runs the user's pick at its effort while the plan has it, and Auto otherwise", () => {
    expect(chooseModel(MODELS, { model: "vendor/strong", efforts: {} })).toEqual({ model: "vendor/strong", effort: "medium", auto: false })
    expect(chooseModel(MODELS, { model: "vendor/strong", efforts: { "vendor/strong": "high" } })).toEqual({ model: "vendor/strong", effort: "high", auto: false })
    expect(chooseModel(MODELS, { model: "vendor/retired", efforts: {} })).toEqual({ ...AUTO_CHOICE, auto: true })
    expect(chooseModel(MODELS, { model: AUTO_MODEL, efforts: {} })).toEqual({ ...AUTO_CHOICE, auto: true })
  })

  it("runs a model's default effort when the stored one isn't among the model's own", () => {
    expect(effortFor({ efforts: { "vendor/strong": "max" } }, "vendor/strong")).toBe("medium")
    // This build's stand-in roster offers every model low to high.
    expect(effortFor({ efforts: { "vendor/strong": "high" } }, "vendor/strong")).toBe("high")
  })

  it("sends every model its effort alone, with the proxy's whole ceiling for thinking and reply", () => {
    for (const effort of ["low", "medium", "high", "xhigh", "max"] as const) {
      // Never `reasoning.max_tokens`: the provider ignores a budget on Claude 5.5, which would then run at its default effort.
      expect(thinkingFor({ effort })).toEqual({ max_tokens: 64_000, reasoning: { effort } })
    }
  })

  it("is the default, and a model picked before Auto stays picked", () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ model: AUTO_MODEL, efforts: {} })
    const stored = (value: object) => {
      localStorage.setItem("cherryblossom:editor:settings", JSON.stringify(value))
      return loadSettings()
    }
    expect(stored({ model: null })).toMatchObject({ model: AUTO_MODEL })
    expect(stored({ model: MODELS[0], efforts: { [MODELS[1]]: "low", x: "turbo" } })).toMatchObject({ model: MODELS[0], efforts: { [MODELS[1]]: "low" } })
    // A pick saved for a retired model carries over to its replacement, effort and all, unless the replacement has its own.
    for (const [from, to] of Object.entries(REPLACED_MODELS)) {
      expect(stored({ model: from, efforts: { [from]: "high" } })).toMatchObject({ model: to, efforts: { [to]: "high" } })
      expect(stored({ model: from, efforts: { [from]: "high" } }).efforts).not.toHaveProperty(from)
      expect(stored({ model: to, efforts: { [to]: "low", [from]: "high" } }).efforts).toEqual({ [to]: "low" })
    }
    localStorage.removeItem("cherryblossom:editor:settings")
  })
})

describe("attachments", () => {
  const picture = (n: number) => ({ mediaType: "image/png" as const, base64: `iVBORw0KGgo${"A".repeat(n)}`, width: 10, height: 10, bytes: n })

  it("knows a picture, a PDF and a text file, and nothing else", () => {
    expect(attachmentKind({ name: "a.png", type: "image/png" })).toBe("image")
    expect(attachmentKind({ name: "shot", type: "image/webp" })).toBe("image")
    expect(attachmentKind({ name: "logo.svg", type: "image/svg+xml" })).toBeNull()
    expect(attachmentKind({ name: "TPS61023.PDF", type: "" })).toBe("pdf")
    expect(attachmentKind({ name: "bom.csv", type: "text/csv" })).toBe("text")
    expect(attachmentKind({ name: "board.kicad_pcb", type: "" })).toBe("text")
    expect(attachmentKind({ name: "firmware.bin", type: "application/octet-stream" })).toBeNull()
  })

  it("cuts a long file and says what it kept", () => {
    expect(cutText("short")).toEqual({ text: "short" })
    const long = Array.from({ length: 20_000 }, (_, i) => `line ${i}`).join("\n")
    const cut = cutText(long)
    expect(cut.text.length).toBeLessThanOrEqual(MAX_FILE_CHARS)
    expect(cut.text.endsWith("\n")).toBe(false)
    expect(cut.note).toMatch(/^the first [\d,]+ of [\d,]+ characters$/)
    expect(joinPages(["one", "two"], 2)).toEqual({ text: "[Page 1]\none\n\n[Page 2]\ntwo" })
    expect(joinPages(["a".repeat(40_000), "b".repeat(40_000)], 9)).toMatchObject({ note: "pages 1 to 1 of 9" })
  })

  it("keeps the pictures attached to the request under way, whatever look takes after them", () => {
    const attached = attachmentMessage([1, 2, 3].map((i): Attachment => ({ name: `p${i}.png`, kind: "image", image: picture(100) })))
    const history: ChatMessage[] = [{ role: "user", content: "build this" }, attached, pictureMessage([picture(100)]), pictureMessage([picture(100)]), pictureMessage([picture(100)])]
    pruneImages(history, 2, undefined, attached)
    const images = (m: ChatMessage) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === "image_url").length : 0)
    expect(history.map(images)).toEqual([0, 3, 0, 1, 1])
    // Unpinned, the user's picture is the oldest and goes first.
    const unpinned: ChatMessage[] = [{ role: "user", content: "build this" }, attachmentMessage([{ name: "p.png", kind: "image", image: picture(100) }]), pictureMessage([picture(100)]), pictureMessage([picture(100)])]
    pruneImages(unpinned, 2)
    expect(unpinned.map(images)).toEqual([0, 0, 1, 1])
  })

  it("leaves an older request's file text out once the chat is compacted", () => {
    const file = attachmentMessage([{ name: "spec.txt", kind: "text", text: "x".repeat(5_000) }])
    const history: ChatMessage[] = [
      { role: "user", content: "use this spec" },
      file,
      { role: "assistant", content: "Done." },
      { role: "user", content: "next" },
      { role: "assistant", content: "Ok." },
      { role: "user", content: "and next" },
      { role: "assistant", content: "Ok." },
    ]
    const { messages } = compactHistory(history)
    const parts = messages[1].content as { type: string; text: string }[]
    expect(parts[1].text).toBe("[The file spec.txt the user attached earlier, left out to keep the chat small. Ask the user to attach it again if you need it.]")
    const recent: ChatMessage[] = [{ role: "user", content: "use this spec" }, file, { role: "assistant", content: "Done." }]
    expect(compactHistory(recent).messages).toBe(recent)
  })

  it("is stored by name, without its picture, in the request it came with", () => {
    const entries: Entry[] = [
      { kind: "user", id: 1, text: "", attachments: [{ name: "sketch.png", kind: "image", preview: "data:image/jpeg;base64,AAAA" }, { name: "TPS61023.pdf", kind: "pdf", note: "pages 1 to 3 of 30" }] },
      { kind: "assistant", id: 2, text: "A boost converter." },
    ]
    const conversation = {
      id: "conv",
      messages: [
        { role: "user", content: "Look at the attached files." },
        attachmentMessage([
          { name: "sketch.png", kind: "image", image: picture(100) },
          { name: "TPS61023.pdf", kind: "pdf", text: "Boost converter", note: "pages 1 to 3 of 30" },
        ]),
        { role: "assistant", content: "A boost converter." },
      ] satisfies ChatMessage[],
    }
    const parts = serializeChat(entries, conversation)
    // A header and one request.
    expect(parts).toHaveLength(2)
    expect(parts[1]).not.toContain("base64")
    const read = parseChat(parts)!
    expect(read.entries[0]).toEqual({ kind: "user", id: 1, text: "", attachments: [{ name: "sketch.png", kind: "image" }, { name: "TPS61023.pdf", kind: "pdf", note: "pages 1 to 3 of 30" }] })
    const files = read.conversation.messages[1].content as { type: string; text: string }[]
    expect(files.map((p) => p.type)).toEqual(["text", "text", "text", "text"])
    // A picture the user attached is one look can't take again: the note says to ask for it.
    expect(files[2].text).toBe(OMITTED_ATTACHED)
    expect(chatTitle(entries)).toBe("sketch.png")
  })
})
