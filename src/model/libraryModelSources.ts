// Which KiCad footprint's 3D model each built-in part is drawn with, on each of its footprints: the
// same part where KiCad has it by part number (the TL3342, the SRD relay, the Phoenix terminal
// blocks), else the standard package the footprint is (an 0603 resistor, a SOIC-8, a 2.54 mm pin
// header). A part or footprint that is neither, such as a screw terminal of no particular maker or
// a dev board KiCad has no model of, isn't listed and has no model: the 3D view draws its pads.
//
// `tests/library-models.generate.test.ts` reads these from KiCad's libraries and writes where each
// model sits on our footprint to `libraryModels.json`, which is what the editor reads.

import { DIP_SOCKET_NARROW, DIP_SOCKET_WIDE, JST_EXISTING_VERTICAL, JST_SERIES, type JstSeries } from "./connectorSizes"
import { DUAL_HEADER_ROWS, HEADER_COUNTS } from "./headerSizes"

/** The KiCad library release the models are read from: the one the parts index serves. */
export { STOCK_MODEL_RELEASE as KICAD_LIBRARY_RELEASE } from "./kicad/board/stockModels"

export interface LibraryModelSource {
  /** A library part's id, or `*` for any part on the footprint (a package, whatever chip is in it). */
  part: string
  footprint: string
  /** KiCad's footprint, `Library:Name`. */
  kicad: string
  /** KiCad's pad numbers as ours where they differ: our diodes and LEDs are numbered anode first, KiCad's cathode first. */
  pads?: Record<string, string>
  /**
   * `positions` puts KiCad's pads on ours by where they are, not by number, for a land numbered
   * another way whose model is the same either way round (a switch's four legs, a header's pins).
   */
  match?: "positions"
  /** Pads left out of the comparison on both sides: an exposed pad drawn as a grid of pads, a module's test points. */
  ignore?: string[]
  /** How far a pad may land from ours (mm), where our land's pads are further out than KiCad's. */
  tolerance?: number
}

const CATHODE_FIRST = { "1": "2", "2": "1" }

const CHIPS: [string, string][] = [
  ["0402", "1005"],
  ["0603", "1608"],
  ["0805", "2012"],
  ["1206", "3216"],
]

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const nn = (n: number) => String(n).padStart(2, "0")

/** KiCad's footprint and stock 3D model for a JST header, vertical or right-angle. */
function jstModelSource(series: JstSeries, n: number, horizontal: boolean): LibraryModelSource {
  const part = `jst_${series.toLowerCase()}_${n}${horizontal ? "_horizontal" : ""}`
  const side = horizontal ? "Horizontal" : "Vertical"
  const prefix = horizontal ? "S" : "B"
  const pad2 = (v: number) => String(v).padStart(2, "0")
  let kicad: string
  let ignore: string[] | undefined
  switch (series) {
    case "PH":
      kicad = `Connector_JST:JST_PH_${prefix}${n}B-PH-K_1x${nn(n)}_P2.00mm_${side}`
      break
    case "XH":
      kicad = `Connector_JST:JST_XH_${prefix}${n}B-XH-A_1x${nn(n)}_P2.50mm_${side}`
      break
    case "SH":
      kicad = `Connector_JST:JST_SH_${horizontal ? "SM" : "BM"}${pad2(n)}B-SRSS-TB_1x${nn(n)}-1MP_P1.00mm_${side}`
      ignore = ["MP"]
      break
    case "GH":
      kicad = `Connector_JST:JST_GH_${horizontal ? "SM" : "BM"}${pad2(n)}B-GHS-${horizontal ? "TB" : "TBT"}_1x${nn(n)}-1MP_P1.25mm_${side}`
      ignore = ["MP"]
      break
    case "EH":
      kicad = `Connector_JST:JST_EH_${prefix}${n}B-EH${horizontal ? "" : "-A"}_1x${nn(n)}_P2.50mm_${side}`
      break
  }
  return { part, footprint: part, kicad, ...(ignore ? { ignore } : {}) }
}

const JST_EXPANDED_MODEL_SOURCES = (Object.keys(JST_SERIES) as JstSeries[]).flatMap((series) => [
  ...JST_SERIES[series].vertical.map((n) => jstModelSource(series, n, false)).filter((s) => !JST_EXISTING_VERTICAL.has(s.part)),
  ...JST_SERIES[series].horizontal.map((n) => jstModelSource(series, n, true)),
])

export const LIBRARY_MODEL_SOURCES: LibraryModelSource[] = [
  // Passives
  ...CHIPS.map(([size, metric]) => ({ part: "resistor", footprint: size, kicad: `Resistor_SMD:R_${size}_${metric}Metric` })),
  { part: "resistor", footprint: "axial_p10.16mm", kicad: "Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal" },
  ...CHIPS.map(([size, metric]) => ({ part: "capacitor", footprint: size, kicad: `Capacitor_SMD:C_${size}_${metric}Metric` })),
  { part: "capacitor_polarized", footprint: "electrolytic_d5mm_p2mm", kicad: "Capacitor_THT:CP_Radial_D5.0mm_P2.00mm" },
  { part: "capacitor_polarized", footprint: "electrolytic_d6.3mm_p2.5mm", kicad: "Capacitor_THT:CP_Radial_D6.3mm_P2.50mm" },
  { part: "capacitor_polarized", footprint: "electrolytic", kicad: "Capacitor_THT:CP_Radial_D10.0mm_P7.50mm" },
  { part: "capacitor_polarized", footprint: "cap_elec_8x10.5", kicad: "Capacitor_SMD:CP_Elec_8x10.5" },
  { part: "capacitor_tantalum", footprint: "tantalum_3528", kicad: "Capacitor_Tantalum_SMD:CP_EIA-3528-21_Kemet-B" },
  ...CHIPS.filter(([size]) => size !== "0402").map(([size, metric]) => ({ part: "inductor", footprint: size, kicad: `Inductor_SMD:L_${size}_${metric}Metric` })),
  { part: "crystal", footprint: "hc49", kicad: "Crystal:Crystal_HC49-4H_Vertical" },

  // Diodes
  ...["diode", "schottky", "zener"].map((part) => ({ part, footprint: "sod123", kicad: "Diode_SMD:D_SOD-123", pads: CATHODE_FIRST })),
  ...["diode", "schottky"].flatMap((part) => [
    { part, footprint: "sma", kicad: "Diode_SMD:D_SMA", pads: CATHODE_FIRST },
    { part, footprint: "diode_sma", kicad: "Diode_SMD:D_SMA", pads: CATHODE_FIRST },
    { part, footprint: "diode_smb", kicad: "Diode_SMD:D_SMB", pads: CATHODE_FIRST },
    { part, footprint: "diode_smc", kicad: "Diode_SMD:D_SMC", pads: CATHODE_FIRST },
  ]),
  { part: "diode", footprint: "axial_p7.62mm", kicad: "Diode_THT:D_DO-35_SOD27_P7.62mm_Horizontal", pads: CATHODE_FIRST },
  ...CHIPS.filter(([size]) => size !== "0402").map(([size, metric]) => ({ part: "led", footprint: size, kicad: `LED_SMD:LED_${size}_${metric}Metric`, pads: CATHODE_FIRST })),

  // Electromechanical
  { part: "battery", footprint: "jst2_ph", kicad: "Connector_JST:JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical" },
  { part: "pushbutton", footprint: "pushbutton", kicad: "Button_Switch_THT:SW_PUSH_6mm", match: "positions" },
  { part: "pushbutton_smd", footprint: "tl3342", kicad: "Button_Switch_SMD:SW_SPST_TL3342", match: "positions" },
  { part: "relay_srd05", footprint: "relay_srd", kicad: "Relay_THT:Relay_SPDT_SANYOU_SRD_Series_Form_C", match: "positions" },
  { part: "buzzer", footprint: "buzzer_12mm", kicad: "Buzzer_Beeper:Buzzer_12x9.5RM7.6" },

  // Connectors
  ...HEADER_COUNTS.flatMap((n) => [
    { part: `header_1x${n}`, footprint: `pinrow${n}`, kicad: `Connector_PinHeader_2.54mm:PinHeader_1x${nn(n)}_P2.54mm_Vertical` },
    { part: `header_1x${n}`, footprint: `pin_header_1x${n}`, kicad: `Connector_PinHeader_2.54mm:PinHeader_1x${nn(n)}_P2.54mm_Vertical` },
    { part: `header_1x${n}_f`, footprint: `pinrow${n}_female`, kicad: `Connector_PinSocket_2.54mm:PinSocket_1x${nn(n)}_P2.54mm_Vertical` },
  ]),
  ...DUAL_HEADER_ROWS.map((n) => ({ part: `header_2x${n}`, footprint: `pinrow${2 * n}_rows2`, kicad: `Connector_PinHeader_2.54mm:PinHeader_2x${nn(n)}_P2.54mm_Vertical`, match: "positions" as const })),
  ...DUAL_HEADER_ROWS.map((n) => ({
    part: `header_2x${n}_f`,
    footprint: `pinrow${2 * n}_rows2_female`,
    kicad: `Connector_PinSocket_2.54mm:PinSocket_2x${nn(n)}_P2.54mm_Vertical`,
    match: "positions" as const,
  })),
  ...[8, 14, 16, 28].map((n) => ({ part: `socket_dip${n}`, footprint: `dip${n}`, kicad: `Package_DIP:DIP-${n}_W7.62mm_Socket` })),
  ...DIP_SOCKET_NARROW.filter((n) => ![8, 14, 16, 28].includes(n)).map((n) => ({
    part: `socket_dip${n}`,
    footprint: `dip${n}`,
    kicad: `Package_DIP:DIP-${n}_W7.62mm_Socket`,
  })),
  ...DIP_SOCKET_WIDE.map((n) => ({
    part: `socket_dip${n}_w15.24mm`,
    footprint: `dip${n}_w15.24mm`,
    kicad: `Package_DIP:DIP-${n}_W15.24mm_Socket`,
  })),
  ...range(2, 4).map((n) => ({ part: `phoenix_mkds_${n}`, footprint: `terminal_block_5.08mm_${n}`, kicad: `TerminalBlock_Phoenix:TerminalBlock_Phoenix_MKDS-1,5-${n}-5.08_1x${nn(n)}_P5.08mm_Horizontal` })),
  // Generic screw terminals: our 5.0 mm block is the Phoenix PT 1,5/n-5,0-H land (same body, entry
  // lines and screw); the pin-row lands put the Phoenix MKDS 1,5 5.00/5.08 mm terminals on their pads.
  ...range(2, 3).map((n) => ({ part: `screw_terminal_${n}`, footprint: `terminal_block_5mm_${n}`, kicad: `TerminalBlock_Phoenix:TerminalBlock_Phoenix_PT-1,5-${n}-5.0-H_1x${nn(n)}_P5.00mm_Horizontal` })),
  ...range(2, 3).map((n) => ({ part: `screw_terminal_${n}`, footprint: `pinrow${n}_p5mm_id1.3mm_od2.6mm`, kicad: `TerminalBlock_Phoenix:TerminalBlock_Phoenix_MKDS-1,5-${n}_1x${nn(n)}_P5.00mm_Horizontal` })),
  ...range(2, 3).map((n) => ({ part: `screw_terminal_${n}`, footprint: `pinrow${n}_p5.08mm`, kicad: `TerminalBlock_Phoenix:TerminalBlock_Phoenix_MKDS-1,5-${n}-5.08_1x${nn(n)}_P5.08mm_Horizontal` })),
  ...range(2, 3).map((n) => ({ part: `phoenix_pt_${n}`, footprint: `terminal_block_3.5mm_${n}`, kicad: `TerminalBlock_Phoenix:TerminalBlock_Phoenix_PT-1,5-${n}-3.5-H_1x${nn(n)}_P3.50mm_Horizontal` })),
  ...range(2, 4).map((n) => ({ part: `phoenix_mc_${n}`, footprint: `phoenix_mc_3.81mm_${n}`, kicad: `Connector_Phoenix_MC:PhoenixContact_MC_1,5_${n}-G-3.81_1x${nn(n)}_P3.81mm_Horizontal` })),
  ...range(2, 3).map((n) => ({ part: `phoenix_mstba_${n}`, footprint: `phoenix_mstba_5.08mm_${n}`, kicad: `Connector_Phoenix_MSTB:PhoenixContact_MSTBA_2,5_${n}-G-5,08_1x${nn(n)}_P5.08mm_Horizontal` })),
  ...range(2, 4).map((n) => ({ part: `jst_ph_${n}`, footprint: `jst_ph_${n}`, kicad: `Connector_JST:JST_PH_B${n}B-PH-K_1x${nn(n)}_P2.00mm_Vertical` })),
  ...range(2, 4).map((n) => ({ part: `jst_xh_${n}`, footprint: `jst_xh_${n}`, kicad: `Connector_JST:JST_XH_B${n}B-XH-A_1x${nn(n)}_P2.50mm_Vertical` })),
  ...JST_EXPANDED_MODEL_SOURCES,
  { part: "qwiic", footprint: "qwiic_jst_sh_4", kicad: "Connector_JST:JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal" },
  { part: "usb_c", footprint: "usb_c_16p", kicad: "Connector_USB:USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal" },
  // Our microSD numbers the card-detect switch's pins the other way round.
  { part: "microsd", footprint: "microsd_dm3at", kicad: "Connector_Card:microSD_HC_Hirose_DM3AT-SF-PEJM5", pads: { "9": "10", "10": "9" } },
  { part: "barrel_jack", footprint: "barrel_jack_pj002a", kicad: "Connector_BarrelJack:BarrelJack_Horizontal" },

  // Packages, whatever part is in them
  ...["npn", "pnp", "nmos", "pmos", "*"].map((part) => ({ part, footprint: "sot23", kicad: "Package_TO_SOT_SMD:SOT-23" })),
  { part: "*", footprint: "sot23_5", kicad: "Package_TO_SOT_SMD:SOT-23-5" },
  { part: "*", footprint: "sot223", kicad: "Package_TO_SOT_SMD:SOT-223-3_TabPin2" },
  { part: "*", footprint: "soic8", kicad: "Package_SO:SOIC-8_3.9x4.9mm_P1.27mm" },
  { part: "*", footprint: "soic14", kicad: "Package_SO:SOIC-14_3.9x8.7mm_P1.27mm" },
  { part: "*", footprint: "soic16", kicad: "Package_SO:SOIC-16_3.9x9.9mm_P1.27mm" },
  { part: "*", footprint: "ssop24_p0.65mm_pw0.4mm_pl1.5mm_w7.05mm", kicad: "Package_SO:SSOP-24_5.3x8.2mm_P0.65mm" },
  // The footprinter's TQFP-32 rows are 1.3 mm further out than a 7x7 mm TQFP-32's (an ATmega328P-AU's
  // leads end 4.5 mm from its centre, its pads start at 4.7): drawn all the same, so the 3D view shows it.
  { part: "*", footprint: "tqfp32_p0.8mm", kicad: "Package_QFP:TQFP-32_7x7mm_P0.8mm", tolerance: 1.3 },
  ...[4, 8, 14, 16, 28].map((n) => ({ part: "*", footprint: `dip${n}`, kicad: `Package_DIP:DIP-${n}_W7.62mm` })),
  { part: "*", footprint: "to220_3", kicad: "Package_TO_SOT_THT:TO-220-3_Vertical" },
  { part: "*", footprint: "to220_3_vertical", kicad: "Package_TO_SOT_THT:TO-220-3_Vertical" },
  { part: "*", footprint: "ws2812b", kicad: "LED_SMD:LED_WS2812B_PLCC4_5.0x5.0mm_P3.2mm" },
  { part: "*", footprint: "esp32_wroom_32e", kicad: "RF_Module:ESP32-WROOM-32E", ignore: ["39"] },
  { part: "*", footprint: "esp32_s3_wroom_1", kicad: "RF_Module:ESP32-S3-WROOM-1", ignore: ["41", "42", "43", "44", "45", "46", "47", "48", "49"] },
  { part: "*", footprint: "rpi_pico", kicad: "Module:RaspberryPi_Pico_SMD", ignore: ["D1", "D2", "D3", "TP1", "TP2", "TP3", "TP4", "TP5", "TP6"] },

  // ---------- Generic IC: package catalog footprints, whatever chip is in them ----------
  // Pads match our numbered 1..N lands; QFN/DFN exposed pads are ignored in the check because
  // our standard lands leave them off (they are still allowed as a pin on a part).
  { part: "*", footprint: "dip6", kicad: "Package_DIP:DIP-6_W7.62mm" },
  { part: "*", footprint: "dip18", kicad: "Package_DIP:DIP-18_W7.62mm" },
  { part: "*", footprint: "dip20", kicad: "Package_DIP:DIP-20_W7.62mm" },
  { part: "*", footprint: "dip24", kicad: "Package_DIP:DIP-24_W7.62mm" },
  { part: "*", footprint: "dip24_w15.24mm", kicad: "Package_DIP:DIP-24_W15.24mm" },
  { part: "*", footprint: "dip28_w15.24mm", kicad: "Package_DIP:DIP-28_W15.24mm" },
  { part: "*", footprint: "dip32_w15.24mm", kicad: "Package_DIP:DIP-32_W15.24mm" },
  { part: "*", footprint: "dip40_w15.24mm", kicad: "Package_DIP:DIP-40_W15.24mm" },
  { part: "*", footprint: "soic18_w10.3mm", kicad: "Package_SO:SOIC-18W_7.5x11.6mm_P1.27mm" },
  { part: "*", footprint: "soic20_w10.3mm", kicad: "Package_SO:SOIC-20W_7.5x12.8mm_P1.27mm" },
  { part: "*", footprint: "soic24_w10.3mm", kicad: "Package_SO:SOIC-24W_7.5x15.4mm_P1.27mm" },
  { part: "*", footprint: "soic28_w10.3mm", kicad: "Package_SO:SOIC-28W_7.5x17.9mm_P1.27mm" },
  { part: "*", footprint: "ssop8_p1.27mm_w5.15mm", kicad: "Package_SO:SSOP-8_3.9x5.05mm_P1.27mm" },
  { part: "*", footprint: "ssop14_p0.65mm_pw0.4mm_pl1.5mm_w7.05mm", kicad: "Package_SO:SSOP-14_5.3x6.2mm_P0.65mm" },
  { part: "*", footprint: "ssop16_p0.65mm_pw0.4mm_pl1.5mm_w7.05mm", kicad: "Package_SO:SSOP-16_5.3x6.2mm_P0.65mm" },
  { part: "*", footprint: "ssop20_p0.65mm_pw0.4mm_pl1.5mm_w7.05mm", kicad: "Package_SO:SSOP-20_5.3x7.2mm_P0.65mm" },
  { part: "*", footprint: "ssop28_p0.65mm_pw0.4mm_pl1.5mm_w7.05mm", kicad: "Package_SO:SSOP-28_5.3x10.2mm_P0.65mm" },
  { part: "*", footprint: "tssop8_p0.65mm_w4.4mm", kicad: "Package_SO:TSSOP-8_4.4x3mm_P0.65mm" },
  { part: "*", footprint: "tssop14_p0.65mm_w4.4mm", kicad: "Package_SO:TSSOP-14_4.4x5mm_P0.65mm" },
  { part: "*", footprint: "tssop16_p0.65mm_w4.4mm", kicad: "Package_SO:TSSOP-16_4.4x5mm_P0.65mm" },
  { part: "*", footprint: "tssop20_p0.65mm_w4.4mm", kicad: "Package_SO:TSSOP-20_4.4x6.5mm_P0.65mm" },
  { part: "*", footprint: "tssop24_p0.65mm_w4.4mm", kicad: "Package_SO:TSSOP-24_4.4x7.8mm_P0.65mm" },
  { part: "*", footprint: "tssop28_p0.65mm_w4.4mm", kicad: "Package_SO:TSSOP-28_4.4x9.7mm_P0.65mm" },
  { part: "*", footprint: "qfn16", kicad: "Package_DFN_QFN:QFN-16-1EP_3x3mm_P0.5mm_EP1.7x1.7mm", ignore: ["17"] },
  { part: "*", footprint: "qfn20", kicad: "Package_DFN_QFN:QFN-20-1EP_4x4mm_P0.5mm_EP2.5x2.5mm", ignore: ["21"] },
  { part: "*", footprint: "qfn24", kicad: "Package_DFN_QFN:QFN-24-1EP_4x4mm_P0.5mm_EP2.6x2.6mm", ignore: ["25"] },
  { part: "*", footprint: "qfn28", kicad: "Package_DFN_QFN:QFN-28-1EP_5x5mm_P0.5mm_EP3.35x3.35mm", ignore: ["29"] },
  { part: "*", footprint: "qfn32", kicad: "Package_DFN_QFN:QFN-32-1EP_5x5mm_P0.5mm_EP3.3x3.3mm", ignore: ["33"] },
  { part: "*", footprint: "qfn36", kicad: "Package_DFN_QFN:QFN-36-1EP_6x6mm_P0.5mm_EP3.7x3.7mm", ignore: ["37"] },
  { part: "*", footprint: "qfn40", kicad: "Package_DFN_QFN:QFN-40-1EP_6x6mm_P0.5mm_EP4.6x4.6mm", ignore: ["41"] },
  { part: "*", footprint: "qfn44", kicad: "Package_DFN_QFN:QFN-44-1EP_7x7mm_P0.5mm_EP5.15x5.15mm", ignore: ["45"] },
  { part: "*", footprint: "qfn48", kicad: "Package_DFN_QFN:QFN-48-1EP_7x7mm_P0.5mm_EP5.15x5.15mm", ignore: ["49"] },
  { part: "*", footprint: "dfn16_p0.5mm_w4.8mm", kicad: "Package_DFN_QFN:DFN-16-1EP_4x5mm_P0.5mm_EP2.44x4.34mm", ignore: ["17"] },
  { part: "*", footprint: "dfn20_p0.5mm_w5.5mm", kicad: "Package_DFN_QFN:DFN-20-1EP_5x6mm_P0.5mm_EP3.24x4.24mm", ignore: ["21"] },
  { part: "*", footprint: "dfn24_p0.5mm_w4.8mm", kicad: "Package_DFN_QFN:DFN-24-1EP_4x7mm_P0.5mm_EP2.64x6.44mm", ignore: ["25"] },
  { part: "*", footprint: "dfn32_p0.4mm_w4.8mm", kicad: "Package_DFN_QFN:DFN-32-1EP_4x7mm_P0.4mm_EP2.64x6.44mm", ignore: ["33"] },
  { part: "*", footprint: "dfn44_p0.4mm_w5.6mm", kicad: "Package_DFN_QFN:DFN-44-1EP_5x8.9mm_P0.4mm_EP3.7x8.4mm", ignore: ["45"] },
  { part: "*", footprint: "tqfp32_p0.8mm_w7_h7mm", kicad: "Package_QFP:TQFP-32_7x7mm_P0.8mm" },
  { part: "*", footprint: "tqfp44_p0.8mm_w10_h10mm", kicad: "Package_QFP:TQFP-44_10x10mm_P0.8mm" },
  { part: "*", footprint: "tqfp48_p0.5mm_w7_h7mm", kicad: "Package_QFP:TQFP-48_7x7mm_P0.5mm" },
  { part: "*", footprint: "tqfp64_p0.5mm_w10_h10mm", kicad: "Package_QFP:TQFP-64_10x10mm_P0.5mm" },
  { part: "*", footprint: "tqfp100_p0.5mm_w14_h14mm", kicad: "Package_QFP:TQFP-100_14x14mm_P0.5mm" },
  { part: "*", footprint: "sot23_6", kicad: "Package_TO_SOT_SMD:SOT-23-6" },
  { part: "*", footprint: "sot23_8_p0.65mm", kicad: "Package_TO_SOT_SMD:SOT-23-8" },
]
