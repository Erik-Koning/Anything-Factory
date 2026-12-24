// A container for a branch the factory itself is about to run: the merge queue's scratch worktree, whose gate and
// tests are the member's code. A branch's migrations and a step of the team's own on a commit run in one too. Nobody's
// identity and no login go in; it reaches the hosts and ports a member does.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Team } from "../config.ts";
import type { Listing } from "../commands/harness.ts";
import { FACTORY_ROOT } from "../paths.ts";
import { checkoutOf, NODE } from "./box.ts";
import { inBox } from "./boxed.ts";
import { headOf, refsNow } from "./git.ts";
import { builtFor } from "./image.ts";
import { openBox } from "./run.ts";

export interface GateBox {
  // `command` as this machine starts it to run in there.
  command(words: string[]): string[];
  // The suite's listing (listSuite, commands/harness.ts), made in there.
  list(config: string): Listing | string;
  // Its git folder where the worktree is now.
  follow(): void;
  close(): void;
}
const LIST_MS = 4 * 60_000;
// `hosts` and `ports`: what else than a member's it reaches, for one of the team's own steps (lib/steps.ts).
export async function openGate(
  team: Team,
  run: string,
  scratch: string,
  { hosts = team.hosts, ports }: { hosts?: string[]; ports?: number[] } = {}
): Promise<GateBox | null> {
  if (!team.sandbox) return null;
  const built = builtFor(run);
  if (!built) throw new Error(`the members' image isn't made yet: a6g register ${team.name}`);
  const checkout = checkoutOf(scratch, team.home);
  const box = await openBox({
    team,
    run,
    image: built.image,
    sandbox: team.sandbox,
    checkout,
    session: "",
    member: null,
    hosts,
    ...(ports ? { ports } : {}),
    // The worktree is made again for each merge, and its container's folders with it.
    anew: true,
  });
  return {
    command: (words) => inBox(box.name, checkout.path, words),
    list: (config) => {
      const [program = "", ...args] = inBox(box.name, checkout.path, [NODE, join(FACTORY_ROOT, "lib", "sandbox", "list.ts"), checkout.path, config]);
      const listed = spawnSync(program, args, { encoding: "utf8", timeout: LIST_MS, maxBuffer: 64 * 1024 * 1024 });
      try {
        const said = JSON.parse(listed.stdout.trim().split("\n").pop() ?? "") as Listing | string;
        if (typeof said === "string" || (Number.isInteger(said.total) && Array.isArray(said.files) && Array.isArray(said.journeyFiles) && said.byJourney))
          return said;
      } catch {}
      return `it wrote no listing (${(listed.stderr || listed.error?.message || "").trim().split("\n").pop() ?? ""})`;
    },
    follow: () => void box.inside("settle", { refs: refsNow(checkout), follow: headOf(checkout) }),
    close: box.close,
  };
}
