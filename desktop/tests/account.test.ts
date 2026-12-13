import { createHash } from "node:crypto"
import { expect, test } from "vitest"
import { Account, type SavedSession, type SessionStore } from "../main/account"
import { cloudFor, PRODUCTION, STAGING_CLIENT_ID } from "../main/cloud"

const CLOUD = PRODUCTION
const USER = { id: "user_01", email: "ada@example.com", first_name: "Ada", last_name: "Lovelace", profile_picture_url: null }

/** A JWT the account reads its expiry and session id from; the signature is the server's to check. */
const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`

function memoryStore(initial: SavedSession | null = null): SessionStore & { saved: SavedSession | null; writes: number } {
  const store = {
    saved: initial,
    writes: 0,
    read: async () => store.saved,
    write: async (session: SavedSession | null) => {
      store.saved = session
      store.writes++
    },
  }
  return store
}

interface Asked {
  url: string
  body: Record<string, string> | null
}

/** The sign-in service: `respond` answers each token request by its grant. */
function workos(respond: (body: Record<string, string>) => Response | Promise<Response>) {
  const asked: Asked[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, string>) : null
    asked.push({ url, body })
    if (url.endsWith("/user_management/authenticate") && body) return respond(body)
    return new Response(null, { status: 302 })
  }) as typeof globalThis.fetch
  return { fetch, asked }
}

const tokens = (access: string, refresh: string) => Response.json({ user: USER, access_token: access, refresh_token: refresh })

/** The browser: follows the sign-in page's redirect back to the app with `params`. */
async function browserReturns(authorizeUrl: string, params: (state: string) => Record<string, string>) {
  const url = new URL(authorizeUrl)
  const back = new URL(url.searchParams.get("redirect_uri")!)
  back.search = new URLSearchParams(params(url.searchParams.get("state")!)).toString()
  return fetch(back)
}

test("signing in opens the sign-in page with a PKCE challenge and trades the code for the session, with no secret", async () => {
  const later = Math.floor(Date.now() / 1000) + 3600
  const { fetch, asked } = workos((body) => (body.grant_type === "authorization_code" && body.code === "code-1" ? tokens(jwt({ exp: later, sid: "session_1" }), "refresh-1") : new Response("{}", { status: 400 })))
  const store = memoryStore()
  let opened = ""
  const account = new Account({ cloud: CLOUD, fetch, store, open: (url) => (opened = url) })
  const changes: (string | null)[] = []
  account.onChanged((s) => changes.push(s.user?.email ?? (s.signingIn ? "waiting" : null)))

  const signingIn = account.signIn()
  await expect.poll(() => opened).not.toBe("")
  const url = new URL(opened)
  expect(`${url.origin}${url.pathname}`).toBe("https://api.workos.com/user_management/authorize")
  expect(url.searchParams.get("client_id")).toBe(CLOUD.clientId)
  expect(url.searchParams.get("provider")).toBe("authkit")
  expect(url.searchParams.get("code_challenge_method")).toBe("S256")
  expect(url.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  expect(account.state().signingIn).toBe(true)

  const page = await browserReturns(opened, (state) => ({ code: "code-1", state }))
  expect(await page.text()).toContain("You're signed in")
  expect(await signingIn).toBe("signed_in")

  const exchange = asked.find((a) => a.body?.grant_type === "authorization_code")!.body!
  expect(exchange.client_id).toBe(CLOUD.clientId)
  expect(exchange).not.toHaveProperty("client_secret")
  // The verifier is the one the challenge was made from.
  expect(createHash("sha256").update(exchange.code_verifier).digest("base64url")).toBe(url.searchParams.get("code_challenge"))

  expect(account.state()).toEqual({ user: { id: "user_01", email: "ada@example.com", name: "Ada Lovelace", pictureUrl: null }, signingIn: false, siteUrl: CLOUD.origin })
  expect(store.saved).toMatchObject({ origin: CLOUD.origin, clientId: CLOUD.clientId, refreshToken: "refresh-1", user: { id: "user_01" } })
  expect(changes).toEqual(["waiting", "ada@example.com"])
  // The token is the one just made, while it lasts: no request for it.
  const before = asked.length
  expect(await account.accessToken()).toBe(jwt({ exp: later, sid: "session_1" }))
  expect(asked).toHaveLength(before)
})

test("an answer without this sign-in's state is refused, and a cancelled sign-in saves nothing", async () => {
  const { fetch, asked } = workos(() => tokens(jwt({ exp: 1 }), "r"))
  const store = memoryStore()
  let opened = ""
  const account = new Account({ cloud: CLOUD, fetch, store, open: (url) => (opened = url) })
  const signingIn = account.signIn()
  await expect.poll(() => opened).not.toBe("")

  const forged = await browserReturns(opened, () => ({ code: "stolen", state: "not-this-one" }))
  expect(forged.status).toBe(400)
  const cancelled = await browserReturns(opened, (state) => ({ error: "access_denied", state }))
  expect(await cancelled.text()).toContain("Sign-in cancelled")
  expect(await signingIn).toBe("cancelled")
  expect(asked).toHaveLength(0)
  expect(store.saved).toBeNull()
  expect(account.state().user).toBeNull()
})

test("asking to sign in again while the browser is open shows the same page rather than starting another", async () => {
  const { fetch } = workos(() => tokens(jwt({ exp: 1 }), "r"))
  const opened: string[] = []
  const account = new Account({ cloud: CLOUD, fetch, store: memoryStore(), open: (url) => opened.push(url) })
  const first = account.signIn()
  await expect.poll(() => opened.length).toBe(1)
  const second = account.signIn()
  await expect.poll(() => opened.length).toBe(2)
  expect(opened[1]).toBe(opened[0])
  account.cancelSignIn()
  expect(await first).toBe("cancelled")
  expect(await second).toBe("cancelled")
})

test("two asks at once (a double click) start one sign-in, not two servers and two pages", async () => {
  const { fetch } = workos(() => tokens(jwt({ exp: 1 }), "r"))
  const opened: string[] = []
  const account = new Account({ cloud: CLOUD, fetch, store: memoryStore(), open: (url) => opened.push(url) })
  const first = account.signIn()
  const second = account.signIn()
  expect(second).toBe(first)
  await expect.poll(() => opened.length).toBe(1)
  account.cancelSignIn()
  expect(await first).toBe("cancelled")
  expect(account.state().signingIn).toBe(false)
})

const saved = (refreshToken = "refresh-0"): SavedSession => ({
  origin: CLOUD.origin,
  clientId: CLOUD.clientId,
  refreshToken,
  user: { id: "user_01", email: "ada@example.com", name: "Ada Lovelace", pictureUrl: null },
})

test("a kept session is renewed once for requests at the same moment, and its new refresh token kept", async () => {
  const later = Math.floor(Date.now() / 1000) + 3600
  let renewals = 0
  const { fetch, asked } = workos(async (body) => {
    renewals++
    await new Promise((resolve) => setTimeout(resolve, 10))
    return body.grant_type === "refresh_token" && body.refresh_token === "refresh-0" ? tokens(jwt({ exp: later }), "refresh-1") : new Response("{}", { status: 400 })
  })
  const store = memoryStore(saved())
  const account = new Account({ cloud: CLOUD, fetch, store, open: () => {} })
  const [a, b] = await Promise.all([account.accessToken(), account.accessToken()])
  expect(a).toBe(jwt({ exp: later }))
  expect(b).toBe(a)
  expect(renewals).toBe(1)
  expect(asked[0].body).toEqual({ client_id: CLOUD.clientId, grant_type: "refresh_token", refresh_token: "refresh-0" })
  expect(store.saved?.refreshToken).toBe("refresh-1")
})

test("a token about to expire is renewed before it leaves", async () => {
  const now = Date.now()
  const { fetch } = workos((body) => tokens(jwt({ exp: Math.floor(now / 1000) + (body.refresh_token === "refresh-0" ? 30 : 3600) }), body.refresh_token === "refresh-0" ? "refresh-1" : "refresh-2"))
  const account = new Account({ cloud: CLOUD, fetch, store: memoryStore(saved()), open: () => {}, now: () => now })
  const first = await account.accessToken()
  // Thirty seconds left is too few: it is renewed again.
  const second = await account.accessToken()
  expect(second).not.toBe(first)
})

test("a token turned away is renewed when asked to, but not twice in a few seconds", async () => {
  let now = Date.now()
  let n = 0
  const { fetch } = workos(() => tokens(jwt({ exp: Math.floor(now / 1000) + 3600, n: ++n }), `refresh-${n}`))
  const account = new Account({ cloud: CLOUD, fetch, store: memoryStore(saved()), open: () => {}, now: () => now })
  const first = await account.accessToken()
  // Every window asks at once after a wake: the token just renewed is the answer.
  expect(await account.accessToken(true)).toBe(first)
  now += 11_000
  const forced = await account.accessToken(true)
  expect(forced).not.toBe(first)
  // Not forced, the one held serves while it has time left.
  expect(await account.accessToken()).toBe(forced)
  expect(n).toBe(2)
})

test("a refused renewal signs out; an unreachable service keeps the session for later", async () => {
  let answer: () => Response | Promise<Response> = () => Promise.reject(new TypeError("fetch failed"))
  const { fetch } = workos(() => answer())
  const store = memoryStore(saved())
  const account = new Account({ cloud: CLOUD, fetch, store, open: () => {} })
  const changes: unknown[] = []
  account.onChanged((s) => changes.push(s.user))

  expect(await account.accessToken()).toBeNull()
  expect(account.state().user?.id).toBe("user_01")
  expect(store.saved).not.toBeNull()

  // A busy service is not a refusal either.
  answer = () => Response.json({ message: "Too many requests" }, { status: 429 })
  expect(await account.accessToken()).toBeNull()
  expect(account.state().user?.id).toBe("user_01")
  expect(store.saved).not.toBeNull()

  answer = () => Response.json({ error: "invalid_grant" }, { status: 400 })
  expect(await account.accessToken()).toBeNull()
  expect(account.state().user).toBeNull()
  expect(store.saved).toBeNull()
  expect(changes).toEqual([null])
})

test("a session kept for another service or application is not used", async () => {
  const { fetch, asked } = workos(() => tokens(jwt({ exp: 1 }), "r"))
  const staging = { ...saved(), clientId: STAGING_CLIENT_ID, origin: "http://localhost:3000" }
  const account = new Account({ cloud: CLOUD, fetch, store: memoryStore(staging), open: () => {} })
  expect(await account.accessToken()).toBeNull()
  expect(account.state().user).toBeNull()
  expect(asked).toHaveLength(0)
})

test("signing out forgets the session and ends it with the sign-in service", async () => {
  const later = Math.floor(Date.now() / 1000) + 3600
  const { fetch, asked } = workos(() => tokens(jwt({ exp: later, sid: "session_9" }), "refresh-1"))
  const store = memoryStore(saved())
  const account = new Account({ cloud: CLOUD, fetch, store, open: () => {} })
  await account.signOut()
  expect(store.saved).toBeNull()
  expect(account.state().user).toBeNull()
  expect(await account.accessToken()).toBeNull()
  expect(asked.at(-1)?.url).toBe("https://api.workos.com/user_management/sessions/logout?session_id=session_9")
})

test("the service is production unless a development build names another server, which signs in with the staging application", () => {
  expect(cloudFor(undefined)).toEqual(PRODUCTION)
  expect(cloudFor("")).toEqual(PRODUCTION)
  expect(cloudFor("not a url")).toEqual(PRODUCTION)
  expect(cloudFor("https://www.trycherryblossom.com/")).toEqual(PRODUCTION)
  expect(cloudFor("http://localhost:3105/app")).toEqual({ origin: "http://localhost:3105", clientId: STAGING_CLIENT_ID })
  expect(cloudFor("file:///etc/passwd")).toEqual(PRODUCTION)
})
