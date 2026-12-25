import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import http from "node:http"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const SERVER = path.join(ROOT, "server/dist/server.mjs")
const WEB_DIR = path.join(ROOT, "web/dist")

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function startServer({ dataDir, port, mcpEnabled, extraEnv = {} }) {
  const env = {
    ...process.env,
    DATA_DIR: dataDir,
    WEB_DIR,
    PORT: String(port),
    BIND: "127.0.0.1",
    ...extraEnv,
  }
  delete env.MCP_ENABLED
  if (mcpEnabled !== undefined) env.MCP_ENABLED = mcpEnabled
  delete env.DIGIKEY_CLIENT_ID
  delete env.DIGIKEY_CLIENT_SECRET
  if (extraEnv.DIGIKEY_CLIENT_ID !== undefined) env.DIGIKEY_CLIENT_ID = extraEnv.DIGIKEY_CLIENT_ID
  if (extraEnv.DIGIKEY_CLIENT_SECRET !== undefined) env.DIGIKEY_CLIENT_SECRET = extraEnv.DIGIKEY_CLIENT_SECRET
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  })
  let logs = ""
  child.stdout.on("data", (chunk) => (logs += chunk.toString()))
  child.stderr.on("data", (chunk) => (logs += chunk.toString()))
  child.on("exit", (code, signal) => {
    if (code !== 0 && code !== null) console.error(`Server exited (${code}/${signal})\n${logs}`)
  })
  const base = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 15_000
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Server exited early with ${child.exitCode}\n${logs}`)
    try {
      const response = await fetch(`${base}/api/health`)
      if (response.ok) break
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      child.kill("SIGKILL")
      throw new Error(`Server did not become healthy\n${logs}`)
    }
    await sleep(100)
  }
  const stop = async () => {
    if (child.exitCode !== null) return
    child.kill("SIGTERM")
    const exited = await Promise.race([
      new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal }))),
      sleep(5000).then(() => null),
    ])
    if (!exited) {
      child.kill("SIGKILL")
      await new Promise((resolve) => child.once("exit", resolve))
    }
  }
  return { base, stop, logs: () => logs, child }
}

async function jsonRequest(url, init) {
  const response = await fetch(url, init)
  const text = await response.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status: response.status, body, headers: response.headers }
}

function rawRequest(url, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks = []
        res.on("data", (chunk) => chunks.push(chunk))
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8")
          let parsed = null
          try {
            parsed = text ? JSON.parse(text) : null
          } catch {
            parsed = text
          }
          resolve({ status: res.statusCode, body: parsed, headers: res.headers })
        })
      },
    )
    req.on("error", reject)
    if (body !== undefined) req.write(body)
    req.end()
  })
}

async function mcp(base, method, params, id = 1) {
  const response = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  })
  const text = await response.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    const line = text.split("\n").find((l) => l.startsWith("data:"))
    body = line ? JSON.parse(line.slice(5).trim()) : text
  }
  return { status: response.status, body }
}

async function callTool(base, name, args) {
  const response = await mcp(base, "tools/call", { name, arguments: args })
  assert.equal(response.status, 200, `MCP tools/call ${name} should return 200`)
  const result = response.body.result
  assert.ok(result, `MCP tools/call ${name} should have a result`)
  assert.notEqual(result.isError, true, `MCP tool ${name} failed: ${JSON.stringify(result)}`)
  return JSON.parse(result.content[0].text)
}

const checks = []
const check = (name) => {
  checks.push(name)
  console.log(`ok - ${name}`)
}

async function main() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "pcb-editor-test-"))
  let server
  try {
    // Default stack: MCP is off unless explicitly enabled.
    const defaultPort = await freePort()
    server = await startServer({ dataDir, port: defaultPort })
    const healthDefault = await jsonRequest(`${server.base}/api/health`)
    assert.equal(healthDefault.status, 200)
    assert.equal(healthDefault.body.status, "ok")
    assert.equal(healthDefault.body.mcpEnabled, false)
    assert.equal(healthDefault.body.digikeyConfigured, false)
    const mcpDefault = await mcp(server.base, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "host-test", version: "0.0.1" },
    })
    assert.equal(mcpDefault.status, 404)
    assert.match(server.logs(), /MCP endpoint disabled/)
    await server.stop()
    server = null
    check("MCP default off returns 404 and health mcpEnabled false")

    const port = await freePort()
    server = await startServer({ dataDir, port, mcpEnabled: "true" })
    const { base } = server

    const health = await jsonRequest(`${base}/api/health`)
    assert.equal(health.status, 200)
    assert.equal(health.body.status, "ok")
    assert.equal(health.body.mcpEnabled, true)
    assert.equal(health.body.digikeyConfigured, false)
    check("health endpoint")

    const digiStatus = await jsonRequest(`${base}/api/digikey/status`)
    assert.equal(digiStatus.status, 200)
    assert.equal(digiStatus.body.configured, false)
    assert.equal(digiStatus.body.partCacheCount, 0)
    const digiSearchOff = await jsonRequest(`${base}/api/digikey/search?q=ADS1115`)
    assert.equal(digiSearchOff.status, 503)
    assert.equal(digiSearchOff.body.code, "not_configured")
    const digiPartOff = await jsonRequest(`${base}/api/digikey/parts/296-34936-1-ND`)
    assert.equal(digiPartOff.status, 503)
    assert.equal(digiPartOff.body.code, "not_configured")
    const digiBadPart = await jsonRequest(`${base}/api/digikey/parts/bad!`)
    assert.equal(digiBadPart.status, 400)
    const digiBadLimit = await jsonRequest(`${base}/api/digikey/search?q=x&limit=0`)
    assert.equal(digiBadLimit.status, 400)
    const digiBadDatasheet = await jsonRequest(`${base}/api/digikey/datasheets/not-a-sha.pdf`)
    assert.equal(digiBadDatasheet.status, 400)
    const digiMissingDatasheet = await jsonRequest(`${base}/api/digikey/datasheets/${"a".repeat(64)}.pdf`)
    assert.equal(digiMissingDatasheet.status, 404)
    const digiWrongMethod = await jsonRequest(`${base}/api/digikey/status`, { method: "POST" })
    assert.equal(digiWrongMethod.status, 405)
    check("DigiKey routes are present, unconfigured search/part return 503 and cache PDFs 404 without credentials")

    const index = await fetch(`${base}/`)
    assert.equal(index.status, 200)
    const html = await index.text()
    assert.match(html, /<div id="root"><\/div>/)
    assert.match(html, /document\.documentElement\.dataset\.theme/)
    assert.match(html, /assets\/index-.*\.js/)
    const assetMatch = html.match(/src="(\/assets\/index-[^"]+\.js)"/)
    assert.ok(assetMatch)
    const asset = await fetch(`${base}${assetMatch[1]}`)
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get("content-type") ?? "", /javascript/)
    const fallback = await fetch(`${base}/p/some-project-id`)
    assert.equal(fallback.status, 200)
    assert.match(await fallback.text(), /<div id="root"><\/div>/)
    check("SPA index, hashed asset and /p/<id> fallback")

    assert.deepEqual((await jsonRequest(`${base}/api/projects`)).body, [])
    check("empty project list")

    // ---------- request guard: Host, Origin, Sec-Fetch-Site and JSON Content-Type ----------
    const securityRecord = {
      name: "Security probe",
      description: "",
      componentCount: 0,
      formatVersion: 9,
      content: JSON.stringify({ format: "cherryblossom.project", version: 9, project: { name: "Security probe" } }),
    }
    const securityBody = JSON.stringify({ record: securityRecord })
    const hostPort = new URL(base).port
    const crossOrigin = await rawRequest(`${base}/api/projects`, {
      method: "POST",
      headers: { host: `127.0.0.1:${hostPort}`, origin: "http://evil.example", "content-type": "application/json" },
      body: securityBody,
    })
    assert.equal(crossOrigin.status, 403)
    assert.equal(crossOrigin.headers["access-control-allow-origin"], undefined)
    assert.equal(typeof crossOrigin.body.error, "string")
    const crossSite = await rawRequest(`${base}/api/agent/sessions`, {
      method: "POST",
      headers: { host: `127.0.0.1:${hostPort}`, "sec-fetch-site": "cross-site", "content-type": "application/json" },
      body: JSON.stringify({ projectId: "p-none" }),
    })
    assert.equal(crossSite.status, 403)
    const plainPost = await rawRequest(`${base}/api/projects`, {
      method: "POST",
      headers: { host: `127.0.0.1:${hostPort}`, "content-type": "text/plain" },
      body: securityBody,
    })
    assert.equal(plainPost.status, 415)
    assert.equal(plainPost.headers["access-control-allow-origin"], undefined)
    const badHost = await rawRequest(`${base}/api/projects`, { headers: { host: "evil.example" } })
    assert.equal(badHost.status, 403)
    const badPublicIp = await rawRequest(`${base}/api/health`, { headers: { host: "8.8.8.8" } })
    assert.equal(badPublicIp.status, 403)
    for (const allowedHost of ["localhost", "main-server.local", "192.168.1.40", "100.64.0.9", "[::1]", "10.0.0.5"]) {
      const ok = await rawRequest(`${base}/api/health`, { headers: { host: `${allowedHost}:${hostPort}` } })
      assert.equal(ok.status, 200, `host ${allowedHost} should be allowed`)
    }
    assert.deepEqual((await jsonRequest(`${base}/api/projects`)).body, [])
    // Same-origin browser writes and no-Origin curl/CLI writes are both accepted.
    const sameOriginCreate = await rawRequest(`${base}/api/projects`, {
      method: "POST",
      headers: { host: `127.0.0.1:${hostPort}`, origin: base, "content-type": "application/json" },
      body: JSON.stringify({ record: { ...securityRecord, name: "Same origin probe" } }),
    })
    assert.equal(sameOriginCreate.status, 201)
    assert.ok(sameOriginCreate.body.id)
    const curlCreate = await rawRequest(`${base}/api/projects`, {
      method: "POST",
      headers: { host: `127.0.0.1:${hostPort}`, "content-type": "application/json" },
      body: JSON.stringify({ record: { ...securityRecord, name: "Curl probe" } }),
    })
    assert.equal(curlCreate.status, 201)
    assert.ok(curlCreate.body.id)
    await jsonRequest(`${base}/api/projects/${sameOriginCreate.body.id}`, { method: "DELETE" })
    await jsonRequest(`${base}/api/projects/${curlCreate.body.id}`, { method: "DELETE" })
    assert.deepEqual((await jsonRequest(`${base}/api/projects`)).body, [])
    const crossSiteMcp = await rawRequest(`${base}/mcp`, {
      method: "POST",
      headers: {
        host: `127.0.0.1:${hostPort}`,
        origin: "http://evil.example",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    })
    assert.equal(crossSiteMcp.status, 403)
    check("request guard rejects cross-origin, cross-site, text/plain and bad Host, allows same-origin and curl")

    const init = await mcp(base, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "host-test", version: "0.0.1" },
    })
    assert.equal(init.status, 200)
    assert.equal(init.body.result.serverInfo.name, "cherry-blossom")
    check("MCP initialize")

    const listed = await mcp(base, "tools/list", {}, 2)
    assert.equal(listed.status, 200)
    const names = listed.body.result.tools.map((t) => t.name).sort()
    assert.deepEqual(names, ["create_project", "delete_project", "get_digikey_part", "get_project", "list_projects", "read_digikey_datasheet", "replace_project", "search_digikey_parts"])
    check("MCP tools/list")

    const created = await callTool(base, "create_project", { name: "Test Board", description: "MCP-created" })
    assert.ok(created.id)
    assert.equal(created.revision, 1)
    assert.equal(created.url, `/p/${created.id}`)
    const id = created.id

    const list1 = await jsonRequest(`${base}/api/projects`)
    assert.equal(list1.status, 200)
    assert.equal(list1.body.length, 1)
    assert.equal(list1.body[0].id, id)
    assert.equal(list1.body[0].name, "Test Board")
    assert.equal(list1.body[0].componentCount, 0)

    const loaded1 = await jsonRequest(`${base}/api/projects/${id}`)
    assert.equal(loaded1.status, 200)
    assert.equal(loaded1.body.revision, 1)
    assert.equal(loaded1.body.formatVersion, 9)
    assert.equal(typeof loaded1.body.content, "string")
    const file = JSON.parse(loaded1.body.content)
    assert.equal(file.project.name, "Test Board")
    check("REST list/load of MCP-created project")

    const pushBody = { clientId: "client-a", batch: 1, changes: [], formatVersion: 9, componentCount: 0 }
    const pushed = await jsonRequest(`${base}/api/projects/${id}/push`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(pushBody),
    })
    assert.equal(pushed.status, 200)
    assert.deepEqual(pushed.body, { ok: true, revision: 2 })
    const resend = await jsonRequest(`${base}/api/projects/${id}/push`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(pushBody),
    })
    assert.deepEqual(resend.body, { ok: true, revision: 2 })
    const changes = await jsonRequest(`${base}/api/projects/${id}/changes?after=1`)
    assert.equal(changes.status, 200)
    assert.equal(changes.body.type, "batches")
    assert.equal(changes.body.revision, 2)
    assert.equal(changes.body.batches[0].clientId, "client-a")
    const noChanges = await jsonRequest(`${base}/api/projects/${id}/changes?after=2`)
    assert.equal(noChanges.status, 200)
    assert.equal(noChanges.body, null)
    check("REST push, idempotent resend, changes poll")

    const renamedFile = JSON.parse(loaded1.body.content)
    renamedFile.project.name = "Test Board Renamed"
    const renamedContent = JSON.stringify(renamedFile)
    const replaceBody = {
      baseRevision: 2,
      record: { name: "Test Board Renamed", description: "MCP-created", componentCount: 0, content: renamedContent, formatVersion: 9 },
    }
    const replaced = await jsonRequest(`${base}/api/projects/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(replaceBody),
    })
    assert.equal(replaced.status, 200)
    assert.deepEqual(replaced.body, { ok: true, revision: 3 })
    const conflict = await jsonRequest(`${base}/api/projects/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...replaceBody, baseRevision: 1 }),
    })
    assert.equal(conflict.status, 409)
    assert.deepEqual(conflict.body, { ok: false, reason: "conflict" })
    const loaded3 = await jsonRequest(`${base}/api/projects/${id}`)
    assert.equal(loaded3.body.revision, 3)
    assert.equal(JSON.parse(loaded3.body.content).project.name, "Test Board Renamed")
    check("REST replace with revision check")

    const modelBytes = Buffer.from("solid test model bytes\n")
    const modelId = createHash("sha256").update(modelBytes).digest("hex")
    const putModel = await fetch(`${base}/api/models/${modelId}`, { method: "PUT", body: modelBytes })
    assert.equal(putModel.status, 200)
    assert.deepEqual(await putModel.json(), { id: modelId })
    const gotModel = await fetch(`${base}/api/models/${modelId}`)
    assert.equal(gotModel.status, 200)
    assert.deepEqual(Buffer.from(await gotModel.arrayBuffer()), modelBytes)
    const missingModel = await fetch(`${base}/api/models/${"0".repeat(64)}`)
    assert.equal(missingModel.status, 404)
    const badModel = await fetch(`${base}/api/models/${"1".repeat(64)}`, { method: "PUT", body: modelBytes })
    assert.equal(badModel.status, 400)
    check("model file put/get and SHA-256 check")

    // The shared parts repository is seeded once into a fresh DATA_DIR, and its model files are served from /api/models.
    const seededParts = await jsonRequest(`${base}/api/parts`)
    assert.equal(seededParts.status, 200)
    assert.equal(seededParts.body.length, 20)
    const seededEsp = seededParts.body.find((p) => p.id === "esp32_devkit_v1-1sqvof")
    assert.ok(seededEsp)
    assert.equal(seededEsp.spec.name, "ESP32 DevKit V1")
    assert.ok(seededEsp.mountModels?.female_socket)
    const seededModel = await fetch(`${base}/api/models/${seededEsp.model.id}`)
    assert.equal(seededModel.status, 200)
    assert.equal(Buffer.from(await seededModel.arrayBuffer()).subarray(0, 4).toString("latin1"), "glTF")
    const seededMissing = await fetch(`${base}/api/models/${"0".repeat(64)}`)
    assert.equal(seededMissing.status, 404)
    check("parts repository seeded with parts and models, served from DATA_DIR")

    // Upload a model file and save a repository part that uses it, update, read and delete it.
    const customModelBytes = Buffer.from("glTF custom repository model bytes\n")
    const customModelId = createHash("sha256").update(customModelBytes).digest("hex")
    const customModelPut = await fetch(`${base}/api/models/${customModelId}`, { method: "PUT", body: customModelBytes })
    assert.equal(customModelPut.status, 200)
    const repoSpec = {
      id: "test_repo_part-abc123",
      name: "Test Repo Part",
      description: "A repository test part",
      category: "ICs",
      refPrefix: "U",
      footprint: "soic8",
      pins: Array.from({ length: 8 }, (_, i) => ({ number: String(i + 1), name: `P${i + 1}`, kind: "passive" })),
      props: { mpn: "TEST-REPO" },
    }
    const repoEntry = {
      id: repoSpec.id,
      spec: repoSpec,
      model: { source: "file", id: customModelId, name: "test.glb", format: "glb", origin: "model", offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: 1000 },
    }
    const savedPart = await jsonRequest(`${base}/api/parts/${repoSpec.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(repoEntry),
    })
    assert.equal(savedPart.status, 200)
    assert.equal(savedPart.body.id, repoSpec.id)
    assert.equal(savedPart.body.model.id, customModelId)
    const partsAfter = await jsonRequest(`${base}/api/parts`)
    assert.equal(partsAfter.body.length, 21)
    const onePart = await jsonRequest(`${base}/api/parts/${repoSpec.id}`)
    assert.equal(onePart.status, 200)
    assert.equal(onePart.body.spec.name, "Test Repo Part")
    const missingModelEntry = { ...repoEntry, id: "missing_model-abc123", spec: { ...repoSpec, id: "missing_model-abc123" }, model: { ...repoEntry.model, id: "f".repeat(64) } }
    const refusedPart = await jsonRequest(`${base}/api/parts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(missingModelEntry),
    })
    assert.equal(refusedPart.status, 400)
    assert.match(refusedPart.body.error, /uploaded|not uploaded/i)
    const deletedPart = await jsonRequest(`${base}/api/parts/${repoSpec.id}`, { method: "DELETE" })
    assert.equal(deletedPart.status, 200)
    assert.equal((await jsonRequest(`${base}/api/parts`)).body.length, 20)
    check("parts repository REST save, validation, list, get and delete")

    const kicadId = "10.0.7/Resistor_SMD.3dshapes/R_0603_1608Metric.step"
    const kicadBytes = Buffer.from("ISO-10303-21;\nHEADER;\nENDSEC;\nEND-ISO-10303-21;\n")
    const kicadFile = path.join(dataDir, "kicad-models", ...kicadId.split("/"))
    await mkdir(path.dirname(kicadFile), { recursive: true })
    await writeFile(kicadFile, kicadBytes)
    const cachedKicad = await fetch(`${base}/api/kicad-models/${kicadId}`)
    assert.equal(cachedKicad.status, 200)
    assert.match(cachedKicad.headers.get("content-type") ?? "", /step/)
    assert.deepEqual(Buffer.from(await cachedKicad.arrayBuffer()), kicadBytes)
    const badKicad = await fetch(`${base}/api/kicad-models/10.0.7/Package_SO.3dshapes/bad.wrl`)
    assert.equal(badKicad.status, 400)
    assert.equal(typeof (await badKicad.json()).error, "string")
    const traversalKicad = await fetch(`${base}/api/kicad-models/10.0.7/%2e%2e%2fsecret.step`)
    assert.equal(traversalKicad.status, 400)
    const kicadStatus = await jsonRequest(`${base}/api/kicad-models/status`)
    assert.equal(kicadStatus.status, 200)
    assert.equal(kicadStatus.body.cachedCount, 1)
    assert.equal(kicadStatus.body.cachedBytes, kicadBytes.length)
    assert.equal(kicadStatus.body.releases["10.0.7"].cachedCount, 1)
    assert.equal(kicadStatus.body.releases["10.0.7"].cachedBytes, kicadBytes.length)
    assert.ok("lastCheckAt" in kicadStatus.body)
    assert.ok("lastSuccessAt" in kicadStatus.body)
    assert.ok("lastError" in kicadStatus.body)
    check("KiCad model cache route, validation and status endpoint")

    const mcpList = await callTool(base, "list_projects", {})
    assert.equal(mcpList.length, 1)
    const mcpGet = await callTool(base, "get_project", { id })
    assert.equal(mcpGet.revision, 3)
    assert.equal(JSON.parse(mcpGet.content).project.name, "Test Board Renamed")
    const mcpReplacedContent = JSON.parse(mcpGet.content)
    mcpReplacedContent.project.description = "Replaced over MCP"
    const mcpReplaced = await callTool(base, "replace_project", {
      id,
      content: JSON.stringify(mcpReplacedContent),
      baseRevision: mcpGet.revision,
    })
    assert.equal(mcpReplaced.revision, 4)
    check("MCP get/list/replace tools")

    // ---------- ephemeral agent bridge ----------
    const agentPost = (path, body) =>
      jsonRequest(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
    const agentGet = (path, headers) => jsonRequest(`${base}${path}`, headers ? { headers } : undefined)
    const startAgentTool = (token, name, args) =>
      fetch(`${base}/agent/${token}/tools/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(args ?? {}),
      })
    const waitForRequests = async (sessionId, after, count = 1, timeoutMs = 2000, serverBase = base) => {
      const deadline = Date.now() + timeoutMs
      let last
      while (Date.now() < deadline) {
        last = await jsonRequest(`${serverBase}/api/agent/sessions/${sessionId}/requests?after=${after}`)
        if (last.status === 200 && last.body.requests.length >= count) return last
        await sleep(10)
      }
      return last
    }

    let lastSeq = 0
    const activeProjectBody = (pid, name, description, readOnly = false) => ({ id: pid, name, description, readOnly })
    const postAgentResult = async (sessionId, requestId, payload) => {
      const posted = await agentPost(`/api/agent/sessions/${sessionId}/results/${requestId}`, payload)
      assert.equal(posted.status, 200)
    }
    const relayProject = async (session, after, projectId) => {
      const pending = agentGet(`${session.path}/project`)
      const poll = await waitForRequests(session.id, after)
      assert.equal(poll.status, 200)
      const req = poll.body.requests.find((r) => r.kind === "get_project")
      assert.ok(req, "get_project should be relayed to the editor tab")
      assert.equal(req.args.expectedProjectId, projectId)
      const record = await jsonRequest(`${base}/api/projects/${projectId}`)
      assert.equal(record.status, 200)
      await postAgentResult(session.id, req.id, { result: JSON.stringify({ ...record.body, url: `/p/${projectId}` }) })
      return { req, out: await pending }
    }
    const relayChanges = async (session, after, projectId, changesAfter) => {
      const pending = agentGet(`${session.path}/changes?after=${changesAfter}`)
      const poll = await waitForRequests(session.id, after)
      assert.equal(poll.status, 200)
      const req = poll.body.requests.find((r) => r.kind === "changes")
      assert.ok(req, "changes should be relayed to the editor tab")
      assert.equal(req.args.expectedProjectId, projectId)
      assert.equal(req.args.after, changesAfter)
      const changes = await jsonRequest(`${base}/api/projects/${projectId}/changes?after=${changesAfter}`)
      assert.equal(changes.status, 200)
      await postAgentResult(session.id, req.id, { result: JSON.stringify(changes.body) })
      return { req, out: await pending }
    }
    const relayReplace = async (session, after, projectId, body) => {
      const pending = jsonRequest(`${base}${session.path}/project`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      const poll = await waitForRequests(session.id, after)
      assert.equal(poll.status, 200)
      const req = poll.body.requests.find((r) => r.kind === "replace_project")
      assert.ok(req, "replace_project should be relayed to the editor tab")
      assert.equal(req.args.expectedProjectId, projectId)
      const stored = await jsonRequest(`${base}/api/projects/${projectId}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseRevision: req.args.baseRevision, record: req.args.record }),
      })
      await postAgentResult(session.id, req.id, { result: JSON.stringify(stored.body) })
      return { req, out: await pending, stored }
    }

    const noProjectResponse = await agentPost("/api/agent/sessions", {})
    assert.equal(noProjectResponse.status, 200)
    assert.equal(noProjectResponse.body.project, null)
    const noProjectSession = noProjectResponse.body
    const noProjectNeeds = await startAgentTool(noProjectSession.token, "get_design", {})
    assert.equal(noProjectNeeds.status, 409)
    await noProjectNeeds.text()
    const noProjectListPromise = startAgentTool(noProjectSession.token, "list_projects", {})
    const noProjectListPoll = await waitForRequests(noProjectSession.id, 0)
    assert.equal(noProjectListPoll.status, 200)
    const noProjectListReq = noProjectListPoll.body.requests.find((r) => r.name === "list_projects")
    assert.ok(noProjectListReq, "list_projects should relay to the open editor tab")
    assert.deepEqual(noProjectListReq.args, {})
    const noProjectList = await jsonRequest(`${base}/api/projects`)
    await postAgentResult(noProjectSession.id, noProjectListReq.id, {
      result: JSON.stringify(noProjectList.body),
      projectId: null,
      readOnly: false,
    })
    const noProjectListResponse = await noProjectListPromise
    assert.equal(noProjectListResponse.status, 200)
    assert.match((await noProjectListResponse.json()).result, /Test Board/)
    const noProjectOpen = await startAgentTool(noProjectSession.token, "open_project", {})
    assert.equal(noProjectOpen.status, 400)
    await noProjectOpen.text()
    const noProjectEndpointPromise = agentGet(`${noProjectSession.path}/projects`)
    const noProjectListEndpointPoll = await waitForRequests(noProjectSession.id, noProjectListReq.seq)
    const noProjectListEndpointReq = noProjectListEndpointPoll.body.requests.find((r) => r.name === "list_projects")
    assert.ok(noProjectListEndpointReq)
    await postAgentResult(noProjectSession.id, noProjectListEndpointReq.id, {
      result: JSON.stringify(noProjectList.body),
      projectId: null,
      readOnly: false,
    })
    const noProjectListEndpoint = await noProjectEndpointPromise
    assert.equal(noProjectListEndpoint.status, 200)
    assert.deepEqual(noProjectListEndpoint.body, noProjectList.body)
    await agentPost(`/api/agent/sessions/${noProjectSession.id}/revoke`)
    const unknownProject = await agentPost("/api/agent/sessions", { projectId: "no-such-project" })
    assert.equal(unknownProject.status, 404)
    const createdSession = await agentPost("/api/agent/sessions", {
      project: activeProjectBody(id, "Test Board Renamed", "Replaced over MCP"),
      readOnly: false,
    })
    assert.equal(createdSession.status, 200)
    const agentSession = createdSession.body
    assert.ok(agentSession.id)
    assert.ok(agentSession.token)
    assert.equal(agentSession.path, `/agent/${agentSession.token}`)
    assert.deepEqual(agentSession.project, { id, name: "Test Board Renamed", description: "Replaced over MCP" })
    assert.equal(agentSession.readOnly, false)
    assert.ok(agentSession.expiresAt > Date.now())
    assert.ok(agentSession.ttlMs >= 250)
    check("agent tab session create validation, no-project refusal and response")

    const heartbeat = await agentPost(`/api/agent/sessions/${agentSession.id}/heartbeat`, {
      project: activeProjectBody(id, "Test Board Renamed", "Replaced over MCP"),
    })
    assert.equal(heartbeat.status, 200)
    assert.equal(heartbeat.body.status, "active")
    assert.equal(heartbeat.body.project.id, id)
    assert.equal(heartbeat.body.projectReadOnly, false)
    assert.ok(heartbeat.body.expiresAt >= agentSession.expiresAt)
    check("agent tab session heartbeat and active project reporting")

    const root = await agentGet(agentSession.path)
    assert.equal(root.status, 200)
    assert.equal(root.body.project.id, id)
    assert.equal(root.body.readOnly, false)
    assert.equal(root.body.scope.activeProjectId, id)
    assert.equal(root.body.scope.onlyProject, undefined)
    assert.equal(root.body.scope.readOnly, false)
    assert.match(root.body.scope.summary, /editor tab/)
    assert.match(root.body.scope.summary, /active project/)
    assert.match(root.body.instructions, /POST \/tools\/read_guide \{"topic":"design"\}/)
    assert.match(root.body.instructions, /list_projects/)
    assert.match(root.body.instructions, /open_project/)
    assert.match(root.body.instructions, /create_project/)
    assert.match(root.body.instructions, /stays active/)
    assert.equal(typeof root.body.expiresAt, "string")
    assert.ok(root.body.endpoints.some((e) => e.path.endsWith("/projects")))
    assert.ok(root.body.endpoints.some((e) => e.path.endsWith("/project")))
    assert.ok(root.body.endpoints.some((e) => e.path.endsWith("/tools")))
    assert.ok(root.body.endpoints.some((e) => e.path.endsWith("/parts")))
    assert.ok(root.body.endpoints.some((e) => e.path.endsWith("/models/<sha256>")))
    const examplesText = root.body.examples.join("\n")
    assert.match(examplesText, /curl/)
    for (const name of ["look", "get_wiring", "search_parts", "run_checks", "get_design", "read_guide", "open_project"]) assert.match(examplesText, new RegExp(name))
    assert.match(root.body.instructions, /project/i)
    const rootMarkdown = await agentGet(agentSession.path, { accept: "text/markdown" })
    assert.equal(rootMarkdown.status, 200)
    assert.match(rootMarkdown.headers.get("content-type") ?? "", /text\/markdown/)
    assert.match(rootMarkdown.body, /# Cherry Blossom temporary agent access/)
    const rootBadToken = await agentGet(`/agent/${"x".repeat(32)}`)
    assert.equal(rootBadToken.status, 401)
    check("agent root self-describing instructions and markdown")

    // Browser agents can call the capability link cross-origin; preflight does not need the token.
    const preflight = await rawRequest(`${base}/agent/${agentSession.token}/tools/get_design`, {
      method: "OPTIONS",
      headers: { host: `127.0.0.1:${hostPort}`, origin: "https://browser-agent.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers["access-control-allow-origin"], "*")
    assert.match(preflight.headers["access-control-allow-methods"], /GET/)
    assert.match(preflight.headers["access-control-allow-methods"], /POST/)
    assert.match(preflight.headers["access-control-allow-methods"], /PUT/)
    assert.match(preflight.headers["access-control-allow-methods"], /DELETE/)
    assert.match(preflight.headers["access-control-allow-methods"], /OPTIONS/)
    assert.equal(preflight.headers["access-control-allow-headers"], "content-type, accept, authorization")
    assert.equal(preflight.headers["access-control-allow-credentials"], undefined)
    const preflightUnknown = await rawRequest(`${base}/agent/not-a-real-token/tools/look`, {
      method: "OPTIONS",
      headers: { host: `127.0.0.1:${hostPort}`, origin: "https://browser-agent.example" },
    })
    assert.equal(preflightUnknown.status, 204)
    assert.equal(preflightUnknown.headers["access-control-allow-origin"], "*")
    assert.equal(root.headers.get("access-control-allow-origin"), "*")
    assert.equal(rootBadToken.headers.get("access-control-allow-origin"), "*")
    assert.equal(health.headers.get("access-control-allow-origin"), null)
    const plainAgentTool = await rawRequest(`${base}${agentSession.path}/tools/get_design`, {
      method: "POST",
      headers: { host: `127.0.0.1:${hostPort}`, "content-type": "text/plain" },
      body: "{}",
    })
    assert.equal(plainAgentTool.status, 415)
    const plainAgentPut = await rawRequest(`${base}${agentSession.path}/project`, {
      method: "PUT",
      headers: { host: `127.0.0.1:${hostPort}`, "content-type": "text/plain" },
      body: JSON.stringify({ content: "{}" }),
    })
    assert.equal(plainAgentPut.status, 415)
    check("agent link CORS and OPTIONS preflight, errors and JSON Content-Type enforcement")

    const projectsReadPromise = agentGet(`${agentSession.path}/projects`)
    const projectsReadPoll = await waitForRequests(agentSession.id, lastSeq)
    const projectsReadReq = projectsReadPoll.body.requests.find((r) => r.name === "list_projects")
    assert.ok(projectsReadReq, "GET /projects should relay list_projects to the open editor tab")
    assert.deepEqual(projectsReadReq.args, {})
    lastSeq = projectsReadReq.seq
    const projectListBody = (await jsonRequest(`${base}/api/projects`)).body
    await postAgentResult(agentSession.id, projectsReadReq.id, { result: JSON.stringify(projectListBody) })
    const projectsRead = await projectsReadPromise
    assert.equal(projectsRead.status, 200)
    assert.ok(Array.isArray(projectsRead.body))
    assert.ok(projectsRead.body.some((p) => p.id === id && p.name === "Test Board Renamed"))
    const projectRelay = await relayProject(agentSession, lastSeq, id)
    lastSeq = projectRelay.req.seq
    const projectRead = projectRelay.out
    assert.equal(projectRead.status, 200)
    assert.equal(projectRead.body.id, id)
    assert.equal(projectRead.body.revision, 4)
    assert.equal(projectRead.body.url, `/p/${id}`)
    const changesRelay = await relayChanges(agentSession, lastSeq, id, 3)
    lastSeq = changesRelay.req.seq
    const changesRead = changesRelay.out
    assert.equal(changesRead.status, 200)
    assert.equal(changesRead.body.type, "batches")
    const toolsRead = await agentGet(`${agentSession.path}/tools`)
    assert.equal(toolsRead.status, 200)
    const toolNames = toolsRead.body.tools.map((t) => t.name)
    for (const name of ["look", "get_design", "get_wiring", "search_parts", "run_checks", "simulate", "update_project", "read_guide", "save_part_to_repository", "list_projects", "open_project", "create_project", "search_digikey_parts", "get_digikey_part", "read_digikey_datasheet"]) assert.ok(toolNames.includes(name), `tool ${name} should be listed`)
    for (const name of ["delete_project", "get_project", "replace_project", "export_files"]) assert.ok(!toolNames.includes(name), `tool ${name} should not be listed`)
    const listedGuide = toolsRead.body.tools.find((t) => t.name === "read_guide")
    assert.equal(listedGuide.annotations.readOnlyHint, true)
    const listedList = toolsRead.body.tools.find((t) => t.name === "list_projects")
    assert.equal(listedList.annotations.readOnlyHint, true)
    const listedOpen = toolsRead.body.tools.find((t) => t.name === "open_project")
    assert.ok(listedOpen.inputSchema.properties.id)
    for (const t of toolsRead.body.tools) assert.ok(!("project_id" in (t.inputSchema.properties ?? {})), `${t.name} should strip project_id`)
    check("agent project read, changes and tool catalogue relay through the tab")

    // Agents can read and add repository parts and upload their model files; a read-only link cannot write.
    const agentParts = await agentGet(`${toolsRead.body ? agentSession.path : ""}/parts`)
    assert.equal(agentParts.status, 200)
    assert.equal(agentParts.body.length, 20)
    const agentModelId = createHash("sha256").update(Buffer.from("glTF agent model\n")).digest("hex")
    const agentModelPut = await fetch(`${base}${agentSession.path}/models/${agentModelId}`, { method: "PUT", body: Buffer.from("glTF agent model\n") })
    assert.equal(agentModelPut.status, 200)
    assert.deepEqual(await agentModelPut.json(), { id: agentModelId })
    const agentModelGet = await fetch(`${base}${agentSession.path}/models/${agentModelId}`)
    assert.equal(agentModelGet.status, 200)
    assert.deepEqual(Buffer.from(await agentModelGet.arrayBuffer()), Buffer.from("glTF agent model\n"))
    const agentEntry = {
      id: "agent_repo_part-def456",
      spec: { ...repoSpec, id: "agent_repo_part-def456", name: "Agent Repo Part" },
      model: { source: "file", id: agentModelId, name: "agent.glb", format: "glb", origin: "model", offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: 1000 },
    }
    const agentPartPost = await jsonRequest(`${base}${agentSession.path}/parts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(agentEntry),
    })
    assert.equal(agentPartPost.status, 201)
    assert.equal(agentPartPost.body.id, agentEntry.id)
    assert.equal(agentPartPost.body.model.id, agentModelId)
    const agentPartGet = await agentGet(`${agentSession.path}/parts/${agentEntry.id}`)
    assert.equal(agentPartGet.status, 200)
    assert.equal(agentPartGet.body.spec.name, "Agent Repo Part")
    const agentPartDelete = await fetch(`${base}${agentSession.path}/parts/${agentEntry.id}`, { method: "DELETE" })
    assert.equal(agentPartDelete.status, 200)
    assert.equal((await jsonRequest(`${base}/api/parts`)).body.length, 20)
    check("agent repository list, model upload, add, read and delete")

    const other = await callTool(base, "create_project", { name: "Other Board", description: "Not shared" })
    const otherId = other.id
    assert.equal((await jsonRequest(`${base}/api/projects`)).body.length, 2)
    const originalFile = JSON.parse((await jsonRequest(`${base}/api/projects/${id}`)).body.content)
    originalFile.project.name = "Test Board via agent"
    originalFile.project.description = "Agent edited"
    const editedContent = JSON.stringify(originalFile)
    const putMismatch = await jsonRequest(`${base}${agentSession.path}/project`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: otherId, content: editedContent }),
    })
    assert.equal(putMismatch.status, 403)
    const conflictRelay = await relayReplace(agentSession, lastSeq, id, {
      baseRevision: 3,
      content: editedContent,
      name: "Test Board via agent",
      description: "Agent edited",
    })
    lastSeq = conflictRelay.req.seq
    const putConflict = conflictRelay.out
    assert.equal(putConflict.status, 409)
    assert.deepEqual(putConflict.body, { ok: false, reason: "conflict" })
    const successRelay = await relayReplace(agentSession, lastSeq, id, {
      baseRevision: 4,
      content: editedContent,
      name: "Test Board via agent",
      description: "Agent edited",
    })
    lastSeq = successRelay.req.seq
    const putProject = successRelay.out
    assert.equal(putProject.status, 200)
    assert.equal(putProject.body.ok, true)
    assert.equal(putProject.body.revision, 5)
    assert.equal(putProject.body.url, `/p/${id}`)
    const afterPut = await jsonRequest(`${base}/api/projects/${id}`)
    assert.equal(afterPut.body.revision, 5)
    assert.equal(JSON.parse(afterPut.body.content).project.name, "Test Board via agent")
    const otherReadRecord = await jsonRequest(`${base}/api/projects/${otherId}`)
    assert.equal(JSON.parse(otherReadRecord.body.content).project.name, "Other Board")
    check("agent project replace relays validation, revision, scope and active summary update")

    const listToolPromise = startAgentTool(agentSession.token, "list_projects", {})
    const listToolPoll = await waitForRequests(agentSession.id, lastSeq)
    const listToolReq = listToolPoll.body.requests.find((r) => r.name === "list_projects")
    assert.ok(listToolReq, "list_projects tool should relay to the open editor tab")
    lastSeq = listToolReq.seq
    const listedProjects = (await jsonRequest(`${base}/api/projects`)).body
    await postAgentResult(agentSession.id, listToolReq.id, { result: JSON.stringify(listedProjects) })
    const listToolResult = await listToolPromise
    assert.equal(listToolResult.status, 200)
    assert.deepEqual(JSON.parse((await listToolResult.json()).result).map((p) => p.name).sort(), ["Other Board", "Test Board via agent"])
    for (const name of ["delete_project", "get_project", "replace_project", "export_files"]) {
      const refused = await startAgentTool(agentSession.token, name, {})
      assert.equal(refused.status, 403, `${name} should be refused with 403`)
      await refused.text()
    }
    const unknownTool = await startAgentTool(agentSession.token, "no_such_tool", {})
    assert.equal(unknownTool.status, 404)
    await unknownTool.text()
    check("agent project listing and admin/unknown tool refusal")

    // Switch projects visibly from the agent: open another project, create and open a new one, switch back.
    const openOther = startAgentTool(agentSession.token, "open_project", { id: otherId })
    const openOtherPoll = await waitForRequests(agentSession.id, lastSeq)
    assert.equal(openOtherPoll.status, 200)
    const openOtherReq = openOtherPoll.body.requests.find((r) => r.kind === "tool" && r.name === "open_project")
    assert.ok(openOtherReq)
    assert.deepEqual(openOtherReq.args, { id: otherId })
    lastSeq = openOtherReq.seq
    const openedOtherPayload = { ok: true, project: { id: otherId, name: "Other Board", description: "Not shared" }, url: `/p/${otherId}` }
    await postAgentResult(agentSession.id, openOtherReq.id, {
      result: JSON.stringify(openedOtherPayload),
      project: activeProjectBody(otherId, "Other Board", "Not shared"),
    })
    const openOtherResponse = await openOther
    assert.equal(openOtherResponse.status, 200)
    assert.deepEqual(JSON.parse((await openOtherResponse.json()).result), openedOtherPayload)
    const switchedHeartbeat = await agentPost(`/api/agent/sessions/${agentSession.id}/heartbeat`)
    assert.equal(switchedHeartbeat.body.project.id, otherId)
    const switchedProject = await relayProject(agentSession, lastSeq, otherId)
    lastSeq = switchedProject.req.seq
    assert.equal(switchedProject.out.status, 200)
    assert.equal(switchedProject.out.body.id, otherId)
    const mismatchTool = await startAgentTool(agentSession.token, "get_design", { project_id: id })
    assert.equal(mismatchTool.status, 403)
    await mismatchTool.text()

    // The editor-relayed project endpoints use the same control requests, including aliases.
    const openEndpoint = jsonRequest(`${base}${agentSession.path}/projects/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: id }),
    })
    const openEndpointPoll = await waitForRequests(agentSession.id, lastSeq)
    const openEndpointReq = openEndpointPoll.body.requests.find((r) => r.name === "open_project")
    assert.ok(openEndpointReq)
    assert.deepEqual(openEndpointReq.args, { id })
    lastSeq = openEndpointReq.seq
    const openedBackPayload = { ok: true, project: { id, name: "Test Board via agent", description: "Agent edited" }, url: `/p/${id}` }
    await postAgentResult(agentSession.id, openEndpointReq.id, {
      result: JSON.stringify(openedBackPayload),
      project: activeProjectBody(id, "Test Board via agent", "Agent edited"),
    })
    const openEndpointResponse = await openEndpoint
    assert.equal(openEndpointResponse.status, 200)
    assert.deepEqual(openEndpointResponse.body, openedBackPayload)

    const createCall = startAgentTool(agentSession.token, "create_project", { name: "Agent Made Board", description: "Created live" })
    const createPoll = await waitForRequests(agentSession.id, lastSeq)
    assert.equal(createPoll.status, 200)
    const createReq = createPoll.body.requests.find((r) => r.kind === "tool" && r.name === "create_project")
    assert.ok(createReq)
    assert.deepEqual(createReq.args, { name: "Agent Made Board", description: "Created live" })
    lastSeq = createReq.seq
    const createdProject = await callTool(base, "create_project", createReq.args)
    const createdPayload = { ok: true, project: { id: createdProject.id, name: "Agent Made Board", description: "Created live" }, url: `/p/${createdProject.id}` }
    await postAgentResult(agentSession.id, createReq.id, {
      result: JSON.stringify(createdPayload),
      project: activeProjectBody(createdProject.id, "Agent Made Board", "Created live"),
    })
    const createResponse = await createCall
    assert.equal(createResponse.status, 200)
    assert.deepEqual(JSON.parse((await createResponse.json()).result), createdPayload)
    const createdHeartbeat = await agentPost(`/api/agent/sessions/${agentSession.id}/heartbeat`)
    assert.equal(createdHeartbeat.body.project.id, createdProject.id)
    await jsonRequest(`${base}/api/projects/${createdProject.id}`, { method: "DELETE" })

    const createEndpoint = jsonRequest(`${base}${agentSession.path}/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Endpoint Board", description: "From endpoint" }),
    })
    const createEndpointPoll = await waitForRequests(agentSession.id, lastSeq)
    const createEndpointReq = createEndpointPoll.body.requests.find((r) => r.name === "create_project")
    assert.ok(createEndpointReq)
    assert.deepEqual(createEndpointReq.args, { name: "Endpoint Board", description: "From endpoint" })
    lastSeq = createEndpointReq.seq
    const endpointProject = await callTool(base, "create_project", createEndpointReq.args)
    const endpointPayload = { ok: true, project: { id: endpointProject.id, name: "Endpoint Board", description: "From endpoint" }, url: `/p/${endpointProject.id}` }
    await postAgentResult(agentSession.id, createEndpointReq.id, {
      result: JSON.stringify(endpointPayload),
      project: activeProjectBody(endpointProject.id, "Endpoint Board", "From endpoint"),
    })
    const createEndpointResponse = await createEndpoint
    assert.equal(createEndpointResponse.status, 201)
    assert.deepEqual(createEndpointResponse.body, endpointPayload)
    await jsonRequest(`${base}/api/projects/${endpointProject.id}`, { method: "DELETE" })

    for (const alias of ["/projects/create", "/new"]) {
      const aliasPromise = jsonRequest(`${base}${agentSession.path}${alias}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Alias board" }),
      })
      const aliasPoll = await waitForRequests(agentSession.id, lastSeq)
      const aliasReq = aliasPoll.body.requests.find((r) => r.name === "create_project")
      assert.ok(aliasReq, `${alias} should relay create_project`)
      assert.deepEqual(aliasReq.args, { name: "Alias board" })
      lastSeq = aliasReq.seq
      const aliasProject = await callTool(base, "create_project", aliasReq.args)
      const aliasPayload = { ok: true, project: { id: aliasProject.id, name: "Alias board", description: "" }, url: `/p/${aliasProject.id}` }
      await postAgentResult(agentSession.id, aliasReq.id, {
        result: JSON.stringify(aliasPayload),
        project: activeProjectBody(aliasProject.id, "Alias board", ""),
      })
      const aliasResponse = await aliasPromise
      assert.equal(aliasResponse.status, 201, `${alias} should create`)
      assert.deepEqual(aliasResponse.body, aliasPayload)
      await jsonRequest(`${base}/api/projects/${aliasProject.id}`, { method: "DELETE" })
    }

    const openBack = startAgentTool(agentSession.token, "open_project", { id })
    const openBackPoll = await waitForRequests(agentSession.id, lastSeq)
    const openBackReq = openBackPoll.body.requests.find((r) => r.kind === "tool" && r.name === "open_project")
    assert.ok(openBackReq)
    assert.deepEqual(openBackReq.args, { id })
    lastSeq = openBackReq.seq
    const openedBackToolPayload = { ok: true, project: { id, name: "Test Board via agent", description: "Agent edited" }, url: `/p/${id}` }
    await postAgentResult(agentSession.id, openBackReq.id, {
      result: JSON.stringify(openedBackToolPayload),
      project: activeProjectBody(id, "Test Board via agent", "Agent edited"),
    })
    assert.equal((await openBack).status, 200)
    const backHeartbeat = await agentPost(`/api/agent/sessions/${agentSession.id}/heartbeat`)
    assert.equal(backHeartbeat.body.project.id, id)
    check("agent open, create, endpoint aliases and tool controls switch the active tab project without ending the link")

    const pendingDesign = startAgentTool(agentSession.token, "get_design", {})
    const pollOne = await waitForRequests(agentSession.id, lastSeq)
    assert.equal(pollOne.status, 200)
    assert.equal(pollOne.body.requests.length, 1)
    const firstRequest = pollOne.body.requests[0]
    assert.equal(firstRequest.name, "get_design")
    assert.equal(firstRequest.args.project_id, id)
    lastSeq = firstRequest.seq
    const postResult = await agentPost(`/api/agent/sessions/${agentSession.id}/results/${firstRequest.id}`, { result: "PROJECT TEXT" })
    assert.equal(postResult.status, 200)
    const designResponse = await pendingDesign
    assert.equal(designResponse.status, 200)
    assert.deepEqual(await designResponse.json(), { result: "PROJECT TEXT" })
    const pollAfter = await agentGet(`/api/agent/sessions/${agentSession.id}/requests?after=${firstRequest.seq}`)
    assert.deepEqual(pollAfter.body.requests, [])
    const pendingLook = startAgentTool(agentSession.token, "look", { target: "schematic", detail: "normal" })
    const pollLook = await waitForRequests(agentSession.id, lastSeq)
    assert.equal(pollLook.body.requests.length, 1)
    const lookRequest = pollLook.body.requests[0]
    assert.equal(lookRequest.name, "look")
    assert.equal(lookRequest.args.target, "schematic")
    assert.equal(lookRequest.args.project_id, id)
    lastSeq = lookRequest.seq
    const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZc1WQAAAABJRU5ErkJggg=="
    const lookResult = await agentPost(`/api/agent/sessions/${agentSession.id}/results/${lookRequest.id}`, {
      result: "PICTURE TEXT",
      images: [{ mediaType: "image/png", base64: tinyPng, width: 100, height: 80 }],
    })
    assert.equal(lookResult.status, 200)
    const lookResponse = await pendingLook
    assert.equal(lookResponse.status, 200)
    const lookBody = await lookResponse.json()
    assert.equal(lookBody.result, "PICTURE TEXT")
    assert.equal(lookBody.images.length, 1)
    assert.equal(lookBody.images[0].mediaType, "image/png")
    assert.equal(lookBody.images[0].base64, tinyPng)
    assert.equal(lookBody.images[0].width, 100)
    const activity = await agentPost(`/api/agent/sessions/${agentSession.id}/heartbeat`)
    assert.ok(activity.body.activity.agentCalls >= 4)
    assert.ok(activity.body.activity.lastAgentCallAt > 0)
    assert.ok(activity.body.activity.lastToolAt > 0)
    assert.equal(activity.body.activity.pendingRequests, 0)
    check("agent fake client relay text and base64 image")

    const pendingGuide = startAgentTool(agentSession.token, "read_guide", { topic: "design" })
    const pollGuide = await waitForRequests(agentSession.id, lastSeq)
    assert.equal(pollGuide.body.requests.length, 1)
    const guideRequest = pollGuide.body.requests[0]
    assert.equal(guideRequest.name, "read_guide")
    assert.equal(guideRequest.args.topic, "design")
    assert.equal(guideRequest.args.project_id, id)
    lastSeq = guideRequest.seq
    const guideResult = await agentPost(`/api/agent/sessions/${agentSession.id}/results/${guideRequest.id}`, { result: "GUIDE TEXT" })
    assert.equal(guideResult.status, 200)
    const guideResponse = await pendingGuide
    assert.equal(guideResponse.status, 200)
    assert.deepEqual(await guideResponse.json(), { result: "GUIDE TEXT" })
    check("agent read_guide relays on the link")

    const pendingBeforeRevoke = startAgentTool(agentSession.token, "run_checks", {})
    const revokePoll = await waitForRequests(agentSession.id, lastSeq)
    assert.equal(revokePoll.body.requests.length, 1)
    assert.equal(revokePoll.body.requests[0].name, "run_checks")
    const revoke = await agentPost(`/api/agent/sessions/${agentSession.id}/revoke`)
    assert.equal(revoke.status, 200)
    const revokedCall = await pendingBeforeRevoke
    assert.equal(revokedCall.status, 410)
    await revokedCall.text()
    const revokedRoot = await agentGet(agentSession.path)
    assert.equal(revokedRoot.status, 410)
    assert.equal(revokedRoot.body.reason, "revoked")
    const revokedProject = await agentGet(`${agentSession.path}/project`)
    assert.equal(revokedProject.status, 410)
    assert.equal(revokedProject.body.reason, "revoked")
    const revokedPoll = await agentGet(`/api/agent/sessions/${agentSession.id}/requests?after=0`)
    assert.equal(revokedPoll.status, 410)
    assert.equal(revokedPoll.body.reason, "revoked")
    const revokedHeartbeat = await agentPost(`/api/agent/sessions/${agentSession.id}/heartbeat`)
    assert.equal(revokedHeartbeat.status, 410)
    assert.equal(revokedHeartbeat.body.reason, "revoked")
    check("agent revoke ends token and fails pending calls")

    const badReadOnly = await agentPost("/api/agent/sessions", { project: activeProjectBody(id, "Test Board via agent", "Agent edited"), readOnly: "yes" })
    assert.equal(badReadOnly.status, 400)
    const readOnlyResponse = await agentPost("/api/agent/sessions", {
      project: activeProjectBody(id, "Test Board via agent", "Agent edited"),
      readOnly: true,
    })
    assert.equal(readOnlyResponse.status, 200)
    const readOnlySession = readOnlyResponse.body
    assert.equal(readOnlySession.readOnly, true)
    let roSeq = 0
    const roHeartbeat = await agentPost(`/api/agent/sessions/${readOnlySession.id}/heartbeat`)
    assert.equal(roHeartbeat.status, 200)
    assert.equal(roHeartbeat.body.readOnly, true)
    const roRoot = await agentGet(readOnlySession.path)
    assert.equal(roRoot.status, 200)
    assert.equal(roRoot.body.readOnly, true)
    assert.equal(roRoot.body.scope.readOnly, true)
    assert.match(roRoot.body.scope.summary, /read-only/i)
    assert.match(roRoot.body.instructions, /read-only/i)
    assert.match(roRoot.body.instructions, /POST \/tools\/read_guide \{"topic":"design"\}/)
    assert.match(roRoot.body.instructions, /list projects/i)
    assert.match(roRoot.body.instructions, /opening or creating projects/i)
    assert.match(roRoot.body.instructions, /refused/i)
    assert.ok(!roRoot.body.endpoints.some((e) => e.method === "PUT" && e.path.endsWith("/project")))
    assert.ok(roRoot.body.endpoints.some((e) => e.method === "GET" && e.path.endsWith("/projects")))
    assert.ok(!roRoot.body.endpoints.some((e) => e.method === "POST" && e.path.includes("/projects")))
    assert.match(roRoot.body.examples.join("\n"), /read_guide/)
    const roTools = await agentGet(`${readOnlySession.path}/tools`)
    assert.equal(roTools.status, 200)
    assert.equal(roTools.body.readOnly, true)
    const roNames = roTools.body.tools.map((t) => t.name).sort()
    assert.deepEqual(roNames, ["get_design", "get_digikey_part", "get_wiring", "list_projects", "look", "read_digikey_datasheet", "read_guide", "run_checks", "search_digikey_parts", "search_parts", "simulate"])
    for (const t of roTools.body.tools) assert.equal(t.annotations.readOnlyHint, true, `${t.name} should be read-only`)
    const mismatchedRo = await startAgentTool(readOnlySession.token, "get_design", { project_id: otherId })
    assert.equal(mismatchedRo.status, 403)
    await mismatchedRo.text()

    // A read-only link can list projects but cannot open or create projects.
    const roListPromise = agentGet(`${readOnlySession.path}/projects`)
    const roListPoll = await waitForRequests(readOnlySession.id, roSeq)
    const roListReq = roListPoll.body.requests.find((r) => r.name === "list_projects")
    assert.ok(roListReq, "a read-only link may list projects through the tab")
    roSeq = roListReq.seq
    const roListBody = (await jsonRequest(`${base}/api/projects`)).body
    await postAgentResult(readOnlySession.id, roListReq.id, { result: JSON.stringify(roListBody), readOnly: true })
    const roListResponse = await roListPromise
    assert.equal(roListResponse.status, 200)
    assert.deepEqual(roListResponse.body, roListBody)
    const roOpenTool = await startAgentTool(readOnlySession.token, "open_project", { id: otherId })
    assert.equal(roOpenTool.status, 403)
    assert.match((await roOpenTool.json()).error, /read-only/i)
    const roOpenEndpoint = await jsonRequest(`${base}${readOnlySession.path}/projects/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: otherId }),
    })
    assert.equal(roOpenEndpoint.status, 403)
    const roCreateEndpoint = await jsonRequest(`${base}${readOnlySession.path}/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Nope" }),
    })
    assert.equal(roCreateEndpoint.status, 403)
    const roToolsAfter = await agentGet(`${readOnlySession.path}/tools`)
    assert.equal(roToolsAfter.body.readOnly, true)

    const roProjectRelay = await relayProject(readOnlySession, roSeq, id)
    roSeq = roProjectRelay.req.seq
    const roProject = roProjectRelay.out
    assert.equal(roProject.status, 200)
    assert.equal(roProject.body.id, id)
    const roChangesRelay = await relayChanges(readOnlySession, roSeq, id, 4)
    roSeq = roChangesRelay.req.seq
    assert.equal(roChangesRelay.out.status, 200)
    for (const name of ["update_project", "add_component", "remove_component", "connect", "layout_pcb", "create_project"]) {
      const refused = await startAgentTool(readOnlySession.token, name, name === "update_project" ? { name: "Nope" } : name === "create_project" ? { name: "Nope" } : {})
      assert.equal(refused.status, 403, `${name} should be refused on a read-only link`)
      const body = await refused.json()
      assert.match(body.error, /read-only/i)
    }
    const roPut = await jsonRequest(`${base}${readOnlySession.path}/project`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: editedContent, name: "Nope" }),
    })
    assert.equal(roPut.status, 403)
    const roPost = await jsonRequest(`${base}${readOnlySession.path}/project`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: editedContent, name: "Nope" }),
    })
    assert.equal(roPost.status, 403)
    assert.equal((await jsonRequest(`${base}/api/projects/${id}`)).body.revision, 5)

    const roParts = await agentGet(`${readOnlySession.path}/parts`)
    assert.equal(roParts.status, 200)
    assert.equal(roParts.body.length, 20)
    const roPartPost = await jsonRequest(`${base}${readOnlySession.path}/parts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(repoEntry),
    })
    assert.equal(roPartPost.status, 403)
    const roModelPut = await fetch(`${base}${readOnlySession.path}/models/${agentModelId}`, { method: "PUT", body: Buffer.from("nope") })
    assert.equal(roModelPut.status, 403)
    const roCreateTool = await startAgentTool(readOnlySession.token, "create_project", { name: "Nope" })
    assert.equal(roCreateTool.status, 403)
    await roCreateTool.text()
    const roSaveTool = await startAgentTool(readOnlySession.token, "save_part_to_repository", { part_id: "x" })
    assert.equal(roSaveTool.status, 403)
    await roSaveTool.text()

    const roDesign = startAgentTool(readOnlySession.token, "get_design", {})
    const roPoll = await waitForRequests(readOnlySession.id, roSeq)
    assert.equal(roPoll.body.requests.length, 1)
    const roDesignRequest = roPoll.body.requests[0]
    assert.equal(roDesignRequest.name, "get_design")
    assert.equal(roDesignRequest.args.project_id, id)
    roSeq = roDesignRequest.seq
    assert.equal((await agentPost(`/api/agent/sessions/${readOnlySession.id}/results/${roDesignRequest.id}`, { result: "READ ONLY DESIGN" })).status, 200)
    const roDesignResponse = await roDesign
    assert.equal(roDesignResponse.status, 200)
    assert.deepEqual(await roDesignResponse.json(), { result: "READ ONLY DESIGN" })

    const roGuide = startAgentTool(readOnlySession.token, "read_guide", { topic: "design" })
    const roGuidePoll = await waitForRequests(readOnlySession.id, roSeq)
    assert.equal(roGuidePoll.body.requests.length, 1)
    const roGuideRequest = roGuidePoll.body.requests[0]
    assert.equal(roGuideRequest.name, "read_guide")
    assert.equal(roGuideRequest.args.topic, "design")
    roSeq = roGuideRequest.seq
    assert.equal((await agentPost(`/api/agent/sessions/${readOnlySession.id}/results/${roGuideRequest.id}`, { result: "READ ONLY GUIDE" })).status, 200)
    const roGuideResponse = await roGuide
    assert.equal(roGuideResponse.status, 200)
    assert.deepEqual(await roGuideResponse.json(), { result: "READ ONLY GUIDE" })

    const roLook = startAgentTool(readOnlySession.token, "look", { target: "schematic" })
    const roLookPoll = await waitForRequests(readOnlySession.id, roSeq)
    assert.equal(roLookPoll.body.requests.length, 1)
    const roLookRequest = roLookPoll.body.requests[0]
    assert.equal(roLookRequest.name, "look")
    roSeq = roLookRequest.seq
    assert.equal((await agentPost(`/api/agent/sessions/${readOnlySession.id}/results/${roLookRequest.id}`, { result: "READ ONLY LOOK" })).status, 200)
    const roLookResponse = await roLook
    assert.equal(roLookResponse.status, 200)
    assert.deepEqual(await roLookResponse.json(), { result: "READ ONLY LOOK" })
    check("agent read-only link lists projects and refuses opening, creating or editing")

    const sessionOne = (await agentPost("/api/agent/sessions", {
      project: activeProjectBody(id, "Test Board via agent", "Agent edited"),
    })).body
    const sessionTwo = (await agentPost("/api/agent/sessions", {
      project: activeProjectBody(otherId, "Other Board", "Not shared"),
    })).body
    // Independent tabs keep independent live links and report their own active projects.
    const oneRoot = await agentGet(sessionOne.path)
    assert.equal(oneRoot.status, 200)
    assert.equal(oneRoot.body.project.id, id)
    const otherRoot = await agentGet(sessionTwo.path)
    assert.equal(otherRoot.status, 200)
    assert.equal(otherRoot.body.project.id, otherId)
    const oneProjectRelay = await relayProject(sessionOne, 0, id)
    const otherProjectRelay = await relayProject(sessionTwo, 0, otherId)
    assert.equal(oneProjectRelay.out.status, 200)
    assert.equal(oneProjectRelay.out.body.id, id)
    assert.equal(otherProjectRelay.out.status, 200)
    assert.equal(otherProjectRelay.out.body.id, otherId)
    const oneHeartbeat = await agentPost(`/api/agent/sessions/${sessionOne.id}/heartbeat`, { project: activeProjectBody(otherId, "Other Board", "Not shared") })
    assert.equal(oneHeartbeat.status, 200)
    assert.equal(oneHeartbeat.body.project.id, otherId)
    const twoHeartbeat = await agentPost(`/api/agent/sessions/${sessionTwo.id}/heartbeat`)
    assert.equal(twoHeartbeat.status, 200)
    assert.equal(twoHeartbeat.body.project.id, otherId)
    assert.equal((await agentGet("/agent")).status, 401)
    assert.equal((await agentGet("/agent/")).status, 401)
    check("independent live tabs report their own active projects")

    const syncSession = (await agentPost("/api/agent/sessions", {})).body
    let syncSeq = 0
    const syncHeartbeat = await agentPost(`/api/agent/sessions/${syncSession.id}/heartbeat`, { projectId: id, readOnly: true })
    assert.equal(syncHeartbeat.status, 200)
    assert.equal(syncHeartbeat.body.project.id, id)
    assert.equal(syncHeartbeat.body.readOnly, true)
    assert.equal((await agentGet(syncSession.path)).body.readOnly, true)
    const syncPoll = await agentGet(`/api/agent/sessions/${syncSession.id}/requests?after=0&projectId=${otherId}&readOnly=false`)
    assert.equal(syncPoll.status, 200)
    assert.equal(syncPoll.body.project.id, otherId)
    assert.equal(syncPoll.body.projectId, otherId)
    assert.equal(syncPoll.body.readOnly, false)
    const syncListPromise = startAgentTool(syncSession.token, "list_projects", {})
    const syncListPoll = await waitForRequests(syncSession.id, syncSeq)
    const syncListReq = syncListPoll.body.requests.find((r) => r.name === "list_projects")
    assert.ok(syncListReq)
    syncSeq = syncListReq.seq
    await postAgentResult(syncSession.id, syncListReq.id, {
      result: JSON.stringify((await jsonRequest(`${base}/api/projects`)).body),
      projectId: id,
      readOnly: true,
    })
    assert.equal((await syncListPromise).status, 200)
    const syncAfter = await agentPost(`/api/agent/sessions/${syncSession.id}/heartbeat`)
    assert.equal(syncAfter.body.project.id, id)
    assert.equal(syncAfter.body.readOnly, true)
    await agentPost(`/api/agent/sessions/${syncSession.id}/revoke`)
    check("heartbeat, poll query and results sync the active project and readOnly without ending the link")

    await jsonRequest(`${base}/api/projects/${otherId}`, { method: "DELETE" })
    assert.equal((await jsonRequest(`${base}/api/projects`)).body.length, 1)
    const persistedSession = (await agentPost("/api/agent/sessions", { projectId: id })).body
    assert.ok(persistedSession.token)
    check("other project cleanup and session for restart test")

    // A user/agent-added repository part and seed removal survive a restart (the seed is first-boot only).
    const persistedModelBytes = Buffer.from("glTF persisted repository model\n")
    const persistedModelId = createHash("sha256").update(persistedModelBytes).digest("hex")
    assert.equal((await fetch(`${base}/api/models/${persistedModelId}`, { method: "PUT", body: persistedModelBytes })).status, 200)
    const persistedPartId = "persisted_repo_part-persist1"
    const persistedEntry = {
      id: persistedPartId,
      spec: { ...repoSpec, id: persistedPartId, name: "Persisted Repo Part" },
      model: { source: "file", id: persistedModelId, name: "persisted.glb", format: "glb", origin: "model", offset: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: 1000 },
    }
    assert.equal((await jsonRequest(`${base}/api/parts/${persistedPartId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(persistedEntry),
    })).status, 200)
    assert.equal((await jsonRequest(`${base}/api/parts/trimmer_potentiometer-kwtr6p`, { method: "DELETE" })).status, 200)
    assert.equal((await jsonRequest(`${base}/api/parts`)).body.length, 20)

    await server.stop()
    const port2 = await freePort()
    server = await startServer({ dataDir, port: port2, mcpEnabled: "true" })
    const base2 = server.base
    const persistedRepo = await jsonRequest(`${base2}/api/parts`)
    assert.equal(persistedRepo.status, 200)
    assert.equal(persistedRepo.body.length, 20)
    assert.ok(persistedRepo.body.some((p) => p.id === persistedPartId && p.model?.id === persistedModelId))
    assert.equal((await jsonRequest(`${base2}/api/parts/trimmer_potentiometer-kwtr6p`)).status, 404)
    const persistedRepoModel = await fetch(`${base2}/api/models/${persistedModelId}`)
    assert.equal(persistedRepoModel.status, 200)
    assert.deepEqual(Buffer.from(await persistedRepoModel.arrayBuffer()), persistedModelBytes)
    const persisted = await jsonRequest(`${base2}/api/projects/${id}`)
    assert.equal(persisted.status, 200)
    assert.equal(persisted.body.revision, 5)
    assert.equal(JSON.parse(persisted.body.content).project.name, "Test Board via agent")
    assert.equal(JSON.parse(persisted.body.content).project.description, "Agent edited")
    const persistedModel = await fetch(`${base2}/api/models/${modelId}`)
    assert.equal(persistedModel.status, 200)
    assert.deepEqual(Buffer.from(await persistedModel.arrayBuffer()), modelBytes)
    const persistedKicad = await fetch(`${base2}/api/kicad-models/${kicadId}`)
    assert.equal(persistedKicad.status, 200)
    assert.deepEqual(Buffer.from(await persistedKicad.arrayBuffer()), kicadBytes)
    const persistedList = await callTool(base2, "list_projects", {})
    assert.equal(persistedList.length, 1)
    check("persistence across server restart (projects, model files and edited parts repository without reseeding)")

    const staleToken = await jsonRequest(`${base2}${persistedSession.path}`)
    assert.ok([401, 410].includes(staleToken.status), `agent session should not survive restart, got ${staleToken.status}`)
    const staleHeartbeat = await jsonRequest(`${base2}/api/agent/sessions/${persistedSession.id}/heartbeat`, { method: "POST" })
    assert.equal(staleHeartbeat.status, 404)
    assert.equal(staleHeartbeat.body.reason, "restarted")
    check("agent session memory is not persisted across restart")

    const deleted = await callTool(base2, "delete_project", { id })
    assert.equal(deleted.ok, true)
    const missing = await jsonRequest(`${base2}/api/projects/${id}`)
    assert.equal(missing.status, 404)
    assert.equal((await jsonRequest(`${base2}/api/projects`)).body.length, 0)
    check("REST/MCP delete")

    await server.stop()
    for (const value of ["false", "0", "yes"]) {
      const port3 = await freePort()
      server = await startServer({ dataDir, port: port3, mcpEnabled: value })
      const healthOff = await jsonRequest(`${server.base}/api/health`)
      assert.equal(healthOff.body.mcpEnabled, false)
      const mcpOff = await mcp(server.base, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } })
      assert.equal(mcpOff.status, 404)
      assert.match(server.logs(), /MCP endpoint disabled/)
      const restStill = await jsonRequest(`${server.base}/api/projects`)
      assert.equal(restStill.status, 200)
      await server.stop()
      server = null
      check(`MCP_ENABLED=${value} returns 404 and keeps REST running`)
    }

    // Configurable Host and Origin allowlists, on a dedicated server.
    const configuredPort = await freePort()
    server = await startServer({
      dataDir,
      port: configuredPort,
      mcpEnabled: "false",
      extraEnv: { ALLOWED_HOSTS: "public.example.test,main-server.local", ALLOWED_ORIGINS: "https://agent.example.test" },
    })
    const configuredBase = server.base
    const configuredHostPort = new URL(configuredBase).port
    const allowedConfiguredHost = await rawRequest(`${configuredBase}/api/projects`, { headers: { host: `public.example.test:${configuredHostPort}` } })
    assert.equal(allowedConfiguredHost.status, 200)
    const rejectedUnknownHost = await rawRequest(`${configuredBase}/api/projects`, { headers: { host: "other.example.test" } })
    assert.equal(rejectedUnknownHost.status, 403)
    const allowedConfiguredOrigin = await rawRequest(`${configuredBase}/api/projects`, {
      method: "POST",
      headers: {
        host: `127.0.0.1:${configuredHostPort}`,
        origin: "https://agent.example.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({ record: { ...securityRecord, name: "Allowed origin probe" } }),
    })
    assert.equal(allowedConfiguredOrigin.status, 201)
    const rejectedOrigin = await rawRequest(`${configuredBase}/api/projects`, {
      method: "POST",
      headers: {
        host: `127.0.0.1:${configuredHostPort}`,
        origin: "https://evil.example.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({ record: { ...securityRecord, name: "Rejected origin probe" } }),
    })
    assert.equal(rejectedOrigin.status, 403)
    await server.stop()
    server = null
    check("ALLOWED_HOSTS and ALLOWED_ORIGINS allowlists work")

    // Persistent agent link: survives tab close and server restart, named 3D views, revoke.
    const persistData = await mkdtemp(path.join(os.tmpdir(), "pcb-editor-persistent-agent-"))
    try {
      const persistPort = await freePort()
      server = await startServer({ dataDir: persistData, port: persistPort, mcpEnabled: "true" })
      const persistBase = server.base
      const persistProject = await callTool(persistBase, "create_project", { name: "Persistent Board" })
      const persisted = await jsonRequest(`${persistBase}/api/agent/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ persistent: true, projectId: persistProject.id }),
      })
      assert.equal(persisted.status, 200)
      const persistentSession = persisted.body
      assert.equal(persistentSession.persistent, true)
      assert.equal(persistentSession.ttlMs, 0)
      assert.ok(persistentSession.expiresAt > Date.now())
      const duplicate = await jsonRequest(`${persistBase}/api/agent/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ persistent: true }),
      })
      assert.equal(duplicate.status, 409)
      const currentLink = await jsonRequest(`${persistBase}/api/agent/links/current`)
      assert.equal(currentLink.status, 200)
      assert.equal(currentLink.body.link.id, persistentSession.id)
      const persistentRoot = await jsonRequest(`${persistBase}${persistentSession.path}`)
      assert.equal(persistentRoot.status, 200)
      assert.equal(persistentRoot.body.name, "Cherry Blossom agent access")
      assert.equal(persistentRoot.body.persistent, true)
      assert.equal(persistentRoot.body.expiresAt, null)
      assert.equal(persistentRoot.body.scope.activeProjectId, persistProject.id)
      assert.ok(!/temporary/i.test(persistentRoot.body.instructions))
      const views = await jsonRequest(`${persistBase}${persistentSession.path}/views`)
      assert.equal(views.status, 200)
      assert.ok(views.body.views.includes("front-left"))
      assert.ok(views.body.views.includes("three-quarter"))
      const lookPending = jsonRequest(`${persistBase}${persistentSession.path}/look?target=3d&view=front-left&detail=high`)
      const lookPoll = await waitForRequests(persistentSession.id, 0, 1, 2000, persistBase)
      assert.equal(lookPoll.status, 200)
      const lookReq = lookPoll.body.requests.find((r) => r.name === "look")
      assert.ok(lookReq, "named 3D look should relay to the editor tab")
      assert.equal(lookReq.args.view, "front-left")
      assert.equal(lookReq.args.target, "3d")
      const lookPosted = await jsonRequest(`${persistBase}/api/agent/sessions/${persistentSession.id}/results/${lookReq.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          result: "A 3D render from the front-left corner",
          images: [{ mediaType: "image/png", base64: Buffer.from("view").toString("base64"), width: 4, height: 3 }],
        }),
      })
      assert.equal(lookPosted.status, 200)
      const lookResponse = await lookPending
      assert.equal(lookResponse.status, 200)
      assert.equal(lookResponse.body.images[0].width, 4)
      await server.stop()
      server = null
      check("persistent link create, current status, named 3D look view and relay")

      const restartPort = await freePort()
      server = await startServer({ dataDir: persistData, port: restartPort, mcpEnabled: "true" })
      const restartedBase = server.base
      const afterRestart = await jsonRequest(`${restartedBase}${persistentSession.path}`)
      assert.equal(afterRestart.status, 200)
      assert.equal(afterRestart.body.persistent, true)
      assert.equal(afterRestart.body.project.id, persistProject.id)
      const restartHeartbeat = await jsonRequest(`${restartedBase}/api/agent/sessions/${persistentSession.id}/heartbeat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: persistProject.id }),
      })
      assert.equal(restartHeartbeat.status, 200)
      const revokedPersistent = await jsonRequest(`${restartedBase}/api/agent/sessions/${persistentSession.id}/revoke`, { method: "POST" })
      assert.equal(revokedPersistent.status, 200)
      const revokedRoot = await jsonRequest(`${restartedBase}${persistentSession.path}`)
      assert.equal(revokedRoot.status, 410)
      assert.equal(revokedRoot.body.reason, "revoked")
      await server.stop()
      server = null
      const revokedPort = await freePort()
      server = await startServer({ dataDir: persistData, port: revokedPort, mcpEnabled: "true" })
      const stillRevoked = await jsonRequest(`${server.base}${persistentSession.path}`)
      assert.equal(stillRevoked.status, 410)
      assert.equal(stillRevoked.body.reason, "revoked")
      const replacement = await jsonRequest(`${server.base}/api/agent/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ persistent: true, replace: true, projectId: persistProject.id }),
      })
      assert.equal(replacement.status, 200)
      assert.equal(replacement.body.persistent, true)
      assert.notEqual(replacement.body.token, persistentSession.token)
      await server.stop()
      server = null
      check("persistent link survives server restart, stays revoked after restart, and regenerates")
    } finally {
      if (server) await server.stop().catch(() => {})
      server = null
      await rm(persistData, { recursive: true, force: true })
    }

    // Short TTL and tool timeout behaviour, on a dedicated server.
    const shortData = await mkdtemp(path.join(os.tmpdir(), "pcb-editor-agent-test-"))
    try {
      const timeoutPort = await freePort()
      server = await startServer({
        dataDir: shortData,
        port: timeoutPort,
        mcpEnabled: "1",
        extraEnv: { AGENT_SESSION_TTL_MS: "5000", AGENT_TOOL_TIMEOUT_MS: "150" },
      })
      const timeoutBase = server.base
      const timeoutProject = await callTool(timeoutBase, "create_project", { name: "Timeout Board" })
      const timeoutSession = (await jsonRequest(`${timeoutBase}/api/agent/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: timeoutProject.id }),
      })).body
      const timedOut = await fetch(`${timeoutBase}/agent/${timeoutSession.token}/tools/get_design`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      assert.equal(timedOut.status, 504)
      assert.equal(typeof (await timedOut.json()).error, "string")
      await server.stop()
      server = null
      check("agent tool call times out when the editor does not answer")

      const expiryPort = await freePort()
      server = await startServer({
        dataDir: shortData,
        port: expiryPort,
        mcpEnabled: "true",
        extraEnv: { AGENT_SESSION_TTL_MS: "300", AGENT_TOOL_TIMEOUT_MS: "5000" },
      })
      const expiryBase = server.base
      const expirySession = (await jsonRequest(`${expiryBase}/api/agent/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: timeoutProject.id }),
      })).body
      await sleep(120)
      const extended = (await jsonRequest(`${expiryBase}/api/agent/sessions/${expirySession.id}/heartbeat`, { method: "POST" })).body
      assert.ok(extended.expiresAt > expirySession.expiresAt)
      await sleep(220)
      // Still alive because the heartbeat refreshed the TTL.
      assert.equal((await jsonRequest(`${expiryBase}${expirySession.path}`)).status, 200)
      const expiringCall = fetch(`${expiryBase}/agent/${expirySession.token}/tools/get_design`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
      const expiryResponse = await expiringCall
      assert.equal(expiryResponse.status, 410)
      assert.equal((await expiryResponse.json()).reason, "expired")
      const expiredRoot = await jsonRequest(`${expiryBase}${expirySession.path}`)
      assert.equal(expiredRoot.status, 410)
      assert.equal(expiredRoot.body.reason, "expired")
      const expiredProject = await jsonRequest(`${expiryBase}/agent/${expirySession.token}/project`)
      assert.equal(expiredProject.status, 410)
      assert.equal(expiredProject.body.reason, "expired")
      await server.stop()
      server = null
      check("agent session TTL expiry ends access and pending calls")
    } finally {
      await rm(shortData, { recursive: true, force: true })
    }

    // DigiKey health/status with both credentials present never expose the secret.
    const configuredData = await mkdtemp(path.join(os.tmpdir(), "pcb-editor-digikey-host-test-"))
    try {
      const configuredPort = await freePort()
      const secret = "digikey-host-test-secret-value"
      server = await startServer({
        dataDir: configuredData,
        port: configuredPort,
        mcpEnabled: "false",
        extraEnv: { DIGIKEY_CLIENT_ID: "host-test-id", DIGIKEY_CLIENT_SECRET: secret },
      })
      const configuredHealth = await jsonRequest(`${server.base}/api/health`)
      assert.equal(configuredHealth.status, 200)
      assert.equal(configuredHealth.body.digikeyConfigured, true)
      assert.ok(!JSON.stringify(configuredHealth.body).includes(secret))
      const configuredStatus = await jsonRequest(`${server.base}/api/digikey/status`)
      assert.equal(configuredStatus.status, 200)
      assert.equal(configuredStatus.body.configured, true)
      assert.equal(configuredStatus.body.tokenCached, false)
      assert.ok(!JSON.stringify(configuredStatus.body).includes(secret))
      assert.ok(!server.logs().includes(secret))
      await server.stop()
      server = null
      check("health reports digikeyConfigured true with env credentials and never exposes the secret")
    } finally {
      if (server) await server.stop().catch(() => {})
      server = null
      await rm(configuredData, { recursive: true, force: true })
    }

    console.log(`\n${checks.length} checks passed`)
  } finally {
    if (server) await server.stop().catch(() => {})
    await rm(dataDir, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
