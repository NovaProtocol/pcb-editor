import { createHash } from "node:crypto"
import { copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { normalizeDigiKeyQuery } from "../../src/model/digikey"
import { installRepositoryEntries, parseRepositoryEntries, parseRepositoryEntry, repositoryEntryFromProject, type RepositoryPartEntry } from "../../src/model/partsRepository"
import type { Project } from "../../src/model/types"

const MODEL_ID = /^[a-f0-9]{64}$/

export class RepositoryError extends Error {}

/** The shared parts repository stored under DATA_DIR, seeded once from the bundled seed directory. */
export class PartsRepository {
  private entries: RepositoryPartEntry[] = []
  private readonly filePath: string
  private readonly seedPath: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    dataDir: string,
    private readonly modelsDir: string,
    private readonly seedDir: string,
  ) {
    this.filePath = path.join(dataDir, "parts-repository.json")
    this.seedPath = path.join(seedDir, "parts-repository.json")
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  async open(): Promise<void> {
    await mkdir(this.modelsDir, { recursive: true })
    let raw: string | null = null
    try {
      raw = await readFile(this.filePath, "utf8")
    } catch {
      raw = null
    }
    if (raw === null) {
      const seeded = await readFile(this.seedPath, "utf8")
      const entries = parseRepositoryEntries(JSON.parse(seeded))
      await this.copySeedModels()
      const now = Date.now()
      // Seed entries are initial content, not the user's edits: give them a stable timestamp once persisted.
      this.entries = entries.map((entry) => ({ ...entry, createdAt: entry.createdAt ?? now, updatedAt: entry.updatedAt ?? now }))
      await this.writeEntries()
    } else {
      try {
        this.entries = parseRepositoryEntries(JSON.parse(raw))
      } catch (error) {
        console.error("Parts repository file could not be read; starting with an empty repository", error)
        this.entries = []
      }
    }
    installRepositoryEntries(this.entries)
  }

  private async copySeedModels(): Promise<void> {
    const dir = path.join(this.seedDir, "models")
    let files: string[] = []
    try {
      files = await readdir(dir)
    } catch {
      return
    }
    for (const name of files) {
      const match = /^([a-f0-9]{64})\.(glb|step|stl|obj|wrl)$/.exec(name)
      if (!match) continue
      const target = path.join(this.modelsDir, match[1])
      const exists = await stat(target).then(
        (info) => info.isFile(),
        () => false,
      )
      if (!exists) await copyFile(path.join(dir, name), target)
    }
  }

  private async writeEntries(): Promise<void> {
    const body = `${JSON.stringify({ version: 1, entries: this.entries }, null, 2)}\n`
    const temp = `${this.filePath}.${process.pid}.tmp`
    await writeFile(temp, body)
    await rename(temp, this.filePath)
  }

  private async requireModelFiles(entry: RepositoryPartEntry): Promise<void> {
    const models = [entry.model, ...Object.values(entry.mountModels ?? {})].filter((m): m is NonNullable<typeof m> => !!m)
    for (const model of models) {
      if (model.source !== "file") continue
      const file = path.join(this.modelsDir, model.id)
      const exists = await stat(file).then(
        (info) => info.isFile(),
        () => false,
      )
      if (!exists) throw new RepositoryError(`Model file ${model.id} isn't uploaded yet. Upload it to /api/models/${model.id} before saving the part.`)
    }
  }

  list(): RepositoryPartEntry[] {
    return this.entries
  }

  get(id: string): RepositoryPartEntry | null {
    return this.entries.find((entry) => entry.id === id) ?? null
  }

  async save(raw: unknown, forceId?: string): Promise<RepositoryPartEntry> {
    return this.enqueue(async () => {
      let entry: RepositoryPartEntry
      try {
        entry = parseRepositoryEntry(raw, forceId)
      } catch (error) {
        throw new RepositoryError(error instanceof Error ? error.message : String(error))
      }
      await this.requireModelFiles(entry)
      const now = Date.now()
      const index = this.entries.findIndex((e) => e.id === entry.id)
      if (index >= 0) {
        const createdAt = this.entries[index].createdAt ?? now
        entry = { ...entry, createdAt, updatedAt: now }
        this.entries = this.entries.map((e, i) => (i === index ? entry : e))
      } else {
        entry = { ...entry, createdAt: now, updatedAt: now }
        this.entries = [...this.entries, entry]
      }
      await this.writeEntries()
      installRepositoryEntries(this.entries)
      return entry
    })
  }

  /** Save a project's parts that have an MPN and are not yet in the repository by id or normalized MPN. */
  async saveMissingFromProject(project: Project): Promise<{ savedIds: string[] }> {
    const savedIds: string[] = []
    const existingIds = new Set(this.entries.map((entry) => entry.id))
    const existingMpns = new Set<string>()
    for (const entry of this.entries) {
      const mpn = typeof entry.spec.props?.mpn === "string" ? normalizeDigiKeyQuery(entry.spec.props.mpn) : ""
      if (mpn) existingMpns.add(mpn)
    }
    for (const spec of project.parts ?? []) {
      const mpn = typeof spec.props?.mpn === "string" ? normalizeDigiKeyQuery(spec.props.mpn) : ""
      if (!mpn) continue
      if (existingIds.has(spec.id) || existingMpns.has(mpn)) continue
      const entry = repositoryEntryFromProject(project, spec.id)
      if (!entry) continue
      const { digikey: _digikey, ...bare } = entry
      const saved = await this.save(bare, entry.id)
      savedIds.push(saved.id)
      existingIds.add(saved.id)
      existingMpns.add(mpn)
    }
    return { savedIds }
  }

  async remove(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const before = this.entries.length
      this.entries = this.entries.filter((entry) => entry.id !== id)
      if (this.entries.length === before) return false
      await this.writeEntries()
      installRepositoryEntries(this.entries)
      return true
    })
  }

  async putModel(id: string, bytes: Buffer): Promise<string> {
    if (!MODEL_ID.test(id)) throw new RepositoryError("A model file id is the lowercase hex SHA-256 of its bytes.")
    const actual = createHash("sha256").update(bytes).digest("hex")
    if (actual !== id) throw new RepositoryError("The model file's bytes do not match the SHA-256 id.")
    await mkdir(this.modelsDir, { recursive: true })
    const file = path.join(this.modelsDir, id)
    const exists = await stat(file).then(
      (info) => info.isFile(),
      () => false,
    )
    if (!exists) {
      const temp = path.join(this.modelsDir, `.${id}.${process.pid}.tmp`)
      await writeFile(temp, bytes)
      await rename(temp, file)
    }
    return id
  }

  async getModel(id: string): Promise<Buffer | null> {
    if (!MODEL_ID.test(id)) return null
    try {
      return await readFile(path.join(this.modelsDir, id))
    } catch {
      return null
    }
  }
}

export { MODEL_ID }
