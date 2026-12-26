import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest"
import { ProjectFolder } from "../desktop/main/projects"
import { AgentBridge } from "../server/src/agentBridge"
import { DigiKeyService, type DigiKeyFetch } from "../server/src/digikey"
import { createMcpServer } from "../server/src/mcp"
import { PartsRepository } from "../server/src/repository"

const PN = "296-34936-1-ND"
const MPN = "ADS1115IDGSR"
const PDF_URL = "https://www.ti.com/lit/ds/symlink/ads1115.pdf"

let pdfBytes: Buffer

beforeAll(async () => {
  const { jsPDF } = await import("jspdf")
  const doc = new jsPDF()
  doc.text("HELLO AGENT DATASHEET", 10, 10)
  pdfBytes = Buffer.from(doc.output("arraybuffer"))
})

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "cb-digikey-agent-"))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const productRaw = () => ({
  Product: {
    ManufacturerProductNumber: MPN,
    Manufacturer: { Name: "Texas Instruments" },
    Description: { ProductDescription: "IC ADC 16BIT SIGMA-DELTA 10VSSOP" },
    ProductStatus: { Status: "Active" },
    ProductUrl: "https://www.digikey.com/en/products/detail/texas-instruments/ADS1115IDGSR/296-34936-1-ND",
    DatasheetUrl: PDF_URL,
    Parameters: [
      { ParameterText: "Package / Case", ValueText: "10-TFSOP, 10-MSOP (0.118\", 3.00mm Width)" },
      { ParameterText: "Supplier Device Package", ValueText: "10-VSSOP" },
      { ParameterText: "Number of Pins", ValueText: "10" },
      { ParameterText: "Size / Dimension", ValueText: "0.193 x 0.193 in (4.90mm x 4.90mm)" },
      { ParameterText: "Mounting Type", ValueText: "Surface Mount" },
    ],
    ProductVariations: [
      {
        DigiKeyProductNumber: PN,
        PackageType: { Name: "Cut Tape" },
        QuantityAvailable: 4821,
        MountingType: "Surface Mount",
        StandardPricing: [
          { BreakQuantity: 1, UnitPrice: 2.31 },
          { BreakQuantity: 10, UnitPrice: 2.05 },
        ],
      },
    ],
  },
})

function makeStub() {
  const calls: { url: string; method: string }[] = []
  let tokens = 0
  const fetchImpl: DigiKeyFetch = async (url, init = {}) => {
    const method = init.method ?? "GET"
    calls.push({ url, method })
    if (url.endsWith("/v1/oauth2/token")) {
      tokens += 1
      return jsonResponse({ access_token: `token-${tokens}`, token_type: "Bearer", expires_in: 3600 })
    }
    if (url.includes("/products/v4/search/keyword")) return jsonResponse({ Products: [productRaw().Product] })
    if (url.includes("/productdetails")) return jsonResponse(productRaw())
    if (url === PDF_URL) return new Response(new Uint8Array(pdfBytes), { status: 200, headers: { "content-type": "application/pdf", etag: '"pdf-a"' } })
    throw new Error(`unexpected URL ${url}`)
  }
  return { fetch: fetchImpl, calls }
}

const seedRepository = async (dataDir: string): Promise<PartsRepository> => {
  const seedDir = path.join(dataDir, "seed")
  await mkdir(seedDir, { recursive: true })
  const spec = {
    id: "agent_repo_part-abc123",
    name: "Agent Repo Part",
    description: "A repository test part",
    category: "ICs",
    refPrefix: "U",
    footprint: "soic8",
    pins: Array.from({ length: 8 }, (_, i) => ({ number: String(i + 1), name: `P${i + 1}`, kind: "passive" })),
    props: { mpn: MPN },
  }
  await writeFile(path.join(seedDir, "parts-repository.json"), JSON.stringify({ version: 1, entries: [{ id: spec.id, spec }] }))
  const repository = new PartsRepository(dataDir, path.join(dataDir, "models"), seedDir)
  await repository.open()
  return repository
}

async function startAgentServer(svc: DigiKeyService, repository: PartsRepository, dataDir: string) {
  const folder = await ProjectFolder.open(path.join(dataDir, "projects"), { indexFile: path.join(dataDir, "projects-index.json") })
  const agents = new AgentBridge(folder, repository, dataDir, svc)
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    if (await agents.handle(req, res, url)) return
    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "Not found." }))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  return {
    base: `http://127.0.0.1:${port}`,
    close: async () => {
      agents.close()
      folder.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

const postJson = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", origin: new URL(url).origin }, body: JSON.stringify(body) })

describe("agent link and legacy MCP DigiKey tools", () => {
  test("read-only agent link lists the three tools, runs them with stub fetch once, and serves direct routes and cached PDF bytes", async () => {
    const dataDir = path.join(root, "agent")
    const repository = await seedRepository(dataDir)
    const stub = makeStub()
    const svc = new DigiKeyService({ dataDir, clientId: "id", clientSecret: "secret", fetch: stub.fetch, log: () => {} })
    const server = await startAgentServer(svc, repository, dataDir)
    try {
      const sessionResponse = await fetch(`${server.base}/api/agent/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: server.base },
        body: JSON.stringify({ project: null, readOnly: true }),
      })
      expect(sessionResponse.status).toBe(200)
      const session = (await sessionResponse.json()) as { token: string; path: string; readOnly: boolean }
      expect(session.readOnly).toBe(true)
      const agentBase = `${server.base}${session.path}`

      const toolsResponse = await fetch(`${agentBase}/tools`)
      expect(toolsResponse.status).toBe(200)
      const toolsBody = (await toolsResponse.json()) as { readOnly: boolean; tools: { name: string; annotations: { readOnlyHint: boolean } }[] }
      expect(toolsBody.readOnly).toBe(true)
      const names = toolsBody.tools.map((t) => t.name)
      for (const name of ["search_digikey_parts", "get_digikey_part", "read_digikey_datasheet"]) {
        expect(names).toContain(name)
        expect(toolsBody.tools.find((t) => t.name === name)?.annotations.readOnlyHint).toBe(true)
      }

      const searchBefore = stub.calls.filter((c) => c.url.includes("/keyword")).length
      const searchResponse = await postJson(`${agentBase}/tools/search_digikey_parts`, { query: "ADS1115" })
      expect(searchResponse.status).toBe(200)
      const searchBody = (await searchResponse.json()) as { result: string; isError?: boolean }
      expect(searchBody.isError).toBeUndefined()
      const search = JSON.parse(searchBody.result) as { cached: boolean; results: { partNumber: string }[] }
      expect(search.results[0].partNumber).toBe(PN)
      expect(search.cached).toBe(false)
      const searchAgain = await postJson(`${agentBase}/tools/search_digikey_parts`, { query: "ads1115" })
      expect((JSON.parse(((await searchAgain.json()) as { result: string }).result) as { cached: boolean }).cached).toBe(true)
      expect(stub.calls.filter((c) => c.url.includes("/keyword")).length).toBe(searchBefore + 1)

      const getResponse = await postJson(`${agentBase}/tools/get_digikey_part`, { partNumber: PN })
      const getBody = (await getResponse.json()) as { result: string; isError?: boolean }
      expect(getBody.isError).toBeUndefined()
      const product = JSON.parse(getBody.result) as {
        partNumber: string
        package: string
        packaging: string | null
        supplierDevicePackage: string
        footprint: string
        dimensions: { lengthMm: number; widthMm: number }
        datasheet: { cachePath: string; storagePath: string; sha256: string; apiUrl: string; agentUrl: string; status: string }
        priceBreaks: unknown[]
      }
      expect(product.partNumber).toBe(PN)
      expect(product.package).toContain("10-TFSOP")
      expect(product.packaging).toBe("Cut Tape")
      expect(product.supplierDevicePackage).toBe("10-VSSOP")
      expect(product.footprint).toBe("10-VSSOP")
      expect(product.dimensions).toMatchObject({ lengthMm: 4.9, widthMm: 4.9 })
      expect(product.datasheet.cachePath).toBe(`digikey/cache.sqlite#datasheets/${product.datasheet.sha256}.pdf`)
      expect(product.datasheet.storagePath).toBe(path.join(dataDir, "digikey", "cache.sqlite"))
      expect(product.datasheet.apiUrl).toBe(`/api/digikey/datasheets/${product.datasheet.sha256}.pdf`)
      expect(product.datasheet.agentUrl).toBe(`${session.path}/digikey/datasheets/${product.datasheet.sha256}.pdf`)
      expect(product.datasheet.status).toBe("cached")
      expect(product.priceBreaks.length).toBe(2)

      const beforeRead = stub.calls.length
      const readResponse = await postJson(`${agentBase}/tools/read_digikey_datasheet`, { partNumber: PN, page: 1, maxChars: 5000 })
      const readBody = (await readResponse.json()) as { result: string; isError?: boolean }
      expect(readBody.isError).toBeUndefined()
      const read = JSON.parse(readBody.result) as { text: string; page: number; pageCount: number; truncated: boolean; datasheet: { sha256: string } }
      expect(read.page).toBe(1)
      expect(read.pageCount).toBe(1)
      expect(read.text).toContain("HELLO AGENT DATASHEET")
      expect(read.truncated).toBe(false)
      expect(read.datasheet.sha256).toBe(product.datasheet.sha256)
      expect(stub.calls.length).toBe(beforeRead)

      const directSearch = await fetch(`${agentBase}/digikey/search?q=ADS1115`)
      expect(directSearch.status).toBe(200)
      const directSearchBody = (await directSearch.json()) as { cached: boolean }
      expect(directSearchBody.cached).toBe(true)
      const directPart = await fetch(`${agentBase}/digikey/parts/${encodeURIComponent(PN)}`)
      expect(directPart.status).toBe(200)
      expect(((await directPart.json()) as { product: { partNumber: string } }).product.partNumber).toBe(PN)
      const directPdf = await fetch(`${agentBase}/digikey/datasheets/${product.datasheet.sha256}.pdf`)
      expect(directPdf.status).toBe(200)
      expect(directPdf.headers.get("content-type")).toBe("application/pdf")
      expect(directPdf.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
      expect(Buffer.from(await directPdf.arrayBuffer()).subarray(0, 5).toString("latin1")).toBe("%PDF-")
      const badDatasheet = await fetch(`${agentBase}/digikey/datasheets/%E0%A4%A.pdf`)
      expect(badDatasheet.status).toBe(400)
      expect(await badDatasheet.json()).toEqual({ error: "Invalid datasheet id." })

      // Read-only links cannot change repository parts, including through the digikey block.
      const part = repository.get("agent_repo_part-abc123")!
      const refused = await fetch(`${agentBase}/parts/${encodeURIComponent(part.id)}`, {
        method: "PUT",
        headers: { "content-type": "application/json", origin: server.base },
        body: JSON.stringify({ ...part, digikey: { partNumber: PN, mpn: MPN, query: MPN, linkedAt: Date.now() } }),
      })
      expect(refused.status).toBe(403)
      await refused.text()
    } finally {
      await server.close()
    }
  })

  test("legacy MCP lists the three DigiKey tools and calls them against the same cache", async () => {
    const dataDir = path.join(root, "mcp")
    await seedRepository(dataDir)
    const stub = makeStub()
    const svc = new DigiKeyService({ dataDir, clientId: "id", clientSecret: "secret", fetch: stub.fetch, log: () => {} })
    const folder = await ProjectFolder.open(path.join(dataDir, "projects"), { indexFile: path.join(dataDir, "projects-index.json") })
    const mcpServer = createMcpServer(folder, "0.0.1", svc)
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: "digikey-test", version: "0.0.1" })
    await mcpServer.connect(serverTransport)
    await client.connect(clientTransport)
    try {
      const listed = await client.listTools()
      const names = listed.tools.map((t) => t.name)
      for (const name of ["search_digikey_parts", "get_digikey_part", "read_digikey_datasheet", "list_projects"]) expect(names).toContain(name)
      const search = await client.callTool({ name: "search_digikey_parts", arguments: { query: "ADS1115" } })
      const searchText = (search.content as { type: string; text: string }[])[0].text
      expect(JSON.parse(searchText).results[0].partNumber).toBe(PN)
      const before = stub.calls.filter((c) => c.url.includes("/keyword")).length
      const get = await client.callTool({ name: "get_digikey_part", arguments: { partNumber: PN } })
      const product = JSON.parse((get.content as { type: string; text: string }[])[0].text) as { datasheet: { sha256: string; cachePath: string } }
      expect(product.datasheet.cachePath).toContain(product.datasheet.sha256)
      const beforeRead = stub.calls.length
      const read = await client.callTool({ name: "read_digikey_datasheet", arguments: { partNumber: PN } })
      const readText = (read.content as { type: string; text: string }[])[0].text
      expect(JSON.parse(readText).text).toContain("HELLO AGENT DATASHEET")
      expect(stub.calls.length).toBe(beforeRead)
      expect(stub.calls.filter((c) => c.url.includes("/keyword")).length).toBe(before)
      const errorResult = await client.callTool({ name: "read_digikey_datasheet", arguments: { repositoryPartId: "no-such-part" } })
      expect(errorResult.isError).toBe(true)
    } finally {
      await client.close()
      await mcpServer.close()
      folder.close()
    }
  })
})
