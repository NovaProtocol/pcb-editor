// The main process, the preload script and the two stdio bridges (for assistants and for agents the app runs), each bundled into one CommonJS file in
// `out/`, beside the pages Vite builds into `out/renderer`. Nothing is left to `node_modules`: the
// packaged app carries none.
import { build } from "esbuild"
import { fileURLToPath } from "node:url"

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const development = process.argv.includes("--development")

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  sourcemap: development ? "inline" : false,
  minify: !development,
  external: ["electron"],
  alias: {
    "@cherryblossom/api-contract": here("../host/contract.ts"),
    "@cherryblossom/ai-models": here("../host/ai-models.ts"),
    "@cherryblossom/project-changes": here("../host/project-changes.ts"),
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify(development ? "development" : "production"),
    // The analytics project's public key, from the Desktop workflow's release builds only: a build from source has none and sends nothing (`main/telemetry.ts`).
    "process.env.CHERRYBLOSSOM_POSTHOG_TOKEN": JSON.stringify(process.env.CHERRYBLOSSOM_POSTHOG_TOKEN ?? ""),
    "process.env.CHERRYBLOSSOM_POSTHOG_HOST": JSON.stringify(process.env.CHERRYBLOSSOM_POSTHOG_HOST ?? ""),
  },
  // The editor's workers are started with `new URL(..., import.meta.url)` in code the main process
  // never runs (it only lists the tools); the pages run them, built by Vite.
  logOverride: { "empty-import-meta": "silent" },
  logLevel: "warning",
}

await Promise.all([
  build({ ...common, entryPoints: [here("./main/main.ts")], outfile: here("./out/main.cjs") }),
  build({ ...common, entryPoints: [here("./preload/preload.ts")], outfile: here("./out/preload.cjs") }),
  build({ ...common, entryPoints: [here("./mcp/stdio.ts")], outfile: here("./out/mcp-stdio.cjs") }),
  build({ ...common, entryPoints: [here("./mcp/agentStdio.ts")], outfile: here("./out/agent-mcp-stdio.cjs") }),
])
