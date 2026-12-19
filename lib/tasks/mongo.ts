// The task graph in MongoDB, for a team that runs on several machines (team.json tasks.store "mongo"). Each machine
// connects with `a6g connect mongo`, which keeps the connection string in the Keychain; agents never see it. One
// document per task, request, stakeholder, cycle, control and decision, keyed "<team>:<id>", with a counter per collection. The driver
// (the optional mongodb package) loads only here, and only the few calls below are used, so tests run on a fake.
import type { Team } from "../config.ts";
import type { Kept } from "./kept.ts";
import type { Doc, Task } from "./model.ts";
import type { SealedSecret, SealedStore } from "./sealed.ts";
import type { Collection, Store } from "./store.ts";
import type { UsageDay } from "./spend.ts";
import type { TeamDoc } from "./teams.ts";

// The connection string comes from the caller: the factory's commands read it from the Keychain (mongoUri.ts), the web
// app from its environment, so this module needs neither.
export const MONGO_URI = /^mongodb(\+srv)?:\/\/\S+$/;
// Where the connection string goes, without its password, for messages.
// Everything up to the last @ before the host is the user and password, however malformed.
export const shownUri = (uri: string): string => {
  const [scheme, rest = ""] = uri.split("://", 2);
  const host = rest.slice(rest.lastIndexOf("@") + 1).replace(/[?#].*$/, "");
  return `${scheme}://${rest.includes("@") ? "…@" : ""}${host}`;
};

// The parts of the driver the store uses.
export interface MongoCollectionLike {
  findOne(filter: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  find(filter: Record<string, unknown>, options?: { projection: Record<string, number> }): { toArray(): Promise<Record<string, unknown>[]> };
  insertOne(doc: Record<string, unknown>): Promise<unknown>;
  replaceOne(filter: Record<string, unknown>, doc: Record<string, unknown>): Promise<{ matchedCount: number }>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: { upsert: boolean; returnDocument: "after" }
  ): Promise<Record<string, unknown> | null>;
  updateOne(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert: boolean }): Promise<unknown>;
  deleteOne(filter: Record<string, unknown>): Promise<{ deletedCount: number }>;
  createIndex(keys: Record<string, number>, options?: { expireAfterSeconds: number }): Promise<unknown>;
}
export interface MongoClientLike {
  db(name: string): { collection(name: string): MongoCollectionLike };
  close(): Promise<void>;
}

const PREFIX = { tasks: "", requests: "r", stakeholders: "s", cycles: "c", controls: "k", decisions: "d" } as const;
const duplicate = (error: unknown): boolean => (error as { code?: number })?.code === 11000;

// A whole read brings this many changed documents by their ids, a round trip for each hundred; with more changed than
// that (the first read on a machine, mostly), it reads them all at once.
const CHANGED_MOST = 300;
const BY_IDS = 100;

// `kept`: what this machine last read of the collection (kept.ts), which a whole read then brings up to date. Only
// documents as the database gave them are kept, never one as this machine wrote it: a write is read back with the
// next whole read, so what's kept is always what a read of the database would give, to the null.
function collection<T extends Doc>(db: ReturnType<MongoClientLike["db"]>, team: string, name: keyof typeof PREFIX, kept?: Kept<T>): Collection<T> {
  const docs = db.collection(name);
  const counters = db.collection("counters");
  const prefix = PREFIX[name];
  const key = (id: string) => `${team}:${id}`;
  const counter = `${team}:${name}`;
  const named = new RegExp(`^${prefix}(0|[1-9]\\d*)$`);
  const out = (row: Record<string, unknown> | null): T | null => {
    if (!row) return null;
    const { _id: _ignored, ...doc } = row;
    return doc as unknown as T;
  };
  const next = async (): Promise<number> => {
    const row = await counters.findOneAndUpdate({ _id: counter }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" });
    return Number(row?.seq ?? 1);
  };
  return {
    async all() {
      const ordered = (list: T[]): T[] => list.sort((a, b) => Number(named.exec(a.id)?.[1] ?? 0) - Number(named.exec(b.id)?.[1] ?? 0));
      const whole = async (): Promise<T[]> => (await docs.find({ team }).toArray()).flatMap((row) => out(row) ?? []);
      if (!kept) return ordered(await whole());
      // Each document's version and when it last changed, a few dozen bytes each, then only the documents this machine
      // doesn't hold as they are now. One changed after it was listed comes at its newer version or its listed one, as
      // any read that isn't a snapshot would give it.
      const listed = await docs.find({ team }, { projection: { id: 1, version: 1, updatedAt: 1 } }).toArray();
      const have: T[] = [];
      const changed: string[] = [];
      for (const row of listed) {
        const id = String(row["id"]);
        const doc = kept.read(id);
        if (doc && doc.version === row["version"] && (doc as { updatedAt?: unknown }).updatedAt === row["updatedAt"]) have.push(doc);
        else changed.push(id);
      }
      if (changed.length > CHANGED_MOST) {
        const all = await whole();
        for (const doc of all) kept.write(doc);
        kept.keepOnly(new Set(all.map((doc) => doc.id)));
        return ordered(all);
      }
      const fresh: T[] = [];
      for (let from = 0; from < changed.length; from += BY_IDS)
        fresh.push(...(await docs.find({ _id: { $in: changed.slice(from, from + BY_IDS).map(key) } }).toArray()).flatMap((row) => out(row) ?? []));
      for (const doc of fresh) kept.write(doc);
      kept.keepOnly(new Set(listed.map((row) => String(row["id"]))));
      return ordered([...have, ...fresh]);
    },
    async get(id) {
      const doc = named.test(id) ? out(await docs.findOne({ _id: key(id) })) : null;
      if (doc) kept?.write(doc);
      return doc;
    },
    async create(fields) {
      // A number an imported ticket already took (createAs) is skipped.
      for (let attempt = 0; attempt < 50; attempt++) {
        let id: string;
        try {
          id = `${prefix}${await next()}`;
        } catch (error) {
          // Two first upserts of the counter at once: one of them loses, and tries again.
          if (duplicate(error)) continue;
          throw error;
        }
        const doc = { ...fields, team, id, version: 1 } as unknown as T;
        try {
          await docs.insertOne({ _id: key(id), ...(doc as unknown as Record<string, unknown>) });
          return doc;
        } catch (error) {
          if (!duplicate(error)) throw error;
        }
      }
      throw new Error(`couldn't find a free ${name} id in Mongo`);
    },
    async createAs(id, fields) {
      const match = named.exec(id);
      if (!match) return null;
      const doc = { ...fields, team, id, version: 1 } as unknown as T;
      try {
        await docs.insertOne({ _id: key(id), ...(doc as unknown as Record<string, unknown>) });
      } catch (error) {
        if (duplicate(error)) return null;
        throw error;
      }
      await counters.updateOne({ _id: counter }, { $max: { seq: Number(match[1]) } }, { upsert: true });
      return doc;
    },
    async replace(doc) {
      const written = { ...doc, version: doc.version + 1 };
      const result = await docs.replaceOne(
        { _id: key(doc.id), version: doc.version },
        { _id: key(doc.id), ...(written as unknown as Record<string, unknown>) }
      );
      return result.matchedCount === 1 ? written : null;
    },
  };
}

// The secrets the operator set on the web app, sealed to the team's lead (sealed.ts): one document each in "sealed",
// under the control that asked for it, until the lead stores it and deletes it, or MongoDB drops it at its expiry (an
// index on expiresAt; the lead deletes one it finds expired too, for a database whose user can't make indexes).
function sealedOver(db: ReturnType<MongoClientLike["db"]>, team: string): SealedStore {
  const docs = db.collection("sealed");
  void docs.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch(() => {});
  const key = (control: string) => `${team}:${control}`;
  const out = (row: Record<string, unknown> | null): SealedSecret | null => {
    if (!row) return null;
    const { _id: _ignored, expiresAt: _expires, ...doc } = row;
    return doc as unknown as SealedSecret;
  };
  return {
    put: async (secret) => {
      await docs.insertOne({ _id: key(secret.control), ...secret, team, expiresAt: new Date(secret.expires) });
    },
    get: async (control) => out(await docs.findOne({ _id: key(control) })),
    remove: async (control) => (await docs.deleteOne({ _id: key(control) })).deletedCount === 1,
    all: async () => (await docs.find({ team }).toArray()).flatMap((row) => out(row) ?? []),
  };
}

// The store over a connected client (tests pass a fake one). `kept`: the team's tasks as this machine last read them
// (kept.ts), so a whole read of them brings only what changed; without it every read is whole (the web app keeps its
// own, web/server/task-cache.ts).
export function storeOver(client: MongoClientLike, team: Pick<Team, "name" | "tasks">, kept?: Kept<Task>): Store {
  const db = client.db(team.tasks.database);
  for (const name of Object.keys(PREFIX))
    void db
      .collection(name)
      .createIndex({ team: 1, status: 1 })
      .catch(() => {});
  return {
    kind: "mongo",
    tasks: collection(db, team.name, "tasks", kept),
    requests: collection(db, team.name, "requests"),
    stakeholders: collection(db, team.name, "stakeholders"),
    cycles: collection(db, team.name, "cycles"),
    controls: collection(db, team.name, "controls"),
    decisions: collection(db, team.name, "decisions"),
    sealed: sealedOver(db, team.name),
    // One document per team, day and machine in "usage", replaced whole: publishing again never counts twice.
    usage: {
      publish: async (days) => {
        for (const day of days) await db.collection("usage").updateOne({ _id: `${team.name}:${day.day}:${day.machine}` }, { $set: day }, { upsert: true });
      },
      since: async (from) =>
        (
          await db
            .collection("usage")
            .find({ team: team.name, day: { $gte: from } })
            .toArray()
        )
          .map(({ _id: _ignored, ...doc }) => doc as unknown as UsageDay)
          .filter((day) => day.day >= from)
          .sort((a, b) => a.day.localeCompare(b.day) || a.machine.localeCompare(b.machine)),
    },
    // One document per team in "teams", by its name: the settings the lead publishes and the state it reports.
    publish: async (settings) => {
      await db.collection("teams").updateOne({ _id: team.name }, { $set: settings }, { upsert: true });
    },
    report: async (state) => {
      await db.collection("teams").updateOne({ _id: team.name }, { $set: { status: state } }, { upsert: true });
    },
    team: async () => {
      const row = await db.collection("teams").findOne({ _id: team.name });
      if (!row) return null;
      const { _id, ...doc } = row;
      return { status: null, ...doc } as unknown as TeamDoc;
    },
    close: () => client.close(),
  };
}

// The driver, from the factory's own node_modules. A variable name keeps tsc from needing its types.
export async function driver(): Promise<{
  MongoClient: new (uri: string, options?: Record<string, unknown>) => MongoClientLike & { connect(): Promise<unknown> };
}> {
  const name = "mongodb";
  try {
    return (await import(name)) as never;
  } catch {
    throw new Error("the mongodb package isn't installed with this factory version; run npm install in the factory's checkout and a6g self-install again");
  }
}

export async function mongoStore(team: Pick<Team, "name" | "tasks">, uri: string | null, kept?: Kept<Task>): Promise<Store> {
  if (!uri) throw new Error("this team's tasks are in Mongo, and this machine isn't connected: run a6g connect mongo");
  const { MongoClient } = await driver();
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000, appName: "a6g" });
  await client.connect();
  return storeOver(client, team, kept);
}
