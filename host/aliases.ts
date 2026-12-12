import { fileURLToPath } from "node:url"

/**
 * The packages the editor imports from the hosted app's monorepo, answered here from `host/`:
 * stand-ins for the wire types and the model roster, and a copy of the change format live editing
 * runs on. The desktop app's build (`desktop/vite.config.ts`, `desktop/build.mjs`), the unit tests
 * (`vitest.config.ts`) and `tsconfig.json` carry the same map.
 */
export const hostAliases = {
  "@cherryblossom/api-contract": fileURLToPath(new URL("./contract.ts", import.meta.url)),
  "@cherryblossom/ai-models": fileURLToPath(new URL("./ai-models.ts", import.meta.url)),
  "@cherryblossom/project-changes": fileURLToPath(new URL("./project-changes.ts", import.meta.url)),
}
