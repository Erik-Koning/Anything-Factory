// That the tests which need a real browser or a real Docker engine have one, where they're meant to (CI sets
// A6G_TESTS_NEED): elsewhere they're left out without a word, which once hid them from CI for months.
import { engine } from "./engine.ts";
import "./helpers.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { browserProblem } from "../lib/browser.ts";

const needs = (process.env.A6G_TESTS_NEED ?? "").split(/\s+/);

test("the browser the page checks drive is here", { skip: !needs.includes("browser") && "nobody said it must be" }, () =>
  assert.equal(browserProblem(), null)
);
test("a Docker engine with the image the containers start from is here", { skip: !needs.includes("engine") && "nobody said it must be" }, () =>
  assert.equal("skip" in engine ? engine.skip : null, null)
);
