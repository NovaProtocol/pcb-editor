import net from "node:net"
import type http from "node:http"

const METHODS_THAT_CHANGE = new Set(["POST", "PUT", "PATCH", "DELETE"])

export interface RequestGuardConfig {
  allowedHosts: Set<string>
  allowedOrigins: Set<string>
}

export interface ParsedHost {
  hostname: string
  port: string | null
}

function parseList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
}

/** Parse a Host header (or hostname[:port]) into a normalized hostname and optional port. */
export function parseHostHeader(header: string | string[] | undefined): ParsedHost | null {
  if (typeof header !== "string") return null
  const raw = header.trim().toLowerCase()
  if (!raw || raw.length > 320) return null
  let hostname: string
  let port: string | null = null
  if (raw.startsWith("[")) {
    const match = raw.match(/^\[([^\]]+)\](?::(\d{1,5}))?$/)
    if (!match) return null
    hostname = match[1]
    port = match[2] ?? null
    if (net.isIP(hostname) !== 6) return null
  } else {
    const colons = raw.split(":").length - 1
    if (colons > 1) return null
    const [host, givenPort] = raw.split(":")
    hostname = host
    port = givenPort ?? null
    if (port !== null && !/^\d{1,5}$/.test(port)) return null
  }
  if (hostname.endsWith(".")) hostname = hostname.slice(0, -1)
  if (!hostname || hostname.length > 253) return null
  if (net.isIP(hostname) === 0) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(hostname)) return null
  }
  if (port !== null) {
    const number = Number(port)
    if (!Number.isInteger(number) || number < 1 || number > 65535) return null
  }
  return { hostname, port }
}

function isPrivateIPv4(hostname: string): boolean {
  if (net.isIP(hostname) !== 4) return false
  const [a, b] = hostname.split(".").map(Number)
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

function ipv6Groups(hostname: string): number[] | null {
  const raw = hostname.split("%")[0].toLowerCase()
  if (net.isIP(raw) !== 6) return null
  const parseSide = (text: string): number[] | null => {
    if (!text) return []
    const out: number[] = []
    for (const piece of text.split(":")) {
      if (piece.includes(".")) {
        if (net.isIP(piece) !== 4) return null
        const [a, b, c, d] = piece.split(".").map(Number)
        out.push((a << 8) | b, (c << 8) | d)
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(piece)) return null
        out.push(parseInt(piece, 16))
      }
    }
    return out
  }
  const parts = raw.split("::")
  if (parts.length > 2) return null
  const head = parseSide(parts[0])
  if (!head) return null
  if (parts.length === 1) return head.length === 8 ? head : null
  const tail = parseSide(parts[1])
  if (!tail) return null
  if (head.length + tail.length >= 8) return null
  return [...head, ...Array.from({ length: 8 - head.length - tail.length }, () => 0), ...tail]
}

function isPrivateIPv6(hostname: string): boolean {
  const groups = ipv6Groups(hostname)
  if (!groups) return false
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return true
  if ((g0 & 0xffc0) === 0xfe80) return true
  if ((g0 & 0xfe00) === 0xfc00) return true
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0 || g5 === 0xffff)) {
    return isPrivateIPv4(`${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`)
  }
  return false
}

/** Whether a Host header names this machine: localhost, a private or loopback IP, .local, or a configured host. */
export function isAllowedHost(header: string | string[] | undefined, config: RequestGuardConfig): boolean {
  const parsed = parseHostHeader(header)
  if (!parsed) return false
  if (config.allowedHosts.has(parsed.hostname)) return true
  if (parsed.hostname === "localhost" || parsed.hostname.endsWith(".localhost")) return true
  if (net.isIP(parsed.hostname) === 4) return isPrivateIPv4(parsed.hostname)
  if (net.isIP(parsed.hostname) === 6) return isPrivateIPv6(parsed.hostname)
  return parsed.hostname.endsWith(".local")
}

export function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== "http:" && url.protocol !== "https:") return null
    if (!url.hostname) return null
    return url.origin.toLowerCase()
  } catch {
    return null
  }
}

/** Same-origin browser requests match the request Host; explicitly trusted origins are also accepted. */
export function isAllowedOrigin(originHeader: string, hostHeader: string | string[] | undefined, config: RequestGuardConfig): boolean {
  const origin = normalizeOrigin(originHeader)
  if (!origin) return false
  if (config.allowedOrigins.has(origin)) return true
  const host = parseHostHeader(hostHeader)
  if (!host) return false
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  const originHostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (originHostname !== host.hostname) return false
  const originPort = url.port || (url.protocol === "https:" ? "443" : "80")
  if (host.port !== null) return originPort === host.port
  return originPort === "443" || originPort === "80"
}

export function isJsonContentType(req: http.IncomingMessage): boolean {
  const header = req.headers["content-type"]
  const value = Array.isArray(header) ? header[0] : header
  if (!value) return false
  const type = value.split(";")[0].trim().toLowerCase()
  return type === "application/json" || type.endsWith("+json")
}

/**
 * Reject a request whose Host is not local or configured, and state-changing /api/* or /mcp requests
 * whose browser Origin or Sec-Fetch-Site says they came from another site. Agent capability links
 * under /agent/<token> are deliberately not Origin-blocked: their bearer token is the capability and
 * browser agents call them cross-origin with CORS.
 */
export function checkRequest(req: http.IncomingMessage, url: URL, config: RequestGuardConfig): { status: number; error: string } | null {
  if (!isAllowedHost(req.headers.host, config)) return { status: 403, error: "Host is not allowed." }
  const method = (req.method ?? "GET").toUpperCase()
  if (!METHODS_THAT_CHANGE.has(method)) return null
  const guarded = url.pathname.startsWith("/api/") || url.pathname === "/api" || url.pathname === "/mcp"
  if (!guarded) return null
  const secFetchSite = String(req.headers["sec-fetch-site"] ?? "").toLowerCase()
  if (secFetchSite === "cross-site") return { status: 403, error: "Cross-site request refused." }
  const origin = req.headers.origin
  if (origin !== undefined) {
    const originText = Array.isArray(origin) ? origin[0] : origin
    if (!isAllowedOrigin(originText, req.headers.host, config)) return { status: 403, error: "Origin is not allowed." }
  }
  return null
}

export function requestGuardFromEnv(env: NodeJS.ProcessEnv = process.env): RequestGuardConfig {
  const allowedHosts = new Set<string>()
  for (const raw of parseList(env.ALLOWED_HOSTS)) {
    const parsed = parseHostHeader(raw)
    if (parsed) allowedHosts.add(parsed.hostname)
  }
  const allowedOrigins = new Set<string>()
  for (const raw of parseList(env.ALLOWED_ORIGINS)) {
    const origin = normalizeOrigin(raw)
    if (origin) allowedOrigins.add(origin)
  }
  return { allowedHosts, allowedOrigins }
}
