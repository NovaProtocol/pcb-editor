import { defineConfig } from "vitest/config"
import { hostAliases } from "../host/aliases"

export default defineConfig({
  resolve: { alias: hostAliases },
  test: {
    root: import.meta.dirname,
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
  },
})
