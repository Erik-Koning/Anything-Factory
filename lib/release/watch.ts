// What the looks at a release that's just gone live say of it: whether it goes back, has held, or is asked again.
//
// "Well" is counted here. As many failures in a row as the file says take it back, and so does a third of its last looks,
// or of all of them at the end: an app that fails every other time isn't well either. A look nobody could take, for want
// of a connection, says nothing. After a gap (the machine slept) what was seen before it says nothing either.
import type { Watch } from "./config.ts";

export interface Looked {
  // When it was asked, and when it had said.
  at: number;
  done: number;
  // What's wrong, or null. `unknown`: this machine has no connection, so nobody can say from here.
  wrong: string | null;
  unknown?: boolean;
}
// A look that comes this much later than it should, or takes this long: the machine was away.
const GAP_MS = 60_000;
// How long nobody could say how it is before that's how it ends.
const DARK_MS = 24 * 60 * 60_000;

export type Verdict =
  | { is: "asked again"; row: number }
  | { is: "back"; why: string }
  | { is: "unknown"; since: number; ends: boolean }
  // It held, but for so many of its looks.
  | { is: "held"; bad: number; asked: number };

export function verdict(looks: Looked[], until: number, { everySec, failures }: Pick<Watch, "everySec" | "failures">): Verdict {
  const last = looks.at(-1);
  if (!last) return { is: "asked again", row: 0 };
  const away = (look: Looked, i: number): boolean => look.at - (looks[i - 1]?.done ?? look.at) > everySec * 1000 + GAP_MS;
  const slow = (look: Looked): boolean => look.done - look.at > 3 * GAP_MS;
  const from = Math.max(looks.findLastIndex(away), looks.findLastIndex(slow) + 1, 0);
  if (last.unknown) {
    const since = looks[looks.findLastIndex((look) => !look.unknown) + 1]?.at ?? last.at;
    return { is: "unknown", since, ends: last.done - since > DARK_MS };
  }
  const known = looks.slice(from).filter((look) => !look.unknown);
  const bad = (some: Looked[]): number => some.filter((look) => look.wrong !== null).length;
  const row = known.length - 1 - known.findLastIndex((look) => look.wrong === null);
  if (row >= failures) return { is: "back", why: `its health check failed ${row} times in a row: ${last.wrong}` };
  const often = (some: Looked[]): Verdict | null =>
    bad(some) >= Math.max(failures, some.length / 3)
      ? {
          is: "back",
          why: `its health check failed ${bad(some)} of its last ${some.length} times: ${some.findLast((look) => look.wrong !== null)?.wrong}`,
        }
      : null;
  const lately = known.slice(-5 * failures);
  const unwell = lately.length === 5 * failures ? often(lately) : null;
  if (unwell) return unwell;
  // Asked at least as often as it takes to fail, so a watch that was away doesn't end on one look.
  if (row > 0 || known.length < failures || last.done < until) return { is: "asked again", row };
  return often(known) ?? { is: "held", bad: bad(known), asked: known.length };
}
