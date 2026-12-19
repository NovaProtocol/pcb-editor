import type { ConvexReactClient } from "convex/react"
import type { ChangesEvent, ChatSource, ChatSummary, HistorySource, LockSource, PresenceSource, ProjectStorage, RemoteBatch, SharingSource } from "../../../src"
import { api, type StorageId } from "./api"
import { batchChanges, fetchGzipText, listingOf, loadDesign, pushBatch, sendWhole, type DesignCalls } from "./files"

/**
 * The editor's `ProjectStorage` on the signed-in account's projects, the ones the hosted app keeps: the user's own and
 * the ones shared with them, edited live with everyone who has them open, in the app or on the website. It is the
 * hosted app's own storage, over the same backend, as its pages have it in the browser.
 *
 * Everything an open project needs to stay live is a subscription: the list, the change log every open copy follows,
 * who else is on the project, who it is shared with, its versions and the board lease. Loading a project is a one-off
 * read: the editor owns the open copy, and applies the log to it.
 *
 * Sakura's chats are kept here, with the project, as the website keeps them: they follow the user to the website and any
 * other computer. The chats with the user's own agents stay on this computer (`main/chats.ts`).
 */
export function cloudStorage(convex: ConvexReactClient, { siteUrl }: { siteUrl: string }): ProjectStorage {
  const calls: DesignCalls = {
    get: (id) => convex.query(api.designs.get, { id }),
    changes: (id, after) => convex.query(api.designs.changes, { id, after }),
    uploadUrl: () => convex.mutation(api.designs.uploadUrl, {}),
  }
  return {
    location: "account",
    installedApp: true,
    watchList(listener, onError) {
      const watch = convex.watchQuery(api.designs.list, {})
      const emit = () => {
        try {
          listener(watch.localQueryResult() ?? null)
        } catch (error) {
          onError(asError(error))
        }
      }
      emit()
      return subscribe(watch, emit)
    },
    async load(id) {
      const project = await loadDesign(calls, id)
      // Opened through its link, it goes on the projects list (nothing for the owner or a member). Best effort.
      if (project && project.role !== "owner") convex.mutation(api.sharing.visit, { id }).catch(() => {})
      return project
    },
    async create(record, dates) {
      const created = await sendWhole(calls, record, (document) => convex.mutation(api.designs.create, { ...listingOf(record), ...document, ...dates }))
      if (!created.ok) throw new Error(`Couldn't save the project: it is too large to store in your account. ${created.message ?? ""}`.trim())
      return { id: created.id, revision: created.revision }
    },
    push: (id, batch) =>
      pushBatch(calls, batch, (payload) =>
        convex.mutation(api.designs.push, {
          id,
          clientId: batch.clientId,
          batch: batch.batch,
          ...payload,
          formatVersion: batch.formatVersion,
          componentCount: batch.componentCount,
        }),
      ).then((outcome) => (outcome.ok ? outcome : { ok: false as const, reason: outcome.reason })),
    replace: (id, baseRevision, record) =>
      sendWhole(calls, record, (document) => convex.mutation(api.designs.replace, { id, baseRevision, clientId: "", ...listingOf(record), ...document })).then((outcome) =>
        outcome.ok ? outcome : { ok: false as const, reason: outcome.reason },
      ),
    watchChanges: (id, after, listener, onError) => followChanges(convex, id, after, listener, onError),
    watchConnection: (listener) => watchConnection(convex, listener),
    async remove(id) {
      await convex.mutation(api.designs.remove, { id })
    },
    // The list's picture of a project: uploaded to file storage, then named as the project's.
    async saveThumbnail(id, picture, madeAt) {
      const url = await convex.mutation(api.thumbnails.uploadUrl, { id })
      if (!url) return false
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": picture.type }, body: picture })
      if (!res.ok) return false
      const { storageId } = (await res.json()) as { storageId: StorageId }
      return convex.mutation(api.thumbnails.set, { id, storageId, madeAt })
    },
    sharing: cloudSharing(convex, siteUrl),
    presence: cloudPresence(convex),
    history: cloudHistory(convex),
    locks: cloudLocks(convex),
    chats: cloudChats(convex),
  }
}

/**
 * Sakura's chats on the account's projects: the list is a subscription, a chat a one-off read, and saving and deleting
 * mutations. A save carries only the parts of the chat that changed, on top of the `updatedAt` the page last had.
 */
function cloudChats(convex: ConvexReactClient): ChatSource {
  return {
    // Out of reach reads as no chats: the panel still works with the ones in the page.
    watch: (projectId, listener, onError) => watchValue<{ id: string }, ChatSummary[] | null>(convex, api.chats.list, { id: projectId }, (chats) => listener(chats ?? []), onError),
    load: (projectId, chatId) => convex.query(api.chats.get, { id: projectId, chatId }),
    save: (projectId, chat) =>
      convex.mutation(api.chats.save, { id: projectId, chatId: chat.id, title: chat.title, createdAt: chat.createdAt, base: chat.base, count: chat.count, parts: chat.parts }),
    async remove(projectId, chatId) {
      await convex.mutation(api.chats.remove, { id: projectId, chatId })
    },
  }
}

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))

/** Whether the backend can be reached, as it changes, blips and all: the editor decides how long an outage must last to be news. */
function watchConnection(convex: ConvexReactClient, listener: (online: boolean) => void): () => void {
  let online: boolean | null = null
  const update = (connected: boolean) => {
    if (connected !== online) listener((online = connected))
  }
  const state = convex.connectionState()
  // Still making its first connection is not offline.
  update(state.isWebSocketConnected || !state.hasEverConnected)
  return convex.subscribeToConnectionState((s) => update(s.isWebSocketConnected))
}

/** `watch.onUpdate`, with an unsubscribe that may be called more than once (the client's own throws the second time). */
function subscribe(watch: { onUpdate(callback: () => void): () => void }, emit: () => void): () => void {
  const stop = watch.onUpdate(emit)
  let done = false
  return () => {
    if (done) return
    done = true
    stop()
  }
}

/** A subscription to one query, handed to `listener` once it has an answer; `undefined` (no answer yet) is held back. */
function watchValue<Args extends Record<string, unknown>, T>(
  convex: ConvexReactClient,
  query: Parameters<ConvexReactClient["watchQuery"]>[0],
  args: Args,
  listener: (value: T) => void,
  onError: (error: Error) => void,
): () => void {
  const watch = convex.watchQuery(query, args as never)
  const emit = () => {
    try {
      const value = watch.localQueryResult() as T | undefined
      if (value !== undefined) listener(value)
    } catch (error) {
      onError(asError(error))
    }
  }
  emit()
  return subscribe(watch, emit)
}

/**
 * Follow a project's change log from `after`: subscribe to the batches after it, hand them over, and subscribe again
 * from the last one, so each answer is one page of new batches. A batch too large for a log row is a file, read before
 * the page is handed over, so the batches still arrive in order.
 */
function followChanges(convex: ConvexReactClient, id: string, after: number, listener: (event: ChangesEvent) => void, onError: (error: Error) => void): () => void {
  let cursor = after
  let stopped = false
  let reading = false
  let unsubscribe: (() => void) | null = null
  const follow = () => {
    unsubscribe?.()
    if (stopped) return
    const watch = convex.watchQuery(api.designs.changes, { id, after: cursor })
    const emit = () => {
      if (stopped) return
      let result
      try {
        result = watch.localQueryResult()
      } catch (error) {
        onError(asError(error))
        return
      }
      if (!result || reading) return
      // Signed out for a moment (a token renewal that dipped): wait for the session, not "gone".
      if (!result.ok) return result.reason === "not_found" ? listener({ type: "gone" }) : undefined
      if (result.reset) {
        stopped = true
        unsubscribe?.()
        return listener({ type: "reset", role: result.role })
      }
      const { role, revision } = result
      const fresh = result.batches.filter((b) => b.revision > cursor)
      const hand = (batches: RemoteBatch[]) => {
        listener({ type: "batches", role, revision, batches })
        // The listener may have stopped this (a reload on a gap, or the project gone), which already ended the watch.
        if (batches.length && !stopped) {
          cursor = batches[batches.length - 1].revision
          queueMicrotask(follow)
        }
      }
      const toBatch = ({ revision, clientId, batch, userId }: (typeof fresh)[number], changes: RemoteBatch["changes"]): RemoteBatch => ({ revision, clientId, batch, userId, changes })
      if (!fresh.some((b) => b.url)) {
        hand(fresh.map((b) => toBatch(b, b.changes === null ? null : JSON.parse(b.changes))))
        return
      }
      reading = true
      Promise.all(fresh.map(async (b) => toBatch(b, await batchChanges(b))))
        .then((batches) => {
          reading = false
          if (!stopped) hand(batches)
        })
        .catch((error: unknown) => {
          reading = false
          if (!stopped) onError(asError(error))
        })
    }
    unsubscribe = subscribe(watch, emit)
    emit()
  }
  follow()
  return () => {
    stopped = true
    unsubscribe?.()
  }
}

/** The Share dialog's side: invitations and links are the website's pages, which open in the app too. */
function cloudSharing(convex: ConvexReactClient, siteUrl: string): SharingSource {
  return {
    watch: (projectId, listener, onError) => watchValue(convex, api.sharing.state, { id: projectId }, listener, onError),
    invite: (projectId, emails, role, message) => convex.action(api.sharing.invite, { id: projectId, emails, role, message }),
    resend: (inviteId) => convex.action(api.sharing.resendInvite, { inviteId }),
    async revoke(inviteId) {
      await convex.mutation(api.sharing.revokeInvite, { inviteId })
    },
    async setRole(projectId, userId, role) {
      await convex.mutation(api.sharing.setRole, { id: projectId, userId, role })
    },
    async removeMember(projectId, userId) {
      await convex.mutation(api.sharing.removeMember, { id: projectId, userId })
    },
    inviteUrl: (token) => `${siteUrl}/invite/${token}`,
    projectUrl: (projectId) => `${siteUrl}/app/p/${projectId}`,
    setLink: (projectId, role) => convex.mutation(api.sharing.setLink, { id: projectId, role }),
  }
}

/** Who else is on an open project, in the app or on the website. */
function cloudPresence(convex: ConvexReactClient): PresenceSource {
  return {
    update: (projectId, sessionId, me, state) => convex.mutation(api.presence.update, { id: projectId, sessionId, name: me.name, pictureUrl: me.pictureUrl, state }),
    leave(sessionId) {
      // The window is going; a row it couldn't take with it goes stale and is swept.
      convex.mutation(api.presence.leave, { sessionId }).catch(() => {})
    },
    // Nothing until the first answer: an empty list read as "nobody here" would make everyone already on the project
    // arrive a moment later, as if they had just joined.
    watch: (projectId, listener, onError) => watchValue(convex, api.presence.list, { id: projectId }, listener, onError),
  }
}

/** The history panel's side: the list is a subscription, a version's document a one-off read. */
function cloudHistory(convex: ConvexReactClient): HistorySource {
  return {
    watch: (projectId, limit, listener, onError) => watchValue(convex, api.versions.list, { id: projectId, limit }, listener, onError),
    async open(projectId, versionId) {
      const version = await convex.query(api.versions.content, { id: projectId, versionId })
      if (!version) return null
      const { formatVersion, revision, at, role } = version
      // A version of a project kept as a file and a log is a file of its own.
      const content = "content" in version ? version.content : await fetchGzipText(version.url)
      return { formatVersion, revision, at, role, content }
    },
    name: (projectId, name, versionId) => convex.mutation(api.versions.name, { id: projectId, name, versionId }),
    unname: (projectId, versionId) => convex.mutation(api.versions.unname, { id: projectId, versionId }),
    remove: (projectId, versionId) => convex.mutation(api.versions.remove, { id: projectId, versionId }),
    restore: (projectId, versionId, formatVersion) => convex.mutation(api.versions.restore, { id: projectId, versionId, formatVersion }),
    keep: (projectId, versionId) => convex.mutation(api.versions.keep, { id: projectId, versionId }),
  }
}

/** The board lease: one window or tab at a time, anywhere, runs a whole-board action. */
function cloudLocks(convex: ConvexReactClient): LockSource {
  return {
    acquire: (projectId, sessionId, me, action, viaSakura) => convex.mutation(api.locks.acquire, { id: projectId, sessionId, name: me.name, action, viaSakura }),
    renew: (projectId, sessionId) => convex.mutation(api.locks.renew, { id: projectId, sessionId }),
    async release(projectId, sessionId) {
      await convex.mutation(api.locks.release, { id: projectId, sessionId })
    },
    watch: (projectId, listener, onError) => watchValue(convex, api.locks.current, { id: projectId }, listener, onError),
  }
}
