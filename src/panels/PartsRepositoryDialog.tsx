import { Package, Trash2, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { addRepositoryEntryToProject, repositoryEntryFromProject } from "../model/partsRepository"
import { usePartsRepository } from "../store/partsRepository"
import { projectApi, useProjectStore } from "../store/projectStore"
import { uiApi, useUi } from "../store/uiStore"
import { Button } from "../ui/controls"

/**
 * Manage the shared parts repository: every part here is visible to all projects on the host.
 * A person can place a repository part, remove one, or add/update a part from this project
 * (its name, description, pins, footprint, properties and 3D model travel with it).
 */
export function PartsRepositoryDialog({ onClose }: { onClose: () => void }) {
  const entries = usePartsRepository((s) => s.entries)
  const ready = usePartsRepository((s) => s.ready)
  const loadError = usePartsRepository((s) => s.error)
  const saveEntry = usePartsRepository((s) => s.save)
  const removeEntry = usePartsRepository((s) => s.remove)
  const project = useProjectStore((s) => s.project)
  const viewer = useProjectStore((s) => s.role === "viewer")
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const parts = useMemo(() => project?.parts ?? [], [project?.parts])
  const entryIds = useMemo(() => new Set(entries.map((e) => e.id)), [entries])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [onClose])

  const fail = (error: unknown) => setProblem(error instanceof Error ? error.message : String(error))

  const run = async (key: string, work: () => Promise<void>) => {
    if (busy) return
    setBusy(key)
    setProblem(null)
    try {
      await work()
    } catch (error) {
      fail(error)
    } finally {
      setBusy(null)
    }
  }

  const place = (id: string) => {
    if (viewer) return
    const entry = entries.find((e) => e.id === id)
    const live = projectApi().project
    if (!entry || !live) return
    const added = addRepositoryEntryToProject(live, entry)
    if ("error" in added) {
      setProblem(added.error)
      return
    }
    if (added.project !== live) projectApi().commit(() => added.project)
    useUi.getState().startPlacing(id)
    onClose()
  }

  const saveFromProject = (partId: string) =>
    run(`save:${partId}`, async () => {
      const live = projectApi().project
      if (!live) throw new Error("No project is open.")
      const entry = repositoryEntryFromProject(live, partId)
      if (!entry) throw new Error("That part is no longer in this project.")
      const saved = await saveEntry(entry)
      uiApi().showNotice(`${saved.spec.name} saved to the parts repository. Every project on this server can find it.`)
    })

  const remove = (id: string) =>
    run(`remove:${id}`, async () => {
      const entry = entries.find((e) => e.id === id)
      await removeEntry(id)
      setConfirming(null)
      uiApi().showNotice(`${entry?.spec.name ?? "The part"} removed from the parts repository.`)
    })

  const scroll = "scroll-thin min-h-0 flex-1"
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="parts-repository-title"
        tabIndex={-1}
        onKeyDown={(e) => e.stopPropagation()}
        className="flex max-h-[calc(100vh-2rem)] w-full max-w-[900px] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface shadow-dialog outline-none"
      >
        <header className="flex items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Package size={16} className="shrink-0 text-ink-3" />
              <h2 id="parts-repository-title" className="truncate text-[15px] font-semibold">
                Parts repository
              </h2>
              <span className="shrink-0 rounded-[4px] bg-chrome-2 px-1.5 text-[11px] text-ink-2">{entries.length} {entries.length === 1 ? "part" : "parts"}</span>
            </div>
            <p className="mt-1 text-[12px] leading-snug text-ink-3">
              Shared by every project on this server. Parts here carry their pins, footprint, description and 3D model. Agents can add parts to the same repository.
            </p>
          </div>
          <button type="button" aria-label="Close parts repository" className="rounded p-1.5 text-ink-3 hover:bg-chrome-2 hover:text-ink" onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        {(problem || loadError) && (
          <p role="alert" className="border-b border-line bg-danger-soft px-5 py-2 text-[12px] text-danger">
            {problem ?? loadError}
          </p>
        )}

        <div className={`${scroll} grid min-h-0 grid-cols-1 gap-4 p-5 md:grid-cols-[1.25fr_1fr]`}>
          <section aria-label="Repository parts" className="flex min-h-0 flex-col">
            <h3 className="mb-1.5 text-[12px] font-[650] text-ink-2">In the repository</h3>
            {!ready && !entries.length ? (
              <p className="rounded-[8px] border border-line bg-chrome px-3 py-4 text-[12px] text-ink-3">Loading the repository…</p>
            ) : !entries.length ? (
              <p className="rounded-[8px] border border-line bg-chrome px-3 py-4 text-[12px] leading-snug text-ink-3">
                No parts saved yet. Add one from this project on the right, or let an agent add a part.
              </p>
            ) : (
              <ul className="scroll-thin min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
                {entries.map((entry) => (
                  <li key={entry.id} className="rounded-[8px] border border-line bg-chrome px-3 py-2">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-[600] text-ink" title={entry.spec.name}>
                          {entry.spec.name}
                        </p>
                        <p className="truncate text-[11.5px] text-ink-3" title={entry.spec.description}>
                          {entry.spec.description || "No description"}
                        </p>
                        <p className="mt-0.5 text-[11px] text-ink-3">
                          {entry.spec.category} · {entry.spec.footprint} · {entry.model ? entry.model.name : "No 3D model"}
                          {entry.mountModels && Object.keys(entry.mountModels).length ? ` · ${Object.keys(entry.mountModels).join(", ")} model` : ""}
                        </p>
                      </div>
                      {confirming === entry.id ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <Button variant="danger" disabled={busy !== null} onClick={() => void remove(entry.id)}>
                            {busy === `remove:${entry.id}` ? "Removing…" : "Remove"}
                          </Button>
                          <Button variant="ghost" disabled={busy !== null} onClick={() => setConfirming(null)}>
                            Keep
                          </Button>
                        </div>
                      ) : (
                        <div className="flex shrink-0 items-center gap-1">
                          {!viewer && (
                            <Button onClick={() => place(entry.id)} disabled={busy !== null}>
                              Place
                            </Button>
                          )}
                          {!viewer && (
                            <Button variant="ghost" aria-label={`Remove ${entry.spec.name} from repository`} disabled={busy !== null} onClick={() => setConfirming(entry.id)}>
                              <Trash2 size={14} />
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="Add from this project" className="flex min-h-0 flex-col">
            <h3 className="mb-1.5 text-[12px] font-[650] text-ink-2">Add from this project</h3>
            <p className="mb-2 text-[11.5px] leading-snug text-ink-3">
              To make a new part, use Generic IC or Import KiCad part in the library, set its 3D model in the Inspector or part editor, then add it here. Name, description, pins, footprint and model are saved.
            </p>
            {parts.length ? (
              <ul className="scroll-thin min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
                {parts.map((spec) => (
                  <li key={spec.id} className="flex items-start gap-2 rounded-[8px] border border-line bg-chrome px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-[600] text-ink">{spec.name}</p>
                      <p className="truncate text-[11px] text-ink-3">{spec.footprint || "No footprint"}{entryIds.has(spec.id) ? " · In repository" : ""}</p>
                    </div>
                    {!viewer && (
                      <Button disabled={busy !== null} onClick={() => void saveFromProject(spec.id)}>
                        {busy === `save:${spec.id}` ? "Saving…" : entryIds.has(spec.id) ? "Update" : "Add"}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-[8px] border border-line bg-chrome px-3 py-4 text-[12px] text-ink-3">This project has no project parts yet.</p>
            )}
            {viewer && <p className="mt-2 text-[11.5px] text-ink-3">View only: you can browse repository parts, not change the project or the repository.</p>}
          </section>
        </div>
      </div>
    </div>
  )
}
