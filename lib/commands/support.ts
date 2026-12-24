// a6g support [<team>…] [--out <file>]: what the factory says of itself (lib/support.ts), in a file for whoever helps. It
// is written here and sent nowhere: the operator reads it, and sends it if they choose.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { underHome } from "../orders.ts";
import { A6G_HOME, readRegistry } from "../paths.ts";
import { operatorOnly } from "../session.ts";
import { bundleOf } from "../support.ts";
import { die, parseArgs } from "../util.ts";
import { teamNames } from "./team.ts";

export async function support(argv: string[]): Promise<number> {
  operatorOnly("support");
  const { positional, options } = parseArgs(argv);
  if (options["out"] !== undefined && typeof options["out"] !== "string") die("usage: a6g support [<team>…] [--out <file>]");
  const entries = (positional.length ? positional : teamNames()).map((name) => readRegistry(name) ?? die(`no team named ${name}`));
  const bundle = await bundleOf(entries);
  const file = options["out"]
    ? resolve(options["out"])
    : join(A6G_HOME, "support", `a6g-support-${new Date().toISOString().slice(0, 19).replaceAll(":", "")}.json`);
  if (existsSync(file)) die(`${file} is there already`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(bundle, null, 2)}\n`, { mode: 0o600 });
  console.info(
    `a6g: wrote ${underHome(file)}. It was sent to nobody. Read it before you send it on: it should hold no name, no words from a task, no path and no key.`
  );
  return 0;
}
