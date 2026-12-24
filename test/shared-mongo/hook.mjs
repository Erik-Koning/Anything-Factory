// Loaded ahead of the factory in the tests' own processes (NODE_OPTIONS): `mongodb` is the client beside this, which
// talks to the test's in-memory database (test/shared-mongo.ts) and never to a real one.
import { registerHooks } from "node:module";
const client = new URL("./client.mjs", import.meta.url).href;
registerHooks({ resolve: (name, context, next) => (name === "mongodb" ? { url: client, shortCircuit: true } : next(name, context)) });
