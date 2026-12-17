import { findPart } from "../model/library"
import { onBoard } from "../model/partFlags"
import type { ComponentInstance, PartDef, Project } from "../model/types"

// Topic guides: what one kind of circuit or board needs beyond the general design guide (`designGuide.ts`), read only when the
// design has one. Sakura reads them with its `read_guide` tool and an assistant over MCP with the MCP server's own,
// so there is one text of each. The general guide lists them in a line each; `layout_pcb`, `create_part` and `add_component`
// name the ones a board's parts call for (`topicHint`), so a topic is read when it matters and costs nothing on a board without it.
//
// They hold what was in the general guide for one kind of board until December 2026 (an ESP32's strapping and flash pins, a
// buck's loop, a Li-ion cell's dropout, a dev board's sockets, a module's antenna, a relay's contacts), which a whole-board
// benchmark had put there: every request read all of it, whatever it was building.

export const TOPIC_NAMES = ["power", "batteries", "microcontrollers", "rf", "mains-and-relays", "motors-and-high-current", "usb", "carrier-boards"] as const
export type TopicName = (typeof TOPIC_NAMES)[number]

export interface TopicGuide {
  /** What it covers, a few words, for the tool's description and the general guide's list. */
  summary: string
  /** Markdown, starting with its heading. */
  text: string
}

export const TOPICS: Record<TopicName, TopicGuide> = {
  power: {
    summary: "regulators and converters: LDOs, bucks, boosts and buck-boosts, their parts, values and layout",
    text: `# Power: regulators and converters

## Choosing
- An LDO drops (VIN - VOUT) x I as heat: about 0.3 W is the most a SOT-23 takes and about 1 W a SOT-223 on a copper area. Past that, or from much higher voltage, use a buck.
- A regulator stays in regulation at its lowest input: VIN(min) above VOUT plus its dropout at full current. Below that it needs a buck-boost.
- Size it for the peak current, not the average: radios (an ESP32's Wi-Fi peaks near 500 mA), motors at start, LEDs all on.

## Parts and values
- Every value from the datasheet's application section (read_datasheet section application), cited: input and output capacitors (some LDOs need a ceramic or a minimum ESR to be stable), the feedback divider by the datasheet's formula, soft-start, enable.
- The inductor: the value the datasheet gives, a shielded power inductor rated above the peak switch current (the output current plus half the ripple, or the switch current limit) with low resistance, in the size the datasheet suggests. Never a generic chip inductor.
- Ceramic capacitors X5R or X7R, rated 1.5 to 2 times the rail (a ceramic loses much of its capacitance near its rated voltage), with bulk capacitance at the input.

## Layout
- layout_pcb places a converter's parts by pin name (SW or LX, L1 and L2, BST, FB, VIN, VOUT): read the gaps it reports and fix any with place_parts near.
- The loop that switches fastest is the smallest: input capacitors across VIN and GND at the pins; the inductor at SW, its far end pointing away (a buck-boost's inductor between L1 and L2, at both pins); the bootstrap capacitor between BST and SW; output capacitors at the inductor's far end (buck) or at VOUT (boost, buck-boost).
- The switch node is short and no wider than it needs: it radiates. The feedback divider sits at FB, away from SW and the inductor, its top taken from the output at the output capacitor.
- GND and PGND go to the ground pour by the shortest path. An exposed pad that carries heat wants thermal vias in it, which needs via-in-pad allowed in the rules: that is the user's call, so say so rather than allowing it.
- VIN, SW, VOUT and GND at the width their current needs (set_net_width).`,
  },
  batteries: {
    summary: "battery-powered boards: Li-ion and LiPo cells, chargers, protection, coin cells",
    text: `# Batteries

- A Li-ion or LiPo cell runs from 4.2 V full to about 3.0 V empty. A 3.3 V LDO drops out below about 3.4 V, so take a buck-boost for the rail, or say that the bottom of the cell goes unused.
- A linear charger (TP4056, MCP73831): the charge current is set by its PROG resistor by the datasheet's formula; it heats by (VIN - VBAT) x I; from USB keep to 500 mA unless the source can give more. Wire its status outputs (open drain) to LEDs as the datasheet draws them, and its temperature pin to a thermistor or as the datasheet says when there is none.
- A bare cell needs protection against over-charge, over-discharge and over-current: a protector (DW01A) with its dual MOSFET (FS8205A) in the negative path, as its reference circuit draws it, its test pin as the datasheet says. Most bare 18650s have none; a pouch LiPo usually has its own. Ask, or say what you assumed.
- A fuse or polyfuse holds above the charge current and the load, and the reply's numbers agree with the parts.
- Reverse polarity: a P-MOSFET or a keyed connector on the cell. JST PH leads are wired both ways round by different sellers: say to check.
- Charging while the board runs: a power path (load sharing) or say that the load is on the cell while it charges.
- Measuring the cell: a divider of high values with a capacitor at the ADC pin, or switched so it doesn't drain the cell.
- Coin cells (CR2032) give little current: a bulk capacitor for a radio's bursts, and no LEDs left on.
- Layout: charge and load currents short and wide, the protection MOSFETs near the cell connector, the charger's exposed pad on a copper area.`,
  },
  microcontrollers: {
    summary: "microcontroller and module boards (ESP32, STM32, RP2040, AVR): boot and strapping pins, reset, programming, crystals",
    text: `# Microcontrollers

## Pins
- Name a module's or MCU's pins as get_design lists them (U1.IO19, U1.PA5, U1.GPIO4): a bare number is a pad, and on an ESP32 module pad 19 is CMD, a flash pin.
- Never wire flash pins: on ESP32 modules CMD, CLK, SD0 to SD3, SHD, SWP (GPIO6 to 11). The ESP32's GPIO34 to 39 are inputs only, with no pull-ups.
- Strapping pins (ESP32: GPIO0, 2, 5, 12, 15; ESP32-C3: GPIO2, 8, 9; ESP32-S3: GPIO0, 3, 45, 46; an STM32's BOOT0; an RP2040's BOOTSEL on the flash chip select) get nothing that holds them away from their boot level at reset (an LED, a pull, a load), and are pulled to it where the datasheet asks (ESP32-C3: GPIO2 and GPIO8 up, GPIO9 up with the boot button to ground). Read the datasheet's strapping table.
- Most 3.3 V MCUs are not 5 V tolerant: a 5 V signal into one goes through a divider or a level shifter.

## Reset, boot and programming
- Reset or enable: an ESP32's EN a 10 k pull-up and 1 uF to ground, with a reset button to ground; an STM32's NRST 100 nF; an AVR's RESET a 10 k pull-up.
- Programming: the ESP32-C3 and S3 have USB on the chip (C3: GPIO19 D+, GPIO18 D-); a classic ESP32 needs a USB-UART bridge and the two-transistor auto-reset on DTR and RTS; an STM32 a SWD header (3V3, SWDIO, SWCLK, NRST, GND); an AVR the standard 2x3 ISP header.
- A UART header names its pins from the board's side (TX out, RX in).

## Supply and clocks
- 100 nF at each supply pin plus bulk on the rail; an analog supply (AVCC, VDDA) through the filter the datasheet draws. A Wi-Fi module gets 10 to 22 uF at its supply pin and a regulator good for 500 mA or more.
- A crystal sits at its pins with short traces, its load capacitors each about 2 x (CL - 3 to 5 pF), CL from the crystal's datasheet.
- I2C: one pair of pull-ups per bus (2.2 k to 10 k), no two devices on one address.`,
  },
  rf: {
    summary: "radios and antennas: Wi-Fi, Bluetooth, LoRa and GNSS modules, chip antennas, u.FL",
    text: `# RF: radios and antennas

- A module with its own antenna (an ESP32 module, nRF, LoRa, GNSS) sits at a board edge with its antenna end at the edge, best at a corner or with the antenna past the edge. Under the antenna and several mm beside it there is no copper on any layer, no traces, vias or pour, and nothing metal or tall: the module's datasheet draws the area (Espressif: the antenna past the edge, or 15 mm clear of copper around it). Mark it with set_pour keepout (tracks, vias, pour) on both layers before pouring.
- Keep switching regulators, their inductors, crystals and fast digital lines away from the antenna and the RF feed.
- A chip antenna or a u.FL connector is fed by a 50 ohm line from the RF pin: short, over unbroken ground, as a coplanar waveguide with ground beside it and stitching vias along it (place_vias fence; its width from the fab's impedance calculator: a plain 50 ohm microstrip on a 1.6 mm two-layer board is about 3 mm wide), with a pi-match footprint (three 0402 pads, a 0 ohm in series and the shunts left empty) between pin and antenna.
- The module's ground pads go to a solid pour with many stitching vias.
- The radio's supply: 10 to 22 uF and 100 nF at the module's supply pin; transmit bursts draw several hundred mA.
- A certified module keeps its certification only with its antenna as certified: say so when the board changes it.`,
  },
  "mains-and-relays": {
    summary: "relays, mains and other high voltage: isolation, clearances, fuses, contact ratings",
    text: `# Mains and relays

- Ask whether the loads are mains or low voltage. A relay rated 250 VAC may switch mains unless the user says otherwise: lay it out for mains.
- The contact side is a side of its own: each relay's terminals on a board edge beside it, the coil drivers and logic inputs on another edge, and no coil, logic or 5 V trace across the contact side.
- Clearances: the contact nets in a net class of their own (set_net_class) with a clearance of 3 mm at least, and 6 mm from low-voltage copper where the board allows it (reinforced insulation at 230 VAC wants about 6 mm of creepage). Traces and the ground pour keep a class's clearance. Where the relay's own contact pins (COM, NO, NC) sit closer than that, set_clearance_rule between those contact nets alone, never between a contact net and the coil or anything low voltage. A slot between contact and coil pins (set_board add_cutouts) lengthens creepage.
- Call the board fit for mains only when every contact net keeps 6 mm from low-voltage copper (the coil, the driver, the logic, the ground pour): get_design copper and run_checks tell you. Otherwise say it is for low-voltage loads and what stands in the way.
- Rate the board for what its traces and terminals carry, not the relay's 10 A: widths from the current table, 5.08 mm terminals for mains, and say in the reply what the board is good for.
- The coil: a transistor that saturates (forced beta 10 to 20 at the coil current plus any LED), or a logic-level MOSFET or a driver array, with a flyback diode across the coil at the relay. An optocoupler and a separate coil supply when the user wants the logic isolated.
- Say in the reply what isolation the board has, and that a fuse rated for the load, a snubber or varistor for inductive loads, and a check against their safety standard are the user's to decide for mains.`,
  },
  "motors-and-high-current": {
    summary: "motor drivers, solenoids, LED strips and other loads of an amp or more",
    text: `# Motors and high current

- Choose the driver for the stall current and the supply's highest voltage with margin, not the running current.
- A bulk capacitor at the driver's supply pin (an electrolytic rated 1.5 times the supply or more, the datasheet's value) plus 100 nF ceramic at the pin.
- A load switched by one transistor (a motor, solenoid, relay coil, LED strip) has a flyback diode across it, unless a driver has its own. A MOSFET is driven at a gate voltage its datasheet rates RDS(on) at (logic level from 3.3 V), with a gate resistor of 10 to 100 ohm and a pull-down of 10 k to 100 k.
- A current-sense resistor is rated for I^2 x R with margin, its sense traces taken from its pads (Kelvin), not from the power path.
- The power loop (supply, driver, outputs, its ground) short and wide at the current table's widths; its ground joins the logic's at one place near the driver or supply, not through the logic area.
- An exposed pad that carries heat sits on a copper area with vias; vias in the pad need via-in-pad allowed, which is the user's call.
- The supply input: reverse polarity protection (a P-MOSFET) and a TVS for spikes from the load; connectors rated for the current.
- Keep motor traces and the driver away from sensors, crystals and antennas.`,
  },
  usb: {
    summary: "USB connectors and power: USB-C sink resistors, ESD, data lines, VBUS",
    text: `# USB

- USB-C as a 5 V sink: a 5.1 k resistor from CC1 to GND and another from CC2, never one shared. Join both D+ contacts (A6, B6) and both D- (A7, B7); leave SBU open; the shell to GND (directly, or through 1 M with 4.7 nF, and say which).
- A sink with only its 5.1 k resistors can count on 500 mA (USB 2.0). More needs the source's current read from CC, or the user's word.
- ESD protection (a TVS array such as USBLC6-2) on D+, D- and VBUS at the connector, before anything else: traces go connector, ESD chip, then the chip.
- VBUS: a polyfuse above the load, and no more than 10 uF on VBUS where it enters.
- D+ and D- run as a pair: side by side, equal in length within a few mm, short, no stubs, over unbroken ground, about 90 ohm differential; series resistors only where the chip's datasheet asks for them. Name them as a pair (USB_DP and USB_DM, or D+ and D-): the board finds the pair by its names. Give it a net class with diff_pair_width and diff_pair_gap (set_net_class); Checks then hold the two to that gap. route_pcb routes each of the two on its own at diff_pair_width, not side by side: where they must stay together, draw_trace them as two traces at the gap.
- The connector flush with the board edge, mouth out, with its shell tabs soldered.
- A board with its own supply senses VBUS through a divider and never drives it.`,
  },
  "carrier-boards": {
    summary: "boards a dev board or module plugs into (ESP32 DevKit, Arduino Nano, Raspberry Pi Pico, Pi HATs, shields)",
    text: `# Carrier boards

- Which variant, its pin order and its row spacing come from the maker's page or drawing (web_search, read_web_page), not from memory, and the reply says which variant and where the pinout came from. Row spacings differ between variants and clones (ESP32 DevKits are 22.86 or 25.4 mm across, an Arduino Nano 15.24 mm, a Raspberry Pi Pico 17.78 mm). A Raspberry Pi HAT is 65 x 56.5 mm with its 2x20 header and M2.5 holes where the HAT drawing puts them; an Arduino shield keeps the Uno's header positions, with the 0.16 inch step between D7 and D8.
- One socket part per row, as long as the row (Socket 1x15), each socket pin's net named for the dev board's pin (3V3, GND, GPIO23), never by position.
- On the board the sockets sit where the rows land with the dev board face up: as far apart as its rows, each socket's pin 1 under its row's first pin, the row on its left on the left.
- Nothing tall (an electrolytic, a connector) or meant to be seen or pressed (an LED, a button) between the sockets, under the plugged-in board. A Wi-Fi dev board's antenna end hangs over the edge or over a pour-free area (read_guide rf).
- Break the pins out where they're useful: headers with GND and supply rows for peripherals, the pin names beside them on the silkscreen (pcb_text), and mounting holes.
- Power: say whether the dev board is powered from its own USB or from the carrier through its VIN or 5V pin, and never from both without a diode.`,
  },
}

/** "power (regulators and converters: ...); batteries (...)": the topics in a line, for a description or the general guide. */
export const topicList = (): string => TOPIC_NAMES.map((t) => `${t} (${TOPICS[t].summary})`).join("; ")

/** A topic by the name given, forgiving case, spaces and underscores. */
export function topicByName(name: unknown): TopicName | null {
  const asked = typeof name === "string" ? name.trim().toLowerCase().replace(/[\s_]+/g, "-") : ""
  return (TOPIC_NAMES as readonly string[]).includes(asked) ? (asked as TopicName) : null
}

// What calls for each topic, read from a part: its name, description and pins, and the instance's part number and value.
const WORDS: [TopicName, RegExp][] = [
  ["batteries", /\b(li-?ion|li-?po|lipo|18650|batter(y|ies)|cell holder|cr2032|charger|charge controller|fuel gauge)\b|\b(dw01|tp4056|mcp7383|bq2\d)/i],
  ["power", /\b(regulator|ldo|buck|boost|dc-?dc|step-?(down|up)|pmic)\b|\b(ams1117|ap2112|lm2596|mp1584|tps6\d|tps5\d|xl\d{4})/i],
  ["microcontrollers", /\b(microcontroller|mcu)s?\b|\b(esp32|esp8266|stm32|rp2040|rp2350|atmega|attiny|nrf5\d|samd\d|pic1\d|ch32v|gd32)/i],
  ["rf", /\b(wi-?fi|wireless|bluetooth|ble|lora|gnss|gps|zigbee|antenna|u\.?fl|ipex|rf module|wroom|wrover)\b|\b(sx12\d\d|nrf24|esp32-c\d-mini|esp32-s\d-mini)/i],
  ["mains-and-relays", /\b(relays?|triac|optotriac|mains|ac-?dc|230 ?v|250 ?vac)\b|\b(relay_|moc30\d\d|hlk-pm)/i],
  ["motors-and-high-current", /\b(motors?|h-?bridge|solenoid|stepper|gate driver|mosfet driver)\b|\b(drv8\d|l298|l293|tb6612|a4988|tmc2\d)/i],
  ["usb", /\b(usb|type-?c)\b|\busb_/i],
  ["carrier-boards", /\b(devkit\w*|dev board|development board|arduino|nano|pico|xiao|d1 mini|feather|raspberry pi)\b/i],
]

function partText(c: ComponentInstance, part: PartDef): string {
  // Not its search keywords: an ATmega328P's include "arduino", and it is no carrier board.
  return [c.partId, part.name, part.description ?? "", c.props.mpn ?? "", c.props.value ?? ""].join(" ")
}

/** The topics one part calls for. */
export function topicsOfPart(c: ComponentInstance, part = findPart(c.partId)): TopicName[] {
  return part ? topicsOfDef(part, partText(c, part)) : []
}

/** The topics a part's definition calls for (a part `create_part` just made), from `text` or its own name and description. */
export function topicsOfDef(part: Pick<PartDef, "name" | "description" | "pins">, text = `${part.name} ${part.description ?? ""}`): TopicName[] {
  const out = WORDS.filter(([, re]) => re.test(text)).map(([t]) => t)
  // A converter by its pins, whatever its description says.
  if (!out.includes("power") && part.pins.some((p) => /^(sw|lx|l[12])$/i.test(p.name.trim())) && part.pins.some((p) => /^v?fb$/i.test(p.name.trim()))) out.push("power")
  return out
}

/** Each topic the design's parts call for, with the designators that call for it, in `TOPIC_NAMES` order. */
export function topicsOf(project: Project, ids?: ReadonlySet<string>): { topic: TopicName; refs: string[] }[] {
  const refs = new Map<TopicName, string[]>()
  const sockets: string[] = []
  for (const c of project.components) {
    if (ids && !ids.has(c.id)) continue
    if (!onBoard(c) || c.ref.startsWith("#")) continue
    const part = findPart(c.partId)
    if (!part) continue
    for (const t of topicsOfPart(c, part)) refs.set(t, [...(refs.get(t) ?? []), c.ref])
    const row = /^header_1x(\d+)_f$/.exec(c.partId)
    if (row && Number(row[1]) >= 8) sockets.push(c.ref)
  }
  if (sockets.length >= 2 && !refs.has("carrier-boards")) refs.set("carrier-boards", sockets)
  return TOPIC_NAMES.filter((t) => refs.has(t)).map((topic) => ({ topic, refs: refs.get(topic)! }))
}

/**
 * The line a tool adds when the design has parts a topic covers: "Topic guides for these parts: read_guide power (U2), usb (J1)."
 * `when` says what for ("before laying it out"). Empty when there are none.
 */
export function topicHint(found: { topic: TopicName; refs: string[] }[], when: string): string {
  if (!found.length) return ""
  const list = found.map((f) => `${f.topic} (${f.refs.slice(0, 4).join(", ")}${f.refs.length > 4 ? "..." : ""})`).join(", ")
  return ` Topic guides for these parts, ${when}, if not read yet in this chat: read_guide ${list}.`
}
