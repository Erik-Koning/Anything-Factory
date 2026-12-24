// What the factory reads here by a path a member had a hand in: a file of its checkout, a conversation its container
// wrote. A link there can lead to any file of the operator's, and a pipe would keep a reader waiting for ever. So the
// file is opened first, and counts only when it's a plain one that really is in the folder it was looked for in.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, relative, sep } from "node:path";

const MOST = 64 * 1024 * 1024;
export const within = (path: string, dir: string): boolean => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

export function bytesInside(root: string, path: string, most = MOST): Buffer {
  const outside = (): Error => new Error(`${relative(root, path)} is a link out of its folder, or isn't a plain file`);
  const file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const is = fstatSync(file);
    const real = realpathSync(path);
    const at = statSync(real);
    // The one opened, not one put in its place meanwhile.
    if (!is.isFile() || !within(real, realpathSync(root)) || at.ino !== is.ino || at.dev !== is.dev) throw outside();
    if (is.size > most) throw new Error(`${relative(root, path)} is over ${Math.round(most / 1024 / 1024)} MB`);
    return readFileSync(file);
  } finally {
    closeSync(file);
  }
}

// The text of a file in a team's checkout or a worktree of it. For a command run for a member in a container
// (A6G_BOX, lib/sandbox/broker.ts) only what's really there; for anyone else, whatever their own links lead to.
export const textIn = (root: string, path: string): string =>
  process.env.A6G_BOX ? bytesInside(root, path).toString("utf8") : readFileSync(path, "utf8");

// Whether `path` really is in `tree`, whatever links it goes through, as far as it exists. A link to nothing counts as
// leading out: what's made there is made where it leads.
export function reallyInside(tree: string, path: string): boolean {
  for (let at = path; within(at, tree); at = dirname(at)) {
    try {
      lstatSync(at);
    } catch {
      continue;
    }
    try {
      return within(realpathSync(at), realpathSync(tree));
    } catch {
      return false;
    }
  }
  return false;
}
