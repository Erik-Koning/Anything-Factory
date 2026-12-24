// A made-up place to deploy to, on this machine: an address per app, what's there, and everything asked of it. The
// scripts a test's repository "deploys" with (HOST_SH) only ask this for things, so nothing is ever really deployed.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeHost {
  url: string;
  // For what may reach it: held commands reach nothing on this machine but the ports release.json names.
  port: number;
  // What's up, by name, and the commits it was at before.
  apps: Map<string, { sha: string; was: string[]; token: string }>;
  asked: string[];
  // Commits that come up sick, and names whose removal fails.
  sick: Set<string>;
  stuck: Set<string>;
  // What the feed gives (collect), a line each.
  feed: string[];
  close: () => Promise<void>;
}
export async function fakeHost(): Promise<FakeHost> {
  const host: Omit<FakeHost, "url" | "port" | "close"> = { apps: new Map(), asked: [], sick: new Set(), stuck: new Set(), feed: [] };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://host");
    const [, kind = "", name = "", what = ""] = url.pathname.split("/");
    const say = (status: number, words: string): void => void response.writeHead(status).end(words);
    if (kind === "feed") return say(200, host.feed.splice(0).join("\n"));
    if (kind !== "apps") return say(404, "no");
    const app = host.apps.get(name);
    if (request.method === "GET") {
      if (!app) return say(404, "nothing here");
      if (what === "health") return host.sick.has(app.sha) ? say(500, "sick") : say(200, "ok");
      return say(200, what === "version" ? `{"commit":"${app.sha}"}` : "<h1>hello</h1>");
    }
    const sha = url.searchParams.get("sha") ?? "";
    host.asked.push(`${request.method} ${name} ${sha.slice(0, 9)}`.trim());
    if (request.method === "DELETE") {
      if (host.stuck.has(name)) return say(500, "it won't go");
      host.apps.delete(name);
      return say(200, "gone");
    }
    host.apps.set(name, { sha, was: app ? [...app.was, app.sha] : [], token: url.searchParams.get("token") ?? "" });
    return say(200, "there");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  // One a failed test never closed doesn't keep its process.
  server.unref();
  const { port } = server.address() as AddressInfo;
  return {
    ...host,
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
// scripts/host.sh up|down|to <commit>: what a repository's own deploy script looks like, against the made-up host.
export const hostScript = (host: Pick<FakeHost, "url">): string => `#!/bin/sh
set -e
at="${host.url}/apps/$A6G_PLACE"
case "$1" in
  up) curl -sf -X PUT "$at?sha=$A6G_SHA&token=$PREVIEW_TOKEN$DEPLOY_TOKEN" >/dev/null; echo "It's live: $at" ;;
  back) curl -sf -X PUT "$at?sha=$A6G_TO_SHA" >/dev/null; echo "back to $A6G_TO_SHA" ;;
  down) curl -sf -X DELETE "$at" >/dev/null || { echo "the host said no, with $PREVIEW_TOKEN"; exit 3; } ;;
  feed) curl -sf "${host.url}/feed" ;;
esac
`;
