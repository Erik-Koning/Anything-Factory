// A member's conversation, in two places: Claude Code in the container writes it in the member's own folder; T3 Code
// (to go back to it) and the factory (to count what's used) read it in the subscription's, beside the planner's, the
// operator's own and every other project's. So the container has a say in one file there: its own conversation, in the
// folder of its own checkout. It's one file with two names, or a copy where the two are on different disks.
//
// What's in the member's folder is the container's to write, links too, and it may change under this process.
import {
  closeSync,
  constants,
  copyFileSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { reallyInside, within } from "../inside.ts";
import { encodePath } from "../usage.ts";
import { readJson, writeJson } from "../util.ts";
import type { BoxDirs } from "./box.ts";

const SESSION = /^[\w-]{1,80}$/;
const idOf = ({ dev, ino }: { dev: number; ino: number }): string => `${dev}:${ino}`;
const there = (path: string): string | null => {
  const is = lstatSync(path, { throwIfNoEntry: false });
  return is ? (is.isFile() ? idOf(is) : "not a file") : null;
};

// The same file under another name, which nothing may have yet. A link where one of the two was expected to be a file,
// put there at that moment, is found by what the new name leads to.
function named(root: string, from: string, to: string): string {
  const file = openSync(from, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const is = fstatSync(file);
    const real = realpathSync(from);
    if (!is.isFile() || !within(real, realpathSync(root)) || idOf(statSync(real)) !== idOf(is)) throw new Error(`${from} isn't a plain file of its own`);
    let linked = true;
    try {
      linkSync(from, to);
    } catch {
      linked = false;
    }
    if (linked && there(to) !== idOf(is)) {
      rmSync(to, { force: true });
      throw new Error(`${from} changed while it was shared`);
    }
    // By the file already opened, whatever has its name by now.
    if (!linked) copyFileSync(`/dev/fd/${file}`, to, constants.COPYFILE_EXCL);
    return there(to) ?? "";
  } finally {
    closeSync(file);
  }
}

export interface Conversations {
  // One gone back to that this container hasn't: from before the sandbox, or its folder was cleared.
  bring(session: string): void;
  // Puts them where T3 Code reads them. `last`: brought up to date, once the container writes no more.
  share(sessions: Iterable<string>, last?: boolean): void;
}
// `config`: the subscription's Claude Code folder. `path`: the member's checkout.
export function conversationsOf(dirs: Pick<BoxDirs, "dir" | "claude">, config: string, path: string): Conversations {
  const project = encodePath(path);
  const own = join(dirs.claude, "projects", project);
  const theirs = join(config, "projects", project);
  // The files there this container's conversations made, by what they were: it never writes over another.
  const record = join(dirs.dir, "conversations.json");
  const made = (): Record<string, string> => readJson<Record<string, string>>(record, {});
  const note = (to: string, id: string): void => writeJson(record, { ...made(), [to]: id });
  return {
    bring(session) {
      const [from, to] = [join(theirs, `${session}.jsonl`), join(own, `${session}.jsonl`)];
      if (!SESSION.test(session) || there(to) || !there(from)) return;
      if (!reallyInside(dirs.claude, own)) throw new Error(`${own} leads out of the member's folder`);
      mkdirSync(own, { recursive: true });
      named(theirs, from, to);
      note(from, there(from) ?? "");
    },
    share(sessions, last = false) {
      for (const session of sessions) {
        const [from, to] = [join(own, `${session}.jsonl`), join(theirs, `${session}.jsonl`)];
        const mine = SESSION.test(session) ? there(from) : null;
        if (!mine || mine === "not a file") continue;
        const now = there(to);
        if (now === mine) continue;
        mkdirSync(dirname(to), { recursive: true });
        if (now === null) note(to, named(dirs.claude, from, to));
        else if (last && made()[to] === now) {
          // Written anew in there, or a copy: the new one takes its place whole.
          const next = `${to}.${process.pid}`;
          rmSync(next, { force: true });
          const id = named(dirs.claude, from, next);
          renameSync(next, to);
          note(to, id);
        }
      }
    },
  };
}
