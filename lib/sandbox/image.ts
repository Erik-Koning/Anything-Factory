// The image a team's members run in: the team's own (team.json sandbox.image, with the tools its work needs) and, on
// top, git, a pinned Node and Claude Code in /opt/a6g, the factory's browser, and an `a6g` that asks this machine.
// Built when the team is registered, on the team's Docker engine; its name says what it's made of, so a change makes
// another. Claude Code is Anthropic's own package, unchanged, at the version this machine has.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { FACTORY_ROOT } from "../paths.ts";
import { hash, readJson, writeJson } from "../util.ts";
import { BOX_LABEL, INSIDE, NODE } from "./box.ts";

const NODE_IMAGE = "node:24-bookworm-slim";

export interface Ingredients {
  image: string;
  // The version of Claude Code, and of the factory's Playwright (null: no browser).
  claude: string;
  playwright: string | null;
}
// `claude`: what puts Claude Code there, for the tests, which have a stand-in.
export function dockerfile(
  { image, claude, playwright }: Ingredients,
  install = `npm install -g --no-fund --no-audit @anthropic-ai/claude-code@${claude}`
): string {
  return `FROM ${NODE_IMAGE} AS a6g
RUN ${install}

FROM ${image}
USER root
RUN command -v git >/dev/null && test -e /etc/ssl/certs/ca-certificates.crt && command -v rg >/dev/null || { apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep && rm -rf /var/lib/apt/lists/*; }
COPY --from=a6g /usr/local /opt/a6g
${playwright ? `ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright\nRUN PATH="/opt/a6g/bin:$PATH" npx -y playwright@${playwright} install --with-deps --only-shell chromium && rm -rf /var/lib/apt/lists/* /root/.npm\n` : ""}RUN git config --system safe.directory '*' && git config --system core.fsmonitor false \\
 && printf '#!/bin/sh\\nexec ${NODE} ${INSIDE} a6g "$@"\\n' > /usr/local/bin/a6g && chmod 755 /usr/local/bin/a6g
RUN printf 'export PATH="$PATH:/opt/a6g/bin"\\n' > /etc/profile.d/a6g.sh
ENV PATH="$PATH:/opt/a6g/bin"
LABEL ${BOX_LABEL}=image
`;
}
export const tagOf = (text: string): string => `a6g-member:${hash(text)}`;

// What a team's members run in, as register left it for the launcher.
export interface Built {
  image: string;
  claude: string;
}
const builtFile = (run: string): string => join(run, "sandbox.json");
export const builtFor = (run: string): Built | null => readJson<Built | null>(builtFile(run), null);
export const noteBuilt = (run: string, built: Built): void => writeJson(builtFile(run), built);

export function ingredients(image: string): Ingredients | { problem: string } {
  const said = spawnSync("claude", ["--version"], { encoding: "utf8", timeout: 20_000 });
  const claude = /\d+\.\d+\.\d+/.exec(said.stdout ?? "")?.[0];
  if (!claude) return { problem: "claude --version says nothing here: install Claude Code first" };
  let playwright: string | null = null;
  try {
    playwright = (createRequire(join(FACTORY_ROOT, "package.json"))("playwright/package.json") as { version: string }).version;
  } catch {}
  return { image, claude, playwright };
}

const BUILD_MIN = 30;
export const imageThere = (image: string, host?: string): boolean =>
  spawnSync("docker", [...(host ? ["--host", host] : []), "image", "inspect", image], { stdio: "ignore", timeout: 30_000 }).status === 0;
// What the members' image and its layers take on the engine's disk while it's made (about 5 GB), and some over: every
// container of the engine shares that disk, the team's database among them, and a full one stops them all.
const BUILD_GB = 7;
export function roomProblem(free: number | null, needs = BUILD_GB): string | null {
  if (free === null || free >= needs) return null;
  return `the Docker engine's disk has ${free.toFixed(1)} GB free and the image needs ${needs} while it's made: make room first (docker system df shows what's on it), or give the engine a bigger disk`;
}
// Asked of a container, since the engine's disk is often a virtual machine's.
function gigabytesFree(): number | null {
  const result = spawnSync("docker", ["run", "--rm", "--network", "none", NODE_IMAGE, "df", "-Pk", "/"], { encoding: "utf8", timeout: 5 * 60_000 });
  const blocks = Number((result.stdout ?? "").trim().split("\n").pop()?.split(/\s+/)[3]);
  return result.status === 0 && Number.isFinite(blocks) ? blocks / (1 << 20) : null;
}
// Builds it unless it's there. What went wrong, or null.
export function build(text: string, needs = BUILD_GB): string | null {
  const tag = tagOf(text);
  if (imageThere(tag)) return null;
  const full = roomProblem(gigabytesFree(), needs);
  if (full) return full;
  const result = spawnSync("docker", ["build", "--tag", tag, "-"], {
    input: text,
    encoding: "utf8",
    timeout: BUILD_MIN * 60_000,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (result.status === 0) return null;
  if (result.error)
    return `docker build ${/ETIMEDOUT/.test(result.error.message) ? `took over ${BUILD_MIN} minutes` : `didn't start: ${result.error.message}`}`;
  return `docker build failed:\n${`${result.stdout}\n${result.stderr}`.trim().split("\n").slice(-12).join("\n")}`;
}
