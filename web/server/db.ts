// One MongoClient for the app, kept across hot reloads and warm serverless invocations. It holds both databases: the
// task graphs (A6G_DATABASE) and the accounts (AUTH_DATABASE).
import { type Db, MongoClient } from "mongodb";
import { config } from "./config.ts";

const cache = globalThis as typeof globalThis & { a6gWebMongo?: MongoClient; a6gWebAuth?: unknown };

// A connection idle for a minute is closed rather than kept: the site is quiet for minutes at a time, and a network
// between the container and the database can drop an idle connection without a word, so the next query on it would
// hang. And no call waits on a connection more than 20 seconds: a page fails with its error (logged, and an error page)
// before the CDN's 30 seconds give the browser a bare 504.
export function mongo(): MongoClient {
  cache.a6gWebMongo ??= new MongoClient(config().mongoUri, {
    appName: "a6g-web",
    maxPoolSize: 10,
    serverSelectionTimeoutMS: 8000,
    maxIdleTimeMS: 60_000,
    socketTimeoutMS: 20_000,
  });
  return cache.a6gWebMongo;
}

export const authDb = (): Db => mongo().db(config().authDatabase);
export const graphDb = (): Db => mongo().db(config().a6gDatabase);

// Whether the database refused this user what it asked (web/README.md, Atlas, lists what the app's own needs): MongoDB's
// code for it, or Atlas's own on its shared clusters.
export const notGranted = (error: unknown): boolean => {
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 13 || (code === 8000 && /not (?:allowed|authorized)/i.test(String(message)));
};

// What's still being written when the client is closed, waited for first (trail.ts).
export const underWay: (() => Promise<void>)[] = [];

// For scripts and tests: closes the client so the process can end. The sign-in library was made over it (auth.ts), so
// the next use makes both again.
export async function closeMongo(): Promise<void> {
  for (const done of underWay) await done();
  const client = cache.a6gWebMongo;
  delete cache.a6gWebMongo;
  delete cache.a6gWebAuth;
  await client?.close();
}
