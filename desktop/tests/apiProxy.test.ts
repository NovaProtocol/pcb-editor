import { expect, test } from "vitest"
import { isApiRequest, proxyApi, SURFACE_HEADER } from "../main/apiProxy"

const ORIGIN = "https://www.trycherryblossom.com"

function upstream(respond: (request: Request) => Response) {
  const asked: Request[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    asked.push(request)
    return respond(request)
  }) as typeof globalThis.fetch
  return { fetch, asked }
}

test("a request to the app's /api/v1 goes to the hosted app's, with only the headers the API reads", async () => {
  const { fetch, asked } = upstream(() => new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream", "set-cookie": "a=b", "x-generation-id": "gen-1" } }))
  const res = await proxyApi(
    new Request("app://cherryblossom/api/v1/chat/completions?x=1", {
      method: "POST",
      headers: { authorization: "Bearer t", "content-type": "application/json", "x-trace-id": "trace", cookie: "secret=1", origin: "app://cherryblossom" },
      body: JSON.stringify({ model: "m" }),
    }),
    ORIGIN,
    fetch,
  )
  const sent = asked[0]
  expect(sent.url).toBe(`${ORIGIN}/api/v1/chat/completions?x=1`)
  expect(sent.method).toBe("POST")
  expect(sent.headers.get("authorization")).toBe("Bearer t")
  expect(sent.headers.get("x-trace-id")).toBe("trace")
  expect(sent.headers.get(SURFACE_HEADER)).toBe("desktop")
  expect(sent.headers.get("cookie")).toBeNull()
  expect(await sent.json()).toEqual({ model: "m" })

  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toBe("text/event-stream")
  expect(res.headers.get("x-generation-id")).toBe("gen-1")
  expect(res.headers.get("set-cookie")).toBeNull()
  expect(await res.text()).toBe("data: {}\n\n")
})

test("refusals pass through as the API made them, Retry-After included", async () => {
  const { fetch } = upstream(() => Response.json({ error: { type: "rate_limited", message: "Slow down." } }, { status: 429, headers: { "retry-after": "30" } }))
  const res = await proxyApi(new Request("app://cherryblossom/api/v1/me", { headers: { authorization: "Bearer t" } }), ORIGIN, fetch)
  expect(res.status).toBe(429)
  expect(res.headers.get("retry-after")).toBe("30")
  expect(await res.json()).toEqual({ error: { type: "rate_limited", message: "Slow down." } })
})

test("no network is a network error for the page, and only /api/v1 is passed on", async () => {
  const down = (async () => {
    throw new TypeError("fetch failed")
  }) as typeof globalThis.fetch
  const res = await proxyApi(new Request("app://cherryblossom/api/v1/me"), ORIGIN, down)
  expect(res.type).toBe("error")

  expect(isApiRequest(new URL("app://cherryblossom/api/v1/me"))).toBe(true)
  expect(isApiRequest(new URL("app://cherryblossom/api/v2/me"))).toBe(false)
  expect(isApiRequest(new URL("app://cherryblossom/p/abc"))).toBe(false)
  const { fetch, asked } = upstream(() => new Response("ok"))
  expect((await proxyApi(new Request("app://cherryblossom/api/v1/me", { method: "DELETE" }), ORIGIN, fetch)).status).toBe(405)
  expect(asked).toHaveLength(0)
})
