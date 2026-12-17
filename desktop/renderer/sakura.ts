import type { ApiErrorResponse, DatasheetResponse, PartIndexPart, PartIndexSearchResponse, PartSearchResponse, SupplierPart, WebPageResponse, WebSearchResponse } from "@cherryblossom/api-contract"
import type { ManagedAiHost, SupplierPartsSource, WebModelFile, WebSource } from "../../src"
import { cleanPartQuery } from "../../src/model/supplier/query"
import type { DesktopAccount } from "../shared/api"

// Sakura on Cherry Blossom's managed AI, in the desktop app: the account the user signed in to in
// the app (`main/account.ts`) and the hosted app's `/api/v1`, which the editor asks on its own
// origin and the main process passes on (`main/apiProxy.ts`). The plan decides, on the server, as
// on the website; plans, credits and billing are the website's pages, opened in the browser.

/**
 * The editor's managed-AI host. `getDistinctId` joins a refusal on the server to this install's
 * other usage events.
 */
export function desktopSakura(account: DesktopAccount, siteUrl: string, getDistinctId: () => string | undefined): ManagedAiHost {
  return {
    getAccessToken: () => account.accessToken(),
    getDistinctId,
    signIn: () => void account.signIn(),
    upgradeUrl: `${siteUrl}/pricing`,
    // Where credits are bought.
    accountUrl: `${siteUrl}/account/usage`,
  }
}

/** Fetch one of `/api/v1`'s answers with the account's token; failures are sentences for the user. */
function apiGet(account: DesktopAccount, what: { signIn: string; unreachable: string; failed: string }) {
  return async (path: string, signal?: AbortSignal, notFoundOk = false): Promise<Response | null> => {
    let token: string | null = null
    try {
      token = await account.accessToken()
    } catch {
      token = null
    }
    if (!token) throw new Error(what.signIn)
    let res: Response
    try {
      res = await fetch(path, { headers: { authorization: `Bearer ${token}` }, signal })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new Error(what.unreachable)
    }
    if (res.ok) return res
    if (res.status === 404 && notFoundOk) return null
    if (res.status === 401) throw new Error(what.signIn)
    let message: string | undefined
    try {
      message = ((await res.json()) as Partial<ApiErrorResponse>).error?.message
    } catch {
      // not JSON
    }
    throw new Error(message ?? `${what.failed} (${res.status}).`)
  }
}

/** Supplier part data and the parts index (`/api/v1/parts`), on the account's session, as the website's editor has them. */
export function desktopSupplierParts(account: DesktopAccount): SupplierPartsSource {
  const get = apiGet(account, {
    signIn: "Sign in again to look parts up from the supplier.",
    unreachable: "Couldn't reach Cherry Blossom to look the part up. Check your connection.",
    failed: "The part lookup failed",
  })
  const json = async <T>(res: Response | null) => (res ? ((await res.json()) as T) : null)
  return {
    async search(query, signal) {
      return (await json<PartSearchResponse>(await get(`/api/v1/parts/search?q=${encodeURIComponent(cleanPartQuery(query))}`, signal)))!
    },
    async part(lcsc, signal) {
      return json<SupplierPart>(await get(`/api/v1/parts/${encodeURIComponent(lcsc)}`, signal, true))
    },
    async datasheet(lcsc, { section, page, offset }, signal) {
      const query = new URLSearchParams()
      if (section) query.set("section", section)
      if (page !== undefined) query.set("page", String(page))
      if (offset !== undefined) query.set("offset", String(offset))
      return (await json<DatasheetResponse>(await get(`/api/v1/parts/${encodeURIComponent(lcsc)}/datasheet?${query}`, signal)))!
    },
    index: {
      async search(q, { limit, full }, signal) {
        const query = new URLSearchParams({ q: cleanPartQuery(q) })
        if (limit !== undefined) query.set("limit", String(limit))
        if (full) query.set("full", "1")
        return (await json<PartIndexSearchResponse>(await get(`/api/v1/parts/index/search?${query}`, signal)))!
      },
      async part(id, signal) {
        return json<PartIndexPart>(await get(`/api/v1/parts/index/${encodeURIComponent(id)}`, signal, true))
      },
    },
  }
}

/** Sakura's web (`/api/v1/web`): a search, a page or a PDF's text, a 3D model file. The plan must have Sakura. */
export function desktopWeb(account: DesktopAccount): WebSource {
  const get = apiGet(account, {
    signIn: "Sign in again to use the web from Sakura.",
    unreachable: "Couldn't reach Cherry Blossom to read the web. Check your connection.",
    failed: "The web read failed",
  })
  return {
    async search(query, { site }, signal) {
      const params = new URLSearchParams({ q: query })
      if (site) params.set("site", site)
      return (await (await get(`/api/v1/web/search?${params}`, signal))!.json()) as WebSearchResponse
    },
    async page(link, { section, page, offset, find }, signal) {
      const params = new URLSearchParams({ url: link })
      if (section) params.set("section", section)
      if (page !== undefined) params.set("page", String(page))
      if (offset !== undefined) params.set("offset", String(offset))
      if (find) params.set("find", find)
      return (await (await get(`/api/v1/web/page?${params}`, signal))!.json()) as WebPageResponse
    },
    async file(link, signal): Promise<WebModelFile> {
      const res = (await get(`/api/v1/web/file?${new URLSearchParams({ url: link })}`, signal))!
      const kind = res.headers.get("x-model-kind") as WebModelFile["kind"] | null
      if (!kind) throw new Error("The model file came back without saying what it is.")
      const name = decodeURIComponent(res.headers.get("x-model-name") ?? "model")
      const from = decodeURIComponent(res.headers.get("x-model-url") ?? link)
      return { url: from, name, kind, bytes: await res.arrayBuffer() }
    },
  }
}

