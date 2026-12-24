// The Releases panel on a team's overview, through the page itself (tests/site.ts): what its Mac reported, for whoever
// may see its work; what it says with nothing to show, and once no Mac runs the team; and not there at all for a team
// that says nothing of how its app reaches people.
import assert from "node:assert/strict";
import { text } from "node:stream/consumers";
import { after, before, test } from "node:test";
import { newTask } from "../../../lib/tasks/model.ts";
import type { ReleasesState } from "../../../lib/tasks/teams.ts";
import { as, closeSite, site, type Site, someone, type Someone, teamAt, wordsOf } from "../site.ts";

let s: Site;
let op: Someone;
const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
const NOTHING: ReleasesState = { live: null, last: [], previews: [], faults: [], rehearsals: [] };
const status = (releases: ReleasesState | null, at = ago(1)) => ({
  status: { state: "active", planner: null, members: {}, at, untilReset: true, held: {}, ...(releases ? { releases } : {}) },
});
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
});
after(closeSite);

// The page has parts that wait for something themselves, so it's rendered as a stream, to its end.
const overview = async (team: string): Promise<{ html: string; words: string }> => {
  const { default: Overview } = await import("../../app/t/[team]/page.tsx");
  const { prerenderToNodeStream } = await import("react-dom/static");
  const { prelude } = await as(op, async () =>
    prerenderToNodeStream(await Overview({ params: Promise.resolve({ team }), searchParams: Promise.resolve({}) }))
  );
  const all = (await text(prelude)).replaceAll("<!-- -->", "");
  const html = /<section class="panel" aria-labelledby="releases">.*?<\/section>/s.exec(all)?.[0] ?? "";
  return { html, words: wordsOf(html) };
};

test("what's live, how the last ones ended, what's up, what goes wrong and what was practised", async () => {
  await teamAt("shop", {
    ...status({
      live: { id: "r1", commit: "a".repeat(40), at: ago(60 * 50), machine: "studio", how: "live" },
      last: [
        { id: "r2", commit: "b".repeat(40), at: ago(120), how: "taken back", why: "its health check failed 2 times" },
        { id: "r1", commit: "a".repeat(40), at: ago(60 * 50), how: "live" },
      ],
      previews: [
        { shows: "a6g/b1-basket", task: "1", sha: "c".repeat(40), at: ago(9), state: "up", url: "https://b1.example.com" },
        { shows: "a6g/b2-till", task: null, sha: "c".repeat(40), at: ago(9), state: "stuck", url: null },
      ],
      faults: [{ id: "f1", title: "No total <b>here</b>", count: 12, last: ago(5), task: "1" }],
      rehearsals: [{ what: "restore", ok: true, at: ago(600), said: "restored in 3 s" }],
    }),
  });
  const task = await s.factory
    .storeFor("shop")
    .tasks.create(newTask({ team: "shop", title: "The basket", kind: "bug", status: "building", by: "release" }));
  assert.equal(task.id, "1");
  const { html, words } = await overview("shop");
  assert.match(words, /Live r1, aaaaaaaaa , since 2 d ago , from studio/);
  assert.match(words, /r2 bbbbbbbbb taken back · 2 h ago : its health check failed 2 times/);
  assert.match(html, /<a href="https:\/\/b1\.example\.com" rel="noreferrer" target="_blank">/);
  assert.match(words, /a6g\/b2-till can't be taken down/);
  assert.match(html, /No total &lt;b&gt;here&lt;\/b&gt;/, "the live app's words are only words");
  assert.match(html, /<a href="\/t\/shop\/tasks\/1">#/);
  assert.match(words, /12 times, last 5 min ago/);
  assert.match(words, /Restoring a backup went well 10 h ago : restored in 3 s/);
  assert.doesNotMatch(html, /<form|<button/, "nothing here is done from the page");
  assert.doesNotMatch(words, /No Mac runs this team/);
});

test("nothing yet says so, and a team no Mac runs now says how old it is", async () => {
  await teamAt("cafe", status(NOTHING, ago(180)));
  const { words } = await overview("cafe");
  assert.match(words, /No Mac runs this team now\. This is what its Mac last said, 3 h ago , and may have changed since\./);
  assert.match(words, /Live Nothing the team knows of: no release has been put live yet/);
  assert.match(words, /Last releases None yet\..* Previews None up\. Wrong in the live app Nothing open\. Last rehearsals None yet\./);
});

test("a team that says nothing of releases has no such panel", async () => {
  await teamAt("deli", status(null));
  assert.equal((await overview("deli")).html, "");
});
