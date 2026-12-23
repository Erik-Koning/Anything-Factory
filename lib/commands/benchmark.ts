// a6g benchmark <file>: how many of the defects known to have been in one version a panel found (lib/benchmark.ts).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Benchmark, benchmarkProblems, scoreOf, scoreText } from "../benchmark.ts";
import { parseArgs } from "../util.ts";

const USAGE = `usage: a6g benchmark <file.json> [--json]
  { "version": "<commit>", "scope": "<which journeys>",
    "defects":  [{ "id": "12", "what": "…", "severity": "major", "there": "<file:line at that commit>" or false }],
    "findings": [{ "id": "f1", "seat": "walker:donor", "what": "…", "matches": ["12"], "real": true }] }
  A finding that matches no known defect says whether it's real.`;

export function benchmark(argv: string[]): number {
  const { positional, options } = parseArgs(argv, { booleans: ["json"] });
  const [file] = positional;
  if (!file) {
    console.error(USAGE);
    return 2;
  }
  let input: Benchmark;
  try {
    input = JSON.parse(readFileSync(resolve(file), "utf8")) as Benchmark;
  } catch (error) {
    console.error(`benchmark: couldn't read ${file} as JSON: ${(error as Error).message.split("\n")[0]}`);
    return 2;
  }
  const problems = benchmarkProblems(input);
  if (problems.length) {
    console.error(`benchmark: ${problems.join("\n")}\n${USAGE}`);
    return 2;
  }
  console.info(options["json"] === true ? JSON.stringify(scoreOf(input), null, 2) : scoreText(input));
  return 0;
}
