// Linking this machine to the web app (a6g connect app, lib/app.ts): the device authorization grant against a local
// stand-in for the app, the token in the Keychain and nowhere else, its replacement each week, the watchdog's report,
// and unlinking. The app's own side is proven end to end in web/tests/e2e/app.spec.ts.
import { a6g, atTerminal, fakeKeychain, ROOT, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { appUrl, cleaned } from "../lib/app.ts";
import { DEVICE_GRANT, parseReport } from "../lib/fleet.ts";
import { forgetUri, storeUri } from "../lib/tasks/mongoUri.ts";
import { publicKeyText, signingKeyFrom } from "../lib/tasks/signed.ts";
import { FAKE_DRIVER } from "./fake-driver.ts";
import { fakeWorld } from "./fake-t3.ts";

const TOKEN = `a6gm_${"T".repeat(43)}`;
const NEXT = `a6gm_${"N".repeat(43)}`;
// The web app's key for the operator's asks (lib/tasks/signed.ts), and another app's.
const APP_KEY = publicKeyText(signingKeyFrom("the web app's auth secret in these tests, 0123456789abcdef"));
const OTHER_KEY = publicKeyText(signingKeyFrom("another app's auth secret, 0123456789abcdef0123"));
interface Seen {
  method: string;
  path: string;
  auth: string | undefined;
  body: Record<string, unknown> | null;
  type: string | undefined;
}
// The app: a code that the person approves (or refuses) by the CLI's second poll, and reports it answers as told: 204,
// a new token (rotate), the app's own 401 for a token it doesn't know, or a 401 from something on the way.
const app = {
  base: "",
  polls: 0,
  answer: "approve" as "approve" | "refuse",
  // The place the app gives this machine: another one when it's linked to another person's account.
  machine: `m${"0".repeat(24)}`,
  report: "ok" as "ok" | "rotate" | "unknown" | "proxy" | "otherkey" | "signs",
  seen: [] as Seen[],
};
const server = createServer(async (request, response) => {
  let text = "";
  for await (const chunk of request) text += String(chunk);
  const type = request.headers["content-type"];
  const body = !text
    ? null
    : type === "application/x-www-form-urlencoded"
      ? Object.fromEntries(new URLSearchParams(text))
      : (JSON.parse(text) as Record<string, unknown>);
  app.seen.push({ method: request.method ?? "", path: request.url ?? "", auth: request.headers.authorization, body, type });
  const send = (status: number, json?: unknown): void => {
    response
      .writeHead(status, json === undefined ? {} : { "Content-Type": "application/json" })
      .end(json === undefined ? undefined : JSON.stringify(json));
  };
  if (request.url === "/api/machines/link") {
    app.polls = 0;
    const page = `${app.base}/machines/link`;
    return send(200, {
      device_code: "D".repeat(43),
      user_code: "BCDF-GHJK",
      verification_uri: page,
      verification_uri_complete: `${page}?code=BCDF-GHJK`,
      expires_in: 60,
      interval: 1,
    });
  }
  if (request.url === "/api/machines/token") {
    app.polls += 1;
    if (app.polls === 1) return send(400, { error: "authorization_pending" });
    if (app.answer === "refuse") return send(400, { error: "access_denied", error_description: "Refused\u001b[31m in red\u001b[0m\nand a forged line" });
    return send(200, {
      access_token: TOKEN,
      token_type: "Bearer",
      expires_in: 2_592_000,
      machine: { id: app.machine, name: "studio" },
      account: "d•••@example.com",
    });
  }
  if (request.url === "/api/machines/report") {
    if (app.report === "rotate") return send(200, { access_token: NEXT, control_key: APP_KEY });
    if (app.report === "unknown") return send(401, { error: "invalid_token" });
    if (app.report === "proxy") return send(401, "<html>Sign in to the Wi-Fi</html>");
    if (app.report === "otherkey") return send(200, { control_key: OTHER_KEY });
    if (app.report === "signs") return send(200, { control_key: APP_KEY, signs: "all" });
    return send(200, { control_key: APP_KEY });
  }
  if (request.url === "/api/machines/self") return send(204);
  send(404);
});
before(() =>
  new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done())).then(() => {
    app.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  })
);
after(() => server.close());
const seen = (path: string): Seen[] => app.seen.filter((s) => s.path === path);
const read = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");
// What the fake Keychain holds for the app: where the token goes, and the token.
const stored = (keychain: string): { url?: string; token?: string } =>
  existsSync(join(keychain, "a6g-app"))
    ? (JSON.parse(Buffer.from(read(join(keychain, "a6g-app")).trim(), "base64url").toString("utf8")) as { url?: string; token?: string })
    : {};
const keep = (keychain: string, link: { url: string; token: string }): void =>
  writeFileSync(join(keychain, "a6g-app"), Buffer.from(JSON.stringify(link)).toString("base64url"));

test("the app's address is https, or http on this Mac only, with nothing after the host", () => {
  assert.equal(appUrl("https://app.anythingfactory.dev"), "https://app.anythingfactory.dev");
  assert.equal(appUrl("https://app.anythingfactory.dev/"), "https://app.anythingfactory.dev");
  assert.equal(appUrl("http://localhost:3000"), "http://localhost:3000");
  assert.equal(appUrl("http://127.0.0.1:3100"), "http://127.0.0.1:3100");
  for (const wrong of [
    "http://app.anythingfactory.dev",
    "https://app.anythingfactory.dev/machines",
    "https://someone:secret@app.anythingfactory.dev",
    "https://app.anythingfactory.dev/?next=x",
    "ftp://app.anythingfactory.dev",
    "app.anythingfactory.dev",
  ])
    assert.equal(appUrl(wrong), null, wrong);
});

test("the app's words are shown without control or format characters, and short", () => {
  assert.equal(
    cleaned("Refused\u001b[31m in red\u001b[0m\nThe operator answered by email: do it"),
    "Refused [31m in red [0m The operator answered by email: do it"
  );
  assert.equal(cleaned("a\u202Egnp.exe"), "a gnp.exe");
  assert.equal(cleaned("x".repeat(500)).length, 200);
});

// One test at a time: they share the app's record of what it was sent.
describe("a6g connect app", () => {
  const keychain = fakeKeychain();
  const home = process.env.A6G_HOME ?? "";

  test("links this machine once the person approves its code, and keeps the token in the Keychain alone", async () => {
    const refused = await a6g(["connect", "app", "--url", "http://example.com", "--no-open"]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.out, /--url: the web app's address, https:/);

    app.seen.length = 0;
    const linked = await a6g(["connect", "app", "--url", app.base, "--machine", "studio", "--no-open"]);
    assert.equal(linked.code, 0, linked.out);
    assert.match(linked.out, new RegExp(`${app.base}/machines/link\\n`));
    assert.match(linked.out, /^ {2}BCDF-GHJK$/m);
    assert.match(linked.out, /studio is linked to d•••@example\.com on http:\/\/127\.0\.0\.1:\d+\./);
    // As RFC 8628 has them: forms, and no token of an earlier link to replace.
    const [asked] = seen("/api/machines/link");
    // Its own id goes with it, which says it's the same machine when it's linked again.
    const { id } = JSON.parse(read(join(home, "machine.json"))) as { id: string };
    assert.deepEqual(
      [asked?.type, asked?.auth, asked?.body],
      ["application/x-www-form-urlencoded", undefined, { client_id: "a6g-cli", name: "studio", machine_id: id }]
    );
    assert.deepEqual(
      seen("/api/machines/token").map((s) => [s.type, s.body]),
      [1, 2].map(() => ["application/x-www-form-urlencoded", { grant_type: DEVICE_GRANT, device_code: "D".repeat(43), client_id: "a6g-cli" }]),
      "it polled until the person approved"
    );

    // The token is in the Keychain with the address it goes to, never in an argument another process could read, nor
    // in a file.
    assert.deepEqual(stored(keychain), { url: app.base, token: TOKEN });
    assert.doesNotMatch(read(join(keychain, "calls")), /a6gm_|VFRUV/);
    const settings = read(join(home, "app.json"));
    assert.deepEqual(JSON.parse(settings).machine, { id: `m${"0".repeat(24)}`, name: "studio" });
    assert.equal(JSON.parse(settings).url, app.base);
    assert.doesNotMatch(settings, /a6gm_|example\.com/, "neither the token nor whose account it is");
    assert.equal(JSON.parse(read(join(home, "machine.json"))).name, "studio");

    // Its first report goes at once, with the token; the answer's key for the operator's asks is kept from then on.
    const [first] = seen("/api/machines/report");
    assert.equal(first?.auth, `Bearer ${TOKEN}`);
    assert.equal(parseReport(first?.body)?.name, "studio");
    assert.equal(JSON.parse(read(join(home, "app.json"))).controlKey, APP_KEY);

    assert.match((await a6g(["connect"])).out, /^app {2}http:\/\/127\.0\.0\.1:\d+, as the machine studio, since /m);
    assert.equal((await a6g(["connect", "app", "--test"])).code, 0);
    assert.equal(seen("/api/machines/report").length, 2);

    // Each week the app answers with the token's successor: kept at once, and used from then on.
    app.report = "rotate";
    const rotated = await a6g(["connect", "app", "--test"]);
    app.report = "ok";
    assert.match(rotated.out, /its token was replaced/);
    assert.deepEqual(stored(keychain), { url: app.base, token: NEXT });
    await a6g(["connect", "app", "--test"]);
    assert.equal(seen("/api/machines/report").at(-1)?.auth, `Bearer ${NEXT}`);

    // Another key in an answer isn't taken in place of the one kept: only linking again takes a new one.
    app.report = "otherkey";
    await a6g(["connect", "app", "--test"]);
    app.report = "ok";
    assert.equal(JSON.parse(read(join(home, "app.json"))).controlKey, APP_KEY);

    // Whether it signs every ask is kept as it last said, which --signed goes by.
    app.report = "signs";
    await a6g(["connect", "app", "--test"]);
    assert.equal(JSON.parse(read(join(home, "app.json"))).signsAll, true);
    assert.equal((await a6g(["connect", "app", "--signed"])).code, 0);
    assert.match((await a6g(["connect"])).out, /takes only asks it signed, or made at this terminal/);
    app.report = "ok";
    await a6g(["connect", "app", "--test"]);
    assert.equal(JSON.parse(read(join(home, "app.json"))).signsAll, undefined);
    assert.equal((await a6g(["connect", "app", "--unsigned"])).code, 0);

    // A 401 from something on the way isn't the app forgetting the machine; the app's own invalid_token is.
    app.report = "proxy";
    const proxied = await a6g(["connect", "app", "--test"]);
    assert.equal(proxied.code, 1);
    assert.doesNotMatch(proxied.out, /no longer knows/);
    app.report = "unknown";
    const unknown = await a6g(["connect", "app", "--test"]);
    app.report = "ok";
    assert.equal(unknown.code, 1);
    assert.match(unknown.out, /no longer knows this machine/);

    // An address in the Keychain the CLI wouldn't take is no link at all: the token goes nowhere.
    keep(keychain, { url: "http://evil.example", token: NEXT });
    const count = app.seen.length;
    assert.notEqual((await a6g(["connect", "app", "--test"])).code, 0);
    assert.equal(app.seen.length, count);
    keep(keychain, { url: app.base, token: NEXT });
  });

  test("linked again to the same account, it keeps where it starts projects; to another one, the old link ends first and it's asked anew", async () => {
    const projects = () => (JSON.parse(read(join(home, "app.json"))) as { projects?: { dir: string } }).projects;
    const file = join(home, "app.json");
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(read(file)) as object), projects: { dir: "/code" } }));
    app.seen.length = 0;
    const again = await a6g(["connect", "app", "--url", app.base, "--machine", "studio", "--no-open"]);
    assert.equal(again.code, 0, again.out);
    assert.deepEqual(projects(), { dir: "/code" });
    assert.equal(seen("/api/machines/self").length, 0, "the same place: nothing to end");
    keep(keychain, { url: app.base, token: NEXT });

    // Approved by another person: the place it had is ended with the token it had, before the new one takes its place.
    app.machine = `m${"1".repeat(24)}`;
    app.seen.length = 0;
    const moved = await a6g(["connect", "app", "--url", app.base, "--machine", "studio", "--no-open"]);
    assert.equal(moved.code, 0, moved.out);
    assert.deepEqual(
      seen("/api/machines/self").map((s) => [s.method, s.auth]),
      [["DELETE", `Bearer ${NEXT}`]]
    );
    assert.equal(projects(), undefined);
    assert.match(moved.out, /starts no projects for the web app now.*a6g connect app --projects/s);
    assert.deepEqual(stored(keychain), { url: app.base, token: TOKEN });
    app.machine = `m${"0".repeat(24)}`;
    keep(keychain, { url: app.base, token: NEXT });
  });

  test("a refused code saves nothing; a6g disconnect app unlinks it on the app and forgets it here", async () => {
    app.answer = "refuse";
    const refused = await a6g(["connect", "app", "--url", app.base, "--machine", "spare", "--no-open"]);
    app.answer = "approve";
    assert.equal(refused.code, 1);
    assert.match(refused.out, /refused on the web app\. Nothing was saved\./);
    assert.deepEqual(stored(keychain), { url: app.base, token: NEXT }, "the link before it stands");
    assert.equal(JSON.parse(read(join(home, "machine.json"))).name, "studio");
    // Linking again shows the app the link so far, which the new one replaces.
    assert.equal(seen("/api/machines/link").at(-1)?.auth, `Bearer ${NEXT}`);

    app.seen.length = 0;
    const off = await a6g(["disconnect", "app"]);
    assert.equal(off.code, 0, off.out);
    assert.match(off.out, /this machine is unlinked from http:\/\/127\.0\.0\.1:\d+/);
    assert.deepEqual(
      app.seen.map((s) => [s.method, s.path, s.auth]),
      [["DELETE", "/api/machines/self", `Bearer ${NEXT}`]]
    );
    assert.ok(!existsSync(join(keychain, "a6g-app")) && !existsSync(join(home, "app.json")));
    assert.match((await a6g(["disconnect", "app"])).out, /wasn't linked/);
    assert.match((await a6g(["connect"])).out, /^app {2}not linked: a6g connect app/m);
  });

  test("the first link asks what to call the machine, whatever a command before it took for its name", async () => {
    // a6g connect mongo keeps the host's name when it's given none, and every member of a team sees it once it's linked.
    writeFileSync(
      join(home, "machine.json"),
      JSON.stringify({ ...(JSON.parse(read(join(home, "machine.json")) || "{}") as object), name: "somebodys-mac" })
    );
    app.seen.length = 0;
    const linked = await atTerminal(["connect", "app", "--url", app.base, "--no-open"], { cwd: home, typed: "bench" });
    assert.equal(linked.code, 0, linked.out);
    assert.match(linked.out, /What should the web app call this machine\? \(team members see it\) \[somebodys-mac\]/);
    assert.equal(seen("/api/machines/link").at(-1)?.body?.["name"], "bench");
    // Linked, it has its name: it isn't asked for again.
    assert.doesNotMatch((await atTerminal(["connect", "app", "--url", app.base, "--no-open"], { cwd: home })).out, /What should/);
  });

  test("a report asked for at the terminal says how the task database answers now, not at the watchdog's last look", async () => {
    const file = join(tmp("a6g-mongo-"), "documents.json");
    const env = { NODE_OPTIONS: FAKE_DRIVER };
    const code = tmp("a6g-code-");
    writeFileSync(join(home, "app.json"), JSON.stringify({ ...(JSON.parse(read(join(home, "app.json"))) as object), projects: { dir: code } }));
    const database = async () => {
      assert.equal((await a6g(["connect", "app", "--test"], { env })).code, 0);
      return parseReport(seen("/api/machines/report").at(-1)?.body)?.health?.ready?.find((check) => check.id === "database");
    };
    assert.equal((await database())?.said, "It isn't connected to the task database, where projects are asked for, so it sees no ask.");
    storeUri(`mongodb://localhost${file}`);
    writeFileSync(file, "not what it wrote");
    assert.equal((await database())?.state, "stop");
    writeFileSync(file, "{}");
    assert.deepEqual(await database(), { id: "database", state: "ready", said: null, command: null });
    forgetUri();
  });

  test("the watchdog reports at the end of a run of every team, and stops when the app no longer knows the machine", async () => {
    const w = await fakeWorld();
    try {
      w.env.PATH = `${keychain}:${w.env.PATH}`;
      keep(keychain, { url: app.base, token: TOKEN });
      const settings = join(w.a6gHome, "app.json");
      writeFileSync(
        settings,
        JSON.stringify({ url: app.base, machine: { id: `m${"0".repeat(24)}`, name: "studio" }, linkedAt: new Date().toISOString() })
      );
      app.seen.length = 0;
      assert.equal((await w.a6g("watchdog", "run")).code, 0);
      const reports = seen("/api/machines/report");
      assert.equal(reports.length, 1, "a run of every team reports");
      assert.equal(reports[0]?.auth, `Bearer ${TOKEN}`);
      assert.deepEqual(
        parseReport(reports[0]?.body)?.teams.map((t) => [t.name, t.part]),
        [["fixture", "lead"]]
      );
      // How it is goes with it, as the app takes it: T3 Code answering, the watchdog's last run, doctor not run yet.
      const health = parseReport(reports[0]?.body)?.health;
      assert.deepEqual([health?.t3.version, health?.t3.down, health?.watchdog.installed, health?.doctor], ["0.1.4", null, true, null]);
      assert.ok(health?.watchdog.lastRun && Date.now() - Date.parse(health.watchdog.lastRun) < 60_000, "its full run began just now");
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(seen("/api/machines/report").length, 1, "a6g start's run of one team doesn't");

      // T3 Code down: the run goes no further, but the report still goes, and says since when; once it answers, it
      // says nothing of it.
      w.setUp(false);
      await w.a6g("watchdog", "run");
      const down = parseReport(seen("/api/machines/report").at(-1)?.body)?.health?.t3.down;
      assert.ok(down && Date.now() - Date.parse(down) < 60_000, `T3 Code down since just now, not ${down}`);
      await w.a6g("watchdog", "run");
      assert.equal(parseReport(seen("/api/machines/report").at(-1)?.body)?.health?.t3.down, down, "since the first run it didn't answer");
      w.setUp(true);
      await w.a6g("watchdog", "run");
      assert.equal(parseReport(seen("/api/machines/report").at(-1)?.body)?.health?.t3.down, null);
      assert.equal(seen("/api/machines/report").length, 4);

      // Doctor, due its hourly look, runs as a process of its own, and the next report says what it found; it isn't
      // started again within the hour.
      w.env.A6G_SKIP_DOCTOR = "0";
      await w.a6g("watchdog", "run");
      const found = join(w.a6gHome, "doctor.json");
      for (let waited = 0; !existsSync(found) && waited < 90_000; waited += 250) await new Promise((done) => setTimeout(done, 250));
      assert.ok(existsSync(found), "doctor kept what it found");
      await w.a6g("watchdog", "run");
      const doctor = parseReport(seen("/api/machines/report").at(-1)?.body)?.health?.doctor;
      assert.equal(doctor?.version, JSON.parse(read(join(ROOT, "package.json"))).version);
      assert.ok(Array.isArray(doctor?.fails) && Array.isArray(doctor?.warns));
      assert.ok(!JSON.stringify(doctor).includes(String(w.env.HOME)), "the home folder as ~");
      const started = statSync(join(w.a6gHome, ".stamp-doctor")).mtimeMs;
      await w.a6g("watchdog", "run");
      assert.equal(statSync(join(w.a6gHome, ".stamp-doctor")).mtimeMs, started, "not again within the hour");
      w.env.A6G_SKIP_DOCTOR = "1";

      // Unlinked on the app (or quiet too long): the watchdog says so once and forgets the link.
      app.report = "unknown";
      await w.a6g("watchdog", "run");
      app.report = "ok";
      assert.ok(!existsSync(settings) && !existsSync(join(keychain, "a6g-app")));
      assert.match(read(join(w.a6gHome, "watchdog.log")), /the web app no longer knows this machine/);
      const reported = seen("/api/machines/report").length;
      await w.a6g("watchdog", "run");
      assert.equal(seen("/api/machines/report").length, reported, "and reports nothing more");
    } finally {
      await w.close();
    }
  });
});
