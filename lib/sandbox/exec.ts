#!/usr/bin/env node
// Runs a command in a container and stands for it here (boxed.ts): exec.ts <container> <folder> -- <command>.
// docker exec doesn't pass a signal on, so the container's end watches its standard input, which closes with this.
import { spawn } from "node:child_process";
import { INSIDE, NODE } from "./box.ts";

const [box = "", cwd = "", , ...command] = process.argv.slice(2);
const child = spawn("docker", ["exec", "--interactive", box, NODE, INSIDE, "run", cwd, "--", ...command], { stdio: ["pipe", "inherit", "inherit"] });
child.stdin.on("error", () => {});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.stdin.end());
child.on("error", (error) => {
  console.error(`a6g: ${error.message}`);
  process.exit(127);
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
