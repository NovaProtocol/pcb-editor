import { defineConfig } from "@playwright/test"

// The app itself, launched by Playwright's Electron driver from a development build (`npm run
// test:e2e` makes one): the main process, its pages, the projects folder, the MCP server and the
// stdio bridge together, with throwaway folders and a free port (`e2e/launch.ts`). The editor's
// suites launch an app for each test; `app.spec.ts` one for the whole file. The trace and the
// screenshot of a failure cover the app's windows.
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  timeout: 120_000,
  use: { trace: "retain-on-failure", screenshot: "only-on-failure" },
})
