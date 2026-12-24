// a6g task group <lead> <id>…: small related findings on one branch and in one review, each closing on its own at the
// merge (lib/tasks/group.ts). a6g task group <id> off takes a lead's group apart, or one task out of it.
import { securityFiles } from "../blast.ts";
import { builtWith, groupRefusal, leadOf } from "../tasks/group.ts";
import { nowIso, OPERATOR, Refused, type Task, withEvent, isApproved } from "../tasks/model.ts";
import { update } from "../tasks/store.ts";
import type { Handler } from "./task.ts";

const names = (ids: string[]): string => ids.map((id) => `#${id}`).join(", ");
const USAGE = "a6g task group <lead> <id> <id>… | a6g task group <id> off";

export const group: Handler = async ({ team, store, who }, given) => {
  if (who !== OPERATOR && who !== "planner") throw new Refused(`grouping work is the planner's (or the operator's); you're the ${who}`);
  const all = await store.tasks.all();
  const byId = new Map(all.map((t) => [t.id, t]));
  const off = given.at(-1) === "off";
  const ids = (off ? given.slice(0, -1) : given)
    .flatMap((word) => word.split(","))
    .map((word) => word.replace(/^#/, "").trim())
    .filter(Boolean);
  const missing = ids.find((id) => !byId.has(id));
  if (missing) throw new Refused(`no task ${missing}`);
  const [lead, ...others] = [...new Set(ids)].flatMap((id) => byId.get(id) ?? []);
  if (!lead || (off && others.length)) throw new Refused(USAGE);

  if (off) {
    const first = leadOf(lead, byId) ?? lead;
    const members = builtWith(first.id, all);
    if (!members.length) throw new Refused(`#${lead.id} isn't in a group`);
    if (first.branch || first.status === "building")
      throw new Refused(`#${first.id} is begun, with the others' work on its branch: they stay together until it merges or is turned down`);
    // A lead's whole group, or the one named; a group of one is no group.
    const leaving = first.id === lead.id || members.length === 1 ? members : [lead.id];
    const staying = members.filter((id) => !leaving.includes(id));
    await update(store.tasks, first.id, (t) => {
      if (t.branch || t.status === "building") throw new Refused(`#${t.id} was claimed just now: they stay together`);
      const files = [...new Set([...(t.group?.files ?? t.files), ...staying.flatMap((id) => byId.get(id)?.files ?? [])])];
      return withEvent({ ...t, files, group: staying.length && t.group ? { ...t.group, with: staying } : null }, who, `${names(leaving)} left its group`);
    });
    for (const id of leaving) await update(store.tasks, id, (t) => withEvent({ ...t, group: null }, who, `left the group of #${first.id}`));
    console.info(
      `${names(leaving)}: on ${leaving.length === 1 ? "its" : "their"} own again${staying.length ? `. #${first.id} keeps ${names(staying)}` : ""}`
    );
    return 0;
  }

  const refusal = groupRefusal(lead, others, all, { roles: Object.keys(team.roles), security: (paths) => securityFiles(team.security, paths) });
  if (refusal) throw new Refused(refusal);
  const at = nowIso();
  const free = (t: Task): boolean => isApproved(t) && !t.branch;
  const wanted = others.map((t) => t.id);
  // The lead first, with everyone's files, so nobody claims work on the same ones beside it.
  await update(store.tasks, lead.id, (t) => {
    if (!free(t)) throw new Refused(`#${t.id} was claimed just now: group the others`);
    const files = [...new Set([...t.files, ...others.flatMap((other) => other.files)])];
    return withEvent({ ...t, files, group: { lead: t.id, with: wanted, files: t.files, by: who, at } }, who, `grouped with ${names(wanted)}`);
  });
  // One claimed meanwhile is built by whoever has it, and isn't the group's.
  const joined: string[] = [];
  for (const id of wanted) {
    const t = await update(store.tasks, id, (t) =>
      free(t) ? withEvent({ ...t, group: { lead: lead.id, by: who, at } }, who, `grouped with #${lead.id}, on whose branch it's built`) : t
    );
    if (t.group?.lead === lead.id) joined.push(id);
  }
  if (joined.length < wanted.length)
    await update(store.tasks, lead.id, (t) => ({ ...t, group: joined.length && t.group ? { ...t.group, with: joined } : null }));
  if (!joined.length) throw new Refused("the others were claimed just now: nothing is grouped");
  console.info(
    `#${lead.id} is built with ${names(joined)}, on one branch with one review: a builder claims #${lead.id}, names each in its commits, and the merge closes those${
      joined.length < wanted.length ? `. ${names(wanted.filter((id) => !joined.includes(id)))} was claimed just now, and stays out` : ""
    }`
  );
  return 0;
};
