import { afterEach, expect, test, vi } from "vitest"
import { serverPartModels } from "../web/partModels"

const STEP = "ISO-10303-21;\nHEADER;\nENDSEC;\nEND-ISO-10303-21;\n"

afterEach(() => {
  vi.unstubAllGlobals()
})

test("the web KiCad source fetches the server route with encoded segments and returns an ArrayBuffer", async () => {
  const seen: { url: string; signal?: AbortSignal | null }[] = []
  const controller = new AbortController()
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    seen.push({ url: String(url), signal: init?.signal })
    return new Response(STEP, { status: 200, headers: { "content-type": "application/step" } })
  })
  const source = serverPartModels()
  const id = "10.0.7/TerminalBlock_Phoenix.3dshapes/TerminalBlock_Phoenix_MKDS-1,5-2-5.08_1x02_P5.08mm_Horizontal.step"
  const bytes = await source.kicad(id, controller.signal)
  expect(bytes).toBeInstanceOf(ArrayBuffer)
  expect(new TextDecoder().decode(bytes)).toBe(STEP)
  expect(seen).toHaveLength(1)
  expect(seen[0].url).toBe(
    "/api/kicad-models/10.0.7/TerminalBlock_Phoenix.3dshapes/TerminalBlock_Phoenix_MKDS-1%2C5-2-5.08_1x02_P5.08mm_Horizontal.step",
  )
  expect(seen[0].signal).toBe(controller.signal)
})

test("the web KiCad source reports the server's error sentence, and supplier models stay unavailable", async () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "KiCad's 3D library has no such model." }), { status: 404 }))
  const source = serverPartModels()
  await expect(source.kicad("10.0.7/Resistor_SMD.3dshapes/Missing.step")).rejects.toThrow(/has no such model/)
  await expect(source.supplier("part-id", "obj")).rejects.toThrow(/only in Cherry Blossom on the web/)
})
