import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3100);
// How many times longer to wait for anything (E2E_PATIENCE=3), on a computer that's busy with other work: what fails then
// is the page, not the wait.
const patience = Math.max(1, Number(process.env.E2E_PATIENCE) || 1);
// As CloudFront sends them in production: the viewer's IP address, and the secret only the CDN knows (the app refuses
// requests without it). Contexts the tests make themselves set the same (helpers.ts).
export const ORIGIN_SECRET = process.env.E2E_ORIGIN_SECRET ?? "e2e-origin-secret-only-for-the-tests-0123456789";
export const DEFAULT_IP = "198.51.100.7";

// The files that start from nothing of their own, so CI can run each beside the rest. Every other one is part of the
// story, a new one too: none can be left out of every group.
export const ALONE = ["map", "organisations"];
const group = process.env.E2E_GROUP;
if (group && group !== "story" && !ALONE.includes(group)) throw new Error(`E2E_GROUP is story, ${ALONE.join(" or ")}, not ${group}`);
const alone = (name: string): string => `**/${name}.spec.ts`;

// npm run test:e2e builds the app, then runs these against a local MongoDB (tests/e2e/global-setup.ts).
export default defineConfig({
  testDir: "tests/e2e",
  ...(group === "story" ? { testIgnore: ALONE.map(alone) } : group ? { testMatch: alone(group) } : {}),
  globalSetup: "./tests/e2e/global-setup.ts",
  // One story, in order: the admin invites the contributor who then signs in, and so on.
  workers: 1,
  fullyParallel: false,
  // The longest hold for three of an authenticator's codes, each good once and half a minute, before they've done anything.
  timeout: 180_000 * patience,
  expect: { timeout: 10_000 * patience },
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    extraHTTPHeaders: { "x-a6g-viewer-ip": DEFAULT_IP, "x-a6g-origin": ORIGIN_SECRET },
    actionTimeout: 10_000 * patience,
    navigationTimeout: 20_000 * patience,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
