import { Check, TriangleAlert } from "lucide-react"
import { useMemo, useState } from "react"
import { checkedText, clearChecked, contradictedBy, markChecked, pinoutSource, untrustedParts } from "../model/partTrust"
import type { CustomPartSpec, Project } from "../model/types"
import { useEditorAccount } from "../store/account"
import { agentBridgeCapability } from "../store/agentBridge"
import { projectApi, useProjectStore } from "../store/projectStore"
import { uiApi } from "../store/uiStore"

// Where a project part's pinout came from, and whether anyone checked it (issue #230, the mark #297 asks for): a line beside the
// part's details in the Inspector and the part editor. A part Checks reports as unverified carries the mark, with Fix pinout (the
// part editor's Pins tab) and I checked this (the user's word for it, which clears the finding for good); one the user checked
// says who and when, and Undo takes the word back.

/** The user marks a part checked against its datasheet, under the host's name for them where it has one. */
export function useMarkChecked() {
  const user = useEditorAccount()?.user
  return (partId: string) => projectApi().commit((p) => markChecked(p, partId, user ? { name: user.name || user.email, id: user.id } : null))
}

/** Whether Checks reports anything about where a part's pinout came from. */
export function useUntrusted(partId: string): boolean {
  const project = useProjectStore((s) => s.project)
  return useMemo(() => !!project && untrustedParts(project as Project).has(partId), [project, partId])
}

export function PinoutTrust({
  spec,
  onFix = () => uiApi().openPartEditor(spec.id, { tab: "pins" }),
  holdCheck,
  className = "",
}: {
  spec: CustomPartSpec
  /** What Fix pinout does: the part editor on its Pins tab, unless already there. */
  onFix?: () => void
  /** Why I checked this waits (unsaved changes to the pins it would vouch for), or nothing. */
  holdCheck?: string
  className?: string
}) {
  const viewer = useProjectStore((s) => s.role === "viewer")
  const me = useEditorAccount()?.user?.id
  const flagged = useUntrusted(spec.id)
  const source = pinoutSource(spec)
  const bridge = !!agentBridgeCapability()
  const sourceLabel = bridge && source.label === "Sakura's memory" ? "the editor's memory" : source.label
  const sourceDetail = bridge && source.detail ? source.detail.replace(/\bSakura\b/g, "The editor") : source.detail
  const verified = spec.source?.verified
  return (
    <div className={`text-[11.5px] leading-snug text-ink-3 ${className}`} data-testid="pinout-trust">
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        {/* The detail (a note, a key, the supplier's confidence) is the source line's beside it, so it is only a tooltip here. */}
        <span title={sourceDetail}>
          Pinout from <span className="font-[600] text-ink-2">{sourceLabel}</span>
        </span>
        {verified ? (
          <span className="inline-flex items-center gap-0.5 rounded-[4px] bg-ok/15 px-1.5 text-[11px] font-medium text-ok">
            <Check size={11} strokeWidth={2.5} /> Checked
          </span>
        ) : flagged ? (
          <span className="inline-flex items-center gap-1 rounded-[4px] bg-warn/15 px-1.5 text-[11px] font-medium text-warn">
            <TriangleAlert size={11} /> Unverified
          </span>
        ) : null}
      </p>
      {verified && (
        <p className="mt-0.5">
          {checkedText(verified, me)}.
          {!viewer && (
            <button
              type="button"
              className="ml-1 text-ink-2 underline-offset-2 hover:text-ink hover:underline"
              title="Take it back: Checks says where its pinout came from again"
              onClick={() => projectApi().commit((p) => clearChecked(p, spec.id))}
            >
              Undo
            </button>
          )}
        </p>
      )}
      {!verified && flagged && !viewer && <TrustActions spec={spec} onFix={onFix} holdCheck={holdCheck} className="mt-1.5" />}
    </div>
  )
}

/**
 * Fix pinout and I checked this, for a part Checks reports (the Checks row, the Inspector, the part editor). Over a supplier whose
 * drawing contradicts the part, I checked this asks first: the user's word wins over the supplier's record, and they see that before
 * it does (a product decision of #230).
 */
export function TrustActions({
  spec,
  onFix,
  holdCheck,
  className = "",
  quiet = false,
}: {
  spec: CustomPartSpec
  onFix: () => void
  /** Why I checked this waits, or nothing. */
  holdCheck?: string
  className?: string
  /** On a row that lightens as it is hovered (the Checks list), the buttons sit a step lighter. */
  quiet?: boolean
}) {
  const mark = useMarkChecked()
  const [asking, setAsking] = useState(false)
  const against = contradictedBy(spec)
  const bridge = !!agentBridgeCapability()
  const checksAnd = bridge ? "Checks won't report the difference" : "Checks and Sakura will stop reporting it"
  const button = `rounded-md bg-chrome-2 px-2 py-0.5 text-ink disabled:opacity-50 ${quiet ? "text-[11.5px] hover:bg-surface" : "text-[12px] hover:bg-chrome"}`
  if (asking && against) {
    return (
      <div className={`w-full rounded-md border border-warn/30 bg-warn/10 px-2.5 py-2 text-[11.5px] leading-snug text-ink-2 ${className}`} role="group" aria-label="Keep your pinout">
        <p>
          {against}'s drawing disagrees with this pinout. Marked checked, your pinout is kept, and {checksAnd}.
        </p>
        <div className="mt-1.5 flex gap-1.5">
          <button
            type="button"
            className="rounded-md bg-ink px-2 py-0.5 text-[11.5px] font-medium text-surface hover:bg-ink/85"
            autoFocus
            onClick={() => {
              setAsking(false)
              mark(spec.id)
            }}
          >
            Keep my pinout
          </button>
          <button type="button" className={button} onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`}>
      <button type="button" className={button} title="Open the part editor on its pins: each pin's number is the pad it is on" onClick={onFix}>
        Fix pinout
      </button>
      <button
        type="button"
        className={button}
        disabled={!!holdCheck}
        title={
          holdCheck ??
          (against
            ? `You compared its pins and land with its datasheet, and keep them over ${against}'s drawing: ${checksAnd}.`
            : `You compared its pins and land with its datasheet: ${checksAnd}.`)
        }
        onClick={() => (against ? setAsking(true) : mark(spec.id))}
      >
        I checked this
      </button>
    </div>
  )
}
