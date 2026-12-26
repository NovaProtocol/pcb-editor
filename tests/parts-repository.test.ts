import { AsyncLocalStorage } from "node:async_hooks"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import { libraryModel, libraryMountVariant } from "../src/model/libraryModels"
import { registerProjectParts } from "../src/model/customParts"
import { getFootprint } from "../src/model/footprints"
import { isRepositoryPartDef, findPart, repositoryPartDefs, setRepositoryPartDefs } from "../src/model/library"
import { modelAssignment, setModel, fileModel } from "../src/model/models3d"
import {
  addRepositoryEntryToProject,
  attachRepositoryParts,
  installRepositoryEntries,
  parseRepositoryEntries,
  parseRepositoryEntry,
  repositoryEntry,
  repositoryEntries,
  repositoryEntryFromProject,
  type RepositoryPartEntry,
} from "../src/model/partsRepository"
import { createProject } from "../src/model/ops"
import { useScopeStorage, type Scope } from "../src/model/scope"
import { searchLibrary } from "../src/model/search"
import type { Project } from "../src/model/types"
import { serializeProject } from "../src/model/projectFile"
import { callTool, type CallHost } from "../desktop/mcp/calls"

useScopeStorage(new AsyncLocalStorage<Scope>())

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SEED = path.resolve(HERE, "../server/seed")
const SEED_ENTRIES = parseRepositoryEntries(JSON.parse(readFileSync(path.join(SEED, "parts-repository.json"), "utf8")))

afterEach(() => {
  installRepositoryEntries([])
  setRepositoryPartDefs([])
})

describe("the seeded parts repository", () => {
  it("holds the parts made for the gaps with their models and mount variants", () => {
    expect(SEED_ENTRIES).toHaveLength(20)
    const names = SEED_ENTRIES.map((e) => e.spec.name)
    for (const name of ["Radial Capacitor 2.5 mm", "Trimmer Potentiometer", "CR2032 Battery Holder", "Micro-USB B Receptacle", "Slide Switch SPDT", "ESP32 DevKit V1", "OLED 0.96\" I2C", "Arduino Nano"]) {
      expect(names).toContain(name)
    }
    const models = SEED_ENTRIES.flatMap((e) => [e.model, ...Object.values(e.mountModels ?? {})]).filter((m): m is NonNullable<typeof m> => !!m)
    expect(models.length).toBe(26)
    expect(new Set(models.map((m) => m.id)).size).toBe(26)
    const files = readdirSync(path.join(SEED, "models")).sort()
    expect(files).toEqual(models.map((m) => `${m.id}.glb`).sort())
    for (const model of models) {
      const bytes = readFileSync(path.join(SEED, "models", `${model.id}.glb`))
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(model.id)
      expect(bytes.subarray(0, 4).toString("latin1")).toBe("glTF")
    }
    const esp = SEED_ENTRIES.find((e) => e.spec.name === "ESP32 DevKit V1")!
    expect(esp.id).toBe("esp32_devkit_v1-1sqvof")
    expect(esp.model?.name).toBe("ESP32 DevKit V1")
    expect(esp.mountModels?.female_socket?.mount).toBe("female_socket")
    expect(esp.mountModels?.female_socket?.preMounted).toBe(true)
  })

  it("registers every seeded part for every project and resolves its model", () => {
    installRepositoryEntries(SEED_ENTRIES)
    expect(repositoryPartDefs()).toHaveLength(20)
    for (const entry of SEED_ENTRIES) {
      expect(findPart(entry.id)?.name, entry.spec.name).toBe(entry.spec.name)
      expect(isRepositoryPartDef(entry.id)).toBe(true)
      expect(libraryModel(entry.id, entry.spec.footprint)?.id).toBe(entry.model?.id)
    }
    const esp = "esp32_devkit_v1-1sqvof"
    expect(libraryMountVariant(esp, "esp32_devkit_v1", "female_socket")?.id).toBe(SEED_ENTRIES.find((e) => e.id === esp)!.mountModels!.female_socket!.id)
    expect(SEED_ENTRIES.every((e) => repositoryEntry(e.id)?.id === e.id)).toBe(true)
    expect(searchLibrary("trimmer potentiometer").some((h) => h.part.name === "Trimmer Potentiometer")).toBe(true)
  })

  it("copies a repository part, its footprint and its model into a project when placed", () => {
    installRepositoryEntries(SEED_ENTRIES)
    const entry = repositoryEntry("radial_capacitor_2_5_mm-s1ifu3")!
    let project = createProject("Repo test")
    const added = addRepositoryEntryToProject(project, entry)
    expect("project" in added).toBe(true)
    if (!("project" in added)) return
    project = added.project
    expect(project.parts?.some((p) => p.id === entry.id)).toBe(true)
    expect(modelAssignment(project, entry.id, entry.spec.footprint)?.id).toBe(entry.model?.id)
    expect(getFootprint(entry.spec.footprint).pads.length).toBeGreaterThan(0)
    // Adding the same entry again keeps one snapshot.
    const again = addRepositoryEntryToProject(project, entry)
    expect("project" in again && again.project === project).toBe(true)
    // A component placed from it is hydrated into the project if the edge added it directly.
    const bare: Project = { ...project, parts: undefined, models: undefined }
    bare.components = [
      {
        id: "c1",
        partId: entry.id,
        ref: "C1",
        props: {},
        footprint: entry.spec.footprint,
        sch: { x: 0, y: 0, rot: 0 },
        pcb: { x: 0, y: 0, rot: 0, side: "top", placed: true },
      },
    ]
    const hydrated = attachRepositoryParts(bare)
    expect(hydrated.parts?.some((p) => p.id === entry.id)).toBe(true)
    registerProjectParts(hydrated)
  })

  it("builds an entry from a project part with its model and validates edits", () => {
    const project = createProject("Draft part")
    const spec = {
      id: "part-1",
      name: "Test part",
      description: "A test",
      category: "ICs" as const,
      refPrefix: "U",
      footprint: "soic8",
      pins: Array.from({ length: 8 }, (_, i) => ({ number: String(i + 1), name: `P${i + 1}`, kind: "passive" as const })),
      props: { mpn: "TEST1" },
    }
    const withPart: Project = { ...project, parts: [spec] }
    const model = fileModel("a".repeat(64), "test.glb", "glb")
    const withModel = setModel(withPart, spec.id, spec.footprint, model)
    const entry = repositoryEntryFromProject(withModel, spec.id)!
    expect(entry.id).toBe(spec.id)
    expect(entry.model?.id).toBe(model.id)
    const parsed = parseRepositoryEntry(entry)
    expect(parsed.spec.name).toBe("Test part")
    expect(() => parseRepositoryEntry({ ...entry, spec: { ...entry.spec, footprint: "not_a_footprint" } })).toThrow(/footprint/)
    expect(() => parseRepositoryEntry({ ...entry, spec: { ...entry.spec, pins: entry.spec.pins.slice(0, 2) } })).toThrow(/pin|pad/i)
    expect(() => parseRepositoryEntry({ ...entry, model: { ...entry.model, id: "short" } })).toThrow(/SHA-256/)
  })

  it("validates DigiKey link product and datasheet URLs and keeps unlinked entries valid", () => {
    const base = SEED_ENTRIES[0]
    const link = {
      partNumber: "296-1-ND",
      mpn: "TEST1",
      query: "TEST1",
      linkedAt: 1,
      productUrl: "https://www.digikey.com/en/products/detail/x/1",
      datasheetUrl: "https://www.ti.com/lit/ds/symlink/test.pdf",
    }
    const parsed = parseRepositoryEntry({ ...base, digikey: link })
    expect(parsed.digikey).toMatchObject({ partNumber: "296-1-ND", productUrl: link.productUrl, datasheetUrl: link.datasheetUrl })
    const withoutUrls = parseRepositoryEntry({ ...base, digikey: { partNumber: "296-1-ND", mpn: "TEST1", query: "TEST1", linkedAt: 1 } })
    expect(withoutUrls.digikey?.productUrl).toBeUndefined()
    expect(withoutUrls.digikey?.datasheetUrl).toBeUndefined()
    expect(parseRepositoryEntry(base).digikey).toBeUndefined()
    expect(() => parseRepositoryEntry({ ...base, digikey: { ...link, productUrl: "ftp://example.test/x" } })).toThrow(/http/)
    expect(() => parseRepositoryEntry({ ...base, digikey: { ...link, datasheetUrl: "javascript:alert(1)" } })).toThrow(/http/)
    expect(() => parseRepositoryEntry({ ...base, digikey: { ...link, productUrl: `https://example.test/${"a".repeat(500)}` } })).toThrow(/500/)
    expect(() => parseRepositoryEntry({ ...base, digikey: { ...link, datasheetUrl: "https://example.test/a\u0001b" } })).toThrow(/control/)
    expect(() => parseRepositoryEntry({ ...base, digikey: { ...link, partNumber: "bad!" } })).toThrow(/DigiKey part number/)
    expect(() => parseRepositoryEntry({ ...base, digikey: { ...link, partNumber: "-BAD" } })).toThrow(/DigiKey part number/)
    expect(() => parseRepositoryEntry({ ...base, digikey: { ...link, partNumber: `A${"a".repeat(100)}` } })).toThrow(/at most 100/)
  })

  it("keeps an explicit id even when DigiKey props change the definition hash", () => {
    const base = SEED_ENTRIES[0]
    const spec = { ...base.spec, id: "stable-1", props: { ...base.spec.props, mpn: "ALT-MPN" } }
    const parsed = parseRepositoryEntry({ id: "stable-1", spec, ...(base.footprints ? { footprints: base.footprints } : {}), ...(base.symbols ? { symbols: base.symbols } : {}) })
    expect(parsed.id).toBe("stable-1")
    expect(parsed.spec.id).toBe("stable-1")
  })

  it("strips a removed repository part but leaves projects' own copies valid", () => {
    installRepositoryEntries(SEED_ENTRIES)
    expect(repositoryEntries().length).toBe(20)
    installRepositoryEntries([])
    expect(repositoryPartDefs()).toHaveLength(0)
    expect(findPart("esp32_devkit_v1-1sqvof")).toBeUndefined()
  })
})

describe("the save_part_to_repository tool", () => {
  const repoPart = (project: Project, name = "Tool Part"): RepositoryPartEntry => {
    const spec = {
      id: "part-1",
      name,
      description: "Saved by an agent",
      category: "ICs" as const,
      refPrefix: "U",
      footprint: "soic8",
      pins: Array.from({ length: 8 }, (_, i) => ({ number: String(i + 1), name: `P${i + 1}`, kind: "passive" as const })),
      props: { mpn: "TOOL1" },
    }
    return repositoryEntryFromProject({ ...project, parts: [spec] }, spec.id)!
  }

  it("saves a project part with overrides and a model chosen by SHA-256, and refuses missing repository or part", async () => {
    const id = "proj-1"
    const modelId = "c".repeat(64)
    const project = createProject("Tool host")
    const entry = repoPart(project)
    const content = serializeProject({ ...project, parts: [entry.spec] })
    const saved: RepositoryPartEntry[] = []
    const host: CallHost = {
      projects: {
        list: async () => [],
        load: async (projectId) =>
          projectId === id
            ? { id, content, revision: 1, formatVersion: undefined, createdAt: 1, updatedAt: 1 }
            : null,
        create: async () => ({ id }),
        push: async () => ({ ok: true, revision: 2 }),
        replace: async () => ({ ok: true, revision: 2 }),
      },
      projectUrl: (projectId) => `/p/${projectId}`,
      repository: {
        save: async (next) => {
          saved.push(next)
          return next
        },
      },
    }
    const result = await callTool(host, "save_part_to_repository", {
      project_id: id,
      part_id: entry.id,
      name: "Renamed Tool Part",
      description: "Agent description",
      props: { mpn: "TOOL2" },
      model_id: modelId,
      model_name: "tool.glb",
      model_scale: 25,
      model_offset: { x: 1, y: 2, z: 3 },
      model_rotation: { x: 0, y: 90, z: 0 },
    })
    expect(result.isError).toBeFalsy()
    expect(saved).toHaveLength(1)
    expect(saved[0].spec.name).toBe("Renamed Tool Part")
    expect(saved[0].spec.props).toEqual({ mpn: "TOOL2" })
    expect(saved[0].model).toMatchObject({ id: modelId, name: "tool.glb", format: "glb", scale: 25, offset: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 90, z: 0 } })
    expect(result.content[0].type === "text" && result.content[0].text).toContain("Renamed Tool Part")

    const missingPart = await callTool(host, "save_part_to_repository", { project_id: id, part_id: "nope" })
    expect(missingPart.isError).toBe(true)
    const missingRepo = await callTool({ ...host, repository: undefined }, "save_part_to_repository", { project_id: id, part_id: entry.id })
    expect(missingRepo.isError).toBe(true)
    const badModel = await callTool(host, "save_part_to_repository", { project_id: id, part_id: entry.id, model_id: "short" })
    expect(badModel.isError).toBe(true)
  })
})
