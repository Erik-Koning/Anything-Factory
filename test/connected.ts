// A team with a repository and a file store of its own in the tests' A6G_HOME, for its connections to other tools
// (lib/connect/), and a stand-in for the service at the other end: a server on this machine that keeps what it was sent.
import { baseTeam, makeRepo } from "./helpers.ts";
import { mkdirSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import type { RawTeam } from "../lib/config.ts";
import { connectionsOf } from "../lib/connect/connections.ts";
import { runOf, runTeam } from "../lib/connect/run.ts";
import { defaultRunDir, registryFile, type RegistryEntry } from "../lib/paths.ts";
import { openStore, type Store } from "../lib/tasks/store.ts";
import { writeJson } from "../lib/util.ts";

export interface Connected {
  team: string;
  home: string;
  entry: RegistryEntry;
  store: Store;
  // One look at the team's connections, as the job makes it: what went wrong with each, or null.
  look(now?: number): Promise<Record<string, string | null>>;
}

export async function connectedTeam(raw: RawTeam = {}, files: Record<string, unknown> = {}): Promise<Connected> {
  const team = baseTeam({ board: "tasks", ...raw });
  const home = makeRepo(team, files);
  const name = team.name ?? "fixture";
  const entry = {
    name,
    title: team.title ?? name,
    home,
    run: defaultRunDir(name),
    project: "proj-1",
    version: "dev",
    plannerInstance: `a6g-${name}-planner`,
    model: "m",
    health: [],
    needsDocker: false,
    worktreesDir: "",
    watchdog: { stuckAfterMin: 20 },
    tasks: { store: "files", database: "a6g", lead: null },
    branch: team.branch,
    startPrompt: "",
    registeredAt: new Date().toISOString(),
  } as unknown as RegistryEntry;
  mkdirSync(entry.run, { recursive: true });
  writeJson(registryFile(name), entry);
  const store = await openStore({ name, tasks: entry.tasks as NonNullable<RegistryEntry["tasks"]> }, entry.run);
  return { team: name, home, entry, store, look: (now = Date.now()) => runTeam(runOf(entry, store, connectionsOf(name), now)) };
}

export interface Call {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}
export interface Service {
  url: string;
  calls: Call[];
  close(): Promise<void>;
}
export type Reply = { status?: number; body?: unknown; headers?: Record<string, string>; drop?: true };

export async function fakeService(answer: (call: Call) => Reply | Promise<Reply>): Promise<Service> {
  const calls: Call[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const call: Call = { method: request.method ?? "", path: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks).toString("utf8") };
      calls.push(call);
      void Promise.resolve(answer(call)).then(
        ({ status = 200, body, headers = {}, drop }) => {
          // The line goes dead: the service did what it was asked, and nothing comes back.
          if (drop) return void request.socket.destroy();
          response.writeHead(status, { "Content-Type": "application/json", Connection: "close", ...headers });
          response.end(body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body));
        },
        (error: Error) => {
          response.writeHead(599);
          response.end(error.stack);
        }
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
