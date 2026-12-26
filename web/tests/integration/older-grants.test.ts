// A site deployed over an older one, whose database user hasn't been given what organisations, their own sign-in and API
// tokens need: every page still opens, and people still sign in (web/README.md says so, under "Before you deploy").
// The deploy of 0.9.0 took production's sign-in page down over one read of a collection it had no grant for.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ReactNode } from "react";
import { closeSite, log, narrow, page, send, site, type Site, someone, type Someone, teamAt, viewerOf, wordsOf } from "../site.ts";

type Page = { default: (props: never) => Promise<ReactNode> };
const APP = join(import.meta.dirname, "..", "..", "app");
const PAGES = readdirSync(APP, { recursive: true, encoding: "utf8" }).filter((path) => path === "page.tsx" || path.endsWith("/page.tsx"));

let s: Site;
let admin: Someone, member: Someone;
before(async () => {
  s = await site({}, { guarded: true });
  admin = await someone("op@host.example", { admin: true });
  member = await someone("ann@acme.example");
  await teamAt("shop");
  await s.authDb().collection("memberships").insertOne({ userId: member.id, team: "shop", role: "member", createdAt: new Date() });
  const seen = new Date(Date.now() - 3 * 86_400_000).toISOString();
  for (const [name, part] of [
    ["studio", "lead"],
    ["shed", "worker"],
  ] as const)
    // prettier-ignore
    await s.factory.storeFor("shop").machines?.put({ team: "shop", machine: `uid-${name}`, name, formerly: [], part, since: seen, seen, factory: "0.10.0" });
  await narrow();
});
after(closeSite);

const nobody = { id: "", email: "", headers: new Headers(), code: () => "" };
const open = async (who: Someone, path: string, params: Record<string, string> = {}): Promise<string> => {
  const module = (await import(join(APP, path))) as Page;
  return page(who, module, { params: Promise.resolve(params), searchParams: Promise.resolve({}) });
};

test("the database refuses the site what it hasn't been given", async () => {
  await assert.rejects(s.authDb().collection("sign_on").findOne({}), (error) => s.notGranted(error));
  await assert.rejects(s.graphDb().collection<{ _id: string }>("organisations").insertOne({ _id: "acme" }), (error) => s.notGranted(error));
});

test("whoever isn't signed in can sign in, sign up and get back in", async () => {
  for (const path of ["sign-in/page.tsx", "sign-up/page.tsx", "forgot-password/page.tsx"]) assert.ok(wordsOf(await open(nobody, path)).length > 20, path);
  assert.match(await open(nobody, "sign-in/page.tsx"), /type="email"/);
  assert.doesNotMatch(await open(nobody, "sign-in/page.tsx"), /\/sign-on/, "it offers no company's sign-in it can't read");
});

test("no page of the site's stops at a grant it lacks, whoever opens it", async () => {
  const stopped: string[] = [];
  for (const [who, name] of [
    [admin, "an admin"],
    [member, "a member"],
    [nobody, "nobody signed in"],
  ] as const)
    for (const path of PAGES)
      await open(who, path, { team: "shop", id: "1", org: "acme" }).catch((error: unknown) => {
        // A page may send its reader elsewhere, or say there's no such thing: neither is the database's refusal.
        if (s.notGranted(error) || /not allowed|not authori[sz]ed/i.test(String(error))) stopped.push(`${path} for ${name}: ${(error as Error).message}`);
      });
  assert.deepEqual(stopped, []);
  assert.equal((await viewerOf(member)).userId, member.id);
});

test("a Mac that's gone isn't taken off its team by a site that may not, and the page says what to do", async () => {
  const said = await send(admin, s.teamActions.forgetMacAction, { team: "shop", name: "shed", code: admin.code() });
  assert.match(
    said.error ?? "",
    /may not take a Mac off a team, so shed is still on it\. .*remove on the task database's machines.*a6g unregister shop --machine shed$/
  );
  assert.equal((await s.factory.storeFor("shop").machines?.all())?.length, 2);
});

test("a team is run as before, and the notifier looks", async () => {
  assert.match(
    JSON.stringify(await send(admin, s.teamActions.budgetAction, { team: "shop", unit: "usd", daily: "500", weekly: "", total: "", code: admin.code() })),
    /"ok"/
  );
  const { notifyOnce } = await import("../../server/notifier.ts");
  await notifyOnce();
  await notifyOnce();
  assert.deepEqual(
    log.filter((line) => /not allowed|not authori[sz]ed/i.test(line) && !/index|trail/i.test(line)),
    []
  );
});
