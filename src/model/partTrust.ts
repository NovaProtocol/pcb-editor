import { namesSakura, partFindings } from "./partChecks"
import type { CustomPartSpec, PartSource, Project } from "./types"

// How far a project part's pinout can be trusted, as the user reads it beside the part (the Inspector,
// the part editor): where its pins came from (a supplier, the parts database, a datasheet, the user, or
// Sakura's memory), and whether the user checked it against its datasheet and said so (issue #230; the
// "unverified" mark #297 asks for). Marking a part checked is the user's word for it: Checks and Sakura
// stop reporting where its pinout came from (`partFindings`, `needsCheck`).

/** Where a part's pins came from. */
export type PinoutOrigin = "supplier" | "database" | "datasheet" | "file" | "import" | "library" | "user" | "memory"

export interface PinoutSource {
  origin: PinoutOrigin
  /** In a few words: "Supplier (LCSC C2765186)", "Sakura's memory". */
  label: string
  /** What else is known, when there is something: a library part, the pages of a datasheet. */
  detail?: string
}

const CONFIDENCE: Record<string, string> = {
  curated: "checked by hand",
  consensus: "supplier drawings agree",
  single_source: "one supplier drawing",
  disputed: "supplier drawings disagree",
}

/** Where a project part's pins came from, as the user reads it. */
export function pinoutSource(spec: Pick<CustomPartSpec, "source">): PinoutSource {
  const s = spec.source
  if (!s || s.pins === "memory") {
    // Every pin was compared with the datasheet's table: still not a supplier's record, but more than memory.
    if (s?.datasheet) {
      const where = /^https?:/i.test(s.datasheet.lcsc) ? "a PDF" : `LCSC ${s.datasheet.lcsc}'s`
      const compared = namesSakura() ? "Sakura compared" : "Compared"
      return { origin: "datasheet", label: "Datasheet", detail: `${compared} every pin with ${where} datasheet, p. ${s.datasheet.pages.join(", ")}` }
    }
    return { origin: "memory", label: namesSakura() ? "Sakura's memory" : "memory", ...(s?.note && { detail: s.note }) }
  }
  switch (s.pins) {
    case "supplier":
      return { origin: "supplier", label: `Supplier${s.supplier ? ` (LCSC ${s.supplier.lcsc})` : ""}`, ...(s.supplier && CONFIDENCE[s.supplier.confidence] && { detail: CONFIDENCE[s.supplier.confidence] }) }
    case "database": {
      const d = s.database
      return { origin: "database", label: "Parts database", ...(d && { detail: d.origin === "kicad" ? `KiCad library ${d.key}` : `LCSC ${d.key}` }) }
    }
    case "file":
      return { origin: "file", label: "Your KiCad files", ...(s.file?.symbol && { detail: s.file.symbol }) }
    case "import":
      return { origin: "import", label: "Your KiCad schematic", ...(s.imported && { detail: s.imported.libId }) }
    case "library":
      return { origin: "library", label: "Cherry Blossom library" }
    case "user":
      return { origin: "user", label: "Set by hand", detail: "in the part editor" }
  }
}

/**
 * The supplier record whose drawing contradicts the part's pinout ("LCSC C7593"), while nobody has checked it: I checked this keeps
 * the user's pinout over that record, so the user is told so before it does. Null when no supplier disagrees.
 */
export function contradictedBy(spec: Pick<CustomPartSpec, "source">): string | null {
  const check = spec.source?.check
  if (spec.source?.verified || check?.verdict !== "contradicted") return null
  return check.lcsc ? `LCSC ${check.lcsc}` : "The supplier"
}

/** Who marks a part checked: the host's signed-in user, when the editor has one. */
export interface Checker {
  name?: string | null
  id?: string | null
}

/** The project with a part marked checked against its datasheet by `who`, now. */
export function markChecked(project: Project, partId: string, who: Checker | null, at = new Date()): Project {
  const verified: NonNullable<PartSource["verified"]> = {
    at: at.toISOString(),
    ...(who?.name && { by: who.name }),
    ...(who?.id && { userId: who.id }),
  }
  return withSource(project, partId, (s) => ({ ...(s ?? { pins: "memory", land: "memory" }), verified }))
}

/** The project with a part's check taken back: what its pinout came from is reported again. */
export function clearChecked(project: Project, partId: string): Project {
  return withSource(project, partId, (s) => {
    if (!s?.verified) return s
    const { verified: _verified, ...rest } = s
    return rest
  })
}

function withSource(project: Project, partId: string, f: (s: PartSource | undefined) => PartSource | undefined): Project {
  const spec = project.parts?.find((p) => p.id === partId)
  if (!spec) return project
  const source = f(spec.source)
  if (source === spec.source) return project
  const parts = project.parts!.map((p) => {
    if (p.id !== partId) return p
    const { source: _source, ...rest } = p
    return source ? { ...rest, source } : rest
  })
  return { ...project, parts, updatedAt: Date.now() }
}

/**
 * Who checked a part and when, in words: "Checked against its datasheet by you, 16 Dec 2026". "You" when it was the user
 * reading it (`me`, their id with the host), or when the editor had no account to name anyone.
 */
export function checkedText(v: NonNullable<PartSource["verified"]>, me?: string | null): string {
  const who = !v.by || (!!me && v.userId === me) ? "you" : v.by
  const day = new Date(v.at)
  const when = Number.isNaN(day.getTime()) ? "" : `, ${day.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`
  return `Checked against its datasheet by ${who}${when}`
}

/** The project parts with a finding about where their pinout or land came from: the ones Checks says to fix or check. */
export function untrustedParts(project: Project): Set<string> {
  return new Set(partFindings(project).flatMap((f) => (f.trust ? [f.partId] : [])))
}
