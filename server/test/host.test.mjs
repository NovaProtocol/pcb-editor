import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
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

async function startServer({ dataDir, port, mcpEnabled = "true" }) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      WEB_DIR,
      PORT: String(port),
      BIND: "127.0.0.1",
      MCP_ENABLED: mcpEnabled,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let logs = ""
  child.stdout.on("data", (chunk) => (logs += chunk.toString()))
  child.stderr.on("data", (chunk) => (logs += chunk.toString()))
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
    const port = await freePort()
    server = await startServer({ dataDir, port, mcpEnabled: "true" })
    const { base } = server

    const health = await jsonRequest(`${base}/api/health`)
    assert.equal(health.status, 200)
    assert.equal(health.body.status, "ok")
    assert.equal(health.body.mcpEnabled, true)
    check("health endpoint")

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
    assert.deepEqual(names, ["create_project", "delete_project", "get_project", "list_projects", "replace_project"])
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

    const builtinBytes = Buffer.from("glTF packaged builtin model bytes\n")
    const builtinId = createHash("sha256").update(builtinBytes).digest("hex")
    const builtinDir = path.join(WEB_DIR, "builtin-models")
    const builtinFile = path.join(builtinDir, `${builtinId}.glb`)
    const builtinDirExisted = await stat(builtinDir).then(() => true, () => false)
    await mkdir(builtinDir, { recursive: true })
    await writeFile(builtinFile, builtinBytes)
    try {
      const gotBuiltin = await fetch(`${base}/api/models/${builtinId}`)
      assert.equal(gotBuiltin.status, 200)
      assert.match(gotBuiltin.headers.get("content-type") ?? "", /gltf-binary|octet-stream/)
      assert.deepEqual(Buffer.from(await gotBuiltin.arrayBuffer()), builtinBytes)
    } finally {
      await rm(builtinFile, { force: true })
      if (!builtinDirExisted) await rm(builtinDir, { recursive: true, force: true })
    }
    check("packaged builtin model GET fallback")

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

    await server.stop()
    const port2 = await freePort()
    server = await startServer({ dataDir, port: port2, mcpEnabled: "true" })
    const base2 = server.base
    const persisted = await jsonRequest(`${base2}/api/projects/${id}`)
    assert.equal(persisted.status, 200)
    assert.equal(persisted.body.revision, 4)
    assert.equal(JSON.parse(persisted.body.content).project.description, "Replaced over MCP")
    const persistedModel = await fetch(`${base2}/api/models/${modelId}`)
    assert.equal(persistedModel.status, 200)
    assert.deepEqual(Buffer.from(await persistedModel.arrayBuffer()), modelBytes)
    const persistedKicad = await fetch(`${base2}/api/kicad-models/${kicadId}`)
    assert.equal(persistedKicad.status, 200)
    assert.deepEqual(Buffer.from(await persistedKicad.arrayBuffer()), kicadBytes)
    const persistedList = await callTool(base2, "list_projects", {})
    assert.equal(persistedList.length, 1)
    check("persistence across server restart (projects and model files)")

    const deleted = await callTool(base2, "delete_project", { id })
    assert.equal(deleted.ok, true)
    const missing = await jsonRequest(`${base2}/api/projects/${id}`)
    assert.equal(missing.status, 404)
    assert.equal((await jsonRequest(`${base2}/api/projects`)).body.length, 0)
    check("REST/MCP delete")

    await server.stop()
    for (const value of ["false", "0"]) {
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
