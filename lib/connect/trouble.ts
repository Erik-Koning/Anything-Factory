// A connection that doesn't work is told of: in a6g status --json (lib/health.ts), and to the operator, once for each
// failure, through what still reaches them. Not for a blip: only once it has gone wrong for ten minutes. When it works
// again they hear that too, in one line.
import { hostname } from "node:os";
import { type Channel, recordSend } from "../channels.ts";
import { localTime } from "../util.ts";
import { changeHealth, connectionsOf, healthOf, KIND_IDS, type KindId, KINDS } from "./connections.ts";

const FAILING_MS = 10 * 60_000;

export interface Trouble {
  kind: KindId;
  title: string;
  problem: string;
  since: string;
}
// The team's connections that have failed for ten minutes, by when they were last tried.
export function troublesOf(team: string): Trouble[] {
  const connections = connectionsOf(team);
  const health = healthOf(team);
  return KIND_IDS.flatMap((kind) => {
    const { problem, since, at } = health[kind] ?? {};
    if (!connections[kind] || !problem || !since || !at || Date.parse(at) - Date.parse(since) < FAILING_MS) return [];
    return [{ kind, title: KINDS[kind].title, problem, since }];
  });
}

// One message through each channel but the connections that fail now themselves. Whether any of them took it, or there
// was none to take it: then the notification on this machine is all there is.
async function say(
  reach: Channel[],
  failing: readonly string[],
  subject: string,
  text: string,
  team: string,
  log: (text: string) => void
): Promise<boolean> {
  const through = reach.filter(({ name }) => !failing.includes(name));
  let went = !through.length;
  for (const channel of through) {
    let problem: string | null;
    try {
      problem = await channel.send(subject, `${text}\n\nSent by the Anything Factory on ${hostname()}.\n`, team);
    } catch (error) {
      problem = (error as Error).message;
    }
    recordSend(channel.name, problem);
    if (problem) log(`couldn't say by ${channel.name} that ${subject}: ${problem}`);
    else went = true;
  }
  return went;
}

export async function tellTroubles(
  { team, title, now }: { team: string; title: string; now: number },
  reach: () => Channel[],
  notify: (title: string, text: string) => void,
  log: (text: string) => void
): Promise<void> {
  const health = healthOf(team);
  const failing = KIND_IDS.filter((kind) => health[kind]?.problem);
  for (const { kind, title: name, problem, since } of troublesOf(team)) {
    const { told, tried } = health[kind] ?? {};
    // Nobody could be reached: tried again as long after as it took to be said at all.
    if (told || (tried && now - Date.parse(tried) < FAILING_MS)) continue;
    const text = `${name} hasn't worked for ${team} since ${localTime(new Date(since))}: ${problem}. Nothing goes through it until it does. a6g connect ${kind} --team ${team} --test tries it; a6g disconnect ${kind} --team ${team} turns it off.`;
    if (!tried) notify(title, text);
    const went = await say(reach(), failing, `[${title}] ${name} isn't working`, text, team, log);
    changeHealth(team, kind, (now_) =>
      now_?.problem ? { ...now_, tried: new Date(now).toISOString(), ...(went ? { told: true } : {}) } : (now_ ?? null)
    );
    if (went) log(`told the operator that ${kind} isn't working`);
  }
  for (const kind of KIND_IDS) {
    const again = health[kind]?.again;
    if (!again || !connectionsOf(team)[kind]) continue;
    const text = `${KINDS[kind].title} works again for ${team}. It hadn't since ${localTime(new Date(again))}.`;
    notify(title, text);
    await say(reach(), failing, `[${title}] ${KINDS[kind].title} works again`, text, team, log);
    changeHealth(team, kind, (now_) => {
      if (!now_) return null;
      const { again: _said, ...rest } = now_;
      return rest;
    });
  }
}
