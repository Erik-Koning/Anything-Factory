// Where a command of the member's own code runs (the gate on its branch, a6g lock … -- <command>): in the member's
// container when the factory works for one, with the lock and the time limit held out here (exec.ts); else as it is.
import { join } from "node:path";
import { FACTORY_ROOT } from "../paths.ts";

// What such a command is told of the lock it runs under and the app it's for.
const TOLD = ["A6G_APP_LOCK", "PLAYWRIGHT_BASE_URL", "A6G_NAMESPACE"];
export function inBox(box: string, cwd: string, command: string[], env: Record<string, string | undefined> = {}): string[] {
  const told = TOLD.flatMap((name) => (env[name] ? [`${name}=${env[name]}`] : []));
  return [process.execPath, join(FACTORY_ROOT, "lib", "sandbox", "exec.ts"), box, cwd, "--", ...(told.length ? ["env", ...told] : []), ...command];
}
// The container this process works for is in A6G_BOX, and the member's folder there in A6G_BOX_CWD, with who asked in
// A6G_ASKING (asking.ts): the broker sets them on what it runs. UNBOXED takes them off what that sets going in turn.
export const UNBOXED = { A6G_BOX: undefined, A6G_BOX_CWD: undefined, A6G_ASKING: undefined };
export function boxed(command: string[], cwd: string | undefined, env: Record<string, string | undefined> = {}): string[] {
  const box = process.env.A6G_BOX;
  return box ? inBox(box, process.env.A6G_BOX_CWD ?? cwd ?? process.cwd(), command, { ...process.env, ...env }) : command;
}
