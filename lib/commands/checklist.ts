// What the operator's app checklist (.a6g/app.json, lib/ready.ts) asks of the tests, for a6g harness check.
import { criteriaNow, hollowTests, readTests, TAGGED } from "../criteria.ts";
import type { Harness } from "../harness.ts";
import { appIfAny } from "../ready.ts";
import { teamSession } from "../session.ts";
import { phoneSafari, suiteProjects } from "../suite.ts";
import type { Task } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { suiteHistory } from "./e2e.ts";
import { withoutComments } from "./harness.ts";

// What a6g harness check adds on a team whose operator started an app checklist (.a6g/app.json): the criteria no test
// shows, which come as test tasks, and what fails the check: a test that asserts nothing, and no Safari on a phone
// where the operator asks for it. How many fail it.
export async function checklistGaps(home: string, dir: string, manifest: Harness | null): Promise<number> {
  const app = appIfAny(home);
  if (!app) return 0;
  const { team, run } = teamSession();
  const latest = suiteHistory(home)[0] ?? null;
  const { suite, elsewhere } = readTests(
    dir,
    (latest?.specs ?? []).map((spec) => spec.file)
  );
  if (team.board.type === "tasks") {
    const store = await openTeamStore(team, run, home);
    let tasks: Task[] = [];
    try {
      tasks = (await store.tasks.all()).filter((t) => t.status !== "rejected");
    } finally {
      await store.close();
    }
    // A tag written in this checkout and not run yet is a test on its way.
    const here = new Set([...elsewhere, ...suite.flatMap(({ text }) => withoutComments(text).match(TAGGED) ?? [])]);
    const all = criteriaNow(tasks, latest, here);
    const missing = all.filter((c) => c.missing);
    if (all.length) console.info(`harness: ${all.length - missing.length} of ${all.length} acceptance criteria have a test`);
    for (const c of missing) console.info(`  none  #${c.task}.${c.n} ${c.text}: ${c.missing}`);
  }
  const hollow = hollowTests(suite);
  for (const { path, line, title } of hollow) console.info(`FAIL  ${path}:${line} "${title}" asserts nothing, so it passes whatever the app does`);
  if (!app.phoneSafari) return hollow.length;
  const config = manifest?.e2e?.config;
  const projects = config ? await suiteProjects(dir, config) : "the harness manifest names no suite";
  const found = Array.isArray(projects) ? phoneSafari(projects) : [];
  if (found.length) console.info(`harness: Safari on a phone: ${found.join(", ")}`);
  else
    console.info(
      `FAIL  .a6g/app.json asks for Safari on a phone, and ${
        Array.isArray(projects)
          ? `${config} has no project for it: { name: "phone-safari", use: { ...devices["iPhone 15"] } }`
          : `the suite's projects can't be read: ${projects}`
      }`
    );
  return hollow.length + (found.length ? 0 : 1);
}
