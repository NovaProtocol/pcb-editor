// `app://cherryblossom/api/v1/*`, passed on to the hosted app's `/api/v1`: Sakura's model calls,
// the account's plan (`/me`), supplier parts and the web. The editor asks its own origin, as on the
// website, so its requests need no cross-origin grant from the server, and the main process sends
// them through Chromium's network stack, where the system's proxy and certificates apply. Only
// what the API reads goes out and only what the editor reads comes back.

const PREFIX = "/api/v1/"

/** Headers the API reads from a request. Cookies and the page's origin are not among them. */
const REQUEST_HEADERS = ["authorization", "content-type", "accept", "x-trace-id", "x-posthog-distinct-id"]

/** Headers the editor reads from an answer. */
const RESPONSE_HEADERS = ["content-type", "cache-control", "retry-after", "x-generation-id", "x-model-kind", "x-model-name", "x-model-url"]

/** Tells the server's analytics which app a request came from (`surface`). */
export const SURFACE_HEADER = "x-cherryblossom-surface"

export const isApiRequest = (url: URL) => url.pathname.startsWith(PREFIX)

const refusal = (status: number, message: string) =>
  new Response(JSON.stringify({ error: { type: "invalid_request", message } }), { status, headers: { "content-type": "application/json" } })

export async function proxyApi(request: Request, origin: string, fetch: typeof globalThis.fetch): Promise<Response> {
  const url = new URL(request.url)
  if (!isApiRequest(url)) return refusal(404, "Not found.")
  if (request.method !== "GET" && request.method !== "POST") return refusal(405, "Method not allowed.")
  const headers = new Headers({ [SURFACE_HEADER]: "desktop" })
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  let upstream: Response
  try {
    upstream = await fetch(new URL(`${url.pathname}${url.search}`, origin), {
      method: request.method,
      headers,
      // Whole, not streamed: a request is a conversation or a lookup, small next to its answer.
      body: request.method === "POST" ? await request.arrayBuffer() : undefined,
      signal: request.signal,
    })
  } catch {
    // The page's fetch fails as a network error, which the editor says as one ("Check your connection").
    return Response.error()
  }
  const out = new Headers()
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name)
    if (value !== null) out.set(name, value)
  }
  // Streamed back as it arrives: Sakura's answers are server-sent events.
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out })
}
