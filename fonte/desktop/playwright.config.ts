import { existsSync } from "node:fs";
import { chromium, defineConfig } from "@playwright/test";

function detectarChannel(): string | undefined {
  if (process.env.PLAYWRIGHT_CHANNEL) return process.env.PLAYWRIGHT_CHANNEL;
  if (existsSync(chromium.executablePath()) || process.platform !== "win32") return undefined;
  const chrome = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ];
  return chrome.some(existsSync) ? "chrome" : "msedge";
}

const channel = detectarChannel();

export default defineConfig({
  testDir: "./test",
  testMatch: "**/*.spec.ts",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:1420",
    viewport: { width: 1000, height: 740 },
    ...(channel ? { channel } : {}),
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
