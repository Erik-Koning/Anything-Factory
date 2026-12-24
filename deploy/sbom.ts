// A software bill of materials in CycloneDX 1.6 (https://cyclonedx.org/docs/1.6/json/), made from a package-lock.json:
// each package that's shipped, its version, licence and the digest npm checked it by, and what needs what. Nothing is
// asked of a registry, and the same lock file gives the same file.
import { createHash } from "node:crypto";

interface Locked {
  version?: string;
  license?: string;
  integrity?: string;
  resolved?: string;
  dev?: boolean;
  optional?: boolean;
  link?: boolean;
  os?: string[];
  cpu?: string[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}
export interface Lock {
  name: string;
  version: string;
  lockfileVersion: number;
  packages: Record<string, Locked>;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
const purl = (name: string, version: string): string => `pkg:npm/${name.replace(/^@/, "%40")}@${encodeURIComponent(version)}`;
// npm's integrity, "sha512-<base64>", as CycloneDX writes a digest.
function hashesOf(integrity: string | undefined): { alg: string; content: string }[] {
  return (integrity ?? "").split(/\s+/).flatMap((one) => {
    const [, bits, text] = /^sha(1|256|384|512)-([A-Za-z0-9+/=]+)$/.exec(one) ?? [];
    return bits && text ? [{ alg: `SHA-${bits}`, content: Buffer.from(text, "base64").toString("hex") }] : [];
  });
}
const licensesOf = (license: string | undefined): object[] =>
  !license
    ? []
    : /^[\w.+-]+$/.test(license) && !/^(UNLICENSED|SEE)/.test(license)
      ? [{ license: { id: license } }]
      : / (AND|OR|WITH) /.test(license)
        ? [{ expression: license }]
        : [{ license: { name: license } }];

// What a lock file ships: everything but what only development needs.
export const shipped = (lock: Lock): string[] =>
  Object.entries(lock.packages)
    .filter(([path, entry]) => path !== "" && !entry.dev && !entry.link)
    .map(([path]) => path)
    .sort();

// Where a package's need is met: beside the one that needs it, then in each folder up, as Node looks.
export function meets(paths: ReadonlySet<string>, from: string, name: string): string | null {
  for (let at = from; ; at = at.includes("/node_modules/") ? at.slice(0, at.lastIndexOf("/node_modules/")) : "") {
    const path = at ? `${at}/node_modules/${name}` : `node_modules/${name}`;
    if (paths.has(path)) return path;
    if (!at) return null;
  }
}

// `paths`: the packages that are in it; `at`: when what it describes was made.
export function sbomOf(lock: Lock, { version, at, paths = shipped(lock) }: { version: string; at: string; paths?: string[] }): object {
  if (lock.lockfileVersion < 2) throw new Error("a package-lock.json of version 2 or 3 is needed (npm 7 or later)");
  const there = new Set(paths);
  const refOf = (path: string): string => {
    const entry = lock.packages[path];
    if (!entry?.version) throw new Error(`the lock file says no version of ${path}`);
    return purl(nameOf(path), entry.version);
  };
  const root = purl(lock.name, version);
  const needs = (path: string): string[] => {
    const entry = lock.packages[path] ?? {};
    const names = Object.keys({ ...entry.dependencies, ...entry.optionalDependencies });
    return [...new Set(names.flatMap((name) => meets(there, path, name) ?? []).map(refOf))].sort();
  };
  // The same package at the same version, installed in two folders, is one component.
  const components = new Map<string, object>();
  const dependencies = new Map<string, Set<string>>([[root, new Set(needs(""))]]);
  for (const path of [...there].sort()) {
    const entry = lock.packages[path] as Locked;
    const ref = refOf(path);
    const [group, name] = nameOf(path).startsWith("@") ? (nameOf(path).split("/") as [string, string]) : [undefined, nameOf(path)];
    const licenses = licensesOf(entry.license);
    const hashes = hashesOf(entry.integrity);
    components.set(ref, {
      type: "library",
      "bom-ref": ref,
      ...(group ? { group } : {}),
      name,
      version: entry.version,
      scope: entry.optional ? "optional" : "required",
      ...(hashes.length ? { hashes } : {}),
      ...(licenses.length ? { licenses } : {}),
      purl: ref,
    });
    dependencies.set(ref, new Set([...(dependencies.get(ref) ?? []), ...needs(path)]));
  }
  const body = {
    metadata: {
      timestamp: at,
      tools: { components: [{ type: "application", name: "anything-factory deploy/sbom.ts", version }] },
      component: { type: "application", "bom-ref": root, name: lock.name, version, purl: root },
    },
    components: [...components.values()],
    dependencies: [...dependencies].map(([ref, on]) => ({ ref, dependsOn: [...on].sort() })),
  };
  const id = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const uuid = `${id.slice(0, 8)}-${id.slice(8, 12)}-5${id.slice(13, 16)}-8${id.slice(17, 20)}-${id.slice(20, 32)}`;
  return {
    $schema: "http://cyclonedx.org/schema/bom-1.6.schema.json",
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${uuid}`,
    version: 1,
    ...body,
  };
}
