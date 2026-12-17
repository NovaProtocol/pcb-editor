import { defineConfig } from "vitest/config"
import { hostAliases } from "./host/aliases"

export default defineConfig({
  resolve: {
    alias: [
      ...Object.entries(hostAliases).map(([find, replacement]) => ({ find, replacement })),
      // svg2pdf.js's `main` is a UMD build that finds no jsPDF under Node's loader; the app's bundler takes its ES build (`module`), and so do the tests.
      { find: /^svg2pdf\.js$/, replacement: "svg2pdf.js/dist/svg2pdf.es.min.js" },
    ],
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/chips.ts"],
    // Building an example routes it, which takes seconds for the ESP32 robot on a laptop and
    // several times that on a shared CI runner.
    testTimeout: 120_000,
  },
})
