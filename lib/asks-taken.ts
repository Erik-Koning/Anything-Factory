// Which of the web app's asks about its part in a team this machine has taken (lib/macs.ts), by their signatures, each once:
// kept here, since where an ask stands in the team's store is what anybody who can write there says. An ask copied under a
// new id, or one that's over and is said to be under way again, isn't acted on.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ORDERS } from "./orders.ts";
import type { Control } from "./tasks/controls.ts";
import { signatureMark } from "./tasks/signed.ts";
import { readJson, writeJson } from "./util.ts";

// `open`: the watchdog carries it on. `stopped`: only its operator does, at this machine's terminal. `over`: nobody does.
export type Took = "open" | "stopped" | "over";
type Taken = Record<string, { of: string; is: Took }>;
type Ask = Pick<Control, "id" | "proof">;

const KEPT = 2000;
const file = join(ORDERS, "asks-taken.json");
const markOf = ({ proof }: Ask): string => signatureMark(proof ?? "");
const all = (): Taken => readJson<Taken>(file, {});

// How this machine has it with the ask: null when it never took it, and "over" for a copy of one it took.
export function tookOf(ask: Ask): Took | null {
  const was = all()[markOf(ask)];
  if (!was) return null;
  return was.of === ask.id ? was.is : "over";
}
export function took(ask: Ask, is: Took): void {
  const { [markOf(ask)]: _was, ...rest } = all();
  mkdirSync(ORDERS, { recursive: true });
  writeJson(file, Object.fromEntries([...Object.entries(rest), [markOf(ask), { of: ask.id, is }]].slice(-KEPT)));
}
