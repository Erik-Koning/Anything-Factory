// Secrets the operator sets here for a team that's blocked on one (lib/tasks/sealed.ts): which Mac a team's secret is
// sealed to, where each ask stands, and the ask itself. The value never reaches this server: the browser seals it to
// the team's lead and sends what comes out, which is kept under the ask for SEALED_MINUTES and then dropped (the lead
// deletes it as soon as it has stored it). Only an admin sets one, with a code from their authenticator
// (app/t/[team]/secret-actions.ts).
//
// A secret is sealed only to a Mac that is, as far as this site can tell, the team's lead and the operator's own: the
// one Mac whose reports say it leads the team (two that both say so are refused, as one of them isn't), linked to an
// admin's account. A member's Mac can say it leads a team, and a member of a team on several machines can read its
// database: sealing to a key such a Mac reports would hand that member the secret.
import { sealedDigest } from "../../lib/tasks/signed.ts";
import { machinesRunning, online } from "../../lib/fleet.ts";
import { actedControl, type Control } from "../../lib/tasks/controls.ts";
import type { Approval, Task } from "../../lib/tasks/model.ts";
import {
  CLOCK_SKEW_MINUTES,
  keyId,
  parseSealed,
  type SealKey,
  SEALED_MINUTES,
  secretControl,
  secretsOf,
  type SecretOutcome,
  shownKeyId,
} from "../../lib/tasks/sealed.ts";
import { runsTeam, type Viewer } from "./access.ts";
import { notGranted } from "./db.ts";
import { Refused, storeFor } from "./factory.ts";
import { linkedMachines, type Machine, ownersOf } from "./machines.ts";

// The Mac a team's secrets are sealed to, as a page offers it: its name, key and the key's id (`kid`, and `shown` as a
// person compares it with a6g connect at the Mac); or why there's none (`problem`), in words that say what to do.
export interface SecretLead {
  machine: string | null;
  key: SealKey | null;
  kid: string | null;
  shown: string | null;
  // When it last reported, and whether that's within the last few minutes.
  at: string | null;
  online: boolean;
  problem: string | null;
}

type Owner = Pick<Viewer, "admin" | "teams" | "given">;

// The lead, from the linked machines and their owners, before the key's id is worked out. Pure.
export function leadFrom(
  machines: readonly Machine[],
  owners: ReadonlyMap<string, Owner>,
  team: string
): { machine: Machine | null; problem: string | null } {
  const running = machinesRunning(
    machines.filter((m) => runsTeam(owners.get(m.userId), team)),
    team
  );
  const leads = running.filter((r) => r.part === "lead" && r.machine.teams.some((t) => t.name === team && t.part === "lead" && t.store === "mongo"));
  if (!leads.length)
    return {
      machine: null,
      problem:
        "No Mac linked to this site says it leads the team, so there's no key to seal it to. Link the team's Mac (a6g connect app on it), or set the secret at that Mac.",
    };
  if (leads.length > 1)
    return {
      machine: null,
      problem: `${leads.map((l) => l.machine.name).join(" and ")} ${leads.length === 2 ? "both" : "each"} say they lead the team, so it isn't sealed to any of them: unregister it where it doesn't run, or set the secret at the right Mac.`,
    };
  const lead = leads[0]?.machine ?? null;
  if (!lead) return { machine: null, problem: "No Mac leads the team." };
  if (!owners.get(lead.userId)?.admin)
    return {
      machine: lead,
      problem: `The team's lead, ${lead.name}, is linked to a member's account, not an admin's, and a secret is sealed only to an admin's Mac: set it at ${lead.name}.`,
    };
  if (!lead.sealKey)
    return {
      machine: lead,
      problem: `${lead.name} runs ${lead.factory ? `factory ${lead.factory}, which` : "a factory version that"} can't take a secret from here. Install a newer factory on it (a6g self-install): its next report, within five minutes, carries the key. Or set the secret at ${lead.name}.`,
    };
  // One that hasn't reported for a while may wake within the hour: that's said beside the form, not refused.
  return { machine: lead, problem: null };
}

// The Mac a team's secrets are sealed to now.
export async function secretLeadOf(team: string, now = Date.now()): Promise<SecretLead> {
  const machines = await linkedMachines({ teams: [team] });
  const { machine, problem } = leadFrom(machines, await ownersOf(machines), team);
  const key = problem ? null : (machine?.sealKey ?? null);
  const kid = key ? await keyId(key) : null;
  return {
    machine: machine?.name ?? null,
    key,
    kid,
    shown: kid ? shownKeyId(kid) : null,
    at: machine?.at ?? null,
    online: machine ? online(machine, now) : false,
    problem,
  };
}

// A blocked task's secret as a page shows it: where it goes, the Mac it's sealed to, and where the newest ask stands.
export interface SecretView {
  destination: string;
  lead: SecretLead;
  state: { outcome: SecretOutcome; said: string; at: string; machine: string } | null;
}

// Each blocked task of `tasks` that waits on a secret, by its id: read only when there's one, so a team with none
// reads no machines.
export async function secretViewsOf(
  team: string,
  tasks: readonly Task[],
  controls: readonly Control[],
  now = Date.now()
): Promise<Map<string, SecretView>> {
  const waiting = tasks.filter((t) => t.status === "blocked" && t.ask?.secret);
  if (!waiting.length) return new Map();
  const lead = await secretLeadOf(team, now);
  const states = secretsOf(controls, now);
  return new Map(
    waiting.map((t) => {
      const state = states.get(t.id);
      // An ask for another destination than the task's now is an earlier one: the form is offered afresh.
      const current = state && state.ask.destination === t.ask?.secret ? state : null;
      return [
        t.id,
        {
          destination: t.ask?.secret ?? "",
          lead,
          state: current ? { outcome: current.outcome, said: current.said, at: current.at, machine: current.ask.machine } : null,
        },
      ];
    })
  );
}

export const SEALED_FORM_CHARS = 32 * 1024;

// The operator's ask, from the form (its fields as the browser sent them, `sealed` as JSON), by an admin's stakeholder
// id: refused unless the task still waits on that very destination, the lead and its key are the ones the page sealed
// to, what came is sealed as the page seals, and no earlier ask for the task still waits. Resolves to the ask and the
// Mac it waits for.
export async function setSecretFromWeb(
  team: string,
  // `yes`: whose it is, where the team's organisation says who stores a secret (approvals.ts). `waited`: it was sealed
  // when the first person asked, and a second has agreed since.
  ask: { task: string; destination: string; kid: string; at: string; sealed: string; from: string; yes?: () => Promise<Approval[]>; waited?: boolean },
  now = Date.now()
): Promise<{ control: Control; lead: SecretLead; task: Task }> {
  const store = storeFor(team);
  if (!store.sealed) throw new Refused("This team's tasks aren't kept where a secret can wait for its Mac.");
  const task = await store.tasks.get(ask.task);
  if (!task) throw new Refused(`There's no task #${ask.task} on this team.`);
  if (task.status !== "blocked" || !task.ask?.secret) throw new Refused(`#${task.id} doesn't wait on a secret any more: the team moved it on.`);
  if (task.ask.secret !== ask.destination)
    throw new Refused(
      `The team changed where #${task.id}'s secret goes after this page was loaded: it goes to ${task.ask.secret} now. Read it again, then set it.`
    );
  const lead = await secretLeadOf(team, now);
  if (lead.problem || !lead.machine || !lead.kid) throw new Refused(lead.problem ?? "There's no Mac to seal it to.");
  if (lead.kid !== ask.kid) throw new Refused(`${lead.machine}'s key changed after this page was loaded: reload it, then set the secret again.`);
  let parsed: unknown;
  try {
    parsed = ask.sealed.length <= SEALED_FORM_CHARS ? JSON.parse(ask.sealed) : null;
  } catch {
    parsed = null;
  }
  const sealed = parseSealed(parsed);
  if (!sealed || sealed.kid !== lead.kid)
    throw new Refused("That didn't come sealed the way this page seals a secret: reload the page, then set it again.");
  const at = Date.parse(ask.at);
  if (Number.isNaN(at) || at - now > CLOCK_SKEW_MINUTES * 60_000 || now - at > (ask.waited ? SEALED_MINUTES : CLOCK_SKEW_MINUTES) * 60_000)
    throw new Refused("This device's clock is more than a quarter of an hour out: set it right, then set the secret again.");
  const open = secretsOf(await store.controls.all(), now).get(task.id);
  if (open && open.ask.destination === ask.destination && (open.outcome === "asked" || open.outcome === "started"))
    throw new Refused(`It was set already and waits for ${open.ask.machine}: it says here when it's stored.`);
  const approvals = (await ask.yes?.()) ?? [];
  const control = await store.controls.create({
    ...secretControl(team, `web:${ask.from}`, {
      task: task.id,
      destination: ask.destination,
      machine: lead.machine,
      kid: lead.kid,
      at: ask.at,
      sealed: sealedDigest(sealed),
    }),
    ...(approvals.length ? { approvals } : {}),
  });
  try {
    await store.sealed.put({
      control: control.id,
      team,
      task: task.id,
      destination: ask.destination,
      machine: lead.machine,
      at: ask.at,
      sealed,
      expires: new Date(now + SEALED_MINUTES * 60_000).toISOString(),
    });
  } catch (error) {
    // Its value is kept under the ask's own number, so the ask was written first: with no value to come it's called off,
    // or the page would wait an hour for a Mac that has nothing to store, and take no other meanwhile.
    console.error("secrets: a sealed value wasn't kept:", (error as Error).message);
    const why = notGranted(error)
      ? "This site's database user may not keep it, so nothing was sent to the team's Mac. Give that user insert on sealed (web/README.md, Atlas), then set the secret again."
      : "It couldn't be kept in the database, so nothing was sent to the team's Mac. Set the secret again.";
    await store.controls
      .create({ ...actedControl(team, lead.machine, { of: control.id, outcome: "failed", said: why }), by: `web:${ask.from}` })
      .catch((undone: unknown) => console.error("secrets: its ask wasn't called off:", (undone as Error).message));
    throw new Refused(why);
  }
  return { control, lead, task };
}
