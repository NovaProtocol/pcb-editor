import type { FabQuote, FabQuoteBoard } from "@cherryblossom/api-contract"
import { ExternalLink, Loader2 } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { oshParkQuote, pricedAs, quoteBoard } from "../export/fabQuote"
import { sendToOshPark } from "../export/oshPark"
import { pcbwayUpload } from "../export/pcbway"
import type { Project } from "../model/types"
import { fabQuoteSource, type FabQuoteSource } from "../store/fabQuotes"
import { useProjectStore } from "../store/projectStore"
import { Button } from "../ui/controls"
import { JlcpcbFiles } from "./JlcpcbFiles"

// The fabs to order the board from, under the fabrication files in the Export dialog, in this order: PCBWay, JLCPCB, OSH Park. The Fabrication
// panel (`FabricationPanel.tsx`) shows the same in its own rows, on the hooks here (`usePcbwayQuote`, `useSendBoard`).
// PCBWay's row has its price (since December 4, 2026; none from November 27): PCBWay's quote, asked by the host
// (`FabQuoteSource.quote`), at a quantity picked in the row. The other fabs show none: each prices the board on its own site.
// "Order on PCBWay" sends the Gerbers, drill files, BOM and pick-and-place file through the host to a cart on PCBWay's site;
// JLCPCB has no way in for another tool, so its files download in its formats to upload there by hand (`JlcpcbFiles.tsx`);
// OSH Park's documented upload takes the board to a page on OSH Park. Either way the user orders on the fab's site, on their
// own account.

/** Quantities PCBWay's quote lists, from its smallest, the one its own order page starts on. */
export const QUANTITIES = [5, 10, 15, 20, 25, 30, 50, 100, 200, 500, 1000]

export const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })

const PCBWAY_HINT = "Sends the fabrication files, the BOM and the pick-and-place file to PCBWay, whose page fills in the size and layers; you set the rest there and order, with assembly if you want it."
export const OSH_PARK_HINT = "Uploads the Gerbers and drill files to OSH Park, where you check the board and order."

export function FabOrders({ placed, disabled }: { placed: () => Project; disabled: boolean }) {
  const project = useProjectStore((s) => s.project)
  const board = useMemo(() => (project ? quoteBoard(project) : null), [project])
  // Only what OSH Park can't make, or makes differently: its price list is not shown, so the quantity doesn't matter.
  const osh = useMemo(() => (board ? oshParkQuote(board, 3) : null), [board])
  if (!board) return null
  const source = fabQuoteSource()
  const toPcbway = source?.sendToPcbway?.bind(source)

  return (
    <section className="mt-5" aria-labelledby="fab-orders">
      <h3 id="fab-orders" className="text-[11px] font-[600] uppercase tracking-[0.04em] text-ink-3">
        Order
      </h3>
      <ul className="mt-2 divide-y divide-line overflow-hidden rounded-[8px] border border-line">
        {source && toPcbway && (
          <li className="px-3 py-2.5" data-fab="pcbway">
            <PcbwayPrice source={source} board={board} disabled={disabled} />
            <OrderButton
              fab="PCBWay"
              what="files"
              hint={PCBWAY_HINT}
              send={async () => toPcbway(await pcbwayUpload(placed()))}
              disabled={disabled}
            />
          </li>
        )}
        <JlcpcbFiles placed={placed} disabled={disabled} />
        {osh && (
          <li className="px-3 py-2.5" data-fab="oshpark">
            <FabName>OSH Park</FabName>
            {!osh.ok ? (
              <div className="mt-0.5 text-[12px] leading-[1.45] text-ink-2">{osh.message}</div>
            ) : (
              <>
                {osh.differs.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-[11.5px] leading-[1.45] text-warn" data-testid="oshpark-differs">
                    {osh.differs.map((d) => (
                      <li key={d}>{d}.</li>
                    ))}
                  </ul>
                )}
                <OrderButton
                  fab="OSH Park"
                  what="Gerbers"
                  hint={OSH_PARK_HINT}
                  send={() => sendToOshPark(placed())}
                  disabled={disabled}
                />
              </>
            )}
          </li>
        )}
      </ul>
    </section>
  )
}

function FabName({ children }: { children: string }) {
  return <div className="text-[13px] font-[600] text-ink">{children}</div>
}

type Asked = { state: "loading" } | { state: "done"; quote: FabQuote | null; message: string | null } | { state: "failed"; message: string }

/** PCBWay's price for the bare boards at a quantity the user picks, asked again when a figure of the board that moves it changes. */
export function usePcbwayQuote(source: FabQuoteSource, board: FabQuoteBoard) {
  const [quantity, setQuantity] = useState(QUANTITIES[0])
  const [asked, setAsked] = useState<Asked>({ state: "loading" })
  // The board's figures as a key: an edit elsewhere on the board that changes none of them asks nothing again.
  const key = JSON.stringify(board)

  useEffect(() => {
    const controller = new AbortController()
    setAsked({ state: "loading" })
    // A moment's pause, so stepping through quantities asks for the one stopped at.
    const timer = setTimeout(() => {
      source
        .quote(JSON.parse(key) as FabQuoteBoard, quantity, controller.signal)
        .then((results) => {
          const result = results.find((r) => r.fab === "pcbway")
          setAsked({ state: "done", quote: result?.ok ? result.quote : null, message: result && !result.ok ? result.message : null })
        })
        .catch((e) => {
          if (!controller.signal.aborted) setAsked({ state: "failed", message: e instanceof Error ? e.message : String(e) })
        })
    }, 300)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [source, key, quantity])

  return { quantity, setQuantity, asked, quote: asked.state === "done" ? asked.quote : null }
}

/** "3-5 days", or as PCBWay words it. */
export const shippingDays = (days: string) => (/\d$/.test(days) ? `${days} days` : days)

/**
 * PCBWay's name and its price for the bare boards: its cheapest build that isn't express, the shipping to where the user
 * connects from, and what the board was priced as. A host that has no key for it answers no PCBWay result, and the row then
 * shows no price.
 */
function PcbwayPrice({ source, board, disabled }: { source: FabQuoteSource; board: FabQuoteBoard; disabled: boolean }) {
  const { quantity, setQuantity, asked, quote: q } = usePcbwayQuote(source, board)
  const shipping = q?.shipping
  return (
    <>
      <div className="flex min-h-7 items-center justify-between gap-3">
        <FabName>PCBWay</FabName>
        {(asked.state === "loading" || q) && (
          <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-ink-2">
            {q ? (
              <span className="text-[13.5px] font-[600] tabular-nums text-ink" data-testid="pcbway-price">
                {usd.format(q.price)}
              </span>
            ) : (
              <Loader2 size={13} className="animate-spin" aria-label="Asking PCBWay for its price" />
            )}
            for
            <select className="field h-7 w-[72px]" aria-label="How many boards" value={quantity} disabled={disabled} onChange={(e) => setQuantity(Number(e.target.value))}>
              {QUANTITIES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            boards
          </span>
        )}
      </div>
      {asked.state === "failed" && <div className="mt-0.5 text-[12px] leading-[1.45] text-ink-2">PCBWay's price couldn't be read: {asked.message}</div>}
      {asked.state === "done" && asked.message && <div className="mt-0.5 text-[12px] leading-[1.45] text-ink-2">{asked.message}</div>}
      {q && (
        <>
          <div className="mt-0.5 text-[12px] leading-[1.45] text-ink-2">
            {[
              q.buildDays !== null && `Made in ${q.buildDays} ${q.buildDays === 1 ? "day" : "days"}`,
              shipping && `${shipping.method} to ${shipping.country} ${usd.format(shipping.cost)}${shipping.days ? `, ${shippingDays(shipping.days)}` : ""}`,
              "PCBWay's live price",
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {/* The board's own settings, not the fab's defaults: an ENIG board is priced as ENIG, and the finish moves the price most. */}
          <div className="mt-0.5 text-[11.5px] leading-[1.45] text-ink-3" data-testid="priced-as">
            Bare boards: {pricedAs(board)}, as the board is set. Before taxes and duties; PCBWay confirms it when you order.
          </div>
          {q.adjusted.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-[11.5px] leading-[1.45] text-ink-3">
              {q.adjusted.map((a) => (
                <li key={a}>{a}.</li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  )
}

export type Sending = { state: "idle" } | { state: "sending" } | { state: "sent"; url: string; opened: boolean } | { state: "failed"; message: string }

/** Send the board to a fab, then open the fab's page with it, in a tab opened on the click so no popup blocker takes it. */
export function useSendBoard(fab: string, send: () => Promise<string>) {
  const [sending, setSending] = useState<Sending>({ state: "idle" })

  async function order() {
    if (sending.state === "sending") return
    // Opened on the click itself, so no popup blocker takes it; it goes to the fab's page once the upload answers.
    const tab = window.open("", "_blank")
    if (tab) {
      tab.opener = null
      tab.document.title = `Sending your board to ${fab}`
      tab.document.body.style.font = "14px system-ui, sans-serif"
      tab.document.body.textContent = `Sending your board to ${fab}…`
    }
    setSending({ state: "sending" })
    try {
      const url = await send()
      if (tab && !tab.closed) tab.location.href = url
      setSending({ state: "sent", url, opened: !!tab && !tab.closed })
    } catch (e) {
      tab?.close()
      setSending({ state: "failed", message: e instanceof Error ? e.message : String(e) })
    }
  }

  return { sending, order }
}

/** Order on a fab: a button and, beside it, what it does or how the sending went. */
function OrderButton({ fab, what, hint, send, disabled }: { fab: string; what: string; hint: string; send: () => Promise<string>; disabled: boolean }) {
  const { sending, order } = useSendBoard(fab, send)

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button onClick={() => void order()} disabled={disabled || sending.state === "sending"} aria-label={`Order on ${fab}`}>
        {sending.state === "sending" ? <Loader2 size={13} className="animate-spin" /> : <ExternalLink size={13} />}
        {sending.state === "sending" ? `Sending the ${what}…` : `Order on ${fab}`}
      </Button>
      <span className="text-[11.5px] leading-[1.45] text-ink-3" role={sending.state === "failed" ? "alert" : "status"}>
        <SendingWords fab={fab} hint={hint} sending={sending} />
      </span>
    </div>
  )
}

/** What ordering on a fab does, then how the sending went. */
export function SendingWords({ fab, hint, sending }: { fab: string; hint: string; sending: Sending }) {
  if (sending.state === "failed") return <span className="text-danger">{sending.message}</span>
  if (sending.state !== "sent") return sending.state === "idle" ? hint : null
  return sending.opened ? (
    `Opened on ${fab} in a new tab.`
  ) : (
    <a className="underline hover:text-ink" href={sending.url} target="_blank" rel="noreferrer">
      Open your board on {fab}
    </a>
  )
}
