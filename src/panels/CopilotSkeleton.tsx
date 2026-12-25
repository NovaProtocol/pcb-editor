import { agentBridgeCapability } from "../store/agentBridge"
import { useWorkstation } from "../store/uiStore"
import { Bone } from "../ui/Bone"

// Sakura's skeletons, in a file of their own: `CopilotSkeleton` stands in while the panel's code arrives (`pages/Editor.tsx`
// loads it only when the panel opens), so it can't live in `CopilotPanel.tsx`.

/** A chat while it opens: the user's message on the right, and Sakura's reply in lines under it. */
export function ChatBones() {
  return (
    <div aria-live="polite" className="flex flex-col gap-2.5 pt-1">
      <span className="sr-only">Opening the chat…</span>
      <Bone className="ml-6 h-9 w-3/5 self-end" round="rounded-[10px]" />
      <div className="flex flex-col gap-2">
        <Bone className="h-3 w-11/12" />
        <Bone className="h-3 w-4/5" />
        <Bone className="h-3 w-2/3" />
      </div>
    </div>
  )
}

/** The chat history while it loads: rows shaped like a chat's, an icon, its title and when. */
export function ChatListBones() {
  return (
    <div className="flex flex-col">
      <span className="sr-only">Loading chats…</span>
      {["w-3/5", "w-4/5", "w-1/2", "w-2/3"].map((title) => (
        <div key={title} className="flex items-center gap-2 px-2 py-2">
          <Bone className="size-3.5 shrink-0" />
          <Bone className={`h-3 ${title}`} />
          <Bone className="ml-auto h-2.5 w-8 shrink-0" />
        </div>
      ))}
    </div>
  )
}

/** Sakura's panel while its code arrives: the header, an empty thread and the composer. */
export function CopilotSkeleton() {
  // The classic layout's header has a close button too.
  const workstation = useWorkstation()
  if (agentBridgeCapability()) return null
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <span className="sr-only">Opening Sakura…</span>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line pl-3.5 pr-2.5">
        <Bone className="h-3 w-14" />
        <div className="ml-auto flex items-center gap-2">
          <Bone className="size-6" round="rounded-[6px]" />
          <Bone className="size-6" round="rounded-[6px]" />
          {!workstation && <Bone className="size-6" round="rounded-[6px]" />}
        </div>
      </div>
      <div className="flex-1" />
      <div className="shrink-0 px-3 pb-2.5 pt-2">
        <div className="rounded-[12px] border border-line px-2 pb-1.5 pt-2">
          <Bone className="ml-1 h-2.5 w-40 max-w-full" />
          <div className="mt-[30px] flex items-center gap-1.5">
            <Bone className="h-[26px] w-[68px]" round="rounded-[7px]" />
            <Bone className="size-[26px]" round="rounded-[6px]" />
            <Bone className="ml-auto h-[26px] w-[72px]" round="rounded-[6px]" />
            <Bone className="size-7" round="rounded-[8px]" />
          </div>
        </div>
      </div>
    </div>
  )
}
