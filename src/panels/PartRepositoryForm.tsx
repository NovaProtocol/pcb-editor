import { Loader2, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import {
  DIGIKEY_PART_NUMBER_PATTERN,
  isDigiKeyMpnMatch,
  normalizeDigiKeyQuery,
  type CachedDigiKeyProduct,
  type DigiKeyLinkErrorBody,
} from "../model/digikey"
import type { RepositoryPartEntry } from "../model/partsRepository"
import { DigiKeyClientError, useDigiKey } from "../store/digikey"
import { usePartsRepository } from "../store/partsRepository"
import { uiApi } from "../store/uiStore"
import { Button } from "../ui/controls"

interface Candidate {
  partNumber: string
  mpn: string
  manufacturer?: string
  description?: string
  package: string | null
  packaging?: string | null
  stock: number | null
  unitPriceUsd?: number | null
}

export interface PartRepositoryFormProps {
  /** The part definition carried from the project part or editor draft, with its stable id. */
  base: RepositoryPartEntry
  /** The matching repository entry, when this is an update. */
  existing: RepositoryPartEntry | null
  onClose: () => void
  onSaved?: (entry: RepositoryPartEntry) => void
}

const productValues = (product: CachedDigiKeyProduct) => ({
  mpn: product.mpn ?? "",
  manufacturer: product.manufacturer ?? "",
  description: product.description ?? "",
  package: product.supplierDevicePackage || product.package || "",
  datasheet: product.datasheet?.sourceUrl ?? product.media?.datasheetUrl ?? "",
})

const asCandidate = (candidate: NonNullable<DigiKeyLinkErrorBody["candidates"]>[number] | Candidate): Candidate => ({
  partNumber: candidate.partNumber,
  mpn: candidate.mpn,
  package: candidate.package,
  stock: candidate.stock,
  ...("packaging" in candidate ? { packaging: candidate.packaging ?? null } : {}),
  ...("manufacturer" in candidate && candidate.manufacturer ? { manufacturer: candidate.manufacturer } : {}),
  ...("description" in candidate && candidate.description ? { description: candidate.description } : {}),
  ...("unitPriceUsd" in candidate ? { unitPriceUsd: candidate.unitPriceUsd } : {}),
})

/**
 * Shared DigiKey-backed add/update form for the parts repository. It searches DigiKey, lets the
 * user pick a verified product, pre-fills empty part fields and saves the entry and verified link
 * through `POST /api/parts/:id/digikey` (or the plain repository path for unlinked legacy saves).
 */
export function PartRepositoryForm({ base, existing, onClose, onSaved }: PartRepositoryFormProps) {
  const connected = useDigiKey((s) => s.connected)
  const baseMpn = base.spec.props?.mpn ?? ""
  const [query, setQuery] = useState(() => existing?.digikey?.query ?? baseMpn)
  const [mpn, setMpn] = useState(baseMpn)
  const [manufacturer, setManufacturer] = useState(() => base.spec.props?.manufacturer ?? "")
  const [description, setDescription] = useState(() => base.spec.description ?? "")
  const [pkg, setPkg] = useState(() => base.spec.props?.package ?? "")
  const [datasheet, setDatasheet] = useState(() => base.spec.props?.datasheet ?? "")
  const [product, setProduct] = useState<CachedDigiKeyProduct | null>(null)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [searching, setSearching] = useState(false)
  const [loadingProduct, setLoadingProduct] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [noMatch, setNoMatch] = useState<string | null>(null)
  const [searchInfo, setSearchInfo] = useState<{ cached: boolean; stale: boolean; warning: string | null } | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const seqRef = useRef(0)
  const mountedRef = useRef(true)
  const firstQueryEffect = useRef(true)

  const title = existing ? "Update in parts repository" : "Add to parts repository"
  const saveLabel = existing ? "Update in repository" : "Add to repository"

  const applyProduct = (loaded: CachedDigiKeyProduct) => {
    setProduct(loaded)
    setCandidates([])
    setNoMatch(null)
    setError(null)
    const values = productValues(loaded)
    setMpn((current) => (current.trim() ? current : values.mpn))
    setManufacturer((current) => (current.trim() ? current : values.manufacturer))
    setDescription((current) => (current.trim() ? current : values.description))
    setPkg((current) => (current.trim() ? current : values.package))
    setDatasheet((current) => (current.trim() ? current : values.datasheet))
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (debounceRef.current) clearTimeout(debounceRef.current)
      abortRef.current?.abort()
    }
  }, [])

  const selectCandidate = async (partNumber: string) => {
    abortRef.current?.abort()
    const mySeq = ++seqRef.current
    setLoadingProduct(true)
    setError(null)
    setNoMatch(null)
    try {
      const loaded = await useDigiKey.getState().loadProduct(partNumber)
      if (!mountedRef.current || mySeq !== seqRef.current) return
      if (loaded) {
        applyProduct(loaded)
      } else {
        const message = useDigiKey.getState().errors[partNumber] ?? `Couldn't load DigiKey part ${partNumber}.`
        setError(message)
      }
    } catch (caught) {
      if (mountedRef.current && mySeq === seqRef.current) setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (mountedRef.current && mySeq === seqRef.current) setLoadingProduct(false)
    }
  }

  const runSearch = async (raw: string, explicit: boolean) => {
    const trimmed = raw.trim()
    if (!trimmed || (!explicit && trimmed.length < 2)) return
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const mySeq = ++seqRef.current
    setSearching(true)
    setLoadingProduct(false)
    setError(null)
    setNoMatch(null)
    setSearchInfo(null)
    try {
      const response = await useDigiKey.getState().search(trimmed, { limit: 10, signal: controller.signal })
      if (!mountedRef.current || mySeq !== seqRef.current) return
      setSearchInfo({ cached: response.cached, stale: response.stale, warning: response.warning })
      const results = response.results.map((result) => asCandidate(result))
      if (!results.length) {
        setCandidates([])
        if (DIGIKEY_PART_NUMBER_PATTERN.test(trimmed)) {
          setSearching(false)
          setLoadingProduct(true)
          try {
            const loaded = await useDigiKey.getState().loadProduct(trimmed)
            if (!mountedRef.current || mySeq !== seqRef.current) return
            if (loaded) {
              applyProduct(loaded)
              return
            }
          } finally {
            if (mountedRef.current && mySeq === seqRef.current) setLoadingProduct(false)
          }
        }
        setNoMatch("No DigiKey part matched that query.")
        return
      }
      const normalized = normalizeDigiKeyQuery(trimmed)
      const exactPn = results.filter((result) => normalizeDigiKeyQuery(result.partNumber) === normalized)
      const exactMpn = results.filter((result) => isDigiKeyMpnMatch(result.mpn, trimmed))
      const chosen = exactPn.length === 1 ? exactPn[0] : exactPn.length === 0 && exactMpn.length === 1 ? exactMpn[0] : null
      if (chosen) {
        setSearching(false)
        await selectCandidate(chosen.partNumber)
        return
      }
      setCandidates(results)
    } catch (caught) {
      if (!mountedRef.current || mySeq !== seqRef.current) return
      const name = caught instanceof Error ? caught.name : ""
      if (name === "AbortError") return
      setError(caught instanceof Error ? caught.message : String(caught))
      setCandidates([])
    } finally {
      if (mountedRef.current && mySeq === seqRef.current) setSearching(false)
    }
  }

  useEffect(() => {
    if (firstQueryEffect.current) {
      firstQueryEffect.current = false
      return
    }
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    const trimmed = query.trim()
    if (trimmed.length < 2) {
      setCandidates([])
      setNoMatch(null)
      setSearchInfo(null)
      return
    }
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null
      void runSearch(query, false)
    }, 300)
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  useEffect(() => {
    if (!connected || !existing?.digikey) return
    let cancelled = false
    const link = existing.digikey
    void (async () => {
      const loaded = await useDigiKey.getState().loadProduct(link.partNumber)
      if (cancelled || !mountedRef.current) return
      if (loaded) applyProduct(loaded)
    })()
    return () => {
      cancelled = true
    }
    // Only load the existing link's product once when the form opens or connectivity returns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected])

  const changeQuery = (value: string) => {
    seqRef.current++
    abortRef.current?.abort()
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    setQuery(value)
    setProduct(null)
    setCandidates([])
    setNoMatch(null)
    setSearchInfo(null)
    setError(null)
    setLoadingProduct(false)
  }

  const changeMatch = () => {
    setProduct(null)
    setCandidates([])
    setNoMatch(null)
    setSearchInfo(null)
    setError(null)
  }

  const buildEntry = (): RepositoryPartEntry => {
    const props: Record<string, string> = { ...(base.spec.props ?? {}) }
    const put = (key: string, value: string) => {
      const trimmed = value.trim()
      if (trimmed) props[key] = trimmed
      else delete props[key]
    }
    put("mpn", mpn)
    put("manufacturer", manufacturer)
    put("package", pkg)
    put("datasheet", datasheet)
    const entry: RepositoryPartEntry = {
      ...base,
      id: base.id,
      spec: { ...base.spec, description: description.trim(), props },
    }
    delete entry.digikey
    return entry
  }

  const hasExistingLink = !!existing?.digikey
  const canSave = !!product || hasExistingLink

  const save = async () => {
    if (saving || loadingProduct || !canSave) return
    setSaving(true)
    setError(null)
    try {
      const entry = buildEntry()
      if (product) {
        const body = {
          partNumber: product.partNumber,
          ...(query.trim() ? { query: query.trim() } : {}),
          entry,
        }
        const result = await useDigiKey.getState().linkPart(entry.id, body)
        await usePartsRepository.getState().refresh()
        uiApi().showNotice(`${result.entry.spec.name} saved to the parts repository with DigiKey ${result.entry.digikey?.partNumber ?? product.partNumber}.`)
        onSaved?.(result.entry)
        onClose()
      } else if (existing?.digikey) {
        if (connected) {
          const result = await useDigiKey.getState().linkPart(entry.id, { entry })
          await usePartsRepository.getState().refresh()
          uiApi().showNotice(`${result.entry.spec.name} saved to the parts repository.`)
          onSaved?.(result.entry)
          onClose()
        } else {
          const saved = await usePartsRepository.getState().save({ ...entry, digikey: existing.digikey })
          uiApi().showNotice(`${saved.spec.name} saved to the parts repository.`)
          onSaved?.(saved)
          onClose()
        }
      }
    } catch (caught) {
      if (!mountedRef.current) return
      if (caught instanceof DigiKeyClientError && caught.code === "ambiguous" && caught.candidates?.length) {
        setCandidates(caught.candidates.map((candidate) => asCandidate(candidate)))
        setProduct(null)
        setError(caught.message)
        return
      }
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const saveWithoutLink = async () => {
    if (saving || loadingProduct || !existing || existing.digikey) return
    setSaving(true)
    setError(null)
    try {
      const saved = await usePartsRepository.getState().save(buildEntry())
      uiApi().showNotice(`${saved.spec.name} saved to the parts repository. Every project on this server can find it.`)
      onSaved?.(saved)
      onClose()
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const values = product ? productValues(product) : null
  const differs = (current: string, productValue: string) => !!productValue && current.trim() !== productValue.trim()
  const useProductValue = (label: string, current: string, productValue: string, apply: (value: string) => void) => {
    if (!differs(current, productValue)) return null
    return (
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-warn">
        <span>Differs from DigiKey</span>
        <button type="button" aria-label={`Use DigiKey value for ${label}`} className="rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-2 hover:bg-surface" onClick={() => apply(productValue)}>
          Use DigiKey value
        </button>
      </div>
    )
  }

  const pinCount = base.spec.pins.length
  const modelName = base.model?.name ?? "None"
  const disabledReason = !canSave ? (existing ? "Match a DigiKey part to save it, or use Save without DigiKey link." : "Match a DigiKey part to add it to the repository.") : null
  const cachedPdfSha = product?.datasheet.sha256 && (product.datasheet.bytes ?? 0) > 0 ? product.datasheet.sha256 : null
  const priceBreaks = product?.priceBreaks ?? []

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="repository-form-title"
        tabIndex={-1}
        onKeyDown={(event) => event.stopPropagation()}
        className="flex max-h-[calc(100vh-2rem)] w-full max-w-[760px] flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-surface shadow-dialog outline-none"
      >
        <header className="flex items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id="repository-form-title" className="truncate text-[15px] font-semibold">
              {title}
            </h2>
            <p className="mt-1 text-[12px] leading-snug text-ink-3">Match the part to a DigiKey product, fill its fields, then save it to the shared repository.</p>
          </div>
          <button type="button" aria-label="Close repository form" className="rounded p-1.5 text-ink-3 hover:bg-chrome-2 hover:text-ink" onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <section aria-label="Base part" className="rounded-[8px] border border-line bg-chrome px-3 py-2 text-[12px]">
            <h3 className="mb-1.5 text-[12px] font-[650] text-ink-2">Base part</h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] text-ink-2 sm:grid-cols-3">
              <div>
                <dt className="text-[11px] text-ink-3">Name</dt>
                <dd className="truncate font-[600] text-ink" title={base.spec.name}>
                  {base.spec.name}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-3">Category</dt>
                <dd>{base.spec.category}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-3">Designator prefix</dt>
                <dd>{base.spec.refPrefix}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-3">PCB footprint</dt>
                <dd className="mono truncate" title={base.spec.footprint}>
                  {base.spec.footprint}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-3">Pins</dt>
                <dd>{pinCount}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-ink-3">Model</dt>
                <dd className="truncate" title={modelName}>
                  {modelName}
                </dd>
              </div>
            </dl>
          </section>

          {error && (
            <p role="alert" className="rounded-[8px] border border-line bg-danger-soft px-3 py-2 text-[12px] text-danger">
              {error}
            </p>
          )}

          <section aria-label="DigiKey match" className="space-y-2">
            <h3 className="text-[12px] font-[650] text-ink-2">DigiKey match</h3>
            {!connected && <p role="status" className="text-[12px] text-ink-3">DigiKey isn't available here.</p>}
            <div className="flex items-center gap-2">
              <input
                className="field mono h-8 min-w-0 flex-1"
                aria-label="DigiKey part number or MPN"
                placeholder="DigiKey part number or MPN"
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault()
                    void runSearch(query, true)
                  }
                }}
              />
              <Button type="button" disabled={!query.trim() || !connected || searching || loadingProduct} onClick={() => void runSearch(query, true)}>
                {searching ? <Loader2 size={12} className="animate-spin" /> : null}
                Search DigiKey
              </Button>
            </div>
            {searching && (
              <p role="status" className="flex items-center gap-1 text-[11.5px] text-ink-3">
                <Loader2 size={12} className="animate-spin" aria-label="Searching DigiKey" /> Searching DigiKey…
              </p>
            )}
            {searchInfo && (searchInfo.cached || searchInfo.warning) && (
              <p role="status" className="text-[11.5px] text-ink-3">
                {searchInfo.cached ? "Cached search results" : ""}
                {searchInfo.cached && searchInfo.warning ? " · " : ""}
                {searchInfo.stale ? "Stale results" : ""}
                {searchInfo.stale && searchInfo.warning ? ": " : ""}
                {searchInfo.warning ?? ""}
              </p>
            )}
            {noMatch && (
              <p role="status" className="text-[11.5px] text-ink-2">
                {noMatch}
              </p>
            )}
            {loadingProduct && (
              <p role="status" className="flex items-center gap-1 text-[11.5px] text-ink-3">
                <Loader2 size={12} className="animate-spin" aria-label="Loading DigiKey part" /> Loading DigiKey part…
              </p>
            )}
            {!product && candidates.length > 0 && (
              <ul aria-label="DigiKey match candidates" className="space-y-1">
                {candidates.map((candidate) => (
                  <li key={candidate.partNumber}>
                    <button
                      type="button"
                      aria-label={`Choose ${candidate.partNumber}`}
                      disabled={searching || loadingProduct}
                      onClick={() => void selectCandidate(candidate.partNumber)}
                      className="w-full rounded border border-line bg-chrome px-2 py-1.5 text-left text-[11.5px] text-ink-2 hover:bg-surface disabled:opacity-45"
                    >
                      <span className="mono block truncate text-ink">{candidate.partNumber}</span>
                      <span className="block truncate">
                        {candidate.mpn}
                        {candidate.manufacturer ? ` · ${candidate.manufacturer}` : ""}
                        {candidate.package ? ` · ${candidate.package}` : candidate.packaging ? ` · ${candidate.packaging}` : ""}
                        {candidate.stock !== null && candidate.stock !== undefined ? ` · ${candidate.stock} in stock` : ""}
                        {candidate.unitPriceUsd !== null && candidate.unitPriceUsd !== undefined ? ` · $${candidate.unitPriceUsd}` : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {product && (
              <div aria-label="DigiKey match summary" className="rounded-[8px] border border-line bg-chrome px-3 py-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ink-2">DigiKey part number</span>
                  <span className="mono font-[600] text-ink">{product.partNumber}</span>
                  <button type="button" className="rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-2 hover:bg-surface" onClick={changeMatch}>
                    Change match
                  </button>
                </div>
                <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-[11.5px] sm:grid-cols-2">
                  <div>
                    <dt className="text-ink-3">MPN</dt>
                    <dd className="mono truncate text-ink" title={product.mpn}>
                      {product.mpn}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">Manufacturer</dt>
                    <dd className="truncate text-ink">{product.manufacturer || "-"}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-ink-3">Description</dt>
                    <dd className="text-ink">{product.description || "-"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">Package</dt>
                    <dd className="text-ink">{product.package ?? "-"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">Packaging</dt>
                    <dd className="text-ink">{product.packaging ?? "-"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">Supplier device package</dt>
                    <dd className="text-ink">{product.supplierDevicePackage ?? "-"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">Datasheet status</dt>
                    <dd className="text-ink">
                      {product.datasheet.status}
                      {product.datasheet.error ? `: ${product.datasheet.error}` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">Cached datasheet PDF</dt>
                    <dd>
                      <button
                        type="button"
                        aria-label="Open cached datasheet PDF"
                        disabled={!cachedPdfSha}
                        title={cachedPdfSha ? product.datasheet.sourceUrl ?? "Cached datasheet PDF" : "No cached datasheet PDF"}
                        onClick={() => {
                          if (cachedPdfSha) window.open(useDigiKey.getState().datasheetUrl(cachedPdfSha), "_blank", "noreferrer")
                        }}
                        className="rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-2 hover:bg-surface disabled:opacity-45"
                      >
                        cached PDF
                      </button>
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-ink-3">DigiKey product URL</dt>
                    <dd>
                      <button
                        type="button"
                        aria-label="Open DigiKey product page"
                        disabled={!product.productUrl}
                        onClick={() => {
                          if (product.productUrl) window.open(product.productUrl, "_blank", "noreferrer")
                        }}
                        className="max-w-full truncate text-left text-[11.5px] text-select hover:underline disabled:text-ink-3 disabled:no-underline"
                      >
                        {product.productUrl ?? "No product URL"}
                      </button>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">Stock</dt>
                    <dd className="text-ink">{product.stock ?? "Unknown"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-3">Price</dt>
                    <dd className="text-ink">
                      {priceBreaks.length ? (
                        <ul aria-label="DigiKey price breaks" className="space-y-0.5">
                          {priceBreaks.map((price) => (
                            <li key={price.quantity}>
                              {price.quantity}+ ${price.unitPriceUsd}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        "No price listed"
                      )}
                    </dd>
                  </div>
                </dl>
              </div>
            )}

            {!product && existing?.digikey && (
              <div aria-label="Stored DigiKey link" className="rounded-[8px] border border-line bg-chrome px-3 py-2 text-[11.5px] text-ink-2">
                <p>
                  DigiKey part number: <span className="mono text-ink">{existing.digikey.partNumber}</span>
                </p>
                <p>MPN: {existing.digikey.mpn}</p>
                {existing.digikey.manufacturer && <p>Manufacturer: {existing.digikey.manufacturer}</p>}
                {existing.digikey.datasheetSha256 && <p className="truncate">Datasheet SHA-256: {existing.digikey.datasheetSha256}</p>}
                {existing.digikey.productUrl && <p className="truncate">{existing.digikey.productUrl}</p>}
                <p className="mt-1 text-ink-3">DigiKey product details for this link are not cached here; saving keeps the existing link.</p>
              </div>
            )}
          </section>

          <section aria-label="Part fields" className="space-y-2">
            <h3 className="text-[12px] font-[650] text-ink-2">Part fields</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[12px] text-ink-2">MPN</span>
                <input className="field mono h-8" aria-label="MPN" value={mpn} onChange={(event) => setMpn(event.target.value)} />
                {values && useProductValue("MPN", mpn, values.mpn, setMpn)}
              </label>
              <label className="block">
                <span className="mb-1 block text-[12px] text-ink-2">Manufacturer</span>
                <input className="field h-8" aria-label="Manufacturer" value={manufacturer} onChange={(event) => setManufacturer(event.target.value)} />
                {values && useProductValue("Manufacturer", manufacturer, values.manufacturer, setManufacturer)}
              </label>
              <label className="block sm:col-span-2">
                <span className="mb-1 block text-[12px] text-ink-2">Description</span>
                <textarea className="field min-h-[52px] py-1.5" aria-label="Description" value={description} onChange={(event) => setDescription(event.target.value)} />
                {values && useProductValue("Description", description, values.description, setDescription)}
              </label>
              <label className="block">
                <span className="mb-1 block text-[12px] text-ink-2">Package</span>
                <input className="field h-8" aria-label="Package" value={pkg} onChange={(event) => setPkg(event.target.value)} />
                {values && useProductValue("Package", pkg, values.package, setPkg)}
              </label>
              <label className="block">
                <span className="mb-1 block text-[12px] text-ink-2">Datasheet URL</span>
                <input className="field mono h-8" aria-label="Datasheet URL" value={datasheet} onChange={(event) => setDatasheet(event.target.value)} />
                {values && useProductValue("Datasheet URL", datasheet, values.datasheet, setDatasheet)}
              </label>
            </div>
          </section>
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          <p className="min-w-0 flex-1 text-[11.5px] text-ink-3">{disabledReason}</p>
          <Button type="button" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          {existing && !existing.digikey && (
            <Button type="button" onClick={() => void saveWithoutLink()} disabled={saving || loadingProduct}>
              Save without DigiKey link
            </Button>
          )}
          <Button type="button" variant="primary" onClick={() => void save()} disabled={saving || loadingProduct || !canSave}>
            {saving ? "Saving…" : saveLabel}
          </Button>
        </footer>
      </div>
    </div>
  )
}
