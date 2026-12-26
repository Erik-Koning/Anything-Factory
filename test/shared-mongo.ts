// One database for several processes, each a machine of its own: the in-memory one (test/fake-mongo.ts) behind a server
// in the test's process. A test can hold a machine's request as it arrives, to stop that machine in the middle of a write.
import { join } from "node:path";
import { createServer } from "node:http";
import { fakeMongo } from "./fake-mongo.ts";
import { ROOT } from "./helpers.ts";
import type { MongoClientLike } from "../lib/tasks/mongo.ts";

export interface Request {
  machine: string;
  db: string;
  collection: string;
  op: string;
  args: Record<string, unknown>[];
}
export interface SharedMongo {
  client: MongoClientLike;
  // What a machine's processes need to reach it.
  env(machine: string): NodeJS.ProcessEnv;
  seen: Request[];
  // Waited for before a request is answered; one that throws is the database's own refusal.
  gate: (request: Request) => Promise<void> | void;
  // Whether it answers at all, by machine.
  reaches: (machine: string) => boolean;
  close(): Promise<void>;
}

export async function sharedMongo(): Promise<SharedMongo> {
  const client = fakeMongo();
  const seen: Request[] = [];
  const shared = { gate: () => {}, reaches: () => true } as Pick<SharedMongo, "gate" | "reaches">;
  const server = createServer(async (incoming, response) => {
    let body = "";
    for await (const chunk of incoming) body += String(chunk);
    const machine = (incoming.url ?? "/").slice(1);
    if (!shared.reaches(machine)) return response.destroy();
    const request: Request = { machine, ...(JSON.parse(body) as Omit<Request, "machine">) };
    seen.push(request);
    const collection = client.db(request.db).collection(request.collection) as unknown as Record<string, (...args: unknown[]) => unknown>;
    try {
      await shared.gate(request);
      const said = collection[request.op]?.(...request.args);
      const result = request.op === "find" ? await (said as { toArray(): Promise<unknown> }).toArray() : await said;
      response.end(JSON.stringify({ result: result ?? null }));
    } catch (error) {
      response.end(JSON.stringify({ error: { message: (error as Error).message, code: (error as { code?: number }).code } }));
    }
  });
  // A machine stopped for a while finds its connection as it left it, as the driver would by connecting again.
  server.keepAliveTimeout = 0;
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  return Object.assign(shared, {
    client,
    seen,
    env: (machine: string) => ({
      A6G_TEST_MONGO: `http://127.0.0.1:${port}`,
      A6G_TEST_MACHINE: machine,
      NODE_OPTIONS: `--import=${join(ROOT, "test", "shared-mongo", "hook.mjs")}`,
    }),
    close: () => new Promise<void>((done) => (server.closeAllConnections(), server.close(() => done()))),
  });
}
