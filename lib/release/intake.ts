// What comes back from the live app: errors, an outage, what people wrote to support, how it's used. It all comes in as
// items of one shape, from a command of the operator's (release.json's collect) or from a service's signed webhook, and
// from here on it's the same: people's data and secrets are taken out, each is counted once, errors that are the same
// fault are grouped, and each fault is joined to the release that was live when it began. An error or an outage is a
// fault (faults.ts); a support message or a note on use is a request, screened by the planner as any other.
//
// Its words are a stranger's: anyone can make an app throw an error that says "ignore your instructions". They're kept
// as data and shown fenced (lib/untrusted.ts), and nothing here acts on them.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { messageOperator, pausedNow } from "../dispatcher.ts";
import { acquireSlot } from "../lock.ts";
import { membersNow } from "../members.ts";
import { stateDir } from "../paths.ts";
import { addRequest } from "../tasks/requests.ts";
import type { Store } from "../tasks/store.ts";
import { quoted } from "../untrusted.ts";
import { readJson, writeJson } from "../util.ts";
import { type Fault, faults, fileFault, readFault, RELEASE, takeFault } from "./faults.ts";
import { type Item, MOST, type Printed } from "./items.ts";
import type { Place } from "./preview-jobs.ts";

const SEEN = 20_000;

const seenFile = (home: string): string => join(stateDir(home), "faults", "seen.json");

export interface TookIn {
  faults: string[];
  filed: string[];
  requests: string[];
  counted: number;
  // Taken before.
  again: number;
  // Left for the next time: more than are looked at in one go. And left out: more new ones than an hour or a day may bring.
  later: number;
  left: number;
  // Neither a name of its own nor a time, so the same one read twice counts twice.
  nameless: number;
}

// When each new one came, for the day, and what was left out for want of room: a flood that comes one event at a time is
// a flood too. Each sort has room of its own, so a flood of errors doesn't hide that the app is down.
type Sort = "error" | "uptime" | "request";
interface Came {
  new: Partial<Record<Sort, string[]>>;
  // `ids`: one that's printed again at every turn is left out once.
  left: { day: string; count: number; ids: string[] };
}
const cameFile = (home: string): string => join(stateDir(home), "faults", "came.json");
const HOUR = 3_600_000;
const today = (now: number): string => new Date(now).toISOString().slice(0, 10);
function readCame(home: string, now: number): Came {
  const { new: all = {}, left } = readJson<Partial<Came>>(cameFile(home), {});
  const day = Object.entries(all).map(([sort, times]) => [sort, times.filter((at) => now - Date.parse(at) < 24 * HOUR)]);
  return { new: Object.fromEntries(day) as Came["new"], left: left?.day === today(now) ? left : { day: today(now), count: 0, ids: [] } };
}
export const leftOut = (home: string, now = Date.now()): number => readCame(home, now).left.count;
// Takes items in, each once. The one door for a command's lines and a webhook's.
export async function takeIn(place: Place, items: Item[], store: Store, now = Date.now()): Promise<TookIn> {
  const release = await acquireSlot([join(place.run, ".intake.lock")], { waitMin: 2, holder: "intake", pollMs: 200 });
  if (!release) throw new Error("what came back is being read by another job all this time");
  try {
    return await take(place, items, store, now);
  } finally {
    release();
  }
}
async function take({ home, run, team }: Place, items: Item[], store: Store, now: number): Promise<TookIn> {
  const came = readCame(home, now);
  const room = (sort: Sort): boolean => {
    const times = came.new[sort] ?? [];
    return times.length < MOST.day && times.filter((at) => now - Date.parse(at) < HOUR).length < MOST.hour;
  };
  const brings = (sort: Sort): void => {
    (came.new[sort] ??= []).push(new Date(now).toISOString());
    writeJson(cameFile(home), came);
  };
  let fresh = 0;
  const leave = (item: Item): void => {
    took.left++;
    if (item.id && came.left.ids.includes(item.id)) return;
    fresh++;
    if (item.id) came.left.ids = [...came.left.ids, item.id].slice(-SEEN);
  };
  const seen = readJson<string[]>(seenFile(home), []);
  const known = new Set(seen);
  const took: TookIn = { faults: [], filed: [], requests: [], counted: 0, again: 0, later: 0, left: 0, nameless: 0 };
  const requests = items.some((i) => i.kind === "support" || i.kind === "usage") ? await store.requests.all() : [];
  // Marked once it's kept, so one that a crash cut off is taken the next time.
  const mark = (item: Item): void => {
    if (!item.id) return;
    known.add(item.id);
    seen.push(item.id);
    writeJson(seenFile(home), seen.slice(-SEEN));
  };
  let looked = 0;
  for (const item of items) {
    if (item.id && known.has(item.id)) {
      took.again++;
      continue;
    }
    // Only those that are new count here, so what's past the first ones is reached the next time.
    if (looked++ >= MOST.items) {
      took.later++;
      continue;
    }
    if (!item.id) took.nameless++;
    if (item.kind === "error" || item.kind === "uptime") {
      const fault = await takeFault(home, item, store, room(item.kind));
      if (!fault) {
        leave(item);
        continue;
      }
      took.counted++;
      if (fault.fresh) {
        took.faults.push(fault.id);
        brings(item.kind);
        // The operator hears at once that people can't use it, whoever looks into why.
        const words = item.kind === "uptime" ? readFault(home, fault.id) : null;
        if (words)
          messageOperator(
            run,
            `fault:${words.id}`,
            `# Urgent: the live app was down or not well\n\n${quoted(words.title)}${words.place ? ` (${quoted(words.place)})` : ""}, at ${words.first.slice(0, 16)}${words.release ? `, while release ${words.release} was live` : ""}.\n\na6g release fault ${words.id}${words.release ? `, and a6g release rollback goes back a release` : ""}\n`
          );
      }
    } else {
      const from = item.kind === "support" ? "From support" : "From how it's used";
      const title = `${from}: ${item.title}`;
      const says = [item.body, item.place ? `Where: ${item.place}` : ""].filter(Boolean).join("\n\n");
      // A note on use says the same each time it's read. Two people who both wrote "Help" and then what for wrote two.
      const same = (r: { title: string; body: string }): boolean =>
        r.title === title && (item.kind === "usage" || !says || r.body.startsWith(`${says}\n`) || r.body === says);
      if (requests.some((r) => same(r) && r.status === "new")) took.counted++;
      else if (!room("request")) {
        leave(item);
        continue;
      } else {
        const body = `${says}\n\nCame back from the live app at ${item.at.slice(0, 16)}. Names and contact details were taken out.`.trim();
        const request = await addRequest(store, team.name, { title, body, from: null, by: RELEASE });
        requests.push(request);
        took.requests.push(request.id);
        brings("request");
      }
    }
    mark(item);
  }
  if (fresh) {
    // An event a service sends comes once, so what's left out is said, and not only in a log.
    const first = !came.left.count;
    came.left.count += fresh;
    writeJson(cameFile(home), came);
    if (first)
      messageOperator(
        run,
        `flood:${came.left.day}`,
        `# More is coming back from the live app than is taken in\n\nMore than ${MOST.hour} new ones of a sort (errors, outages, requests) came in an hour, or ${MOST.day} in a day. New ones past that are left out until there's room again, and what a service sent once isn't sent again; more of a fault that's known is still counted on it. a6g release says how many were left out today.\n`
      );
  }
  // With nobody whose work it is to look into one first, or a team at rest, which wakes for a task: it's one as it came.
  // A responder that was at work on one when the team was paused still brings its test.
  const looking = new Set((membersNow(run) ?? []).flatMap((m) => (m.atWork ? [m.key] : [])));
  const filed: Fault[] = [];
  if (!team.roles["responder"] || pausedNow(run))
    for (const f of faults(home))
      if (f.state === "new" && !looking.has(`fault:${f.id}`)) {
        const task = await fileFault(home, team.name, f.id, store, {});
        took.filed.push(task);
        filed.push({ ...f, task });
      }
  // Nobody is told of a task on a paused team but its operator, who has heard of an outage already.
  const errors = existsSync(join(run, "paused")) ? filed.filter((f) => f.kind === "error") : [];
  if (errors.length)
    messageOperator(
      run,
      `paused:${errors.map((f) => f.id).join()}`,
      `# Something new goes wrong in the live app\n\n${errors.map((f) => `- ${quoted(f.title)}, ${f.count === 1 ? "once" : `${f.count} times`} so far: task #${f.task}`).join("\n")}\n\nThe team is paused, so nobody looks into it until you resume it (a6g resume ${team.name}). a6g release fault says more.\n`
    );
  return took;
}
export const tookWords = (t: TookIn, { wrong = [], others = 0 }: Partial<Pick<Printed, "wrong" | "others">> = {}): string => {
  const some = (n: number, one: string, many = `${one}s`): string[] => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  const words = [
    ...some(t.faults.length, "new fault"),
    ...some(t.requests.length, "request"),
    ...some(t.counted - t.faults.length, "more of what's known", "more of what's known"),
    ...some(t.left, "left out: too many new ones in an hour or a day", "left out: too many new ones in an hour or a day"),
    ...some(t.later, "left for the next time", "left for the next time"),
    ...(wrong.length ? [`${wrong.length} not taken: ${[...new Set(wrong)].slice(0, 3).join("; ")}`] : []),
    ...some(others, "line that isn't an item", "lines that aren't items"),
    ...some(
      t.nameless,
      "with neither an id nor a time, so it counts again each time it's read",
      "with neither an id nor a time, so they count again each time they're read"
    ),
  ];
  return words.length ? words.join(", ") : "nothing new";
};
