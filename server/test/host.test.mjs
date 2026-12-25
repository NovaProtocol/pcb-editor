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
    const waitForRequests = async (sessionId, after, count = 1, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs
      let last
      while (Date.now() < deadline) {
        last = await agentGet(`/api/agent/sessions/${sessionId}/requests?after=${after}`)
        if (last.status === 200 && last.body.requests.length >= count) return last
        await sleep(10)
      }
      return last
    }

    const missingProject = await agentPost("/api/agent/sessions", {})
    assert.equal(missingProject.status, 400)
    const unknownProject = await agentPost("/api/agent/sessions", { projectId: "no-such-project" })
    assert.equal(unknownProject.status, 404)
    const createdSession = await agentPost("/api/agent/sessions", { projectId: id })
    assert.equal(createdSession.status, 200)
    const agentSession = createdSession.body
    assert.ok(agentSession.id)
    assert.ok(agentSession.token)
    assert.equal(agentSession.path, `/agent/${agentSession.token}`)
    assert.deepEqual(agentSession.project, { id, name: "Test Board Renamed", description: "Replaced over MCP" })
    assert.equal(agentSession.readOnly, false)
    assert.ok(agentSession.expiresAt > Date.now())
    assert.ok(agentSession.ttlMs >= 250)
    check("agent session create validation and response")

    const heartbeat = await agentPost(`/api/agent/sessions/${agentSession.id}/heartbeat`)
    assert.equal(heartbeat.status, 200)
    assert.equal(heartbeat.body.status, "active")
    assert.equal(heartbeat.body.project.id, id)
    assert.ok(heartbeat.body.expiresAt >= agentSession.expiresAt)
    check("agent session heartbeat")

    const root = await agentGet(agentSession.path)
    assert.equal(root.status, 200)
    assert.equal(root.body.project.id, id)
    assert.equal(root.body.readOnly, false)
    assert.equal(root.body.scope.onlyProject, true)
    assert.equal(root.body.scope.readOnly, false)
    assert.match(root.body.scope.summary, new RegExp(id))
    assert.match(root.body.instructions, /POST \/tools\/read_guide \{"topic":"design"\}/)
    assert.equal(typeof root.body.expiresAt, "string")
    assert.ok(root.body.endpoints.some((e) => e.path.endsWith("/project")))
    assert.ok(root.body.endpoints.some((e) => e.path.endsWith("/tools")))
    const examplesText = root.body.examples.join("\n")
    assert.match(examplesText, /curl/)
    for (const name of ["look", "get_wiring", "search_parts", "run_checks", "get_design", "read_guide"]) assert.match(examplesText, new RegExp(name))
    assert.match(root.body.instructions, /project/i)
    const rootMarkdown = await agentGet(agentSession.path, { accept: "text/markdown" })
    assert.equal(rootMarkdown.status, 200)
    assert.match(rootMarkdown.headers.get("content-type") ?? "", /text\/markdown/)
    assert.match(rootMarkdown.body, /# Cherry Blossom temporary agent access/)
    const rootBadToken = await agentGet(`/agent/${"x".repeat(32)}`)
    assert.equal(rootBadToken.status, 401)
    check("agent root self-describing instructions and markdown")

    const projectRead = await agentGet(`${agentSession.path}/project`)
    assert.equal(projectRead.status, 200)
    assert.equal(projectRead.body.id, id)
    assert.equal(projectRead.body.revision, 4)
    assert.equal(projectRead.body.url, `/p/${id}`)
    const changesRead = await agentGet(`${agentSession.path}/changes?after=3`)
    assert.equal(changesRead.status, 200)
    assert.equal(changesRead.body.type, "batches")
    const toolsRead = await agentGet(`${agentSession.path}/tools`)
    assert.equal(toolsRead.status, 200)
    const toolNames = toolsRead.body.tools.map((t) => t.name)
    for (const name of ["look", "get_design", "get_wiring", "search_parts", "run_checks", "simulate", "update_project", "read_guide"]) assert.ok(toolNames.includes(name), `tool ${name} should be listed`)
    for (const name of ["list_projects", "create_project", "delete_project", "export_files"]) assert.ok(!toolNames.includes(name), `tool ${name} should not be listed`)
    const listedGuide = toolsRead.body.tools.find((t) => t.name === "read_guide")
    assert.equal(listedGuide.annotations.readOnlyHint, true)
    for (const t of toolsRead.body.tools) assert.ok(!("project_id" in (t.inputSchema.properties ?? {})), `${t.name} should strip project_id`)
    check("agent project read, changes and tool catalogue")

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
    const putConflict = await jsonRequest(`${base}${agentSession.path}/project`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 3, content: editedContent }),
    })
    assert.equal(putConflict.status, 409)
    const putProject = await jsonRequest(`${base}${agentSession.path}/project`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 4, content: editedContent, name: "Test Board via agent", description: "Agent edited" }),
    })
    assert.equal(putProject.status, 200)
    assert.equal(putProject.body.ok, true)
    assert.equal(putProject.body.revision, 5)
    const afterPut = await jsonRequest(`${base}/api/projects/${id}`)
    assert.equal(afterPut.body.revision, 5)
    assert.equal(JSON.parse(afterPut.body.content).project.name, "Test Board via agent")
    const otherRead = await jsonRequest(`${base}/api/projects/${otherId}`)
    assert.equal(JSON.parse(otherRead.body.content).project.name, "Other Board")
    check("agent project replace with validation, revision and project id scope")

    const adminCalls = ["list_projects", "create_project", "delete_project", "get_project", "replace_project", "export_files"]
    for (const name of adminCalls) {
      const refused = await startAgentTool(agentSession.token, name, {})
      assert.equal(refused.status, 403, `${name} should be refused with 403`)
      await refused.text()
    }
    const unknownTool = await startAgentTool(agentSession.token, "no_such_tool", {})
    assert.equal(unknownTool.status, 404)
    await unknownTool.text()
    const mismatchTool = await startAgentTool(agentSession.token, "get_design", { project_id: otherId })
    assert.equal(mismatchTool.status, 403)
    await mismatchTool.text()
    check("agent admin/unknown tools refused and other project rejected")

    const pendingDesign = startAgentTool(agentSession.token, "get_design", {})
    const pollOne = await waitForRequests(agentSession.id, 0)
    assert.equal(pollOne.status, 200)
    assert.equal(pollOne.body.requests.length, 1)
    const firstRequest = pollOne.body.requests[0]
    assert.equal(firstRequest.name, "get_design")
    assert.equal(firstRequest.args.project_id, id)
    const postResult = await agentPost(`/api/agent/sessions/${agentSession.id}/results/${firstRequest.id}`, { result: "PROJECT TEXT" })
    assert.equal(postResult.status, 200)
    const designResponse = await pendingDesign
    assert.equal(designResponse.status, 200)
    assert.deepEqual(await designResponse.json(), { result: "PROJECT TEXT" })
    const pollAfter = await agentGet(`/api/agent/sessions/${agentSession.id}/requests?after=${firstRequest.seq}`)
    assert.deepEqual(pollAfter.body.requests, [])
    const pendingLook = startAgentTool(agentSession.token, "look", { target: "schematic", detail: "normal" })
    const pollLook = await waitForRequests(agentSession.id, firstRequest.seq)
    assert.equal(pollLook.body.requests.length, 1)
    const lookRequest = pollLook.body.requests[0]
    assert.equal(lookRequest.name, "look")
    assert.equal(lookRequest.args.target, "schematic")
    assert.equal(lookRequest.args.project_id, id)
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
    const pollGuide = await waitForRequests(agentSession.id, lookRequest.seq)
    assert.equal(pollGuide.body.requests.length, 1)
    const guideRequest = pollGuide.body.requests[0]
    assert.equal(guideRequest.name, "read_guide")
    assert.equal(guideRequest.args.topic, "design")
    assert.equal(guideRequest.args.project_id, id)
    const guideResult = await agentPost(`/api/agent/sessions/${agentSession.id}/results/${guideRequest.id}`, { result: "GUIDE TEXT" })
    assert.equal(guideResult.status, 200)
    const guideResponse = await pendingGuide
    assert.equal(guideResponse.status, 200)
    assert.deepEqual(await guideResponse.json(), { result: "GUIDE TEXT" })
    check("agent read_guide relays on the link")

    const pendingBeforeRevoke = startAgentTool(agentSession.token, "run_checks", {})
    const revokePoll = await waitForRequests(agentSession.id, lookRequest.seq)
    assert.equal(revokePoll.body.requests.length, 1)
    assert.equal(revokePoll.body.requests[0].name, "run_checks")
    const revoke = await agentPost(`/api/agent/sessions/${agentSession.id}/revoke`)
    assert.equal(revoke.status, 200)
    const revokedCall = await pendingBeforeRevoke
    assert.equal(revokedCall.status, 410)
    await revokedCall.text()
    assert.equal((await agentGet(agentSession.path)).status, 410)
    assert.equal((await agentGet(`${agentSession.path}/project`)).status, 410)
    assert.equal((await agentGet(`/api/agent/sessions/${agentSession.id}/requests?after=0`)).status, 410)
    assert.equal((await agentPost(`/api/agent/sessions/${agentSession.id}/heartbeat`)).status, 410)
    check("agent revoke ends token and fails pending calls")

    const badReadOnly = await agentPost("/api/agent/sessions", { projectId: id, readOnly: "yes" })
    assert.equal(badReadOnly.status, 400)
    const readOnlyResponse = await agentPost("/api/agent/sessions", { projectId: id, readOnly: true })
    assert.equal(readOnlyResponse.status, 200)
    const readOnlySession = readOnlyResponse.body
    assert.equal(readOnlySession.readOnly, true)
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
    assert.ok(!roRoot.body.endpoints.some((e) => e.method === "PUT" && e.path.endsWith("/project")))
    assert.match(roRoot.body.examples.join("\n"), /read_guide/)
    const roTools = await agentGet(`${readOnlySession.path}/tools`)
    assert.equal(roTools.status, 200)
    assert.equal(roTools.body.readOnly, true)
    const roNames = roTools.body.tools.map((t) => t.name).sort()
    assert.deepEqual(roNames, ["get_design", "get_wiring", "look", "read_guide", "run_checks", "search_parts", "simulate"])
    for (const t of roTools.body.tools) assert.equal(t.annotations.readOnlyHint, true, `${t.name} should be read-only`)
    const roProject = await agentGet(`${readOnlySession.path}/project`)
    assert.equal(roProject.status, 200)
    assert.equal(roProject.body.id, id)
    const roChanges = await agentGet(`${readOnlySession.path}/changes?after=4`)
    assert.equal(roChanges.status, 200)
    for (const name of ["update_project", "add_component", "remove_component", "connect", "layout_pcb"]) {
      const refused = await startAgentTool(readOnlySession.token, name, name === "update_project" ? { name: "Nope" } : {})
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

    const roDesign = startAgentTool(readOnlySession.token, "get_design", {})
    const roPoll = await waitForRequests(readOnlySession.id, 0)
    assert.equal(roPoll.body.requests.length, 1)
    const roDesignRequest = roPoll.body.requests[0]
    assert.equal(roDesignRequest.name, "get_design")
    assert.equal(roDesignRequest.args.project_id, id)
    assert.equal((await agentPost(`/api/agent/sessions/${readOnlySession.id}/results/${roDesignRequest.id}`, { result: "READ ONLY DESIGN" })).status, 200)
    const roDesignResponse = await roDesign
    assert.equal(roDesignResponse.status, 200)
    assert.deepEqual(await roDesignResponse.json(), { result: "READ ONLY DESIGN" })

    const roGuide = startAgentTool(readOnlySession.token, "read_guide", { topic: "design" })
    const roGuidePoll = await waitForRequests(readOnlySession.id, roDesignRequest.seq)
    assert.equal(roGuidePoll.body.requests.length, 1)
    const roGuideRequest = roGuidePoll.body.requests[0]
    assert.equal(roGuideRequest.name, "read_guide")
    assert.equal(roGuideRequest.args.topic, "design")
    assert.equal((await agentPost(`/api/agent/sessions/${readOnlySession.id}/results/${roGuideRequest.id}`, { result: "READ ONLY GUIDE" })).status, 200)
    const roGuideResponse = await roGuide
    assert.equal(roGuideResponse.status, 200)
    assert.deepEqual(await roGuideResponse.json(), { result: "READ ONLY GUIDE" })

    const roLook = startAgentTool(readOnlySession.token, "look", { target: "schematic" })
    const roLookPoll = await waitForRequests(readOnlySession.id, roGuideRequest.seq)
    assert.equal(roLookPoll.body.requests.length, 1)
    const roLookRequest = roLookPoll.body.requests[0]
    assert.equal(roLookRequest.name, "look")
    assert.equal((await agentPost(`/api/agent/sessions/${readOnlySession.id}/results/${roLookRequest.id}`, { result: "READ ONLY LOOK" })).status, 200)
    const roLookResponse = await roLook
    assert.equal(roLookResponse.status, 200)
    assert.deepEqual(await roLookResponse.json(), { result: "READ ONLY LOOK" })
    check("agent read-only session lists/runs read tools and refuses edits")

    const sessionOne = (await agentPost("/api/agent/sessions", { projectId: id })).body
    const sessionTwo = (await agentPost("/api/agent/sessions", { projectId: otherId })).body
    assert.equal((await agentGet(sessionOne.path)).status, 410)
    const otherRoot = await agentGet(sessionTwo.path)
    assert.equal(otherRoot.status, 200)
    assert.equal(otherRoot.body.project.id, otherId)
    const otherProject = await agentGet(`${sessionTwo.path}/project`)
    assert.equal(otherProject.status, 200)
    assert.equal(otherProject.body.id, otherId)
    assert.equal((await agentGet(sessionOne.path)).status, 410)
    assert.equal((await agentGet(`${sessionOne.path}/project`)).status, 410)
    assert.equal((await agentGet("/agent")).status, 401)
    assert.equal((await agentGet("/agent/")).status, 401)
    check("new session revokes old and only bound project is reachable")

    await jsonRequest(`${base}/api/projects/${otherId}`, { method: "DELETE" })
    assert.equal((await jsonRequest(`${base}/api/projects`)).body.length, 1)
    const persistedSession = (await agentPost("/api/agent/sessions", { projectId: id })).body
    assert.ok(persistedSession.token)
    check("other project cleanup and session for restart test")

    await server.stop()
    const port2 = await freePort()
    server = await startServer({ dataDir, port: port2, mcpEnabled: "true" })
    const base2 = server.base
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
    check("persistence across server restart (projects and model files)")

    const staleToken = await jsonRequest(`${base2}${persistedSession.path}`)
    assert.ok([401, 410].includes(staleToken.status), `agent session should not survive restart, got ${staleToken.status}`)
    const staleHeartbeat = await jsonRequest(`${base2}/api/agent/sessions/${persistedSession.id}/heartbeat`, { method: "POST" })
    assert.ok([404, 410].includes(staleHeartbeat.status))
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
      await expiryResponse.text()
      assert.ok([401, 410].includes((await jsonRequest(`${expiryBase}${expirySession.path}`)).status))
      assert.ok([401, 410].includes((await jsonRequest(`${expiryBase}/agent/${expirySession.token}/project`)).status))
      await server.stop()
      server = null
      check("agent session TTL expiry ends access and pending calls")
    } finally {
      await rm(shortData, { recursive: true, force: true })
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
