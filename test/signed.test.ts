import "./helpers.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { actionControl } from "../lib/tasks/controls.ts";
import { secretControl } from "../lib/tasks/sealed.ts";
import { isPublicKeyText, publicKeyText, signed, signedBy, signedPart, signingKeyFrom } from "../lib/tasks/signed.ts";

const SECRET = "the web app's auth secret in these tests, 0123456789abcdef";
const allow = { task: "1", branch: "a6g/b1-drop", sha: "a".repeat(40), why: "covered" };

test("the web app's key comes from its auth secret: the same secret, the same key; another, another", () => {
  assert.equal(publicKeyText(signingKeyFrom(SECRET)), publicKeyText(signingKeyFrom(SECRET)));
  assert.notEqual(publicKeyText(signingKeyFrom(SECRET)), publicKeyText(signingKeyFrom(`${SECRET}!`)));
  assert.ok(isPublicKeyText(publicKeyText(signingKeyFrom(SECRET))));
  assert.ok(!isPublicKeyText("not a key"));
  assert.ok(!isPublicKeyText(undefined));
});

test("an ask only the operator may make is signed over all it says, and checked against the key the Mac keeps", () => {
  const key = signingKeyFrom(SECRET);
  const kept = publicKeyText(key);
  const ask = { ...signed(actionControl("shop", "web:s1", "allow", allow.why, undefined, allow), key), id: "k1", version: 1 };
  assert.ok(signedBy(ask, kept), "the store's id and version aren't part of it");
  for (const changed of [
    { ...ask, allow: { ...allow, sha: "b".repeat(40) } },
    { ...ask, allow: { ...allow, branch: "a6g/b2-other" } },
    { ...ask, allow: { ...allow, task: "2" } },
    { ...ask, team: "other" },
    { ...ask, by: "web:s9" },
    { ...ask, at: new Date(0).toISOString() },
    (({ sig: _sig, ...rest }) => rest)(ask),
  ])
    assert.ok(!signedBy(changed, kept), JSON.stringify(changed));
  assert.ok(!signedBy(ask, publicKeyText(signingKeyFrom(`${SECRET}!`))), "another app's key");
  assert.ok(!signedBy(ask, null), "no key kept yet");
  const secret = signed(
    secretControl("shop", "web:s1", {
      task: "1",
      destination: "gh secret set K",
      machine: "studio",
      kid: "k".repeat(20),
      at: new Date().toISOString(),
      sealed: "digest",
    }),
    key
  );
  assert.ok(signedBy(secret, kept));
  assert.ok(!signedBy({ ...secret, secret: { ...(secret.secret as NonNullable<typeof secret.secret>), sealed: "another value's" } }, kept));
  assert.ok(!signedBy({ ...secret, secret: { ...(secret.secret as NonNullable<typeof secret.secret>), destination: "gh secret set OTHER" } }, kept));
});

test("other asks carry no signature: they're not the operator's alone to make", () => {
  const key = signingKeyFrom(SECRET);
  const wake = actionControl("shop", "web:s1", "wake", "");
  assert.equal(signedPart(wake), null);
  assert.equal(signed(wake, key).sig, undefined);
  assert.ok(!signedBy(wake, publicKeyText(key)));
});
