import { describe, expect, it } from "vitest"
import { runImport, type EngineOptions } from "../src/kicadImport/engine"
import { detectFormat, listedDocuments, pickAltium, pickEagle } from "../src/kicadImport/foreign"
import { ACCEPTED_EXTENSIONS, IMPORT_FORMATS, isEagleXml, type DesignFormat } from "../src/kicadImport/formats"
import { junkReason, kindOf } from "../src/kicadImport/pick"
import type { WorkerEvent } from "../src/kicadImport/protocol"
import { ForeignReadError, type ConvertedDesign, type ForeignConverter, type ForeignInput } from "../src/model/foreign/types"
import { board, footprint, pad } from "./kicad-board-fixtures"
import { entry, input } from "./kicad-import-helpers"

// Telling which tool a user's files are from, picking the design among them, and the path an Altium or EAGLE design takes through the import:
// converted to KiCad files by the tool's converter (stood in for here, so these tests are about the import, not a converter), read by the KiCad
// importer, and reported as the tool's, with nothing of the KiCad files left in the project.

const EAGLE = (version = "9.6.2") => `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE eagle SYSTEM "eagle.dtd">\n<eagle version="${version}"><drawing></drawing></eagle>`
const KICAD_LEGACY = "PCBNEW-BOARD Version 1 date 17/04/2010\n"

const resistorBoard = board({
  nets: ['(net 0 "")', '(net 1 "N1")'],
  body: [footprint({ ref: "R1", at: "10 5", pads: [pad({ at: "-0.8 0", net: '(net 1 "N1")' }), pad({ number: "2", at: "0.8 0" })] })],
})

async function run(files: ReturnType<typeof entry>[], options: EngineOptions = {}, format?: DesignFormat, choice?: string) {
  const events: WorkerEvent[] = []
  await runImport({ type: "start", id: 1, files, ...(format ? { format } : {}), ...(choice ? { choice } : {}) }, (e) => events.push(e), options)
  return events
}

const doneOf = (events: WorkerEvent[]) => {
  const e = events.at(-1)!
  if (e.type !== "done") throw new Error(`ended with ${e.type}`)
  return e.outcome
}

/** A converter that hands back `design` and remembers what it was given. */
function converter(design: Partial<ConvertedDesign>) {
  const given: ForeignInput[] = []
  const convert: ForeignConverter = (inp) => {
    given.push(inp)
    return { board: null, schematics: [], notes: [], generator: null, ...design }
  }
  return { given, load: async () => convert }
}

describe("the import's formats", () => {
  it("offers KiCad, Altium and EAGLE, and one picker for all takes every extension", () => {
    expect(IMPORT_FORMATS.map((f) => f.id)).toEqual(["kicad", "altium", "eagle"])
    for (const f of IMPORT_FORMATS) for (const ext of f.extensions) expect(ACCEPTED_EXTENSIONS).toContain(ext)
    expect(kindOf("Board.PcbDoc")).toBe("altium-board")
    expect(kindOf("a/Main.SCHDOC")).toBe("altium-schematic")
    expect(kindOf("Project.PrjPcb")).toBe("altium-project")
  })

  it("knows EAGLE's XML by its root element, with or without the declaration, a doctype and comments", () => {
    const bytes = (s: string) => new TextEncoder().encode(s)
    expect(isEagleXml(bytes(EAGLE()))).toBe(true)
    expect(isEagleXml(bytes('<eagle version="6.4">'))).toBe(true)
    expect(isEagleXml(bytes('\uFEFF<?xml version="1.0"?>\n<!-- saved by EAGLE -->\n<eagle version="7.7.0">'))).toBe(true)
    expect(isEagleXml(bytes(KICAD_LEGACY))).toBe(false)
    expect(isEagleXml(bytes("EESchema Schematic File Version 4"))).toBe(false)
    expect(isEagleXml(bytes('<?xml version="1.0"?><svg>'))).toBe(false)
  })
})

describe("which tool the files are from", () => {
  it("is KiCad for KiCad's files, Altium for Altium's, and EAGLE for a .brd or .sch of EAGLE's XML", async () => {
    expect((await detectFormat([input("b.kicad_pcb")])).format).toBe("kicad")
    expect((await detectFormat([input("Board.PcbDoc"), input("Main.SchDoc")])).format).toBe("altium")
    expect((await detectFormat([input("b.brd", EAGLE()), input("b.sch", EAGLE())])).format).toBe("eagle")
    expect((await detectFormat([input("old.brd", KICAD_LEGACY)])).format).toBe("kicad")
  })

  it("prefers KiCad, then Altium, then EAGLE when a folder holds several, unless the menu's choice is among them", async () => {
    const both = [input("kicad/b.kicad_pcb"), input("eagle/b.brd", EAGLE())]
    expect((await detectFormat(both)).format).toBe("kicad")
    expect((await detectFormat(both, "eagle")).format).toBe("eagle")
    // A choice the files do not bear out is not followed: a KiCad zip picked from the Altium item still imports as KiCad.
    expect((await detectFormat(both, "altium")).format).toBe("kicad")
  })

  it("says an EAGLE 5 binary file is EAGLE's, and leaves out Altium's History folder", async () => {
    const old = await detectFormat([input("old.brd", "\x10\x00\x00binary")])
    expect(old.format).toBe("eagle")
    expect(old.oldEagle.map((f) => f.path)).toEqual(["old.brd"])
    expect((await detectFormat([input("b.kicad_pcb"), input("History/Board.PcbDoc")])).format).toBe("kicad")
    // Only Altium's documents and zips there are its copies: a KiCad project kept in a folder of that name is read.
    expect(junkReason("History/Board.PcbDoc")).toMatch(/Altium backup/)
    expect(junkReason("Proj/History/Board.PcbDoc~1.zip")).toMatch(/Altium backup/)
    expect(junkReason("history/rev-a/board.kicad_pcb")).toBeNull()
  })
})

describe("picking an Altium design", () => {
  const prj = (docs: string[]) => `[Design]\nVersion=1.0\n${docs.map((d, i) => `[Document${i + 1}]\nDocumentPath=${d}\n`).join("")}`

  it("takes the board, its project file and the schematics the project lists, by Windows paths from the project's folder", async () => {
    const files = [input("p/Proj.PrjPcb", prj(["Board.PcbDoc", "Sheets\\Main.SchDoc", "..\\shared\\Power.SchDoc"])), input("p/Board.PcbDoc"), input("p/Sheets/Main.SchDoc"), input("shared/Power.SchDoc"), input("p/Old.SchDoc"), input("p/readme.txt")]
    const picked = await pickAltium(files, [])
    if (picked.kind !== "ready") throw new Error(picked.kind)
    expect(picked.files.board?.path).toBe("p/Board.PcbDoc")
    expect(picked.files.project?.path).toBe("p/Proj.PrjPcb")
    expect(picked.files.schematics.map((f) => f.path)).toEqual(["p/Sheets/Main.SchDoc", "shared/Power.SchDoc"])
    expect(picked.name).toBe("Proj")
    expect(picked.ignored).toEqual(expect.arrayContaining([{ path: "p/Old.SchDoc", why: "a schematic the project file does not list" }, { path: "p/readme.txt", why: "not an Altium design file" }]))
  })

  it("finds a document the project names by a path on its author's drive, by its name", () => {
    const found = listedDocuments("[Document1]\nDocumentPath=C:\\Users\\ada\\Main.SchDoc\n", "p/Proj.PrjPcb", [input("p/Main.SchDoc"), input("q/Main.SchDoc")])
    expect(found.map((f) => f.path)).toEqual(["p/Main.SchDoc"])
  })

  it("asks which board of several, unless one project file lists only one of them", async () => {
    const boards = [input("a/One.PcbDoc"), input("b/Two.PcbDoc")]
    const asked = await pickAltium(boards, [])
    expect(asked.kind === "choose" && asked.boards.map((b) => b.path)).toEqual(["a/One.PcbDoc", "b/Two.PcbDoc"])
    const settled = await pickAltium([...boards, input("b/P.PrjPcb", prj(["Two.PcbDoc"]))], [])
    expect(settled.kind === "ready" && settled.files.board?.path).toBe("b/Two.PcbDoc")
    const chosen = await pickAltium(boards, [], "a/One.PcbDoc")
    expect(chosen.kind === "ready" && chosen.files.board?.path).toBe("a/One.PcbDoc")
  })

  it("takes a folder's schematics with no board and no project file, and says when there is nothing of Altium's", async () => {
    const sheets = await pickAltium([input("s/A.SchDoc"), input("s/B.SchDoc")], [])
    expect(sheets.kind === "ready" && sheets.files.schematics.map((f) => f.path)).toEqual(["s/A.SchDoc", "s/B.SchDoc"])
    const none = await pickAltium([input("x.txt")], [])
    expect(none.kind === "none" && none.why).toMatch(/no Altium board or schematic/)
  })
})

describe("picking an EAGLE design", () => {
  it("takes the board and the schematic of its name beside it, and sets the rest aside", async () => {
    const files = [input("d/Board.brd", EAGLE()), input("d/board.sch", EAGLE()), input("d/Other.sch", EAGLE()), input("d/notes.txt")]
    const detected = await detectFormat(files)
    const picked = pickEagle(files, detected, [])
    if (picked.kind !== "ready") throw new Error(picked.kind)
    expect(picked.files.board?.path).toBe("d/Board.brd")
    expect(picked.files.schematics.map((f) => f.path)).toEqual(["d/board.sch"])
    expect(picked.ignored).toEqual(expect.arrayContaining([{ path: "d/Other.sch", why: "a schematic of another name than the board's" }, { path: "d/notes.txt", why: "not an EAGLE design file" }]))
  })

  it("asks which board of several, and takes a schematic alone", async () => {
    const two = [input("a.brd", EAGLE()), input("b.brd", EAGLE())]
    const asked = pickEagle(two, await detectFormat(two), [])
    expect(asked.kind).toBe("choose")
    const alone = [input("only.sch", EAGLE())]
    const sch = pickEagle(alone, await detectFormat(alone), [])
    expect(sch.kind === "ready" && sch.files.board).toBeNull()
    expect(sch.kind === "ready" && sch.files.schematics.length).toBe(1)
  })

  it("says how to read an EAGLE 5 file", async () => {
    const files = [input("old.brd", "\x10\x00binary")]
    const picked = pickEagle(files, await detectFormat(files), [])
    expect(picked.kind === "none" && picked.why).toMatch(/EAGLE 5 file.+EAGLE 6 or later/)
  })
})

describe("an Altium or EAGLE design through the import", () => {
  it("is converted, read as KiCad files and reported as the tool's, with nothing of KiCad's kept in the project", async () => {
    const eagle = converter({ board: { path: "Board.kicad_pcb", text: resistorBoard }, generator: "EAGLE 9.6.2", notes: [{ object: "2 texts on layer tDocu", why: "are documentation only, and were left out." }] })
    const events = await run([entry("Board.brd", EAGLE()), entry("Board.sch", EAGLE())], { loadConverter: eagle.load })
    expect(eagle.given[0].board?.path).toBe("Board.brd")
    expect(eagle.given[0].schematics.map((f) => f.path)).toEqual(["Board.sch"])
    expect(events.filter((e) => e.type === "progress").map((e) => e.type === "progress" && e.format)).toContain("eagle")
    // The bar's pace (#265): building is told the size of every file the converter reads, the board and the schematic.
    const size = new TextEncoder().encode(EAGLE()).length * 2
    expect(events.find((e) => e.type === "progress" && e.phase === "building")).toMatchObject({ bytes: size })
    const { summary, project } = doneOf(events)
    expect(summary.status).toBe("imported")
    expect(summary.format).toBe("eagle")
    expect(summary.generator).toBe("EAGLE 9.6.2")
    expect(summary.stamp).toBeNull()
    expect(summary.accounted).toBeNull()
    expect(summary.used).toEqual(["Board.brd", "Board.sch"])
    expect(summary.notBrought[0]).toEqual({ code: "converted", object: "2 texts on layer tDocu", why: "are documentation only, and were left out." })
    // The importer's lines about the KiCad files themselves (where KiCad keeps rules, its stored fills, how it linked footprints) are not the user's to read.
    for (const line of [...summary.notBrought, ...summary.changed, ...summary.notes]) expect(`${line.object} ${line.why}`).not.toMatch(/kicad/i)
    expect(project?.name).toBe("Board")
    expect(project?.kicad).toBeUndefined()
    expect(project?.properties).toEqual([{ key: "Imported from", value: "EAGLE 9.6.2" }])
    expect(project?.components.map((c) => c.ref)).toEqual(["R1"])
  })

  it("brings the board in alone when the converted schematic is refused, and says why", async () => {
    const altium = converter({ board: { path: "B.kicad_pcb", text: resistorBoard }, schematics: [{ path: "B.kicad_sch", text: "(kicad_sch (version 20250114) (generator \"eeschema\") (uuid \"00000000-0000-0000-0000-000000000001\") (paper \"A4\") (no_such_node 1))" }], generator: "Altium Designer" })
    const { summary, project } = doneOf(await run([entry("B.PcbDoc"), entry("B.SchDoc")], { loadConverter: altium.load }))
    expect(summary.status).toBe("imported")
    expect(summary.format).toBe("altium")
    expect(summary.kind ?? "board").toBe("board")
    expect(summary.notRead).toEqual([{ file: "B.SchDoc", why: expect.stringMatching(/^the schematic could not be brought in, so the board came in with a schematic drawn from its connections: /) }])
    expect(project?.components.map((c) => c.ref)).toEqual(["R1"])
  })

  it("says in the converter's words why a file cannot be read", async () => {
    const load = async () => () => {
      throw new ForeignReadError("This .PcbDoc is saved in Altium's ASCII format. Save it as binary in Altium and import it again.")
    }
    const { summary, project } = doneOf(await run([entry("B.PcbDoc")], { loadConverter: load }))
    expect(project).toBeNull()
    expect(summary.format).toBe("altium")
    expect(summary.reason).toBe("unreadable")
    expect(summary.message).toMatch(/ASCII format/)
  })

  it("asks which board when there are several, and imports the one chosen", async () => {
    const eagle = converter({ board: { path: "x.kicad_pcb", text: resistorBoard } })
    const files = [entry("a/One.brd", EAGLE()), entry("b/Two.brd", EAGLE())]
    const asked = (await run(files, { loadConverter: eagle.load })).at(-1)!
    expect(asked.type === "choose" && asked.boards.map((b) => b.path)).toEqual(["a/One.brd", "b/Two.brd"])
    doneOf(await run(files, { loadConverter: eagle.load }, undefined, "b/Two.brd"))
    expect(eagle.given[0].board?.path).toBe("b/Two.brd")
  })

  it("says a footprint the schematic has no symbol for in the user's terms, not the KiCad export's", async () => {
    const empty = '(kicad_sch (version 20250114) (generator "eeschema") (uuid "00000000-0000-0000-0000-000000000001") (paper "A4") (lib_symbols) (sheet_instances (path "/" (page "1"))))'
    const altium = converter({ board: { path: "B.kicad_pcb", text: resistorBoard }, schematics: [{ path: "B.kicad_sch", text: empty }], generator: "Altium Designer" })
    const { summary } = doneOf(await run([entry("B.PcbDoc"), entry("B.SchDoc")], { loadConverter: altium.load }))
    expect(summary.status).toBe("imported")
    const loose = summary.notes.find((l) => l.code === "footprint-without-symbol")
    expect(loose?.why).toBe("No symbol in the schematic claims them. They stay parts with a footprint and no symbol: mounting holes, logos, or parts the schematic no longer has.")
    for (const line of [...summary.notBrought, ...summary.changed, ...summary.notes]) expect(`${line.object} ${line.why}`).not.toMatch(/kicad/i)
  })

  it("says that files a download holds as Git LFS pointers are pointers, with how to get the files", async () => {
    const pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:ff874ed815ac5bb9d63cff1cab0e1d1e0f9d8e4b1c1e6a4d0e6e3f0f3b2a1c0d\nsize 18239488\n"
    const altium = converter({})
    const { summary, project } = doneOf(await run([entry("p/Board.PcbDoc", pointer), entry("p/Board.SchDoc", pointer), entry("p/Board.PrjPcb", "[Design]\n")], { loadConverter: altium.load }))
    expect(altium.given).toEqual([])
    expect(project).toBeNull()
    expect(summary.format).toBe("altium")
    expect(summary.reason).toBe("unreadable")
    expect(summary.message).toMatch(/^Board\.PcbDoc and 1 more file are Git LFS pointers, not the files themselves: .*Clone the repository with Git LFS installed/)
    const kicad = doneOf(await run([entry("b.kicad_pcb", pointer)]))
    expect(kicad.summary.format).toBeUndefined()
    expect(kicad.summary.message).toMatch(/^b\.kicad_pcb is a Git LFS pointer, not the file itself/)
    const alone = doneOf(await run([entry("old/Board.PcbDoc", pointer)]))
    expect(alone.summary.format).toBe("altium")
    expect(alone.summary.message).toMatch(/^Board\.PcbDoc is a Git LFS pointer/)
  })

  it("sets aside another tool's pointers beside a design whose own files are there", async () => {
    const pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:ff874ed815ac5bb9d63cff1cab0e1d1e0f9d8e4b1c1e6a4d0e6e3f0f3b2a1c0d\nsize 18239488\n"
    const { summary, project } = doneOf(await run([entry("b.kicad_pcb", resistorBoard), entry("altium/Board.PcbDoc", pointer), entry("altium/Board.SchDoc", pointer)]))
    expect(summary.status).toBe("imported")
    expect(project).not.toBeNull()
    expect(summary.ignored).toContainEqual({ why: "a Git LFS pointer, not the file itself", count: 2, examples: ["Board.PcbDoc", "Board.SchDoc"] })
  })

  it("leaves KiCad's files to the KiCad import whatever the menu said", async () => {
    const eagle = converter({})
    const events = await run([entry("b.kicad_pcb", resistorBoard)], { loadConverter: eagle.load }, "eagle")
    expect(eagle.given).toEqual([])
    expect(doneOf(events).summary.format).toBeUndefined()
    expect(events.some((e) => e.type === "progress" && e.format === "kicad")).toBe(true)
  })
})
