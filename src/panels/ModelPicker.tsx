import {
  AUTO_CHOICE,
  creditWeightLabel,
  describeManagedModel,
  effortLabel,
  firstPlanWith,
  MANAGED_MODELS,
  plansWithModel,
  type ReasoningEffort,
} from "@cherryblossom/ai-models"
import { Brain, Check, ChevronDown, Lock, Sparkles } from "lucide-react"
import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { managedAiHost } from "../ai/managedAi"
import { autoChoice, effortFor } from "../ai/modelChoice"
import { agentBridgeCapability } from "../store/agentBridge"
import { AUTO_MODEL } from "../store/settings"
import { useUi } from "../store/uiStore"
import { useDismiss } from "../ui/controls"
import { onMenuKeyDown } from "../ui/menuKeys"

const EFFORT_HINTS: Record<ReasoningEffort, string> = {
  low: "Low thinks briefly before each step. Quickest, for questions and small edits.",
  medium: "Medium thinks before each step. Right for most edits.",
  high: "High thinks longer before each step. Best for building circuits, layout and routing.",
  xhigh: "Extra high thinks longer still before each step. For dense boards; slower, and spends more credits.",
  max: "Max thinks as long as the model can before each step. Slowest and dearest, for the hardest boards.",
}

const titleCase = (plan: string) => plan[0].toUpperCase() + plan.slice(1)

/** Auto never names the model it runs. */
export function ModelPicker({ models, disabled }: { models: string[]; disabled: boolean }) {
  const setting = useUi((s) => s.settings.model)
  const efforts = useUi((s) => s.settings.efforts)
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useDismiss(ref, open, () => setOpen(false))

  const auto = setting === AUTO_MODEL || !models.includes(setting)
  const current = auto ? null : setting

  useEffect(() => {
    if (!open) return
    setShown(current ?? AUTO_MODEL)
    menu.current?.querySelector<HTMLElement>("[aria-checked='true']")?.focus()
    // Only on opening: a pick while open moves the focus itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  // The model can't change mid-request.
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  if (agentBridgeCapability()) return null

  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  const update = useUi.getState().updateSettings
  const pick = (id: string) => {
    if (id !== setting) update({ model: id })
    close()
  }
  const setEffort = (id: string, effort: ReasoningEffort) => update({ model: id, efforts: { ...efforts, [id]: effort } })
  const autoRuns = autoChoice(models)
  // Turning Auto off keeps its model, so nothing changes until another is picked. On Free there is none to keep.
  const toggleAuto = () => {
    if (!autoRuns) return
    update({ model: auto ? autoRuns.model : AUTO_MODEL })
  }
  const onRowKeyDown = (id: string) => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
    e.preventDefault()
    const offered = describeManagedModel(id).efforts
    const at = offered.indexOf(effortFor({ efforts }, id))
    const to = Math.max(0, Math.min(offered.length - 1, at + (e.key === "ArrowRight" ? 1 : -1)))
    setEffort(id, offered[to])
  }

  const locked = MANAGED_MODELS.flatMap((m) => {
    const plan = models.includes(m.id) ? null : firstPlanWith(m.id)
    return plan ? [{ id: m.id, plan: titleCase(plan) }] : []
  })
  const upgradeUrl = managedAiHost()?.upgradeUrl
  const effort = current ? effortFor({ efforts }, current) : null
  return (
    // Not `relative`: the list anchors to the message box.
    <div ref={ref} className="min-w-0">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !open) {
            e.preventDefault()
            setOpen(true)
          }
        }}
        className={`flex h-[26px] min-w-0 max-w-full items-center gap-[5px] rounded-[6px] px-2 text-[12px] font-medium text-ink transition-colors disabled:opacity-50 ${
          open ? "bg-chrome-2" : "hover:bg-chrome-2"
        }`}
      >
        <span className="sr-only">Model: </span>
        {auto ? <Sparkles size={12} className="shrink-0 text-ink-2" aria-hidden /> : <Brain size={12} className="shrink-0 text-ink-2" aria-hidden />}
        <span className="truncate">{current ? describeManagedModel(current).shortLabel : "Auto"}</span>
        {effort && <span className="shrink-0 font-normal text-ink-2">{effortLabel(effort)}</span>}
        <ChevronDown size={11} aria-hidden className={`shrink-0 text-ink-2 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label="Model"
          onKeyDown={(e) => onMenuKeyDown(e, menu.current, close)}
          className="absolute bottom-[calc(100%+6px)] right-1.5 z-30 flex w-[252px] max-w-[calc(100%-12px)] origin-bottom-right animate-pop-in flex-col rounded-[10px] border border-line bg-surface p-1 shadow-menu"
        >
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={auto}
            aria-disabled={!autoRuns || undefined}
            onClick={toggleAuto}
            onMouseEnter={() => setShown(AUTO_MODEL)}
            onFocus={() => setShown(AUTO_MODEL)}
            className={`${ROW} py-1.5 hover:bg-chrome focus-visible:bg-chrome`}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-1.5">
                <span className="text-[12.5px] font-medium text-ink">Auto</span>
                <RecommendedTag />
              </span>
              <span className="text-[11.5px] leading-snug text-ink-2">Picks the model and effort</span>
            </span>
            <span aria-hidden className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${auto ? "bg-ink" : "bg-chrome-2"}`}>
              <span className={`absolute top-0.5 size-3 rounded-full bg-surface shadow-chip transition-[left] ${auto ? "left-[14px]" : "left-0.5"}`} />
            </span>
          </button>
          <div role="separator" className="mx-1 my-1 h-px bg-line" />
          {models.map((id) => {
            const checked = id === current
            return (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                onClick={() => pick(id)}
                onKeyDown={onRowKeyDown(id)}
                onMouseEnter={() => setShown(id)}
                onFocus={() => setShown(id)}
                className={`${ROW} h-[30px] hover:bg-chrome focus-visible:bg-chrome ${checked ? "bg-chrome" : ""}`}
              >
                <span className={`min-w-0 flex-1 truncate text-[12.5px] text-ink ${checked ? "font-medium" : ""}`}>{describeManagedModel(id).shortLabel}</span>
                <Brain size={12} className="shrink-0 text-ink-2" role="img" aria-label="Thinks before it answers" />
                <span className="w-[40px] shrink-0 text-right text-[11.5px] text-ink-2">{effortLabel(effortFor({ efforts }, id), true)}</span>
                <Check size={13} aria-hidden className={`shrink-0 text-ink ${checked ? "" : "invisible"}`} />
              </button>
            )
          })}
          {locked.map(({ id, plan }) => {
            const row = (
              <>
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-2">{describeManagedModel(id).shortLabel}</span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-soft px-1.5 py-px text-[10.5px] font-medium text-brand">
                  <Lock size={10} strokeWidth={2.5} aria-hidden />
                  {plan}
                </span>
              </>
            )
            const hover = { onMouseEnter: () => setShown(id), onFocus: () => setShown(id) }
            return upgradeUrl ? (
              <a
                key={id}
                role="menuitem"
                href={upgradeUrl}
                target="_blank"
                rel="noreferrer"
                title={`Included with ${plan}. See plans`}
                onClick={() => setOpen(false)}
                {...hover}
                className={`${ROW} h-[30px] hover:bg-chrome focus-visible:bg-chrome`}
              >
                {row}
              </a>
            ) : (
              <div key={id} role="menuitem" aria-disabled="true" tabIndex={-1} {...hover} className={`${ROW} h-[30px]`}>
                {row}
              </div>
            )
          })}
          {shown === AUTO_MODEL ? (
            <AutoCard models={models} />
          ) : shown ? (
            <ModelCard id={shown} effort={models.includes(shown) ? effortFor({ efforts }, shown) : null} onEffort={(e) => setEffort(shown, e)} />
          ) : null}
        </div>
      )}
    </div>
  )
}

const ROW = "flex w-full items-center gap-2 rounded-[6px] px-2 text-left outline-none"

function Card({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="absolute bottom-0 left-[calc(100%+8px)] flex w-[286px] flex-col gap-3 rounded-[10px] border border-line bg-surface p-3.5 shadow-menu"
    >
      {children}
    </div>
  )
}

function ModelCard({ id, effort, onEffort }: { id: string; effort: ReasoningEffort | null; onEffort: (effort: ReasoningEffort) => void }) {
  const model = describeManagedModel(id)
  const plans = plansWithModel(id)
  // More than three long names don't fit the card's width.
  const short = model.efforts.length > 3
  return (
    <Card label={`${model.label} details`}>
      <div className="flex flex-col gap-[3px]">
        <div className="flex items-baseline gap-[7px]">
          <span className="text-[14px] font-semibold text-ink">{model.label}</span>
          {model.vendor && <span className="text-[11px] text-ink-2">{model.vendor}</span>}
        </div>
        {model.tagline && <span className="text-[12.5px] leading-snug text-ink-2">{model.tagline}</span>}
      </div>
      {effort && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-ink-2">Effort</span>
          <div role="radiogroup" aria-label="Effort" className="flex gap-0.5 rounded-[8px] bg-chrome p-[3px]">
            {model.efforts.map((e) => (
              <button
                key={e}
                type="button"
                role="radio"
                aria-checked={e === effort}
                aria-label={effortLabel(e)}
                onClick={() => onEffort(e)}
                className={`h-[26px] min-w-0 flex-1 rounded-[6px] text-[12px] transition-colors ${e === effort ? "bg-surface font-medium text-ink shadow-chip" : "text-ink-2 hover:text-ink"}`}
              >
                {effortLabel(e, short)}
              </button>
            ))}
          </div>
          <span className="text-[11.5px] leading-snug text-ink-2">
            {EFFORT_HINTS[effort]}
            {effort === model.defaultEffort && " The default for this model."}
          </span>
        </div>
      )}
      <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-line pt-2.5 text-[12px]">
        {model.smarts > 0 && <Bars label="Smarts" value={model.smarts} />}
        {model.speed > 0 && <Bars label="Speed" value={model.speed} />}
        <div className="flex flex-col gap-px">
          <span className="text-ink-2">Cost</span>
          <span className="font-medium text-ink">{creditWeightLabel(id) ?? "1× credits"}</span>
        </div>
        {plans && (
          <div className="flex flex-col gap-px">
            <span className="text-ink-2">Plans</span>
            <span className="font-medium text-ink">{plans}</span>
          </div>
        )}
      </div>
    </Card>
  )
}

function Bars({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col gap-[3px]">
      <span className="text-ink-2">{label}</span>
      <span className="flex gap-[3px]" role="img" aria-label={`${label}: ${value} of 4`}>
        {[1, 2, 3, 4].map((n) => (
          <span key={n} className={`h-1 w-3.5 rounded-[2px] ${n <= value ? "bg-ink" : "bg-chrome-2"}`} />
        ))}
      </span>
    </div>
  )
}

function RecommendedTag() {
  return <span className="rounded-full bg-select-soft px-1.5 py-px text-[10.5px] font-medium text-select">Recommended</span>
}

function AutoCard({ models }: { models: string[] }) {
  const dearer = models.filter((id) => describeManagedModel(id).creditWeight > 1)
  const plan = firstPlanWith(AUTO_CHOICE.model)
  return (
    <Card label="Auto details">
      <div className="flex flex-col gap-[3px]">
        <div className="flex items-center gap-[7px]">
          <span className="text-[14px] font-semibold text-ink">Auto</span>
          <RecommendedTag />
        </div>
        <span className="text-[12.5px] leading-snug text-ink-2">Sakura picks the model and how long it thinks for each message.</span>
      </div>
      <span className="border-t border-line pt-2.5 text-[11.5px] leading-snug text-ink-2">
        {!models.length ? (
          `Auto and the models below come with ${plan ? titleCase(plan) : "a paid plan"} and up.`
        ) : dearer.length ? (
          <>
            For the hardest boards, pick{" "}
            {dearer.map((id, i) => (
              <Fragment key={id}>
                {i > 0 && (i === dearer.length - 1 ? " or " : ", ")}
                <span className="whitespace-nowrap">
                  {describeManagedModel(id).shortLabel} ({creditWeightLabel(id)})
                </span>
              </Fragment>
            ))}{" "}
            below, or give a model more effort.
          </>
        ) : (
          "Pick a model below to run another, or to give it more effort."
        )}
      </span>
    </Card>
  )
}
