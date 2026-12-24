// The listener for signed events (intake.ts): POST /in/<team>/<source>, on 127.0.0.1 only. The operator's own tunnel or
// proxy gives it an address outside, and nothing else is reached through it. The connections' job starts it when a team
// takes events and it isn't up; it ends by itself once none does, or once the factory it runs from isn't the one in use.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { A6G_HOME, entryOf, FACTORY_ROOT, PACKAGE } from "../paths.ts";
import { hash, teamEnv } from "../util.ts";
import { connectedTeams, connectionOf, settingOf } from "./connections.ts";
import { keep, MAX_BODY, receive } from "./intake.ts";
import { kickConnections } from "./run.ts";

export const DEFAULT_PORT = 4750;
const DIR = join(A6G_HOME, "connections");
const OUT = join(DIR, "listen.out");
// What /health says, so whatever else answers at the port isn't taken for this: whose it is too, where two people of one
// machine each have a factory.
const SERVICE = "a6g-events";
const OWN = hash(A6G_HOME);

// The teams that take events here, and the one port they share.
export function taking(): { teams: string[]; port: number } {
  const teams = connectedTeams().filter((team) => connectionOf(team, "events"));
  const port = Number(settingOf(teams[0] ? connectionOf(teams[0], "events") : null, "port") ?? DEFAULT_PORT);
  return { teams, port };
}

function bodyOf(request: IncomingMessage): Promise<Buffer | null> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        request.pause();
        done(null);
      } else chunks.push(chunk);
    });
    request.on("end", () => done(Buffer.concat(chunks)));
    request.on("error", fail);
  });
}

export function serverFor(after: (team: string) => void = kickConnections): Server {
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (request, response) => {
    const say = (status: number, body: Record<string, unknown>): void => {
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...(status === 413 ? { Connection: "close" } : {}) });
      response.end(JSON.stringify(body));
    };
    // As it came: what isn't an address (GET //) is nothing here, and no reason to stop.
    const [pathname = ""] = (request.url ?? "").split("?");
    if (request.method === "GET" && pathname === "/health") return say(200, { service: SERVICE, home: OWN, factory: PACKAGE.version });
    const [, team = "", source = ""] = /^\/in\/([a-z][a-z0-9-]*)\/([a-z0-9]+)$/.exec(pathname) ?? [];
    if (!team) return say(404, { error: "nothing here takes that" });
    if (request.method !== "POST") return say(405, { error: "events are sent with POST" });
    void (async () => {
      const body = await bodyOf(request);
      if (!body) return say(413, { error: "it's too big" });
      const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, Array.isArray(value) ? value[0] : value]));
      const got = receive(team, source, headers, body);
      if ("why" in got) return say(got.status, { error: got.why });
      keep(team, got.taken);
      after(team);
      // Slack shows nothing for an empty 200; Teams shows the reply in the thread.
      if (source === "teams")
        return say(200, { type: "message", text: "Got it. If it answers something the team asked, it's passed on within a minute." });
      if (source === "slack") {
        response.writeHead(200);
        return response.end();
      }
      say(got.status, { taken: true });
    })().catch((error: Error) => {
      // What went wrong is this machine's to know (listen.out), not the sender's.
      console.error(error.message);
      if (response.headersSent) response.destroy();
      else say(500, { error: "it failed here" });
    });
  });
  server.maxConnections = 50;
  return server;
}

// a6g connect listen: until no team takes events, or this isn't the factory in use.
export async function listen(): Promise<number> {
  const { teams, port } = taking();
  if (!teams.length) return 0;
  const server = serverFor();
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", done);
  });
  const current = (): boolean => {
    const link = join(A6G_HOME, "current");
    return !existsSync(link) || !FACTORY_ROOT.startsWith(join(A6G_HOME, "versions")) || realpathSync(link) === realpathSync(FACTORY_ROOT);
  };
  await new Promise<void>((done) => {
    const look = setInterval(() => {
      try {
        const now = taking();
        if (now.teams.length && now.port === port && current()) return;
      } catch {
        // Its own factory taken away under it: it ends, and the one in use starts another.
      }
      clearInterval(look);
      server.close(() => done());
      server.closeAllConnections();
    }, 15_000);
  });
  return 0;
}

// What's at the port: this factory's listener, something else, or nothing.
export async function listenerAt(port: number): Promise<"ours" | "taken" | "nothing"> {
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000), redirect: "manual" });
    const said = (await answer.json().catch(() => null)) as { service?: unknown; home?: unknown } | null;
    return said?.service === SERVICE && said.home === OWN ? "ours" : "taken";
  } catch {
    // No answer in HTTP: something may hold it all the same.
    return new Promise((done) => {
      const socket = connect({ port, host: "127.0.0.1" });
      const end = (what: "taken" | "nothing"): void => {
        socket.destroy();
        done(what);
      };
      socket.setTimeout(2_000, () => end("taken"));
      socket.once("connect", () => end("taken"));
      socket.once("error", () => end("nothing"));
    });
  }
}
// The tests have no listener of their own at the port.
const unheard = (): boolean => process.env.A6G_NO_LISTEN === "1";
export const portTaken = async (port: number): Promise<boolean> => !unheard() && (await listenerAt(port)) === "taken";

// Why no signed event reaches the team, or null.
export async function listenerProblem(team: string): Promise<string | null> {
  if (unheard()) return null;
  const { port } = taking();
  const at = await listenerAt(port);
  if (at === "ours") return null;
  if (at === "taken")
    return `port ${port} on this machine is taken by another program, so no signed event gets in: stop that one, or take another port with a6g connect events --team ${team} --port <number>, and point your tunnel or proxy at it`;
  let last = "";
  try {
    last = readFileSync(OUT, "utf8").trim().split("\n").at(-1) ?? "";
  } catch {
    // It hasn't been started yet.
  }
  return `nothing listens at port ${port} on this machine, so no signed event gets in${last ? `; it last said: ${last.slice(0, 200)}` : ""}`;
}

// Started when a team takes events and nothing is at the port, and given a moment to answer. Two started at once: the
// second finds the port taken and ends.
const START_MS = 5_000;
export async function keepListening(): Promise<void> {
  const { teams, port } = taking();
  if (!teams.length || unheard()) return;
  try {
    if ((await listenerAt(port)) !== "nothing") return;
    const log = openSync(OUT, "w");
    const child = spawn(process.execPath, [entryOf(FACTORY_ROOT), "connect", "listen"], {
      cwd: A6G_HOME,
      detached: true,
      stdio: ["ignore", log, log],
      env: teamEnv({ A6G_TEAM: undefined, A6G_ROLE: undefined, A6G_HOME_DIR: undefined, A6G_RUN: undefined }),
    });
    child.unref();
    closeSync(log);
    for (const until = Date.now() + START_MS; Date.now() < until && child.exitCode === null;) {
      await new Promise((done) => setTimeout(done, 200));
      if ((await listenerAt(port)) !== "nothing") return;
    }
  } catch {
    // The next minute tries again.
  }
}
