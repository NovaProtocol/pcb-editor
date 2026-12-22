import { isWorkstation, type ProjectPage, type View } from "../store/uiStore"

/** The pages of the project's settings with their names: Overview is Properties with nothing selected, each other a tab of its own name. */
export const PROJECT_PAGES: { id: ProjectPage; label: string }[] = [
  { id: "overview", label: "Properties" },
  { id: "layers", label: "Layers" },
  { id: "nets", label: "Nets" },
  { id: "rules", label: "Rules" },
  { id: "copper", label: "Copper" },
  { id: "board", label: "Board" },
]

/** The classic layout's pages, in the order of their bar over Inspect with nothing selected, with their names. */
export const CLASSIC_PROJECT_PAGES: { id: ProjectPage; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "board", label: "Board" },
  { id: "layers", label: "Layers" },
  { id: "rules", label: "Rules" },
  { id: "copper", label: "Copper" },
  { id: "nets", label: "Nets" },
]

/** The page a setting is on in the layout shown: the classic layout keeps the differential pairs on its Nets page, not under Rules. */
export const settingPage = (e: SettingEntry): ProjectPage => (e.section === "diff-pairs" && !isWorkstation() ? "nets" : e.page)

/** The titles of the sections a setting can be in, by section id; a group of the design rules is under Design rules. */
export const SECTION_TITLES: Record<string, string> = {
  project: "Project",
  sheet: "Sheet",
  properties: "Properties",
  variants: "Variants",
  fab: "Manufacturer",
  board: "Board",
  "copper-layers": "Copper layers",
  impedance: "Impedance",
  rules: "Design rules",
  "rules-traces": "Design rules › Traces",
  "rules-clearance": "Design rules › Clearance",
  "rules-vias": "Design rules › Vias",
  "rules-mask": "Design rules › Mask and paste",
  "net-classes": "Net classes",
  "clearance-rules": "Clearance rules",
  pours: "Pours and planes",
  "pour-defaults": "Pour defaults",
  teardrops: "Teardrops",
  nets: "Nets",
  "diff-pairs": "Differential pairs",
}

/** A setting of the project, found by its name or a word for it, and where it is: a page and a section of it. */
export interface SettingEntry {
  label: string
  /** Other words for it, as people search: what it is called elsewhere, what it is for. */
  keywords: string[]
  page: ProjectPage
  section: string
  /** Only in this view: the sheet shown is on Overview on the schematic alone. */
  view?: View
}

const entry = (page: ProjectPage, section: string, label: string, keywords = ""): SettingEntry => ({ label, keywords: keywords ? keywords.split(",").map((k) => k.trim()) : [], page, section })
const sheetEntry = (label: string, keywords = ""): SettingEntry => ({ ...entry("overview", "sheet", label, keywords), view: "schematic" })

/** The settings that are in a view: those of every view, and its own. */
export const settingsIn = (view: View, entries: SettingEntry[] = PROJECT_SETTINGS) => entries.filter((e) => !e.view || e.view === view)

/** Every setting of the project's pages, in the order they are on the pages. */
export const PROJECT_SETTINGS: SettingEntry[] = [
  entry("overview", "project", "Project name", "name, title, rename"),
  entry("overview", "project", "Description", "notes, about, summary"),
  entry("overview", "project", "Project statistics", "parts count, nets count, connections routed, vias count, board area, created, modified"),
  sheetEntry("Sheet name", "rename sheet, page name"),
  sheetEntry("Page size", "paper, a4, a3, letter, sheet size, custom size"),
  sheetEntry("Page orientation", "landscape, portrait, turn the page"),
  sheetEntry("Fit page to drawing", "fit to drawing, shrink page, resize page"),
  sheetEntry("Title block", "revision, company, drawn by, title, frame, border"),
  entry("overview", "properties", "Properties", "revision, rev, author, company, licence, license, fabrication notes, metadata"),
  entry("overview", "variants", "Variants", "assembly variant, dnp, do not populate, fitted, bom"),

  entry("board", "fab", "Manufacturer", "fab, fabricator, fab profile, maker, order"),
  entry("board", "fab", "Fab stackup", "manufacturer stackup, fab preset"),
  entry("board", "board", "Board size", "width, height, dimensions"),
  entry("board", "board", "Board outline", "edge cuts, shape, rectangle, cutout"),
  entry("board", "board", "Board thickness", "pcb thickness, 1.6 mm"),
  entry("board", "board", "Corner radius", "rounded corners, fillet"),
  entry("board", "board", "Copper weight", "oz, ounce, copper thickness, high current"),
  entry("board", "board", "Surface finish", "hasl, enig, osp, lead-free, plating"),
  entry("board", "board", "Solder mask colour", "color, mask colour, green, black"),
  entry("board", "board", "Silkscreen colour", "color, silk, legend"),
  entry("board", "board", "Mounting holes", "screw, m2, m2.5, m3, corner holes"),

  entry("layers", "copper-layers", "Layer count", "number of layers, copper layers, 2 layer, 4 layer, 6 layer, multilayer"),
  entry("layers", "copper-layers", "Layer names", "rename layer, layer label"),
  entry("layers", "copper-layers", "Layer type / plane", "signal, power, plane, mixed, jumper"),
  entry("layers", "copper-layers", "Show or hide layers", "visibility, eye"),
  entry("layers", "copper-layers", "Stackup", "layer stack, dielectric, prepreg, core, layer thickness, material"),
  entry("layers", "copper-layers", "Dielectric constant", "εr, er, dk, permittivity, impedance"),
  entry("layers", "copper-layers", "Copper finish", "stackup finish"),
  entry("layers", "copper-layers", "Edge connector", "gold fingers, bevelled, chamfer"),
  entry("layers", "copper-layers", "Plated board edge", "edge plating, castellated"),
  entry("layers", "copper-layers", "Dielectric constraints", "fab constraints, dielectric thickness"),
  entry("layers", "impedance", "Impedance calculator", "controlled impedance, 50 ohm, 90 ohm, 100 ohm, microstrip, stripline, trace width for impedance, diff pair width, usb"),

  entry("rules", "rules", "Fab capability", "class, limits, preset, design rule preset"),
  entry("rules", "rules-traces", "Default trace width", "track width, trace width, new traces"),
  entry("rules", "rules-traces", "Minimum trace width", "min track, narrowest trace"),
  entry("rules", "rules-traces", "Preferred trace widths", "track widths, width list, cycle widths"),
  entry("rules", "rules-traces", "Via sizes offered", "user via sizes, via list"),
  entry("rules", "rules-clearance", "Copper clearance", "spacing, gap, copper to copper, isolation"),
  entry("rules", "rules-clearance", "Copper to board edge", "edge clearance, outline clearance"),
  entry("rules", "rules-clearance", "Hole to hole clearance", "drill spacing, hole spacing"),
  entry("rules", "rules-clearance", "Minimum clearance", "clearance floor"),
  entry("rules", "rules-vias", "Via diameter", "via size, via pad"),
  entry("rules", "rules-vias", "Via drill", "via hole, hole size"),
  entry("rules", "rules-vias", "Minimum drill", "smallest hole, min hole"),
  entry("rules", "rules-vias", "Minimum via drill", "smallest via hole"),
  entry("rules", "rules-vias", "Minimum annular ring", "ring, aring, annulus"),
  entry("rules", "rules-vias", "Minimum via diameter", "smallest via"),
  entry("rules", "rules-vias", "Via in pad", "vippo, filled vias, capped vias"),
  entry("rules", "rules-mask", "Solder mask expansion", "mask margin, mask opening, mask clearance"),
  entry("rules", "rules-mask", "Paste expansion", "stencil, paste margin, solder paste"),
  entry("rules", "rules-mask", "Mask web", "mask sliver, mask bridge, solder dam"),
  entry("rules", "rules-mask", "Paste ratio", "stencil percentage, aperture"),
  entry("rules", "rules-mask", "Tent vias", "tenting, cover vias, untented"),
  entry("rules", "net-classes", "Net classes", "class, power nets, class clearance, class width"),
  entry("rules", "net-classes", "Differential pairs", "diff pair, pair gap, pair width, usb, impedance"),
  entry("rules", "net-classes", "Micro via size", "micro via diameter, micro via drill, hdi, laser via"),
  entry("rules", "clearance-rules", "Clearance rules", "net to net clearance, pair clearance, pad clearance, custom rule"),

  entry("copper", "pours", "Pours and planes", "copper pours, pour, zone, fill, ground pour, gnd, flood, polygon, plane, split plane, stitching"),
  entry("copper", "pours", "Stitching vias", "stitch, via fence, ground stitching, pitch"),
  entry("copper", "pour-defaults", "Pour clearance", "zone clearance, pour gap"),
  entry("copper", "pour-defaults", "Pour minimum width", "neck, sliver, min width"),
  entry("copper", "pour-defaults", "Thermal relief", "thermals, solid, direct connect, spokes"),
  entry("copper", "pour-defaults", "Thermal spokes", "spoke count"),
  entry("copper", "pour-defaults", "Spoke angle", "45, 90, thermal angle"),
  entry("copper", "pour-defaults", "Spoke width", "thermal spoke width"),
  entry("copper", "pour-defaults", "Thermal gap", "relief gap, antipad"),
  entry("copper", "teardrops", "Teardrops", "teardrop, fillet, flare, pad entry, via entry, annular ring, track to pad"),
  entry("copper", "teardrops", "Teardrop size", "teardrop length, teardrop width, curved teardrops, straight teardrops"),

  entry("nets", "nets", "Nets", "net list, highlight net, signals"),
  entry("nets", "nets", "Net trace width", "width of a net, power trace, current"),
  entry("nets", "nets", "Net class of a net", "assign class"),
  entry("nets", "nets", "Net on the schematic", "labels, ports, power port, tidy"),
  entry("rules", "diff-pairs", "Differential pair nets", "diff pair, pair, usb, d+ d-, _p _n, positive, negative, swap"),
]

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter(Boolean)

/** How well one word of a search names a setting: a word that starts a word of its name counts most, one inside a word of its keywords least; 0 is no match. */
function tokenScore(token: string, label: string[], keywords: string[]): number {
  if (label.some((w) => w === token)) return 4
  if (label.some((w) => w.startsWith(token))) return 3
  if (keywords.some((w) => w.startsWith(token))) return 2
  if (label.some((w) => w.includes(token)) || keywords.some((w) => w.includes(token))) return 1
  return 0
}

/**
 * The settings a search names, best first: every word of it must start (or be inside) a word of a setting's name, its keywords or
 * the section it is in. A name that starts with the whole search comes first. Nothing for an empty search.
 */
export function findSettings(query: string, entries: SettingEntry[] = PROJECT_SETTINGS): SettingEntry[] {
  const tokens = words(query)
  if (!tokens.length) return []
  const q = tokens.join(" ")
  const scored: { e: SettingEntry; score: number; i: number }[] = []
  entries.forEach((e, i) => {
    const label = words(e.label)
    const keywords = [...e.keywords.flatMap(words), ...words(SECTION_TITLES[e.section] ?? "")]
    let score = 0
    for (const t of tokens) {
      const s = tokenScore(t, label, keywords)
      if (!s) return
      score += s
    }
    const name = label.join(" ")
    if (name === q) score += 10
    else if (name.startsWith(q)) score += 5
    scored.push({ e, score, i })
  })
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((s) => s.e)
}

/** Where a setting is, as the result list shows it: "Rules › Design rules › Vias". */
export function settingCrumb(e: SettingEntry): string {
  const at = settingPage(e)
  const page = (isWorkstation() ? PROJECT_PAGES : CLASSIC_PROJECT_PAGES).find((p) => p.id === at)?.label ?? at
  return `${page} › ${SECTION_TITLES[e.section] ?? e.section}`
}
