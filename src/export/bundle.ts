import JSZip from "jszip"
import { computeConnectivity } from "../model/connectivity"
import { analyzePcb } from "../model/pcb"
import { serializeProject } from "../model/projectFile"
import { ensureTextFont } from "../model/textFont"
import { withRuleAreaFlags } from "../model/ruleAreas"
import type { Project } from "../model/types"
import { bomCsv } from "./bom"
import { backdrillFileSuffix, backdrillPairSuffix, backdrillSets, drillSets, excellonBackdrill, excellonDrill, npthHoles } from "./excellon"
import { viaProtectionFiles } from "./viaProtection"
import { gerberLayers, type GerberLayerName } from "./gerber"
import { fabricationNotes } from "./notes"
import type { PdfFaceLoader } from "./pdfFaces"
import { pnpCsv } from "./pnp"

const FIXED_EXTENSIONS = {
  F_Cu: "gtl",
  B_Cu: "gbl",
  F_Mask: "gts",
  B_Mask: "gbs",
  F_Silkscreen: "gto",
  B_Silkscreen: "gbo",
  F_Paste: "gtp",
  B_Paste: "gbp",
  Edge_Cuts: "gm1",
} as const

/** The Protel extension of a Gerber layer: the fixed ones, and `.g1` to `.g30` for the inner copper layers (KiCad's). */
export const gerberExtension = (name: GerberLayerName): string => {
  const m = /^In(\d+)_Cu$/.exec(name)
  return m ? `g${m[1]}` : FIXED_EXTENSIONS[name as keyof typeof FIXED_EXTENSIONS]
}

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return slug || "cherryblossom"
}

export const projectFileName = (project: Project, ext: string) => `${slugify(project.name)}.${ext.replace(/^\./, "")}`

/** The assembly drawing's name among the fabrication files. */
export const assemblyFileName = (project: Project) => `${slugify(project.name)}-assembly.pdf`

/** Every fabrication output keyed by file name; `also` names the files that go with them (the assembly drawing), which the notes list too. */
export function buildFabricationFiles(source: Project, also: string[] = [], options: { bom?: string } = {}): Record<string, string> {
  // S9, S8: the board side, the BOM and the position file follow the active variant, the sheet symbols' flags and the rule areas (a part taken off the board has no footprint, no drill and no paste).
  const project = withRuleAreaFlags(source)
  const base = slugify(project.name)
  const pcb = analyzePcb(project, computeConnectivity(project))
  const files = boardFiles(project, pcb)
  files["bom.csv"] = options.bom ?? bomCsv(project)
  files["pnp.csv"] = pnpCsv(project)
  const notes = `${base}-fabrication.txt`
  files[notes] = fabricationNotes(project, [...Object.keys(files), ...also], pcb.items)
  return files
}

/** The Gerbers and drill files alone, keyed by file name: what a fab's Gerber upload takes (`jlcpcb.ts`). */
export function buildGerberFiles(source: Project): Record<string, string> {
  const project = withRuleAreaFlags(source)
  return boardFiles(project, analyzePcb(project, computeConnectivity(project)))
}

function boardFiles(project: Project, pcb: ReturnType<typeof analyzePcb>): Record<string, string> {
  const base = slugify(project.name)
  const files: Record<string, string> = {}
  const layers = gerberLayers(project, pcb.zoneFills, pcb.items)
  for (const name of Object.keys(layers) as GerberLayerName[]) {
    files[`${base}-${name}.${gerberExtension(name)}`] = layers[name]
  }
  files[`${base}-PTH.drl`] = excellonDrill(project)
  // X5: the holes of the vias between two layers are drilled in a file of their own for each pair of layers, as KiCad does.
  for (const set of drillSets(project)) if (set.span) files[`${base}-${set.suffix}.drl`] = excellonDrill(project, { span: set.span })
  // X22: a via's backdrills are drilled in files of their own, two for each span as KiCad's Excellon writer makes them (the second says `; backdrill` before every hit), and the via protection
  // (IPC-4761) is in Gerber files, as KiCad's Gerber drill writer files it. A board with none of them has none of these files.
  for (const set of backdrillSets(project)) {
    files[`${base}${backdrillFileSuffix(project, set)}.drl`] = excellonBackdrill(project, set)
    files[`${base}${backdrillPairSuffix(set)}.drl`] = excellonBackdrill(project, set, true)
  }
  for (const f of viaProtectionFiles(project)) files[`${base}${f.suffix}.gbr`] = f.content
  // Non-plated holes go in their own file, as fabs expect; only boards that have some get one.
  if (npthHoles(project).length) files[`${base}-NPTH.drl`] = excellonDrill(project, { plated: false })
  return files
}

/** The assembly drawing for the fabrication files, by reference (`assemblyPdf.ts`, fetched with the PDF writer only now). */
export async function fabricationAssembly(project: Project, face: PdfFaceLoader): Promise<{ name: string; bytes: Uint8Array }> {
  const { assemblyPdf } = await import("./assemblyPdf")
  return { name: assemblyFileName(project), bytes: (await assemblyPdf(project, { face })).bytes }
}

/** The fabrication files as one zip, with the assembly drawing when it is given (`fabricationAssembly`). */
export async function buildFabricationZip(
  project: Project,
  o: { assembly?: { name: string; bytes: Uint8Array } | null; bom?: string } = {},
): Promise<Blob> {
  await ensureTextFont(project)
  const zip = new JSZip()
  const assembly = o.assembly ?? null
  for (const [name, content] of Object.entries(buildFabricationFiles(project, assembly ? [assembly.name] : [], { ...(o.bom !== undefined ? { bom: o.bom } : {}) }))) zip.file(name, content)
  if (assembly) zip.file(assembly.name, assembly.bytes)
  return zip.generateAsync({ type: "blob", compression: "DEFLATE" })
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadText(text: string, filename: string, mime = "text/plain") {
  downloadBlob(new Blob([text], { type: mime }), filename)
}

/** The project as a file of its own, the one Export JSON makes: it opens as a new project from the projects page. */
export function downloadProjectFile(project: Project) {
  downloadText(serializeProject(project, { pretty: true }), projectFileName(project, "json"), "application/json")
}
