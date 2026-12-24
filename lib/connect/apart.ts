// What a connection does in a look is many small things at one service: questions, issues, events. Each is done apart from
// the others, so one that can't be done (a post somebody deleted, an issue that's gone) never holds up what comes after
// it. What failed is tried again later and later; what's one item's own fault is set aside after a few tries, and that's
// said once. Until then the connection says what's wrong with it, as it does for the service itself, whose refusal (our
// key, its limit) ends the look and counts against no item.
import { Refused } from "../tasks/model.ts";
import { CallProblem } from "./problem.ts";

export interface Failure {
  tries: number;
  next: number;
  why: string;
  aside?: true;
}
export type Failures = Record<string, Failure>;
export const TRIES = 5;
// A little under a minute, so the next look but one doesn't miss it by a second; then four times as long each time.
const FIRST_MS = 50_000;
const LONGEST_MS = 15 * 60_000;

export interface Apart {
  // Does one, and says whether it was done now. `what` names it to the operator.
  each(id: string, what: string, act: () => Promise<void>): Promise<boolean>;
  // Everything was looked at: what isn't there any more is forgotten, and what still fails is thrown, to be said.
  end(): void;
}

export function apart(failures: Failures, now: number, { say, keep }: { say: (text: string) => void; keep: () => void }): Apart {
  const looked = new Set<string>();
  let unclear = 0;
  return {
    each: async (id, what, act) => {
      looked.add(id);
      const had = failures[id];
      if (had && (had.aside || had.next > now)) return false;
      try {
        await act();
      } catch (error) {
        const whose = error instanceof CallProblem ? error.whose : error instanceof Refused ? "item" : "either";
        if (whose === "service") throw error;
        const tries = (had?.tries ?? 0) + 1;
        const why = `${what}: ${(error as Error).message.split("\n")[0]?.slice(0, 400) || "it failed"}`;
        const aside = whose === "item" && tries >= TRIES;
        const wait = FIRST_MS * 4 ** (tries - 1);
        failures[id] = { tries, next: now + (whose === "item" ? wait : Math.min(wait, LONGEST_MS)), why, ...(aside ? { aside } : {}) };
        keep();
        if (aside) say(`set aside after ${tries} tries, and the rest goes on: ${why}`);
        // Two in a row is likely the service: the rest waits for the next look, which starts with what hasn't failed.
        if (whose === "either" && ++unclear > 1) throw error;
        return false;
      }
      unclear = 0;
      if (had) {
        delete failures[id];
        keep();
      }
      return true;
    },
    end: () => {
      for (const id of Object.keys(failures)) if (!looked.has(id)) delete failures[id];
      keep();
      const still = Object.values(failures).find((one) => !one.aside);
      if (still) throw new Error(still.why);
    },
  };
}
