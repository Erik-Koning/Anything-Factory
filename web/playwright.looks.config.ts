import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

// npm run looks: a picture of each page as it's served (tests/looks/looks.spec.ts), against the end-to-end tests' own world.
export default defineConfig({
  ...base,
  testDir: "tests/looks",
  testMatch: "**/*.spec.ts",
  testIgnore: [],
  timeout: 600_000,
  outputDir: "test-results/looks-run",
});
