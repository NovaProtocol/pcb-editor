import { ExternalLink, Loader2, Package, RefreshCw, Trash2, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { addRepositoryEntryToProject, repositoryEntryFromProject } from "../model/partsRepository"
import type { DigiKeyLinkErrorBody } from "../model/digikey"
import { usePartsRepository } from "../store/partsRepository"
import { DigiKeyClientError, relinkSummaryText, useDigiKey } from "../store/digikey"
import { PartRepositoryForm } from "./PartRepositoryForm"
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
  const removeEntry = usePartsRepository((s) => s.remove)
  const project = useProjectStore((s) => s.project)
  const viewer = useProjectStore((s) => s.role === "viewer")
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const digikeyConnected = useDigiKey((s) => s.connected)
  const digikeyProducts = useDigiKey((s) => s.products)
  const digikeyLoading = useDigiKey((s) => s.loading)
  const [digikeyDrafts, setDigikeyDrafts] = useState<Record<string, string>>({})
  const [candidates, setCandidates] = useState<Record<string, NonNullable<DigiKeyLinkErrorBody["candidates"]>>>({})
  const [formPartId, setFormPartId] = useState<string | null>(null)
  const [relinkSummary, setRelinkSummary] = useState<string | null>(null)
  const parts = useMemo(() => project?.parts ?? [], [project?.parts])
  const entryIds = useMemo(() => new Set(entries.map((e) => e.id)), [entries])
  const formBase = useMemo(() => {
    if (!formPartId || !project) return null
    return repositoryEntryFromProject(project, formPartId)
  }, [formPartId, project])
  const formExisting = formBase ? entries.find((e) => e.id === formBase.id) ?? null : null

  const linkedPartNumbers = useMemo(
    () => [...new Set(entries.map((e) => e.digikey?.partNumber).filter((p): p is string => !!p))].sort(),
    [entries],
  )
  const linkedKey = linkedPartNumbers.join("|")
  useEffect(() => {
    if (!digikeyConnected || !linkedPartNumbers.length) return
    void useDigiKey.getState().loadProducts(linkedPartNumbers)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digikeyConnected, linkedKey])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !formPartId) {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [onClose, formPartId])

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

  const linkAllWithMpn = () =>
    run("relink", async () => {
      setRelinkSummary(null)
      const result = await useDigiKey.getState().relinkParts()
      await usePartsRepository.getState().refresh()
      setCandidates((prev) => {
        const next = { ...prev }
        for (const item of result.results) {
          if (item.status === "ambiguous" && item.candidates?.length) next[item.id] = item.candidates
        }
        return next
      })
      const summary = relinkSummaryText(result)
      setRelinkSummary(summary)
      uiApi().showNotice(summary)
    })

  const linkBoardParts = () =>
    run("relink-board", async () => {
      const live = projectApi().project
      if (!live) throw new Error("No project is open.")
      setRelinkSummary(null)
      const result = await useDigiKey.getState().relinkBoard(live.id)
      await usePartsRepository.getState().refresh()
      setCandidates((prev) => {
        const next = { ...prev }
        for (const item of result.results) {
          if (item.status === "ambiguous" && item.candidates?.length) next[item.id] = item.candidates
        }
        return next
      })
      const summary = relinkSummaryText(result)
      setRelinkSummary(summary)
      uiApi().showNotice(summary)
    })

  const remove = (id: string) =>
    run(`remove:${id}`, async () => {
      const entry = entries.find((e) => e.id === id)
      await removeEntry(id)
      setConfirming(null)
      uiApi().showNotice(`${entry?.spec.name ?? "The part"} removed from the parts repository.`)
    })

  const linkDigiKey = (entryId: string, body: { query?: string; partNumber?: string | null; recheck?: boolean }) =>
    run(`digikey-link:${entryId}`, async () => {
      try {
        const result = await useDigiKey.getState().linkPart(entryId, body)
        await usePartsRepository.getState().refresh()
        setCandidates((prev) => {
          const next = { ...prev }
          delete next[entryId]
          return next
        })
        uiApi().showNotice(`${result.entry.spec.name} linked to DigiKey ${result.product.partNumber}.`)
      } catch (error) {
        if (error instanceof DigiKeyClientError && error.code === "ambiguous" && error.candidates?.length) {
          setCandidates((prev) => ({ ...prev, [entryId]: error.candidates! }))
          return
        }
        throw error
      }
    })

  const recheckDigiKey = (entryId: string, name: string) =>
    run(`digikey-recheck:${entryId}`, async () => {
      const result = await useDigiKey.getState().recheckPart(entryId)
      await usePartsRepository.getState().refresh()
      uiApi().showNotice(result.warning ? `${name} rechecked with a warning: ${result.warning}` : `${name} rechecked on DigiKey.`)
    })

  const unlinkDigiKey = (entryId: string, name: string) =>
    run(`digikey-unlink:${entryId}`, async () => {
      await useDigiKey.getState().unlinkPart(entryId)
      await usePartsRepository.getState().refresh()
      uiApi().showNotice(`${name} unlinked from DigiKey.`)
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
              {!viewer && (
                <Button type="button" className="!h-7 !px-2 !text-[11.5px]" disabled={busy !== null || !digikeyConnected} onClick={() => void linkAllWithMpn()}>
                  {busy === "relink" ? <Loader2 size={12} className="animate-spin" aria-label="Linking parts with MPN" /> : null}
                  Link all with MPN
                </Button>
              )}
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
        {relinkSummary && (
          <p role="status" data-testid="relink-summary" className="border-b border-line px-5 py-2 text-[12px] text-ink-2">
            {relinkSummary}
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
                        {digikeyConnected && (
                          <div className="mt-1.5 border-t border-line/70 pt-1.5 text-[11.5px]">
                            {entry.digikey ? (
                              <div className="space-y-1">
                                <p className="truncate text-ink-2" title={`${entry.digikey.mpn}${entry.digikey.manufacturer ? ` · ${entry.digikey.manufacturer}` : ""}`}>
                                  DigiKey <span className="mono text-ink">{entry.digikey.partNumber}</span>
                                </p>
                                <p className="flex items-center gap-1 text-[11px] text-ink-3">
                                  {digikeyLoading[entry.digikey.partNumber] && <Loader2 size={11} className="animate-spin" aria-label="Checking DigiKey data" />}
                                  {(() => {
                                    const product = digikeyProducts[entry.digikey.partNumber]
                                    const when = entry.digikey.recheckedAt ? new Date(entry.digikey.recheckedAt).toLocaleDateString() : null
                                    if (product?.datasheet.status === "cached" && !entry.digikey.lastError) return `cached${when ? ` · rechecked ${when}` : ""}`
                                    if (product?.datasheet.status === "failed" || entry.digikey.lastError) return `failed${when ? ` · rechecked ${when}` : ""}`
                                    return `missing${when ? ` · rechecked ${when}` : ""}`
                                  })()}
                                </p>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {(() => {
                                    const product = digikeyProducts[entry.digikey.partNumber]
                                    const sha = product?.datasheet.sha256 ?? entry.digikey.datasheetSha256
                                    const url = sha ? useDigiKey.getState().datasheetUrl(sha) : product?.productUrl ?? null
                                    return (
                                      <button
                                        type="button"
                                        aria-label={`DigiKey source for ${entry.spec.name}`}
                                        title={url ?? "No datasheet or product link yet"}
                                        disabled={!url}
                                        onClick={() => {
                                          if (url) window.open(url, "_blank", "noreferrer")
                                        }}
                                        className="inline-flex items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-2 hover:bg-surface disabled:opacity-45"
                                      >
                                        <ExternalLink size={11} /> DigiKey source
                                      </button>
                                    )
                                  })()}
                                  <button
                                    type="button"
                                    aria-label={`Recheck ${entry.spec.name} on DigiKey`}
                                    disabled={busy !== null}
                                    onClick={() => void recheckDigiKey(entry.id, entry.spec.name)}
                                    className="inline-flex items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-2 hover:bg-surface disabled:opacity-45"
                                  >
                                    {busy === `digikey-recheck:${entry.id}` ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />} Recheck
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Unlink ${entry.spec.name} from DigiKey`}
                                    disabled={busy !== null}
                                    onClick={() => void unlinkDigiKey(entry.id, entry.spec.name)}
                                    className="rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-3 hover:bg-surface disabled:opacity-45"
                                  >
                                    Unlink
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5">
                                  <input
                                    className="field mono h-7 min-w-0 flex-1"
                                    aria-label="DigiKey part number or MPN"
                                    placeholder="DigiKey part number or MPN"
                                    value={digikeyDrafts[entry.id] ?? ""}
                                    onChange={(e) => setDigikeyDrafts((prev) => ({ ...prev, [entry.id]: e.target.value }))}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter" && (digikeyDrafts[entry.id] ?? "").trim()) {
                                        e.preventDefault()
                                        void linkDigiKey(entry.id, { query: (digikeyDrafts[entry.id] ?? "").trim() })
                                      }
                                    }}
                                  />
                                  <Button
                                    disabled={busy !== null || !(digikeyDrafts[entry.id] ?? "").trim()}
                                    onClick={() => void linkDigiKey(entry.id, { query: (digikeyDrafts[entry.id] ?? "").trim() })}
                                  >
                                    {busy === `digikey-link:${entry.id}` ? <Loader2 size={12} className="animate-spin" /> : null}
                                    Link
                                  </Button>
                                </div>
                                {candidates[entry.id]?.length ? (
                                  <ul aria-label="Matching DigiKey parts" className="space-y-1">
                                    {candidates[entry.id].map((candidate) => (
                                      <li key={candidate.partNumber}>
                                        <button
                                          type="button"
                                          aria-label={`Link ${candidate.partNumber}`}
                                          disabled={busy !== null}
                                          onClick={() => void linkDigiKey(entry.id, { partNumber: candidate.partNumber })}
                                          className="w-full rounded border border-line bg-surface px-1.5 py-1 text-left text-[11px] text-ink-2 hover:bg-chrome-2 disabled:opacity-45"
                                        >
                                          <span className="mono block truncate text-ink">{candidate.partNumber}</span>
                                          <span className="block truncate">
                                            {candidate.mpn}
                                            {candidate.package ? ` · ${candidate.package}` : ""}
                                            {candidate.stock !== null && candidate.stock !== undefined ? ` · ${candidate.stock} in stock` : ""}
                                          </span>
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                ) : null}
                              </div>
                            )}
                          </div>
                        )}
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
            <div className="mb-1.5 flex items-center gap-2">
              <h3 className="min-w-0 flex-1 text-[12px] font-[650] text-ink-2">Add from this project</h3>
              {!viewer && project && (
                <Button type="button" className="!h-7 !px-2 !text-[11.5px]" disabled={busy !== null || !digikeyConnected} onClick={() => void linkBoardParts()}>
                  {busy === "relink-board" ? <Loader2 size={12} className="animate-spin" aria-label="Saving and linking board parts" /> : null}
                  Save and link board parts
                </Button>
              )}
            </div>
            <p className="mb-2 text-[11.5px] leading-snug text-ink-3">
              To make a new part, use Generic IC or Import KiCad part in the library, set its 3D model in the Inspector or part editor, then add it here. Name, description, pins, footprint and model are saved, and the add form matches it to a DigiKey product.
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
                      <Button disabled={busy !== null} onClick={() => setFormPartId(spec.id)}>
                        {entryIds.has(spec.id) ? "Update" : "Add"}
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
      {formBase && (
        <PartRepositoryForm
          base={formBase}
          existing={formExisting}
          onClose={() => setFormPartId(null)}
          onSaved={() => setFormPartId(null)}
        />
      )}
    </div>
  )
}
