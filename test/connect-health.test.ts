// A connection that stops working (lib/connect/trouble.ts): in a6g status --json and told to the operator once it has
// lasted, through what still reaches them, and told again when it works; and the listener for signed events, which knows
// itself from whatever else is at its port (lib/connect/listen.ts).
import { a6g, fakeKeychain } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer as createTcp, type AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import type { Channel } from "../lib/channels.ts";
import { changeHealth, connectionOf, healthOf as connectionHealth, recordHealth, removeConnection, saveConnection } from "../lib/connect/connections.ts";
import { keepListening, listenerAt, listenerProblem, serverFor } from "../lib/connect/listen.ts";
import { tellTroubles, troublesOf } from "../lib/connect/trouble.ts";
import { healthOf } from "../lib/health.ts";
import { type Connected, connectedTeam, fakeService, type Service } from "./connected.ts";

fakeKeychain();
delete process.env.A6G_NO_LISTEN;
const START = Date.parse("2026-12-20T10:00:00Z");
const has = (text: string, ...parts: string[]): void => {
  for (const part of parts) assert.ok(text.includes(part), `${part}\n  isn't in\n${text}`);
};
const at = (min: number): number => START + min * 60_000;

describe("a connection that doesn't work", () => {
  let service: Service;
  let team: Connected;
  let down = false;
  // What each channel was given, and the machine's own notifications.
  const sent: string[] = [];
  let unreached: string | null = null;
  const channel = (name: string): Channel => ({
    name,
    to: name,
    connectedAt: "",
    send: async (subject) => {
      if (unreached) return unreached;
      sent.push(`${name}: ${subject}`);
      return null;
    },
  });
  // A minute's look, as the job makes it.
  const look = async (min: number): Promise<void> => {
    await team.look(at(min));
    await tellTroubles(
      { team: "otels", title: "Shop", now: at(min) },
      () => [channel("email"), channel("slack")],
      (_, text) => void sent.push(`here: ${text}`),
      () => {}
    );
  };
  const named = async (): Promise<string[]> => (await healthOf([team.entry], at(0))).wrong.filter((one) => one.what === "connection").map((one) => one.says); // prettier-ignore
  before(async () => {
    service = await fakeService(() => (down ? { status: 503, body: { message: "out to lunch" } } : { body: {} }));
    team = await connectedTeam({ name: "otels" });
    saveConnection("otels", "otel", { connectedAt: new Date(START).toISOString(), url: service.url });
  });
  after(() => service.close());

  test("is told of once it has lasted ten minutes, once, and again in a line when it works", async () => {
    await look(0);
    down = true;
    for (let min = 1; min <= 10; min++) await look(min);
    assert.match(connectionHealth("otels").otel?.problem ?? "", /503/);
    assert.deepEqual([[...sent], troublesOf("otels"), await named()], [[], [], []], "a blip is nobody's trouble");
    await look(11);
    assert.deepEqual(
      sent.map((one) => one.replace(/ since .*/, "")),
      ["here: OpenTelemetry hasn't worked for otels", "email: [Shop] OpenTelemetry isn't working", "slack: [Shop] OpenTelemetry isn't working"]
    );
    assert.match(sent[0] ?? "", /503.*a6g connect otel --team otels --test tries it/);
    assert.match((await named())[0] ?? "", /^its connection to OpenTelemetry doesn't work: .*503.* a6g connect otel --team otels --test tries it$/);
    sent.length = 0;
    for (let min = 12; min < 1500; min += 60) await look(min);
    assert.deepEqual([...sent], [], "once for each failure, however long it lasts");
    down = false;
    await look(1501);
    await look(1502);
    assert.deepEqual(
      sent.map((one) => one.replace(/ It hadn't since .*/, "")),
      ["here: OpenTelemetry works again for otels.", "email: [Shop] OpenTelemetry works again", "slack: [Shop] OpenTelemetry works again"]
    );
    assert.deepEqual([troublesOf("otels"), await named()], [[], []]);
    sent.length = 0;
  });

  test("a blip is told neither way, and one nobody could be told of is tried again, by what works", async () => {
    down = true;
    for (const min of [2000, 2005]) await look(min);
    down = false;
    await look(2006);
    assert.deepEqual([...sent], []);
    // Slack itself is what fails as well: it isn't what says so.
    down = true;
    saveConnection("otels", "slack", { connectedAt: "", channel: "C0123", people: ["U1"] });
    unreached = "no network";
    for (const min of [3000, 3010, 3011, 3012]) await look(min);
    assert.equal(sent.filter((one) => one.startsWith("here: ")).length, 2, "on this machine, each once");
    sent.length = 0;
    unreached = null;
    await look(3015);
    assert.deepEqual([...sent], [], "not each minute");
    await look(3020);
    assert.deepEqual(sent.sort(), ["email: [Shop] OpenTelemetry isn't working", "email: [Shop] Slack isn't working"]);
    removeConnection("otels", "slack");
    assert.equal(connectionHealth("otels").slack, undefined, "turned off, it's forgotten");
  });

  test("the job that runs each minute does the telling", async () => {
    down = true;
    const since = new Date(Date.now() - 11 * 60_000).toISOString();
    changeHealth("otels", "otel", () => ({ at: since, problem: "out to lunch", since }));
    const ran = await a6g(["connect", "run", "otels"]);
    const { told, problem, since: still } = connectionHealth("otels").otel ?? {};
    assert.deepEqual([told, still], [true, since], ran.out);
    assert.match(problem ?? "", /503/);
    down = false;
    await a6g(["connect", "run", "otels"]);
    assert.deepEqual(Object.keys(connectionHealth("otels").otel ?? {}), ["at"], "and that it works again");
  });

  test("one that's a repository's host is asked again by itself only while it fails", async () => {
    saveConnection("otels", "github", { connectedAt: "", app: "Iv23liTEST" });
    assert.ok(!("github" in (await team.look(at(4000)))), "a merge says how it does");
    recordHealth("otels", "github", "GitHub refused the sign-in", new Date(at(4000)).toISOString());
    assert.ok(!("github" in (await team.look(at(4004)))));
    assert.match((await team.look(at(4005)))["github"] ?? "", /no remote/);
    assert.equal(connectionHealth("otels").github?.since, new Date(at(4000)).toISOString());
    changeHealth("otels", "github", () => null);
  });
});

describe("the listener", () => {
  const TEAM = "ears";
  const held: { close(): unknown }[] = [];
  after(() => held.forEach((one) => one.close()));
  const takenBy = async (server: ReturnType<typeof createTcp> | ReturnType<typeof serverFor>): Promise<number> => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    held.push(server);
    return (server.address() as AddressInfo).port;
  };
  const listensAt = (port: number, team = TEAM): void =>
    saveConnection(team, "events", { connectedAt: new Date().toISOString(), from: ["a6g"], port: String(port) });
  before(async () => void (await connectedTeam({ name: TEAM })));

  test("knows itself from another program that answers there, in HTTP or not", async () => {
    const other = await fakeService(() => ({ body: { ok: true } }));
    held.push(other);
    const web = Number(new URL(other.url).port);
    const mute = await takenBy(createTcp((socket) => void socket.on("error", () => {}).end("220 mail\r\n")));
    const ours = await takenBy(serverFor(() => {}));
    assert.deepEqual([await listenerAt(web), await listenerAt(mute), await listenerAt(ours)], ["taken", "taken", "ours"]);
    for (const port of [web, mute]) {
      listensAt(port);
      await keepListening();
      const problem = await listenerProblem(TEAM);
      has(problem ?? "", `port ${port} on this machine is taken by another program`, `a6g connect events --team ${TEAM} --port <number>`);
      const said = await a6g(["connect", "events", "--team", TEAM, "--test"]);
      assert.equal(said.code, 1);
      has(said.out, `port ${port} on this machine is taken by another program`);
    }
    listensAt(ours);
    assert.equal(await listenerProblem(TEAM), null);
    const said = await a6g(["connect", "events", "--team", TEAM, "--test"]);
    assert.equal(said.code, 0, said.out);
  });

  test("goes to another port for every team here, their secrets as they were, and never to one that's taken", async () => {
    const other = await fakeService(() => ({}));
    held.push(other);
    const web = new URL(other.url).port;
    const free = await takenBy(serverFor(() => {}));
    listensAt(Number(web), "ears-too");
    listensAt(Number(web));
    const refused = await a6g(["connect", "events", "--team", TEAM, "--from", "github"]);
    assert.equal(refused.code, 1);
    has(refused.out, `port ${web} on this machine is taken by another program`, "Nothing was saved");
    const said = await a6g(["connect", "events", "--team", TEAM, "--port", String(free)]);
    assert.equal(said.code, 0, said.out);
    has(said.out, `at port ${free}`, "ears, ears-too", "their secrets stay as they are");
    for (const team of [TEAM, "ears-too"]) assert.deepEqual([connectionOf(team, "events")?.["port"], connectionOf(team, "events")?.["from"]], [String(free), ["a6g"]]); // prettier-ignore
    const again = await a6g(["connect", "events", "--team", TEAM, "--port", web]);
    assert.equal(again.code, 1);
    has(again.out, "is taken by another program too");
  });

  test("is started by the test itself where nothing is there, and ends once no team takes events", async () => {
    const spare = createTcp();
    const port = await takenBy(spare);
    await new Promise((done) => spare.close(done));
    listensAt(port);
    listensAt(port, "ears-too");
    has((await listenerProblem(TEAM)) ?? "", `nothing listens at port ${port}`);
    const said = await a6g(["connect", "events", "--team", TEAM, "--test"]);
    assert.equal(said.code, 0, said.out);
    assert.equal(await listenerAt(port), "ours");
    for (const team of [TEAM, "ears-too"]) await a6g(["disconnect", "events", "--team", team]);
    for (const until = Date.now() + 30_000; (await listenerAt(port)) !== "nothing";) {
      assert.ok(Date.now() < until, "it still listens");
      await new Promise((done) => setTimeout(done, 500));
    }
  });
});
