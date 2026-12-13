import { ConvexReactClient } from "convex/react"
import type { AccountUser, DesktopAccount } from "../../shared/api"
import { api } from "./api"

// The connection to the account's projects: the hosted app's backend, which its pages reach from the browser, reached
// here the same way, with the session the user signed in to in the app (`main/account.ts`). Where that backend is comes
// from the hosted app itself (`/api/v1/cloud`), kept for a start with no connection.

const ADDRESS_KEY = "cherryblossom:desktop:cloud-address"

/** The backend's address, from the hosted app; the last one known when it can't be reached. Throws when there is none. */
export async function cloudAddress(fetchImpl: typeof fetch = fetch): Promise<string> {
  try {
    const res = await fetchImpl("/api/v1/cloud", { headers: { accept: "application/json" } })
    if (res.ok) {
      const { convexUrl } = (await res.json()) as { convexUrl?: unknown }
      if (typeof convexUrl === "string" && /^https:\/\//.test(convexUrl)) {
        localStorage.setItem(ADDRESS_KEY, convexUrl)
        return convexUrl
      }
    }
  } catch {
    // Offline: the last address known.
  }
  const kept = localStorage.getItem(ADDRESS_KEY)
  if (kept) return kept
  throw new Error("Couldn't reach Cherry Blossom to open your account's projects. Check your connection.")
}

/** The wait before asking for a token again after the `tries`-th failure in a row: 1 s, doubling up to 15 s. */
export const tokenRetryDelayMs = (tries: number) => Math.min(15_000, 1_000 * 2 ** Math.max(0, tries))

/** Resolves after `ms`, or as soon as the window is focused or the network is back: true then. */
function nextChance(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const end = (woken: boolean) => {
      clearTimeout(timer)
      window.removeEventListener("focus", onWake)
      window.removeEventListener("online", onWake)
      resolve(woken)
    }
    const onWake = () => end(true)
    const timer = setTimeout(() => end(false), ms)
    window.addEventListener("focus", onWake)
    window.addEventListener("online", onWake)
  })
}

/**
 * A token for the backend, asked for until one comes while the account is signed in. The backend's client takes a
 * fetcher's first empty answer as signed out for good, and an empty answer here is nearly always the sign-in service out
 * of reach for a moment (a laptop waking before its Wi-Fi): so it waits and asks again, and answers none only once the
 * account is signed out (the main process signs out when the service refuses the session).
 */
export async function askPatiently(
  account: Pick<DesktopAccount, "accessToken" | "state">,
  force: boolean,
  wait: (ms: number) => Promise<boolean> = nextChance,
): Promise<string | null> {
  for (let tries = 0; ; tries++) {
    const token = await account.accessToken(force && tries === 0).catch(() => null)
    if (token) return token
    if (!(await account.state()).user) return null
    if (await wait(tokenRetryDelayMs(tries))) tries = -1
  }
}

/**
 * A client of the backend on the account's session. It tells the backend how the user is shown to the people they share
 * with, once it has the session, as the hosted app's pages do.
 */
export function connectCloud(address: string, account: DesktopAccount, user: AccountUser): ConvexReactClient {
  // - No warning of its own on leaving with a write in flight: the editor's own asks, and the app turns that into a dialog.
  // - The first token, once the backend takes it, is kept until shortly before it expires. Without this the client asks
  //   for a new one at once, gets the same one (just renewed), and then schedules no renewal at all.
  const convex = new ConvexReactClient(address, { unsavedChangesWarning: false, initialAuthTokenReuse: true })
  let synced = false
  convex.setAuth(
    ({ forceRefreshToken }) => askPatiently(account, forceRefreshToken),
    (authenticated) => {
      if (!authenticated || synced) return
      synced = true
      convex.action(api.profiles.sync, { name: user.name, email: user.email, pictureUrl: user.pictureUrl ?? undefined }).catch(() => {
        // Display only: the next window tries again.
      })
    },
  )
  return convex
}
