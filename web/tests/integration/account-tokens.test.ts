// The page an admin makes API tokens on (app/account/tokens): what a refused one keeps, and what a site whose database
// user may not keep them says.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { TokenFormState } from "../../app/account/tokens/actions.ts";
import { closeSite, page, sendOver, site, type Site, someone, type Someone, teamAt, wordsOf } from "../site.ts";

let s: Site;
let op: Someone;
const tokens = () => import("../../app/account/tokens/page.tsx");
const EMPTY: TokenFormState = { error: null, token: null, name: "", scopes: ["read"], teams: [], days: 30 };
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
  await teamAt("shop", { title: "Shop" });
  await teamAt("cafe", { title: "Cafe" });
});
after(closeSite);

test("a refused token keeps its name, what was ticked and how long; never the code", async () => {
  const { makeTokenAction } = await import("../../app/account/tokens/actions.ts");
  const asked = { name: "Nightly report", scope: ["read", "requests"], team: ["shop"], days: "7" };
  const refused = await sendOver(op, makeTokenAction, EMPTY, { ...asked, code: "000000" });
  assert.match(refused.error ?? "", /code/i);
  const { error: _error, ...kept } = refused;
  assert.deepEqual(kept, { token: null, name: "Nightly report", scopes: ["read", "requests"], teams: ["shop"], days: 7 });
  // The next try, as the form sends it back.
  const made = await sendOver(op, makeTokenAction, refused, { ...asked, code: op.code() });
  assert.match(made.token ?? "", /^a6g/);
  assert.match(wordsOf(await page(op, await tokens(), {})), /Nightly report read, requests on shop/);
});

test("a site whose database user may not keep tokens says what to give it, and shows no error page", async (t) => {
  const accounts = Object.getPrototypeOf(s.authDb().collection("api_tokens")) as {
    find: (this: { collectionName: string }, ...rest: unknown[]) => { toArray(): Promise<unknown[]> };
  };
  const { find } = accounts;
  const refused = (error: object) => {
    const mocked = t.mock.method(accounts, "find", function (this: { collectionName: string }, ...rest: unknown[]) {
      const cursor = find.apply(this, rest);
      if (this.collectionName === "api_tokens") cursor.toArray = () => Promise.reject(Object.assign(new Error("not authorized on a6g_web"), error));
      return cursor;
    });
    return () => mocked.mock.restore();
  };
  for (const error of [{ code: 13 }, { code: 8000 }]) {
    const back = refused(error);
    const words = wordsOf(await page(op, await tokens(), {}));
    assert.match(words, /its database user may not use api_tokens in a6g_web\. Whoever runs the site gives it find, insert, update and remove there/);
    assert.doesNotMatch(words, /Make one/);
    back();
  }
  // Anything else is still the page's error.
  const back = refused({ code: 91 });
  await assert.rejects(page(op, await tokens(), {}), /not authorized/);
  back();
});

test("npm run create-indexes makes theirs too, and those of the asks that wait for a second person", async () => {
  // As an operator runs it, over this test's own MongoDB (site() put its address in the environment).
  const script = fileURLToPath(new URL("../../scripts/create-indexes.ts", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [script], { env: process.env });
  const made = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(stdout)?.[1]?.split(", ").sort();
  assert.deepEqual(made("api_tokens"), ["_id", "expiresAt", "hash", "userId"]);
  assert.deepEqual(made("approvals"), ["_id", "purgeAt"]);
});
