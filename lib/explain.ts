// What a team's setting is, where it was set and what else it could be (a6g config explain): read from the files
// themselves and their schemas, so a new setting explains itself. A setting is named by its path: "approval.mode" and
// "roles.builder.max" are team.json's; the hand-offs' start with their section ("handoffs.merge.by", "checks.finance",
// "steps.a11y.network"), and the map's own are "handoffs.extends" (its pack), "handoffs.mode" and "handoffs.ticks".
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LoadedTeam } from "./config.ts";
import { EVENTS, handoffsFile, loadHandoffs, readHandoffsFile } from "./handoffs.ts";
import { inForce as layered } from "./layers.ts";
import { MODEL_ALIASES } from "./models.ts";
import { FACTORY_ROOT } from "./paths.ts";

type Loose = Record<string, unknown>;
const isObject = (value: unknown): value is Loose => typeof value === "object" && value !== null && !Array.isArray(value);
const at = (value: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>((x, key) => (isObject(x) && Object.hasOwn(x, key) ? x[key] : undefined), value);

const SECTIONS = ["handoffs", "checks", "schedules", "steps"];
const OWN = ["extends", "mode", "ticks"];
// The words of what each layer is, for one who asks where a value came from.
const LAYER: Record<string, (file: string) => string> = {
  team: (file) => `this team's ${file}`,
  organisation: () => "your organisation's rules",
  default: () => "the factory's default",
};

export interface Explained {
  setting: string;
  // Undefined when nothing sets it and the factory has no default to show.
  value: unknown;
  // What the file says, where the team as it is makes something else of it ("full" approval with no approver).
  written?: unknown;
  // The layer above the team that locks it (lib/layers.ts), and why: the team may be stricter, never looser.
  locked?: { by: string; to: unknown; why: string };
  // Which layer set it, in words, and the file a team sets it in.
  from: string;
  file: string;
  says: string | null;
  // What else it can be: a schema's own words for it.
  can: string | null;
  // The settings under it, when it's a group of them.
  under: string[];
}

// --- Schemas ---------------------------------------------------------------------------------------------------------

interface Schema extends Loose {
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  $defs?: Record<string, Schema>;
}
const readSchema = (name: string): Schema => JSON.parse(readFileSync(join(FACTORY_ROOT, "schema", name), "utf8")) as Schema;
// A schema with what it refers to put in its place; its own words win over those.
function whole(node: Schema, root: Schema): Schema {
  let found = node;
  for (let depth = 0; typeof found["$ref"] === "string" && depth < 10; depth++) {
    const { $ref, ...own } = found;
    found = { ...root.$defs?.[String($ref).split("/").at(-1) ?? ""], ...own };
  }
  const all = [...((found["allOf"] as Schema[] | undefined) ?? [])].map((part) => whole(part, root));
  return all.reduce<Schema>((sum, part) => ({ ...part, ...sum, properties: { ...part.properties, ...sum.properties } }), found);
}
function schemaAt(root: Schema, path: readonly string[]): Schema | null {
  let node = whole(root, root);
  for (const key of path) {
    const next = node.properties?.[key] ?? (isObject(node.additionalProperties) ? (node.additionalProperties as Schema) : null);
    if (!next) return null;
    node = whole(next, root);
  }
  return node;
}
function canBe(node: Schema, root: Schema): string | null {
  if (Array.isArray(node["enum"])) return (node["enum"] as unknown[]).map((x) => (x === null ? "null" : String(x))).join(", ");
  if (Object.hasOwn(node, "const")) return String(node["const"]);
  const some = (node["anyOf"] ?? node["oneOf"]) as Schema[] | undefined;
  if (some) return [...new Set(some.map((part) => canBe(whole(part, root), root)).filter(Boolean))].join(", or ") || null;
  const type = [node["type"]].flat().filter(Boolean).map(String);
  const range = [
    ...(node["minimum"] !== undefined ? [`${String(node["minimum"])} or more`] : []),
    ...(node["maximum"] !== undefined ? [`${String(node["maximum"])} at most`] : []),
  ].join(", ");
  const NAMES: Record<string, string> = {
    string: "words",
    integer: "a whole number",
    number: "a number",
    boolean: "true or false",
    array: "a list",
    object: "a group of settings",
    null: "null",
  };
  const words = type.map((t) => NAMES[t] ?? t).join(" or ");
  if (type.includes("array") && isObject(node["items"])) {
    const each = canBe(whole(node["items"] as Schema, root), root);
    return each && each !== "words" && each !== NAMES["object"] ? `a list of: ${each}` : words;
  }
  return words ? `${words}${range ? ` (${range})` : ""}` : null;
}
const under = (setting: string, node: Schema | null, value: unknown): string[] =>
  [...new Set([...Object.keys(node?.properties ?? {}), ...(isObject(value) ? Object.keys(value) : [])])]
    .filter((key) => key !== "$schema")
    .map((key) => `${setting}.${key}`);

// --- What's in force -------------------------------------------------------------------------------------------------

// A duration is written "6h" and kept in minutes, under its name with Min after it (lib/config.ts): shown as it's
// written, where it is.
function inForce(team: LoadedTeam, path: readonly string[], raw: unknown): unknown {
  const value = at(team, path) ?? raw;
  if (value !== undefined) return value;
  const minutes = at(team, [...path.slice(0, -1), `${path.at(-1)}Min`]);
  return typeof minutes === "number" ? `${minutes}m` : undefined;
}

function explainMap(setting: string, path: readonly string[], team: LoadedTeam): Explained | null {
  const map = loadHandoffs(team.home, team);
  const root = readSchema("handoffs.schema.json");
  const own = path[0] === "handoffs" && path.length === 2 && OWN.includes(path[1] ?? "");
  const where = own ? path.slice(1) : path;
  const pack = own && path[1] === "extends";
  const value = pack ? map.pack.name : at(map, where);
  const node = schemaAt(root, where);
  // An id nobody has given a hand-off, a check or the like isn't a setting yet.
  if (!own && where.length > 1 && at(map, where.slice(0, 2)) === undefined) return null;
  if (value === undefined && !node) return null;
  const file = ".a6g/handoffs.json";
  // A value inside one that was set whole ("unless.risk") was set where that was.
  let within = where;
  while (within.length > 2 && !map.from[within.join(".")] && value !== undefined) within = within.slice(0, -1);
  const key = within.join(".");
  const set = pack && Object.hasOwn(readHandoffsFile(team.home) as object, "extends") ? ["team"] : [];
  const layers = [...set, ...new Set(Object.entries(map.from).flatMap(([name, layer]) => (name === key || name.startsWith(`${key}.`) ? [layer] : [])))];
  const words = (layer: string): string => LAYER[layer]?.(file) ?? `the ${layer} pack`;
  return {
    setting,
    value,
    from: layers.length ? layers.map(words).join(", and ") : value === undefined ? "nothing sets it" : words("default"),
    file,
    says: (node?.["description"] as string | undefined) ?? null,
    // Who may take a hand-off is its event's to say.
    can:
      where.length === 3 && where[0] === "handoffs" && where[2] === "by"
        ? (EVENTS[map.handoffs[where[1] as string]?.on ?? ""]?.by.join(", ") ?? null)
        : node && canBe(node, root),
    under: value === undefined || isObject(value) ? under(setting, node, value) : [],
  };
}

// The lock on a setting, or on what it's part of.
function lockOn(path: readonly string[], team: LoadedTeam): Explained["locked"] | undefined {
  const rules = layered(team.layers ?? []);
  for (let n = path.length; n; n--) {
    const lock = rules[path.slice(0, n).join(".")]?.lock;
    if (lock) return { by: lock.by.label, to: lock.value, why: lock.why };
  }
  return undefined;
}

// A setting of a team's, or null when there's no such setting.
export function explain(setting: string, team: LoadedTeam): Explained | null {
  const path = setting.split(".").filter(Boolean);
  const found = path.length ? explained(setting, path, team) : null;
  const locked = found && lockOn(path, team);
  return locked ? { ...found, locked } : found;
}
function explained(setting: string, path: string[], team: LoadedTeam): Explained | null {
  if (SECTIONS.includes(path[0] as string)) return explainMap(setting, path, team);
  const root = readSchema("team.schema.json");
  const node = schemaAt(root, path);
  const raw = at(JSON.parse(readFileSync(team.file, "utf8")), path);
  const value = inForce(team, path, raw);
  if (!node && value === undefined) return null;
  const file = ".a6g/team.json";
  // Some of a group may be the team's and the rest the factory's.
  const from =
    raw === undefined
      ? value === undefined
        ? "nothing sets it"
        : (LAYER["default"] as (f: string) => string)(file)
      : `${LAYER["team"]?.(file)}${isObject(raw) ? ", with the factory's defaults for what it leaves out" : ""}`;
  const other = raw !== undefined && !isObject(raw) && JSON.stringify(raw) !== JSON.stringify(value);
  return {
    setting,
    value,
    ...(other ? { written: raw } : {}),
    from,
    file,
    says: (node?.["description"] as string | undefined) ?? null,
    can: node && canBe(node, root),
    under: node?.properties || isObject(value) ? under(setting, node, value) : [],
  };
}

// Every setting whose name holds some words, for one who doesn't know its path.
export function settingsLike(words: string, team: LoadedTeam): string[] {
  const found: string[] = [];
  const look = (root: Schema, node: Schema, path: string, depth: number): void => {
    for (const [key, child] of Object.entries(node.properties ?? {})) {
      if (key === "$schema") continue;
      const name = path ? `${path}.${key}` : key;
      found.push(name);
      if (depth < 3) look(root, whole(child, root), name, depth + 1);
    }
  };
  const root = readSchema("team.schema.json");
  look(root, whole(root, root), "", 0);
  const map = loadHandoffs(team.home, team);
  for (const section of SECTIONS) for (const id of Object.keys(map[section as "handoffs"])) found.push(`${section}.${id}`);
  found.push(...OWN.map((key) => `handoffs.${key}`));
  const wanted = words
    .toLowerCase()
    .split(/[\s.]+/)
    .filter(Boolean);
  return found.filter((name) => wanted.every((word) => name.toLowerCase().includes(word))).sort((a, b) => a.length - b.length || a.localeCompare(b));
}

// What a team's own files set, by path: everything that isn't the factory's default or a pack's.
export function ownSettings(team: LoadedTeam): { file: string; settings: string[] }[] {
  const leaves = (value: unknown, path: string): string[] =>
    isObject(value) && Object.keys(value).length ? Object.entries(value).flatMap(([key, child]) => leaves(child, path ? `${path}.${key}` : key)) : [path];
  const raw = JSON.parse(readFileSync(team.file, "utf8")) as Loose;
  const out = [{ file: ".a6g/team.json", settings: leaves(raw, "").filter((name) => name !== "$schema") }];
  if (existsSync(handoffsFile(team.home))) {
    const { $schema: _schema, ...rest } = JSON.parse(readFileSync(handoffsFile(team.home), "utf8")) as Loose;
    out.push({
      file: ".a6g/handoffs.json",
      settings: [
        ...OWN.filter((key) => rest[key] !== undefined).map((key) => `handoffs.${key}`),
        ...leaves(rest, "").filter((name) => name.includes(".")),
      ],
    });
  }
  return out;
}

// The settings a team.json has that another release's schema doesn't, by path: that release would run without them.
export function unknownTo(root: object, raw: unknown): string[] {
  const schema = root as Schema;
  const look = (node: Schema | null, value: unknown, path: string): string[] => {
    if (!node || !isObject(value)) return [];
    const some = ((node["anyOf"] ?? node["oneOf"]) as Schema[] | undefined)?.map((part) => whole(part, schema)).find((part) => part.properties) ?? node;
    if (!some.properties) return [];
    return Object.entries(value).flatMap(([key, child]) => {
      const here = path ? `${path}.${key}` : key;
      const next = some.properties?.[key] ?? (isObject(some.additionalProperties) ? (some.additionalProperties as Schema) : null);
      if (next) return look(whole(next, schema), child, here);
      return some.additionalProperties === false || !path ? [here] : [];
    });
  };
  return look(whole(schema, schema), raw, "").filter((key) => key !== "$schema" && key !== "$comment");
}

// A settings file with a team's own words taken out, for a support bundle (lib/support.ts): the settings' names, and of
// their values the numbers, the yes and no, and the words the schema itself lists. Any other is "(set)", and a name that
// isn't in the schema or in `names` (the factory's roles) is counted.
export function settingsOnly(schema: string, raw: unknown, names: ReadonlySet<string>): unknown {
  const root = readSchema(schema);
  const listed = (node: Schema | null, value: string): boolean => {
    if (!node) return false;
    if ((node["enum"] as unknown[] | undefined)?.includes(value) || node["const"] === value) return true;
    return ((node["anyOf"] ?? node["oneOf"] ?? []) as Schema[]).some((part) => listed(whole(part, root), value));
  };
  const parts = (node: Schema | null): Schema[] =>
    node ? [node, ...((node["anyOf"] ?? node["oneOf"] ?? []) as Schema[]).flatMap((part) => parts(whole(part, root)))] : [];
  const show = (node: Schema | null, value: unknown): unknown => {
    if (value === null || typeof value === "boolean" || typeof value === "number") return value;
    if (typeof value === "string")
      return listed(node, value) ||
        /^\d+(?:\.\d+)?(?:s|m|h|d|%)$/.test(value) ||
        Object.hasOwn(MODEL_ALIASES, value) ||
        /^claude-[a-z]+(?:-\d{1,8}){1,3}$/.test(value)
        ? value
        : "(set)";
    const kinds = parts(node);
    if (Array.isArray(value)) {
      const items = kinds.find((part) => isObject(part["items"]))?.["items"] as Schema | undefined;
      return value.map((one) => show(items ? whole(items, root) : null, one));
    }
    let n = 0;
    return Object.fromEntries(
      Object.entries(value as Loose).map(([key, child]) => {
        const own = kinds.map((part) => part.properties?.[key]).find(Boolean);
        const more = kinds.map((part) => part.additionalProperties).find(isObject) as Schema | undefined;
        const next = own ?? more ?? null;
        return [own || names.has(key) ? key : `(name ${++n})`, show(next && whole(next, root), child)];
      })
    );
  };
  return show(whole(root, root), raw);
}
