import { build } from "esbuild"
import { fileURLToPath } from "node:url"

const here = (p) => fileURLToPath(new URL(p, import.meta.url))

await build({
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  entryPoints: [here("./src/server.ts")],
  outfile: here("./dist/server.mjs"),
  alias: {
    "@cherryblossom/api-contract": here("../host/contract.ts"),
    "@cherryblossom/ai-models": here("../host/ai-models.ts"),
    "@cherryblossom/project-changes": here("../host/project-changes.ts"),
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  logLevel: "warning",
})
