import type { AgentContent } from "../../../src/ai/agents"

// What an agent is told of a chat it didn't see. Each agent keeps its own side of a chat in its own session, which the
// next request carries on (`AgentRun.session`); but a session can be new while the chat isn't: the chat was carried on
// with another agent, the agent's own history of it was cleared, or the agent can't carry a session on at all (an
// Agent Client Protocol agent without `session/load`). Then the requests it missed (`AgentRequest.history`, the panel's
// own record of them) come before the user's message, as context: all of them for a new session, those since its last
// answer for one carried on, within `HANDOFF_CHARS`.

/** About 15,000 tokens: the most a request's handoff adds to it. */
export const HANDOFF_CHARS = 60_000
/** The most of one earlier request kept: its start and its end. */
const REQUEST_CHARS = 8_000

const FRESH =
  "This chat started before this session of yours, so you haven't seen it: what was said before is below, as the chat panel recorded it. Some of it may have been with another assistant. It is context, not a new request: act only on the user's new message, after it."
const BEHIND =
  "Since you last answered in this chat, the user carried it on with another assistant: what was said is below, as the chat panel recorded it. It is context, not a new request: act only on the user's new message, after it."

/** One earlier request, cut to `REQUEST_CHARS` in the middle when longer. */
function cut(request: string): string {
  if (request.length <= REQUEST_CHARS) return request
  const half = Math.floor(REQUEST_CHARS / 2)
  return `${request.slice(0, half)}\n[…]\n${request.slice(-half)}`
}

/**
 * The text that tells an agent the requests it missed (oldest first), or null for none: the first of them, which says
 * what the chat is about, and as many of the newest as fit in `max`, in order, with what was left out between them said.
 * `fresh`: the agent's session is new, rather than carried on behind the chat.
 */
export function handoff(missed: string[], fresh: boolean, max = HANDOFF_CHARS): string | null {
  const requests = missed.map((r) => r.trim()).filter(Boolean).map(cut)
  if (!requests.length) return null
  const kept = new Set<number>()
  let used = 0
  const keep = (i: number) => {
    if (used + requests[i].length > max) return false
    kept.add(i)
    used += requests[i].length
    return true
  }
  keep(0)
  for (let i = requests.length - 1; i > 0 && keep(i); i--);
  const out: string[] = []
  let left = 0
  const gap = () => {
    if (left) out.push(`[${left} earlier ${left === 1 ? "request" : "requests"} left out]`)
    left = 0
  }
  requests.forEach((request, i) => {
    if (!kept.has(i)) return void left++
    gap()
    out.push(request)
  })
  gap()
  return `${fresh ? FRESH : BEHIND}\n\n${out.join("\n\n")}\n\n[End of the earlier chat. The user's new message follows.]`
}

/** The user's message with the requests the agent missed before it: as it is when it missed none. */
export function withHandoff(content: AgentContent[], missed: string[], fresh: boolean): AgentContent[] {
  const told = handoff(missed, fresh)
  return told ? [{ type: "text", text: told }, ...content] : content
}
