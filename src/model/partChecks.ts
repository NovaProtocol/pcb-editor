import { managedAiHost } from "../ai/managedAi"
import { agentBridgeCapability } from "../store/agentBridge"
import { fromKicad } from "./checkRules"
import { buildCustomPart, customPartProblems, registerProjectParts } from "./customParts"
import { findPart } from "./library"
import { isHolesOnly } from "./partFlags"
import type { ComponentInstance, CustomPartSpec, Project } from "./types"

// What the Checks panel and run_checks say about a project's own parts: which ones were built from
// a supplier's data, which the copilot wrote from memory, and which were checked and found wrong.
//
// A part from memory is a warning, not an error: most are right, and the board may be a sketch.
// A part checked against a supplier and contradicted (a supply on a ground pin, a land whose
// pads miss the leads) is an error, because that board is dead whatever else is right with it.
// A part built from a single supplier drawing is not reported: it was built from data, and the
// copilot says how many drawings agreed when it makes the part. Nor is a part placed from the parts
// index (KiCad's libraries): its symbol and footprint were paired pin for pad when it was stored.
// Nor one imported from the user's own KiCad files: those were paired the same way, and they are
// the user's word for the part. Nor one whose pins or land the user changed by hand in the part
// editor, for the same reason (a part made from memory stays a warning however it is edited). Nor a
// chip from the editor's own library, which a project placed before the library held basic parts
// only: it was never reported while the library had it, and becoming the project's own changes nothing.
// Nor, whatever it was built from, one the user checked against its datasheet and said so ("I
// checked this", `PartSource.verified`): a supplier's record of a near part (a `-66` variant) can't
// outvote the datasheet of the user's own (issue #230).

/** Whether this host's copy names Sakura in part provenance: the desktop app with managed AI, not the temporary agent bridge or a host without managed AI. */
export function namesSakura(): boolean {
  return !!managedAiHost() && !agentBridgeCapability()
}

export interface PartFinding {
  partId: string
  severity: "error" | "warning"
  message: string
  /** The components that use the part, so the panel can step through them. */
  componentIds: string[]
  /**
   * About where the part's pinout or land came from (unverified, contradicted, disputed, an upload): a finding the user settles
   * by fixing the pins in the part editor or by saying they checked the part against its datasheet (`PartSource.verified`).
   */
  trust?: true
}

/**
 * A part made from memory that no supplier check has settled: never checked, or only made while
 * the lookup was failing. A part from a supplier's record or the parts index was built from data,
 * and needs one only when its comparison with the supplier is still pending (the lookup failed
 * when it was built or placed).
 */
export const needsCheck = (spec: CustomPartSpec) =>
  !isBareHoles(spec) &&
  !spec.source?.verified &&
  (!spec.source || spec.source.pins === "memory" || (spec.source.pins === "database" && spec.source.check?.verdict === "pending")) &&
  (!spec.source?.check || spec.source.check.verdict === "pending")

/** Bare holes alone (mounting holes at the user's own places and sizes): no pins and no copper, so nothing a supplier could confirm. */
const isBareHoles = (spec: CustomPartSpec) => isHolesOnly({ pins: spec.pins, footprints: [spec.footprint] })

const isPolarized = (spec: CustomPartSpec) => spec.pins.length === 2 && spec.pins.some((p) => /^(A|K|C|\+|-|ANODE|CATHODE)$/i.test(p.name.trim()))

/**
 * Components whose part nothing resolves: one the project's file kept but can't build any more, or one gone from it. They
 * have no pins and no footprint, so layout leaves them off the board and every other check passes over them: this is the
 * only place that names them. An error, since the board is missing a part whatever else is right with it.
 */
function missingPartFindings(project: Project): PartFinding[] {
  registerProjectParts(project)
  const users = new Map<string, ComponentInstance[]>()
  for (const c of project.components) {
    if (findPart(c.partId)) continue
    // The other units of a part are placements of its twin: they are missing with it.
    const id = c.partId.replace(/@sub$/, "")
    users.set(id, [...(users.get(id) ?? []), c])
  }
  return [...users].map(([id, cs]) => {
    const refs = [...new Set(cs.map((c) => c.ref))]
    const many = refs.length > 1
    const kept = project.unbuiltParts?.find((s) => s.id === id)
    const name = typeof kept?.name === "string" && kept.name ? ` (${kept.name})` : ""
    const why = kept ? `no longer builds (${unbuiltReason(kept, project)})` : "is missing from the project"
    return {
      partId: id,
      severity: "error",
      message: `${refs.join(", ")}: ${many ? "their" : "its"} part ${id}${name} ${why}, so ${many ? "they have" : "it has"} no pins or footprint and ${many ? "are" : "is"} left off the board; make the part again with create_part replaces "${id}" to switch ${many ? "them" : "it"} over.`,
      componentIds: cs.map((c) => c.id),
    }
  })
}

/** Why a part the file kept doesn't build, in a phrase: its first problem, or that it is malformed. */
function unbuiltReason(kept: Record<string, unknown>, project: Project): string {
  if (typeof kept.name !== "string" || !Array.isArray(kept.pins) || typeof kept.footprint !== "string") return "its stored definition is malformed"
  const spec = { ...kept, props: typeof kept.props === "object" && kept.props ? kept.props : {} } as unknown as CustomPartSpec
  try {
    const problems = customPartProblems(spec, project.symbols)
    if (problems.length) return problems[0]
    buildCustomPart(spec, project.symbols)
    return "it can't be drawn"
  } catch {
    return "its stored definition is malformed"
  }
}

export function partFindings(project: Project): PartFinding[] {
  const out: PartFinding[] = missingPartFindings(project)
  for (const spec of project.parts ?? []) {
    const users = project.components.filter((c) => c.partId === spec.id)
    if (!users.length) continue
    const refs = users.map((c) => c.ref).join(", ")
    const label = `${refs} (${spec.name})`
    const ids = users.map((c) => c.id)
    const add = (severity: PartFinding["severity"], message: string) => out.push({ partId: spec.id, severity, message, componentIds: ids, trust: true })
    const src = spec.source
    const check = src?.check
    // A part with no source whose every use is a footprint of the user's KiCad board (`fpid`) is one an import made before the board's own parts said so
    // (`pins: "import"`, a mounting hole only the board has): the user's footprint, nothing to check against a supplier.
    if (!src && fromKicad(project) && users.every((c) => c.fpid)) continue

    // The user checked it against its datasheet: their word for the part, as their own files are.
    if (src?.verified) {
      // nothing to say about its pinout or land
    } else if (check?.verdict === "contradicted") {
      add("error", `${label} doesn't match LCSC ${check.lcsc ?? "the supplier"}. ${check.findings.slice(0, 2).join(" ")}`)
    } else if (!src || src.pins === "memory") {
      const verified = check?.verdict === "agrees" || check?.verdict === "renamed"
      if (!verified && !isBareHoles(spec)) {
        const why =
          check?.verdict === "no_record"
            ? // "No supplier record for X." is the plain case; a sentence saying records exist (none names pins) is kept.
              /^No supplier record for [^ ]+\.$/.test(check.findings[0] ?? "") || !check.findings[0]
              ? `no supplier record was found for ${spec.name}`
              : `${check.findings[0][0].toLowerCase()}${check.findings[0].slice(1).replace(/\.$/, "")}`
            : check?.verdict === "different_part"
              ? `supplier parts are numbered like ${spec.name} but none has its pin count (${check.findings[0] ?? "other parts"})`
              : check?.verdict === "ambiguous"
                ? `${spec.name} matches several supplier parts (${check.findings[0] ?? "rebuild it from one"})`
                : check?.verdict === "pending"
                  ? `made while the supplier lookup was failing, and not checked since (${check.findings[0] ?? src?.note ?? "run the check again"})`
                  : src?.note
                    ? `made from memory (${src.note})`
                    : "made from memory"
        // A read of a datasheet is said, and does not settle it: it is not a supplier check.
        const where = src?.datasheet ? `p.${src.datasheet.pages.join(", ")}, ${/^https?:/i.test(src.datasheet.lcsc) ? src.datasheet.lcsc : `LCSC ${src.datasheet.lcsc}`}` : ""
        const sheet = src?.datasheet
          ? namesSakura()
            ? `; Sakura compared its pins with the datasheet (${where}), which is not a supplier check`
            : `; its pins were compared with the datasheet (${where}), which is not a supplier check`
          : ""
        if (spec.pins.length > 2 || isPolarized(spec)) add("warning", `${label}: pinout and footprint not verified against a supplier; ${why}${sheet}`)
        else add("warning", `${label}: footprint ${spec.footprint} not checked against a supplier land; ${why}`)
      }
    } else if (src.supplier) {
      // Pins the user changed by hand are their word for the part, whatever the record they started from said.
      if (src.supplier.confidence === "disputed" && src.pins !== "user") {
        add("warning", `${label}: supplier drawings of LCSC ${src.supplier.lcsc} disagree about its pins: ${src.supplier.disputes?.[0] ?? "check the datasheet"}`)
      }
      if (src.supplier.userUpload && src.pins !== "user") {
        add("warning", `${label}: LCSC ${src.supplier.lcsc} is an EasyEDA user's upload, not a catalogue part: check its pinout and land against the datasheet`)
      }
      if (src.land === "memory") {
        add("warning", `${label}: footprint ${spec.footprint} not checked against a supplier land (LCSC ${src.supplier.lcsc} has none)`)
      }
    }

    // A checked land swapped on a component for one nobody checked.
    // The library's chips came in several packages (a 555 in SOIC-8 or DIP-8), so their components keep theirs.
    if (src && src.land !== "memory" && src.land !== "import" && src.land !== "library" && src.land !== "user") {
      for (const c of users) {
        if (c.footprint && c.footprint !== spec.footprint) {
          out.push({
            partId: spec.id,
            severity: "warning",
            message: `${c.ref} (${spec.name}): footprint changed to ${c.footprint}, which wasn't checked against ${src.file ? "its imported land" : src.database ? "its stored land" : "the supplier's land"}`,
            componentIds: [c.id],
          })
        }
      }
    }
  }
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1))
}
