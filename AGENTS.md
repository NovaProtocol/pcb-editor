# Cherry Blossom: agent guide

For any coding agent. `README.md` covers what the editor does; this file covers what the code won't tell you quickly.

## What this is

- The Cherry Blossom desktop app. There is no web build: the hosted app at trycherryblossom.com lives in its own private repository.
- `desktop/`: the Electron app (its own package). Projects are files, the user's own coding agents run in the AI panel, and it serves a local MCP server.
- `src/`: the schematic/PCB editor (`App`) the app's windows run. It doesn't know what host it runs in. Most work happens here.
- `host/`: stand-ins for the hosted app's shared packages, behind the `@cherryblossom/*` aliases (`host/aliases.ts`).
- `src/model` is the document model: a typed `Project`, edited by pure functions that return a new `Project`. UI edits go through `projectApi().commit`, so every edit can be undone.
- Sakura is the built-in AI copilot. The code calls it "copilot". Its tools are `TOOL_SPECS` in `src/ai/tools.ts`.
- The hosted app mounts the same editor with its own backend; that backend is not in this repo and nothing here calls it. See "Keeping `src/` in step with the hosted app" below.

## Commands

```bash
npm install && npm --prefix desktop install   # Node >= 24 (.nvmrc). No env vars, services or secrets.
npm run check                   # editor typecheck + unit tests: run before committing
npm run typecheck               # tsc --noEmit, strict, noUnused*
npm run test                    # vitest over tests/
npx vitest run --changed main   # only tests touching what the branch changed
npm run test:corpus             # tests/corpus; needs KICAD_CORPUS=<dir>, skipped without it
npm run examples                # rebuild shipped examples (see Invariants)
npm run library-models          # rebuild built-in parts' KiCad models (needs network)
npm run desktop                 # build and launch the desktop app
npm run desktop:dev             # development build (with the window.__cherryblossom hook) and launch
```

- No lint step. After `check`, run `npm --prefix desktop run check` and look at the change in the app (`npm run desktop:dev`).

## Layout

```
desktop/      Electron app: main/, preload/, renderer/, mcp/, shared/, tests/, e2e/
src/          editor: model/, editor/ (canvases, three.js), panels/, pages/, store/, ai/, export/, kicadImport/, lib/, ui/
host/         contract.ts, ai-models.ts, project-changes.ts back the @cherryblossom/* aliases (aliases.ts)
tests/        vitest suites + fixtures; corpus/ (local KiCad corpus); kicad-census/ (independent oracles, plain Node); golden/
public/       logo the app's pages serve
docs/         README images
```

- `host/contract.ts`, `host/ai-models.ts` and `host/project-changes.ts` back the `@cherryblossom/*` import aliases. Keep `host/aliases.ts` (imported by `vitest.config.ts` and `desktop/vite.config.ts`), the `alias` in `desktop/build.mjs` and `paths` in both `tsconfig.json` files in step.

## `src/` must stay host-agnostic

- Read `process.env.NODE_ENV`, never `import.meta.env`. `desktop/vite.config.ts` defines `process.env.NODE_ENV`, and the hosted app's bundler must be able to build `src/` too.
- Import nothing from `host/` or `desktop/`. When a host needs a change in the editor, add a host prop or an interface any host could implement.
- Load workers and WASM with `new URL(..., import.meta.url)`, written literally: that is the pattern bundlers match. Name workers `*.worker.ts`.
- Module state that depends on a project (parts and lands that `findPart` and `getFootprint` resolve, caches built from them) must use `scoped(...)` from `src/model/scope.ts`, never a bare module-level `Map`. One process can run tool calls for several projects, each in its own scope.
- The editor runs client-side only, and importing `src/index.ts` starts it (theme sync, plus the `window.__cherryblossom` hook in development).
- UI text that depends on where projects are stored goes through `storageAdvice` (`src/store/storage.ts`). Text that depends only on the runtime must read right in both the desktop app and the hosted app ("unavailable here", never "this browser").

## Host props (`App`, all optional)

`src/index.ts` exports `App` and the interface types below. In the editor, every missing prop just turns its feature off. The desktop app passes `managedAi` (the account signed in in the app; signed out, Sakura asks to sign in), `supplierParts` and `web` while signed in, `storage`, `partModels`, `agents` and `tips`; the rest are the hosted app's, and their features stay off here.

- `storage` (`ProjectStorage`): the project list, load/push/watch changes, plus optional `sharing`, `presence`, `history`, `locks` (board lease), `chats`. Defaults to `localStorage`.
- `modelFiles` (`ModelFileStore`): 3D model files the user adds. Defaults to IndexedDB.
- `partModels` (`PartModelSource`): 3D models that come with parts. Without it, parts show pads only.
- `managedAi` (`ManagedAiHost`): the session Sakura uses to call models. Without a token, Sakura shows a sign-in notice and sends nothing.
- `agents` (`AgentSource`): coding agents on the user's machine, run in the AI panel instead of Sakura (the desktop app passes this).
- `supplierParts` (`SupplierPartsSource`), `web` (`WebSource`): part data and web access for Sakura's tools.
- `account` (`EditorAccount`), `feedback` (`FeedbackSink`), `fabQuotes` (`FabQuoteSource`): the account menu and home page, the feedback form, and the fab-order hand-off in the Export dialog.
- `initialPrompt`, `tips`, `basePath`: a prompt to open a project with, the first-time tips, and the mount path (dashboard at `basePath`, projects at `<basePath>/p/<id>`).

## Desktop app (`desktop/`)

```bash
cd desktop        # install the root first: it builds from ../src using the root's node_modules
npm start         # production build + launch (npm run dev for a development build)
npm run check     # tsc + vitest (desktop/tests) + build
npm run test:e2e  # Playwright's Electron driver
npm run dist      # installers into desktop/release/ (electron-builder.yml)
```

- Desktop code goes in `desktop/` only, never in `src/` or `tests/`. It is the editor's host, as the hosted app is.
- It has its own `package.json`, so the editor's CI (`.github/workflows/ci.yml`) never installs Electron. Keep `desktop/package.json`'s `version` equal to the root's.
- The main process is the only writer of the projects folder (`main/projects.ts`). Windows reach it over IPC through `window.desktop` (`preload/preload.ts`, typed in `shared/api.ts`). The folder holds only `<id>.json` project files. External edits are picked up by rescanning.
- Pages are served from `app://cherryblossom`, sandboxed with context isolation. The main process answers only that origin. Web links open in the system browser.
- Sakura and the account (`main/account.ts`, `main/cloud.ts`, `main/apiProxy.ts`, `renderer/sakura.ts`):
  - Sign-in is WorkOS AuthKit in the system browser: PKCE, a redirect to `http://127.0.0.1:<port>/callback`, no secret. Production and staging each have a desktop application (`cloud.ts`); only a development build may point elsewhere (`CHERRYBLOSSOM_SERVER`).
  - The refresh token never leaves the main process (encrypted with `safeStorage`; in memory only where there is no keychain). Pages get access tokens over IPC.
  - The editor calls `/api/v1` on its own origin; `apiProxy.ts` passes only the API's headers on, and tags `x-cherryblossom-surface: desktop`. Plans, usage and billing stay on the website: the app only links to it.
- Usage data (`main/telemetry.ts`, `renderer/telemetry.ts`):
  - Off without `CHERRYBLOSSOM_POSTHOG_TOKEN` at build time (only the Desktop workflow's release builds have it, from the repository variable `POSTHOG_PROJECT_TOKEN`), under `DO_NOT_TRACK`, and by Help > Share Usage Data.
  - Pages load `posthog-js/full/no-external` only: no remote script may run on a page that reaches `window.desktop`. Session replay stays off.
  - Send names, counts, durations and outcomes; never typed text, project content or file names. A new kind of data goes in the website's privacy policy first.
- MCP server (`main/mcpServer.ts`):
  - It binds to `127.0.0.1` only. `allowedRequest` refuses any request with an `Origin` header or a foreign `Host` (DNS rebinding). Keep those checks.
  - Each agent's per-request server (`main/agents/bridge.ts`) uses a random port and a secret path, with the same checks.
  - The stdio bridge (`mcp/stdio.ts`) forwards to the app's server, so there is still a single writer.
- Tool calls run one at a time in a hidden window (`main/toolRunner.ts`, `renderer/tools.ts`), because the page carries the model's scopes for one call at a time. Never run calls in parallel.
- MCP tools are Sakura's `TOOL_SPECS` plus `project_id`, minus the exclusions in `mcp/tools.ts`, plus the desktop's own tools. A new tool in `TOOL_SPECS` appears there automatically, so exclude it if it can't work there.
- Agent drivers (`main/agents/`: Claude Code, Codex, ACP) spawn the user's own CLI with locked-down permissions. `desktop/tests/agents.test.ts` runs them against fake CLIs that speak each protocol.
- CI: `.github/workflows/desktop.yml` runs on PRs that touch `desktop/`, `src/`, `host/` or `public/`, and builds installers on release.

## Keeping `src/` in step with the hosted app

- `src/` and `tests/` follow the hosted app's editor, so its features and fixes come here as they land. Port its changes as they are, apart from the differences below; a fix made here first goes back there.
- Comments name no private path, service, issue number or user count: "the hosted app's storage limit", not where it lives.
- Desktop-only, kept on every port: the user's agents in the AI panel (`ai/agents.ts`, `ai/agentRun.ts`, `ai/toolCall.ts`, `panels/AgentPicker.tsx` and their uses in `CopilotPanel`, `Composer`, `copilotStore`), Sakura without Ask mode, and storage text for a projects folder (`storageAdvice`, `SaveNotice`).
- Not carried here: the hosted app's MCP server (`src/mcp`; the desktop's is `desktop/mcp`), and the entries only its website imports (free tools, board and part pages, part library downloads, its projects page).
- `host/` answers for the hosted app's shared packages: copy `project-changes` whole; give `ai-models` and `api-contract` the types and functions the editor uses, with no roster.

## Invariants that break silently

- **Shipped examples** (`src/model/examples/*.json`) are pre-built and pre-routed. After any change to a template, part, footprint, the router or pours, run `npm run examples` and commit the JSON. `tests/templates.test.ts` fails on drift. Builds are deterministic (`withStableIds` in `src/lib/id.ts`, no router time limit). Other tests load examples through `tests/built.ts`.
- **Golden outputs** (`tests/golden/`): after an intended output change, run `UPDATE_GOLDEN=1 GOLDEN_FULL=1 npx vitest run tests/golden` and review the diff.
- **Project file format** (`src/model/projectFile.ts`, currently version 9):
  - A rename, a move, or a new unit or meaning needs a bump of `PROJECT_FILE_VERSION`, plus `MIGRATIONS[old]` (plain JSON in and out, nothing imported from the live model), plus an old-version document in `tests/project-file.test.ts`.
  - A new optional field that `normalizeProject` can default needs no bump.
  - Never edit or remove a shipped migration. Files newer than the reader are refused (`too_new`) rather than opened lossily.
  - Unknown fields are kept on read.
- **Change format** (`host/project-changes.ts`): every copy and every storage applies edits with `applyChanges`, addressing items by id. Changing how changes are written or applied changes the format.
- **New `Project` fields**: give each one a row in the `HOW` table in `tests/sync-kicad-model.test.ts` (typed on `keyof Project`, so a missing row won't compile). Give item lists an entry in `PROJECT_SHAPE` (`src/store/changes.ts`). `serializeProject` must write those lists item by item under their model keys, because storage applies edits by path (`tests/stored-edits.test.ts`).
- **Discrete symbols** (`src/model/discreteSymbols.ts`): a shipped pin never moves without a file migration. Saved wires end where the pins were.
- **Copper layers**: never assume two. Ask `copperLayers` (`src/model/stack.ts`).
- **Placed symbols**: use `symbolOf(part, c)` (`src/model/symbolDrawing.ts`), never `part.symbol`.
- **Sakura's prompt** comes from `src/ai/designGuide.ts`. Editing it also changes the desktop's `read_guide`. Keep each tool description, and `desktop/mcp/instructions.ts`, under 4,096 characters, because Claude Code truncates anything longer.
- **KiCad census tables**: `src/model/kicad/{board,schematic}/decisions.ts` are generated from `tests/kicad-census/decisions*.mjs` by `node tests/kicad-census/emit-decisions-ts.mjs` and `emit-decisions-sch-ts.mjs`. The oracles in `tests/kicad-census/` share no code with `src/`. Keep it that way.
- **Big-board speed** (`editor/pcb/boardPaths.tsx`): never give a single board element its own opacity or transform. Group faint elements under one `<g opacity>` per opacity. Nothing that runs on pointer move may walk the whole board.

## Tests

- Unit: `tests/*.test.ts` run in node. `.test.tsx` files run in jsdom when they declare `// @vitest-environment jsdom`. The setup file is `tests/chips.ts`: it registers the old library chips by id, so tests can place familiar chips.
- Corpus: `tests/corpus/` with `KICAD_CORPUS=<dir>`. `KICAD_CORPUS_SAMPLE=N` runs a subset. `KICAD_CLI` enables the `kicad-cli` cross-checks. `KICAD_CORPUS_CACHE=1` (`.corpus-cache/`) is opt-in and not trusted yet. Never commit third-party designs.
- App: `desktop/e2e/` launches a development build with Playwright's Electron driver and drives the editor through `window.__cherryblossom`, a hook that exists only in development builds.
- Copilot tests stub `fetch` and script the model turn by turn. No model or network service is ever called.
- Live editing: `tests/sync.test.ts` runs against `tests/memoryStorage.ts`.
- CI (`.github/workflows/ci.yml`) runs typecheck and unit tests on PRs and on pushes to `main`; `desktop.yml` the app's checks and Electron suite.

## Dependencies

- Declare every package `src/` imports, including other packages' peers. That's why `format-si-unit`, `kicadts` and `schematic-symbols` are listed directly.
- React is a direct dependency at a pinned version, so only one copy resolves.
- `occt-import-js` (LGPL-2.1, WASM) must stay a separate, replaceable file loaded lazily in a worker. Never inline it into a bundle.
- `clipper2-wasm`'s loader imports Node's `module` on its Node path. Bundlers must replace it with an empty module in the browser (Vite already does).
- When adding third-party code or porting KiCad code, update `THIRD-PARTY-NOTICES.md` and keep the original licence headers.

## Branding and licensing

- The code is AGPL-3.0-or-later (`LICENSE`). The "Cherry Blossom" name and logo (`public/logo.svg`) are trademarks and not licensed: forks must rename and re-brand.
- Theme: warm neutrals, with the brand cherry as the only accent (`brand` token). Canvas colours live in `src/editor/theme.ts`. The PCB and 3D views stay dark in both themes.

## Conventions

- TypeScript strict with `noUnused*`. No `any` without a reason.
- Named exports. PascalCase components, camelCase modules. 2-space indent. Match the file you're in.
- Tailwind utilities in `src/`. The stylesheet generates only the classes `src/` uses (`@source` in `src/index.css`).
- No native `<select>`: use `ui/select.tsx`. Canvas key handlers check `isTyping` (`ui/keys.ts`) first.
- Commits: title only by default, with a body when the change needs one. No AI co-author trailers or "Generated with" footers.
