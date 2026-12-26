// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { CachedDigiKeyProduct, DigiKeySearchResponse, DigiKeyStatus } from "../src/model/digikey"
import { customPartId } from "../src/model/customParts"
import { fileModel, setModel } from "../src/model/models3d"
import { createProject } from "../src/model/ops"
import { parseRepositoryEntry, type RepositoryPartEntry } from "../src/model/partsRepository"
import type { CustomPartSpec } from "../src/model/types"
import { LibraryPanel } from "../src/panels/LibraryPanel"
import { PartEditor } from "../src/panels/PartEditor"
import { connectDigiKeySource, type DigiKeySource } from "../src/store/digikey"
import { projectApi, useProjectStore } from "../src/store/projectStore"
import { connectPartsRepository, usePartsRepository, type PartsRepositorySource } from "../src/store/partsRepository"
import { uiApi } from "../src/store/uiStore"

// The shared parts repository in the browser: its library group, management dialog and the Part
// editor's Save to repository action, against a host repository source in memory.

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SHA = "a".repeat(64)
const PN_SHT = "296-SHT45-ND"
const PN_LDO = "296-LDO-ND"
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
const link = (partNumber = PN_SHT, mpn = "SHT45") => ({
  partNumber,
  mpn,
  manufacturer: "Sensirion",
  query: mpn,
  linkedAt: 1000,
  recheckedAt: 2000,
  datasheetSha256: SHA,
  productUrl: `https://www.digikey.com/en/products/detail/x/${partNumber}`,
  datasheetUrl: "https://example.test/sht45.pdf",
  lastError: null,
})

const known: Record<string, { partNumber: string; mpn: string; manufacturer: string }> = {
  SHT45: { partNumber: PN_SHT, mpn: "SHT45", manufacturer: "Sensirion" },
  TPS7A02: { partNumber: PN_LDO, mpn: "TPS7A02", manufacturer: "Texas Instruments" },
}
const productFor = (partNumber: string): CachedDigiKeyProduct => {
  const found = Object.values(known).find((item) => item.partNumber === partNumber) ?? { partNumber, mpn: "SHT45", manufacturer: "Sensirion" }
  return {
    version: 1,
    source: "digikey",
    partNumber,
    mpn: found.mpn,
    manufacturer: found.manufacturer,
    description: "Digital humidity and temperature sensor",
    productUrl: `https://www.digikey.com/en/products/detail/x/${partNumber}`,
    package: "8-VFDFN",
    supplierDevicePackage: "8-DFN",
    footprint: "8-DFN",
    pinCount: 8,
    mountingType: "Surface Mount",
    dimensions: { lengthMm: null, widthMm: null, heightMm: null, raw: null },
    parameters: [],
    priceBreaks: [{ quantity: 1, unitPriceUsd: 1.23, currency: "USD" }],
    currency: "USD",
    stock: 42,
    datasheet: {
      sourceUrl: "https://example.test/sht45.pdf",
      sha256: SHA,
      bytes: 10,
      contentType: "application/pdf",
      fileName: "sht45.pdf",
      cachePath: `digikey/cache.sqlite#datasheets/${SHA}.pdf`,
      fetchedAt: 1,
      status: "cached",
    },
    fetchedAt: 1,
    checkedAt: 1,
    lastError: null,
  }
}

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
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")))
const formDialog = () => document.querySelector<HTMLElement>('[aria-labelledby="repository-form-title"]')
const inForm = <T extends HTMLElement = HTMLElement>(label: string) => formDialog()?.querySelector<T>(`[aria-label="${label}"]`) ?? null
const formButton = (name: string | RegExp) =>
  [...(formDialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => (typeof name === "string" ? b.textContent?.trim() === name : name.test(b.textContent ?? "")))
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })))
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(el, value)
  el.dispatchEvent(new Event("input", { bubbles: true }))
}
const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await flush()
  expect(ok(), document.body.textContent ?? "").toBe(true)
}
const live = () => projectApi().project!

type LinkBody = { query?: string; partNumber?: string | null; recheck?: boolean; entry?: RepositoryPartEntry }

function fixture(initial: RepositoryPartEntry[]) {
  let entries = initial
  const calls = {
    saved: [] as RepositoryPartEntry[],
    removed: [] as string[],
    link: [] as [string, LinkBody][],
    search: [] as string[],
    product: [] as string[],
  }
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
  const status: DigiKeyStatus = {
    configured: true,
    tokenCached: true,
    tokenExpiresAt: Date.now() + 60_000,
    partCacheCount: 1,
    searchCacheCount: 0,
    datasheetCacheCount: 1,
    lastError: null,
  }
  const fx = {
    repo,
    digikey: undefined as unknown as DigiKeySource,
    calls,
    productFails: false,
    linkImpl: undefined as undefined | ((id: string, body: LinkBody) => Promise<{ entry: RepositoryPartEntry; product: CachedDigiKeyProduct; created: boolean; cached: boolean }>),
    searchImpl: undefined as undefined | ((query: string) => Promise<DigiKeySearchResponse>),
  }
  const digikey: DigiKeySource = {
    status: async () => status,
    search: async (query, _options) => {
      calls.search.push(query)
      if (fx.searchImpl) return fx.searchImpl(query)
      const normalized = query.trim().toUpperCase()
      const found = known[normalized]
      const results = found
        ? [
            {
              partNumber: found.partNumber,
              mpn: found.mpn,
              manufacturer: found.manufacturer,
              description: "Digital humidity and temperature sensor",
              package: "8-VFDFN",
              pinCount: 8,
              stock: 42,
              unitPriceUsd: 1.23,
              priceBreaks: [{ quantity: 1, unitPriceUsd: 1.23, currency: "USD" as const }],
              datasheetAvailable: true,
              productUrl: `https://www.digikey.com/en/products/detail/x/${found.partNumber}`,
            },
          ]
        : []
      return { query, normalizedQuery: normalized, results, cached: true, fetchedAt: 1, stale: false, warning: null }
    },
    product: async (partNumber) => {
      calls.product.push(partNumber)
      if (fx.productFails) throw new Error("DigiKey didn't answer.")
      return { product: productFor(partNumber), cached: true, stale: false, warning: null }
    },
    linkPart: async (id, body) => {
      calls.link.push([id, body])
      if (fx.linkImpl) return fx.linkImpl(id, body)
      const current = entries.find((e) => e.id === id) ?? body.entry ?? entry()
      const base = body.entry ? { ...body.entry } : { ...current }
      const partNumber = body.partNumber ?? current.digikey?.partNumber ?? PN_SHT
      const nextLink = current.digikey && !body.partNumber && !body.query ? current.digikey : link(partNumber, productFor(partNumber).mpn)
      const updated: RepositoryPartEntry = { ...base, id, spec: { ...base.spec, id }, digikey: nextLink }
      entries = [...entries.filter((e) => e.id !== id), updated]
      return { entry: updated, product: productFor(partNumber), created: !current.digikey, cached: true }
    },
    recheckPart: async (id) => {
      const current = entries.find((e) => e.id === id) ?? entry()
      return { entry: current, product: productFor(current.digikey?.partNumber ?? PN_SHT), stale: false, warning: null }
    },
    unlinkPart: async (id) => {
      const current = entries.find((e) => e.id === id) ?? entry()
      const next = parseRepositoryEntry({ id: current.id, spec: current.spec })
      entries = entries.map((e) => (e.id === id ? next : e))
      return { entry: next }
    },
    recheckBatch: async (ids) => ({
      results: ids.map((id) => ({ repositoryPartId: id, status: "refreshed" as const, product: productFor(PN_SHT) })),
      refreshed: ids.length,
      failed: 0,
      unlinked: 0,
    }),
    relinkParts: async () => ({ results: [], linked: 0, already: 0, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 }),
    relinkBoard: async () => ({ saved: 0, savedIds: [], results: [], linked: 0, ambiguous: 0, notFound: 0, noMpn: 0, failed: 0 }),
    datasheetUrl: (sha) => `/api/digikey/datasheets/${sha}.pdf`,
  }
  fx.digikey = digikey
  return fx
}

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  projectApi().open({ ...createProject("repository ui"), parts: [REPO] })
  connectPartsRepository(null)
  connectDigiKeySource(null)
  uiApi().openPartEditor(null)
  uiApi().stopPlacing()
  uiApi().clearNotice()
  useProjectStore.setState({ role: "editor" })
})

afterEach(() => {
  connectDigiKeySource(null)
  connectPartsRepository(null)
  uiApi().stopPlacing()
  act(() => root.unmount())
  host.remove()
})

describe("the shared parts repository in the editor", () => {
  it("lists its parts in the panel and dialog, and places one into the project with its model", async () => {
    const { repo } = fixture([entry()])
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

  it("adds a project part to the repository through the DigiKey form, then removes it after confirmation", async () => {
    const ldoBase: Omit<CustomPartSpec, "id"> = { ...BASE, name: "Project LDO", footprint: "sot23_5", props: { mpn: "TPS7A02" } }
    const ldo: CustomPartSpec = { id: customPartId(ldoBase), ...ldoBase }
    projectApi().open(setModel({ ...createProject("add repo"), parts: [ldo] }, ldo.id, ldo.footprint, fileModel("f".repeat(64), "ldo.step", "step")))
    const { repo, digikey, calls } = fixture([])
    connectPartsRepository(repo)
    connectDigiKeySource(digikey)
    await flush()
    render()
    click(button(/^Parts repository/))
    click(button("Add"))
    await until(() => text().includes("Add to parts repository"))
    expect(text()).toContain("Base part")
    expect(text()).toContain("sot23_5")
    click(formButton("Search DigiKey"))
    await until(() => text().includes(PN_LDO))
    const addButton = formButton("Add to repository") as HTMLButtonElement
    expect(addButton.disabled).toBe(false)
    click(addButton)
    await flush()
    expect(calls.link).toHaveLength(1)
    const [savedId, body] = calls.link[0]
    expect(savedId).toBe(ldo.id)
    expect(body.partNumber).toBe(PN_LDO)
    expect(body.entry).toMatchObject({
      id: ldo.id,
      spec: { name: "Project LDO", footprint: "sot23_5", props: { mpn: "TPS7A02", manufacturer: "Texas Instruments", package: "8-DFN" } },
      model: { id: "f".repeat(64), name: "ldo.step" },
    })
    expect(usePartsRepository.getState().entries.map((e) => e.id)).toContain(ldo.id)
    expect(uiApi().notice?.text).toMatch(/Project LDO saved to the parts repository/)
    click(byLabel(`Remove ${ldo.name} from repository`))
    expect(calls.removed).toEqual([])
    click(button("Remove"))
    await flush()
    expect(calls.removed).toEqual([ldo.id])
    expect(usePartsRepository.getState().entries).toEqual([])
  })

  it("saves the edited part and its 3D model from the Part editor through the same form", async () => {
    const step = fileModel("f".repeat(64), "ldo.step", "step")
    projectApi().open(setModel({ ...createProject("editor repo"), parts: [REPO] }, REPO.id, REPO.footprint, step))
    const { repo, digikey, calls } = fixture([])
    connectPartsRepository(repo)
    connectDigiKeySource(digikey)
    await flush()
    render()
    click(byLabel(`Edit ${REPO.name}`))
    expect(button("Save to repository")).toBeTruthy()
    click(button("Save to repository"))
    await until(() => text().includes("Add to parts repository"))
    click(formButton("Search DigiKey"))
    await until(() => text().includes(PN_SHT))
    const desc = inForm<HTMLTextAreaElement>("Description")!
    act(() => type(desc, "Edited from the editor"))
    click(formButton("Add to repository"))
    await flush()
    expect(calls.link).toHaveLength(1)
    expect(calls.link[0][1].entry).toMatchObject({ id: REPO.id, spec: { name: "Repository Sensor", description: "Edited from the editor" }, model: { id: step.id, name: "ldo.step" } })
    expect(uiApi().notice?.text).toMatch(/saved to the parts repository/)
  })

  it("keeps Update in repository for an enriched entry whose spec id matches and saves under its id", async () => {
    const customId = "custom_part-abc"
    const custom: CustomPartSpec = { ...REPO, id: customId }
    const repoEntry = parseRepositoryEntry({ id: customId, spec: custom, ...(MODEL ? { model: MODEL } : {}) })
    projectApi().open({ ...createProject("enriched repo"), parts: [custom] })
    const { repo, digikey, calls } = fixture([repoEntry])
    connectPartsRepository(repo)
    connectDigiKeySource(digikey)
    await flush()
    render()
    click(byLabel(`Edit ${custom.name}`))
    expect(button("Update in repository")).toBeTruthy()
    click(button("Update in repository"))
    await until(() => text().includes("Update in parts repository"))
    expect(button("Save without DigiKey link")).toBeTruthy()
    act(() => type(inForm<HTMLTextAreaElement>("Description")!, "Edited under existing id"))
    click(formButton("Save without DigiKey link"))
    await flush()
    expect(calls.saved).toHaveLength(1)
    expect(calls.saved[0].id).toBe(customId)
    expect(calls.saved[0].spec.id).toBe(customId)
    expect(calls.saved[0].spec.description).toBe("Edited under existing id")
    expect(usePartsRepository.getState().entries.map((e) => e.id)).toEqual([customId])
  })

  it("updates an offline linked entry matched by spec.id under its existing id without a duplicate", async () => {
    const customId = "custom_part-linked"
    const custom: CustomPartSpec = { ...REPO, id: customId }
    const repoEntry = parseRepositoryEntry({
      id: customId,
      spec: custom,
      ...(MODEL ? { model: MODEL } : {}),
      digikey: link(),
    })
    projectApi().open({ ...createProject("enriched linked repo"), parts: [custom] })
    const fx = fixture([repoEntry])
    fx.productFails = true
    connectPartsRepository(fx.repo)
    connectDigiKeySource(fx.digikey)
    await flush()
    render()
    click(byLabel(`Edit ${custom.name}`))
    expect(button("Update in repository")).toBeTruthy()
    click(button("Update in repository"))
    await until(() => text().includes("Update in parts repository"))
    expect(button("Save without DigiKey link")).toBeUndefined()
    act(() => type(inForm<HTMLTextAreaElement>("Description")!, "Offline linked edit"))
    click(formButton("Update in repository"))
    await flush()
    expect(fx.calls.link).toHaveLength(1)
    expect(fx.calls.link[0][0]).toBe(customId)
    expect(fx.calls.link[0][1].entry?.id).toBe(customId)
    expect(fx.calls.link[0][1].entry?.spec.id).toBe(customId)
    expect(fx.calls.link[0][1].entry?.spec.description).toBe("Offline linked edit")
    expect(fx.calls.link[0][1].partNumber).toBeUndefined()
    expect(fx.calls.saved).toEqual([])
    expect(usePartsRepository.getState().entries.map((e) => e.id)).toEqual([customId])
    expect(usePartsRepository.getState().entries[0].digikey?.partNumber).toBe(PN_SHT)
  })

  it("updates an unlinked repository entry without a link, then matches and saves it linked", async () => {
    const { repo, digikey, calls } = fixture([entry()])
    connectPartsRepository(repo)
    connectDigiKeySource(digikey)
    await flush()
    render()
    click(button(/^Parts repository/))
    click(button("Update"))
    await until(() => text().includes("Update in parts repository"))
    expect(button("Save without DigiKey link")).toBeTruthy()
    const desc = inForm<HTMLTextAreaElement>("Description")!
    act(() => type(desc, "Plain edit"))
    click(formButton("Save without DigiKey link"))
    await flush()
    expect(calls.saved).toHaveLength(1)
    expect(calls.saved[0].digikey).toBeUndefined()
    expect(calls.saved[0].spec.description).toBe("Plain edit")
    expect(usePartsRepository.getState().entries[0].digikey).toBeUndefined()
    click(button("Update"))
    await until(() => text().includes("Update in parts repository"))
    click(formButton("Search DigiKey"))
    await until(() => text().includes(PN_SHT))
    await until(() => !(formButton("Update in repository") as HTMLButtonElement).disabled)
    click(formButton("Update in repository"))
    await flush()
    expect(calls.link).toHaveLength(1)
    expect(calls.link[0][1].partNumber).toBe(PN_SHT)
    expect(calls.link[0][1].entry?.spec.props).toMatchObject({ mpn: "SHT45", manufacturer: "Sensirion", package: "8-DFN" })
    expect(usePartsRepository.getState().entries[0].digikey?.partNumber).toBe(PN_SHT)
  })

  it("saves an existing linked entry offline with the entry only and keeps its link", async () => {
    const linked = () => parseRepositoryEntry({ id: REPO.id, spec: REPO, digikey: link() })
    const fx = fixture([linked()])
    fx.productFails = true
    connectPartsRepository(fx.repo)
    connectDigiKeySource(fx.digikey)
    await flush()
    render()
    click(button(/^Parts repository/))
    click(button("Update"))
    await until(() => text().includes("Update in parts repository"))
    await flush()
    expect(text()).toContain(PN_SHT)
    expect(text()).toContain("saving keeps the existing link")
    const desc = inForm<HTMLTextAreaElement>("Description")!
    act(() => type(desc, "Offline edit"))
    click(formButton("Update in repository"))
    await flush()
    expect(fx.calls.link).toHaveLength(1)
    expect(Object.keys(fx.calls.link[0][1])).toEqual(["entry"])
    expect(usePartsRepository.getState().entries[0].digikey?.partNumber).toBe(PN_SHT)
    expect(usePartsRepository.getState().entries[0].spec.description).toBe("Offline edit")
  })

  it("shows a save error in the form without pretending a part was added", async () => {
    projectApi().open({ ...createProject("failing repo"), parts: [REPO] })
    const fx = fixture([])
    fx.linkImpl = async () => {
      throw new Error("Repository refused the part.")
    }
    connectPartsRepository(fx.repo)
    connectDigiKeySource(fx.digikey)
    await flush()
    render()
    click(button(/^Parts repository/))
    click(button("Add"))
    await until(() => text().includes("Add to parts repository"))
    click(formButton("Search DigiKey"))
    await until(() => text().includes(PN_SHT))
    click(formButton("Add to repository"))
    await until(() => text().includes("Repository refused the part."))
    expect(text()).toContain("Repository refused the part.")
    expect(usePartsRepository.getState().entries).toEqual([])
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  })

  it("blocks a viewer from the repository form and shows DigiKey unavailable when disconnected", async () => {
    const fx = fixture([])
    connectPartsRepository(fx.repo)
    connectDigiKeySource(null)
    await flush()
    render()
    click(button(/^Parts repository/))
    click(button("Add"))
    await until(() => text().includes("Add to parts repository"))
    expect(text()).toContain("DigiKey isn't available here.")
    expect((formButton("Add to repository") as HTMLButtonElement).disabled).toBe(true)
    expect((formButton("Search DigiKey") as HTMLButtonElement).disabled).toBe(true)
    click(formButton("Cancel"))
    click(byLabel("Close parts repository"))
    act(() => useProjectStore.setState({ role: "viewer" }))
    render()
    click(button(/^Parts repository/))
    expect(button("Add")).toBeUndefined()
    expect(button("Update")).toBeUndefined()
    expect(button("Save and link board parts")).toBeUndefined()
    click(byLabel("Close parts repository"))
    click(byLabel(`View ${REPO.name}`))
    expect(button("Save to repository")).toBeUndefined()
    expect(button("Update in repository")).toBeUndefined()
  })
})
