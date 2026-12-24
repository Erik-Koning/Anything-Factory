// The one way out for a team's own step that lists hosts (.a6g/handoffs.json steps.<step>.network): a proxy on this
// machine, for that run alone, which opens a connection to a listed host over HTTPS and to nothing else. The step's
// sandbox lets it reach this port and no other (lib/platform/), so a program that isn't told of the proxy, or doesn't
// heed it, has no network. The hosts are judged as a container's are (lib/sandbox/egress.ts): by name, by where the
// name leads, and by the name the connection itself asks for.
//
// It can't tell what is said to a host that's listed.
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { hostListed, join, NotAllowed, openHost, type Ways } from "./sandbox/egress.ts";

export interface StepProxy {
  port: number;
  env: Record<string, string>;
  // What it refused, a line each, for the step's own output: a program often says no more than "failed".
  refused: string[];
  close(): void;
}
const REFUSED_MOST = 20;

export async function stepProxy(hosts: string[], ways: Ways = {}): Promise<StepProxy> {
  const refused: string[] = [];
  const open = new Set<Socket>();
  let over = false;
  const refuse = (why: string): string => {
    if (refused.length < REFUSED_MOST && !refused.includes(why)) refused.push(why);
    return why;
  };
  // Only a tunnel is made: over plain HTTP nothing shows that the host asked for is the one that answers.
  const server: Server = createServer((_, response) => {
    response.writeHead(403, { "Content-Type": "text/plain", Connection: "close" });
    response.end(`${refuse("only HTTPS is open to a step, not plain HTTP")}\n`);
  });
  server.on("connection", (socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  });
  server.on("connect", (request, socket: Socket, head: Buffer) => {
    const [, host = "", port = ""] = /^\[?([^\]]+?)\]?:(\d+)$/.exec(request.url ?? "") ?? [];
    const answer = (status: string, why: string): void => void socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n${refuse(why)}\n`);
    socket.on("error", () => socket.destroy());
    if (port !== "443") return answer("403 Forbidden", `${request.url ?? "nothing"}: only port 443 is open to a step`);
    if (!hostListed(host, hosts)) return answer("403 Forbidden", `${host} isn't one of the hosts this step lists (its "network" in .a6g/handoffs.json)`);
    openHost(host, 443, hosts, ways).then(
      (upstream) => {
        // The run ended while the host was being reached.
        if (over) return void upstream.destroy();
        open.add(upstream);
        upstream.on("close", () => open.delete(upstream));
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) socket.unshift(head);
        join(socket, upstream, host);
      },
      (error: Error) => answer(error instanceof NotAllowed ? "403 Forbidden" : "502 Bad Gateway", `${host}: ${error.message}`)
    );
  });
  await new Promise<void>((done, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", done);
  });
  const { port } = server.address() as AddressInfo;
  const at = `http://127.0.0.1:${port}`;
  return {
    port,
    env: {
      ...Object.fromEntries(["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].map((name) => [name, at])),
      // Node's own fetch reads the proxy only when told to.
      NODE_USE_ENV_PROXY: "1",
    },
    refused,
    close: () => {
      over = true;
      server.close();
      for (const socket of open) socket.destroy();
    },
  };
}
