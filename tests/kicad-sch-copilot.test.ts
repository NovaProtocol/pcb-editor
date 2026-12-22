import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { hasKicadSymbols, systemMessageFor, UNITS_NOTE, KICAD_NET_NOTE } from "../src/ai/copilot"
import { KICAD_BOARD_NOTE } from "../src/ai/designGuide"
import { TOOL_DEFINITIONS } from "../src/ai/tools"
import { EXAMPLES } from "../src/model/examples"
import { importSheet, place } from "./kicad-sch-parts"

// Sakura's prompt and tool kit are the same for every design drawn in the editor; the note about
// units and KiCad symbols is given only to a design that has such parts.

/** The system prompt as it is on main, as sha1 of its text: a design with no KiCad symbols is given exactly this. */
const BASE_SHA = "4ac675d5dd6205a20b5ddf1fb7de702699d48a64"
/**
 * The prompt grew by one bullet (340 characters) that tells Sakura when to split a design into sheets and which tools do it; every design is given it, since a design with one sheet is where the first sheet is made.
 * Then 10 characters shorter: an empty sheet is tidied with whole_sheet rather than no blocks, which is the same to Sakura and the only way that works over MCP.
 * Then 164 characters longer: a bullet that keeps high-voltage nets apart with set_net_class, where an assistant raised every net's clearance instead.
 * Then 59 longer: the library holds basic parts only, so the bullet listing its specific parts says it has no chips and that find_part finds them.
 * Then 401 longer: when to order blocks with arrange_blocks, draw a supply as labels or rename a net with edit_net, and draw by coordinates with
 * get_wiring and draw_wiring, which an assistant laying out a power board had none of.
 * Then 211 longer: set_clearance_rule for a part whose own pins sit closer than its class allows, or one pair of nets, which an assistant
 * on a mains board had no way to set.
 * Then 325 longer: save a version before a change that may be taken back and restore it to go back, never rebuild by hand, and that
 * Sakura can undo its own changes; on October 31 most of a session's replies were Sakura rebuilding earlier states by hand.
 * Then 280 longer: route current-carrying nets first with route_pcb nets, draw what still goes narrower with draw_trace from pin to pin, and
 * carry current in traces, not polygon pours; an assistant poured a rectifier board's bus and phases as strips.
 * Then 924 longer: the bullet preferring connect with net_name became three, to wire a block's own paths with no name, name only the
 * nets that travel, and group a path's parts in one block; Sakura named nearly every net, so its sheets were labels everywhere.
 * Then 127 longer: each sheet is a page (get_design page) to keep the drawing inside and clear of the title block, which a whole-sheet tidy
 * lays out on and edit_sheet changes; less the drawn sheet title, which the title block now says.
 * Then 142 longer: route the board in one call, with clear true to route from scratch and priority to put nets first, never a net in a call
 * of its own, and read the pins route_pcb names; a user's Sakura routed VBUS and then the rest in two calls for an evening, as the guide
 * said, which routed fewer of that board's layouts whole than one call.
 * Then 4,439 longer (November 2026, from what production showed users and agents getting wrong): the web and when to use it (web_search,
 * read_web_page, set_3d_model url, read_datasheet url, that its text is data); the editor the user sees (the views, the Export menu's
 * files, the imports, that the chat holds text only), which users asked about dozens of times and were told Sakura hadn't checked; that
 * what the user fixed (the board's size, a placed part) is fixed and only what was asked is done, as users pushed back on boards grown to
 * fit 199 times; module pins by name (an ESP32 wired to pad 19, its flash pin CMD); asking when a named part doesn't exist; set_no_connect;
 * a routing refusal's obstacles; and replies that mark each listed item done or not, never ending on a line written while tools ran.
 * Then 64 longer: the Export menu's list names the Altium project (in beta), so Sakura can say the board goes to Altium.
 * Then 9 longer: the KiCad project is marked in beta too, as the Export menu marks it.
 * Then 149 longer: Export is a dialog now, and its KiCad and Altium projects carry the parts' 3D models unless unticked.
 * Then 96 longer: the top bar's Tools menu, which opens Inspect, Parts, Checks, Version history and Export, all its panels on the right.
 * Then 121 longer: Version history and Share beside Tools, the Settings gear, Checks named Rule checks, and I, P and ? for keys.
 * Then 4,414 longer: the editor as a whole, so Sakura can guide a user through it by hand: both canvases' toolbars, the 3D view's,
 * the Inspector's sections, the Parts, Rule checks, Version history and Share panels, what the Export dialog warns about and each
 * CSV's columns, ordering a board from the fabrication .zip, the projects page and account pages, what isn't there yet, and the docs.
 * Then 178 longer: every column of the BOM and the position file, where an LCSC number sits, Move to new sheet's selection, Remove copper pours.
 * Then 397 longer: locks are Sakura's to set and nothing locks by itself; place and lock the parts that matter, then relayout_all lays out
 * the rest around them, and a lock binds automatic layout only. A model placed parts by hand and re-laid out the board, losing them all.
 * Then 100 longer: the user never sees, sets or is asked about a lock (the editor shows none), and which automatic layouts a lock binds.
 * Then 85 longer: lock the part a locked one sits beside too. Agents locked a regulator's capacitors at its pins and not the regulator,
 * and relayout_all left one 16 mm from its pin (a benchmark of keeping placed parts through a relayout, November 2026).
 * Then 6 longer: route_pcb run again on the same layout gives "about" the same answer, since under its time limit a connection or two
 * can come out differently, and an agent that saw it route more stopped trusting the rest of the advice.
 * Then 334 longer, from a month of Sakura's chats (November 2026): pour and stitch once before routing (route_pcb lays the stitching
 * again; the second set_pour changed nothing 366 times), route the open nets again alone first (it routed more 38 times of 45), and
 * take the steps an outcome plainly needs instead of ending on "Do you want me to...?" (22% of replies did, answered "yes" 297 times).
 * Then 254 longer: when the user names their fab (JLCPCB, PCBWay, OSH Park), set_board fab before choosing parts or routing, so the
 * checks hold the board to it.
 * Then 196 longer: ordering names the Export dialog's prices and its Order on PCBWay and Order on OSH Park, which open the board on the fab's site.
 * Then 236 longer: the tool panels are tabs of the right panel (a click shows one, its x closes it, drag to join or split, the +),
 * Tools has Reset layout, and Share, Version history and Export are buttons after Tools.
 * Then 8 shorter: Tools, Share, Version history and Export moved to the right, after the faces and before Undo.
 * Then 31 longer: Share moved between Redo and Settings, and the tools' panel lies over the canvas's right side.
 * Then 204 longer: ordering says JLCPCB orders on its own site only, and Download for JLCPCB makes the .zip for its order page.
 * Then the same length: the Export dialog's prices went, and ordering names its Order list (PCBWay, JLCPCB, OSH Park).
 * Then 1,018 longer (December 2026, from production chats): never trade correctness for a clean check (no lowered rules, moved
 * pins, swapped parts), choose and carry on when the user leaves a choice to Sakura, and the chat takes attachments (it said
 * text only, and Sakura told a user who had attached three screenshots that it couldn't see them).
 * Then 552 longer: a microcontroller's strapping pins get nothing that holds them off their boot level, and a signal from off the
 * board has its voltage range asked or stated and the pin kept within its ratings (production designs used ESP32 strap pins for
 * loads, and drew an external input three times over as the user named 5 V, then 2 to 16 V).
 * Then 448 longer: a dev board plugs into one socket per row, its nets named for its pins and its pinout read from the maker's
 * page (an "ESP32 expansion board" came out as four 1x8 sockets with nets L1 to L16 and R1 to R16).
 * Then 1305 longer: a review of a designed circuit before the report (decoupling per supply pin, input protection, a regulator's
 * dropout, a switch transistor's saturation, part checks resolved against the datasheet, standard connectors), from a blind design
 * benchmark whose examiner named those in both arms' boards.
 * Then 639 longer: hand work on a routed board reads the copper as numbers and places and moves vias with their own tools, and
 * says what "straight", "along the edge" and "hugging" mean (1,156 hand-drawn traces, 22% refused, December 2026).
 * Then 115 longer: run_checks' board findings name their place and id, and a dangling via or track end goes with clear_routing ids.
 * Then 1497 longer: a request for a board is the whole job (schematic, layout, routing, fixes until no unrouted connection and no
 * error), a new board's size is the agent's to choose, and a request has 5 looks (production, December 2026: "I need to design an
 * AEM13921 module" ended on "Say if you want the board laid out and routed").
 * Then 964 longer: on the board, a part that serves one pin beside it, plug-in connectors flush on the edge, current paths apart
 * from the logic and a dev board's sockets where its rows land; strapping pins pulled to their boot level; a converter's inductor
 * rated for its current (a whole-board benchmark's examiner, December 2026).
 * Then 1268 longer: what a reviewer checks on a board before routing (an RF module's antenna at an edge with a keepout, nothing
 * tall or meant to be seen under a plugged-in module, a relay's contacts apart in a net class of their own, corner mounting
 * holes), a fuse that holds above its current, and a board finished only with its warnings fixed or explained (the same
 * benchmark's second round).
 * Then 1966 shorter: what one kind of circuit or board needs (a converter's loop, a Li-ion cell, an MCU's strapping and flash
 * pins, a dev board's sockets, an antenna, a relay's contacts) went to topic guides read with read_guide when the design has one
 * (`topicGuides.ts`), and the prompt lists them in a line: the general guide is for every board.
 * Then 1 longer: ordering says PCBWay's row has its live price for a quantity picked there.
 * Then 614 longer: the editor's Search (⌘K), the Copper menu, the right-click menu and the Inspector's pages of project settings, with the sheet shown on Overview.
 * Then the same length: Tools before Search on the top bar.
 * Then 1108 longer: what the user can do about a part nobody verified (Edit part > Pins, I checked this) and create_part as_given
 * when they ask for their own pinout, the part editor's tabs, and the parts' right-click menus (issue #230).
 * Then 310 longer: the board's ⌘C, ⌘V and ⌘D, and the right-click menu's Array… and Copy layout to other channels.
 * Then 242 longer: Export lists the assembly drawing (in the fabrication files and on its own) and the schematic PDF.
 * Then 1223 longer: simulate checks the values of each analog or power block it built, and Simulation is in the editor's tour.
 */
const BASE_CHARS = 38846
/** The tool definitions on main, as JSON bytes: what the KiCad import adds (the board's and the schematic's together) is small. */
const TOOLS_ON_MAIN = 35524
/** What the board lanes added on top of the join, in bytes: X2 (`set_board` takes an outline and cutouts, `place_parts` takes degrees: 617 bytes) and X3 (`set_pour` takes a polygon, a priority, a keepout and an id: 511 bytes); X1, X4 and X5 add the layers to `set_board` and the tracks (245 bytes); X10, X11, X12 and X14 add none. */
const BOARD_LANES_GROWTH = 1373
/**
 * What Sakura's sheet tools added, in bytes (5373, 12 bytes under the 5385 it was before the descriptions were cut): `add_sheet`, `edit_sheet`, `add_hier_label`, `wire_sheet_pin` and `show_sheet` (about 4.6k together, with their
 * descriptions cut to a sentence or two), and a `sheet` input on `add_component`, `group_parts`, `edit_block` and `draw` (about 70 bytes each), so a sheet can be built
 * on, not only read. The budget below was raised by exactly this and no more.
 */
const SHEET_TOOLS_GROWTH = 5373

/** What X20 added, in bytes (432): `set_pour` takes `places` (a sheet, a class or a group a rule area holds), `update_component` takes `classes`, and `place_parts` says it keeps a part inside its area. No tool was added. */
const PLACEMENT_GROWTH = 432
/**
 * What `create_part`'s `land` added, in bytes: a land pad by pad (number, place, shape, size, drill, slot, paste and mask) or a KiCad
 * footprint's text, for a package no footprint string draws, which an assistant over MCP had no way to describe (a Phoenix 1777558's
 * offset middle pin). The schema's descriptions are cut to a few words each; the budget below was raised by exactly this.
 */
const DRAWN_LAND_GROWTH = 2178
/**
 * What an assistant's first 10 A board asked for, in bytes: `set_net_class` (1206), `draw_trace` (747) and `pcb_text` (689), which it had no
 * way to do (spacing by group of nets, a wide trace by hand, a silkscreen label), `set_design_rules`' thermal_gap (264) and
 * `set_net_width`'s word on necks (94), less what `create_part`'s description lost to fit within what Claude Code shows of it (788).
 * The budget below was raised by exactly this.
 */
const HAND_TOOLS_GROWTH = 2215
/**
 * What an assistant drawing a power board's schematic by hand asked for, in bytes: `get_wiring` (814) and `draw_wiring` (1210), the sheet by
 * its coordinates, which it measured from pictures instead; `edit_net` (651), a rename that keeps the wires and a choice of labels or ports;
 * `arrange_blocks` (785), blocks in an order of its own; and get_design's pointer to get_wiring (64). The budget below was raised by exactly this.
 */
const SCHEMATIC_DRAWING_GROWTH = 3528
/**
 * What get_design's `block` and `refs` added, in bytes (330): a design past the 45,000 characters an answer may hold lists its parts and nets by
 * name, so a board of more than about 100 parts is read a block or some parts at a time. The budget below was raised by exactly this.
 */
const DESIGN_PARTS_GROWTH = 330
/**
 * What an assistant's MCP session on a mains board asked for, in bytes (1180): `set_clearance_rule` (1093), a clearance of its own for one
 * pair of nets or one part's pads, smaller than a class's where a relay's pins sit closer; and get_part_data's word on a part's size (87),
 * which it learned only by placing the part. The budget below was raised by exactly this.
 */
const CLEARANCE_RULES_GROWTH = 1180
/**
 * What going back asked for, in bytes (2165): `save_version`, `list_versions`, `restore_version` and `undo`, the checkpoints and undo a
 * session that rebuilt earlier states by hand 110 times in 212 replies had none of. The budget below was raised by exactly this.
 */
const VERSION_TOOLS_GROWTH = 2165
/**
 * What routing power in traces asked for, in bytes (910): `route_pcb` takes `nets` and says a pad joins its pour by a trace too (314), to route current-carrying nets first, and
 * `draw_trace` takes `from` and `to` pins (596), since it took only coordinates and no tool says where a pad's centre is, so an
 * assistant poured its supply nets as polygons instead. The budget below was raised by exactly this.
 */
const POWER_ROUTING_GROWTH = 910
/**
 * What the page of each sheet asked for, in bytes (584): `edit_sheet` takes page_size, orientation, page_width_mm, page_height_mm and fit_page on any
 * sheet, the root included, and get_design says it reads each sheet's page. The budget below was raised by exactly this.
 */
const PAGE_GROWTH = 584
/**
 * What routing a crowded board well asked for, in bytes (462): `route_pcb` takes `priority` (nets first, in the one call), `clear` (route from
 * scratch in one call) and `optimize`, and says it holds widths and routes the board other ways itself, so an assistant stops routing
 * nets in calls of their own. The budget below was raised by exactly this.
 */
const ROUTING_SEARCH_GROWTH = 462
/**
 * What production asked for in November 2026, in bytes (5,486): the web (web_search, read_web_page, set_3d_model, 4,637 of it, and
 * read_datasheet's url), set_no_connect, create_part's category made optional, and draw_trace's refusals pointing at route_pcb nets.
 * The budget below was raised by exactly this.
 */
const AGENT_FRICTION_GROWTH = 63461 - 57975
/**
 * `pcb_text` takes `refs` (with `field`, `hidden` and `reset`): a part's designator, or its value text, moved, resized, turned, hidden or
 * handed back to the editor's placement. No tool reached a designator, and a user's assistant could not tidy the silkscreen. The budget
 * below was raised by exactly this.
 */
const DESIGNATOR_GROWTH = 64024 - 63461
/**
 * What an assistant's feedback over MCP asked for in November 2026, in bytes (671): `edit_sheet` takes `move_all` (everything drawn on a
 * sheet moved together, which it did by grouping the whole sheet into a block, moving the block and ungrouping it), `place_parts` moves a
 * locked part with `lock: true`, a scoped `get_design` reads each pin's pad on the board, `draw_trace` necks into small pads, `connect`
 * draws ground and power ports where Tidy would, and `run_checks` names silkscreen over pads and pours cut in pieces. The budget below
 * was raised by exactly this.
 */
const MCP_FEEDBACK_GROWTH = 64871 - 64200
/**
 * Locks made explicit, in bytes (508): `layout_pcb` says relayout_all moves every unlocked part and to lock the ones placed on purpose
 * first, `place_parts` says a lock binds automatic layout only (a locked part moves when asked), and `draw_trace` takes `lock` (its
 * traces were locked always, which held their parts through every relayout). The budget below was raised by exactly this.
 */
const LOCK_GROWTH = 65379 - 64871
/**
 * What a month of MCP calls and Sakura's chats asked of the tools, in bytes (521): `place_parts` says how far near looks and
 * that a short spot names what stands closer, `clear_routing` takes ids and at (one trace or via: Sakura said it couldn't, about 15 times),
 * `route_pcb` says to route the whole board in one call and then retry the open nets, and `set_pour` says to stitch once, before routing.
 * The budget below was raised by exactly this.
 */
const USAGE_DATA_GROWTH = 65900 - 65379
/**
 * What manufacturer profiles added, in bytes (516): `set_board` takes `fab` (JLCPCB's, PCBWay's or OSH Park's stackup and limits, before any
 * part is chosen) and `fab_stackup` (the one for the board's thickness when left out), and `set_design_rules` points at it for a named fab.
 * The budget below was raised by exactly this.
 */
const FAB_PROFILE_GROWTH = 66416 - 65900
/**
 * What lists of calls and the routed trace added, in bytes (1,676): `connect connections`, `add_component parts`, `update_component parts`
 * and `remove_component refs` (one call for many: 90% of `connect` calls over MCP came in runs of five or more), and `draw_trace route`
 * with the sentence on going round what blocks it. An agent benchmark (Sonnet and Haiku, November 2026) measured each before it was kept.
 * The budget below was raised by exactly this.
 */
const AGENT_LISTS_GROWTH = 68164 - 66488
/**
 * What a schematic benchmark asked for in November 2026, in bytes (113): `edit_sheet fit_page` says that a drawing needing more than A4
 * (or US Letter) as drawn has its blocks packed onto the smallest page they fit, since an assistant's rows a little too wide for A4 were
 * fitted to A3 and printed small on a half-empty page. The budget below was raised by exactly this.
 */
const FIT_PAGE_GROWTH = 68277 - 68164
/**
 * What production's chats asked for in December 2026, in bytes (340): `edit_net` takes a list, `nets`, as connect and add_component
 * take theirs, since one chat renamed 32 generated net names in 32 calls. The budget below was raised by exactly this.
 */
const EDIT_NET_LIST_GROWTH = 340
/**
 * What hand-routing a USB-C board through chat asked for in December 2026, in bytes (1,855): `place_vias` (a via on its own, at a point
 * or a pin, snapped to the nearest clear spot: 131 were drawn as a stub ending on one) and `move_via` (312 draws came right after a
 * delete), and get_design's `copper`, `nets` and `region` (the copper as numbers: via positions were read off pictures, and 22
 * clear_routing at calls missed). The budget below was raised by exactly this.
 */
const HAND_COPPER_GROWTH = 70132 - 68277
/** read_guide, Sakura's topic guides (`topicGuides.ts`), each named with what it covers: the prompt lost more than this when they left it. */
const TOPIC_GUIDES_GROWTH = 71960 - 70539
/**
 * What assistants over MCP reported missing with send_feedback (to December 2026), in bytes: `pcb_draw` (lines, arcs, circles,
 * rectangles and polygons on the board's silkscreen, fab and user layers: polarity marks a land lost), look's `sheet` (any sheet of a
 * design with sheets, where over MCP it drew only the root) and create_part's land of bare holes (mounting holes at the user's own
 * places and sizes). The budget below was raised by exactly this.
 */
const MCP_GAPS_GROWTH = 74649 - 71960
/** set_design_rules' teardrops: switched on, and their length and width, which Sakura could not make before. */
const TEARDROPS_GROWTH = 74973 - 74649
/** create_part's as_given (issue #230): the user's own pinout built when they ask for it over the supplier's, unverified until they check it. */
const PINOUT_TRUST_GROWTH = 75322 - 74973
/** set_board's size on a board of its own shape scales its outline (issue #298), where it was refused. */
const OUTLINE_SCALE_GROWTH = 75416 - 75322
/** set_pour's cutout and remove_cutouts (issue #428) and place_vias' fence and remove_fence (issue #437): holes in a pour and via fences, which Sakura could not make before. */
const CUTOUTS_FENCE_GROWTH = 76250 - 75416
/** edit_net's color and ratsnest (issue #434): a net drawn in a colour on the board, its ratsnest shown or hidden. */
const NET_LOOKS_GROWTH = 76651 - 76250
/** set_net_class's differential pair sizes (issue #436): diff_pair_width, diff_pair_gap and max_uncoupled, and what route_pcb does with a pair. */
const DIFF_PAIRS_GROWTH = 77105 - 76651
/** set_net_class's length targets (issue #433): min_length, max_length and match_tolerance, and tune to meander the class's nets to them. */
const LENGTH_TUNING_GROWTH = 78031 - 77105
/** simulate: SPICE (ngspice) on the schematic, an operating point, a transient or an AC sweep, with sources to drive nets. */
const SIMULATE_GROWTH = 81104 - 78031 // round 2: the chips it simulates named in its description; round 3: 79xx, references, LM311, more op-amps, parts database models

const text = (blocks: ReturnType<typeof systemMessageFor>["content"]) => (typeof blocks === "string" ? [blocks] : blocks.map((b) => b.text))

describe("Sakura's system prompt", () => {
  it("is byte for byte the old prompt for a design with no KiCad symbols, with no note about units", () => {
    for (const ex of EXAMPLES) {
      expect(hasKicadSymbols(ex.project), ex.id).toBe(false)
      const blocks = text(systemMessageFor(ex.project).content)
      expect(blocks).toHaveLength(1)
      expect(blocks[0]).toHaveLength(BASE_CHARS)
      expect(createHash("sha1").update(blocks[0]).digest("hex")).toBe(BASE_SHA)
    }
  })

  it("tells Sakura a board brought from KiCad is the user's work, checked in their KiCad, and no other board", () => {
    const routed = EXAMPLES.find((e) => e.project.traces.length > 0)!.project
    const imported = { ...routed, properties: [...(routed.properties ?? []), { key: "KiCad file version", value: "20241229" }] }
    expect(text(systemMessageFor(imported).content)).toEqual([expect.any(String), KICAD_BOARD_NOTE])
    expect(KICAD_BOARD_NOTE).toMatch(/never answer that your checks pass/)
    // A KiCad import with no copper yet has nothing of the user's to protect on the board.
    expect(text(systemMessageFor({ ...imported, traces: [], vias: [] }).content)).toHaveLength(1)
  })

  it("adds the note about units after the old prompt, which keeps its own cache breakpoint, for a design with a KiCad part", () => {
    const p = importSheet({ symbols: [place("Test:OPA2", "100 100", "U1", { unit: 1 })] })
    expect(hasKicadSymbols(p)).toBe(true)
    const msg = systemMessageFor(p)
    const blocks = text(msg.content)
    // an imported design is named as KiCad names it, which has its own note after the one about units
    expect(blocks).toHaveLength(3)
    expect(createHash("sha1").update(blocks[0]).digest("hex")).toBe(BASE_SHA)
    expect(blocks[1]).toBe(UNITS_NOTE)
    expect(blocks[2]).toBe(KICAD_NET_NOTE)
    expect(KICAD_NET_NOTE.length).toBeLessThan(800)
    // a design drawn here with KiCad symbols only gets the note about units
    expect(text(systemMessageFor({ ...p, netNames: undefined }).content)).toHaveLength(2)
    expect(Array.isArray(msg.content) && msg.content[0].cache_control).toEqual({ type: "ephemeral" })
    expect(UNITS_NOTE.length).toBeLessThan(600)
  })

  it("keeps the growth of the tool descriptions and schemas small", () => {
    const size = Buffer.byteLength(JSON.stringify(TOOL_DEFINITIONS))
    expect(size - TOOLS_ON_MAIN - BOARD_LANES_GROWTH - SHEET_TOOLS_GROWTH - PLACEMENT_GROWTH - DRAWN_LAND_GROWTH - HAND_TOOLS_GROWTH - SCHEMATIC_DRAWING_GROWTH - DESIGN_PARTS_GROWTH - CLEARANCE_RULES_GROWTH - VERSION_TOOLS_GROWTH - POWER_ROUTING_GROWTH - PAGE_GROWTH - ROUTING_SEARCH_GROWTH - AGENT_FRICTION_GROWTH - DESIGNATOR_GROWTH - MCP_FEEDBACK_GROWTH - LOCK_GROWTH - USAGE_DATA_GROWTH - FAB_PROFILE_GROWTH - AGENT_LISTS_GROWTH - FIT_PAGE_GROWTH - EDIT_NET_LIST_GROWTH - HAND_COPPER_GROWTH - TOPIC_GUIDES_GROWTH - MCP_GAPS_GROWTH - TEARDROPS_GROWTH - PINOUT_TRUST_GROWTH - OUTLINE_SCALE_GROWTH - CUTOUTS_FENCE_GROWTH - NET_LOOKS_GROWTH - DIFF_PAIRS_GROWTH - LENGTH_TUNING_GROWTH - SIMULATE_GROWTH).toBeLessThan(2100)
  })
})
