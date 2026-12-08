import { defineConfig, devices } from "@playwright/test";

// Parcours utilisateurs contre la pile locale (scripts/local-stack.sh up) et l'application compilée (npm run build).
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:3000",
    locale: "fr-FR",
    timezoneId: "Europe/Paris",
    launchOptions: { args: ["--no-proxy-server"] },
    trace: "off",
  },
  projects: [
    { name: "bureau", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } }, testIgnore: /mobile/ },
    { name: "mobile", use: { ...devices["iPhone 13"], browserName: "chromium" }, testMatch: /mobile/ },
  ],
  // DatHost : faux service local (tests/e2e/serveurs.spec.ts), identifiants fictifs.
  webServer: { command: "npm run start", url: "http://localhost:3000", reuseExistingServer: true, timeout: 60_000,
    env: { DATHOST_API_URL: "http://localhost:4010", DATHOST_EMAIL: "organisation@example.test", DATHOST_PASSWORD: "essai-local",
      DISCORD_API_URL: "http://localhost:4011/api/v10", DISCORD_BOT_TOKEN: "jeton-essai", DISCORD_CLIENT_SECRET: "secret-essai" } }, // faux Discord : tests/e2e/discord.spec.ts
});
