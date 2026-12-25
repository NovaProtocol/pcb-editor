import { ArrowUp, FileText, Loader2, Paperclip, Square, X } from "lucide-react"
import { useCallback, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react"
import {
  ATTACH_ACCEPT,
  AttachmentError,
  attachmentKind,
  MAX_ATTACHED_PICTURES,
  MAX_ATTACHMENTS,
  readAttachment,
  type Attachment,
  type AttachmentInfo,
} from "../ai/attachments"
import { agentBridgeCapability } from "../store/agentBridge"
import { Tooltip } from "../ui/Tooltip"
import { ModelPicker } from "./ModelPicker"

export interface PendingAttachment extends AttachmentInfo {
  id: string
  status: "reading" | "ready" | "error"
  attachment?: Attachment
  error?: string
}

export function useAttachments() {
  const [pending, setPending] = useState<PendingAttachment[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  // Counts files added together before React has re-rendered.
  const current = useRef<PendingAttachment[]>([])
  const change = useCallback((fn: (list: PendingAttachment[]) => PendingAttachment[]) => {
    current.current = fn(current.current)
    setPending(current.current)
  }, [])

  const add = useCallback(
    (files: File[]) => {
      setNotice(null)
      for (const file of files) {
        const kind = attachmentKind(file)
        const live = current.current.filter((p) => p.status !== "error")
        if (live.length >= MAX_ATTACHMENTS) {
          setNotice(`A message can carry ${MAX_ATTACHMENTS} files.`)
          break
        }
        if (kind === "image" && live.filter((p) => p.kind === "image").length >= MAX_ATTACHED_PICTURES) {
          setNotice(`A message can carry ${MAX_ATTACHED_PICTURES} pictures.`)
          continue
        }
        const id = crypto.randomUUID()
        const name = file.name || (kind === "image" ? "Pasted picture" : "File")
        change((list) => [...list, { id, name, kind: kind ?? "text", status: "reading" }])
        readAttachment(file).then(
          (attachment) =>
            change((list) => list.map((p) => (p.id === id ? { ...p, status: "ready", attachment, note: attachment.note, preview: attachment.preview } : p))),
          (err: unknown) =>
            change((list) =>
              list.map((p) =>
                p.id === id ? { ...p, status: "error", error: err instanceof AttachmentError ? err.message : "This file couldn't be read." } : p,
              ),
            ),
        )
      }
    },
    [change],
  )
  const remove = useCallback((id: string) => change((list) => list.filter((p) => p.id !== id)), [change])
  const clear = useCallback(() => {
    change(() => [])
    setNotice(null)
  }, [change])
  const ready = pending.flatMap((p) => (p.status === "ready" && p.attachment ? [p.attachment] : []))
  const reading = pending.some((p) => p.status === "reading")
  return { pending, ready, reading, notice, add, remove, clear }
}

export const carriesFiles = (data: DataTransfer | null) => !!data && [...data.types].includes("Files")

export function AttachmentChip({ file, onRemove }: { file: AttachmentInfo & { status?: PendingAttachment["status"]; error?: string }; onRemove?: () => void }) {
  const failed = file.status === "error"
  const why = failed ? file.error : file.note ? `Sakura reads ${file.note}.` : undefined
  return (
    <span
      title={why}
      className={`inline-flex h-7 max-w-[200px] items-center gap-1.5 rounded-[7px] border pl-1 text-[11.5px] ${onRemove ? "pr-0.5" : "pr-2"} ${
        failed ? "border-danger/40 bg-danger-soft text-danger" : "border-line bg-surface text-ink"
      }`}
    >
      {file.preview ? (
        <img src={file.preview} alt="" className="size-5 shrink-0 rounded-[4px] object-cover" />
      ) : (
        <span className="grid size-5 shrink-0 place-items-center rounded-[4px] bg-chrome-2 text-ink-2">
          {file.status === "reading" ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <FileText size={11} aria-hidden />}
        </span>
      )}
      <span className="min-w-0 truncate">{file.name}</span>
      {file.note && !failed && <span className="shrink-0 text-ink-3">(cut)</span>}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${file.name}`}
          className="grid size-5 shrink-0 place-items-center rounded-[4px] text-ink-3 hover:bg-chrome-2 hover:text-ink"
        >
          <X size={12} aria-hidden />
        </button>
      )}
    </span>
  )
}

interface ComposerProps {
  draft: string
  onDraft: (text: string) => void
  inputRef: RefObject<HTMLTextAreaElement | null>
  /** The paperclip's file input, for the panel to open it too (a suggestion that attaches a sketch). */
  pickerRef?: RefObject<HTMLInputElement | null>
  files: ReturnType<typeof useAttachments>
  placeholder: string
  disabled: boolean
  dragging: boolean
  /** A request runs, here or in another chat. */
  running: boolean
  runningHere: boolean
  onSubmit: () => void
  onStop: () => void
  /** The plan's models; empty on Free, whose picker shows them all locked. Null hides the picker. */
  models: string[] | null
  /** Who answers, where the host runs agents of the user's own (`AgentPicker`). */
  picker?: ReactNode
}

export function Composer({ draft, onDraft, inputRef, pickerRef, files, placeholder, disabled, dragging, running, runningHere, onSubmit, onStop, models, picker: agentPicker }: ComposerProps) {
  const own = useRef<HTMLInputElement>(null)
  if (agentBridgeCapability()) return null
  const picker = pickerRef ?? own
  const canSend = (!!draft.trim() || files.ready.length > 0) && !files.reading && !running && !disabled

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (canSend) onSubmit()
    }
  }
  // Pasted text still types when the clipboard also carries files.
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files]
    if (!pasted.length) return
    if (!e.clipboardData.getData("text/plain")) e.preventDefault()
    files.add(pasted)
  }

  return (
    <div className="relative rounded-[12px] border border-line bg-field px-2 pb-1.5 pt-2 shadow-chip">
      {files.pending.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-0.5 pb-1.5" aria-label="Attached files">
          {files.pending.map((p) => (
            <AttachmentChip key={p.id} file={p} onRemove={() => files.remove(p.id)} />
          ))}
        </div>
      )}
      <textarea
        ref={inputRef}
        value={draft}
        rows={2}
        disabled={disabled}
        onChange={(e) => onDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        placeholder={placeholder}
        aria-label="Message Sakura"
        className="scroll-thin block max-h-40 min-h-10 w-full resize-none bg-transparent px-1 py-0.5 text-[13px] leading-[1.45] text-ink outline-none placeholder:text-ink-2 disabled:cursor-not-allowed"
      />
      <div className="flex items-center gap-0.5">
        <Tooltip label="Attach a file or picture" hint="Pictures, PDFs and text files. Or drop them here.">
          <button
            type="button"
            aria-label="Attach a file or picture"
            disabled={disabled}
            onClick={() => picker.current?.click()}
            className="inline-flex size-[26px] shrink-0 items-center justify-center rounded-[6px] text-ink-2 transition-colors hover:bg-chrome-2 hover:text-ink disabled:opacity-50"
          >
            <Paperclip size={14} aria-hidden />
          </button>
        </Tooltip>
        <input
          ref={picker}
          type="file"
          multiple
          accept={ATTACH_ACCEPT}
          tabIndex={-1}
          aria-hidden
          className="hidden"
          onChange={(e) => {
            files.add([...(e.target.files ?? [])])
            e.target.value = ""
            inputRef.current?.focus()
          }}
        />
        <div className="min-w-0 flex-1" />
        {agentPicker}
        {models && <ModelPicker models={models} disabled={running} />}
        {runningHere ? (
          <button
            type="button"
            aria-label="Stop"
            onClick={onStop}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-ink text-surface transition-colors hover:bg-ink/85"
          >
            <Square size={11} fill="currentColor" aria-hidden />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Send"
            disabled={!canSend}
            onClick={onSubmit}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-ink text-surface transition-colors hover:bg-ink/85 disabled:cursor-default disabled:bg-chrome-2 disabled:text-ink-2"
          >
            <ArrowUp size={15} aria-hidden />
          </button>
        )}
      </div>
      {dragging && !disabled && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-[12px] border-2 border-dashed border-select bg-select-soft/85 text-[12.5px] font-medium text-select">
          Drop files to attach
        </div>
      )}
    </div>
  )
}
