// Which of the web app's asks about its part in a team this machine has taken (lib/macs.ts), by their signatures, each once:
// kept here, since where an ask stands in the team's store is what anybody who can write there says. An ask copied under a
// new id, or one that's over and is said to be under way again, isn't acted on. The last word on each is kept too, and said
// again when the store was away for it.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ORDERS } from "./orders.ts";
import type { Control } from "./tasks/controls.ts";
import type { MacProgress } from "./tasks/mac.ts";
import { signatureMark } from "./tasks/signed.ts";
import { readJson, writeJson } from "./util.ts";

// `open`: the watchdog carries it on. `stopped`: only its operator does, at this machine's terminal. `over`: nobody does.
export type Took = "open" | "stopped" | "over";
export type LastWord = Omit<MacProgress, "of">;
type Taken = Record<string, { of: string; is: Took; said?: LastWord }>;
type Ask = Pick<Control, "id" | "proof">;
// As the Mac that's asked, or as the lead that sees to the team's rules for another (applyMacAsks): each its own file.
export type Part = "asked" | "lead";

const KEPT = 2000;
const fileOf = (part: Part): string => join(ORDERS, part === "asked" ? "asks-taken.json" : "asks-led.json");
const markOf = ({ proof }: Ask): string => signatureMark(proof ?? "");
const all = (part: Part): Taken => readJson<Taken>(fileOf(part), {});

// How this machine has it with the ask: null when it never took it, and "over" for a copy of one it took.
export function tookOf(ask: Ask, part: Part = "asked"): Took | null {
  const was = all(part)[markOf(ask)];
  if (!was) return null;
  return was.of === ask.id ? was.is : "over";
}
// Its last word on an ask that it stopped at or finished, or null.
export function lastWord(ask: Ask): LastWord | null {
  const was = all("asked")[markOf(ask)];
  return was?.of === ask.id && was.is !== "open" ? (was.said ?? null) : null;
}
export function took(ask: Ask, is: Took, { said, part = "asked" }: { said?: LastWord; part?: Part } = {}): void {
  const { [markOf(ask)]: _was, ...rest } = all(part);
  mkdirSync(ORDERS, { recursive: true });
  writeJson(fileOf(part), Object.fromEntries([...Object.entries(rest), [markOf(ask), { of: ask.id, is, ...(said ? { said } : {}) }]].slice(-KEPT)));
}
