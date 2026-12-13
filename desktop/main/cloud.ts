// Which Cherry Blossom the app signs in to, for Sakura on managed AI: the hosted app's `/api/v1`
// and the sign-in application that issues its tokens. Production, unless `CHERRYBLOSSOM_SERVER`
// names another server (a development server of the hosted app): that one signs in with the
// staging application, as the hosted app's own development servers do.

export interface Cloud {
  /** Where `/api/v1` and the account's pages are: no trailing slash. */
  origin: string
  /** The desktop app's sign-in application (WorkOS AuthKit), whose tokens `/api/v1` takes. */
  clientId: string
}

export const PRODUCTION: Cloud = {
  origin: "https://www.trycherryblossom.com",
  clientId: "client_01KWXBVDSWTGCJKJXM6N64Q34F",
}

/** The staging application: development servers of the hosted app take its tokens. */
export const STAGING_CLIENT_ID = "client_01KWXBSXTX128RC5K5E7R449RS"

/** The sign-in service's own address, for both applications. */
export const WORKOS_API = "https://api.workos.com"

/** The service `server` names (`CHERRYBLOSSOM_SERVER`), or production. A malformed address is production too. */
export function cloudFor(server: string | undefined): Cloud {
  const value = server?.trim()
  if (!value) return PRODUCTION
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return PRODUCTION
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return PRODUCTION
  if (url.origin === PRODUCTION.origin) return PRODUCTION
  return { origin: url.origin, clientId: STAGING_CLIENT_ID }
}
