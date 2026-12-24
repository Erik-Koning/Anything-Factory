// The system this machine runs, behind one interface (types.ts): schedules, secrets, notifications, starting Docker,
// opening a page, and where node and T3 Code's service are. A6G_PLATFORM names the other one, for the tests.
//
// Restarting T3 Code isn't here: its own command does that on both (t3 service restart).
import { darwin } from "./darwin.ts";
import { linux } from "./linux.ts";
import type { Platform } from "./types.ts";

export type { Command, DockerApp, Job, Platform } from "./types.ts";

export const platform: Platform = (process.env.A6G_PLATFORM ?? process.platform) === "darwin" ? darwin : linux;
export const onLinux = platform === linux;
