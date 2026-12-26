// A machine's health as the Machines page and the emails say it (server/machine-health.ts), and the news about a Mac
// that stops looking after its teams (server/events.ts machineNews): once per silence, and once when it's back.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MachineHealth, MachineTeam } from "../../../lib/fleet.ts";
import { machineNews, type Mac, type MachineMark } from "../../server/events.ts";
import { busyTeams, downOf, problemsOf, QUIET_MIN, span, unsaidOf } from "../../server/machine-health.ts";
import { nowMail } from "../../server/notifications.ts";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const team = (fields: Partial<MachineTeam> = {}): MachineTeam => ({
  name: "shop",
  title: "Shop",
  part: "lead",
  store: "mongo",
  home: "~/code/shop",
  factory: "0.8.34",
  state: "active",
  planner: "running",
  members: {},
  ...fields,
});
const well: MachineHealth = {
  t3: { version: "0.1.9", range: ">=0.1.4 <0.2.0", down: null },
  claude: { version: "2.1.400", range: ">=2.1.300" },
  watchdog: { installed: true, lastRun: ago(2) },
  docker: [{ team: "shop", engine: "colima", answers: true, starts: { colima: "default" } }],
  doctor: { at: ago(20), version: "0.8.34", fails: [], warns: [] },
};
const mac = (fields: Partial<Mac> = {}): Mac => ({
  id: "m0123456789abcdef01234567",
  name: "studio",
  at: ago(1),
  factory: "0.8.34",
  teams: [team()],
  health: well,
  ...fields,
});
const keys = (machine: Mac, up = true): string[] => problemsOf(machine, up).map((p) => p.key);

test("a machine that's well, or one from a version that says nothing of its health, has nothing to say", () => {
  assert.deepEqual(problemsOf(mac(), true), []);
  assert.deepEqual(problemsOf(mac({ health: null }), true), []);
  // Not reporting, with nothing that needs it: the chip says so, and that's all.
  assert.deepEqual(problemsOf(mac({ teams: [team({ state: "paused" })], at: ago(120) }), false), []);
});

test("what a start would stop at is said beside whether it starts projects, less what's said of the machine already", () => {
  const health: MachineHealth = {
    ...well,
    t3: { ...well.t3, down: ago(3) },
    needs: [
      { id: "t3", level: "stop", says: "T3 Code 0.1.9 is installed, but its server doesn't answer" },
      { id: "subscription", level: "stop", says: "No subscription is open: work has used its week" },
      { id: "docker", level: "look", says: "Docker isn't running" },
      { id: "git", level: "ready", says: "git commits as Ada" },
    ],
  };
  const unsaid = (machine: Mac) => unsaidOf(machine.health, problemsOf(machine, true)).map(({ said }) => said);
  assert.deepEqual(unsaid(mac({ health })), ["No subscription is open: work has used its week."]);
  // No team on it needs T3 Code now, so nothing else says that it's down.
  assert.deepEqual(unsaid(mac({ health, teams: [] })).length, 2);
  assert.deepEqual(unsaid(mac()), [], "a factory that doesn't say");
});

test("a machine that stopped reporting while it runs a team says so first, and what to run once it's on", () => {
  const [quiet] = problemsOf(mac({ at: ago(120) }), false);
  assert.deepEqual(quiet, {
    key: "quiet",
    tone: "stop",
    text: "It stopped reporting, so nothing looks after its teams.",
    fix: "It's asleep, off or offline, or its watchdog stopped. Once it's on, this says which:",
    command: "a6g doctor",
    detail: [],
  });
  // Its last report's T3 Code down isn't said as if it were now.
  assert.deepEqual(keys(mac({ at: ago(120), health: { ...well, t3: { ...well.t3, down: ago(130) } } }), false), ["quiet"]);
});

test("each problem says what's wrong and what to do about it where the factory knows, worst first", () => {
  const sick: MachineHealth = {
    t3: { version: "0.1.2", range: ">=0.1.4 <0.2.0", down: ago(40) },
    claude: { version: "2.1.100", range: ">=2.1.300" },
    watchdog: { installed: true, lastRun: ago(2) },
    docker: [
      { team: "shop", engine: "colima", answers: false, starts: { colima: "default" } },
      { team: "blog", engine: "colima", answers: false, starts: { colima: "default" } },
      { team: "site", engine: "rancher-desktop", answers: false, starts: { app: "Rancher Desktop" } },
      { team: "docs", engine: "tcp://10.0.0.5:2376", answers: false, starts: null },
    ],
    doctor: { at: ago(30), version: "0.8.34", fails: ["T3 Code's server doesn't answer"], warns: ["12 GB free", "gh isn't signed in"] },
  };
  const teams = [team(), team({ name: "blog", title: "Blog" }), team({ name: "site", title: "Site" }), team({ name: "docs", title: "" })];
  const problems = problemsOf(mac({ teams, health: sick }), true);
  assert.deepEqual(
    problems.map((p) => [p.key, p.tone, p.text, p.command]),
    [
      ["t3-down", "stop", "T3 Code isn't answering, so no team on it runs.", "t3 service restart"],
      ["docker:colima", "stop", "Its Docker engine colima isn't running, so Shop and Blog wait.", "colima start default"],
      ["docker:rancher-desktop", "stop", "Its Docker engine rancher-desktop isn't running, so Site waits.", 'open -a "Rancher Desktop"'],
      ["docker:tcp://10.0.0.5:2376", "stop", "Its Docker engine tcp://10.0.0.5:2376 isn't running, so docs waits.", null],
      ["doctor", "stop", "a6g doctor found 1 failure and 2 warnings.", "a6g doctor"],
      ["t3", "warn", "T3 Code 0.1.2 is older than this factory supports (>=0.1.4 <0.2.0).", "t3 update"],
      ["claude", "warn", "Claude Code 2.1.100 is older than this factory is tested with (>=2.1.300).", "claude update"],
    ]
  );
  // Doctor's own lines, failures first, behind its line, with when it looked.
  assert.deepEqual(problems.find((p) => p.key === "doctor")?.detail, ["T3 Code's server doesn't answer", "12 GB free", "gh isn't signed in"]);
  assert.equal(problems.find((p) => p.key === "doctor")?.at, sick.doctor?.at);
  // Warnings only: amber, not red.
  assert.equal(problemsOf(mac({ health: { ...well, doctor: { ...well.doctor!, warns: ["12 GB free"] } } }), true)[0]?.tone, "warn");
});

test("T3 Code past the range says to update the factory; nothing found says to look with doctor; the watchdog, how to put it back", () => {
  const t3 = (version: string | null) => problemsOf(mac({ health: { ...well, t3: { ...well.t3, version } } }), true)[0];
  assert.equal(t3("0.2.0")?.text, "T3 Code 0.2.0 is newer than factory 0.8.34 supports (>=0.1.4 <0.2.0).");
  assert.equal(t3("0.2.0")?.command, "git pull && npm install && node bin/a6g.ts self-install");
  assert.deepEqual([t3(null)?.tone, t3(null)?.command], ["stop", "a6g doctor"]);
  const off = problemsOf(mac({ health: { ...well, watchdog: { installed: false, lastRun: null } } }), true)[0];
  assert.deepEqual([off?.key, off?.command], ["watchdog", "a6g watchdog install"]);
  // Not installed, on a machine with no team: nothing needs it.
  assert.deepEqual(keys(mac({ teams: [], health: { ...well, watchdog: { installed: false, lastRun: null } } })), []);
  // A report sent by hand (a6g connect app) long after the watchdog last ran.
  const stale = problemsOf(mac({ health: { ...well, watchdog: { installed: true, lastRun: ago(181) } } }), true)[0];
  assert.equal(stale?.text, "Its watchdog had last run 3 hours before its report, so its teams aren't looked after.");
});

test("a machine is down when it runs a team and has said nothing for half an hour, or said that long that T3 Code doesn't answer", () => {
  assert.equal(downOf(mac({ at: ago(QUIET_MIN - 1) }), NOW), null);
  assert.deepEqual(downOf(mac({ at: ago(QUIET_MIN) }), NOW), { since: ago(QUIET_MIN), why: "quiet" });
  assert.equal(downOf(mac({ at: ago(90), teams: [team({ state: "paused" }), team({ name: "b", state: "complete" })] }), NOW), null);
  assert.equal(downOf(mac({ at: null }), NOW), null, "never reported: nothing to miss");
  const t3 = (minutes: number) => mac({ health: { ...well, t3: { ...well.t3, down: ago(minutes) } } });
  assert.equal(downOf(t3(10), NOW), null);
  assert.deepEqual(downOf(t3(45), NOW), { since: ago(45), why: "t3" });
  // Only the teams it may speak for (access.ts runsTeam) count.
  assert.equal(
    downOf(mac({ at: ago(90) }), NOW, () => false),
    null
  );
  assert.deepEqual(
    busyTeams(mac({ teams: [team(), team({ name: "idle", state: "idle" }), team({ name: "off", state: "paused" })] })).map((t) => t.name),
    ["shop", "idle"]
  );
  assert.deepEqual([span(45 * 60_000), span(3 * 3_600_000), span(3 * 86_400_000)], ["45 minutes", "3 hours", "3 days"]);
});

test("machineNews: nothing the first time; once per silence; once when it's back after that was said", () => {
  const quiet = mac({ at: ago(45), health: { ...well, claude: { ...well.claude, version: null } } });
  const down = downOf(quiet, NOW);
  // The first look: whatever its state, nothing is news yet.
  const first = machineNews(quiet, down, null, NOW);
  assert.equal(first.event, null);
  assert.deepEqual(first.after, { since: ago(45), why: "quiet", told: false });
  // Still the same silence: nothing.
  assert.equal(machineNews(quiet, down, first.after, NOW).event, null);
  // Back, after a silence nobody was told of: nothing either.
  const back = mac({ at: ago(0) });
  assert.deepEqual(machineNews(back, null, first.after, NOW), { event: null, after: { since: null, why: null, told: false } });

  // A new silence, after a look that saw it up: news, once.
  const up: MachineMark = { since: null, why: null, told: false };
  const news = machineNews(quiet, down, up, NOW);
  assert.equal(news.event?.kind, "machine");
  assert.equal(news.event?.id, `machine:${quiet.id}:down:${Date.parse(ago(45))}`);
  assert.equal(news.event?.title, "studio went quiet");
  assert.equal(news.event?.path, `/machines#${quiet.id}`);
  assert.equal(news.event?.machine, "studio");
  assert.match(news.event?.detail ?? "", /^studio hasn't reported since 2026-12-19 11:15 UTC, 45 minutes ago, and it runs Shop: nothing looks after it/);
  assert.match(news.event?.detail ?? "", /At its last report:\n- Its watchdog can't find Claude Code \(claude\)\./);
  assert.deepEqual(news.after, { since: ago(45), why: "quiet", told: true });
  assert.equal(machineNews(quiet, down, news.after, NOW + 60_000).event, null, "read again, it isn't news again");
  // Not reported since: not back, whatever else.
  assert.equal(machineNews(quiet, null, news.after, NOW).event, null);
  // Back: once.
  const again = machineNews(back, null, news.after, NOW);
  assert.equal(again.event?.title, "studio is back");
  assert.equal(again.event?.id, `machine:${quiet.id}:back:${Date.parse(ago(45))}`);
  assert.match(again.event?.detail ?? "", /reported again at 2026-12-19 12:00 UTC, after 45 minutes quiet: its teams are looked after\./);
  assert.deepEqual(again.after, up);

  // T3 Code down while it reports: its own words.
  const t3 = mac({ health: { ...well, t3: { ...well.t3, down: ago(40) } } });
  const stopped = machineNews(t3, downOf(t3, NOW), up, NOW);
  assert.equal(stopped.event?.title, "studio can't run its teams: T3 Code isn't answering");
  assert.match(stopped.event?.detail ?? "", /T3 Code hasn't answered the watchdog on studio since 2026-12-19 11:20 UTC, so Shop doesn't run\./);
  const answers = machineNews(mac({ at: ago(0) }), null, stopped.after, NOW);
  assert.match(answers.event?.detail ?? "", /^T3 Code answers again on studio, after 40 minutes: its teams run\.$/);
});

test("a Mac's news is emailed under Macs, not a team, with the link to its card", () => {
  const news = machineNews(mac({ at: ago(45) }), downOf(mac({ at: ago(45) }), NOW), { since: null, why: null, told: false }, NOW).event;
  assert.ok(news);
  const mail = nowMail([news], new Map([["shop", "Shop"]]), "https://a6g.example.com");
  assert.equal(mail.subject, "[Macs] studio went quiet");
  assert.equal(mail.link, `https://a6g.example.com/machines#${mac().id}`);
  assert.match(mail.text, /See it: https:\/\/a6g\.example\.com\/machines#m0123456789abcdef01234567/);
});
