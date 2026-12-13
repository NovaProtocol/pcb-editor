import { createHash, randomBytes } from "node:crypto"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import type { AccountState, AccountUser } from "../shared/api"
import { WORKOS_API, type Cloud } from "./cloud"

// The user's Cherry Blossom account in the desktop app, for Sakura on managed AI. Signing in is
// the system browser's, as for any native app (RFC 8252): the app opens the sign-in page with a
// PKCE challenge and a redirect to a server of its own on 127.0.0.1 for the one answer, then trades
// the code for the session's tokens. It has no secret. The refresh token is kept encrypted by the
// operating system's keychain (`SessionStore`); access tokens only in memory, renewed shortly
// before they expire. Plans, usage and billing stay on the website: the app only links to it.

/** What the app keeps between launches: the session's refresh token and who it is. */
export interface SavedSession {
  /** The service and application the session belongs to: a session of another one is not used. */
  origin: string
  clientId: string
  refreshToken: string
  user: AccountUser
}

/** Where the session is kept. `write(null)` forgets it. */
export interface SessionStore {
  read(): Promise<SavedSession | null>
  write(session: SavedSession | null): Promise<void>
}

export interface AccountOptions {
  cloud: Cloud
  /** Opens the sign-in page in the system browser. */
  open: (url: string) => void
  /** The network, through Chromium's stack in the app (`net.fetch`). */
  fetch: typeof fetch
  store: SessionStore
  /** How long a sign-in waits for the browser before it gives up. */
  timeoutMs?: number
  now?: () => number
}

/** How a sign-in ended. */
export type SignInOutcome = "signed_in" | "cancelled" | "failed"

const CALLBACK_PATH = "/callback"
/** Renewed this long before it expires, so a request never leaves with a token about to lapse. */
const RENEW_MARGIN_MS = 60_000
/** A token renewed this recently is not renewed again when asked to: every window asks at once after a wake. */
const FORCE_FLOOR_MS = 10_000

interface Tokens {
  access_token?: unknown
  refresh_token?: unknown
  user?: {
    id?: unknown
    email?: unknown
    first_name?: unknown
    last_name?: unknown
    profile_picture_url?: unknown
  }
}

const base64url = (bytes: Buffer) => bytes.toString("base64url")

/** The claims of a JWT, unchecked: only its expiry and session id are read here; the server checks the signature. */
export function jwtClaims(token: string): Record<string, unknown> {
  try {
    const payload = token.split(".")[1]
    return payload ? (JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function userOf(tokens: Tokens): AccountUser | null {
  const u = tokens.user
  if (!u || typeof u.id !== "string" || typeof u.email !== "string") return null
  const name = [u.first_name, u.last_name].filter((s): s is string => typeof s === "string" && s.trim() !== "").join(" ")
  return { id: u.id, email: u.email, name, pictureUrl: typeof u.profile_picture_url === "string" ? u.profile_picture_url : null }
}

/** The page the browser shows once it has handed the app its answer. */
function page(title: string, text: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#faf7f0;color:#2b2620;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:420px;padding:32px;text-align:center}h1{font-size:20px;margin:0 0 8px}p{margin:0;color:#6b6258}
</style></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`
}

export class Account {
  private readonly cloud: Cloud
  private readonly options: AccountOptions
  private readonly now: () => number
  private session: SavedSession | null = null
  private access: { token: string; expiresAt: number; issuedAt: number } | null = null
  private loaded: Promise<void> | null = null
  private renewing: Promise<string | null> | null = null
  private signingIn: Promise<SignInOutcome> | null = null
  private pending: { url: string; done: Promise<SignInOutcome>; cancel: () => void } | null = null
  private readonly listeners = new Set<(state: AccountState) => void>()

  constructor(options: AccountOptions) {
    this.options = options
    this.cloud = options.cloud
    this.now = options.now ?? Date.now
  }

  /** Reads the saved session, once. */
  load(): Promise<void> {
    this.loaded ??= this.options.store.read().then(
      (saved) => {
        if (saved && saved.origin === this.cloud.origin && saved.clientId === this.cloud.clientId && saved.refreshToken && saved.user?.id) this.session = saved
      },
      () => undefined,
    )
    return this.loaded
  }

  state(): AccountState {
    return { user: this.session?.user ?? null, signingIn: this.pending !== null, siteUrl: this.cloud.origin }
  }

  onChanged(listener: (state: AccountState) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private changed() {
    const state = this.state()
    for (const listener of this.listeners) listener(state)
  }

  /**
   * Opens the sign-in page in the browser and waits for its answer. A sign-in already waiting is
   * shown again rather than started twice, even one still starting its server (a double click).
   */
  signIn(): Promise<SignInOutcome> {
    if (this.signingIn) {
      if (this.pending) this.options.open(this.pending.url)
      return this.signingIn
    }
    this.signingIn = this.startSignIn().finally(() => (this.signingIn = null))
    return this.signingIn
  }

  private async startSignIn(): Promise<SignInOutcome> {
    await this.load()
    const verifier = base64url(randomBytes(32))
    const challenge = base64url(createHash("sha256").update(verifier).digest())
    const state = base64url(randomBytes(16))

    let server: Server
    try {
      server = await listen()
    } catch {
      return "failed"
    }
    const port = (server.address() as AddressInfo).port
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`
    const url = new URL(`${WORKOS_API}/user_management/authorize`)
    url.search = new URLSearchParams({
      client_id: this.cloud.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      provider: "authkit",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    }).toString()

    let finish: (outcome: SignInOutcome) => void = () => {}
    const done = new Promise<SignInOutcome>((resolve) => (finish = resolve))
    const timer = setTimeout(() => finish("cancelled"), this.options.timeoutMs ?? 10 * 60_000)
    let answered = false

    server.on("request", (req, res) => {
      const reply = (status: number, title: string, text: string) => {
        res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
        res.end(page(title, text))
      }
      const at = new URL(req.url ?? "/", redirectUri)
      if (req.method !== "GET" || at.pathname !== CALLBACK_PATH) return reply(404, "Not found", "")
      // Only the answer to this sign-in: a request without its state is someone else's.
      if (answered || at.searchParams.get("state") !== state) return reply(400, "This sign-in has expired", "Go back to Cherry Blossom and sign in again.")
      answered = true
      const code = at.searchParams.get("code")
      if (!code) {
        reply(200, "Sign-in cancelled", "Go back to Cherry Blossom to try again.")
        return finish("cancelled")
      }
      void this.exchange(code, verifier).then((ok) => {
        if (ok) reply(200, "You're signed in", "Go back to Cherry Blossom: Sakura is ready. You can close this tab.")
        else reply(200, "Sign-in didn't finish", "Go back to Cherry Blossom and try again.")
        finish(ok ? "signed_in" : "failed")
      })
    })

    this.pending = { url: url.toString(), done, cancel: () => finish("cancelled") }
    this.changed()
    this.options.open(url.toString())
    const outcome = await done
    clearTimeout(timer)
    server.close()
    server.closeAllConnections?.()
    this.pending = null
    this.changed()
    return outcome
  }

  /** Stops waiting for the browser. */
  cancelSignIn() {
    this.pending?.cancel()
  }

  private async exchange(code: string, verifier: string): Promise<boolean> {
    const tokens = await this.authenticate({ grant_type: "authorization_code", code, code_verifier: verifier })
    if (tokens === "refused" || tokens === "unreachable") return false
    const user = userOf(tokens)
    if (!user || typeof tokens.refresh_token !== "string" || typeof tokens.access_token !== "string") return false
    this.session = { origin: this.cloud.origin, clientId: this.cloud.clientId, refreshToken: tokens.refresh_token, user }
    this.keep(tokens.access_token)
    await this.options.store.write(this.session).catch(() => undefined)
    return true
  }

  /** One request to the sign-in service's token endpoint: its answer, or why there is none. */
  private async authenticate(body: Record<string, string>): Promise<Tokens | "refused" | "unreachable"> {
    let res: Response
    try {
      res = await this.options.fetch(`${WORKOS_API}/user_management/authenticate`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ client_id: this.cloud.clientId, ...body }),
      })
    } catch {
      return "unreachable"
    }
    // Busy (429) is the service's moment, not a verdict on the session: a renewal tries again later rather than signing out.
    if (res.status >= 500 || res.status === 429) return "unreachable"
    if (!res.ok) return "refused"
    try {
      return (await res.json()) as Tokens
    } catch {
      return "unreachable"
    }
  }

  private keep(token: string) {
    const exp = jwtClaims(token).exp
    // A token without an expiry is used once and renewed next time.
    const expiresAt = typeof exp === "number" ? exp * 1000 : this.now()
    this.access = { token, expiresAt, issuedAt: this.now() }
  }

  /**
   * An access token for `/api/v1` and the account's projects, renewed when it is about to expire, or
   * at once when `force` says the one held was turned away (unless it was just renewed); null when
   * signed out, or when the sign-in service can't be reached to renew it (the session is kept for later).
   */
  async accessToken(force = false): Promise<string | null> {
    await this.load()
    if (!this.session) return null
    const fresh = this.access && this.now() - this.access.issuedAt < FORCE_FLOOR_MS
    if (this.access && this.access.expiresAt - RENEW_MARGIN_MS > this.now() && (!force || fresh)) return this.access.token
    this.renewing ??= this.renew().finally(() => (this.renewing = null))
    return this.renewing
  }

  private async renew(): Promise<string | null> {
    const session = this.session
    if (!session) return null
    const tokens = await this.authenticate({ grant_type: "refresh_token", refresh_token: session.refreshToken })
    if (tokens === "unreachable") return null
    // Signed out elsewhere, revoked or expired: only signing in again helps.
    if (tokens === "refused" || typeof tokens.access_token !== "string") {
      if (this.session === session) await this.forget()
      return null
    }
    // Signed out while this was on its way.
    if (this.session !== session) return null
    // The refresh token is used once: the next renewal needs the one that came back.
    const next: SavedSession = {
      ...session,
      refreshToken: typeof tokens.refresh_token === "string" ? tokens.refresh_token : session.refreshToken,
      user: userOf(tokens) ?? session.user,
    }
    this.session = next
    this.keep(tokens.access_token)
    await this.options.store.write(next).catch(() => undefined)
    if (next.user.email !== session.user.email || next.user.name !== session.user.name) this.changed()
    return tokens.access_token
  }

  /** Forgets the session here and ends it with the sign-in service, as far as it can be reached. */
  async signOut(): Promise<void> {
    await this.load()
    if (!this.session) return
    // The session's id is in an access token; after a restart there is none until one is renewed.
    const token = this.access?.token ?? (await this.accessToken())
    const sid = token ? jwtClaims(token).sid : undefined
    await this.forget()
    if (typeof sid === "string") {
      // The browser's logout, asked without a browser: it ends the session, so its refresh token is dead too.
      const url = `${WORKOS_API}/user_management/sessions/logout?${new URLSearchParams({ session_id: sid })}`
      await this.options.fetch(url, { redirect: "manual" }).catch(() => undefined)
    }
  }

  private async forget() {
    const had = this.session !== null
    this.session = null
    this.access = null
    await this.options.store.write(null).catch(() => undefined)
    if (had) this.changed()
  }
}

/** A server on the loopback interface, at a port the system picks. */
function listen(): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve(server))
  })
}
