// Practice (lib/release/rehearse.ts): a backup restored into a throwaway place and a preview taken back a version, each
// on a schedule, each leaving evidence the app checklist reads, and nothing else behind. The host is made up.
import { a6g, atTerminal, baseTeam, commit, fakeKeychain, write } from "./helpers.ts";
import { fakeWorld } from "./fake-t3.ts";
import { fakeHost, hostScript } from "./fake-host.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import type { DispatchInput } from "../lib/dispatch.ts";
import { next, owed } from "../lib/dispatch.ts";
import { type Evidence, readEvidence } from "../lib/evidence.ts";
import { resolveHandoffs } from "../lib/handoffs.ts";
import { runJob } from "../lib/release/jobs.ts";
import { releaseLayer } from "../lib/release/layer.ts";
import { leftOver, mindRehearsals, rehearseRollback } from "../lib/release/rehearse.ts";
import { startOf } from "../lib/lock.ts";
import { type PreviewRules, releaseText, resolveRelease } from "../lib/release/config.ts";
import { agree } from "../lib/release/run.ts";
import type { StepJob } from "../lib/steps.ts";
import { openTeamStore } from "../lib/tasks/ops.ts";
import { writeJson } from "../lib/util.ts";

const keychain = fakeKeychain();
const DB = (url: string): string => `#!/bin/sh
set -e
at="${url}/apps/$A6G_PLACE"
case "$1" in
  make) test "$A6G_PLACE" = production; printf 'jane@example.com, and 41 more' > "$A6G_BACKUP" ;;
  restore) test -s "$A6G_BACKUP"; curl -sf -X PUT "$at?sha=$(wc -c < "$A6G_BACKUP" | tr -d ' ')" >/dev/null ;;
  check) curl -sf "$at/health" >/dev/null || { echo "2 tables are missing"; exit 4; }; echo "14 tables, 42 people" ;;
  remove) curl -sf -X DELETE "$at" >/dev/null || { echo "it won't go"; exit 5; } ;;
esac
`;

async function until(what: string, there: () => boolean): Promise<void> {
  for (const end = Date.now() + 30_000; !there(); await new Promise((done) => setTimeout(done, 100)))
    if (Date.now() > end) throw new Error(`waited 30 s for ${what}`);
}
async function world() {
  const host = await fakeHost();
  const w = await fakeWorld({
    ...baseTeam({ board: "tasks", tasks: { store: "files" } }),
    policies: { previews: "allow" },
    roles: { planner: {}, builder: { limit: 2 }, reviewer: { limit: 1 } },
  });
  const sha = commit(w.home, {
    "scripts/host.sh": hostScript(host),
    "scripts/db.sh": DB(host.url),
    ".a6g/app.json": { kind: "web-app", level: "launch" },
    ".a6g/release.json": {
      preview: {
        make: "sh scripts/host.sh up",
        remove: "sh scripts/host.sh down",
        rollback: "sh scripts/host.sh back",
        url: `${host.url}/apps/{preview}`,
        health: "/health",
        shows: "/version",
        ports: [host.port],
      },
      backup: {
        make: "sh scripts/db.sh make",
        restore: "sh scripts/db.sh restore",
        check: "sh scripts/db.sh check",
        remove: "sh scripts/db.sh remove",
        ports: [host.port],
      },
      rehearse: { restore: "week", rollback: "week" },
    },
  });
  const file = join(w.a6gHome, "teams", "fixture.json");
  write(w.a6gHome, { "teams/fixture.json": { ...JSON.parse(readFileSync(file, "utf8")), tasks: { store: "files", lead: null }, branch: "a6g/next" } });
  Object.assign(w.env, { FAKE_T3_DB: w.db, A6G_MACHINE_LOAD: "0", A6G_NO_DISPATCH: "1", PATH: `${keychain}:${w.env.PATH}` });
  const team = loadTeam(w.home, { strict: false });
  const job = async (own: string): Promise<string> => {
    const store = await openTeamStore(team, w.run, w.home);
    try {
      return await runJob({ home: w.home, run: w.run, team }, { own } as StepJob, store);
    } finally {
      await store.close();
    }
  };
  const evidence = (line: string): Evidence => {
    const found = readEvidence(w.home, line);
    assert.ok(found && !("problem" in found), `evidence for ${line}`);
    return found;
  };
  const outbox = (): string[] =>
    existsSync(join(w.run, "outbox")) ? readdirSync(join(w.run, "outbox")).map((name) => readFileSync(join(w.run, "outbox", name), "utf8")) : [];
  return { w, host, sha, team, job, evidence, outbox, close: () => Promise.all([w.close(), host.close()]) };
}

describe("a rehearsal", { concurrency: 2 }, () => {
  test("restores a backup into a throwaway place, and leaves evidence and nothing else", async () => {
    const { w, host, sha, team, job, evidence, outbox, close } = await world();
    try {
      assert.match(await job("rehearse restore"), /failed: it runs with real keys, so it waits for you to agree to its scripts/);
      assert.equal(readEvidence(w.home, "backups"), null, "nothing was tried");
      agree(w.run, team, sha, releaseText(w.home, sha) as string);
      assert.match(
        await job("rehearse restore"),
        /^a backup of 1 KB was made and restored into a throwaway place in \d+ s, by the scripts of [0-9a-f]{9}: 14 tables, 42 people$/
      );
      assert.equal(evidence("backups").ok, true);
      assert.match(host.asked.join(), /^PUT rehearsal-\d+ 29,DELETE rehearsal-\d+$/);
      assert.deepEqual([host.apps.size, leftOver(w.home, team)], [0, null]);
      const ready = JSON.parse((await a6g(["ready", "--json"], { cwd: w.home, env: w.env })).out) as { lines?: { id: string; state: string }[] };
      assert.equal(ready.lines?.find((line) => line.id === "backups")?.state, "proven", JSON.stringify(ready).slice(0, 400));

      // One that isn't whole is evidence too, said once.
      host.sick.add("29");
      assert.match(await job("rehearse restore"), /^failed: backup\.check: exit 4: 2 tables are missing$/);
      await job("rehearse restore");
      assert.deepEqual([evidence("backups").ok, outbox().filter((text) => text.includes("2 tables are missing")).length], [false, 1]);
      host.sick.clear();

      // A place that won't go, and the folder of one that was cut off, are taken away before the next.
      const old = "rehearsal-202601010000";
      const owner = { pid: 2 ** 22, started: null };
      const stuck = { place: old, folder: join(realpathSync(tmpdir()), "a6g-step-1-old"), at: "2026-01-01T00:00:00.000Z", owner };
      mkdirSync(stuck.folder, { recursive: true });
      writeJson(join(w.home, ".a6g/run/state/rehearsals.json"), stuck);
      host.apps.set(old, { sha: "x", was: [], token: "" });
      host.stuck.add(old);
      assert.match(
        await job("rehearse restore"),
        /rehearsal-202601010000 is still there, with a copy of your data in it, since 2026-01-01T00:00: backup\.remove: exit 5: it won't go/
      );
      assert.equal(existsSync(stuck.folder), false);
      assert.match((await a6g(["release"], { cwd: w.home, env: w.env })).out, /Still there from a rehearsal: rehearsal-202601010000/);
      host.stuck.clear();
      assert.match(await job("rehearse restore"), /^a backup of/);
      assert.deepEqual([host.apps.size, leftOver(w.home, team)], [0, null]);
    } finally {
      await close();
    }
  });

  test("one that died leaves its backup on this disk for a minute, not a week, and the operator hears", async () => {
    const { w, team, outbox, close } = await world();
    const at = { home: w.home, run: w.run, team };
    const kept = join(w.home, ".a6g/run/state/rehearsals.json");
    const folder = (name: string): string => {
      const dir = join(realpathSync(tmpdir()), name);
      write(dir, { "backup.sql": "jane@example.com" });
      return dir;
    };
    const mine = folder(`a6g-step-${process.pid}-died`);
    const other = folder(`not-a-copy-${process.pid}`);
    try {
      const left = (dir: string, owner: object): void =>
        writeJson(kept, { place: "rehearsal-202601010000", folder: dir, at: "2026-01-01T00:00:00.000Z", owner });
      const gone = { pid: 2 ** 22, started: null };
      // One that hadn't come to restore anything has no place to take away.
      writeJson(kept, { place: "rehearsal-202601010000", there: false, folder: null, at: "2026-01-01T00:00:00.000Z", owner: gone });
      mindRehearsals(at);
      assert.equal(leftOver(w.home, team), null);
      // One under way keeps it.
      left(mine, { pid: process.pid, started: startOf(process.pid) });
      assert.deepEqual([mindRehearsals(at), existsSync(mine)], [[], true]);
      left(mine, gone);
      // The job it starts finds the team as the watchdog's would.
      const mind = (): string[] => {
        const was = process.env.A6G_HOME;
        process.env.A6G_HOME = w.a6gHome;
        try {
          return mindRehearsals(at);
        } finally {
          process.env.A6G_HOME = was;
        }
      };
      assert.match(
        mind().join(),
        /cut off at 2026-01-01T00:00\. The backup it had made is deleted from this machine, and rehearsal-202601010000, .* is being taken away/
      );
      assert.equal(existsSync(mine), false);
      assert.match(outbox().join(), /^# A rehearsal was cut off/);
      // Said once; and its place is still known, until it's gone.
      assert.deepEqual([mindRehearsals(at), leftOver(w.home, team)?.place], [[], "rehearsal-202601010000"]);
      await until("the job to say that nothing was agreed to", () => /A copy of your data is still there/.test(outbox().join()));
      // Nothing but a copy the factory made is ever deleted, whatever the record says.
      left(other, gone);
      mindRehearsals(at);
      assert.equal(existsSync(other), true);
    } finally {
      for (const dir of [mine, other]) rmSync(dir, { recursive: true, force: true });
      await close();
    }
  });

  test("runs what was agreed and not what's newest, is known of while it runs, and forgets no place it couldn't remove", async () => {
    const { w, host, team, job, close } = await world();
    try {
      const file = JSON.parse(readFileSync(join(w.home, ".a6g/release.json"), "utf8"));
      const slow = commit(w.home, { "scripts/db.sh": DB(host.url).replace("make) ", "make) sleep 2; ") });
      agree(w.run, team, slow, releaseText(w.home, slow) as string);
      commit(w.home, { "scripts/db.sh": "exit 9\n" });
      const under = job("rehearse restore");
      for (let tries = 0; tries < 100 && !leftOver(w.home, team); tries++) await new Promise((done) => setTimeout(done, 30));
      assert.deepEqual([leftOver(w.home, team)?.owner.pid, host.asked], [process.pid, []], "before there's any backup");
      host.stuck.add(leftOver(w.home, team)?.place ?? "");
      assert.match(await under, /^failed: rehearsal-\d+ couldn't be thrown away, and has a copy of your data in it: backup\.remove: exit 5: it won't go$/);
      assert.equal(leftOver(w.home, team)?.place, [...host.apps.keys()][0]);
      // With members in containers, a record this machine didn't sign says nothing.
      const boxed = { ...team, sandbox: { image: null } as unknown as (typeof team)["sandbox"] };
      assert.equal(leftOver(w.home, boxed), null);
      host.stuck.clear();

      // An empty file is no backup, whatever the commands after it make of it.
      const empty = { ...file, backup: { ...file.backup, make: ': > "$A6G_BACKUP"', restore: "true", check: "true", remove: "true" } };
      const sha = commit(w.home, { ".a6g/release.json": empty });
      agree(w.run, team, sha, releaseText(w.home, sha) as string);
      assert.match(await job("rehearse restore"), /backup\.make said it was done, and \$A6G_BACKUP is empty/);
      commit(w.home, { "scripts/host.sh": hostScript(host), "src/a.ts": "export const a = 1;\n" });
      const rules = { ...(resolveRelease(file).rules.preview as PreviewRules), rollback: "true" };
      const unseen = await rehearseRollback({ home: w.home, run: w.run, team }, rules, null, { answerMin: 0.03 });
      assert.match("why" in unseen ? unseen.why : "", /\/version .*[0-9a-f]{9}/, "nobody saw it go back");
    } finally {
      await close();
    }
  });

  test("the place one left is taken away within minutes on any machine, by what was agreed, and the operator can strike it off", async () => {
    const { w, host, sha, team, outbox, close } = await world();
    const kept = join(w.home, ".a6g/run/state/rehearsals.json");
    const place = "rehearsal-202601010000";
    const left = (): void => {
      writeJson(kept, { place, there: true, folder: null, at: "2026-01-01T00:00:00.000Z", owner: { pid: 2 ** 22, started: null } });
      host.apps.set(place, { sha: "x", was: [], token: "" });
    };
    const minute = async () => {
      write(w.a6gHome, { ".stamp-full-run": "" });
      const ran = await a6g(["watchdog", "run"], { cwd: w.home, env: { ...w.env, A6G_LAUNCHD: "1" } });
      assert.equal(ran.code, 0, ran.out);
    };
    const you = (...args: string[]) => atTerminal(["release", ...args], { cwd: w.home, env: w.env });
    try {
      agree(w.run, team, sha, releaseText(w.home, sha) as string);
      // The machine led once, and only builds now: what its rehearsal left is still its own to take away.
      const file = join(w.a6gHome, "teams", "fixture.json");
      const entry = JSON.parse(readFileSync(file, "utf8"));
      write(w.a6gHome, { "teams/fixture.json": { ...entry, worker: true, tasks: { ...entry.tasks, lead: "another" } } });
      left();
      host.stuck.add(place);
      await minute();
      await until("the operator to hear", () => outbox().some((text) => /A copy of your data is still there\n\n.*it won't go/.test(text)));
      await minute();
      await new Promise((done) => setTimeout(done, 1000));
      assert.equal(host.asked.length, 1, "tried again in an hour, and not each minute");
      assert.equal(outbox().filter((text) => text.includes("still there")).length, 1);
      host.stuck.clear();
      const hourAgo = new Date(Date.now() - 3_700_000).toISOString();
      writeJson(kept, { ...(leftOver(w.home, team) as object), tried: hourAgo });
      await minute();
      await until("it to go", () => !host.apps.size && leftOver(w.home, team) === null);
      write(w.a6gHome, { "teams/fixture.json": entry });

      // Now, when the operator asks; or only struck off, once they took it away themselves.
      left();
      host.stuck.add(place);
      assert.match((await you("down", place)).out, /rehearsal-202601010000 is still there, .* it won't go/);
      assert.match((await you()).out, /a6g release down rehearsal-202601010000 tries now, with --gone/);
      const before = host.asked.length;
      assert.match((await you("down", place, "--gone")).out, /rehearsal-202601010000 is struck off/);
      assert.deepEqual([existsSync(kept), host.asked.length], [false, before]);
      left();
      host.stuck.clear();
      assert.match((await you("down", place)).out, /rehearsal-202601010000 is taken away/);
      assert.deepEqual([host.apps.size, existsSync(kept)], [0, false]);
      assert.match((await you("down", place)).out, /nothing says rehearsal-202601010000 is there/);
    } finally {
      await close();
    }
  });

  test("is run when the operator asks, and by nobody else", async () => {
    const { w, sha, team, evidence, close } = await world();
    const you = (...args: string[]) => atTerminal(["release", "rehearse", ...args], { cwd: w.home, env: w.env });
    try {
      const member = await a6g(["release", "rehearse", "restore"], { cwd: w.home, env: { ...w.env, A6G_TEAM: "fixture", A6G_ROLE: "releaser" } });
      assert.match(member.out, /release rehearse is the operator's/);
      assert.match((await you("restore")).out, /it waits for you to agree to its scripts/);
      agree(w.run, team, sha, releaseText(w.home, sha) as string);
      const restored = await you("restore");
      assert.equal(restored.code, 0, restored.out);
      assert.match(restored.out, /a backup of 1 KB was made and restored into a throwaway place/);
      commit(w.home, { "src/a.ts": "export const a = 1;\n" });
      const back = await you("rollback");
      assert.equal(back.code, 0, back.out);
      assert.deepEqual([evidence("backups").ok, evidence("rollback").ok], [true, true]);
      assert.match((await you("everything")).out, /rehearse what\? restore, or rollback/);
    } finally {
      await close();
    }
  });

  test("takes a preview back a version, and takes it down", async () => {
    const { w, host, sha, job, evidence, close } = await world();
    try {
      const next = commit(w.home, { "src/a.ts": "export const a = 1;\n" });
      assert.match(
        await job("rehearse rollback"),
        new RegExp(`^a preview was taken from ${next.slice(0, 9)} back to ${sha.slice(0, 9)} in \\d+ s, and answered well there$`)
      );
      assert.deepEqual(host.asked, [
        `PUT rehearsal ${sha.slice(0, 9)}`,
        `PUT rehearsal ${next.slice(0, 9)}`,
        `PUT rehearsal ${sha.slice(0, 9)}`,
        "DELETE rehearsal",
      ]);
      assert.deepEqual([evidence("rollback").ok, host.apps.size], [true, 0]);
      commit(w.home, { "scripts/host.sh": hostScript(host).replace("back) curl", "back) exit 9; curl") });
      assert.match(await job("rehearse rollback"), /^failed: preview\.rollback: exit 9$/);
      assert.deepEqual([evidence("rollback").ok, host.apps.size], [false, 0]);
    } finally {
      await close();
    }
  });
});

test("a schedule's job that was cut off is run once more, and one that failed waits for its next turn", async () => {
  const { w, team, close } = await world();
  try {
    const { map } = resolveHandoffs({}, team, { release: releaseLayer(w.home, team) });
    const base: DispatchInput = {
      map,
      roles: ["planner"],
      all: [],
      now: Date.now(),
      hold: null,
      starts: [],
      branches: {},
      members: [],
      running: {},
      ledger: [],
    };
    const [due] = owed(base).filter((d) => d.action === "rehearse restore");
    assert.ok(due);
    const ledger = [
      {
        at: new Date().toISOString(),
        key: due.key,
        handoff: due.handoff,
        result: "done" as const,
        action: due.action,
        task: null,
        sha: null,
        waited: 0,
        mode: map.mode,
        map: "",
      },
    ];
    const job = (over: object) => ({
      thread: "step-1",
      role: "step",
      instance: "",
      title: due.title,
      key: due.key,
      task: null,
      sha: null,
      at: due.since,
      atWork: false,
      ...over,
    });
    const after = (...members: object[]) => next({ ...base, ledger, members: members as DispatchInput["members"] }, [due]).map((n) => n.what);
    assert.deepEqual(after(job({ atWork: true })), []);
    assert.deepEqual(after(job({ ended: due.since })), []);
    assert.deepEqual(after(job({})), ["do"]);
    assert.deepEqual(after(job({}), job({})), ["tell"]);
  } finally {
    await close();
  }
});
