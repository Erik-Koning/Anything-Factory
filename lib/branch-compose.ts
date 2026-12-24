// The team's compose file made one branch's own (lib/branch-env.ts). A compose file is written for one copy of the
// app, and says so in places: a volume by its full name, one it expects to be there already, a container's name, the
// name an image is built under. Brought up for a branch as they are, those are the team's own data and images, not a
// copy. So each is given back to compose to name, under the branch's project; and what reaches past the checkout or
// past the container (a folder of this machine, its network, a device) is refused, since the branch's code runs in it.
import { isAbsolute, resolve } from "node:path";
import { within } from "./inside.ts";

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const row = (value: unknown): Row => (isRow(value) ? value : {});
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(isRow) : []);
const words = (value: unknown): string[] =>
  typeof value === "string" ? [value] : Array.isArray(value) ? value.map(String) : isRow(value) ? Object.keys(value) : [];

// What a service here may say, as `docker compose config` writes it. Anything else is refused by name: a setting
// nobody here has looked at may reach further than the container.
const SERVICE = new Set([
  ...["annotations", "attach", "blkio_config", "build", "cap_add", "cap_drop", "command", "configs", "container_name", "cpu_count", "cpu_percent"],
  ...["cpu_period", "cpu_quota", "cpu_shares", "cpus", "cpuset", "depends_on", "deploy", "develop", "dns", "dns_opt", "dns_search", "domainname"],
  ...["entrypoint", "env_file", "environment", "expose", "extra_hosts", "group_add", "healthcheck", "hostname", "image", "init", "ipc", "labels"],
  ...["label_file", "links", "logging", "mac_address", "mem_limit", "mem_reservation", "mem_swappiness", "memswap_limit", "network_mode", "networks"],
  ...["oom_kill_disable", "oom_score_adj", "pid", "pids_limit", "platform", "ports", "post_start", "pre_stop", "profiles", "pull_policy", "read_only"],
  ...["restart", "scale", "secrets", "security_opt", "shm_size", "stdin_open", "stop_grace_period", "stop_signal", "storage_opt", "sysctls", "tmpfs"],
  ...["tty", "ulimits", "user", "uts", "volumes", "working_dir"],
]);
const BUILD = new Set([
  ...["additional_contexts", "args", "cache_from", "cache_to", "context", "dockerfile", "dockerfile_inline", "extra_hosts", "labels", "network"],
  ...["no_cache", "no_cache_filter", "platforms", "provenance", "pull", "sbom", "secrets", "shm_size", "tags", "target", "ulimits"],
]);
// What a service shares, when it's only with another service of its own.
const ITS_OWN = {
  network_mode: /^(none|service:.+)$/,
  pid: /^service:.+$/,
  ipc: /^(none|private|shareable|service:.+)$/,
  uts: /^$/,
};
// Beside what Docker gives every container.
const CAPABILITIES =
  /^(CAP_)?(AUDIT_WRITE|CHOWN|DAC_OVERRIDE|FOWNER|FSETID|IPC_LOCK|KILL|MKNOD|NET_BIND_SERVICE|NET_RAW|SETFCAP|SETGID|SETPCAP|SETUID|SYS_CHROOT|SYS_NICE)$/i;
const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\/|^git@|^(service|target|docker-image|oci-layout):/i;

export interface BranchCompose {
  model: Row;
  // Every path of the checkout compose reads or gives to a container: to be looked at once more before it does.
  paths: string[];
  problems: string[];
}

// `given` is what `docker compose config --format json` said, with the team's checkout's paths already the branch's
// (`tree`). `confined`: the team has its members in containers, so a branch's code mustn't get out of these either.
export function forBranch(given: unknown, { tree, confined }: { tree: string; confined: boolean }): BranchCompose {
  const model = structuredClone(row(given));
  const problems: string[] = [];
  const paths: string[] = [];
  const no = (where: string, why: string): void => void problems.push(`${where}: ${why}`);
  const inTree = (where: string, value: unknown, from = tree): string | null => {
    const path = resolve(from, String(value));
    if (!within(path, tree)) {
      no(where, `${String(value)} is outside the checkout, so a branch's environment can't have it`);
      return null;
    }
    paths.push(path);
    return path;
  };
  delete model["name"];
  for (const key of Object.keys(model))
    if (!["services", "volumes", "networks", "configs", "secrets", "version"].includes(key) && !key.startsWith("x-"))
      no(key, "a branch's environment can't have it");

  // A volume or network of compose's own naming is <project>_<key>, new for each branch; one that's there already
  // ("external") becomes an empty one of the branch's.
  for (const [name, value] of Object.entries(row(model["volumes"]))) {
    const { name: _, external: __, ...volume } = row(value);
    if (!["", "local"].includes(String(volume["driver"] ?? ""))) no(`volumes.${name}.driver`, `${String(volume["driver"])} keeps it off this machine`);
    if (Object.keys(row(volume["driver_opts"])).length) no(`volumes.${name}.driver_opts`, "it can name a folder or a server outside the environment");
    row(model["volumes"])[name] = volume;
  }
  for (const [name, value] of Object.entries(row(model["networks"]))) {
    const { name: _, external: __, driver_opts: ___, ...network } = row(value);
    if (!["", "bridge"].includes(String(network["driver"] ?? "")))
      no(`networks.${name}.driver`, `${String(network["driver"])} isn't a network of its own`);
    row(model["networks"])[name] = network;
  }
  for (const kind of ["configs", "secrets"])
    for (const [name, value] of Object.entries(row(model[kind]))) {
      const { name: _, ...one } = row(value);
      if (one["external"]) no(`${kind}.${name}`, "it's one that's there already, not the environment's own");
      if (one["driver"] || one["template_driver"]) no(`${kind}.${name}.driver`, "it reads from outside the checkout");
      if (one["file"] !== undefined) inTree(`${kind}.${name}.file`, one["file"]);
      row(model[kind])[name] = one;
    }

  const binds: { path: string; where: string; write: boolean }[] = [];
  for (const [name, value] of Object.entries(row(model["services"]))) {
    const at = `services.${name}`;
    const service = row(value);
    for (const key of Object.keys(service))
      if (!SERVICE.has(key) && !key.startsWith("x-") && service[key] !== null && service[key] !== false)
        no(`${at}.${key}`, "a branch's environment can't have it");
    delete service["container_name"];
    if (service["build"]) delete service["image"];
    for (const [key, own] of Object.entries(ITS_OWN))
      if (service[key] && !own.test(String(service[key]))) no(`${at}.${key}`, `${String(service[key])} is this machine's, not the environment's own`);
    for (const capability of words(service["cap_add"]))
      if (!CAPABILITIES.test(capability)) no(`${at}.cap_add`, `${capability} lets a container reach this machine`);
    for (const option of words(service["security_opt"]))
      if (!/^no-new-privileges(?::true)?$/.test(option)) no(`${at}.security_opt`, `${option} loosens what a container may do`);
    for (const key of ["post_start", "pre_stop"])
      if (rows(service[key]).some((hook) => hook["privileged"])) no(`${at}.${key}`, "privileged reaches this machine");
    for (const file of Array.isArray(service["env_file"]) ? service["env_file"] : words(service["env_file"]))
      inTree(`${at}.env_file`, isRow(file) ? file["path"] : file);
    for (const file of words(service["label_file"])) inTree(`${at}.label_file`, file);
    for (const volume of rows(service["volumes"])) {
      const type = String(volume["type"]);
      if (type === "bind") {
        const path = inTree(`${at}.volumes`, volume["source"]);
        if (/shared|slave/.test(String(row(volume["bind"])["propagation"] ?? ""))) no(`${at}.volumes`, "a mount that's shared with this machine");
        if (path) binds.push({ path, where: `${at}.volumes`, write: volume["read_only"] !== true });
      } else if (!["volume", "tmpfs"].includes(type)) no(`${at}.volumes`, `a mount of type ${type} isn't one a branch's environment can have`);
    }
    build(`${at}.build`, service);
  }
  // A container that can write a folder another one is given a part of can put a link in its place, and the engine
  // follows it when it starts that one again.
  if (confined)
    for (const outer of binds.filter((bind) => bind.write)) {
      const inner = binds.find((bind) => bind.path !== outer.path && within(bind.path, outer.path));
      if (inner)
        no(
          outer.where,
          `it writes ${shown(outer.path)}, which holds ${shown(inner.path)} of ${inner.where}: mount one of them read-only (:ro), or not at all`
        );
    }
  return { model, paths, problems };

  function shown(path: string): string {
    return path === tree ? "the checkout" : path.slice(tree.length + 1);
  }
  function build(at: string, service: Row): void {
    if (!service["build"]) return;
    const spec = isRow(service["build"]) ? service["build"] : { context: service["build"] };
    service["build"] = spec;
    for (const key of Object.keys(spec))
      if (!BUILD.has(key) && !key.startsWith("x-") && spec[key] !== null && spec[key] !== false) no(`${at}.${key}`, "a branch's build can't have it");
    // Names it would be known by outside the environment, and caches kept there.
    for (const key of ["tags", "cache_from", "cache_to"]) delete spec[key];
    if (spec["network"] && !/^(none|default)$/.test(String(spec["network"]))) no(`${at}.network`, `${String(spec["network"])} is this machine's`);
    const context = String(spec["context"] ?? tree);
    const from = ADDRESS.test(context) ? null : inTree(`${at}.context`, context);
    if (from && typeof spec["dockerfile"] === "string") inTree(`${at}.dockerfile`, spec["dockerfile"], from);
    if (!from && typeof spec["dockerfile"] === "string" && isAbsolute(spec["dockerfile"])) inTree(`${at}.dockerfile`, spec["dockerfile"]);
    const others = Array.isArray(spec["additional_contexts"])
      ? spec["additional_contexts"].map((entry) => String(entry).replace(/^[^=]*=/, ""))
      : Object.values(row(spec["additional_contexts"])).map(String);
    for (const other of others) {
      if (/^oci-layout:/i.test(other)) no(`${at}.additional_contexts`, `${other} is a folder of this machine`);
      else if (!ADDRESS.test(other)) inTree(`${at}.additional_contexts`, other);
    }
  }
}
