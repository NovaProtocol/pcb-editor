import { makeFunctionReference, type DefaultFunctionArgs, type FunctionReference } from "convex/server"
import type {
  ChatSaveOutcome,
  ChatSummary,
  HistoryState,
  InviteResult,
  LeaseAnswer,
  LeaseHolder,
  MemberRole,
  NameOutcome,
  PresencePeer,
  ProjectRole,
  PushRefusal,
  RestoreOutcome,
  SharingState,
  StoredProjectSummary,
} from "../../../src"
import type { KeepOutcome, VersionOutcome } from "../../../src/store/history"

// The hosted app's backend functions the desktop app calls for the account's projects, by name, with the shapes they
// take and answer. They are the ones the hosted app's own pages call from the browser, under the same session token:
// the backend decides who may read or change what, as it does for them. A function it doesn't have answers an error,
// which the editor shows as a failure to reach the account, and keeps the edits it was sending.

type Args = DefaultFunctionArgs
type Query<A extends Args, Result> = FunctionReference<"query", "public", A, Result>
type Mutation<A extends Args, Result> = FunctionReference<"mutation", "public", A, Result>
type Action<A extends Args, Result> = FunctionReference<"action", "public", A, Result>

const query = <A extends Args, Result>(name: string) => makeFunctionReference<"query", A, Result>(name) as Query<A, Result>
const mutation = <A extends Args, Result>(name: string) => makeFunctionReference<"mutation", A, Result>(name) as Mutation<A, Result>
const action = <A extends Args, Result>(name: string) => makeFunctionReference<"action", A, Result>(name) as Action<A, Result>

/** A stored file's id in the backend's file storage, as an upload answers it. */
export type StorageId = string

/** A project as `designs:get` answers it: its document in full, or a file and the log after it. */
export type DesignGet = {
  id: string
  /** The document at `revision`, for a project kept in its row. */
  content?: string
  /** For a project kept as a file and a log: the document at `base.revision`, as text or the URL of the gzipped file. */
  base?: { revision: number; text?: string; url?: string }
  revision: number
  formatVersion: number
  role: ProjectRole
  createdAt: number
  updatedAt: number
}

/** One logged batch: its changes as JSON, or null for a whole write (load again) or an uploaded batch (`url`). */
export type LoggedBatch = { revision: number; clientId: string; batch: number; userId: string; changes: string | null; url?: string }

export type DesignChanges =
  | { ok: true; role: ProjectRole; revision: number; reset: boolean; batches: LoggedBatch[] }
  | { ok: false; reason: "not_found" | "signed_out" }

/** A project's listing, sent beside its document on a create or a replace. */
type Listing = { name: string; description: string; componentCount: number; formatVersion: number }
/** A whole document: as text, or uploaded first. */
export type WholePayload = { content: string } | { upload: StorageId; size: number }
/** A batch: as text, or uploaded first. */
export type BatchPayload = { changes: string } | { changesFile: StorageId; bytes: number }

/** One answer per reason, so that leaving some reasons out (`Exclude`) narrows the answer. */
type Refusal<R extends string> = R extends string ? { ok: false; reason: R; message?: string } : never

export type CreateOutcome = { ok: true; id: string; revision: number } | Refusal<"too_large" | "upload" | "invalid">
export type PushResult = { ok: true; revision: number } | Refusal<PushRefusal>
export type ReplaceResult = { ok: true; revision: number } | Refusal<"conflict" | "not_found" | "too_large" | "outdated" | "forbidden" | "upload" | "invalid">

type VersionContent = { formatVersion: number; revision: number; at: number; role: ProjectRole } & ({ content: string } | { url: string })

type Id = { id: string }

export const api = {
  designs: {
    list: query<Record<string, never>, StoredProjectSummary[]>("designs:list"),
    get: query<Id, DesignGet | null>("designs:get"),
    changes: query<Id & { after: number }, DesignChanges>("designs:changes"),
    create: mutation<Listing & Partial<WholePayload> & { createdAt?: number; updatedAt?: number }, CreateOutcome>("designs:create"),
    uploadUrl: mutation<Record<string, never>, string>("designs:uploadUrl"),
    push: mutation<Id & { clientId: string; batch: number; formatVersion: number; componentCount: number } & Partial<BatchPayload>, PushResult>("designs:push"),
    replace: mutation<Id & { baseRevision: number; clientId: string } & Listing & Partial<WholePayload>, ReplaceResult>("designs:replace"),
    remove: mutation<Id, null>("designs:remove"),
  },
  thumbnails: {
    uploadUrl: mutation<Id, string | null>("thumbnails:uploadUrl"),
    set: mutation<Id & { storageId: StorageId; madeAt: number }, boolean>("thumbnails:set"),
  },
  sharing: {
    state: query<Id, SharingState | null>("sharing:state"),
    invite: action<Id & { emails: string[]; role: MemberRole; message?: string }, InviteResult>("sharing:invite"),
    resendInvite: action<{ inviteId: string }, { ok: true } | { ok: false; message: string }>("sharing:resendInvite"),
    revokeInvite: mutation<{ inviteId: string }, null>("sharing:revokeInvite"),
    setRole: mutation<Id & { userId: string; role: MemberRole }, null>("sharing:setRole"),
    removeMember: mutation<Id & { userId: string }, null>("sharing:removeMember"),
    setLink: mutation<Id & { role: MemberRole | null }, { ok: true } | { ok: false; message: string }>("sharing:setLink"),
    visit: mutation<Id, null>("sharing:visit"),
  },
  presence: {
    list: query<Id, PresencePeer[]>("presence:list"),
    update: mutation<Id & { sessionId: string; name: string; pictureUrl?: string; state: string }, boolean>("presence:update"),
    leave: mutation<{ sessionId: string }, null>("presence:leave"),
  },
  versions: {
    list: query<Id & { limit: number }, HistoryState | null>("versions:list"),
    content: query<Id & { versionId: string }, VersionContent | null>("versions:content"),
    name: mutation<Id & { name: string; versionId?: string }, NameOutcome>("versions:name"),
    unname: mutation<Id & { versionId: string }, VersionOutcome>("versions:unname"),
    remove: mutation<Id & { versionId: string }, VersionOutcome>("versions:remove"),
    restore: mutation<Id & { versionId: string; formatVersion: number }, RestoreOutcome>("versions:restore"),
    keep: mutation<Id & { versionId: string }, KeepOutcome>("versions:keep"),
  },
  locks: {
    current: query<Id, LeaseHolder | null>("locks:current"),
    acquire: mutation<Id & { sessionId: string; name: string; action: string; viaSakura: boolean }, LeaseAnswer>("locks:acquire"),
    renew: mutation<Id & { sessionId: string }, boolean>("locks:renew"),
    release: mutation<Id & { sessionId: string }, null>("locks:release"),
  },
  modelFiles: {
    has: query<Id & { projectId?: string }, boolean>("modelFiles:has"),
    generateUploadUrl: mutation<{ size: number; projectId?: string }, { ok: true; url: string } | { ok: false; message: string }>("modelFiles:generateUploadUrl"),
    register: mutation<{ storageId: StorageId; id: string; name: string; format: string; projectId?: string }, { ok: true } | { ok: false; message: string }>("modelFiles:register"),
    get: query<Id & { projectId?: string }, { url: string } | null>("modelFiles:get"),
  },
  profiles: {
    sync: action<{ name: string; email: string; pictureUrl?: string }, null>("profiles:sync"),
  },
  /** Sakura's chats, each user's own on a project: the list, one chat's parts, a save of the parts that changed, a deletion. */
  chats: {
    list: query<Id, ChatSummary[] | null>("chats:list"),
    get: query<Id & { chatId: string }, (ChatSummary & { parts: string[] }) | null>("chats:get"),
    save: mutation<
      Id & { chatId: string; title: string; createdAt: number; base: number | null; count: number; parts: { index: number; content: string }[] },
      ChatSaveOutcome
    >("chats:save"),
    remove: mutation<Id & { chatId: string }, null>("chats:remove"),
  },
}
