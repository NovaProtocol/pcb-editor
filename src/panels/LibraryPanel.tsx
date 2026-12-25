import { ChevronRight, Cpu, Package, Pencil, Search, Sparkles, Trash2, Upload, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react"
import { supplierParts } from "../ai/supplierParts"
import { SymbolPreview } from "../editor/schematic/SymbolView"
import { projectPartDefs } from "../model/customParts"
import { isGenericIcQuery } from "../model/genericIc"
import { CATEGORIES, isRepositoryPartDef, PARTS, repositoryPartDefs } from "../model/library"
import { addRepositoryEntryToProject } from "../model/partsRepository"
import { groupConnectorParts } from "../model/partsConnectors"
import { unusedParts } from "../model/projectParts"
import { searchLibrary, type PartHit } from "../model/search"
import type { PartDef } from "../model/types"
import { agentBridgeCapability } from "../store/agentBridge"
import { askCopilot, useCopilot } from "../store/copilotStore"
import { projectApi, useProjectStore } from "../store/projectStore"
import { usePartsRepository } from "../store/partsRepository"
import { useDigiKey } from "../store/digikey"
import { PART_MIME, PRESET_MIME, useUi, useWorkstation } from "../store/uiStore"
import { Tooltip } from "../ui/Tooltip"
import { ImportNotice, useKicadImport } from "./ImportKicad"
import { GenericIcDialog } from "./GenericIcDialog"
import { IndexNotice, IndexResults, indexPicker, useIndexSearch } from "./IndexResults"
import { KICAD_IMPORT_ACCEPT } from "./kicadImport"
import { removeProjectParts } from "./partActions"
import { PartsRepositoryDialog } from "./PartsRepositoryDialog"
import { usePartPlace, wantsSupplier } from "./partSearch"
import { SupplierResults, supplierPicker, useSupplierSearch } from "./SupplierResults"

interface LibrarySubgroup {
  title: string
  parts: PartDef[]
}

interface LibraryGroup {
  title: string
  parts: PartDef[]
  own: boolean
  repository?: boolean
  subfamilies?: LibrarySubgroup[]
}

export function LibraryPanel() {
  const workstation = useWorkstation()
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const [genericOpen, setGenericOpen] = useState(false)
  const placing = useUi((s) => s.placing)
  const startPlacing = useUi((s) => s.startPlacing)
  const projectParts = useProjectStore((s) => s.project?.parts)
  const viewer = useProjectStore((s) => s.role === "viewer")
  const repositoryEntries = usePartsRepository((s) => s.entries)
  const repoDefs = useMemo(() => repositoryPartDefs(), [repositoryEntries])
  const [repoOpen, setRepoOpen] = useState(false)
  const [repoError, setRepoError] = useState<string | null>(null)
  const projectSymbols = useProjectStore((s) => s.project?.symbols)
  const own = useMemo(() => projectPartDefs({ parts: projectParts, symbols: projectSymbols }), [projectParts, projectSymbols])
  const ownIds = useMemo(() => new Set(own.map((p) => p.id)), [own])
  const repoParts = useMemo(() => repoDefs.filter((p) => !ownIds.has(p.id)), [repoDefs, ownIds])
  // The parts placed in the project, as one string: a drag changes the components, not which parts they are, and must not redraw the panel.
  const placed = useProjectStore((s) => [...new Set(s.project?.components.map((c) => c.partId))].sort().join("\n"))
  // The project's parts nothing is placed from: marked in the list, and removed at once from their row.
  const unused = useMemo(
    () => new Set(unusedParts({ parts: projectParts, components: placed.split("\n").map((partId) => ({ partId })) }).map((s) => s.id)),
    [projectParts, placed],
  )
  /** What a project part's row offers besides placing it: its details, and taking it out of the project. */
  const ownActions = (part: PartDef): PartActions | undefined =>
    part.custom && projectParts?.some((s) => s.id === part.id)
      ? {
          unused: unused.has(part.id),
          onEdit: () => useUi.getState().openPartEditor(part.id),
          // A part nothing is placed from goes at once (undo brings it back); one that is placed asks first, in the part editor.
          onRemove: viewer ? undefined : () => (unused.has(part.id) ? removeProjectParts([part.id]) : useUi.getState().openPartEditor(part.id, { remove: true })),
        }
      : undefined
  const searching = query.trim().length > 0
  // The panel's library is the basic parts: a specific chip or module comes from the parts database below.
  const matched = useMemo(() => (searching ? searchLibrary(query, own) : []), [query, own, searching])
  const partial = !!matched[0]?.partial
  // The parts database's answer, after the library's: KiCad parts the library doesn't have.
  const index = useIndexSearch(searching ? query : "", partial ? [] : matched.map((h) => h.part.name))
  const stored = index.found
  const storedHits = stored?.hits ?? []
  // Basic parts that match only some of the words ("op amp" finding a push button) give way to the database's real hits.
  const hits = partial && storedHits.length ? [] : matched
  // The supplier's catalogue, for a part number the library and the database don't have.
  // Enter on a part number asks LCSC as soon as the database has answered (tens of milliseconds)
  // instead of after the pause: the database is free, and a part it has never costs a lookup.
  const [pushed, setPushed] = useState<{ q: string; n: number } | null>(null)
  // Not for a viewer, who can't place what it finds: each search spends one of their lookups.
  const supplierWanted =
    !viewer && searching && wantsSupplier({ query, databaseSettled: index.settled, hits: index.hits, libraryHasIt: matched.length > 0 && !partial })
  const supplier = useSupplierSearch(query, supplierWanted, pushed)
  const total = hits.length + storedHits.length + supplier.candidates.length
  const indexPlace = usePartPlace(indexPicker)
  const supplierPlace = usePartPlace(supplierPicker)
  const groups = useMemo<LibraryGroup[]>(() => {
    if (searching) return []
    return [
      { title: "This project", parts: own, own: true },
      ...(repoParts.length ? [{ title: "Parts repository", parts: repoParts, own: false, repository: true }] : []),
      ...CATEGORIES.map((category) => {
        const parts = PARTS.filter((p) => p.category === category)
        return {
          title: category,
          parts,
          own: false,
          ...(category === "Connectors" && { subfamilies: groupConnectorParts(parts) }),
        }
      }),
    ].filter((g) => g.parts.length)
  }, [own, repoParts, searching])
  const listRef = useRef<HTMLDivElement>(null)
  // Categories folded away, so a long one (Connectors) doesn't push the rest out of reach.
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set())
  const toggleFold = (title: string) =>
    setFolded((prev) => {
      const next = new Set(prev)
      if (!next.delete(title)) next.add(title)
      return next
    })
  // Connector subfamilies start folded: the catalog's 236 connectors are one click each away, not a wall of rows.
  const [openSubfamilies, setOpenSubfamilies] = useState<ReadonlySet<string>>(() => new Set())
  const toggleSubfamily = (key: string) =>
    setOpenSubfamilies((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const partsSource = supplierParts()
  const partsDatabase = !!partsSource?.index

  // Imported parts show under This project: the search is cleared and the group opened for them.
  const kicad = useKicadImport((ids) => {
    if (!ids.length) return
    setQuery("")
    setFolded((prev) => {
      const next = new Set(prev)
      next.delete("This project")
      return next
    })
  })
  const importInput = useRef<HTMLInputElement>(null)
  const [dropping, setDropping] = useState(false)
  const dragDepth = useRef(0)
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files")

  useEffect(() => setActive(0), [query])
  const { clearError } = indexPlace
  useEffect(clearError, [query, clearError])
  const clearSupplierError = supplierPlace.clearError
  useEffect(clearSupplierError, [query, clearSupplierError])
  useEffect(() => {
    listRef.current?.querySelector(`[data-hit="${active}"]`)?.scrollIntoView({ block: "nearest" })
  }, [active])

  // A viewer browses the library but places nothing, and reads no part it could only fail to place.
  // A repository part is copied into the project with its model when it comes from the shared library.
  const placePart = (partId: string, preset?: { props?: Record<string, string>; footprint?: string }) => {
    if (viewer) return
    if (isRepositoryPartDef(partId)) {
      const live = projectApi().project
      const entry = usePartsRepository.getState().entries.find((e) => e.id === partId)
      if (live && entry) {
        const added = addRepositoryEntryToProject(live, entry)
        if ("error" in added) {
          setRepoError(added.error)
          return
        }
        if (added.project !== live) projectApi().commit(() => added.project)
      }
    }
    setRepoError(null)
    startPlacing(partId, preset)
  }
  const place = (hit: PartHit) => {
    placePart(hit.part.id, { ...(hit.props && { props: hit.props }), ...(hit.footprint && { footprint: hit.footprint }) })
  }
  /** The result at a keyboard position: the library's first, then the database's, then LCSC's. */
  const pick = (i: number) => {
    if (viewer) return
    if (i < hits.length) place(hits[i])
    else if (i < hits.length + storedHits.length) void indexPlace.place(storedHits[i - hits.length])
    else if (supplier.candidates[i - hits.length - storedHits.length]) void supplierPlace.place(supplier.candidates[i - hits.length - storedHits.length])
  }

  const genericSearch = searching && isGenericIcQuery(query)
  return (
    <>
    <aside
      aria-label="Parts library"
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col bg-chrome ${dropping ? "shadow-[inset_0_0_0_2px_var(--color-select)]" : ""}`}
      // KiCad files dropped on the panel are imported as the button's are; a viewer adds nothing.
      onDragEnter={(e) => {
        if (viewer || !hasFiles(e)) return
        dragDepth.current++
        setDropping(true)
      }}
      onDragLeave={(e) => {
        if (hasFiles(e) && --dragDepth.current <= 0) setDropping(false)
      }}
      onDragOver={(e) => !viewer && hasFiles(e) && e.preventDefault()}
      onDrop={(e) => {
        if (viewer || !hasFiles(e)) return
        e.preventDefault()
        dragDepth.current = 0
        setDropping(false)
        void kicad.run([...e.dataTransfer.files])
      }}
    >
      <input
        ref={importInput}
        type="file"
        multiple
        accept={KICAD_IMPORT_ACCEPT}
        className="hidden"
        aria-label="KiCad files to import"
        onChange={(e) => {
          void kicad.run([...(e.target.files ?? [])])
          e.target.value = ""
        }}
      />
      {/* Named as the left column's other panels are, Project and Sakura, by the rail's word for it. The classic layout's dock tab names it. */}
      {workstation && (
        <div className="flex h-11 shrink-0 items-center border-b border-line bg-surface pl-3.5 pr-1.5">
          <h2 className="text-[13px] font-[650] text-ink">Parts</h2>
        </div>
      )}
      <div className="px-3 pb-2 pt-2.5">
        <label className="relative block" data-tip="parts">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
          <input
            className="field h-8 pl-8 pr-7"
            placeholder="Search parts or values"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault()
                if (total) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : total - 1)) % total)
              }
              if (e.key === "Enter" && !viewer) {
                // Nothing to place: Enter asks LCSC once the database has answered, not after the pause (and not twice for one answer).
                const q = query.trim()
                if (active < total) pick(active)
                else if (!(supplier.state && supplier.state.status !== "failed")) setPushed((p) => ({ q, n: (p?.n ?? 0) + 1 }))
              }
              if (e.key === "Escape") setQuery("")
            }}
            aria-label="Search parts"
            role="combobox"
            aria-expanded={searching}
            aria-controls="part-results"
            aria-activedescendant={searching && active < total ? `part-hit-${active}` : undefined}
          />
          {query && (
            <Tooltip label="Clear search">
              <button aria-label="Clear search" className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-3 hover:text-ink" onClick={() => setQuery("")}>
                <X size={14} />
              </button>
            </Tooltip>
          )}
        </label>
        {/* The tab's own action, in the tab: the panel carries everything it does wherever the dock puts it. */}
        <Tooltip label="Generic IC" hint="Any package and pin count, with a numbered box symbol">
          <button
            type="button"
            disabled={viewer}
            onClick={() => setGenericOpen(true)}
            className="mt-1.5 flex h-7 w-full items-center gap-1.5 rounded-[var(--radius-ctl)] px-2 text-left text-[12px] text-ink-2 transition-colors enabled:hover:bg-chrome-2 enabled:hover:text-ink disabled:opacity-50"
          >
            <Cpu size={13} className="shrink-0 text-ink-3" />
            <span className="truncate">Generic IC</span>
          </button>
        </Tooltip>
        <Tooltip label="Parts repository" hint="Shared parts with their 3D models, available to every project">
          <button
            type="button"
            onClick={() => setRepoOpen(true)}
            className="mt-1.5 flex h-7 w-full items-center gap-1.5 rounded-[var(--radius-ctl)] px-2 text-left text-[12px] text-ink-2 transition-colors hover:bg-chrome-2 hover:text-ink"
          >
            <Package size={13} className="shrink-0 text-ink-3" />
            <span className="truncate">Parts repository</span>
            {repoParts.length > 0 && <span className="ml-auto text-[11px] text-ink-3">{repoParts.length}</span>}
          </button>
        </Tooltip>
        {/* Built-in actions: the Generic IC builder above, and KiCad import below. */}
        <Tooltip label="Import KiCad part" hint="Symbol, footprint and 3D model files, or a zip of them">
          <button
            type="button"
            disabled={kicad.busy || viewer}
            onClick={() => importInput.current?.click()}
            className="mt-1.5 flex h-7 w-full items-center gap-1.5 rounded-[var(--radius-ctl)] px-2 text-left text-[12px] text-ink-2 transition-colors enabled:hover:bg-chrome-2 enabled:hover:text-ink disabled:opacity-50"
          >
            <Upload size={13} className="shrink-0 text-ink-3" />
            <span className="truncate">Import KiCad part</span>
          </button>
        </Tooltip>
      </div>
      {viewer && (
        <p className="mx-3 mb-2 rounded-[8px] bg-chrome px-2.5 py-2 text-[12px] text-ink-2">You can view this project, not add to it. Ask its owner for edit access.</p>
      )}
      {repoError && (
        <p role="alert" className="mx-3 mb-2 rounded-[8px] bg-danger-soft px-2.5 py-2 text-[12px] text-danger">
          {repoError}
        </p>
      )}
      {kicad.state && <ImportNotice state={kicad.state} onDismiss={kicad.dismiss} />}
      <div ref={listRef} aria-disabled={viewer} className={`scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-4 ${viewer ? "opacity-60" : ""}`}>
        {searching ? (
          <>
            {genericSearch && (
              <button
                type="button"
                disabled={viewer}
                onClick={() => setGenericOpen(true)}
                className="mb-1 flex w-full items-center gap-2.5 rounded-[8px] px-1.5 py-1.5 text-left transition-colors enabled:hover:bg-surface disabled:opacity-50"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[6px] bg-paper">
                  <Cpu size={18} className="text-ink-2" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-[600] text-ink">Generic IC</span>
                  <span className="block truncate text-[11.5px] text-ink-2">Any package and pin count, with a numbered box symbol</span>
                </span>
              </button>
            )}
            {hits.length > 0 && (
              <p className="px-1.5 pb-1 pt-1 text-[11.5px] text-ink-3">
                {hits[0].partial ? "No exact match. Closest parts:" : `${hits.length} ${hits.length === 1 ? "part" : "parts"}`}
              </p>
            )}
            <ul id="part-results" role="listbox" aria-label="Parts">
              {hits.map((hit, i) => (
                <PartRow
                  key={hit.part.id}
                  id={`part-hit-${i}`}
                  index={i}
                  part={hit.part}
                  hit={hit}
                  focused={i === active}
                  active={placing?.partId === hit.part.id}
                  onHover={() => setActive(i)}
                  onPlace={() => place(hit)}
                  actions={ownActions(hit.part)}
                />
              ))}
            </ul>
            {stored && (
              <IndexResults
                found={stored}
                offset={hits.length}
                active={active}
                busy={indexPlace.busy}
                error={indexPlace.error}
                onHover={setActive}
                onPlace={(h) => {
                  if (!viewer) void indexPlace.place(h)
                }}
              />
            )}
            {index.failure && <IndexNotice line={index.failure} />}
            {supplier.state && (
              <SupplierResults
                query={query.trim()}
                state={supplier.state}
                offset={hits.length + storedHits.length}
                active={active}
                busy={supplierPlace.busy}
                error={supplierPlace.error}
                onHover={setActive}
                onPlace={(c) => {
                  if (!viewer) void supplierPlace.place(c)
                }}
              />
            )}
            <NotFound
              query={query.trim()}
              prominent={(!hits.length || !!hits[0].partial) && !storedHits.length && !supplier.candidates.length}
              onImport={viewer || kicad.busy ? undefined : () => importInput.current?.click()}
              onGenericIc={viewer ? undefined : () => setGenericOpen(true)}
            />
          </>
        ) : (
          groups.map((g) => {
            const open = !folded.has(g.title)
            return (
              <section key={g.title} className={open ? "mb-3" : "mb-0.5"}>
                <h3>
                  <button
                    aria-expanded={open}
                    onClick={() => toggleFold(g.title)}
                    className="flex w-full min-w-0 items-center gap-1 rounded-[6px] px-1.5 pb-1 pt-2 text-left text-[12px] font-[650] text-ink-2 transition-colors hover:text-ink"
                  >
                    <ChevronRight size={12} className={`shrink-0 text-ink-3 transition-transform ${open ? "rotate-90" : ""}`} />
                    <span className="flex-1 truncate">{g.title}</span>
                    <span className="text-[11px] font-normal text-ink-3">{g.parts.length}</span>
                  </button>
                </h3>
                {open &&
                  (g.subfamilies ? (
                    <div className="pl-1">
                      {g.subfamilies.map((sub) => {
                        const subKey = `${g.title}:${sub.title}`
                        const subOpen = openSubfamilies.has(subKey)
                        return (
                          <section key={sub.title} className={subOpen ? "mb-1.5" : "mb-0.5"}>
                            <h4>
                              <button
                                type="button"
                                aria-expanded={subOpen}
                                onClick={() => toggleSubfamily(subKey)}
                                className="flex w-full min-w-0 items-center gap-1 rounded-[6px] px-1.5 py-1 text-left text-[11.5px] font-[600] text-ink-3 transition-colors hover:text-ink"
                              >
                                <ChevronRight size={11} className={`shrink-0 text-ink-3 transition-transform ${subOpen ? "rotate-90" : ""}`} />
                                <span className="flex-1 truncate">{sub.title}</span>
                                <span className="text-[11px] font-normal text-ink-3">{sub.parts.length}</span>
                              </button>
                            </h4>
                            {subOpen && (
                              <ul>
                                {sub.parts.map((p) => (
                                  <PartRow
                                    key={p.id}
                                    part={p}
                                    active={placing?.partId === p.id}
                                    onPlace={() => placePart(p.id)}
                                  />
                                ))}
                              </ul>
                            )}
                          </section>
                        )
                      })}
                    </div>
                  ) : (
                    <ul>
                      {g.parts.map((p) => (
                        <PartRow
                          key={p.id}
                          part={p}
                          active={placing?.partId === p.id}
                          onPlace={() => placePart(p.id)}
                          actions={g.own && !g.repository ? ownActions(p) : undefined}
                        />
                      ))}
                    </ul>
                  ))}
              </section>
            )
          })
        )}
      </div>
      <p className="border-t border-line px-3 py-2 text-[11px] leading-snug text-ink-3">
        {dropping
          ? "Drop KiCad symbol, footprint and 3D model files, or a zip of them, to import the part."
          : !partsSource
            ? searching
              ? 'Search finds built-in parts by name or number, like "NE555", or by value and package, like "10k 0603". Use Generic IC or Import KiCad part for a part the library does not have.'
              : 'These are the built-in parts. Search finds them by name or number, like "NE555", or by value and package, like "10k 0603". Click a part, then the schematic, to place it. For anything else, use Generic IC or Import KiCad part.'
            : searching
              ? partsDatabase
                ? "We look in the basic parts first, then in our parts database (KiCad's libraries and the LCSC parts we keep), then at LCSC for a part number neither has."
                : 'Search finds basic parts by name or number, like "NE555", or by value and package, like "10k 0603", then asks LCSC for a part number the library does not have.'
              : partsDatabase
                ? 'These are the basic parts. Search finds any other by name or number, like "NE555", or by value and package, like "10k 0603". Click a part, then the schematic, to place it.'
                : 'These are the basic parts. Search also asks LCSC for a part number the library does not have. Click a part, then the schematic, to place it.'}
      </p>
    </aside>
    {genericOpen && <GenericIcDialog onClose={() => setGenericOpen(false)} />}
    {repoOpen && <PartsRepositoryDialog onClose={() => setRepoOpen(false)} />}
    </>
  )
}

/**
 * What to do about a part no search found: hand it to Sakura, the copilot, which can make it from
 * supplier data or the datasheet, or import the part's own KiCad files. `onImport` is absent for a
 * viewer, who adds nothing, and while an import runs.
 */
function NotFound({ query, prominent, onImport, onGenericIc }: { query: string; prominent: boolean; onImport?: () => void; onGenericIc?: () => void }) {
  const busy = useCopilot((s) => s.runningProject !== null)
  const bridge = agentBridgeCapability()
  const ask = () => askCopilot(`Add a ${query.slice(0, 80)} to the schematic. If the parts library doesn't have it, create the part.`)
  const outline = "inline-flex h-7 items-center gap-1.5 rounded-full border border-line px-3 text-[12px] font-medium text-ink-2 transition-colors hover:bg-chrome-2 hover:text-ink"
  if (!prominent) {
    const row = "flex w-full items-center gap-1.5 rounded-[8px] px-1.5 py-1.5 text-left text-[12px] text-ink-2 transition-colors hover:bg-surface hover:text-ink disabled:opacity-50"
    return (
      <div className="mt-2">
        {!bridge && (
          <button disabled={busy} onClick={ask} className={row}>
            <Sparkles size={13} className="shrink-0 text-brand" />
            <span className="truncate">Not here? Ask Sakura to create it</span>
          </button>
        )}
        {onGenericIc && (
          <button onClick={onGenericIc} className={row}>
            <Cpu size={13} className="shrink-0 text-ink-3" />
            <span className="truncate">Build a Generic IC</span>
          </button>
        )}
        {onImport && (
          <button onClick={onImport} className={row}>
            <Upload size={13} className="shrink-0 text-ink-3" />
            <span className="truncate">{bridge ? "Import its KiCad files" : "Or import its KiCad files"}</span>
          </button>
        )}
      </div>
    )
  }
  if (bridge) {
    return (
      <div className="mx-1 mt-3 rounded-[var(--radius-panel)] border border-line bg-surface p-3 text-center">
        <p className="text-[12px] text-ink-2">Can't find "{query}"?</p>
        <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
          {onGenericIc && (
            <button onClick={onGenericIc} className={outline}>
              <Cpu size={13} />
              Build a Generic IC
            </button>
          )}
          {onImport && (
            <button onClick={onImport} className={outline}>
              <Upload size={13} />
              Import KiCad files
            </button>
          )}
        </div>
      </div>
    )
  }
  return (
    <div className="mx-1 mt-3 rounded-[var(--radius-panel)] border border-line bg-surface p-3 text-center">
      <p className="text-[12px] text-ink-2">Can't find "{query}"?</p>
      <button
        disabled={busy}
        onClick={ask}
        className="mx-auto mt-2 inline-flex h-7 items-center gap-1.5 rounded-full bg-brand px-3 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        <Sparkles size={13} />
        Create it with Sakura
      </button>
      <p className="mt-2 text-[11px] leading-snug text-ink-3">
        {busy ? "Sakura is busy. Try again when it finishes." : "It builds the symbol and footprint from supplier data or the datasheet."}
      </p>
      <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
        {onGenericIc && (
          <button onClick={onGenericIc} className={outline}>
            <Cpu size={13} />
            Build a Generic IC
          </button>
        )}
        {onImport && (
          <button onClick={onImport} className={outline}>
            <Upload size={13} />
            Import KiCad files
          </button>
        )}
      </div>
    </div>
  )
}

interface PartActions {
  /** Nothing in the project is placed from it. */
  unused: boolean
  onEdit: () => void
  /** Absent for a viewer, who removes nothing. */
  onRemove?: () => void
}

interface PartRowProps {
  part: PartDef
  hit?: PartHit
  /** Position in the search results, for keyboard focus. */
  index?: number
  id?: string
  focused?: boolean
  active: boolean
  onHover?: () => void
  onPlace: () => void
  /** A project part's: open it in the part editor, or take it out of the project. */
  actions?: PartActions
}

function DigiKeyChip({ partId, name }: { partId: string; name: string }) {
  const connected = useDigiKey((s) => s.connected)
  const entries = usePartsRepository((s) => s.entries)
  const products = useDigiKey((s) => s.products)
  const link = entries.find((e) => e.id === partId)?.digikey
  useEffect(() => {
    if (!connected || !link?.partNumber) return
    void useDigiKey.getState().loadProduct(link.partNumber)
  }, [connected, link?.partNumber])
  if (!connected || !link) return null
  const product = products[link.partNumber]
  const sha = product?.datasheet.sha256 ?? link.datasheetSha256
  const url = sha ? useDigiKey.getState().datasheetUrl(sha) : product?.productUrl ?? null
  const open = () => {
    if (url) window.open(url, "_blank", "noreferrer")
  }
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={`DigiKey source for ${name}`}
      title={url ?? "No datasheet or product link yet"}
      onClick={(e) => {
        e.stopPropagation()
        open()
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          e.stopPropagation()
          open()
        }
      }}
      className={`mono rounded-[4px] bg-brand-soft px-1 text-[10.5px] font-medium text-brand ${url ? "" : "opacity-50"}`}
    >
      DigiKey
    </span>
  )
}

function PartRow({ part, hit, index, id, focused, active, onHover, onPlace, actions }: PartRowProps) {
  const chips = [...Object.values(hit?.props ?? {}), ...(hit?.footprint ? [hit.footprint] : [])]
  return (
    <li id={id} role={hit ? "option" : undefined} aria-selected={hit ? focused : undefined} data-hit={index} className={actions ? "group relative" : undefined}>
      <button
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(PART_MIME, part.id)
          if (hit) e.dataTransfer.setData(PRESET_MIME, JSON.stringify({ props: hit.props, footprint: hit.footprint }))
          e.dataTransfer.effectAllowed = "copy"
        }}
        onClick={onPlace}
        onMouseEnter={onHover}
        // Altium's double-click on a library component: its properties (opening them drops the part the first click took in hand).
        onDoubleClick={actions?.onEdit}
        title={part.description}
        className={`flex w-full items-center gap-2.5 rounded-[8px] px-1.5 py-1.5 text-left transition-colors ${
          active ? "bg-surface shadow-[inset_0_0_0_1.5px_var(--color-select)]" : focused ? "bg-surface" : "hover:bg-surface"
        }`}
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[6px] bg-paper">
          <SymbolPreview part={part} size={34} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            <span className="truncate text-[13px] font-[600] text-ink">{part.name}</span>
            {part.custom && <span className="shrink-0 rounded-[4px] bg-brand-soft px-1 text-[10px] font-medium text-brand">Project</span>}
            {actions?.unused && (
              <span className="shrink-0 rounded-[4px] bg-chrome-2 px-1 text-[10px] text-ink-2" title="Nothing in the project is placed from this part">
                Unused
              </span>
            )}
          </span>
          <span className="block truncate text-[11.5px] text-ink-2">{part.description}</span>
          {chips.length > 0 && (
            <span className="mt-0.5 flex flex-wrap gap-1">
              {chips.map((c) => (
                <span key={c} className="mono rounded-[4px] bg-chrome-2 px-1 text-[10.5px] text-ink">
                  {c}
                </span>
              ))}
              <DigiKeyChip partId={part.id} name={part.name} />
            </span>
          )}
          {chips.length === 0 && <DigiKeyChip partId={part.id} name={part.name} />}
        </span>
      </button>
      {actions && (
        // Over the row's right end while it is hovered or a control in it has focus.
        <span className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-[6px] bg-surface opacity-0 shadow-chip transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          <Tooltip label={actions.onRemove ? "Edit part" : "View part"} hint="Its symbol, pins, footprint and parameters">
            <button aria-label={`${actions.onRemove ? "Edit" : "View"} ${part.name}`} onClick={actions.onEdit} className="rounded-[5px] p-1 text-ink-2 hover:bg-chrome-2 hover:text-ink">
              <Pencil size={13} />
            </button>
          </Tooltip>
          {actions.onRemove && (
            <Tooltip label="Remove from project" hint={actions.unused ? "Nothing is placed from it. Undo brings it back" : "Asks first: the components placed from it go too"}>
              <button aria-label={`Remove ${part.name} from the project`} onClick={actions.onRemove} className="rounded-[5px] p-1 text-ink-2 hover:bg-danger-soft hover:text-danger">
                <Trash2 size={13} />
              </button>
            </Tooltip>
          )}
        </span>
      )}
    </li>
  )
}
