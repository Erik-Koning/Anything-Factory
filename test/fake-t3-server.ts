// A stand-in for T3 Code's server, for the tests of stopping a team's threads (lib/t3.ts stopThreads): it issues a
// WebSocket ticket for the fake `t3 auth session issue`'s token (test/fake-t3/t3), takes the WebSocket its web client
// opens, and answers each orchestration command as T3 does (an Exit per request), recording them. `onStop` stands in
// for what T3 does with a stop (the tests mark the thread's runs interrupted in the fake database); a thread named in
// `refuse` is refused. Plain Node: a WebSocket server is a handshake and a few lines of framing.
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";

export interface FakeServer {
  origin: string;
  commands: Record<string, unknown>[];
  tickets: string[];
  close: () => Promise<void>;
}

const TOKEN = "fake-token";
const TICKET = "fake-ticket";

function frame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const head =
    payload.length < 126
      ? Buffer.from([0x81, payload.length])
      : payload.length < 65536
        ? Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255])
        : (() => {
            const b = Buffer.alloc(10);
            b[0] = 0x81;
            b[1] = 127;
            b.writeBigUInt64BE(BigInt(payload.length), 2);
            return b;
          })();
  return Buffer.concat([head, payload]);
}

// Client frames, unmasked, as far as `buffer` holds whole ones; the rest is left for the next chunk.
function frames(buffer: Buffer): { messages: { opcode: number; text: string }[]; rest: Buffer } {
  const messages: { opcode: number; text: string }[] = [];
  let at = 0;
  while (buffer.length - at >= 2) {
    const opcode = (buffer[at] ?? 0) & 15;
    let length = (buffer[at + 1] ?? 0) & 127;
    let offset = at + 2;
    if (length === 126) {
      if (buffer.length < offset + 2) break;
      length = buffer.readUInt16BE(offset);
      offset += 2;
    } else if (length === 127) {
      if (buffer.length < offset + 8) break;
      length = Number(buffer.readBigUInt64BE(offset));
      offset += 8;
    }
    const masked = ((buffer[at + 1] ?? 0) & 128) !== 0;
    const mask = masked ? buffer.subarray(offset, offset + 4) : null;
    if (masked) offset += 4;
    if (buffer.length < offset + length) break;
    const payload = Buffer.from(buffer.subarray(offset, offset + length));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
    messages.push({ opcode, text: payload.toString("utf8") });
    at = offset + length;
  }
  return { messages, rest: buffer.subarray(at) };
}

export async function fakeT3Server({
  onStop = () => {},
  refuse = [],
  ping = false,
}: { onStop?: (thread: string) => void; refuse?: string[]; ping?: boolean } = {}): Promise<FakeServer> {
  const commands: Record<string, unknown>[] = [];
  const tickets: string[] = [];
  const sockets = new Set<Duplex>();
  const server: Server = createServer((request, response) => {
    if (request.method === "POST" && request.url === "/api/auth/websocket-ticket/rpc") {
      const ok = request.headers.authorization === `Bearer ${TOKEN}`;
      response.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
      response.end(JSON.stringify(ok ? { ticket: TICKET, expiresAt: new Date(Date.now() + 60_000).toISOString() } : { error: "unauthorized" }));
      return;
    }
    response.writeHead(200);
    response.end();
  });
  server.on("upgrade", (request, socket) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const ticket = url.searchParams.get("wsTicket") ?? "";
    tickets.push(ticket);
    if (url.pathname !== "/ws" || url.searchParams.get("orchestrationProtocol") !== "2" || ticket !== TICKET) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    const accept = createHash("sha1")
      .update(`${String(request.headers["sec-websocket-key"])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    if (ping) socket.write(frame(JSON.stringify({ _tag: "Ping" })));
    let buffer: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      const { messages, rest } = frames(Buffer.concat([buffer, chunk]));
      buffer = rest;
      for (const { opcode, text } of messages) {
        if (opcode === 8) {
          socket.end();
          return;
        }
        if (opcode !== 1) continue;
        const message = JSON.parse(text) as { _tag: string; id?: string; tag?: string; payload?: Record<string, unknown> };
        if (message._tag !== "Request") continue;
        commands.push({ tag: message.tag, ...message.payload });
        const thread = String(message.payload?.threadId ?? "");
        if (refuse.includes(thread)) {
          socket.write(
            frame(JSON.stringify({ _tag: "Exit", requestId: message.id, exit: { _tag: "Failure", cause: { _tag: "Fail", error: "not interruptible" } } }))
          );
          continue;
        }
        onStop(thread);
        socket.write(frame(JSON.stringify({ _tag: "Exit", requestId: message.id, exit: { _tag: "Success", value: { sequence: commands.length } } })));
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    origin: `http://127.0.0.1:${port}`,
    commands,
    tickets,
    close: () =>
      new Promise<void>((done) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => done());
      }),
  };
}
