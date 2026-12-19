import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { onLines } from "./process"

// JSON-RPC over a command's stdin and stdout, one message a line: Codex's app server (which leaves
// out the `jsonrpc` field) and the Agent Client Protocol (which has it) both speak it. Requests
// either way: the agent asks the app things too (an approval, a permission).

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

export type Id = number | string

export interface RpcPeer {
  request<T = unknown>(method: string, params?: unknown): Promise<T>
  notify(method: string, params?: unknown): void
  /** The agent's notifications. */
  onNotification(listener: (method: string, params: any) => void): void
  /** The agent's requests: answer with a value, or throw an `RpcError` to refuse. `id` is the agent's for the request. */
  onRequest(handler: (method: string, params: any, id: Id) => Promise<unknown> | unknown): void
  /** Every request still waiting fails with this, as when the process ends. */
  fail(error: Error): void
}

export function rpcPeer(child: ChildProcessWithoutNullStreams, options: { jsonrpc: boolean }): RpcPeer {
  let next = 0
  const pending = new Map<Id, { resolve(value: unknown): void; reject(error: Error): void }>()
  let notify: (method: string, params: unknown) => void = () => {}
  let answer: (method: string, params: unknown, id: Id) => Promise<unknown> | unknown = (method) => {
    throw new RpcError(`Method not found: ${method}`, -32601)
  }
  const send = (message: Record<string, unknown>) => {
    if (!child.stdin.writable) return
    child.stdin.write(`${JSON.stringify(options.jsonrpc ? { jsonrpc: "2.0", ...message } : message)}\n`)
  }
  child.stdin.on("error", () => {})

  onLines(child.stdout, (line) => {
    let message: { id?: Id | null; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string; data?: unknown } }
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message.method && message.id != null) {
      const id = message.id
      Promise.resolve()
        .then(() => answer(message.method!, message.params, id))
        .then(
          (result) => send({ id, result: result ?? null }),
          (error: unknown) =>
            send({ id, error: error instanceof RpcError ? { code: error.code, message: error.message, ...(error.data !== undefined && { data: error.data }) } : { code: -32603, message: String((error as Error)?.message ?? error) } }),
        )
    } else if (message.method) {
      notify(message.method, message.params)
    } else if (message.id != null) {
      const waiting = pending.get(message.id)
      pending.delete(message.id)
      if (!waiting) return
      if (message.error) waiting.reject(new RpcError(message.error.message ?? "Request failed", message.error.code ?? -32603, message.error.data))
      else waiting.resolve(message.result)
    }
  })

  const peer: RpcPeer = {
    request<T>(method: string, params?: unknown) {
      const id = ++next
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
        send({ id, method, ...(params !== undefined && { params }) })
      })
    },
    notify: (method, params) => send({ method, ...(params !== undefined && { params }) }),
    onNotification: (listener) => void (notify = listener),
    onRequest: (handler) => void (answer = handler),
    fail(error) {
      for (const waiting of pending.values()) waiting.reject(error)
      pending.clear()
    },
  }
  child.on("close", () => peer.fail(new Error("The agent stopped.")))
  return peer
}

/** A promise that fails after `ms`, for a request that may never be answered. */
export function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout
  return Promise.race([promise, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took too long.`)), ms)))]).finally(() => clearTimeout(timer))
}
