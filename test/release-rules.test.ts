// .a6g/release.json (lib/release/config.ts): what it may say, that its schema says the same, that no agent may write it,
// and that a team without one, or without previews unlocked, reads and shows what it always has.
import { a6g, baseTeam, bash, commit, git, guardAsync, holds, makeRepo, ROOT, tool, write } from "./helpers.ts";
import { validator } from "./jsonschema.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { articles, compile } from "../lib/prompts.ts";
import { loadRelease, resolveRelease } from "../lib/release/config.ts";

const FULL = {
  preview: {
    make: "scripts/preview.sh up",
    remove: "scripts/preview.sh down",
    url: "https://{preview}.example.dev",
    health: "/health",
    shows: "/version",
    rollback: "scripts/preview.sh back",
    most: 2,
    cycle: true,
    timeLimitMin: 10,
    secrets: ["PREVIEW_TOKEN"],
  },
  production: {
    name: "app.example.com",
    deploy: "scripts/deploy.sh",
    health: "https://app.example.com/health",
    shows: "https://app.example.com/version",
    rollback: "scripts/rollback.sh",
    migrations: ["^db/"],
    watch: { forMin: 5, everySec: 10, failures: 2 },
    timeLimitMin: 20,
    secrets: ["DEPLOY_TOKEN"],
  },
  backup: { make: "scripts/backup.sh", restore: "scripts/restore.sh", check: "scripts/check.sh", remove: "scripts/drop.sh", secrets: ["DB_URL"] },
  collect: { run: "scripts/collect.sh", every: "30m" },
  rehearse: { restore: "week", rollback: "12h" },
};
const check = validator(JSON.parse(readFileSync(join(ROOT, "schema/release.schema.json"), "utf8")) as Record<string, unknown>);

describe("a team's .a6g/release.json", () => {
  test("the loader and the schema take the same file, and fill in what it leaves out", () => {
    assert.deepEqual(resolveRelease(FULL).problems, []);
    assert.deepEqual(check(FULL), []);
    const least = { preview: { make: "up", remove: "down" }, production: { name: "x", deploy: "d", health: "h" } };
    assert.deepEqual(check(least), []);
    const { rules, problems } = resolveRelease(least);
    assert.deepEqual(problems, []);
    assert.equal(rules.preview?.most, 3);
    assert.deepEqual(rules.production?.watch, { forMin: 10, everySec: 15, failures: 3, online: "https://api.anthropic.com" });
    assert.equal(rules.production?.rollback, null, "what isn't given isn't guessed");
    assert.equal(rules.backup, null);
  });

  test("lists every problem, and refuses a setting nothing acts on", () => {
    const refused: [unknown, RegExp, boolean?][] = [
      [[], /an object with preview/, true],
      [{ staging: {} }, /staging: not a setting/, true],
      [{ preview: { make: "up" } }, /preview\.remove: .*without it none is made/, true],
      [{ preview: { make: "up", remove: "down", colour: 1 } }, /preview\.colour: not a setting/, true],
      [{ preview: { make: "up", remove: "down", url: "https://one.example.dev" } }, /preview\.url: an address with \{preview\}/],
      [{ preview: { make: "up", remove: "down", health: "health" } }, /preview\.health: a path/, true],
      [{ preview: { make: "up", remove: "down", secrets: ["token"] } }, /preview\.secrets: a list of variables' names/, true],
      [{ preview: { make: "up", remove: "down", secrets: ["PATH"] } }, /preview\.secrets: a list/],
      [{ production: { name: "x", deploy: "d" } }, /production\.health: .*nothing could tell a bad release/, true],
      [{ production: { name: "x", deploy: "d", health: "h", migrations: ["("] } }, /production\.migrations: a list of regular/],
      [{ production: { name: "x", deploy: "d", health: "h", watch: { forMin: 0 } } }, /watch\.forMin: a number above 0/, true],
      [{ collect: { run: "c", every: "5m" } }, /collect\.every: like "15m"/],
      [{ rehearse: { restore: "week" } }, /rehearse\.restore: there's no backup to restore/],
      [
        { preview: { make: "up", remove: "down", rollback: "back" }, rehearse: { rollback: "week" } },
        /rehearse\.rollback: .*production's own command is never run for practice/,
      ],
      [
        { preview: { make: "up", remove: "down", secrets: ["TOKEN"] }, production: { name: "x", deploy: "d", health: "h", secrets: ["TOKEN"] } },
        /preview\.secrets: TOKEN is production's too/,
      ],
      [
        {
          preview: { make: "up", remove: "down", secrets: ["DB_URL"] },
          backup: { make: "m", restore: "r", check: "c", remove: "x", secrets: ["DB_URL"] },
        },
        /preview\.secrets: DB_URL is production's too/,
      ],
    ];
    for (const [file, problem, schemaToo] of refused) {
      assert.match(resolveRelease(file).problems.join("\n"), problem, JSON.stringify(file));
      if (schemaToo) assert.notDeepEqual(check(file), [], `the schema takes ${JSON.stringify(file)}`);
    }
  });

  test("no agent writes it, nor says that previews are on", async () => {
    const home = makeRepo(baseTeam());
    await holds([
      ...["planner", "builder", "reviewer", "tester"].map((role) => tool(home, role, "Write", { file_path: join(home, ".a6g/release.json") }, "refuse")),
      bash(home, "planner", "echo '{}' > .a6g/release.json", "refuse"),
      bash(home, "builder", "cp /tmp/x .a6g/release.json", "refuse"),
      tool(home, "planner", "Write", { file_path: join(home, ".a6g/flags.json") }, "refuse"),
      bash(home, "planner", "cat .a6g/release.json", "allow"),
    ]);
  });

  test("what reaches production is the operator's to run, however a member words it", async () => {
    const home = makeRepo(baseTeam({ roles: { planner: {}, builder: { limit: 2 }, reviewer: { limit: 1 }, releaser: {} } }), {
      ".a6g/release.json": {
        production: { name: "app.example.com", deploy: "npx tsx scripts/deploy.ts", rollback: "sh scripts/back.sh", health: "https://app.example.com/h" },
        backup: { make: "npm run db:dump", restore: "npm run db:load", check: "npm run db:look", remove: "npm run db:drop" },
      },
    });
    const asked = async (commands: string[], says: RegExp | null, role = "releaser"): Promise<void> => {
      const answers = await Promise.all(commands.map((command) => guardAsync(home, role, "Bash", { command })));
      for (const [i, { outcome, said }] of answers.entries()) {
        assert.equal(outcome, says ? "refuse" : "allow", `${commands[i]}: ${said}`);
        if (says) assert.match(said, says, commands[i] as string);
      }
    };
    await asked(
      [
        "a6g release promote r1",
        "a6g release --team fixture promote r1",
        "a6g release --team=fixture --json rollback",
        "a6g release --json trust",
        "a6g release --team fixture down x --gone",
        "V=promote; a6g release $V r1",
      ],
      /the operator runs the factory's own commands/
    );
    await asked(
      [
        "npx tsx scripts/deploy.ts",
        "node --import tsx ./scripts/deploy.ts",
        "bash -x scripts/back.sh",
        "cat scripts/back.sh | sh",
        "sh < scripts/back.sh",
        "npm run db:drop",
        "pnpm -s db:drop",
      ],
      /reaches production or its data \(\.a6g\/release\.json\): the operator runs it/
    );
    // What they do need: to read them, to prepare a release, and to name a team or a task by a variable.
    await asked(
      [
        'a6g release --team "$A6G_TEAM" show r1',
        "a6g release --team=$A6G_TEAM --json",
        'a6g release ready "$id" --notes-file .a6g/run/scratch/notes.md',
        "a6g release prepare --commit $(git rev-parse HEAD)",
        "cat scripts/back.sh | head -5",
        "grep -n rollback scripts/deploy.ts",
        "npx prettier --check scripts/deploy.ts",
        "npm run db:lookup",
        "node scripts/deployer.ts",
      ],
      null
    );
    // And what's one role's is nobody else's.
    for (const role of ["builder", "reviewer"]) {
      await asked(["a6g release prepare", "a6g release --json ready r1"], /the planner and the releaser prepare a release/, role);
      await asked(["a6g release fault f1 unexplained --why x"], /the responder looks into a live fault/, role);
    }
  });

  test("a6g check says what's in it, and what's wrong with it", async () => {
    const home = makeRepo(baseTeam());
    const said = async () => (await a6g(["check", home])).out;
    assert.doesNotMatch(await said(), /preview|release\.json/, "nothing is said to a team without one");
    commit(home, { ".a6g/release.json": FULL });
    assert.match(await said(), /release\.json loads: previews, production, a backup, what comes back/);
    assert.match(await said(), /none is until you unlock them/);
    // Whose keys they're within reach of, which file counts, and which preview couldn't be made.
    assert.match(
      await said(),
      /warn.*aren't in containers, so what this machine keeps for release\.json \([A-Z_, ]*DB_URL.*is within reach of every one of them/
    );
    write(home, { ".a6g/release.json": { ...FULL, collect: undefined } });
    assert.match(await said(), /warn.*release\.json in the checkout isn't the one committed on a6g\/next, which is what counts/);
    commit(home, { ".a6g/release.json": { preview: { make: "just up", remove: "sh scripts/down.sh" } }, "scripts/down.sh": "true\n" });
    assert.match(await said(), /FAIL.*which script a preview runs can't be told \(just up\), so none is made: name a file of the repository/);
    assert.doesNotMatch(await said(), /aren't in containers/);
    commit(home, { ".a6g/release.json": { preview: { make: "x" } } });
    assert.match(await said(), /FAIL.*release\.json: preview\.remove/);
    commit(home, { ".a6g/team.json": baseTeam({ policies: { previews: "allow" } }) });
    git(home, "rm", "-q", ".a6g/release.json");
    git(home, "commit", "-qm", "gone");
    assert.match(await said(), /FAIL.*unlocks previews, and nothing says how one is made/);
  });

  test("previews are spoken of only once they're unlocked and can be made", () => {
    const home = makeRepo(baseTeam());
    const before = [articles(loadTeam(home)), compile(loadTeam(home), "planner")];
    commit(home, { ".a6g/release.json": { preview: { make: "up", remove: "down" } } });
    assert.equal(articles(loadTeam(home)), before[0], "a file alone unlocks nothing");
    commit(home, { ".a6g/team.json": baseTeam({ policies: { previews: "allow" } }) });
    assert.match(articles(loadTeam(home)).replace(/\s+/g, " "), /unlock previews: the factory's own code .* only the operator promotes it\. If the work/);
    assert.match(compile(loadTeam(home), "planner"), /Unlocked by the operator: previews: the factory's code/);
    git(home, "rm", "-q", ".a6g/release.json");
    assert.ok(!existsSync(join(home, ".a6g/release.json")));
    assert.equal(loadRelease(home), null);
    assert.equal(articles(loadTeam(home)), before[0], "nor does the policy alone");
    assert.doesNotMatch(before[1] ?? "", /previews: the factory's code/);
  });
});
