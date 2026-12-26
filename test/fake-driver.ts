// The mongodb driver as the commands load it, over fake-mongo.ts, for a test of what a command does on a team whose tasks
// are shared: NODE_OPTIONS="--import <this file>", with A6G_FAKE_MONGO naming the file the documents are kept in between
// one command and the next.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import type { MongoClientLike, MongoCollectionLike } from "../lib/tasks/mongo.ts";
import { fakeMongo } from "./fake-mongo.ts";

type Kept = Record<string, Record<string, Record<string, unknown>[]>>;
export class MongoClient implements MongoClientLike {
  #file: string;
  #client = fakeMongo();
  #used = new Set<string>();
  #connected = false;
  constructor(uri: string) {
    this.#file = decodeURIComponent(new URL(uri).pathname);
  }
  async connect(): Promise<this> {
    const kept = existsSync(this.#file) ? (JSON.parse(readFileSync(this.#file, "utf8")) as Kept) : {};
    for (const [db, collections] of Object.entries(kept))
      for (const [name, docs] of Object.entries(collections)) for (const doc of docs) await this.db(db).collection(name).insertOne(doc);
    this.#connected = true;
    return this;
  }
  db(db: string): { collection(name: string): MongoCollectionLike } {
    return {
      collection: (name) => {
        this.#used.add(`${db} ${name}`);
        return this.#client.db(db).collection(name);
      },
    };
  }
  async close(): Promise<void> {
    // One that never got in has nothing to keep.
    if (!this.#connected) return;
    const kept: Kept = {};
    for (const at of this.#used) {
      const [db = "", name = ""] = at.split(" ");
      (kept[db] ??= {})[name] = await this.#client.db(db).collection(name).find({}).toArray();
    }
    writeFileSync(this.#file, JSON.stringify(kept));
  }
}

registerHooks({
  resolve: (specifier, context, next) => (specifier === "mongodb" ? { url: import.meta.url, shortCircuit: true } : next(specifier, context)),
});
export const FAKE_DRIVER = `--import ${pathToFileURL(import.meta.filename).href}`;
