#!/usr/bin/env node
// In a container (gate.ts): the suite's listing in <folder> with <config>, as one line of JSON.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSuite } from "../commands/harness.ts";

const [dir = "", config = ""] = process.argv.slice(2);
console.info(JSON.stringify(await listSuite(dir, config, join(tmpdir(), "a6g-list"))));
