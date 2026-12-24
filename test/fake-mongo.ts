// An in-memory stand-in for the few driver calls the Mongo store makes (lib/tasks/mongo.ts), for the tests.
import type { MongoClientLike, MongoCollectionLike } from "../lib/tasks/mongo.ts";

// `reads`: each find() is noted there as "<collection> whole|versions|by ids: <how many came back>".
export function fakeMongo(reads?: string[]): MongoClientLike {
  const dbs = new Map<string, Map<string, Map<string, Record<string, unknown>>>>();
  const among = (v: unknown): unknown[] | null =>
    v && typeof v === "object" && Array.isArray((v as { $in?: unknown }).$in) ? (v as { $in: unknown[] }).$in : null;
  const BOUNDS: Record<string, (a: never, b: never) => boolean> = { $gte: (a, b) => a >= b, $lte: (a, b) => a <= b, $lt: (a, b) => a < b };
  const bounds = (v: unknown): [string, unknown][] | null =>
    v && typeof v === "object" && Object.keys(v).length && Object.keys(v).every((k) => Object.hasOwn(BOUNDS, k)) ? Object.entries(v) : null;
  const matches = (doc: Record<string, unknown>, filter: Record<string, unknown>) =>
    Object.entries(filter).every(([k, v]) => {
      const within = bounds(v);
      return within
        ? within.every(([op, bound]) => typeof doc[k] === typeof bound && BOUNDS[op]?.(doc[k] as never, bound as never))
        : (among(v)?.includes(doc[k]) ?? doc[k] === v);
    });
  return {
    db(name) {
      const db = dbs.get(name) ?? new Map();
      dbs.set(name, db);
      return {
        collection(cname): MongoCollectionLike {
          const docs = db.get(cname) ?? new Map<string, Record<string, unknown>>();
          db.set(cname, docs);
          const clone = (d: Record<string, unknown> | undefined) => (d ? structuredClone(d) : null);
          return {
            findOne: async (filter) => clone([...docs.values()].find((d) => matches(d, filter))),
            find: (filter, options) => ({
              toArray: async () => {
                const found = [...docs.values()].filter((d) => matches(d, filter)).map((d) => structuredClone(d));
                reads?.push(`${cname} ${options ? "versions" : among(filter["_id"]) ? "by ids" : "whole"}: ${found.length}`);
                const only = options ? ["_id", ...Object.keys(options.projection)] : null;
                return only ? found.map((d) => Object.fromEntries(Object.entries(d).filter(([k]) => only.includes(k)))) : found;
              },
            }),
            insertOne: async (doc) => {
              if (docs.has(String(doc._id))) throw Object.assign(new Error("duplicate"), { code: 11000 });
              docs.set(String(doc._id), structuredClone(doc));
            },
            replaceOne: async (filter, doc) => {
              const current = [...docs.values()].find((d) => matches(d, filter));
              if (!current) return { matchedCount: 0 };
              docs.set(String(current._id), structuredClone(doc));
              return { matchedCount: 1 };
            },
            findOneAndUpdate: async (filter, update) => {
              const id = String(filter._id);
              const doc = docs.get(id) ?? { _id: id, seq: 0 };
              const inc = (update.$inc ?? {}) as Record<string, number>;
              for (const [k, v] of Object.entries(inc)) doc[k] = Number(doc[k] ?? 0) + v;
              docs.set(id, doc);
              return structuredClone(doc);
            },
            updateOne: async (filter, update) => {
              const id = String(filter._id);
              if (docs.has(id) && !matches(docs.get(id) as Record<string, unknown>, filter)) throw Object.assign(new Error("duplicate"), { code: 11000 });
              const doc = docs.get(id) ?? { _id: id, seq: 0 };
              for (const [k, v] of Object.entries((update.$max ?? {}) as Record<string, number>)) doc[k] = Math.max(Number(doc[k] ?? 0), v);
              Object.assign(doc, structuredClone((update.$set ?? {}) as Record<string, unknown>));
              docs.set(id, doc);
            },
            deleteOne: async (filter) => {
              const current = [...docs.values()].find((d) => matches(d, filter));
              if (current) docs.delete(String(current._id));
              return { deletedCount: current ? 1 : 0 };
            },
            deleteMany: async (filter) => {
              const found = [...docs.values()].filter((d) => matches(d, filter));
              for (const d of found) docs.delete(String(d._id));
              return { deletedCount: found.length };
            },
            createIndex: async () => "ok",
          };
        },
      };
    },
    close: async () => {},
  };
}
