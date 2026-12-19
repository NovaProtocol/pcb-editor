import { agentSource } from "../ai/agents"
import { downloadProjectFile } from "../export/bundle"
import { forgetReport } from "../kicadImport/reportStore"
import type { Example } from "../model/examples"
import { parseProjectFile, ProjectFileError, serializeProject } from "../model/projectFile"
import type { Project } from "../model/types"
import { boardPreview, drawnPreview, queue, rasterize } from "../pages/previews"
import type { ProjectPlace } from "./places"
import { inInstalledApp, openStoredProject, projectRecord, storageAdvice, type ProjectStorage, type SaveRefusal, type StoredProjectSummary } from "./storage"

/**
 * What a projects page does to stored projects: the editor's own dashboard and the website's
 * `/projects` both run these, so the two can't disagree about what duplicating or renaming means.
 * Each throws an `Error` whose message is a sentence for the page's error line (see `actionFailure`);
 * opening a project is the caller's, since only it knows where the editor is.
 */

/** What went wrong, in a sentence for a projects page's error line, with the advice for where the projects are kept. */
export function actionFailure(error: unknown, doing: string, location: ProjectStorage["location"] = "account", installedApp?: boolean) {
  const advice = storageAdvice(location, installedApp)
  if (error instanceof ProjectFileError) return error.problem === "too_new" ? advice.tooNew : error.message
  return error instanceof Error && error.message.startsWith("Couldn't") ? error.message : `Couldn't ${doing}. ${advice.check} and try again.`
}

const renameRefused = (reason: SaveRefusal, storage: ProjectStorage) =>
  (({
    conflict: "it changed somewhere else meanwhile. Try again.",
    not_found: "it was deleted elsewhere.",
    too_large: "it is too large to save.",
    outdated: `a newer version of Cherry Blossom saved it. ${storageAdvice(storage.location, inInstalledApp(storage)).newer}, then try again.`,
    forbidden: "it is shared with you to view, not to change.",
  }) satisfies Record<SaveRefusal, string>)[reason]

/** A project as it will be stored, new: its own id and dates come from storage. Resolves to its id. */
export async function createStoredProject(storage: ProjectStorage, project: Project): Promise<string> {
  const { id } = await storage.create(projectRecord(project))
  return id
}

/** The stored project, opened; throws when it is gone. */
async function read(storage: ProjectStorage, m: StoredProjectSummary) {
  const stored = await storage.load(m.id)
  if (!stored) throw new Error(`Couldn't find “${m.name}”: it was deleted elsewhere.`)
  return { project: openStoredProject(stored), revision: stored.revision }
}

/** A downloaded project file, stored as a new project. Resolves to its id. */
export async function importProjectFile(storage: ProjectStorage, file: File): Promise<string> {
  const project = readProjectData(await file.text(), `Couldn't import ${file.name}: it isn't a Cherry Blossom project file.`)
  return createStoredProject(storage, project)
}

/** A project file's text or JSON, read; a file from a newer Cherry Blossom says so, anything else that isn't one says `refusal`. */
function readProjectData(file: unknown, refusal: string): Project {
  try {
    return parseProjectFile(file, { id: "import" })
  } catch (e) {
    if (e instanceof ProjectFileError && e.problem === "too_new") throw e
    throw new Error(refusal)
  }
}

/**
 * A project file from somewhere else, stored as a new project under the name and description given: the website's board
 * catalog opens a copy of an open-source board this way (`/projects?copy=<board>`), and the description is where the copy
 * credits the board it came from. `file` is the file's text or its JSON, already parsed. Resolves to its id.
 */
export async function copyProjectFile(storage: ProjectStorage, file: unknown, as: { name: string; description: string }): Promise<string> {
  const project = readProjectData(file, `Couldn't open a copy of ${as.name}: its file isn't a Cherry Blossom project.`)
  return createStoredProject(storage, { ...project, name: as.name, description: as.description })
}

export async function duplicateStoredProject(storage: ProjectStorage, m: StoredProjectSummary): Promise<string> {
  const { project } = await read(storage, m)
  return createStoredProject(storage, { ...project, name: `${project.name} copy` })
}

/** A copy of a stored project, kept in another of the host's places (`ProjectPlace.copy`). Resolves to the copy's address. */
export async function copyStoredProject(storage: ProjectStorage, m: StoredProjectSummary, to: NonNullable<ProjectPlace["copy"]>): Promise<string> {
  const { project } = await read(storage, m)
  return to.run(projectRecord(project), m)
}

export async function downloadStoredProject(storage: ProjectStorage, m: StoredProjectSummary) {
  const { project } = await read(storage, m)
  downloadProjectFile(project)
}

export async function renameStoredProject(storage: ProjectStorage, m: StoredProjectSummary, name: string) {
  const { project, revision } = await read(storage, m)
  const outcome = await storage.replace(m.id, revision, projectRecord({ ...project, name }))
  if (!outcome.ok) throw new Error(`Couldn't rename “${m.name}”: ${renameRefused(outcome.reason, storage)}`)
}

/**
 * Delete or leave a project. The user's agents (the desktop app's) forget its chats, and move the folders they worked
 * in to the Trash when `chatFolders` (`AgentSource.forgetProject`).
 */
export async function removeStoredProject(storage: ProjectStorage, id: string, { chatFolders = false }: { chatFolders?: boolean } = {}) {
  await storage.remove(id)
  forgetReport(id)
  agentSource()?.forgetProject?.(id, { folders: chatFolders })
}

/** A preview to show: a kept picture's link, or SVG text drawn in the preview worker. */
export type PreviewPicture = { url: string } | { svg: string }

/**
 * What a projects page shows for a project: the picture kept with it, at once, so nothing else is downloaded;
 * else the project drawn in the preview worker. For someone who may edit it, a picture that is missing or older than the
 * project is drawn and kept (`storage.saveThumbnail`) in the background, so the next visit shows it at once; an older
 * one is shown meanwhile.
 */
export async function projectPicture(storage: ProjectStorage, m: StoredProjectSummary): Promise<PreviewPicture | null> {
  const keeps = !!storage.saveThumbnail && m.role !== "viewer"
  const kept = m.thumbnail
  const fresh = kept !== undefined && kept.madeAt >= m.updatedAt
  // Unless this visit just drew the same board: the card already shows that, and swapping it in is a flash.
  if (kept && !(fresh && drawnPreview(m.id, m.updatedAt))) {
    if (keeps && !fresh) void drawProject(storage, m, true)
    return { url: kept.url }
  }
  const svg = await drawProject(storage, m, keeps && !fresh)
  return svg ? { svg } : kept ? { url: kept.url } : null
}

/** An example's preview, as SVG text, drawn once a visit. */
export function examplePreview(example: Example): Promise<string | null> {
  return boardPreview({ key: `example:${example.id}`, file: () => serializeProject(example.project) })
}

async function drawProject(storage: ProjectStorage, m: StoredProjectSummary, keep: boolean): Promise<string | null> {
  const svg = await boardPreview({ key: m.id, updatedAt: m.updatedAt, file: async () => (await storage.load(m.id))?.content ?? null })
  if (svg && keep) keepPicture(storage, m, svg)
  return svg
}

const pictureUploads = queue(1)
/** Pictures asked to be kept this visit, by project and change: each is tried once. */
const keeping = new Set<string>()

function keepPicture(storage: ProjectStorage, m: StoredProjectSummary, svg: string) {
  const key = `${m.id}@${m.updatedAt}`
  if (keeping.has(key)) return
  keeping.add(key)
  void pictureUploads.run(async () => {
    const picture = await rasterize(svg)
    if (picture) await storage.saveThumbnail?.(m.id, picture, m.updatedAt).catch(() => false)
  })
}
