// For the tests that need a real Docker engine: finds one that's already running and a folder it can see, before
// test/helpers.ts puts its stand-ins in place. They start no engine, and make and remove only what carries their own
// label or is made by the containers under test. Imported first.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const real = { ...process.env, HOME: userInfo().homedir };
const run = (args: string[]) => spawnSync("docker", args, { encoding: "utf8", env: real, timeout: 60_000 });
export const BASE = "node:24-bookworm-slim";

// The engine's address, or why the tests that need one don't run.
export const engine: { host: string; docker: string; place: string } | { skip: string } = (() => {
  if (process.env.A6G_SKIP_DOCKER_TESTS === "1") return { skip: "A6G_SKIP_DOCKER_TESTS" };
  const docker = spawnSync("sh", ["-c", "command -v docker"], { encoding: "utf8" }).stdout.trim();
  if (!docker) return { skip: "no docker command here" };
  if (run(["info"]).status !== 0) return { skip: "no Docker engine is running" };
  const host = process.env.DOCKER_HOST ?? run(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]).stdout.trim();
  // Never fetched here: the engine's disk is shared with whatever else runs on this machine.
  if (run(["image", "inspect", BASE]).status !== 0) return { skip: `${BASE} isn't here (docker pull ${BASE} fetches it, about 250 MB)` };
  // The system's temporary folder, or one in this checkout: an engine in a virtual machine often sees only the home folder.
  for (const parent of [tmpdir(), join(ROOT, ".tmp")]) {
    mkdirSync(parent, { recursive: true });
    const place = mkdtempSync(join(parent, "a6g-engine-"));
    const seen = run(["run", "--rm", "--mount", `type=bind,source=${place},target=/seen`, "--entrypoint", "true", BASE]);
    if (seen.status === 0) {
      process.on("exit", () => rmSync(place, { recursive: true, force: true }));
      process.env.TMPDIR = place;
      const bin = join(place, "bin");
      mkdirSync(bin);
      symlinkSync(docker, join(bin, "docker"));
      // Docker's own plugins (compose), which it looks for from a home folder the tests don't have. Nothing else of the
      // person's Docker settings.
      const compose = run(["info", "--format", '{{range .ClientInfo.Plugins}}{{if eq .Name "compose"}}{{.Path}}{{end}}{{end}}']).stdout.trim();
      process.env.DOCKER_CONFIG = join(place, "docker");
      mkdirSync(process.env.DOCKER_CONFIG);
      writeFileSync(join(process.env.DOCKER_CONFIG, "config.json"), JSON.stringify(compose ? { cliPluginsExtraDirs: [dirname(compose)] } : {}));
      return { host, docker: bin, place };
    }
    rmSync(place, { recursive: true, force: true });
  }
  return { skip: "the Docker engine sees neither the temporary folder nor this checkout" };
})();
