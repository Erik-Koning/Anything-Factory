// What this machine last read of a team's documents in Mongo, a file each in the team's run folder
// (~/.a6g/runs/<team>/kept/tasks/142.json). A whole read then asks the database for each document's version only, and
// for the documents that changed since (mongo.ts): a graph of a thousand tasks is megabytes, a hosted database can
// carry under a hundred kilobytes a second, and every a6g task command and every watchdog run read it whole. The
// database stays the only truth: a kept document is one the database gave, used only at the version the database just
// named, and every write goes to the database alone.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../util.ts";
import type { Doc, Task } from "./model.ts";

export interface Kept<T extends Doc> {
  read(id: string): T | null;
  write(doc: T): void;
  // Drops what's kept of documents the database no longer has.
  keepOnly(ids: Set<string>): void;
}

// Ids as the stores make them (142, r12, d3): nothing else names a file here.
const ID = /^[a-z]?(0|[1-9]\d*)$/;

// Keeping is best effort: a file that can't be read or written costs a read from the database, never an error.
export function keptIn<T extends Doc>(dir: string): Kept<T> {
  const file = (id: string) => join(dir, `${id}.json`);
  return {
    read(id) {
      if (!ID.test(id)) return null;
      try {
        const doc = JSON.parse(readFileSync(file(id), "utf8")) as T;
        return doc.id === id ? doc : null;
      } catch {
        return null;
      }
    },
    write(doc) {
      if (!ID.test(doc.id)) return;
      try {
        writeFileAtomic(file(doc.id), JSON.stringify(doc));
      } catch {}
    },
    keepOnly(ids) {
      try {
        for (const name of readdirSync(dir)) if (name.endsWith(".json") && !ids.has(name.slice(0, -5))) rmSync(join(dir, name), { force: true });
      } catch {}
    },
  };
}

// A team's tasks as kept in its run folder on this machine. A6G_KEPT=0 keeps none: every read is whole, as before 0.8.23.
export const keptTasks = (run: string): Kept<Task> | undefined => (process.env["A6G_KEPT"] === "0" ? undefined : keptIn<Task>(join(run, "kept", "tasks")));
