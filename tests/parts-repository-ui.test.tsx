// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { customPartId } from "../src/model/customParts"
import { fileModel, setModel } from "../src/model/models3d"
import { createProject } from "../src/model/ops"
import { parseRepositoryEntry, type RepositoryPartEntry } from "../src/model/partsRepository"
import type { CustomPartSpec } from "../src/model/types"
import { LibraryPanel } from "../src/panels/LibraryPanel"
import { PartEditor } from "../src/panels/PartEditor"
import { projectApi } from "../src/store/projectStore"
import { connectPartsRepository, usePartsRepository, type PartsRepositorySource } from "../src/store/partsRepository"
import { uiApi } from "../src/store/uiStore"

// The shared parts repository in the browser: its library group, management dialog and the Part
// editor's Save to repository action, against a host repository source in memory.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BASE: Omit<CustomPartSpec, "id"> = {
  name: "Repository Sensor",
  description: "Shared temperature sensor",
  category: "Modules",
  refPrefix: "U",
  footprint: "sot23_5",
  pins: Array.from({ length: 5 }, (_, i) => ({ number: String(i + 1), name: `P${i + 1}`, kind: "passive" as const })),
  props: { mpn: "SHT45" },
}
const REPO: CustomPartSpec = { id: customPartId(BASE), ...BASE }
const MODEL = fileModel("d".repeat(64), "repo-sensor.glb", "glb")
const entry = (): RepositoryPartEntry => parseRepositoryEntry({ id: REPO.id, spec: REPO, model: MODEL })

let root: Root
let host: HTMLElement
const render = () =>
  act(() =>
    root.render(
      <>
        <LibraryPanel />
        <PartEditor />
      </>,
    ),
  )
const text = () => document.body.textContent ?? ""
const byLabel = <T extends HTMLElement = HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)
const button = (name: string | RegExp) =>
  [...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")))
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}
const live = () => projectApi().project!

function source(initial: RepositoryPartEntry[]) {
  let entries = initial
  const calls = { saved: [] as RepositoryPartEntry[], removed: [] as string[] }
  const repo: PartsRepositorySource = {
    list: async () => entries,
    save: async (next) => {
      calls.saved.push(next)
      entries = [...entries.filter((e) => e.id !== next.id), next]
      return next
    },
    remove: async (id) => {
      calls.removed.push(id)
      entries = entries.filter((e) => e.id !== id)
    },
  }
  return { repo, calls }
}

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  projectApi().open({ ...createProject("repository ui"), parts: [REPO] })
  connectPartsRepository(null)
  uiApi().openPartEditor(null)
  uiApi().stopPlacing()
  uiApi().clearNotice()
})

afterEach(() => {
  connectPartsRepository(null)
  uiApi().stopPlacing()
  act(() => root.unmount())
  host.remove()
})

describe("the shared parts repository in the editor", () => {
  it("lists its parts in the panel and dialog, and places one into the project with its model", async () => {
    const { repo } = source([entry()])
    // Start from a project with no copy of the repository part.
    projectApi().open(createProject("empty"))
    connectPartsRepository(repo)
    await flush()
    render()
    expect(text()).toContain("Parts repository")
    expect(button(/^Parts repository/)).toBeTruthy()
    const group = [...document.querySelectorAll("h3")].find((h) => /Parts repository/.test(h.textContent ?? ""))
    expect(group).toBeTruthy()
    click(button(/^Parts repository/))
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
    expect(text()).toContain("Repository Sensor")
    expect(text()).toContain("sot23_5")
    expect(text()).toContain("repo-sensor.glb")
    click(button("Place"))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(live().parts?.some((p) => p.id === REPO.id)).toBe(true)
    expect(live().models?.some((m) => m.part === REPO.id && m.model.id === MODEL.id)).toBe(true)
    expect(uiApi().placing?.partId).toBe(REPO.id)
  })

  it("adds a project part to the repository, then removes it after confirmation", async () => {
    const ldoBase: Omit<CustomPartSpec, "id"> = { ...BASE, name: "Project LDO", footprint: "sot23_5", props: { mpn: "TPS7A02" } }
    const ldo: CustomPartSpec = { id: customPartId(ldoBase), ...ldoBase }
    projectApi().open(setModel({ ...createProject("add repo"), parts: [ldo] }, ldo.id, ldo.footprint, fileModel("f".repeat(64), "ldo.step", "step")))
    const { repo, calls } = source([])
    connectPartsRepository(repo)
    await flush()
    render()
    click(button(/^Parts repository/))
    click(button("Add"))
    await flush()
    expect(calls.saved).toHaveLength(1)
    expect(calls.saved[0]).toMatchObject({ id: ldo.id, spec: { name: "Project LDO", footprint: "sot23_5" }, model: { id: "f".repeat(64), name: "ldo.step" } })
    expect(usePartsRepository.getState().entries.map((e) => e.id)).toContain(ldo.id)
    // Removing asks first, then calls the source.
    click(byLabel(`Remove ${ldo.name} from repository`))
    expect(calls.removed).toEqual([])
    click(button("Remove"))
    await flush()
    expect(calls.removed).toEqual([ldo.id])
    expect(usePartsRepository.getState().entries).toEqual([])
  })

  it("saves the edited part and its 3D model from the Part editor", async () => {
    const step = fileModel("f".repeat(64), "ldo.step", "step")
    projectApi().open(setModel({ ...createProject("editor repo"), parts: [REPO] }, REPO.id, REPO.footprint, step))
    const { repo, calls } = source([])
    connectPartsRepository(repo)
    await flush()
    render()
    click(byLabel(`Edit ${REPO.name}`))
    expect(button("Save to repository")).toBeTruthy()
    click(button("Save to repository"))
    await flush()
    expect(calls.saved).toHaveLength(1)
    expect(calls.saved[0]).toMatchObject({ id: REPO.id, spec: { name: "Repository Sensor" }, model: { id: step.id, name: "ldo.step" } })
    expect(uiApi().notice?.text).toMatch(/saved to the parts repository/)
  })

  it("shows a source error in the dialog without pretending a part was added", async () => {
    projectApi().open({ ...createProject("failing repo"), parts: [REPO] })
    connectPartsRepository({
      list: async () => [],
      save: async () => {
        throw new Error("Repository refused the part.")
      },
      remove: async () => {},
    })
    await flush()
    render()
    click(button(/^Parts repository/))
    click(button("Add"))
    await flush()
    expect(text()).toContain("Repository refused the part.")
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  })
})
