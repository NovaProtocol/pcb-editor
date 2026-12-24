# Cherry Blossom for desktop

The editor as a desktop app for macOS, Windows and Linux, built with Electron.

**Download:**
[macOS (Apple silicon)](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-arm64.dmg) ·
[macOS (Intel)](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-mac-x64.dmg) ·
[Windows](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-win-x64.exe) ·
[Linux](https://github.com/cherryblossomhq/pcb-editor/releases/latest/download/Cherry-Blossom-linux-x86_64.AppImage) ·
[all releases](https://github.com/cherryblossomhq/pcb-editor/releases)

- **Offline.** Everything in the editor works with no network: schematic,
  layout, routing, pours, checks, imports and exports. Parts are drawn in 3D
  with KiCad's own models, fetched from KiCad's library the first time one is
  needed and kept on your computer after that.
- **Projects are files.** Each one is a `.json` file in a folder
  (`~/Documents/Cherry Blossom` by default), in the same format as the editor's
  "Project file" download. Back the folder up, sync it, or keep it in git. The
  app follows changes other programs make to it.
- **Your own AI, in the app.** The AI panel runs the coding agent you already
  have (Claude Code, Codex, Gemini CLI, OpenCode, Qwen Code or Goose) on your
  own plan, with Sakura's tools on the open project. Nothing to connect: pick
  it in the panel and ask. Assistants that run elsewhere (Claude Desktop,
  Cursor) reach the same tools through the app's MCP server.
- **Your account's projects, live.** Signed in (top right), the Cloud tab
  of the projects page lists the projects in your Cherry Blossom account and
  the ones shared with you. They open in the app and are edited live with
  everyone on them, in the app or on the website: their faces, edits, version
  history and the Share dialog work as they do on the website. Copy a project
  from your computer to the account, or from the account to your computer,
  from its menu on the projects page.

> [!NOTE]
> **Beta.** The macOS app is signed and notarized by Apple. The Windows
> installers aren't signed with a developer certificate yet: choose More info >
> Run anyway in SmartScreen.

## Your agent in the AI panel

Open the AI panel (the pill at the bottom left, or `⌃L`) and pick an agent from
the menu beside Send. The app finds the agents installed on your computer:

| Agent | Needs | Models |
|---|---|---|
| Claude Code | `claude`, signed in with your Claude plan or an API key | Your account's models, with their effort and fast mode |
| Codex | `codex`, signed in with ChatGPT or an API key | Your account's models, with their effort and fast mode |
| OpenCode | `opencode`, signed in; listed only when installed | Every model of every provider you've set up |
| Gemini CLI, Qwen Code, Goose | The agent's command, signed in; listed only when installed | The models the agent offers, once it has answered a message |

The menu lists the agents on the left and the picked one's models on the
right, searchable. Type a model's name the agent doesn't list (a preview
model, say) and press Enter to run it; it's kept under **Your models**. Beside
the menu, the brain button sets how long the model thinks before it answers
(its reasoning effort) and turns its fast mode on or off, where it has them.

An agent that isn't installed or signed in says how to fix it, with the
command to copy; **Look again** in the menu finds it once it's ready.

- **It works on the open project.** The agent gets Sakura's tools for the
  project. Each change is applied at once and is one undo step, which **Undo**
  takes back.
- **It keeps its own setup.** Your MCP servers, skills, plugins, hooks and
  tools come along, under your own permission settings.
- **Each chat has its own folder.** The agent works in a folder of the chat's
  own in `~/.cherryblossom/chats`, named for the day and your first message
  (`2026-12-16-a-blinky-board-1f3a9c2e`). Deleting the chat asks whether its
  folder goes to the Trash too, and deleting the project asks the same for all
  its chats' folders; an empty one just goes.
- **Full access or ask first.** The button beside the model picker sets it for
  each agent: **Full access** (the default: it never asks) or **Ask first** (it
  asks before changing files or running commands, unless its own settings
  allow them). Sakura's tools and the web (for datasheets) never ask. What it
  does ask (a file change, a command, another MCP server's tool) is asked in
  the panel: **Allow**, **Always allow** (kept as the agent keeps it: for the
  session, or in its own settings) or **Deny**.
- **Each chat is a session.** A chat carries on the agent's own session, so it
  remembers what was said; deleting the chat forgets it. Pick another agent in
  a chat and it carries on: the new agent is told what was said before, and so
  is one whose session is gone.
- **Your chats are kept.** Chats with your agents are saved on your computer,
  on any project, and are there as you left them when you open the app again.
  Opening one picks the agent it was with, so it carries on that agent's
  session. Deleting the project deletes its chats.
- **Sakura's chats are your account's.** They're kept with the project in
  your Cherry Blossom account, as on the website. The first time you ask
  Sakura about a project on your computer, it moves to your account (its file
  goes to the Trash) with its chats, and she answers there. Projects you keep
  on your computer are for your own agents.
- **Your plan, your limits.** The requests go from the agent to its maker, on
  your subscription. Nothing passes through Cherry Blossom.
- **Sakura**, the editor's own AI agent, is in the same menu. She runs on
  Cherry Blossom's managed AI, on your Cherry Blossom account: picked, she
  offers to sign in, which opens the sign-in page in your browser and brings
  you back to the app. She's included from the Pro plan, with web search,
  datasheets and supplier part data (which your own agent then gets too). The
  account's items are in the app menu (File on Windows and Linux): Manage
  Account and Plans and Billing open
  [trycherryblossom.com](https://www.trycherryblossom.com/account), where the
  plan, usage and billing are.

## Updates

The app looks for a new version when it opens and every few hours, in this
repository's latest release.

- **Settings menu** (the gear at the top right): your version and **Check for
  updates**. The update downloads there, with its progress. Once it has
  downloaded, **Restart to update** shows in the menu and beside the gear.
- **Windows, Linux in the AppImage, and macOS signed with a Developer ID:** the
  new version downloads in the background and installs when you quit, or on
  **Restart to update**. The app never restarts on its own. A restart saves
  your open projects first, as quitting does, and the new version opens them
  again where they were.
- **macOS signed ad hoc** (a release built without the Developer ID): macOS
  won't let the app replace itself. **Update available** beside the gear gets
  the DMG: quit the app and drag the new one to Applications.
- **Check for Updates…** is also in the app menu on macOS and in Help on
  Windows and Linux. `CHERRYBLOSSOM_DISABLE_UPDATES=1` turns the checks off;
  builds from source never look.
- **Signing the Mac app:** with the `MAC_CERTIFICATE`,
  `MAC_CERTIFICATE_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID` and
  `APPLE_API_ISSUER` secrets set, the Desktop workflow signs the Mac app with
  the Developer ID, notarizes it, and ships the zip it updates from
  (`electron-builder.config.js`).

## Usage data

Installers from the releases send usage data to Cherry Blossom's analytics, so
we know what to fix: when the app opens, its version and your operating system,
the screens and buttons you use, errors, which agent and model a request went
to, how it ended and how long it took, the same for the MCP server's tool
calls, and whether an update was found, downloaded or failed. Events carry an id made for your installation and, once you sign in,
your account. They never carry what you type, your projects or your files, and
nothing records the screen. See the
[privacy policy](https://www.trycherryblossom.com/privacy).

Turn it off with **Help > Share Usage Data**. It is also off when the
`DO_NOT_TRACK` environment variable is set, and in any build from source.

## Connect your AI

For an assistant that runs outside the app, open **Help > Connect Your AI**. It shows the server's address and
each client's setup, ready to copy:

| Client | How |
|---|---|
| Claude Code | `claude mcp add --transport http cherry-blossom http://127.0.0.1:47821/mcp` |
| Codex | `codex mcp add cherry-blossom --url http://127.0.0.1:47821/mcp` (the CLI, the app and the IDE extension share their settings) |
| Claude Desktop | **Add to Claude Desktop** in the app, then restart Claude Desktop. It runs a small bridge (stdio) that opens the app if it isn't running. |
| Cursor, VS Code, Windsurf, others | A Streamable HTTP server at `http://127.0.0.1:47821/mcp` |

Then ask your assistant for a board, for example "Design a USB-C powered LED
driver in Cherry Blossom". It starts with `list_projects` or `create_project`,
reads the design guide (`read_guide`), and gives you a
`cherryblossom://p/<id>` link that opens the project in the app.

The server listens on `127.0.0.1` only, and refuses any request from a web page
(one with an `Origin` header) or for another host. Turn it off in the same
window.

### What the assistant can and can't do here

- **Can:** everything Sakura does on a project (parts from the built-in
  library, wiring, sheets, blocks, Tidy, checks, `look` with pictures,
  layout, routing, pours, design rules), plus `list_projects`,
  `create_project` (empty or a copy), `update_project`, `read_guide` (the
  design guide, and topic guides for power, batteries, microcontrollers, RF,
  mains and relays, motors, USB and carrier boards), and
  `export_files`, which writes Gerbers, BOM, pick-and-place, KiCad, Altium,
  STEP, Circuit JSON or the project file to your Downloads folder.
- **Can't, yet:** supplier lookups by LCSC number and datasheet reading (they
  need the hosted app's services; a chip is made from its datasheet and marked
  unverified), and version history (`save_version`, `restore_version`).
  Before a big rework, ask it to copy the project first.

## Build from source

Requires Node 24. The app is built from the editor in `../src`, so install the
repository's root first:

```bash
npm install            # at the repository root
cd desktop
npm install
npm start              # build and open the app
npm run dist           # installers for this computer's OS in desktop/release/
```

```bash
npm run check          # typecheck, unit tests and a production build
npm run test:e2e       # launches the app (a development build), drives the editor and its MCP server
```

Installers for every OS are built by the [Desktop workflow](../.github/workflows/desktop.yml)
when a version's tag is pushed. The GitHub release stays a draft until all of
them are attached, with what installed apps update from: the update feeds
(`latest*.yml`), which name the newest version's files, and the blockmaps
(`*.blockmap`), which list each file's blocks so an update downloads only the
ones that changed.

## How it works

```
main/        the main process: the projects folder (projects.ts), the
             app's state database (db.ts) with the chats with the user's
             agents (chats.ts), the pages'
             app://cherryblossom origin (serve.ts), the MCP server
             (mcpServer.ts), the hidden window tool calls run in
             (toolRunner.ts), KiCad's 3D models (kicadModels.ts), the user's
             agents (agents/), the Cherry Blossom account (account.ts,
             cloud.ts) and its /api/v1 (apiProxy.ts), usage data
             (telemetry.ts), updates (updater.ts), menus, links and
             settings (main.ts)
preload/     window.desktop, the only way a page reaches the main process
renderer/    the pages, built by Vite: the editor (index.html), the tools
             window (tools.html), Connect Your AI (connect.html); cloud/ is
             the storage the editor uses for the account's projects
mcp/         the tools an assistant gets (tools.ts), how a call runs on a
             project (calls.ts), and the stdio bridges (stdio.ts for
             assistants, agentStdio.ts for agents the app runs)
shared/      the IPC channels and window.desktop's types
tests/       unit tests (vitest); e2e/ launches the app with Playwright (launch.ts) and drives the editor (editor.spec.ts, collaboration.spec.ts) and the MCP server (app.spec.ts)
```

- **One writer.** The main process is the only one that writes the projects
  folder. The editor windows and the assistants' tool calls send it what an
  edit changed, as a batch, and every open window follows the batches, as the
  hosted app's tabs follow a collaborator's.
- **Chats are kept by who they're with.** The main process keeps the chats
  with the user's agents, on any project, in one SQLite database in the app's
  user data (`state.sqlite`, Node's own `node:sqlite`): the editor's chat file
  a row per request, beside each chat's project, agent, title and dates, and
  each agent's session for the chat with how much of it the agent has seen.
  The agent's own transcript stays in its own storage, carried on through
  that session; an agent that missed some of the chat (a new session, or
  another agent carried it on meanwhile) is told it before the message
  (`agents/handoff.ts`). Every window follows the others' saves. Sakura's
  chats are the account's, kept with the project there.
- **Tool calls run on a page.** The MCP server hands each call to a hidden
  window running the editor's own code, one at a time. `look` draws its
  pictures there (the 3D board too), and the router runs in its worker, as for
  Sakura in the editor.
- **Agents run as the user's own commands.** The main process starts the
  agent's CLI (`claude -p` with stream-json, `codex app-server`, or the Agent
  Client Protocol for the rest), gives it an MCP server of its own on
  `127.0.0.1` at a secret address per request, and sends each tool call to the
  window that asked, which runs it with Sakura's code on its open project.
- **The pages are sandboxed.** They are served from `app://cherryblossom`
  with no Node access, may not navigate away (a web link opens in the
  browser), and reach the main process only through `window.desktop`.
- **Signing in is the browser's.** The app opens WorkOS's sign-in page with a
  PKCE challenge and a redirect to a server of its own on `127.0.0.1`, then
  trades the code for the session; it has no secret. The refresh token stays
  in the main process, encrypted by the system's keychain; the pages ask it
  for short-lived access tokens. Sakura's requests go to the app's own
  `app://cherryblossom/api/v1`, which the main process passes to
  trycherryblossom.com. A development build signs in to another server with
  `CHERRYBLOSSOM_SERVER=http://localhost:<port>` (the hosted app's staging
  sign-in).
- **The account's projects are the website's.** The projects page has two
  places: this computer (`/`, `/p/<id>`) and the account (`/cloud`,
  `/cloud/p/<id>`), and moving between them loads the page again. In the
  account's place, the editor's storage (`renderer/cloud/`) calls the hosted
  app's backend directly, the functions the website's own pages call, with
  the account's access token; the backend decides who may read or change
  what. Its address comes from the website (`/api/v1/cloud`), kept for a start
  with no connection. Edits are batches applied by id, as everywhere else, so
  the app and the website edit one project together, and the agent in the
  app's AI panel edits it as the user does.
  `cherryblossom://cloud/p/<id>` opens one of the account's projects.
