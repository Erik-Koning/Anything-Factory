"use server";
// Starting a project from the web app (docs/plans/run-from-the-site.md): an admin asks one of their own machines, one
// whose operator said at its terminal that it starts projects, to make a team. The ask is a control under the new
// team's name (lib/tasks/start.ts); the machine picks it up when it next looks, each minute, and says each step. Each ask takes a
// code from the admin's authenticator, like a pause.
import { refresh, revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionResult } from "../../components/action-result.ts";
import { carriesOn, theMac } from "../../components/start-choices.ts";
import { macStanding, whyOff } from "../../components/mac-standing.ts";
import { withNotice } from "../../components/ui.tsx";
import { online } from "../../../lib/fleet.ts";
import { isLevel, type Level } from "../../../lib/tasks/agreement.ts";
import { BRANCH_NAME, githubRepoOf, newerAsk, readsOf, REPO_NAME, START_TEAM, type StartAsk, startFrom } from "../../../lib/tasks/start.ts";
import { type Limits, Refused, stakeholderOf, startFromWeb, stopStartFromWeb, teamDoc } from "../../server/factory.ts";
import { waysOf } from "../../server/machine-health.ts";
import { linkedMachines, type Machine } from "../../server/machines.ts";
import { takeRequestAllowance } from "../../server/people.ts";
import { noStop, OPEN_STARTS, queueOn, startFor, startingMachines, startOpen, starts, STARTS_A_DAY } from "../../server/starts.ts";
import { checkCode } from "../../server/step-up.ts";
import { allowed, authHeaders, getViewer, NotAllowed, record } from "../../server/viewer.ts";

const text = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
};

const texts = (form: FormData, key: string): string[] => form.getAll(key).filter((value): value is string => typeof value === "string");

// Why the Mac chosen can't be asked: it could when the form was opened, and has reported since.
function notNow(machine: Machine | undefined): string {
  const standing = machine ? macStanding(machine, online(machine)) : "ready";
  if (!machine || standing === "ready" || standing === "quiet") return "Choose a Mac of yours that starts projects.";
  return `${machine.name} can't be asked now. ${whyOff({ standing, factory: machine.factory, way: waysOf(machine.health).asks })}`;
}

function reasonOf(error: unknown): string {
  if (error instanceof NotAllowed || error instanceof Refused) return error.message;
  console.error(error);
  return "Something went wrong; try again.";
}

export interface StartFormState {
  error: string | null;
  machine: string;
  // A new repository on the Mac (and on GitHub too: "new-github"), one in its folder, or one on GitHub.
  repo: "new" | "new-github" | "existing" | "github";
  create: string;
  existing: string;
  github: string;
  publish: "private" | "public";
  trusted: boolean;
  base: string;
  mode: "finish" | "cycles";
  approval: "operator" | "thresholds";
  push: "none" | "branch" | "pull-request";
  level: Level;
  hold: boolean;
  title: string;
  name: string;
  goal: string;
  technical: boolean;
  unit: "usd" | "subscription";
  daily: string;
  weekly: string;
  total: string;
  autoResume: boolean;
  use: string[];
  // The planner's own order, and the builders' and testers'; none: they follow the one for everyone.
  planner: string[];
  builders: string[];
}

// An ask from the form. What was typed comes back with a refusal, so a wrong code doesn't lose the goal.
export async function startProjectAction(_previous: StartFormState, form: FormData): Promise<StartFormState> {
  const source = text(form, "repo");
  const pushed = text(form, "push");
  const level = text(form, "level");
  const fields: Omit<StartFormState, "error"> = {
    machine: text(form, "machine"),
    repo: source === "existing" || source === "github" || source === "new-github" ? source : "new",
    create: text(form, "create").trim(),
    existing: text(form, "existing"),
    github: text(form, "github").trim(),
    publish: text(form, "publish") === "public" ? "public" : "private",
    trusted: text(form, "trusted") === "yes",
    base: text(form, "base").trim(),
    mode: text(form, "mode") === "cycles" ? "cycles" : "finish",
    approval: text(form, "approval") === "thresholds" ? "thresholds" : "operator",
    push: pushed === "branch" || pushed === "pull-request" ? pushed : "none",
    level: isLevel(level) ? level : "balanced",
    hold: text(form, "hold") === "yes",
    title: text(form, "title"),
    name: text(form, "name").trim(),
    goal: text(form, "goal").replace(/\r\n?/g, "\n"),
    technical: text(form, "technical") !== "no",
    unit: text(form, "unit") === "subscription" ? "subscription" : "usd",
    daily: text(form, "daily").trim(),
    weekly: text(form, "weekly").trim(),
    total: text(form, "total").trim(),
    autoResume: text(form, "autoResume") === "yes",
    use: texts(form, "use"),
    planner: texts(form, "usePlanner"),
    builders: texts(form, "useBuilders"),
  };
  const again = (error: string): StartFormState => ({ error, ...fields });
  let viewer = null;
  let said = "";
  try {
    viewer = await allowed("projects:start");
    const { userId } = viewer;
    const linked = (await linkedMachines()).filter((m) => m.userId === userId);
    const own = startingMachines(linked, userId);
    const machine = own.find((m) => m.id === fields.machine);
    if (!machine?.projects) return again(notNow(linked.find((m) => m.id === fields.machine)));
    if (!START_TEAM.test(fields.name)) return again("The short name is lowercase letters, digits and dashes, starting with a letter, up to 31.");
    if ((await teamDoc(fields.name)) || machine.teams.some((team) => team.name === fields.name))
      return again(`There's a team named ${fields.name} already. Give this one another short name.`);
    const before = await startFor(fields.name);
    if (before && startOpen(before)) return again(`${fields.name} is being started already: the Teams page shows how far it is.`);
    // What a Mac reads of an ask: the newer choices only where its report says it reads them (lib/tasks/start.ts).
    const newer = machine.projects.github !== undefined;
    const login = machine.projects.github ?? null;
    const onGithub = fields.repo === "github" || fields.repo === "new-github";
    if (onGithub && !newer) return again(`${machine.name} runs an older factory, which can't start from GitHub: update it first.`);
    if (onGithub && !login) return again(`${machine.name} isn't signed in to GitHub. On it, run gh auth login, then ask again.`);
    const named = fields.repo === "github" ? githubRepoOf(fields.github) : null;
    if (fields.repo === "github" && !named) return again("Name the GitHub repository as owner/name, like octocat/hello-world, or paste its address.");
    const repoName = named ? named.name : fields.repo === "existing" ? fields.existing : fields.create;
    const repo: StartAsk["repo"] = named
      ? { github: named.full }
      : fields.repo === "existing"
        ? { existing: repoName }
        : fields.repo === "new-github"
          ? { create: repoName, publish: fields.publish }
          : { create: repoName };
    // Asked again after one stopped, it may name the same repository: its Mac carries on with what it made for that name.
    const carries =
      before !== null &&
      carriesOn(
        [{ team: before.team, machine: theMac(own, before.ask.machine, before.ask.machineName)?.id ?? "", repo: before.ask.repo }],
        fields.name,
        machine.id,
        repo
      );
    if (fields.repo === "existing" && !machine.projects.repos.includes(repoName) && !carries)
      return again(repoName ? `${machine.name} doesn't offer ${repoName} now: choose a repository from its folder.` : "Choose the repository.");
    if (fields.repo !== "existing" && !REPO_NAME.test(repoName))
      return again(
        named
          ? `${named.full} can't be a folder's name on ${machine.name}: letters, digits, dots, dashes and underscores.`
          : "Name the new repository's folder: letters, digits, dots, dashes and underscores, like shop-redesign."
      );
    if (fields.repo !== "existing" && machine.projects.repos.includes(repoName) && !carries)
      return again(
        named
          ? `${machine.name} has ${repoName} in its folder already: choose it under "One already on this Mac".`
          : `${machine.name} has a repository named ${repoName} already. Choose it from the list, or give the new one another name.`
      );
    // Someone else's code runs on the Mac as the team sets it up: only with the tick.
    const theirs = named !== null && named.owner.toLowerCase() !== (login ?? "").toLowerCase();
    if (theirs && !fields.trusted) return again(`Tick that you trust ${named?.full}'s code to run on ${machine.name}.`);
    const canBase = fields.repo === "existing" || fields.repo === "github";
    if (canBase && fields.base && !BRANCH_NAME.test(fields.base))
      return again("The base is a branch's name, like main or develop, or blank for the default.");
    const known = machine.projects.subscriptions.map((sub) => sub.name);
    if ([...fields.use, ...fields.planner, ...fields.builders].some((sub) => !known.includes(sub)))
      return again(`Choose the subscriptions from ${machine.name}'s own.`);
    const roles = {
      ...(fields.planner.length ? { planner: fields.planner } : {}),
      ...(fields.builders.length ? { builder: fields.builders, tester: fields.builders } : {}),
    };
    // One on an older factory would pass the roles' orders over without a word.
    if (Object.keys(roles).length && !readsOf(machine.projects, "roles"))
      return again(`${machine.name} runs an older factory, which takes one order for every role: update it first.`);
    // The budget, as the team's own form takes it: dollars, or percent of a subscription's week; blank for none.
    const amount = (key: "daily" | "weekly" | "total"): number | null => {
      const value = fields[key].replace(/^\$/, "").replace(/%$/, "");
      if (!value) return null;
      const n = Number(value);
      const max = fields.unit === "subscription" ? 10_000 : 1_000_000;
      if (!Number.isFinite(n) || n < 0 || n > max)
        throw new Refused(
          fields.unit === "subscription" ? `The ${key} budget is a percentage, from 0 to 10,000.` : `The ${key} budget is dollars, from 0 to 1,000,000.`
        );
      return n === 0 ? null : Math.round(n * 100) / 100;
    };
    const [daily, weekly, total] = [amount("daily"), amount("weekly"), amount("total")];
    const limits: Limits | null =
      daily === null && weekly === null && total === null
        ? null
        : { daily, weekly, total, unit: fields.unit, autoResume: fields.autoResume, since: new Date().toISOString() };
    const ask = startFrom({
      machine: machine.id,
      machineName: machine.name,
      title: fields.title,
      repo,
      goal: fields.goal,
      technical: fields.technical,
      limits,
      use: fields.use,
      roles,
      // The rules chosen on the form, for a Mac that reads them; one that doesn't gets none, as before.
      ...(newer
        ? {
            ...(theirs ? { trusted: true } : {}),
            ...(canBase ? { base: fields.base || null } : {}),
            mode: fields.mode,
            approval: fields.approval,
            push: fields.repo === "new" ? "none" : fields.push,
            level: fields.level,
            hold: fields.hold,
          }
        : {}),
    });
    if ("problem" in ask) return again(ask.problem);
    // A Mac on an older factory would act on part of it and drop the rest: it gets only what it reads.
    if (!newer && newerAsk(ask)) return again(`${machine.name} runs an older factory, which can't take these choices: update it first.`);
    const mine = new Set(startingMachines(await linkedMachines(), viewer.userId).map((m) => m.id));
    const asks = await starts(new Set());
    const open = asks.filter((start) => startOpen(start) && mine.has(start.ask.machine)).length;
    if (open >= OPEN_STARTS) return again(`${OPEN_STARTS} projects are being started on your Macs already: wait for one to finish, or withdraw one.`);
    const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
    if (wrong) return again(wrong);
    if (!(await takeRequestAllowance(`start:${viewer.userId}`, STARTS_A_DAY)))
      return again(`You've asked for ${STARTS_A_DAY} projects today, the most a day.`);
    const from = (await stakeholderOf(fields.name, viewer, "operator")).id;
    const control = await startFromWeb(fields.name, ask, from);
    const ahead = queueOn(machine.id, asks).map((start) => start.ask.title);
    said = `Asked ${machine.name} to start ${ask.title}. ${
      ahead.length
        ? `It waits behind ${ahead.join(", then ")}, and starts by itself once ${ahead.length === 1 ? "that's" : "those are"} done.`
        : "It looks every minute; each step shows here as it goes."
    }`;
    await record(viewer, {
      action: "project.asked",
      outcome: "ok",
      team: fields.name,
      target: `${control.id} ${ask.title}`,
      detail: `on ${machine.name}, ${
        named
          ? `from GitHub ${named.full}`
          : fields.repo === "existing"
            ? `in ${repoName}`
            : `a new repository ${repoName}${fields.repo === "new-github" ? ` on GitHub (${fields.publish})` : ""}`
      }${limits ? ", with a budget" : ""}${ask.use.length ? `, on ${ask.use.join(", then ")}` : ""}${fields.planner.length ? `, its planner on ${fields.planner.join(", then ")}` : ""}${fields.builders.length ? `, its builders and testers on ${fields.builders.join(", then ")}` : ""}${ask.hold ? ", to wait once set up" : ""}`,
    });
  } catch (error) {
    const reason = reasonOf(error);
    await record(viewer ?? (await getViewer()), { action: "project.asked", outcome: "refused", team: null, target: fields.name || null, detail: reason });
    return again(reason);
  }
  revalidatePath("/", "layout");
  redirect(withNotice("/", { ok: said }));
}

// Withdraws an ask its machine hasn't picked up, or clears one that's over (stopped, refused, dropped or lost) from the
// Teams page. One under way is stopped instead (stopStartAction). A machine that turns out to be at one cleared as lost
// ends it (lib/orders.ts takeOrders).
export async function withdrawStartAction(form: FormData): Promise<void> {
  const team = text(form, "team");
  if (!START_TEAM.test(team)) redirect("/");
  let notice: { ok?: string; error?: string };
  let viewer = null;
  try {
    viewer = await allowed("projects:start");
    const start = await startFor(team);
    if (!start) throw new Refused("That one is gone already.");
    if (startOpen(start) && start.step !== "waiting")
      throw new Refused(`${start.ask.machineName} is setting it up already: stop it from its card, with a code.`);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const control = await startFromWeb(team, null, from);
    const waiting = start.step === "waiting";
    notice = { ok: waiting ? `Withdrawn: ${start.ask.machineName} won't start ${start.ask.title}.` : `Cleared ${start.ask.title} from this page.` };
    await record(viewer, {
      action: "project.withdrawn",
      outcome: "ok",
      team,
      target: `${control.id} ${start.ask.title}`,
      detail: waiting ? "before it was picked up" : `after it ${start.step}`,
    });
  } catch (error) {
    notice = { error: reasonOf(error) };
    await record(viewer ?? (await getViewer()), { action: "project.withdrawn", outcome: "refused", team, target: null, detail: notice.error });
  }
  revalidatePath("/", "layout");
  redirect(withNotice("/", notice));
}

// Asks the Mac that's setting a project up to stop, with a code: the Mac ends what it runs for it and registers nothing
// (lib/calling-off.ts). `of` names the ask the person saw. One that hasn't begun is withdrawn, and one whose team is being
// registered is a team by now, stopped as one.
export async function stopStartAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  if (!START_TEAM.test(team)) return { error: "There's no such start." };
  let result: ActionResult;
  let viewer = null;
  try {
    viewer = await allowed("projects:start");
    const start = await startFor(team);
    if (!start) throw new Refused("That one is gone already.");
    const { title, machineName } = start.ask;
    if (start.control.id !== text(form, "of")) throw new Refused(`${title} was asked again since you opened this page: look at how it stands first.`);
    if (start.step === "waiting") throw new Refused(`${machineName} hasn't begun: withdraw it instead.`);
    if (!startOpen(start)) throw new Refused(`The start of ${title} isn't under way any more.`);
    if (start.stopping) throw new Refused(`${machineName} was asked to stop already. It looks every minute.`);
    const machine = (await linkedMachines()).find((m) => m.id === start.ask.machine);
    const why = noStop(start, { reads: readsOf(machine?.projects, "stop"), published: (await teamDoc(team)) !== null });
    if (why) throw new Refused(why);
    const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
    if (wrong) throw new Refused(wrong);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const control = await stopStartFromWeb(team, start.control.id, from);
    result = { ok: `Asked ${machineName} to stop starting ${title}. It looks every minute, and its card says what's left there.` };
    await record(viewer, {
      action: "project.stopped",
      outcome: "ok",
      team,
      target: `${control.id} ${title}`,
      detail: `on ${machineName}, at ${start.step}`,
    });
  } catch (error) {
    result = { error: reasonOf(error) };
    await record(viewer ?? (await getViewer()), { action: "project.stopped", outcome: "refused", team, target: null, detail: result.error });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}
