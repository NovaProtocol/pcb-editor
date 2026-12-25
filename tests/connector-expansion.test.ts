import { describe, expect, it } from "vitest"
import { DIP_SOCKET_NARROW, DIP_SOCKET_WIDE, JST_EXISTING_VERTICAL, JST_SERIES, type JstSeries } from "../src/model/connectorSizes"
import { DUAL_HEADER_ROWS, HEADER_COUNTS } from "../src/model/headerSizes"
import { PARTS } from "../src/model/library"
import { CONNECTOR_PARTS, CONNECTOR_SUBFAMILIES, groupConnectorParts } from "../src/model/partsConnectors"
import { libraryModel } from "../src/model/libraryModels"
import { getFootprint } from "../src/model/footprints"
import { searchLibrary } from "../src/model/search"
import type { PartDef } from "../src/model/types"

const byId = new Map(PARTS.map((p) => [p.id, p]))
const part = (id: string): PartDef => {
  const found = byId.get(id)
  expect(found, id).toBeDefined()
  return found!
}
const numberedPads = (footprint: string) =>
  getFootprint(footprint)
    .pads.filter((p) => p.pin)
    .map((p) => p.pin!)
const expectPins = (p: PartDef, n: number) => {
  expect(p.pins.map((pin) => pin.number)).toEqual(Array.from({ length: n }, (_, i) => String(i + 1)))
  expect(p.pins.every((pin) => pin.kind === "passive")).toBe(true)
}
const expectPads = (footprint: string, n: number) => {
  const pads = numberedPads(footprint)
  expect(pads.sort((a, b) => Number(a) - Number(b))).toEqual(Array.from({ length: n }, (_, i) => String(i + 1)))
}

describe("expanded female dual-row sockets", () => {
  it("adds header_2xN_f for every dual-row size with KiCad PinSocket models and matching male land pads", () => {
    for (const n of DUAL_HEADER_ROWS) {
      const id = `header_2x${n}_f`
      const p = part(id)
      expect(p.name).toBe(`Female Header 2x${n}`)
      expect(p.description).toContain("dual-row female header")
      expect(p.keywords).toEqual(expect.arrayContaining(["socket", "female header", "connector"]))
      expect(p.footprints).toEqual([`pinrow${2 * n}_rows2_female`])
      expectPins(p, 2 * n)
      const fp = getFootprint(p.footprints[0])
      expectPads(p.footprints[0], 2 * n)
      const male = getFootprint(`pinrow${2 * n}_rows2`)
      expect(fp.pads.map((pad) => [pad.pin, pad.x, pad.y])).toEqual(male.pads.map((pad) => [pad.pin, pad.x, pad.y]))
      expect(libraryModel(id, p.footprints[0])?.id).toBe(
        `10.0.7/Connector_PinSocket_2.54mm.3dshapes/PinSocket_2x${String(n).padStart(2, "0")}_P2.54mm_Vertical.step`,
      )
    }
    expect(libraryModel("header_2x4_f", "pinrow8_rows2_female")?.id).toBe(
      "10.0.7/Connector_PinSocket_2.54mm.3dshapes/PinSocket_2x04_P2.54mm_Vertical.step",
    )
  })
})

describe("expanded DIP IC sockets", () => {
  it("covers narrow 7.62 mm and wide 15.24 mm sockets with KiCad socket models", () => {
    for (const n of DIP_SOCKET_NARROW) {
      const id = `socket_dip${n}`
      const p = part(id)
      expect(p.footprints).toEqual([`dip${n}`])
      expect(p.keywords).toEqual(expect.arrayContaining(["socket", "ic socket", "ic base", "holder"]))
      expectPins(p, n)
      expectPads(`dip${n}`, n)
      const xs = getFootprint(`dip${n}`).pads.map((pad) => pad.x)
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(7.62)
      expect(libraryModel(id, `dip${n}`)?.id).toBe(`10.0.7/Package_DIP.3dshapes/DIP-${n}_W7.62mm_Socket.step`)
    }
    for (const n of DIP_SOCKET_WIDE) {
      const id = `socket_dip${n}_w15.24mm`
      const p = part(id)
      expect(p.footprints).toEqual([`dip${n}_w15.24mm`])
      expect(p.keywords).toEqual(expect.arrayContaining(["socket", "ic socket", "ic base", "holder"]))
      expectPins(p, n)
      expectPads(`dip${n}_w15.24mm`, n)
      const xs = getFootprint(`dip${n}_w15.24mm`).pads.map((pad) => pad.x)
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(15.24)
      expect(libraryModel(id, `dip${n}_w15.24mm`)?.id).toBe(`10.0.7/Package_DIP.3dshapes/DIP-${n}_W15.24mm_Socket.step`)
    }
    expect(libraryModel("socket_dip4", "dip4")?.id).toBe("10.0.7/Package_DIP.3dshapes/DIP-4_W7.62mm_Socket.step")
    expect(libraryModel("socket_dip24_w15.24mm", "dip24_w15.24mm")?.id).toBe(
      "10.0.7/Package_DIP.3dshapes/DIP-24_W15.24mm_Socket.step",
    )
  })
})

describe("expanded JST connectors", () => {
  const pitchOf: Record<JstSeries, number> = { PH: 2, XH: 2.5, SH: 1, GH: 1.25, EH: 2.5 }
  const modelOf = (series: JstSeries, n: number, horizontal: boolean) => {
    const side = horizontal ? "Horizontal" : "Vertical"
    const pad2 = String(n).padStart(2, "0")
    const nn = String(n).padStart(2, "0")
    switch (series) {
      case "PH":
        return `10.0.7/Connector_JST.3dshapes/JST_PH_${horizontal ? "S" : "B"}${n}B-PH-K_1x${nn}_P2.00mm_${side}.step`
      case "XH":
        return `10.0.7/Connector_JST.3dshapes/JST_XH_${horizontal ? "S" : "B"}${n}B-XH-A_1x${nn}_P2.50mm_${side}.step`
      case "SH":
        return `10.0.7/Connector_JST.3dshapes/JST_SH_${horizontal ? "SM" : "BM"}${pad2}B-SRSS-TB_1x${nn}-1MP_P1.00mm_${side}.step`
      case "GH":
        return `10.0.7/Connector_JST.3dshapes/JST_GH_${horizontal ? "SM" : "BM"}${pad2}B-GHS-${horizontal ? "TB" : "TBT"}_1x${nn}-1MP_P1.25mm_${side}.step`
      case "EH":
        return `10.0.7/Connector_JST.3dshapes/JST_EH_${horizontal ? "S" : "B"}${n}B-EH${horizontal ? "" : "-A"}_1x${nn}_P2.50mm_${side}.step`
    }
  }

  it("adds vertical and right-angle parts for every count with KiCad footprints and stock models", () => {
    for (const series of Object.keys(JST_SERIES) as JstSeries[]) {
      const cfg = JST_SERIES[series]
      for (const horizontal of [false, true]) {
        for (const n of horizontal ? cfg.horizontal : cfg.vertical) {
          const id = `jst_${series.toLowerCase()}_${n}${horizontal ? "_horizontal" : ""}`
          const p = part(id)
          expect(p.name, id).toBe(`JST ${series} ${n}P${horizontal ? " Right-Angle" : ""}`)
          expect(p.description, id).toContain(`${horizontal ? "right-angle" : "vertical"}`)
          expect(p.keywords, id).toEqual(expect.arrayContaining(["jst", series.toLowerCase(), "wire to board", "connector"]))
          expect(p.footprints).toEqual([id])
          expectPins(p, n)
          expectPads(id, n)
          const fp = getFootprint(id)
          const contacts = fp.pads.filter((pad) => pad.pin).sort((a, b) => Number(a.pin) - Number(b.pin))
          for (let i = 1; i < contacts.length; i++) expect(contacts[i].x - contacts[i - 1].x, id).toBeCloseTo(pitchOf[series])
          const mounts = fp.pads.filter((pad) => !pad.pin)
          expect(mounts.length, id).toBe(series === "SH" || series === "GH" ? 2 : 0)
          const model = libraryModel(id, id)
          expect(model, id).not.toBeNull()
          expect(model?.id, id).toBe(modelOf(series, n, horizontal))
          expect(fp.pads.length, id).toBe(n + mounts.length)
        }
      }
    }
    // The original vertical parts stay where they were, and the battery/Qwiic parts remain.
    for (const id of JST_EXISTING_VERTICAL) {
      expect(byId.get(id)?.footprints).toEqual([id])
      expect(libraryModel(id, id)).not.toBeNull()
    }
    expect(byId.get("qwiic")?.footprints).toEqual(["qwiic_jst_sh_4"])
    expect(byId.get("battery")?.footprints).toContain("jst2_ph")
  })

  it("spot-checks the added JST model ids", () => {
    expect(libraryModel("jst_ph_5", "jst_ph_5")?.id).toBe(
      "10.0.7/Connector_JST.3dshapes/JST_PH_B5B-PH-K_1x05_P2.00mm_Vertical.step",
    )
    expect(libraryModel("jst_ph_4_horizontal", "jst_ph_4_horizontal")?.id).toBe(
      "10.0.7/Connector_JST.3dshapes/JST_PH_S4B-PH-K_1x04_P2.00mm_Horizontal.step",
    )
    expect(libraryModel("jst_xh_20", "jst_xh_20")?.id).toBe(
      "10.0.7/Connector_JST.3dshapes/JST_XH_B20B-XH-A_1x20_P2.50mm_Vertical.step",
    )
    expect(libraryModel("jst_sh_4_horizontal", "jst_sh_4_horizontal")?.id).toBe(
      "10.0.7/Connector_JST.3dshapes/JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal.step",
    )
    expect(libraryModel("jst_gh_14_horizontal", "jst_gh_14_horizontal")?.id).toBe(
      "10.0.7/Connector_JST.3dshapes/JST_GH_SM14B-GHS-TB_1x14-1MP_P1.25mm_Horizontal.step",
    )
    expect(libraryModel("jst_eh_15_horizontal", "jst_eh_15_horizontal")?.id).toBe(
      "10.0.7/Connector_JST.3dshapes/JST_EH_S15B-EH_1x15_P2.50mm_Horizontal.step",
    )
  })
})

describe("connector search keywords", () => {
  const hits = (query: string) => searchLibrary(query).map((hit) => hit.part.id)

  it("finds the new sockets and connectors by their everyday names", () => {
    expect(hits("female header")).toEqual(expect.arrayContaining(["header_1x4_f", "header_2x4_f"]))
    expect(hits("socket")).toEqual(expect.arrayContaining(["header_2x4_f", "socket_dip8"]))
    expect(hits("ic socket")).toEqual(expect.arrayContaining(["socket_dip8", "socket_dip24_w15.24mm"]))
    expect(hits("ic base")).toEqual(expect.arrayContaining(["socket_dip8"]))
    expect(hits("holder")).toEqual(expect.arrayContaining(["socket_dip8"]))
    for (const series of ["ph", "xh", "sh", "gh", "eh"]) {
      expect(hits("jst"), "jst").toEqual(expect.arrayContaining([`jst_${series}_4`]))
      expect(hits(series), series).toEqual(expect.arrayContaining([`jst_${series}_4`]))
    }
    for (const [query, id] of [
      ["microsd", "microsd"],
      ["micro usb", "micro_usb"],
      ["usb-c", "usb_c"],
      ["qwiic", "qwiic"],
      ["stemma qt", "qwiic"],
      ["phoenix", "phoenix_mkds_2"],
      ["mkds", "phoenix_mkds_2"],
      ["barrel jack", "barrel_jack"],
      ["screw terminal", "screw_terminal_2"],
      ["female header 1x4", "header_1x4_f"],
    ] as const) {
      expect(hits(query), query).toContain(id)
    }
  })

  it("names female headers as headers and keeps IC sockets distinct", () => {
    for (const n of HEADER_COUNTS) {
      expect(part(`header_1x${n}`).name).toBe(`Pin Header 1x${n}`)
      expect(part(`header_1x${n}_f`).name).toBe(`Female Header 1x${n}`)
    }
    for (const n of DUAL_HEADER_ROWS) {
      expect(part(`header_2x${n}_f`).name).toBe(`Female Header 2x${n}`)
    }
    expect(part("socket_dip8").name).toBe("IC Socket DIP-8")
    expect(part("socket_dip24_w15.24mm").name).toBe("IC Socket DIP-24 Wide")
    expect(hits("female header")).toEqual(expect.arrayContaining(["header_1x4_f", "header_2x4_f"]))
    expect(hits("female header").every((id) => /female_header|female$|_f$/.test(id) || byId.get(id)?.name.startsWith("Female Header"))).toBe(true)
  })

  it("uses one casing and pin format per connector family without changing ids or aliases", () => {
    for (const p of CONNECTOR_PARTS) {
      expect(p.name, p.id).toMatch(/^[A-Z0-9]/)
    }
    for (const p of CONNECTOR_PARTS) {
      if (/^header_1x|^header_2x/.test(p.id)) expect(p.name, p.id).toMatch(/^(Pin Header|Female Header) (1x|2x)\d+$|^ISP Header 2x3$/)
      if (p.id.startsWith("socket_dip")) expect(p.name, p.id).toMatch(/^IC Socket DIP-\d+( Wide)?$/)
      if (p.id.startsWith("jst_")) expect(p.name, p.id).toMatch(/^JST (PH|XH|SH|GH|EH) \d+P( Right-Angle)?$/)
      if (p.id.startsWith("screw_terminal_") || p.id.startsWith("phoenix_")) expect(p.name, p.id).toMatch(/^(Screw Terminal|Phoenix (MKDS|PT|MC|MSTBA)) \d+P$/)
    }
    expect(part("micro_usb").name).toBe("Micro-USB B Receptacle")
    expect(part("microsd").name).toBe("MicroSD Socket")
    expect(part("usb_c").name).toBe("USB-C Receptacle")
    expect(part("barrel_jack").name).toBe("DC Barrel Jack")
    expect(part("qwiic").name).toBe("Qwiic / STEMMA QT (JST SH 4P right-angle, I2C)")
  })

  it("groups every connector into one subfamily and keeps all of them reachable", () => {
    expect(PARTS).toHaveLength(260)
    expect(CONNECTOR_PARTS).toHaveLength(236)
    const groups = groupConnectorParts(CONNECTOR_PARTS)
    expect(groups.map((g) => g.title)).toEqual([...CONNECTOR_SUBFAMILIES])
    expect(groups.reduce((n, g) => n + g.parts.length, 0)).toBe(236)
    expect(new Set(groups.flatMap((g) => g.parts.map((p) => p.id))).size).toBe(236)
    for (const group of groups) expect(group.parts.length, group.title).toBeGreaterThan(0)
  })

  it("explains Qwiic as the right-angle I2C variant with pin 5 mounting tabs", () => {
    const q = part("qwiic")
    const generic = part("jst_sh_4_horizontal")
    expect(q.name).toContain("right-angle")
    expect(q.name).toContain("I2C")
    expect(q.description).toMatch(/same connector as JST SH 4P Right-Angle/i)
    expect(q.description).toMatch(/mounting tabs/i)
    expect(q.description).toMatch(/pin 5, MP/i)
    expect(q.description).toMatch(/plain pins 1\.\.4/)
    expect(q.pins.map((pin) => pin.number)).toEqual(["1", "2", "3", "4", "5"])
    expect(q.pins.find((pin) => pin.number === "5")?.name).toBe("MP")
    expect(generic.name).toBe("JST SH 4P Right-Angle")
    expect(generic.pins.map((pin) => pin.number)).toEqual(["1", "2", "3", "4"])
    expect(q.mpn).toBe(generic.mpn)
    expect(hits("jst sh 4")).toEqual(expect.arrayContaining(["jst_sh_4", "jst_sh_4_horizontal", "qwiic"]))
  })
})
