// What the parts routes search for (`/api/v1/parts/search` and the parts database's `/api/v1/parts/index/search`), shared by the routes,
// their client and Sakura's find_part, so all three read a phrase the same way.

/** A search phrase the routes take: 2 to 64 letters, digits, spaces and . , + - / # ( ) _, so nothing that looks like a URL. */
export const PART_QUERY = /^[\p{L}\p{N} .,+\-/#()_]{2,64}$/u

/**
 * The phrase a route searches for, made from what was typed: a URL left out, any other character the routes don't take a space, spaces
 * run together, and cut to 64. "10k 1%", "VCC=3.3V" and a 70-character description were refused rather than searched (#298). What is
 * left can still be too short to search for (one letter, or nothing): the routes refuse that, and only that.
 */
export function cleanPartQuery(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\S+:\/\/\S*/g, " ")
    .replace(/[^\p{L}\p{N} .,+\-/#()_]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64)
    .trim()
}
