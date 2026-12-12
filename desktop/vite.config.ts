import { fileURLToPath } from "node:url"
import { defineConfig, type Plugin } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { themeScript } from "../src/store/themeScript"
import { hostAliases } from "../host/aliases"

// The app's pages, built from the editor's own code (`../src`): the editor (`index.html`), the hidden
// window the MCP server's tools run in (`tools.html`) and Connect Your AI (`connect.html`). Served by
// the main process from `out/renderer`.

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))

/** Sets the theme before first paint, so a dark-mode window never shows a light flash. */
function themeBeforePaint(): Plugin {
  return {
    name: "cherryblossom-theme-script",
    transformIndexHtml: () => [{ tag: "script", children: themeScript, injectTo: "head" }],
  }
}

export default defineConfig(({ mode }) => ({
  root: here("./renderer"),
  publicDir: here("../public"),
  base: "/",
  plugins: [react(), tailwindcss(), themeBeforePaint()],
  resolve: { alias: hostAliases },
  define: {
    "process.env.NODE_ENV": JSON.stringify(mode === "production" ? "production" : "development"),
  },
  worker: { format: "es" },
  build: {
    outDir: here("./out/renderer"),
    emptyOutDir: true,
    // Chromium as Electron ships it.
    target: "chrome130",
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input: { index: here("./renderer/index.html"), tools: here("./renderer/tools.html"), connect: here("./renderer/connect.html") },
    },
  },
}))
