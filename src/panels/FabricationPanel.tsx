import { Box, Braces, ChevronRight, CircleAlert, CircleCheck, CircuitBoard, Crosshair, Download, ExternalLink, FileJson, FileText, Loader2, Package, RefreshCw, Table2, TriangleAlert } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { revealComponent } from "../editor/schematic/sheetActions"
import { oshParkQuote, pricedAs, quoteBoard } from "../export/fabQuote"
import { sendToOshPark } from "../export/oshPark"
import { pcbwayUpload } from "../export/pcbway"
import { bomLines } from "../export/bom"
import { normalizeDigiKeyMpn } from "../model/digikey"
import { costTotals, lineCost, normalizeBoardCount, parseCustomPrice } from "../model/digikeyCost"
import { updateComponent } from "../model/ops"
import { onBoard } from "../model/partFlags"
import { formatLength } from "../model/rules"
import { resolvedComponents } from "../model/ruleAreas"
import { copperCount } from "../model/stack"
import type { ComponentInstance, Project } from "../model/types"
import { basePartId } from "../model/units"
import { getConnectivity, getErc, useFillTick } from "../store/analysis"
import { relinkSummaryText, repositoryEntryForPart, resolveBomLineDigiKey, useDigiKey } from "../store/digikey"
import { usePartsRepository } from "../store/partsRepository"
import { fabQuoteSource, type FabQuoteSource } from "../store/fabQuotes"
import { projectApi, useProjectStore } from "../store/projectStore"
import type { ExportFormat } from "../store/settings"
import { uiApi, useUi } from "../store/uiStore"
import { ReadOnly, Row, Section, useLengthUnit } from "../ui/form"
import { Select } from "../ui/select"
import { CopperWeightField, FinishSelect, ThicknessSelect } from "./boardFields"
import { checksOf, checkTotals } from "./ChecksPanel"
import { FORMATS } from "./ExportDialog"
import { listRefs, placedProject, plural } from "./exportFiles"
import { boardReadiness, connectionsNeeded, partNumbers, unplacedParts } from "./fabReadiness"
import { OSH_PARK_HINT, QUANTITIES, SendingWords, shippingDays, usd, usePcbwayQuote, useSendBoard } from "./FabOrders"
import { lcscWords, savedWords, useJlcpcbFiles } from "./JlcpcbFiles"
import { revealOnBoard } from "./ProjectPanel"

/**
 * The Fabrication tab of the right panel: from the board to a fab without a dialog. Whether it is ready, the order on PCBWay at its live price,
 * the other fabs, and what the board is made of beside the price that moves with it, on the Export dialog's own code (`fabReadiness.ts`,
 * `FabOrders.tsx`, `JlcpcbFiles.tsx`). Its files open that dialog, each on its own format, where it is described, set up and downloaded.
 */
export function FabricationPanel() {
  const live = useProjectStore((s) => s.project)
  // During a drag, the board as it began: every frame of one is a new project, and all of this goes through the whole board.
  const base = useProjectStore((s) => s.transientBase)
  const digikeyConnected = useDigiKey((s) => s.connected)
  const project = base ?? live
  if (!project) return null
  return (
    <aside aria-label="Fabrication" className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <Readiness project={project} />
        {digikeyConnected && <ComponentCost project={project} />}
        <Orders project={project} />
        <BoardFacts project={project} />
      </div>
    </aside>
  )
}

/** A quiet link at the end of a row. */
const LINK = "shrink-0 rounded font-medium text-select outline-none hover:underline focus-visible:ring-2 focus-visible:ring-select/40"
/** A row that is a button, its hover reaching a little past the section's text on both sides. */
const ACTION = "-mx-1.5 flex h-7 min-w-0 items-center gap-2 rounded-[6px] px-1.5 text-left text-[12.5px] text-ink outline-none transition-colors hover:bg-chrome focus-visible:bg-select-soft disabled:opacity-45 disabled:hover:bg-transparent"
const NOTE = "text-[11.5px] leading-[1.45] text-ink-3"

// ---------- is it ready ----------

type Tone = "ok" | "warn" | "error" | "wait"

const TONE_ICON: Record<Tone, ReactNode> = {
  ok: <CircleCheck size={14} className="shrink-0 text-ok" aria-label="Clear" />,
  warn: <TriangleAlert size={14} className="shrink-0 text-warn" aria-label="To review" />,
  error: <CircleAlert size={14} className="shrink-0 text-danger" aria-label="Error" />,
  wait: <Loader2 size={14} className="shrink-0 animate-spin text-ink-3" aria-label="Checking" />,
}

interface Check {
  label: string
  tone: Tone
  value: string
  action?: { label: string; title: string; run: () => void }
}

/** Show parts where the user is: on their sheet from the schematic (the first of them), else on the board, all framed and selected. */
function showParts(parts: ComponentInstance[]) {
  if (uiApi().view === "schematic") revealComponent(parts[0])
  else revealOnBoard(parts, parts.map((c) => `c:${c.id}`))
}

/** How long after the last edit on the schematic readiness is worked out again, as the checks' counts are (`CheckCounter`). */
const SETTLE_MS = 300

/**
 * The project readiness reads. On the PCB and in 3D the view's own analysis of it is reused. On the schematic nothing else analyses the board,
 * and analysing it on the page's thread took 0.1 s an edit on a board of a hundred parts: there it is the project once edits settle, on idle time.
 */
function useSettled(project: Project): Project {
  const schematic = useUi((s) => s.view === "schematic")
  const [settled, setSettled] = useState(project)
  useEffect(() => {
    if (settled === project) return
    if (!schematic) return setSettled(project)
    let idle = 0
    const timer = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(() => setSettled(project), { timeout: 1000 })
      else setSettled(project)
    }, SETTLE_MS)
    return () => {
      window.clearTimeout(timer)
      if (idle && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle)
    }
  }, [schematic, project, settled])
  // Another project is never shown with the last one's readiness.
  return schematic && settled.id === project.id ? settled : project
}

function Readiness({ project: live }: { project: Project }) {
  const project = useSettled(live)
  // A refill done off the page's thread changes the tick, and the checks are asked again.
  const tick = useFillTick((s) => s.tick)
  const { checks, warning } = useMemo(() => {
    const conn = getConnectivity(project)
    const board = boardReadiness(project)
    const parts = resolvedComponents(project).filter(onBoard)
    const unplaced = unplacedParts(project).length
    const needed = connectionsNeeded(conn, new Set(parts.filter((c) => c.pcb.placed).map((c) => c.id)))
    const sch = checkTotals(checksOf(project, conn, null, getErc(project)))
    const numbers = partNumbers(project)
    const openChecks = { label: "Show", title: "Show them in Rule checks", run: () => uiApi().openPanel("checks") }
    const { errors, warnings, unrouted } = board.checks ?? { errors: 0, warnings: 0, unrouted: 0 }
    const wait = !board.checks
    // As the checks count them: what blocks fabrication, else what is worth a look.
    const found = (e: number, w: number): Pick<Check, "tone" | "value" | "action"> => ({
      tone: e ? "error" : w ? "warn" : "ok",
      value: e || !w ? plural(e, "error") : plural(w, "warning"),
      ...(e + w > 0 && { action: openChecks }),
    })
    const rows: Check[] = [
      { label: "Design rules (DRC)", ...(wait ? { tone: "wait", value: "Checking…" } : found(errors, warnings)) },
      { label: "Unrouted", tone: wait ? "wait" : unrouted ? "warn" : "ok", value: wait ? "Checking…" : needed ? `${unrouted} of ${needed}` : "None to route", ...(unrouted > 0 && { action: openChecks }) },
      { label: "Schematic (ERC)", ...found(sch.errors, sch.warnings) },
    ]
    // Only when there is something to say of it: an empty board isn't ready, and an export places the parts still off it.
    if (!parts.length) rows.push({ label: "Parts on the board", tone: "warn", value: "None yet" })
    else if (unplaced) rows.push({ label: "Parts on the board", tone: "warn", value: `${parts.length - unplaced} of ${parts.length}` })
    if (numbers.total) {
      const { missing, total } = numbers
      const refs = missing.map((c) => c.ref)
      rows.push({
        label: "BOM part numbers",
        tone: missing.length ? "warn" : "ok",
        value: `${total - missing.length} of ${total}`,
        ...(missing.length > 0 && { action: { label: missing.length <= 3 ? `Show ${refs.join(", ")}` : "Show", title: `No manufacturer or LCSC part number, which assembly needs: ${listRefs(refs)}`, run: () => showParts(missing) } }),
      })
    }
    return { checks: rows, warning: board.warning }
  }, [project, tick])

  const waiting = checks.some((c) => c.tone === "wait")
  const review = checks.filter((c) => c.tone === "warn" || c.tone === "error").length + (warning ? 1 : 0)
  return (
    <Section
      title="Readiness"
      id="fab-ready"
      action={
        <span role="status" data-testid="fab-ready" className={`text-[12px] font-medium ${review ? "text-warn" : waiting ? "text-ink-3" : "text-ok"}`}>
          {review ? `${review} to review` : waiting ? "Checking…" : "Ready to order"}
        </span>
      }
    >
      {/* Edge to edge, so a row to review is a band across the panel. */}
      <ul className="-mx-4 text-[12.5px]">
        {checks.map((c) => (
          <li key={c.label} data-check={c.label} className={`flex min-h-7 items-center gap-2 px-4 ${c.tone === "warn" ? "bg-warn/10" : c.tone === "error" ? "bg-danger-soft" : ""}`}>
            {TONE_ICON[c.tone]}
            <span className="min-w-0 flex-1 py-1 leading-[1.3] text-ink">{c.label}</span>
            <span className={`mono shrink-0 text-[12px] ${c.tone === "wait" ? "text-ink-3" : "text-ink"}`}>{c.value}</span>
            {c.action && (
              <button type="button" title={c.action.title} aria-label={`${c.action.label}: ${c.label}`} onClick={c.action.run} className={LINK}>
                {c.action.label}
              </button>
            )}
          </li>
        ))}
        {warning && (
          <li data-check="Outline" className="flex gap-2 bg-warn/10 px-4 py-1.5 leading-[1.45] text-ink">
            <TriangleAlert size={14} className="mt-[2px] shrink-0 text-warn" aria-label="To review" />
            {warning}
          </li>
        )}
      </ul>
    </Section>
  )
}

// ---------- component cost ----------

const sameProps = (a: Record<string, string>, b: Record<string, string>) => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

/** One line the Component cost panel lists: a missing line or a line with a manual price. */
function CostLineRow({
  line,
  reason,
  viewer,
  onReveal,
  onSetPrice,
  onExclude,
}: {
  line: { refs: string[]; priceText: string }
  reason: string
  viewer: boolean
  onReveal: () => void
  onSetPrice: (text: string) => boolean
  onExclude: () => void
}) {
  const [draft, setDraft] = useState(line.priceText)
  useEffect(() => {
    setDraft(line.priceText)
  }, [line.priceText])
  const commit = () => {
    const text = draft.trim()
    if (text === "" && line.priceText === "") {
      setDraft("")
      return
    }
    if (text !== "" && parseCustomPrice(text) === null) {
      setDraft(line.priceText)
      return
    }
    if (!onSetPrice(text)) setDraft(line.priceText)
    else setDraft(text)
  }
  return (
    <li className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <button type="button" className={`${LINK} max-w-full truncate text-left text-[11.5px] text-ink-2`} title={`Show ${line.refs.join(", ")}`} onClick={onReveal}>
        {line.refs.join(", ")}: {reason}
      </button>
      <input
        type="text"
        inputMode="decimal"
        aria-label="Set price ($)"
        placeholder="Set price ($)"
        className="field mono h-6 w-[92px] text-[11px]"
        value={draft}
        disabled={viewer}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault()
            commit()
            ;(e.target as HTMLInputElement).blur()
          } else if (e.key === "Escape") {
            setDraft(line.priceText)
            ;(e.target as HTMLInputElement).blur()
          }
        }}
      />
      <button
        type="button"
        aria-label="Exclude from BOM"
        disabled={viewer}
        onClick={onExclude}
        className="shrink-0 rounded px-1 text-[11.5px] font-medium text-select outline-none hover:underline focus-visible:ring-2 focus-visible:ring-select/40 disabled:opacity-45 disabled:hover:no-underline"
      >
        Exclude from BOM
      </button>
    </li>
  )
}

function ComponentCost({ project }: { project: Project }) {
  const viewer = useProjectStore((s) => s.role === "viewer")
  const entries = usePartsRepository((s) => s.entries)
  const products = useDigiKey((s) => s.products)
  const mpnLookups = useDigiKey((s) => s.mpnLookups)
  const loadingMap = useDigiKey((s) => s.loading)
  const errors = useDigiKey((s) => s.errors)
  const status = useDigiKey((s) => s.status)
  const statusError = useDigiKey((s) => s.statusError)
  const [rechecking, setRechecking] = useState(false)
  const [recheckError, setRecheckError] = useState<string | null>(null)
  const [linkingBoard, setLinkingBoard] = useState(false)
  const [linkBoardError, setLinkBoardError] = useState<string | null>(null)
  const [boardSummary, setBoardSummary] = useState<string | null>(null)
  const committed = normalizeBoardCount(project.boardCount)
  const [draft, setDraft] = useState(String(committed))
  const [boardError, setBoardError] = useState<string | null>(null)
  const lastCommitted = useRef(committed)

  useEffect(() => {
    lastCommitted.current = committed
    setDraft(String(committed))
    setBoardError(null)
  }, [committed, project.id])

  const lines = useMemo(() => bomLines(project), [project])
  const linkedPartNumbers = useMemo(() => {
    const set = new Set<string>()
    for (const line of lines) {
      if (line.customPrice !== null) continue
      const entry = repositoryEntryForPart(entries, { partId: line.partId, mpn: line.mpn })
      const partNumber = entry?.digikey?.partNumber
      if (partNumber) set.add(partNumber)
    }
    return [...set].sort()
  }, [entries, lines])
  const linkedKey = linkedPartNumbers.join("|")
  const unresolvedMpns = useMemo(() => {
    const unique = new Map<string, string>()
    for (const line of lines) {
      if (line.customPrice !== null) continue
      const entry = repositoryEntryForPart(entries, { partId: line.partId, mpn: line.mpn })
      if (entry) continue
      const trimmed = line.mpn.trim()
      const key = normalizeDigiKeyMpn(trimmed)
      if (key && !unique.has(key)) unique.set(key, trimmed)
    }
    return [...unique.values()].sort()
  }, [entries, lines])

  useEffect(() => {
    if (!status && !statusError) void useDigiKey.getState().refreshStatus()
  }, [status, statusError])

  useEffect(() => {
    if (!linkedPartNumbers.length) return
    void useDigiKey.getState().loadProducts(linkedPartNumbers)
    // The joined part numbers key changes only when the board's linked parts change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedKey])

  useEffect(() => {
    if (!unresolvedMpns.length) return
    void useDigiKey.getState().loadMpnProducts(unresolvedMpns)
  }, [unresolvedMpns])

  const boardComponents = useMemo(() => resolvedComponents(project).filter(onBoard), [project])
  const linkedRepositoryIds = useMemo(() => {
    const ids = new Set<string>()
    for (const line of lines) {
      const entry = repositoryEntryForPart(entries, { partId: line.partId, mpn: line.mpn })
      if (entry?.digikey) ids.add(entry.id)
    }
    return [...ids].sort()
  }, [entries, lines])

  const rows = useMemo(
    () =>
      lines.map((line) => {
        const resolution = resolveBomLineDigiKey({ partId: line.partId, mpn: line.mpn }, entries, { products, mpnLookups })
        return {
          line,
          resolution,
          product: resolution.product,
          cost: lineCost(line.refs.length, committed, resolution.product, resolution.linked, line.customPrice),
        }
      }),
    [committed, entries, lines, mpnLookups, products],
  )
  const totals = useMemo(
    () =>
      costTotals(
        rows.map((r) => r.cost),
        committed,
      ),
    [rows, committed],
  )
  const missing = rows.filter((r) => r.cost.status !== "priced" && r.cost.status !== "custom")
  const listed = rows.filter((r) => r.cost.status !== "priced")
  const mpnLinkedRows = rows.filter((r) => r.cost.status !== "custom" && r.resolution.source === "mpn" && r.resolution.linked)
  const mpnPending = lines.some((line) => {
    if (line.customPrice !== null) return false
    const entry = repositoryEntryForPart(entries, { partId: line.partId, mpn: line.mpn })
    if (entry) return false
    const key = normalizeDigiKeyMpn(line.mpn)
    if (!key) return false
    const lookup = mpnLookups[key]
    return !lookup || lookup.status === "pending"
  })
  const loading = linkedPartNumbers.some((pn) => loadingMap[pn]) || mpnPending
  const firstError =
    linkedPartNumbers.map((pn) => errors[pn]).find((e) => !!e) ??
    rows.map((r) => (r.cost.status !== "custom" && r.resolution.source === "mpn" ? r.resolution.lookup?.error : null)).find((e) => !!e) ??
    null
  const configured = status?.configured !== false
  const warning = statusError ?? (!configured ? "DigiKey isn't configured on this server; showing cached prices." : null) ?? (firstError && !totals.priced ? firstError : null)
  const noCachedData = !!warning && rows.every((r) => !r.product && r.cost.status !== "custom")
  const allPriced = lines.length > 0 && totals.priced === lines.length
  const empty = lines.length === 0

  const commitBoardCount = () => {
    if (viewer) return
    const text = draft.trim()
    const value = Number(text)
    if (!text || !Number.isInteger(value) || value < 1 || value > 100000) {
      setBoardError("Enter a positive whole number of boards.")
      setDraft(String(lastCommitted.current))
      return
    }
    setBoardError(null)
    if (value === lastCommitted.current) {
      setDraft(String(value))
      return
    }
    lastCommitted.current = value
    projectApi().commit((p) => {
      const next = { ...p }
      if (value === 1) delete next.boardCount
      else next.boardCount = value
      return next
    })
  }

  const recheckAll = async () => {
    if (rechecking || !linkedRepositoryIds.length) return
    setRechecking(true)
    setRecheckError(null)
    try {
      const result = await useDigiKey.getState().recheckBatch(linkedRepositoryIds)
      await usePartsRepository.getState().refresh()
      const message = result.failed > 0 ? `Rechecked ${result.refreshed} parts; ${result.failed} failed.` : `Rechecked ${result.refreshed} parts on DigiKey.`
      uiApi().showNotice(message)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setRecheckError(message)
      uiApi().showNotice(message)
    } finally {
      setRechecking(false)
    }
  }

  const saveAndLinkBoard = async () => {
    if (linkingBoard || viewer) return
    setLinkingBoard(true)
    setLinkBoardError(null)
    setBoardSummary(null)
    try {
      const result = await useDigiKey.getState().relinkBoard(project.id)
      await usePartsRepository.getState().refresh()
      await useDigiKey.getState().refreshStatus()
      const summary = relinkSummaryText(result)
      setBoardSummary(summary)
      uiApi().showNotice(summary)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setLinkBoardError(message)
      uiApi().showNotice(message)
    } finally {
      setLinkingBoard(false)
    }
  }

  const applyLineProps = (line: (typeof rows)[number]["line"], update: (props: Record<string, string>) => Record<string, string> | null) => {
    if (viewer) return
    const refs = new Set(line.refs)
    const partId = basePartId(line.partId)
    projectApi().commit((p) => {
      const targets = p.components.filter((c) => refs.has(c.ref) && basePartId(c.partId) === partId)
      if (!targets.length) return p
      let next = p
      let changed = false
      for (const c of targets) {
        const props = update(c.props)
        if (!props || sameProps(props, c.props)) continue
        next = updateComponent(next, c.id, { props })
        changed = true
      }
      return changed ? next : p
    })
  }

  const setLinePrice = (line: (typeof rows)[number]["line"], text: string): boolean => {
    if (text !== "" && parseCustomPrice(text) === null) return false
    applyLineProps(line, (props) => {
      const next = { ...props }
      if (text === "") delete next.price
      else next.price = text
      return next
    })
    return true
  }

  const excludeLine = (line: (typeof rows)[number]["line"]) => {
    applyLineProps(line, (props) => ({ ...props, excludeFromBom: "true" }))
  }

  const revealMissing = (refs: string[]) => {
    const parts = boardComponents.filter((c) => refs.includes(c.ref))
    if (parts.length) showParts(parts)
  }

  const icon = empty || !allPriced ? (
    <CircleAlert size={14} className="shrink-0 text-danger" aria-label="Some components missing from DigiKey" />
  ) : (
    <CircleCheck size={14} className="shrink-0 text-ok" aria-label="All components found on DigiKey" />
  )

  return (
    <Section title="Component cost" id="fab-cost">
      <div className="flex items-end gap-3">
        <label className="block w-[92px]">
          <span className="mb-1 block text-[12px] text-ink-2">Boards</span>
          <input
            type="number"
            min={1}
            step={1}
            aria-label="Board count"
            className="field mono h-8"
            value={draft}
            disabled={viewer}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitBoardCount}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                commitBoardCount()
                ;(e.target as HTMLInputElement).blur()
              }
            }}
          />
        </label>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[12.5px] font-[600] text-ink">
            {icon}
            <span data-testid="fab-component-cost-board">{empty ? "No components on the board" : noCachedData ? "Component cost unavailable" : `Component cost ${usd.format(totals.totalBoardCostUsd)} / board`}</span>
            {loading && <Loader2 size={13} className="shrink-0 animate-spin text-ink-3" aria-label="Checking DigiKey data" />}
          </div>
          {!empty && !noCachedData && (
            <p className="mt-0.5 text-[11.5px] text-ink-2" data-testid="fab-component-cost-batch">
              {usd.format(totals.totalBatchCostUsd)} for {plural(committed, "board")}
            </p>
          )}
        </div>
      </div>
      {boardError && (
        <p role="alert" className="text-[11.5px] text-danger">
          {boardError}
        </p>
      )}
      {!empty && !noCachedData && (
        <p className={NOTE} data-testid="fab-component-cost-breakdown">
          {totals.priced} of {lines.length} components priced{totals.notCounted > 0 ? `, ${totals.notCounted} missing` : ""}
        </p>
      )}
      {!empty && !noCachedData && mpnLinkedRows.length > 0 && (
        <p className={NOTE} data-testid="fab-component-cost-mpn-hint">
          DigiKey by MPN: {mpnLinkedRows.length} {plural(mpnLinkedRows.length, "line")} resolved from the DigiKey cache.
        </p>
      )}
      {warning && (
        <p className={`${NOTE} !text-warn`} role="status" data-testid="fab-component-cost-warning">
          {warning}
        </p>
      )}
      {recheckError && (
        <p className="text-[11.5px] text-danger" role="alert">
          {recheckError}
        </p>
      )}
      <button
        type="button"
        aria-label="Recheck all on DigiKey"
        onClick={() => void recheckAll()}
        disabled={rechecking || !linkedRepositoryIds.length}
        className={ACTION}
      >
        {rechecking ? <Loader2 size={13} className="shrink-0 animate-spin text-ink-2" /> : <RefreshCw size={13} className="shrink-0 text-ink-2" />}
        <span className="min-w-0 flex-1">{rechecking ? "Rechecking on DigiKey…" : "Recheck all on DigiKey"}</span>
      </button>
      {missing.length > 0 && rows.some((row) => !row.resolution.linked) && !viewer && (
        <button type="button" aria-label="Save and link board parts" onClick={() => void saveAndLinkBoard()} disabled={linkingBoard} className={ACTION}>
          {linkingBoard ? <Loader2 size={13} className="shrink-0 animate-spin text-ink-2" /> : <Package size={13} className="shrink-0 text-ink-2" />}
          <span className="min-w-0 flex-1">{linkingBoard ? "Saving and linking board parts…" : "Save and link board parts"}</span>
        </button>
      )}
      {boardSummary && (
        <p className={NOTE} role="status" data-testid="relink-board-summary">
          {boardSummary}
        </p>
      )}
      {linkBoardError && (
        <p className="text-[11.5px] text-danger" role="alert">
          {linkBoardError}
        </p>
      )}
      {listed.length > 0 && (
        <ul className="mt-0.5 space-y-0.5 text-[11.5px] text-ink-2" aria-label="Components missing from DigiKey">
          {listed.slice(0, 4).map(({ line, cost }) => {
            const reason =
              cost.status === "custom"
                ? `Custom ${usd.format(cost.unitPriceUsd ?? 0)}`
                : cost.status === "no price"
                  ? "no DigiKey price"
                  : cost.status === "missing"
                    ? "DigiKey data missing"
                    : "not linked"
            return (
              <CostLineRow
                key={`${line.partId}:${line.refs.join(",")}`}
                line={line}
                reason={reason}
                viewer={viewer}
                onReveal={() => revealMissing(line.refs)}
                onSetPrice={(text) => setLinePrice(line, text)}
                onExclude={() => excludeLine(line)}
              />
            )
          })}
          {listed.length > 4 && <li className={NOTE}>+{listed.length - 4} more</li>}
        </ul>
      )}
    </Section>
  )
}

// ---------- ordering ----------

/** The ways to have it made and the files, in the order they are reached for. */
function Orders({ project }: { project: Project }) {
  const board = useMemo(() => quoteBoard(project), [project])
  const osh = useMemo(() => oshParkQuote(board, 3), [board])
  const source = fabQuoteSource()
  const others = (title: string) => (
    <Section title={title} id="fab-others">
      <JlcpcbRow project={project} />
      <OshParkRow osh={osh} />
    </Section>
  )
  // A host that sends no board to PCBWay (the editor on its own) has the other fabs in its place.
  if (!source?.sendToPcbway) {
    return (
      <>
        {others("Order")}
        <Files />
      </>
    )
  }
  return (
    <>
      <PcbwayOrder source={source} board={board} />
      <Files />
      {others("Other fabs")}
    </>
  )
}

/** A line of the price: what it is for, and how much. */
function PriceLine({ label, value, total = false, testid }: { label: ReactNode; value: ReactNode; total?: boolean; testid?: string }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 text-[12.5px] ${total ? "border-t border-line pt-1.5 font-[600] text-ink" : "text-ink-2"}`}>
      <span className="min-w-0">{label}</span>
      <span className="mono shrink-0 text-ink" data-testid={testid}>
        {value}
      </span>
    </div>
  )
}

function PcbwayOrder({ source, board }: { source: FabQuoteSource; board: ReturnType<typeof quoteBoard> }) {
  const { quantity, setQuantity, asked, quote: q } = usePcbwayQuote(source, board)
  const { sending, order } = useSendBoard("PCBWay", async () => source.sendToPcbway!(await pcbwayUpload(placedProject())))
  const shipping = q?.shipping
  const loading = asked.state === "loading"
  const busy = sending.state === "sending"
  return (
    <Section title="Order on PCBWay" id="fab-pcbway">
      {/* A host with no key for PCBWay's prices answers none: then the button alone. */}
      {(loading || q) && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className="mb-1 block text-[12px] text-ink-2">Boards</span>
              <Select aria-label="How many boards" value={String(quantity)} options={QUANTITIES.map((n) => ({ value: String(n), label: String(n) }))} onValueChange={(n) => setQuantity(Number(n))} />
            </div>
            <div>
              <span className="mb-1 block text-[12px] text-ink-2">Made in</span>
              <span className="flex h-8 items-center text-[13px] text-ink">{loading ? <Loader2 size={13} className="animate-spin text-ink-3" aria-label="Asking PCBWay for its price" /> : q?.buildDays != null ? plural(q.buildDays, "day") : "Said on PCBWay"}</span>
            </div>
          </div>
          <div className="space-y-1.5" aria-busy={loading}>
            <PriceLine label={`Boards × ${q?.quantity ?? quantity}`} value={q ? usd.format(q.price) : "…"} testid="fab-price" />
            {shipping && <PriceLine label={`${shipping.method} to ${shipping.country}${shipping.days ? `, ${shippingDays(shipping.days)}` : ""}`} value={usd.format(shipping.cost)} />}
            {shipping && q && <PriceLine total label="Estimated total" value={usd.format(q.price + shipping.cost)} testid="fab-total" />}
          </div>
        </>
      )}
      {asked.state === "failed" && <p className="text-[12px] leading-[1.45] text-ink-2">PCBWay's price couldn't be read: {asked.message}</p>}
      {asked.state === "done" && asked.message && <p className="text-[12px] leading-[1.45] text-ink-2">{asked.message}</p>}
      <button
        type="button"
        onClick={() => void order()}
        disabled={busy}
        className="flex h-8 w-full items-center justify-center gap-1.5 rounded-[var(--radius-ctl)] bg-brand px-3 text-[13px] font-medium text-white outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-select/50 disabled:opacity-60"
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : <ExternalLink size={14} />}
        {busy ? "Sending the files…" : "Order on PCBWay"}
      </button>
      <p className={NOTE} role={sending.state === "failed" ? "alert" : "status"}>
        <SendingWords fab="PCBWay" hint="Sends the Gerbers, BOM and pick-and-place file; you finish the order on PCBWay." sending={sending} />
      </p>
      {q && (
        <p className={NOTE} title={`Priced as ${pricedAs(board)}`}>
          PCBWay's live price for bare boards as set under Board, before taxes and duties.
          {q.adjusted.map((a) => ` ${a}.`)}
        </p>
      )}
    </Section>
  )
}

function JlcpcbRow({ project }: { project: Project }) {
  const { parts, noNumber, saving, download } = useJlcpcbFiles(project, placedProject, { stop: false })
  const busy = saving.state === "saving"
  return (
    <div data-fab="jlcpcb">
      <button type="button" onClick={() => void download()} disabled={busy} className={`${ACTION} w-[calc(100%+0.75rem)]`}>
        <Package size={14} className="shrink-0 text-ink-2" />
        <span className="min-w-0 flex-1 truncate">Download for JLCPCB</span>
        <span className="shrink-0 text-[11px] text-ink-3">.zip</span>
        {busy ? <Loader2 size={13} className="shrink-0 animate-spin text-ink-2" /> : <Download size={13} className="shrink-0 text-ink-2" />}
      </button>
      <p className={NOTE} role={saving.state === "failed" ? "alert" : "status"}>
        {saving.state === "failed" ? (
          <span className="text-danger">{saving.message}</span>
        ) : busy ? (
          "Reading JLCPCB's footprints…"
        ) : saving.state === "saved" ? (
          savedWords(saving)
        ) : (
          <>
            Its Gerbers, BOM and CPL, to upload on{" "}
            <a className="underline hover:text-ink" href="https://jlcpcb.com/quote" target="_blank" rel="noreferrer">
              jlcpcb.com
            </a>
            .{parts > 0 && ` ${lcscWords(parts, noNumber)}`}
          </>
        )}
      </p>
    </div>
  )
}

function OshParkRow({ osh }: { osh: ReturnType<typeof oshParkQuote> }) {
  const { sending, order } = useSendBoard("OSH Park", () => sendToOshPark(placedProject()))
  const busy = sending.state === "sending"
  if (!osh.ok) return <p className={NOTE}>{osh.message}</p>
  return (
    <div data-fab="oshpark">
      <button type="button" onClick={() => void order()} disabled={busy} className={`${ACTION} w-[calc(100%+0.75rem)]`}>
        <CircuitBoard size={14} className="shrink-0 text-ink-2" />
        <span className="shrink-0">{busy ? "Sending the Gerbers…" : "Order on OSH Park"}</span>
        <span className="min-w-0 flex-1 truncate text-right text-[11px] text-ink-3">Gerbers, drill</span>
        {busy ? <Loader2 size={13} className="shrink-0 animate-spin text-ink-2" /> : <ExternalLink size={13} className="shrink-0 text-ink-2" />}
      </button>
      <p className={NOTE} role={sending.state === "failed" ? "alert" : "status"}>
        <SendingWords fab="OSH Park" hint={OSH_PARK_HINT} sending={sending} />
      </p>
      {osh.differs.length > 0 && <p className={`${NOTE} mt-0.5 !text-warn`}>{osh.differs.join(". ")}.</p>}
    </div>
  )
}

// ---------- the files ----------

const FILE_ICON: Record<ExportFormat, ReactNode> = {
  fabrication: <Package size={14} />,
  bom: <Table2 size={14} />,
  pnp: <Crosshair size={14} />,
  assembly: <FileText size={14} />,
  "schematic-pdf": <FileText size={14} />,
  kicad: <CircuitBoard size={14} />,
  altium: <CircuitBoard size={14} />,
  "circuit-json": <Braces size={14} />,
  step: <Box size={14} />,
  project: <FileJson size={14} />,
}

/** Every file, each a way into the Export dialog on it: what it holds, its options and the download are there. */
function Files() {
  return (
    <Section title="Export" id="fab-files">
      <div className="grid grid-cols-1 gap-x-5 @[20rem]:grid-cols-2">
        {FORMATS.map((f) => (
          <button
            key={f.id}
            type="button"
            data-format={f.id}
            aria-label={`Export ${f.title}`}
            aria-haspopup="dialog"
            title={f.short}
            onClick={() => uiApi().openExport(f.id)}
            // The files a fab takes come first, on a line of their own.
            className={`${ACTION} ${f.id === "fabrication" ? "font-medium @[20rem]:col-span-2" : ""}`}
          >
            <span className="shrink-0 text-ink-2">{FILE_ICON[f.id]}</span>
            <span className="min-w-0 flex-1 truncate">{f.brief}</span>
            <span className="shrink-0 text-[11px] text-ink-3">{f.ext}</span>
            <ChevronRight size={13} className="shrink-0 text-ink-3" />
          </button>
        ))}
      </div>
    </Section>
  )
}

// ---------- the board ----------

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,200px)] items-center gap-2">
      <span className="text-[12.5px] text-ink-2">{label}</span>
      <div>{children}</div>
    </div>
  )
}

function BoardFacts({ project }: { project: Project }) {
  const viewer = useProjectStore((s) => s.role === "viewer")
  const unit = useLengthUnit()
  const b = project.board
  return (
    // A viewer reads what the board is made of and changes none of it; the files and the orders above are theirs too.
    <ReadOnly.Provider value={viewer}>
      <Section
        title="Board"
        id="fab-board"
        navigation={
          <button type="button" className={`${LINK} text-[12.5px]`} onClick={() => uiApi().openProjectPage("board")}>
            All board settings
          </button>
        }
      >
        <div className="space-y-1">
          <Row label="Size" value={`${formatLength(b.width, unit)} × ${formatLength(b.height, unit)} ${unit}`} mono />
          <Row label="Layers" value={copperCount(b)} mono />
        </div>
        <Fact label="Thickness">
          <ThicknessSelect board={b} label="Thickness" />
        </Fact>
        <Fact label="Copper">
          <CopperWeightField board={b} />
        </Fact>
        <Fact label="Finish">
          <FinishSelect board={b} label="Surface finish" />
        </Fact>
      </Section>
    </ReadOnly.Provider>
  )
}
