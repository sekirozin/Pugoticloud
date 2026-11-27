import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./test",
  testMatch: "**/*.spec.ts",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:1420",
    viewport: { width: 1000, height: 740 },
  },
  webServer: [
    {
      command: "npm run dev",
      url: "http://127.0.0.1:1420",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "node --disable-warning=ExperimentalWarning test/fixture.ts",
      url: "http://127.0.0.1:3197/api/saude",
      reuseExistingServer: false,
    },
  ],
});
