<p align="center">
  <a href="https://www.trycherryblossom.com">
    <img src="desktop/build/icon.svg" width="100" height="100" alt="Cherry Blossom app icon: a five-petal cherry blossom on white">
  </a>
</p>

<h1 align="center">Cherry Blossom: self-hosted web fork</h1>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <b>Open-source PCB design on your own server.</b><br>
  A browser schematic and PCB editor served by Node 24, with projects stored on the server,<br>
  a persistent agent link for the agent you run yourself, and an optional legacy MCP endpoint (off by default).<br>
  Import KiCad, Altium and EAGLE; export Gerbers, KiCad, Altium and STEP.
</p>

> [!NOTE]
> **This repository is a self-hosted web fork of Cherry Blossom.**
> Start with [Self-hosting (web)](#self-hosting-web), then give your own agent access to the editor with the [Persistent agent link](#persistent-agent-link).
> **Not in this self-hosted fork:** hosted Sakura, managed AI sign-in, accounts, cloud projects or sharing, supplier LCSC lookups, or an always-on server-side tool runner. The desktop Electron app in `desktop/` and the hosted app at trycherryblossom.com are upstream Cherry Blossom; their sections below are kept for reference and are not part of this self-hosted stack.

<p align="center">
  <sub>Upstream desktop downloads:
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg">macOS (Apple silicon)</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg">macOS (Intel)</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-x64.exe">Windows</a> ·
  <a href="https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-linux-x86_64.AppImage">Linux</a>
  </sub>
</p>

<p align="center">
  Rather not install anything? Upstream also runs <a href="https://www.trycherryblossom.com/app"><b>Cherry Blossom in your browser</b></a> with its hosted <b>Sakura</b> agent; this self-hosted fork uses the persistent agent link instead.
</p>

<br>

<p align="center">
  <img src="documentation/images/desktop-claude-code.png" alt="Upstream Cherry Blossom for desktop on macOS with Claude Code at work in the AI panel: asked to fix a decoupling warning on the ESP32 robot controller, it has placed C4 beside the motor driver, been refused a move that would short two nets, routed 2 connections and run the checks, which pass" width="100%">
  <br>
  <sub>Upstream desktop app screenshot: Claude Code in the AI panel, fixing the ESP32 robot controller's decoupling. The self-hosted fork serves the same editor in a browser and uses the persistent agent link below.</sub>
</p>

> [!NOTE]
> **One editor, upstream desktop and hosted browser.** Upstream Cherry Blossom runs as a desktop Electron app with projects as files on your computer, and at trycherryblossom.com where Sakura runs once you sign in with a Cherry Blossom account. This self-hosted fork keeps the editor in `src/` but replaces hosted Sakura, accounts and cloud projects with the Node server in `server/` and the projects it stores under `DATA_DIR`; its agent access is the [persistent agent link](#persistent-agent-link).

## Self-hosting (web)

This fork adds a small self-hosted web host to the editor: a browser SPA served by a Node 24 server that owns projects, user model files and KiCad's 3D library models on disk, with the REST API the editor uses, a persistent agent link for bringing your own agent to the editor, and an optional legacy MCP endpoint (disabled by default). It is intentionally minimal: no Electron, no built-in agent or managed sign-in, no hosted Sakura or managed AI, no supplier LCSC data or automatic part lookups (optional DigiKey lookups use credentials you provide), no cloud projects, accounts or sharing. The persistent agent link works with an agent you run yourself (curl, CLI or browser-based). Projects are plain Cherry Blossom project files stored under `DATA_DIR`, and projects, model files and fetched KiCad models survive a server restart. The server fetches KiCad 3D models from GitLab on first use and keeps them for offline drawing.

### Request security and allowed hosts/origins

The server validates every request before routing it:

- **Host allowlist (DNS-rebinding protection).** `Host` must name this machine: `localhost`, a loopback or private IPv4/IPv6 address (including `127.0.0.1`, `10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `::1`, ULA and link-local IPv6), or a `.local` name. Public or unknown host names are rejected with 403 unless listed in `ALLOWED_HOSTS` (comma-separated hostnames). Caddy preserves the browser's `Host` header by default, so `http://main-server.local:7095`, `192.168.x.x:7095` and `100.x.x.x:7095` work; set `ALLOWED_HOSTS` when serving through a public domain or an unusual reverse-proxy hostname.
- **Same-origin writes on `/api/*` and `/mcp`.** State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) are refused when `Origin` does not match the request `Host` (or an entry in `ALLOWED_ORIGINS`) or when `Sec-Fetch-Site: cross-site`. Same-origin browser requests and no-`Origin` curl/CLI requests are accepted. `ALLOWED_ORIGINS` is a comma-separated list such as `https://editor.lan`.
- **JSON Content-Type.** Routes that parse a JSON body require `Content-Type: application/json` (or a `+json` media type): `/api/projects` writes, `/api/agent/sessions` and results, and `/agent/<token>` `POST`/`PUT` calls. Bodyless agent calls (heartbeat, revoke) and the binary model upload `PUT /api/models/:id` are excluded.
- **No CORS on admin API.** `/api/*` intentionally has no CORS headers. The capability-token agent endpoints under `/agent/<token>/*` do support browser agents: `OPTIONS` preflight returns 204 without token validation, and responses carry `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS`, and `Access-Control-Allow-Headers: content-type, accept, authorization` with no credentials. The token itself is the bearer capability.
- **Containers.** Only Caddy publishes a host port (`7095`). Port `7096` is internal to the Docker network and is not published; do not expose it directly.

### Docker

```sh
docker compose up -d --build
```

Open `http://127.0.0.1:7095/`. The stack has two services: `app` (`pcb_editor_app`, the Node server on 7096, data in the `pcb_editor_data` volume mounted at `/data`) and `caddy` (`pcb_editor_caddy`, publishing the host port and proxying to `pcb_editor_app:7096`).

| Variable | Default | Meaning |
|---|---|---|
| `PCB_EDITOR_BIND` | `0.0.0.0` | Host address Caddy publishes the port on |
| `PCB_EDITOR_PORT` | `7095` | Host port for the web editor, REST API and MCP |
| `MCP_ENABLED` | `false` | Set to `true` or `1` to enable the legacy `/mcp` endpoint (off by default); the web editor's persistent agent link is unaffected |
| `DIGIKEY_CLIENT_ID` | empty | Optional DigiKey API client id; process env only, set real values in Dockhand env, never commit |
| `DIGIKEY_CLIENT_SECRET` | empty | Optional DigiKey API client secret; process env only, set real values in Dockhand env, never commit |
| `AGENT_SESSION_TTL_MS` | `40000` | Lifetime of a legacy temporary agent session after the last editor check-in (ms, 250-300000); persistent links do not expire |
| `AGENT_TOOL_TIMEOUT_MS` | `60000` | How long an agent tool call waits for the open editor to answer (ms, 50-300000) |
| `ALLOWED_HOSTS` | empty | Comma-separated extra Host names allowed (public or reverse-proxy hostnames) |
| `ALLOWED_ORIGINS` | empty | Comma-separated extra browser Origins trusted for state-changing `/api/*` and `/mcp` requests |

`.env.example` documents the compose-time variables; compose reads them from the shell, not a `.env` file.

### Server environment

| Variable | Default | Meaning |
|---|---|---|
| `DATA_DIR` | `/data` | Persistent directory: `projects/<id>.json`, `models/<sha256>`, `projects-index.json`, `agent-links.json` (persistent agent links and revoked token hashes), `kicad-models/<release>/<Library>.3dshapes/<file>.step`, `kicad-models-state.json` and `digikey/cache.sqlite` (SQLite DigiKey cache: products, searches, raw responses, aliases, OAuth token only with no client secret, and datasheet PDFs; legacy `digikey/` files are migrated once and left untouched) |
| `PORT` | `7096` | App listen port (internal, behind Caddy) |
| `BIND` | `0.0.0.0` | App listen address |
| `WEB_DIR` | `web/dist` beside the bundle | Built SPA static files |
| `MCP_ENABLED` | `false` | Enable the legacy `/mcp` endpoint only when set to `true` or `1`; otherwise it returns 404 and startup logs that it is off. Persistent agent links are unaffected |
| `AGENT_SESSION_TTL_MS` | `40000` | How long a legacy temporary session lives after the last editor check-in (heartbeat/poll); clamped to 250-300000 ms; persistent links do not expire |
| `AGENT_TOOL_TIMEOUT_MS` | `60000` | How long an agent's tool call waits for the open editor to answer; clamped to 50-300000 ms |
| `ALLOWED_HOSTS` | empty | Comma-separated extra Host names allowed beyond localhost, loopback/private IPs and `.local` |
| `ALLOWED_ORIGINS` | empty | Comma-separated extra Origins allowed for state-changing `/api/*` and `/mcp` requests |
| `KICAD_MODELS_SYNC_INTERVAL_MS` | `86400000` | How often cached KiCad releases are checked against KiCad's GitLab tags (daily by default; useful for tests) |
| `PARTS_SEED_DIR` | `server/seed` beside the bundle | Directory whose `parts-repository.json` and `models/` seed a fresh parts repository (first start only; an existing repository is read as stored) |
| `DIGIKEY_CLIENT_ID` | empty | Optional DigiKey OAuth client id, read from process env by the DigiKey service only; cached reads still work when empty |
| `DIGIKEY_CLIENT_SECRET` | empty | Optional DigiKey OAuth client secret, read from process env by the DigiKey service only; never logged or written to disk |

Building and running without Docker:

```sh
npm ci --include=dev
npm run build:web
npm run build:server
DATA_DIR=/tmp/cherry-data PORT=7096 node server/dist/server.mjs
npm run test:server
```

`npm run test:server` starts the bundled server on a temporary data directory and port, checks the REST and MCP endpoints, the request guard (Host allowlist, cross-origin/cross-site rejection, JSON Content-Type and configurable `ALLOWED_HOSTS`/`ALLOWED_ORIGINS`), the agent bridge (independent sessions, persistent links across restarts, named 3D look views, tab-scoped project switches, project list/open/create controls, no-project 409s, CORS/OPTIONS preflight, end reasons, read-only scope, relayed tool results including images, expiry and timeout), the MCP default-off and explicit enable/disable switch, and persistence across a restart, and exits when done.

### KiCad 3D model cache and daily sync

The server keeps each KiCad library STEP file it fetches at `DATA_DIR/kicad-models/<release>/<Library>.3dshapes/<file>.step`, alongside metadata in `DATA_DIR/kicad-models-state.json`. Both model files and state are written atomically (temp file then rename). A cached file is served even if KiCad's GitLab is unreachable, concurrent requests for one model share a single fetch, and ids are validated against the KiCad model id rule so no path can escape the cache.

A daily check (once on startup if due, then every 24 hours) looks up the GitLab tag commit for each release present in the cache. The first check for a release only records its baseline commit, downloading nothing. Later checks do nothing for a release whose commit is unchanged; if the commit changed, only that release's cached files are revalidated with conditional requests using their stored ETags (`If-None-Match`): a 304 leaves the file as it is, and a 200 replaces just that file. Any error keeps the old file and leaves the release commit unadvanced so the next day's check retries it. Cached files are never pruned or deleted.

### DigiKey component pricing and datasheets

The server can cache DigiKey product data, price breaks and datasheet PDFs for parts linked in the shared parts repository. `DIGIKEY_CLIENT_ID` and `DIGIKEY_CLIENT_SECRET` are read from the process environment only; real values belong in Dockhand env for the `pcb-editor` stack and are never committed. Without them the server still starts, serves cached data and returns `503` with code `not_configured` for cache misses and explicit rechecks.

The cache lives in one SQLite database at `DATA_DIR/digikey/cache.sqlite` (mode `0600`, WAL, `busy_timeout = 5000`, `synchronous = NORMAL`): tables hold normalized products, searches, raw upstream responses, aliases, datasheet PDF bytes addressed by SHA-256, and the OAuth token only (never `DIGIKEY_CLIENT_SECRET`). `CachedDigiKeyProduct.datasheet.cachePath` is `digikey/cache.sqlite#datasheets/<sha256>.pdf`; agent datasheet reads report `storagePath` at the database file with `sha256` alongside. On first open, legacy JSON and PDF files under `DATA_DIR/digikey/` are imported once in a single transaction and left untouched. If the database is corrupt it is renamed to `cache.sqlite.corrupt-<timestamp>` and a fresh empty cache is created. Entries do not expire automatically; a normal read uses the cache first and only a cache miss or explicit `recheck` calls DigiKey. Concurrent identical lookups share one upstream request. A failed refresh keeps the old cached product or PDF and returns stale data with a warning; datasheet downloads use conditional requests and never block saving product pricing.

The editor Fabrication tab shows a Component cost section when the host provides the DigiKey source: a per-project board count (separate from PCBWay's board quantity select), component cost per board and for the batch, found/missing status, a missing-lines list, **Recheck all on DigiKey** and **Save and link board parts**. Missing and custom-priced lines show their unit price with `Custom` when manually priced, an inline **Set price ($)** input (non-negative decimal USD, committed on blur or Enter, empty clears `props.price`) and an **Exclude from BOM** button; both apply to every component of that BOM line in one undoable project edit. A manual `props.price` overrides DigiKey pricing, even when a linked product has no qty-1 break, and `props.excludeFromBom` set to `1`, `true` or `yes` (case-insensitive) removes the component from the BOM and Component cost while it stays on the schematic and board. Parts added or updated in the repository through the dialog or PartEditor open the shared add/update form: it searches DigiKey as you type (debounced, abortable), shows candidates when ambiguous, pre-fills MPN, manufacturer, description, package and datasheet URL while keeping existing non-empty values with a per-field replace action, previews the DigiKey part, cached datasheet PDF, product URL, stock and price, and saves the spec and server-verified link in one request under a stable entry id. Legacy unlinked entries can still save without a DigiKey link. Repository rows link a part by DigiKey part number or MPN, choose among ambiguous candidates, recheck or unlink it, and open its source. **Link all with MPN** relinks unlinked repository entries (statuses linked, already, ambiguous, not found, no MPN, failed); when one exact MPN has several DigiKey packaging variants batch relink picks one deterministically (single-unit break quantity <= 1, lowest price at that break, highest stock, part number; else smallest first break quantity then the same order), and after resolving a search result it also reads the productdetails `ProductVariations` response cache-first (no extra productdetails call), switches to the preferred variation before caching the product, raw response and aliases for the requested and preferred part numbers, and caches that variation's price breaks; manual links and product reads keep honouring the requested part number, while a manual ambiguous link still returns the candidates. `package` comes only from the `Package / Case` parameter (null when DigiKey omits it); the carrier type from `PackageType.Name` is exposed separately as `packaging` and shown in the form, so relink never writes Bag, Box, Bulk or Tube into `spec.props.package`. **Save and link board parts** saves project parts missing from the repository under their own id and links them. Component cost resolves a board part to a repository entry by exact id first, then by a unique normalized MPN; when no repository entry matches and a BOM line carries a non-empty `mpn` (for example built-in JST connectors), it resolves through cached DigiKey search (`q=<mpn>&limit=25`, no recheck): exact case-insensitive MPN matches are filtered, the preferred packaging variant is chosen with the same policy as batch relink, and that product is loaded cache-first. Such a line is priced like a linked part and Component cost shows a small "DigiKey by MPN" hint; the client store caches the lookup so rerenders do not refetch and the server cache keeps it to one upstream lookup ever. Generic passives without an MPN stay unlinked and not counted. PartEditor and LibraryPanel rows show a DigiKey source button for linked repository parts.

MPN matching for repository resolution, batch relink and by-MPN pricing normalizes both sides (trim, lowercase, remove parenthetical/bracketed suffix groups such as `(LF)(SN)` or `(RoHS)`, collapse whitespace), so `B5B-PH-K-S(LF)(SN)` matches DigiKey's `B5B-PH-K-S` while different base MPNs and extra hyphen suffixes such as `-DK` do not match. The `bom.csv` (standalone export, fabrication zip and agent `export_files`) has 13 columns: `Designators,Quantity,Batch Qty,Value,Footprint,Properties,MPN,DigiKey PN,Unit Price (USD),Line Cost / Board (USD),Line Cost / Batch (USD),DigiKey Status,Description`. Linked repository lines and lines resolved by MPN through cached DigiKey search use the same resolution as Component cost and the same `priced` status (no separate status) with `DigiKey PN` filled and price breaks applied at `Batch Qty`; unlinked or unpriced lines stay blank and say `unlinked`, `missing` or `no price`. Lines with a valid `props.price` are priced at `Quantity * boardCount * props.price` with the same rounding, use `custom` status, leave `DigiKey PN` empty, keep `price` in Properties and count as priced in the summary rows. Components with a truthy `props.excludeFromBom` (`1`, `true` or `yes`, case-insensitive) are left out of `bomLines`, `bom.csv`, Component cost and the fabrication zip's BOM while staying on the schematic and board. Two summary rows follow the data: `TOTAL COMPONENT COST (<boards> boards)` and `COMPONENT COST PER BOARD`.

### Shared parts repository

The web host keeps a shared parts repository: parts and their 3D models that every project on the server can search and place. It lives under `DATA_DIR` as `parts-repository.json` (part definitions, footprints, symbols, model assignments and mount variants) with model files under `models/<sha256>`. On first start with an empty data directory the server copies the bundled seed (`server/seed`, also in the image) into `DATA_DIR`: 20 parts missing from KiCad's 3D library and the built-in library, such as the radial 2.5 mm capacitor, trimmer potentiometer, CR2032 holder, micro-USB B receptacle, EG1218 slide switch, DC barrel jack, electrolytic capacitor, 5 mm and 5.08 mm screw terminals, SSOP-24 package, and the Arduino Nano, ESP32 DevKit V1, ESP32-DevKitC, WeMos D1 Mini and XIAO ESP32C3 boards with their models and mount variants (26 GLBs in all). The seed is a starting point only: later restarts read the stored repository, so added, edited or removed parts persist and are never overwritten or pruned by the seed.

In the editor, the Parts panel has a **Parts repository** button showing its count and opening a dialog to place or remove repository parts and add or update them from the project's own parts. Repository parts also appear in the library list under **Parts repository** and in `search_parts`. Placing one copies the part, footprint, model and mount variants into the project, so the project keeps working from its own copy if the repository entry later changes; a project's own model assignment still takes priority. The Part editor saves the current part (with its edits and model) into the repository with **Save to repository**.

A part can carry an optional mount (`pins_over`, `female_socket` or `ic_socket`) for a mounted variant of its model; its model file is drawn in the mounted pose as authored, and the unmounted model still resolves as before. The six module boards include mounted variants on pin headers and on a female socket. The part editor and Inspector also offer the mounting modes directly: pins under (the default), pins over (flipped and seated on the board top), on a 2.54 mm female socket, and on a DIP IC socket (DIP footprints only). Socket strips and IC socket rails are procedural 3D-view geometry, while the mount's placement applies to the 3D view, PNG renders, STEP and KiCad/Altium exports alike.

#### Parts repository REST API

| Method and path | Purpose |
|---|---|
| `GET /api/parts` | List repository entries (`id`, `spec`, `footprints`, `symbols`, `model`, `mountModels`, timestamps) |
| `POST /api/parts` | Save a new entry from its JSON definition; 201 with the stored entry; 400 on invalid data |
| `GET /api/parts/:id` | Read one entry; 404 when absent |
| `PUT /api/parts/:id` | Save or replace one entry (`:id` must match the entry id); the referenced model file must already be uploaded |
| `DELETE /api/parts/:id` | Remove one entry from the repository (projects keep their own copies); 404 when absent |
| `PUT /api/models/:id` | Upload raw model bytes under their lowercase hex SHA-256 id; the server verifies the hash |
| `GET /api/models/:id` | Download model bytes stored under `DATA_DIR/models/<id>`; 404 when absent |

### Parts library and connectors

The built-in library has 260 parts, 236 of them connectors: single-row and dual-row male pin headers, female headers/sockets, ISP and GPIO headers, DIP IC sockets in narrow 7.62 mm and wide 15.24 mm rows, JST PH, XH, SH, GH and EH wire-to-board connectors in vertical and right-angle versions, Qwiic / STEMMA QT, USB-C and Micro-USB B receptacles, a DC barrel jack, a microSD socket, screw terminals, and Phoenix MKDS, PT, MC and MSTBA terminal blocks. Models and footprints exist where the shared parts repository or KiCad's library supply them; import KiCad parts or use the Generic IC builder below for anything else. Search covers series names, pin counts, values/packages and terms such as `female header`, `ic socket` and `holder`.

### Generic IC builder

The Parts panel has a built-in Generic IC builder for chips the library does not hold. It offers common packages grouped by family (DIP narrow and wide, SOIC, SSOP, TSSOP, QFN, DFN, TQFP/QFP, SOT-23, SOT-223 and TO-220) and a custom footprint mode that checks the footprint's pads number 1..N one-to-one with the pins. The dialog takes an optional Value or MPN and optional comma-separated pin names (default 1..N), previews the box symbol and pad match, and adds a project part with one placed component in a single undo step. Catalog footprints that KiCad 10.0.7 has a 3D model for are drawn with it; DIP-40 narrow and DFN-28/36/40/48 are still offered and work without a model.

### REST API

All paths are relative to the site root (for example `http://127.0.0.1:7095`). JSON bodies are UTF-8; project content is a full Cherry Blossom project file string.

| Method and path | Purpose |
|---|---|
| `GET /api/health` | `{"status":"ok","mcpEnabled":false,"digikeyConfigured":false}` by default; `mcpEnabled` is true only when `MCP_ENABLED` is enabled and `digikeyConfigured` when both DigiKey env credentials are set (never the credentials) |
| `GET /api/projects` | List project summaries, newest first |
| `POST /api/projects` | Create from `{"record": ProjectRecord, "dates"?: {"createdAt": number, "updatedAt": number}}`; returns `{"id", "revision"}` |
| `GET /api/projects/:id` | Load a project: `{"id", "content", "revision", "formatVersion", "createdAt", "updatedAt"}` |
| `POST /api/projects/:id/push` | Apply an `OutgoingBatch` (`clientId`, `batch`, `changes`, `formatVersion`, `componentCount`); returns a `PushOutcome` |
| `PUT /api/projects/:id` | Replace a project from `{"baseRevision", "record"}`; returns a `SaveOutcome` (409 on revision conflict) |
| `GET /api/projects/:id/changes?after=N` | Batches after revision `N`, or `{"type":"reset"}`, `{"type":"gone"}` or null |
| `DELETE /api/projects/:id` | Delete a project |
| `GET /api/parts` | List the shared parts repository (also see **Shared parts repository** above) |
| `POST /api/parts` | Save a new repository part from its JSON entry; 201 with the stored entry |
| `GET /api/parts/:id` | Read one repository part; 404 when absent |
| `PUT /api/parts/:id` | Save or replace one repository part (`:id` must match) |
| `DELETE /api/parts/:id` | Remove one repository part; 404 when absent |
| `PUT /api/models/:id` | Store raw model bytes under their lowercase hex SHA-256 id; the server verifies the hash |
| `GET /api/models/:id` | Download stored model bytes from `DATA_DIR/models/<id>`; 404 when absent |
| `GET /api/digikey/status` | Read-only DigiKey cache status: `configured`, `tokenCached`, `tokenExpiresAt`, cache counts and `lastError`; never returns tokens or secrets |
| `GET /api/digikey/search?q=<query>&limit=<n>&recheck=<bool>` | Search the cached DigiKey catalogue; cache hits make no upstream request, `recheck=true` forces one |
| `GET /api/digikey/parts/:pn?recheck=<bool>` | Read one cached DigiKey product with package, packaging, footprint hint, dimensions, price breaks and datasheet metadata; `recheck=true` forces a refresh |
| `POST /api/digikey/parts/:pn/recheck` | Force a single product refresh by DigiKey part number |
| `POST /api/digikey/recheck` | Recheck a batch of repository links from `{"repositoryPartIds": [...], "partNumbers"?: [...]}`; unlinked parts make no upstream call |
| `GET /api/digikey/datasheets/:sha256.pdf` | Serve a cached datasheet PDF with immutable cache headers; 404 when not cached |
| `POST /api/parts/:id/digikey` | Link a repository part to DigiKey from `{"query"}`, `{"partNumber"}` or `{"recheck": true}`; optional `entry` saves that validated repository entry in the same write with a server-built verified link under a stable id (64 MB JSON body limit); 409 with `candidates` when ambiguous |
| `POST /api/parts/:id/digikey/recheck` | Recheck one linked repository part and update its cached product and link metadata |
| `DELETE /api/parts/:id/digikey` | Unlink a repository part from DigiKey without deleting cached products or PDFs |
| `POST /api/parts/relink` | Batch link repository entries by trimmed `spec.props.mpn` (body `{"ids"?: string[]}`, max 100, concurrency 2); returns per-entry statuses `linked`/`already`/`ambiguous`/`not_found`/`no_mpn`/`failed` with counts and candidates |
| `POST /api/parts/relink-board` | Save missing project parts with an MPN under their own stable ids (`{"projectId"}`; skips built-in ids and existing same-MPN entries) and run the MPN relink pass on them; returns `saved`, `savedIds`, `results` and counts |
| `GET /api/kicad-models/status` | Read-only JSON: `lastCheckAt`, `lastSuccessAt`, `lastError`, total `cachedCount`/`cachedBytes`, and per-release `refCommit`, `checkedAt`, `cachedCount`, `cachedBytes` |
| `GET /api/kicad-models/:release/:Library.3dshapes/:file.step` | Serve a KiCad 3D library STEP model from the cache, fetching and caching it once on a miss; 400 invalid id, 404 not in KiCad's library, 502/504 upstream failure |

```sh
curl -s http://127.0.0.1:7095/api/health
curl -s http://127.0.0.1:7095/api/projects

# create a project (content is a project file JSON string; MCP create_project makes one too)
curl -s -X POST http://127.0.0.1:7095/api/projects \
  -H 'content-type: application/json' \
  --data-binary '{"record":{"name":"LED blinker","description":"","componentCount":0,"formatVersion":9,"content":"{\"format\":\"cherryblossom.project\",\"version\":9,\"project\":{\"name\":\"LED blinker\"}}"}}'

curl -s http://127.0.0.1:7095/api/projects/<id>

# push a batch of edits
curl -s -X POST http://127.0.0.1:7095/api/projects/<id>/push \
  -H 'content-type: application/json' \
  --data-binary '{"clientId":"curl","batch":1,"changes":[],"formatVersion":9,"componentCount":0}'

# replace the whole file at a known revision
curl -s -X PUT http://127.0.0.1:7095/api/projects/<id> \
  -H 'content-type: application/json' \
  --data-binary @replace-body.json

# delete
curl -s -X DELETE http://127.0.0.1:7095/api/projects/<id>

# 3D model files, addressed by the SHA-256 of their bytes
sha256sum model.step
curl -s -X PUT --data-binary @model.step http://127.0.0.1:7095/api/models/<sha256>
curl -s http://127.0.0.1:7095/api/models/<sha256> -o model.step

# shared parts repository (seeded on first boot; add a part after uploading its model)
curl -s http://127.0.0.1:7095/api/parts
curl -s http://127.0.0.1:7095/api/parts/radial_capacitor_2_5_mm-s1ifu3

# KiCad 3D library models, cached by the server on first fetch
curl -s http://127.0.0.1:7095/api/kicad-models/status
curl -s http://127.0.0.1:7095/api/kicad-models/10.0.7/Resistor_SMD.3dshapes/R_0603_1608Metric.step -o R_0603.step
```

### MCP endpoint

`POST /mcp` speaks MCP Streamable HTTP with stateless JSON responses, so it works with no browser open. It uses the same project store as the editor. The tools are:

- `list_projects` - list projects on the server
- `get_project` - read one project's full file by id
- `create_project` - create an empty project from a name and description, or from a supplied full project file
- `replace_project` - save a full project file over an existing project, optionally checking `baseRevision`
- `delete_project` - delete a project by id
- `search_digikey_parts` - search the cached DigiKey catalogue by part number, MPN or keywords; cache-first, `recheck` forces one upstream search
- `get_digikey_part` - read one cached DigiKey product by part number, MPN or repository part id, including package, packaging, footprint hint, dimensions, price breaks and datasheet path
- `read_digikey_datasheet` - extract text from a cached datasheet PDF one page at a time; reads only the cache and never fetches upstream

```sh
curl -s http://127.0.0.1:7095/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  --data-binary '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

curl -s http://127.0.0.1:7095/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  --data-binary '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_project","arguments":{"name":"LED blinker"}}}'
```

The legacy `/mcp` endpoint is off by default: `/mcp` returns 404 and the server logs `MCP endpoint disabled` at startup. Set `MCP_ENABLED=true` (or `1`) to enable it; the REST API and web editor keep working either way.

### Persistent agent link

The web editor can hand an agent a persistent link to the editor and its project tools. Click **Agents** in the top bar of the editor or the home/projects page (or press `Ctrl+L`), copy the link or prompt, and give it to the agent. Opening it from the home page works before any project is open: the agent can list projects, open an existing one or create a new blank project and land in the editor with the popover still open. The top-bar control shows a link icon and a sharing state while a link exists, and opens a top-bar anchored popover without taking the Project or Parts left column. There is no account, API key, MCP client setup or server-side credential for this path; the link itself is the capability.

- **Saved on the server until regenerated or revoked.** The link is stored (as a token hash and link metadata) in `DATA_DIR/agent-links.json`. It survives closing the Agents popover, closing or reloading the editor tab, and restarting the server. The browser saves the link in local storage and reattaches automatically when the editor page loads, so the same URL keeps working. **Regenerate link** replaces it and invalidates the old token; **Revoke link** ends it. Each link is server-wide rather than per-tab, and the editor tab it is attached to reports the currently open project id and role. Switching projects or opening another project does not end the link.
- **Project tools run in the open editor tab.** While the editor page is open it polls for tool calls and runs them with the editor's own tools, so `look` draws real schematic, PCB and 3D pictures and edits land in the project. If the tab is closed, the link stays valid and the server holds a project tool call for up to about a minute waiting for the tab to reconnect; a call that is still unanswered returns 504. Reopening the editor page reattaches the same link and processes any still-waiting call.
- **Look at the board from named 3D views.** `look` (and the agent's `GET|POST /agent/<token>/look` shortcut or `POST /tools/look`) accepts `target: "3d"` with `view`: `home`, `three-quarter`, `top`, `bottom`, `front`, `back`, `left`, `right`, `front-left`, `front-right`, `back-left`, `back-right`. `front` is the -Y side, `back` +Y, `left` -X, `right` +X; the four corners are elevated views. Each returns text numbers plus base64 PNG/JPEG `images`. `GET /agent/<token>/views` lists the names.
- **Direct preview endpoints.** `GET /agent/<token>/look?target=3d&view=front-right&detail=high` or `POST /agent/<token>/look` with the `look` tool arguments returns the picture and numbers directly, without constructing a tool call.
- **Works with browser-based agents too.** `/agent/<token>/*` sends CORS headers and answers `OPTIONS` preflight with 204 (no token validation, no credentials; the link token is the bearer capability), so a browser-based or extension agent can call it with `fetch`. Admin `/api/*` routes have no CORS headers.
- **Follows the open editor tab.** The link is session/tab-scoped, not bound to one project. It can list projects, open an existing project, or create a new blank project live in the tab through the editor's own storage, and works on whichever project is then open. Project-scoped endpoints and tools act only on the currently open project and return 409 when none is open; no endpoint reads or writes a project that is not open in the tab. Tool calls bind `project_id` to the current project and refuse another id. Delete, export, `get_project` and `replace_project` tools are not part of the link; rename and description changes go through `update_project`, while `GET`/`PUT /project` read or replace the currently open project's file.
- **Shared parts repository too.** It can read the shared parts repository and, on a writable link, upload model files, add, update or remove repository parts, or call `save_part_to_repository` with a project part id.
- **Limited to your access.** When the open project is view-only for you, the session is read-only: `GET /tools` lists only `list_projects`, `read_guide`, `get_design`, `get_wiring`, `search_parts`, `run_checks`, `simulate`, `look`, `search_digikey_parts`, `get_digikey_part` and `read_digikey_datasheet`. Opening or creating projects, editing, renaming, project replacement, repository writes and model uploads return 403.
- **Runs the editor's own project tools in the browser.** While the editor page is open, it executes the agent's tool calls with the same tools the editor uses. Project list/open/create controls are relayed to the same tab. Results (text plus any base64 images) go back to the waiting HTTP request. Unknown, admin and out-of-scope tools are refused; a tool call that isn't answered in time returns 504.
- **Self-describing link.** `GET /agent/<token>` returns JSON (or Markdown with `Accept: text/markdown`) listing the current open project (or none), scope, expiry, endpoints and `curl` examples. `GET /agent/<token>/tools` lists the available tools and their arguments; `project_id` is filled in automatically for project-scoped tools.

Session API used by the page (same origin, no auth beyond possession of the session id; the agent never sees the session id):

| Method and path | Purpose |
|---|---|
| `POST /api/agent/sessions` | Start a session for optional `projectId` (string or null), `project` (`{"id","name","description","readOnly"?} | null`), `readOnly` (boolean), and `persistent` (boolean, optional). `persistent: true` saves the link until revoked or replaced (`replace: true` regenerates it; a second persistent link without `replace` returns 409); returns `{"id","token","path","project","readOnly","persistent","expiresAt","ttlMs"}`. Without `persistent`, legacy temporary tab sessions still work and expire after `AGENT_SESSION_TTL_MS` (up to 64 live sessions) |
| `GET /api/agent/links/current` | Read metadata for the active persistent link (`id`, `readOnly`, current project, `editorConnected`, activity) without returning its token; `DELETE` revokes it |
| `POST /api/agent/sessions/:id/heartbeat` | Refresh expiry, optionally sync `projectId` (string or null), `project` and `readOnly` (boolean), and return status/activity |
| `GET /api/agent/sessions/:id/requests?after=N` | Refresh expiry, optionally sync `projectId`/`readOnly` query parameters, and list pending tool calls after sequence `N` |
| `POST /api/agent/sessions/:id/results/:requestId` | Answer a pending tool call or relay request with `{"result", "isError"?, "images"?, "projectId"?, "project"?, "readOnly"?}` (the project fields sync the current tab state) |
| `POST /api/agent/sessions/:id/revoke` | End the session and fail pending calls |

Agent API (the link token; unknown token 401, ended/revoked/expired link 410, no open project on project-scoped endpoints 409):

| Method and path | Purpose |
|---|---|
| `GET /agent/:token` | Self-describing instructions, scope, expiry, endpoints, examples and tool guidance |
| `GET /agent/:token/projects` | List projects in the open editor tab (relayed list_projects control) |
| `POST /agent/:token/projects` | Create a new blank project in the tab's storage and open it live from optional `{"name", "description"}`; 201 with `{"ok", "project", "url"}`; 403 on a read-only link. Aliases: `POST /projects/create`, `POST /projects/new`, `POST /new` |
| `POST /agent/:token/projects/open` | Open an existing project live in the tab from `{"id"}` or `{"projectId"}`; 200 with `{"ok", "project", "url"}`; 403 on a read-only link. Alias: `POST /open` |
| `GET /agent/:token/project` | Read the currently open project's stored file and revision; 409 when none is open |
| `PUT /agent/:token/project` | Replace the currently open project from `{"baseRevision"?, "content"}` or `{"baseRevision"?, "record"}`; 409 on conflict or no open project; 403 on a read-only link |
| `GET /agent/:token/changes?after=N` | Poll changes to the currently open project after revision `N`; 409 when none is open |
| `GET /agent/:token/views` | List the named 3D camera views and preview examples |
| `GET /agent/:token/look` | See the design directly with query arguments (`target=schematic|pcb|3d`, `view=<named 3D view>`, `side`, `refs`, `layers`, `detail`, `sheet`); returns the same result and base64 images as the `look` tool |
| `POST /agent/:token/look` | Same as `GET /look` with the `look` tool's JSON arguments |
| `GET /agent/:token/tools` | List the allowed tools with schemas |
| `POST /agent/:token/tools/:name` | Run a project tool (waits for the open editor's answer and returns `{"result", "isError"?, "images"?}`), or relay `list_projects`, `create_project` or `open_project` to the tab |
| `GET /agent/:token/parts` | List the shared parts repository |
| `POST /agent/:token/parts` | Add a repository part; 201 with the stored entry; 403 on a read-only link |
| `GET /agent/:token/parts/:id` | Read one repository part; 404 when absent |
| `PUT /agent/:token/parts/:id` | Save or replace a repository part; 403 on a read-only link |
| `DELETE /agent/:token/parts/:id` | Remove a repository part; 403 on a read-only link |
| `GET /agent/:token/models/:sha256` | Download stored model bytes by their SHA-256 |
| `PUT /agent/:token/models/:sha256` | Upload raw model bytes (verified against the SHA-256 id, 45 MB limit); 403 on a read-only link |
| `GET /agent/:token/digikey/search?q=<query>&limit=<n>&recheck=<bool>` | Search the server's cached DigiKey catalogue without an open project |
| `GET /agent/:token/digikey/parts/:partNumber?recheck=<bool>` | Read one cached DigiKey product with package, footprint hint, dimensions, price breaks and datasheet URLs |
| `GET /agent/:token/digikey/datasheets/:sha256.pdf` | Download a cached DigiKey datasheet PDF by its SHA-256 |

Start sharing in the UI and copy the link, then:

```sh
# what the link can do, its current open project and expiry
curl -s http://127.0.0.1:7095/agent/<token>

# or read it as Markdown
curl -s -H 'accept: text/markdown' http://127.0.0.1:7095/agent/<token>

# list projects, open an existing one live, or create a new blank project live
curl -s http://127.0.0.1:7095/agent/<token>/projects
curl -s -X POST http://127.0.0.1:7095/agent/<token>/projects/open \
  -H 'content-type: application/json' --data-binary '{"id":"<project id>"}'
curl -s -X POST http://127.0.0.1:7095/agent/<token>/projects \
  -H 'content-type: application/json' --data-binary '{"name":"New board"}'

# read the currently open project and available tools
curl -s http://127.0.0.1:7095/agent/<token>/project
curl -s http://127.0.0.1:7095/agent/<token>/tools

# draw a real picture of the schematic / PCB / 3D board in the open editor
curl -s -X POST http://127.0.0.1:7095/agent/<token>/tools/look \
  -H 'content-type: application/json' --data-binary '{"target":"schematic"}'
curl -s -X POST http://127.0.0.1:7095/agent/<token>/tools/look \
  -H 'content-type: application/json' --data-binary '{"target":"pcb","side":"top"}'
curl -s http://127.0.0.1:7095/agent/<token>/views
curl -s 'http://127.0.0.1:7095/agent/<token>/look?target=3d&view=front-right&detail=high'
curl -s -X POST http://127.0.0.1:7095/agent/<token>/look \
  -H 'content-type: application/json' --data-binary '{"target":"3d","view":"back-left","detail":"high"}'

# read the design guide or a topic guide
curl -s -X POST http://127.0.0.1:7095/agent/<token>/tools/read_guide \
  -H 'content-type: application/json' --data-binary '{"topic":"design"}'

# inspect the design, wiring, parts and checks
curl -s -X POST http://127.0.0.1:7095/agent/<token>/tools/get_design \
  -H 'content-type: application/json' --data-binary '{}'
curl -s -X POST http://127.0.0.1:7095/agent/<token>/tools/get_wiring \
  -H 'content-type: application/json' --data-binary '{}'
curl -s -X POST http://127.0.0.1:7095/agent/<token>/tools/search_parts \
  -H 'content-type: application/json' --data-binary '{"query":"10k 0603"}'
curl -s -X POST http://127.0.0.1:7095/agent/<token>/tools/run_checks \
  -H 'content-type: application/json' --data-binary '{}'

# read the shared parts repository, upload a model and add a part (writable link only)
curl -s http://127.0.0.1:7095/agent/<token>/parts
curl -s -X PUT --data-binary @model.glb http://127.0.0.1:7095/agent/<token>/models/<sha256>
curl -s -X POST http://127.0.0.1:7095/agent/<token>/parts \
  -H 'content-type: application/json' --data-binary @part-entry.json

# rename the currently open project (project_id is filled in automatically)
curl -s -X POST http://127.0.0.1:7095/agent/<token>/tools/update_project \
  -H 'content-type: application/json' --data-binary '{"name":"LED blinker"}'

# read and replace the full currently open project file (baseRevision guards against overwriting newer edits)
curl -s http://127.0.0.1:7095/agent/<token>/project
curl -s -X PUT http://127.0.0.1:7095/agent/<token>/project \
  -H 'content-type: application/json' --data-binary @replace-body.json
```

`POST /api/agent/sessions` is same-origin page API, not an agent endpoint; an agent only needs the `/agent/<token>` link. The link reaches only the project currently open in the editor tab; there is no hidden background access to other projects. A persistent link stays valid across tab close, page reload and server restarts until it is regenerated or revoked, and switching projects in the tab keeps the same link. The `/agent/<token>/*` endpoints support cross-origin browser agents through CORS and `OPTIONS` preflight; `/api/*` stays same-origin with no CORS. The older `/mcp` endpoint is separate and off by default; set `MCP_ENABLED=true` to enable it without affecting persistent agent links.

### What is intentionally omitted

This fork is only the editor and its project store. There is no built-in or managed agent sign-in, no hosted supplier account or automatic LCSC lookups (optional DigiKey pricing uses the server-side credentials above and cached data), no cloud account or sharing/history, no updates or telemetry, and no always-on server-side tool runner. The legacy `/mcp` endpoint manages project files and reads cached DigiKey data; the persistent agent link runs the editor's project design tools in the open browser tab, so the tab must be open when a project tool call runs. The desktop app remains in `desktop/` for upstream use and is not needed by this stack.

<p align="center">
  <a href="#download">Download</a> ·
  <a href="#design-with-your-own-ai">Your own AI</a> ·
  <a href="#cherry-blossom-in-your-browser-with-sakura">In your browser, with Sakura</a> ·
  <a href="#features">Features</a> ·
  <a href="#everything-in-the-box">Everything in the box</a> ·
  <a href="#under-the-hood">Under the hood</a> ·
  <a href="#self-hosting-web">Self-hosting</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="#license-and-credits">License</a>
</p>

<br>

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>🤖 Built for AI</h3>
      Claude Code, Codex, Gemini CLI, OpenCode, Qwen Code or Goose runs in the app's AI panel, on your own plan: no account, no API key. It picks parts, wires the schematic, places and routes the PCB and runs the checks, with tools that refuse to short a net.
    </td>
    <td width="33%" valign="top">
      <h3>⚡ Routed and checked</h3>
      Placement that knows a regulator's power stage, an autorouter with net classes, per-net widths and fine-pitch escapes, copper pours with thermals, and design rule and electrical checks before you order.
    </td>
    <td width="33%" valign="top">
      <h3>📦 Any design in, fab files out</h3>
      Import a KiCad, Altium Designer or EAGLE design. Export Gerbers, drill, BOM and pick-and-place in one zip, JLCPCB's own files, or the board for other tools: KiCad, Altium, Circuit JSON and STEP.
    </td>
  </tr>
</table>

<br>

## Download

| | Download | |
|---|---|---|
| **macOS** | [Apple silicon](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg) · [Intel](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg) | `.dmg`: drag Cherry Blossom to Applications |
| **Windows** | [x64](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-x64.exe) · [Arm](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-arm64.exe) | Windows 10 and 11 |
| **Linux** | [AppImage (x64)](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-linux-x86_64.AppImage) | `chmod +x` it, then run it |

Every version is on the [releases page](https://github.com/cherryblossomhq/pcb-editor/releases).

> [!NOTE]
> **The macOS app is signed and notarized by Apple.** The Windows installers
> aren't signed with a developer certificate yet: choose More info > Run anyway
> in SmartScreen.

**Where your projects live.** Each project is a `.json` file in
`~/Documents/Cherry Blossom`, in the same format as the editor's "Project file"
download. File > Change Projects Folder… moves it anywhere, File > Open
Project File… opens one from elsewhere, and the app follows changes other
programs make to the folder, so it can live in Dropbox or iCloud Drive, or in git.

> [!NOTE]
> **Not in this self-hosted fork.** The sections below describe upstream desktop and hosted Cherry Blossom: desktop Electron packaging, the in-app coding-agent panel, hosted Sakura, managed AI sign-in, accounts/credits, cloud sharing and supplier LCSC data are not wired in the self-hosted stack from [Self-hosting (web)](#self-hosting-web). On the self-hosted web host, use the [Persistent agent link](#persistent-agent-link) with an agent you run yourself.

## Design with your own AI

The AI panel (`⌃L`) runs the coding agent you already have, on your own plan:
pick it in the menu beside Send and ask. Nothing to connect, sign in to or
configure, and no API key to make. The app finds the agents installed on your
computer:

| Agent | Needs | Models in the picker |
|---|---|---|
| [Claude Code](https://docs.anthropic.com/en/docs/claude-code/setup) | `claude`, signed in with your Claude plan or an API key | Your account's models, with their effort and fast mode |
| [Codex](https://developers.openai.com/codex/cli) | `codex`, signed in with ChatGPT or an API key | Your account's models, with their effort and fast mode |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `gemini`, signed in | The models it offers, once it has answered a message |
| [OpenCode](https://opencode.ai) | `opencode`, signed in | Every model of every provider you've set up |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | `qwen`, signed in | The models it offers, once it has answered a message |
| [Goose](https://block.github.io/goose/) | `goose`, set up with a provider | The models it offers, once it has answered a message |

An agent that isn't installed or signed in says how to fix it, with the command
to copy, and **Look again** in the menu finds it once it's ready.

It gets Sakura's tools on the open project, the same tools the agent in the
browser app designs with, and Sakura's design guide, and keeps its own setup:
your MCP servers, skills, plugins and tools come along. Its edits show live on
the canvas as it works, and every change is one undo step.

Each chat gets its own folder in `~/.cherryblossom/chats` for the files the
agent makes for you, named for the day and your first message
(`2026-12-16-a-blinky-board-1f3a9c2e`). Deleting the chat asks whether its
folder goes to the Trash too, and deleting the project asks the same for all
its chats' folders; an empty one just goes.
Chats with your agents are saved on your computer, on any project: they're
there as you left them when you open the app again, and opening one carries on
with the agent it was with. Switch agents in a chat and the new one is told
what was said before. Sakura's chats are kept in your Cherry Blossom account,
with the project: the first time you ask Sakura about a project on your
computer, it moves to your account (its file goes to the Trash), with its
chats, and her answer comes there. Projects you keep on your computer are for
your own agents.
The button beside the model picker sets how freely the agent works, for each
agent:

- **Full access** (the default): it never asks.
- **Ask first**: it asks before it changes files or runs commands, unless its
  own settings allow them. It asks in the panel, with **Allow**,
  **Always allow** and **Deny**.

**Sakura**, the editor's own agent, is in the same menu. Pick her and sign in
with your Cherry Blossom account (the app opens the sign-in page in your
browser): she runs on Cherry Blossom's managed AI, included from the
[Pro plan](https://www.trycherryblossom.com/pricing), and reads datasheets,
searches the web and builds parts from supplier data. Signed in, your own agent
gets the supplier part data too. Your account, plan, usage and billing stay on
[trycherryblossom.com](https://www.trycherryblossom.com/account): the app's
menu links there.

Open a project and ask:

> Design a USB-C powered LED driver, lay out and route the board, and check it.

> Fix the warnings, then export the Gerbers.

### What the AI can do

- **Start from a sentence.** Create a project (empty or a copy of one), find
  parts by value, package or part number, and make the parts the library
  doesn't have (`create_project`, `search_parts`, `create_part`).
- **Draw the schematic.** Place parts, connect pins and name nets, group a
  circuit into blocks, and tidy the sheet into a drawing an engineer can read,
  across hierarchical sheets (`add_component`, `connect`, `group_parts`,
  `tidy_schematic`).
- **Lay out and route the board.** Set the outline and the stackup, place parts
  by what they do (each decoupling capacitor at the pin it serves), size traces
  for their current, autoroute, pour ground, and draw a trace by hand where it
  matters (`set_board`, `layout_pcb`, `set_net_width`, `route_pcb`, `set_pour`,
  `draw_trace`).
- **Check its own work.** Run the design rule and electrical checks, and `look`
  at the schematic, the board or the 3D view: a picture with the numbers behind
  it (overlaps, wires through symbols, unconnected pins, parts off the board,
  unrouted connections), so it fixes what it sees before it reports.
- **Hand you the files.** Fabrication files, the BOM and pick-and-place, a
  KiCad or Altium project, a STEP model, Circuit JSON or the project file,
  written to your Downloads folder (`export_files`).

The browser app also has the tools that need Cherry Blossom's services: parts
built from supplier data, datasheets read for the AI (`find_part`,
`read_datasheet`), and version history (`save_version`, `restore_version`). On
the desktop, your agent draws a chip the library doesn't have by itself, and
the part is marked unverified; before a big rework, it copies the project.

### Why the boards come out right

- **Nets are sacred.** Every tool call is checked against the netlist. An edit
  that would join two nets nobody asked to join, or leave a pin loose, is
  refused with the pins and nets named, and changes nothing
  ([`src/model/merges.ts`](src/model/merges.ts)).
- **Real parts, not remembered ones.** A part made from memory is marked
  unverified, and the checks say so.
- **It sees what it made.** `look` draws the sheet or the board as you see it,
  and the checks point at each problem by part, pin and place.
- **One design guide for every AI.** Sakura's prompt
  ([`src/ai/designGuide.ts`](src/ai/designGuide.ts)) is what your agent is
  given too: how to group a circuit, decouple a chip, wire a block a reader can
  follow, and route a board, so your own agent designs by the same rules as
  Sakura.
- **Its edits are your edits.** The same document model and the same rules as
  your own. Your agent's edits land live, like a collaborator's, and
  nothing it makes is a black box you have to accept or throw away.

> [!NOTE]
> **Not in this self-hosted fork.** The browser app described below is the hosted upstream service. The self-hosted stack in [Self-hosting (web)](#self-hosting-web) has no hosted Sakura, managed AI, accounts, cloud sharing, version history or supplier LCSC lookups; its persistent agent link works with an agent you run yourself.

## Cherry Blossom in your browser, with Sakura

The same editor runs at **[trycherryblossom.com](https://www.trycherryblossom.com/app)**,
with nothing to install. In the browser it gets what a desktop app can't have
on its own:

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🌸 Sakura, the AI agent in the editor</h3>
      Open a project and ask. Sakura searches the web and reads datasheets, builds the parts the library doesn't have from supplier data, wires and tidies the sheet, places and routes the board, runs the checks and looks at its own work before it reports.
      <br><br>
      Attach a sketch, a datasheet PDF or a BOM, and pick Claude or GPT, or leave it on Auto.
      <br><br>
      Every change it makes can be undone like your own, and your chats are kept with each project. Included from the <b>Pro</b> plan, in the browser and, once you sign in, in the desktop app.
    </td>
    <td width="50%" valign="top">
      <h3>☁️ Projects in the cloud, edited together</h3>
      Projects are saved to your account and open on any computer. Share one by email as an editor or a viewer, or open it to anyone with its link, and everyone with it open sees the others' cursors, selections and edits live.
      <br><br>
      Name versions and go back to any of them. Chips are built from supplier data, their pins and land patterns checked against it, and the 3D view draws the supplier's models too. Send a finished board on to PCBWay or OSH Park to order it there.
      <br><br>
      The whole editor is <b>free</b>, with projects in your account; Sakura starts at Pro.
    </td>
  </tr>
</table>

<p align="center">
  <a href="https://www.trycherryblossom.com/app"><b>Open the app →</b></a> ·
  <a href="https://www.trycherryblossom.com/pricing"><b>Plans →</b></a>
</p>

### Desktop or browser?

> [!NOTE]
> **Not in this self-hosted fork.** The comparison below is upstream desktop vs hosted browser. This fork self-hosts the editor in a browser without hosted Sakura, accounts, cloud sharing, version history or supplier data; projects live on the server under `DATA_DIR` and agents use the persistent link.

| | Upstream desktop app | Upstream hosted browser |
|---|---|---|
| **Install** | macOS, Windows, Linux | Nothing: any current browser |
| **Price** | Free and open source; Sakura from Pro | The editor free; Sakura from Pro |
| **Works offline** | ✅ | — |
| **Your projects** | Files in a folder on your computer | In your account, on any computer |
| **Your own AI agent in the app** | ✅ Claude Code, Codex, Gemini CLI, OpenCode, Qwen Code, Goose | — |
| **Sakura, the AI agent in the editor** | ✅ Pro, signed in | ✅ Pro |
| **Working together** | Windows on your computer follow each other | ✅ Shared by email or link, live |
| **Version history** | — | ✅ |
| **Supplier part data and datasheets** | ✅ Signed in | ✅ |
| **KiCad's 3D model library** | ✅ Fetched once, then kept for offline use | ✅ |

A project moves between them as a file: download it from one and import it in
the other.

## Features

> [!NOTE]
> **Not in this self-hosted fork.** The editor features below are shared, but the desktop Electron packaging, hosted services and upstream agent panel are not part of the self-hosted stack; see [Self-hosting (web)](#self-hosting-web).

Every screenshot here is the editor in this repository, on its shipped examples.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/schematic.jpg" alt="The ESP32 robot controller's schematic, grouped into POWER, MCU, MOTOR DRIVER, LINE SENSORS, ENCODERS, OLED, BUTTONS and RECEIVER blocks on a cream sheet, with the parts library and the Inspector open" width="100%">
      <br>
      <sub>A schematic grouped into blocks, on the classic cream EDA sheet.</sub>
      <h3>A schematic that reads like one</h3>
      Orthogonal wires, net labels that sit side by side on neighbouring pins, junction dots, and parts that rubber-band their wires when they move. Group parts into named blocks (<code>⌘G</code>) and the frames follow them.
      <br><br>
      <b>Tidy</b> (<code>T</code>) lays the sheet out again by signal flow: supply in, regulation, the controller, what it talks to. <b>Clean up</b> groups loose parts into blocks by how they're wired first. Both are one undo step, and both are checked pin for pin against the netlist.
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/pcb.jpg" alt="The Node-328 LED bar's PCB: an ATmega328P, a 74HC595, an LM7805 and a row of LEDs, routed on red top and blue bottom copper with a ground pour and stitching vias" width="100%">
      <br>
      <sub>Two layers, routed and poured, with designators placed clear of the pads.</sub>
      <h3>Layout that does the tedious part</h3>
      Auto-placement puts each decoupling capacitor beside the pin it serves, and a regulator's capacitors, inductor and feedback divider at its pins. The autorouter runs A* on every copper layer with vias, net-aware clearances, KiCad's hole clearance and per-net trace widths, fans out BGAs, keeps power planes whole, takes up and re-lays what blocks a connection it left open, and keeps the copper you routed by hand. It runs in a worker, counting what's left as it goes, so the editor never freezes on a dense board.
      <br><br>
      Interactive routing with 45° bends, arcs and vias, traces reshaped by dragging their segments and corners, up to 32 copper layers with blind and buried vias, bottom-side parts, any board outline, mounting holes, text in KiCad's own font, dimensions, and pours and zones with thermal spokes and stitching vias.
      <br><br>
      The layer you work on is drawn in front, the others softer, dimmed or hidden (<code>⇧S</code>), and pours filled, outlined or off. Double-click where tracks, pads and silkscreen overlap and pick the one you meant from a list, as Altium does.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/3d.jpg" alt="The Node-328 LED bar in 3D in the desktop app: a green board with its ATmega328P, 74HC595, LM7805, crystal, LEDs, resistors and capacitors drawn with KiCad's 3D models, over a dark grid with millimetre marks" width="100%">
      <br>
      <sub>Parts drawn with KiCad's own 3D models; the notice names the two it has none for.</sub>
      <h3>See it before it's made</h3>
      The board in 3D with glossy mask, plated holes, tented or open vias and your choice of finish, mask and silkscreen colour. Parts are drawn only with real models, never made-up bodies.
      <br><br>
      Pull the layers apart to see the stackup, isolate one, or trace a net through every layer it crosses.
      <br><br>
      Parts are drawn with KiCad's own 3D models, fetched from KiCad's library the first time and kept for offline use. Drop in a model (STEP, OBJ, WRL, STL or GLB) for any other part. STEP files are read by OpenCascade in a worker, so nothing leaves your machine. The browser app also draws the supplier's models.
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/checks.jpg" alt="The ESP32 robot controller's PCB with the Checks panel open, showing one warning: C4 is 7.1 mm from U2 pin 24 (VM1); aim for under 3 mm" width="100%">
      <br>
      <sub>A decoupling capacitor too far from the pin it serves, found and pointed at.</sub>
      <h3>Checks that know electronics</h3>
      Design rule checks for trace width, clearance, drill, annular ring, hole to hole, copper to edge, vias in pads and silkscreen over pads. Pick JLCPCB, PCBWay or OSH Park and its stackup and limits go into the board and the rules in one click, so the checks hold the board to what that fab makes.
      <br><br>
      Electrical checks too: an LED with no series resistor, a two-pin part shorted to itself, a label no other pin has. Click one to select the culprit, or ignore a false alarm for good.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="documentation/images/export.jpg" alt="The Export dialog open over the ESP32 robot controller: formats grouped as Manufacturing, Other tools, Mechanical and Project, with Fabrication files selected, what its zip holds, and a note that the checks pass with no DRC errors and nothing unrouted" width="100%">
      <br>
      <sub>Everything a fab, an assembler or another tool needs, and what the board still lacks, before you download.</sub>
      <h3>Take it anywhere</h3>
      RS-274X Gerbers with pours, mask and paste, Excellon drill with slots, a BOM, pick-and-place and fabrication notes, zipped. JLCPCB's files in its own formats: the Gerbers, a BOM by LCSC part number and a CPL with each part turned the way JLCPCB draws it. A KiCad 9 project with the rules and net classes carried over, an Altium Designer project (beta), each with the parts' 3D models, Circuit JSON for tscircuit, and the whole board as a STEP assembly for mechanical CAD. The Export dialog says what each file holds and what the board still needs before it's made.
      <br><br>
      <b>KiCad, Altium and EAGLE in.</b> One Import menu takes a KiCad project, board or schematic (KiCad 6 and later, and the schematics of KiCad 4 and 5), an Altium Designer project, board or schematic, or an EAGLE board and schematic, with their sheets, buses, zones, net classes and rules. What the editor can't hold yet is named in a report, never dropped quietly.
    </td>
    <td width="50%" valign="top">
      <img src="documentation/images/dashboard.jpg" alt="The projects dashboard: Import, Import KiCad and New project buttons, a blank project and five example boards drawn as previews, ESP32 robot controller, Node-328 LED bar, 555 LED blinker, 3.3 V supply and ATmega328P minimal" width="100%">
      <br>
      <sub>Five routed examples to start from, each opening as your own copy.</sub>
      <h3>Yours, on your computer</h3>
      Projects save as you work, each one a single versioned file you can open anywhere, the browser app included. Older files are migrated when they open, and a file from a newer version is refused rather than damaged.
      <br><br>
      Open a project in two windows and each sees the other's edits, cursor and selection, and undo takes back only your own: the same live editing the browser app runs between people.
      <br><br>
      Panels dock beside the canvas, as in a workstation: Sakura, the project and the parts library on the left; Properties, Nets and each view's own tabs (Simulation; Layers, Rules, Copper and Board) on the right; rule checks in a drawer under the canvas. Settings › New layout switches to the classic layout. Light and dark themes, first-time tips, shortcuts for every tool (<code>?</code> lists them), and undo for every change.
    </td>
  </tr>
</table>

<br>

## Everything in the box

<table>
  <tr>
    <td width="33%" valign="top">
      <h4>🧰 Parts</h4>
      Basic parts built in: resistors, capacitors (ceramic, electrolytic, tantalum), inductors, potentiometers, crystals, diodes, LEDs, BJTs and MOSFETs, power and ground ports, a battery and coin-cell holder, switches, a relay and a buzzer. The built-in library has 260 parts, 236 of them connectors: single-row and dual-row male pin headers, female headers/sockets, ISP and GPIO headers, DIP IC sockets in narrow and wide rows, JST PH/XH/SH/GH/EH vertical and right-angle headers, Qwiic / STEMMA QT, USB-C and Micro-USB B, a DC barrel jack, a microSD socket, screw terminals and Phoenix MKDS/PT/MC/MSTBA blocks.
      <br><br>
      Everything else is a part of the project: imported from a KiCad symbol, footprint and 3D model, built with the Generic IC builder for any chip package with optional pin names, or drawn in the part editor. Search understands values and packages: <code>10k 0603</code> places a 10k 0603 resistor.
    </td>
    <td width="33%" valign="top">
      <h4>✏️ Schematic</h4>
      Wires · net labels · global labels and ports · power and ground ports · junctions · no-connect flags · blocks · hierarchical sheets, their symbols drawn as Altium draws them · pages with a border, zones and a title block that fills itself in · buses · variants · text, lines, arrows, polygons and rectangles for titles and notes · copy, paste and duplicate · Tidy · Clean up · rotate, flip and drag with nets kept intact · SPICE simulation as you edit (ngspice): operating point, transient and AC sweep, voltages on the schematic, makers' models.
      <h4>🟥 PCB</h4>
      Auto-place · re-pack · autoroute on every layer · BGA fan-out · interactive routing · trace reshaping · arcs · vias · up to 32 copper layers · net classes · per-net widths · copper pours and zones · keepouts · thermal spokes · stitching vias · locked parts and copper · any board outline, cutouts, mounting holes · dimensions · reference images · other layers shown, dimmed or hidden · a pick list where things overlap · designators moved, hidden or reset · stackup, copper weight, finish, mask and silkscreen colours · JLCPCB, PCBWay and OSH Park profiles · design rules in mm or mil · an exploded 3D view of the layers.
    </td>
    <td width="33%" valign="top">
      <h4>📤 Exports</h4>
      Gerber RS-274X · Excellon drill · BOM CSV · pick-and-place CSV · fabrication notes · JLCPCB's BOM and CPL · KiCad 9 project with 3D models · Altium Designer project with 3D models (beta) · Circuit JSON · STEP AP214 assembly · PNG from the 3D view · the project file.
      <h4>⌨️ Shortcuts</h4>
      Schematic: <code>W</code> wire · <code>L</code> label · <code>B</code> block · <code>R</code> rotate · <code>T</code> tidy · <code>⌘G</code> group.<br>
      PCB: <code>W</code> route · <code>V</code> via · <code>L</code> layer · <code>F</code> flip · <code>⇧S</code> other layers.<br>
      Both: <code>⌘Z</code> undo · <code>⌘B</code> sheets · <code>?</code> every shortcut.
    </td>
  </tr>
</table>

<br>

## Under the hood

- **A desktop app around a real editor.** [`desktop/`](desktop) is the
  Electron app: the main process owns the projects folder and runs your agent,
  and the pages are the editor in [`src/`](src), sandboxed with no Node access.
  The same `src/` runs the browser app at trycherryblossom.com.
- **One writer, many windows.** The main process is the only one that writes
  the projects folder. Editor windows and your agent's tool calls send it
  what an edit changed, and every open window follows, as the browser app's
  tabs follow a collaborator's.
- **Tool calls run on the editor's own code.** Your agent's calls run in the
  editor window that asked, with Sakura's own executor, so `look` draws real
  pictures and the router runs in its worker, exactly as for Sakura in the
  browser.
- **Its own document model.** A typed ECAD project edited by pure functions,
  with no compile step between what you draw and what's on screen.
  Connectivity, checks and exports all read the same model.
- **Nets are sacred.** Every move, turn, paste, drag and Tidy is checked
  against the netlist; an edit that would short two nets or cut a pin loose is
  refused, with a sentence saying why, and changes nothing.
- **Fast where it matters.** Spatial indexes, memoised analysis, the
  autorouter, Tidy and STEP reading in workers, and the 3D view and the KiCad,
  Altium and EAGLE converters loaded only when you ask for them.
- **A real file format.** Versioned, migrated on read, and tolerant of fields
  it doesn't know, which survive a save.
- **Edits travel as changes.** Every edit is written as a list of changes to
  the project's items (`host/project-changes.ts`), applied the same way by
  every open copy, so two windows, or two people in the browser app, edit one
  project without overwriting each other.
- **Tested hard.** More than 5,000 unit tests, including fuzzers that throw
  random edits at random sheets, round trips through Circuit JSON and KiCad,
  STEP and KiCad exports read back and checked, Altium and EAGLE designs
  imported and compared, and corpus tests that import some 1,500 open-source
  KiCad boards when you point them at a copy (`npm run test:corpus`), and an
  Electron suite that launches the app, drives the editor in its window and
  calls its MCP server.

## Build from source

Requires **Node 24** (see [`.nvmrc`](.nvmrc)).

```bash
git clone https://github.com/cherryblossomhq/pcb-editor
cd pcb-editor
npm install && npm --prefix desktop install
npm run desktop        # build the app and open it
npm run desktop:dev    # a development build, with the editor's test hook
npm run desktop:dist   # installers for this OS in desktop/release/
```

No environment variables, no API keys, no services to provision.
[`desktop/README.md`](desktop/README.md) has the app's own guide.

```bash
npm run check                       # the editor's typecheck and unit tests
npm --prefix desktop run check      # the desktop app's typecheck, tests and build
npm --prefix desktop run test:e2e   # launches the app, drives the editor and its MCP server
```

New contributors and AI agents: start with [`AGENTS.md`](AGENTS.md). It covers the
architecture, the desktop app, the file format and the sharp edges.

> [!IMPORTANT]
> **Beta.** The schematic and PCB editors work end to end and the examples go
> all the way to Gerbers, but expect rough edges and breaking changes. The
> autorouter can leave a dense board's last connections to you. Please file issues with the steps, your OS, and a
> project file if you can share one.

## Contributing

**We're not looking for pull requests right now.** The project is early enough
that the architecture is still moving under our feet, and a PR you spend real
time on may sit unreviewed or get closed because it collides with something
we're already rewriting. We'd rather say that up front than waste your evening.

Bug reports are genuinely useful: [open an issue](https://github.com/cherryblossomhq/pcb-editor/issues).
Found a security problem? Please don't file it publicly; contact a maintainer directly.

---

## License and credits

[AGPL-3.0-or-later](LICENSE). Use it commercially, modify it, redistribute it,
build a business on it. The one obligation: if you distribute a modified
version, or run one as a network service others use, those users get the
complete source of your version under this same license.

Designing boards with the editor — including boards you sell — carries no
obligation at all. This governs the editor's source, not your circuits.

Third-party components keep their own licenses; see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). "Cherry Blossom" and the
cherry blossom logo are trademarks and are not licensed — please rename and
re-brand forks.

<sub>KiCad, Altium, EAGLE, JLCPCB, PCBWay, OSH Park, Claude, ChatGPT, Codex, Cursor and other product names are trademarks of their respective owners. Cherry Blossom is an independent project, not affiliated with or endorsed by them; the names are used only to describe compatible workflows, tools and file formats.</sub>

<p align="center">
  <a href="https://www.trycherryblossom.com"><img src="public/logo.svg" width="28" alt="Cherry Blossom"></a><br>
  <sub>Made with 🌸 for the hardware community.</sub>
</p>

## Star history

[![Star History Chart](https://api.star-history.com/svg?repos=cherryblossomhq/pcb-editor&type=Date)](https://www.star-history.com/#cherryblossomhq/pcb-editor&Date)
