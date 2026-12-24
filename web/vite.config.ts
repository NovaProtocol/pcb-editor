import { fileURLToPath } from "node:url"
import { defineConfig, type Plugin } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { themeScript } from "../src/store/themeScript"
import { hostAliases } from "../host/aliases"

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

/** Sets the theme before first paint, so a dark-mode page never shows a light flash. */
function themeBeforePaint(): Plugin {
  return {
    name: "cherryblossom-theme-script",
    transformIndexHtml: () => [{ tag: "script", children: themeScript, injectTo: "head" }],
  }
}

export default defineConfig(({ mode }) => ({
  root: here(".."),
  publicDir: here("../public"),
  base: "/",
  plugins: [react(), tailwindcss(), themeBeforePaint()],
  resolve: { alias: hostAliases },
  define: {
    "process.env.NODE_ENV": JSON.stringify(mode === "production" ? "production" : "development"),
  },
  worker: { format: "es" },
  build: {
    outDir: here("./dist"),
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 4000,
  },
}))
