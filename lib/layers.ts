// Which layer decides a setting: the factory's default, then a pack, the organisation, the team, and one task held
// (docs/plans/complete-factory.md, "Layers, and who wins"). Each layer says only what it changes, and the narrowest
// that speaks decides. But a layer may lock what it says, with its reason: after that, a narrower layer's word counts
// only where it's stricter, and so does what was in force before. A lock never makes a team looser than it was.
//
// Settings are named as team.json nests them, with dots: approval.mode, policies.deploy, budget.daily, handoffs.merge.
// Which way is stricter is known for the settings in STRICTER; any other that's locked is simply the lock's.
//
// Pure: lib/config.ts holds a team's settings to it, `a6g config explain` and the web app say what's in force and why.
import { familyOf, MODEL_ALIASES, MODEL_ID, modelId, modelName } from "./models.ts";
import { KINDS, RISKS, SEVERITIES } from "./tasks/model.ts";

export type LayerName = "factory" | "pack" | "organisation" | "team" | "task";
export interface Layer {
  name: LayerName;
  // Whose it is, as a person reads it: "Acme", "the regulated pack", "team.json".
  label: string;
  values: Record<string, unknown>;
  // The settings of `values` that narrower layers may only make stricter, and why.
  locks?: Record<string, { why: string }>;
}
export interface Setting {
  value: unknown;
  // The layer whose word it is: the one that locks it, where the lock is what decided.
  from: { name: LayerName; label: string };
  lock: { by: { name: LayerName; label: string }; value: unknown; why: string } | null;
  // What a narrower layer asked for and didn't get, being looser than the lock.
  refused: { by: { name: LayerName; label: string }; value: unknown }[];
}

// --- Stricter -------------------------------------------------------------------------------------------------------

// Each gives the stricter of a lock's value and another's; one that can't be read counts for nothing.
type Tighten = (lock: unknown, value: unknown) => unknown;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): string[] | null => (Array.isArray(value) && value.every((v) => typeof v === "string") ? (value as string[]) : null);
const among =
  (...loosestFirst: unknown[]): Tighten =>
  (lock, value) =>
    loosestFirst.indexOf(value) > loosestFirst.indexOf(lock) ? value : lock;
// A limit: null is none, the loosest.
const atMost: Tighten = (lock, value) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 && (typeof lock !== "number" || value < lock) ? value : lock;
// A list of what must be there: more is stricter.
const atLeast: Tighten = (lock, value) => [...new Set([...(list(value) ?? []), ...(list(lock) ?? [])])];
// A list of the hosts there may be: fewer is stricter, and so is a host under a wildcard than the wildcard. Null is any.
const hosts: Tighten = (lock, value) => {
  const [allowed, asked] = [list(lock), list(value)];
  const under = (host: string): boolean => {
    const name = host.toLowerCase();
    return Boolean(
      allowed?.some((one) => one.toLowerCase() === name || (one.startsWith("*.") && name.replace(/^\*\./, "").endsWith(one.slice(1).toLowerCase())))
    );
  };
  return allowed && asked ? asked.filter(under) : (allowed ?? asked);
};
const models: Tighten = (lock, value) => {
  const [allowed, asked] = [list(lock), list(value)];
  const both = allowed && asked ? asked.filter((v) => modelAllowed(allowed, v)) : (allowed ?? asked);
  return both?.length ? both : allowed;
};
// Work a hand-off leaves to a person's or the planner's judgment ({"area": ["payments"]}): more of it is stricter.
const exceptions: Tighten = (lock, value) => {
  if (!isObject(lock) || !isObject(value)) return lock;
  const both: Record<string, unknown> = { ...value, ...lock };
  for (const fact of Object.keys(lock)) if (list(lock[fact]) && list(value[fact])) both[fact] = atLeast(lock[fact], value[fact]);
  return both;
};
const exactly: Tighten = (lock) => lock;

const STRICTER: [RegExp, Tighten][] = [
  [/^policies\./, among("allow", "deny")],
  [/^approval\.mode$/, among("full", "thresholds", "operator")],
  [/^approval\.maxSize$/, among("XL", "L", "M", "S")],
  [/^approval\.findings$/, among("planner", "approver")],
  [/^approval\.stakeholders$/, among("screened", "operator")],
  [/^review\.required$/, atLeast],
  [/^security\.(audit|builtIn)$/, among(false, true)],
  [/^(critical|protect|protectedBranches|security\.paths)$/, atLeast],
  [/^hosts$/, hosts],
  [/^models$/, models],
  [/^budget\.(daily|weekly|total)$/, atMost],
  [/^handoffs\.[a-z0-9-]+\.by$/, among("code", "planner", "approver", "operator")],
  [/^handoffs\.[a-z0-9-]+\.unless$/, exceptions],
];
const same = (a: unknown, b: unknown): boolean => {
  const plain = (v: unknown): unknown =>
    list(v)
      ? [...(v as string[])].sort()
      : isObject(v)
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([x], [y]) => x.localeCompare(y))
              .map(([k, w]) => [k, plain(w)])
          )
        : v;
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
};

export const stricterOf = (setting: string, lock: unknown, value: unknown): unknown =>
  value === undefined ? lock : (STRICTER.find(([name]) => name.test(setting))?.[1] ?? exactly)(lock, value);

// Every setting any layer speaks of: its value, whose word that is, and its lock. Layers come loosest first.
export function inForce(layers: readonly Layer[]): Record<string, Setting> {
  const out: Record<string, Setting> = {};
  for (const layer of layers) {
    const by = { name: layer.name, label: layer.label };
    for (const [setting, given] of Object.entries(layer.values)) {
      if (given === undefined) continue;
      const was = out[setting];
      const why = layer.locks?.[setting]?.why;
      const held = was?.lock ? stricterOf(setting, was.lock.value, given) : given;
      const refused = [...(was?.refused ?? []), ...(was?.lock && !same(held, given) ? [{ by, value: given }] : [])];
      if (why === undefined) {
        const lost = was?.lock && same(held, was.lock.value) && !same(held, given);
        out[setting] = { value: held, from: lost ? was.lock!.by : by, lock: was?.lock ?? null, refused };
        continue;
      }
      // A lock: what was in force stays where it's stricter still.
      const value = was ? stricterOf(setting, held, was.value) : held;
      out[setting] = { value, from: was && same(value, was.value) ? was.from : by, lock: { by, value: held, why }, refused };
    }
  }
  // A role's model is held to the models allowed, wherever either was said.
  const allowed = out["models"];
  const may = list(allowed?.value);
  if (allowed && may?.length)
    for (const [setting, s] of Object.entries(out)) {
      if (!/^(model|roles\.[a-z-]+\.model)$/.test(setting) || typeof s.value !== "string" || modelAllowed(may, s.value)) continue;
      out[setting] = {
        value: modelId(may[0] as string),
        from: allowed.lock?.by ?? allowed.from,
        lock: allowed.lock,
        refused: [...s.refused, { by: s.from, value: s.value }],
      };
    }
  return out;
}

// Whether a list of allowed models has this one: a family's short name allows all of it, an id only itself.
export const modelAllowed = (allowed: readonly string[], model: string): boolean => {
  const id = modelId(model);
  return allowed.some((one) => (Object.hasOwn(MODEL_ALIASES, one.toLowerCase()) ? familyOf(id) === one.toLowerCase() : one === id));
};

// A file's settings by their dotted names, a list being one value: what a layer read from a file says.
export function settingsIn(file: unknown, at = ""): Record<string, unknown> {
  if (!isObject(file)) return {};
  return Object.fromEntries(
    Object.entries(file).flatMap(([key, value]) => {
      const name = at + key;
      return isObject(value) && !/^handoffs\.[^.]+\.(unless|when)$/.test(name) ? Object.entries(settingsIn(value, `${name}.`)) : [[name, value] as const];
    })
  );
}

// --- What an organisation may lock ----------------------------------------------------------------------------------

// Settings the factory holds a team to as soon as its Mac has read them. A lock on anything else is refused rather than
// kept and not acted on. `title` heads it on the web app; test/layers.test.ts keeps the names in step with the code
// that has them (lib/policies.ts, templates/handoffs.json).
export const LOCK_POLICIES: Record<string, string> = {
  deploy: "Deploying from a shell",
  cloud: "Cloud and infrastructure tools",
  "hosted-data": "Hosted databases",
  publish: "Publishing packages and images",
  github: "GitHub beyond issues and reading",
  messages: "Messaging people from a shell",
  network: "Reaching other hosts from a shell",
  payments: "Payments and live payment keys",
  secrets: "Storing secrets through a secret manager",
  dependencies: "Adding dependencies",
  previews: "Previews of a branch in review",
};
// Every hand-off that either code or the planner may take, but the line in the log, as templates/packs/classic.json has it.
export const LOCK_HANDOFFS: Record<string, string> = {
  ideas: "Ask for more ideas",
  business: "Get the business read",
  proposals: "Start the approver",
  seats: "Start each seat",
  stream: "Start a thinking stream",
  start: "Start the next task",
  review: "Start the review",
  security: "Start the security review",
  rework: "Send changes back to a builder",
  merge: "Queue the merge",
  conflict: "Have a conflict rebased",
  rebased: "Queue a rebased branch again",
  requeue: "Try a timed-out merge again",
  journey: "Audit a finished journey",
  walk: "Walk the journey",
};
// What a hand-off's exception may name, by what's known when each happens (lib/handoffs.ts EVENTS).
export const EXCEPTION_FACTS = ["area", "path", "kind", "severity", "risk"] as const;
// The facts whose names the factory gives; an area or a path is the team's own.
const given = (fact: string): readonly string[] | undefined => ({ kind: KINDS, severity: SEVERITIES, risk: RISKS })[fact];
const RISK_KNOWN = ["rebased", "merge", "conflict", "requeue"];
// About no one piece of work, so there's none to except.
const OF_NO_WORK = ["ideas", "proposals"];
export const REVIEWED_ROLES = ["builder", "tester", "scaffolder"] as const;

interface Lockable {
  title: string;
  // The values a lock may have, and what each means to a team. Free: checked by `check`, said by `says`.
  choices?: { value: unknown; says: string }[];
  check?: (value: unknown) => string | null;
  says?: (value: unknown) => string;
}
const money = (per: string): Pick<Lockable, "check" | "says"> => ({
  check: (value) =>
    typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 100_000 ? null : "An amount in dollars, from 1 to 100,000.",
  says: (value) => `each team stops at $${String(value)} ${per}`,
});
const names = (value: unknown, most: number, fits: RegExp): string[] | null => {
  const given = list(value);
  return given && given.length > 0 && given.length <= most && given.every((v) => fits.test(v)) ? given : null;
};
const HOST = /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

export function lockable(setting: string): Lockable | null {
  const [group = "", id = "", part = ""] = setting.split(".");
  if (group === "policies" && Object.hasOwn(LOCK_POLICIES, id) && !part)
    return { title: LOCK_POLICIES[id] as string, choices: [{ value: "deny", says: "never, on any team" }] };
  if (group === "handoffs" && Object.hasOwn(LOCK_HANDOFFS, id)) {
    const title = `Hand-off: ${LOCK_HANDOFFS[id]}`;
    if (part === "by") return { title, choices: [{ value: "planner", says: "never code's: the planner does it" }] };
    if (part === "unless" && !OF_NO_WORK.includes(id))
      return {
        title,
        check: (value) => {
          const facts = isObject(value) ? Object.keys(value) : [];
          const known = EXCEPTION_FACTS.filter((fact) => fact !== "risk" || RISK_KNOWN.includes(id));
          return isObject(value) &&
            facts.length &&
            facts.every(
              (f) =>
                (known as readonly string[]).includes(f) &&
                names(value[f], 20, /^[^\s,][^,]{0,99}$/) &&
                (value[f] as string[]).every((name) => given(f)?.includes(name) ?? true)
            )
            ? null
            : `Say which work, with a list for each: ${known.map((fact) => (given(fact) ? `${fact} (${given(fact)?.join(", ")})` : fact)).join("; ")}.`;
        },
        says: (value) =>
          `never code's for ${Object.entries(value as Record<string, string[]>)
            .map(([fact, of]) => `${fact === "path" ? "files under" : fact} ${of.join(" or ")}`)
            .join(", or ")}: the planner does those`,
      };
  }
  return Object.hasOwn(LOCKABLE, setting) ? (LOCKABLE[setting] as Lockable) : null;
}
export const LOCKABLE: Record<string, Lockable> = {
  "approval.mode": {
    title: "Who approves proposals",
    choices: [
      { value: "thresholds", says: "never the approver alone: past a size they're the operator's" },
      { value: "operator", says: "the operator approves every one" },
    ],
  },
  "approval.maxSize": {
    title: "The largest proposal an approver may approve",
    choices: (["S", "M", "L"] as const).map((value) => ({ value, says: `nothing larger than ${value} without the operator` })),
  },
  "approval.findings": { title: "Findings members file", choices: [{ value: "approver", says: "approved like proposals, not by the planner" }] },
  "approval.stakeholders": { title: "Work from a stakeholder's words", choices: [{ value: "operator", says: "always the operator's to approve" }] },
  "review.required": {
    title: "Whose work a reviewer passes before it merges",
    check: (value) =>
      list(value)?.length && list(value)?.every((v) => (REVIEWED_ROLES as readonly string[]).includes(v)) ? null : "Choose at least one role.",
    says: (value) => `every ${(value as string[]).join("'s and ")}'s`,
  },
  "security.audit": { title: "Known holes in packages", choices: [{ value: true, says: "checked after every merge" }] },
  "security.builtIn": {
    title: "The security reviewer's paths",
    choices: [{ value: true, says: "the factory's list always counts, on a team with a security reviewer" }],
  },
  models: {
    title: "Models",
    check: (value) => (names(value, 20, MODEL_ID) ? null : `Name at least one model: ${Object.keys(MODEL_ALIASES).join(", ")}, or a model's id.`),
    says: (value) => `only ${(value as string[]).map((v) => modelName(modelId(v))).join(", ")}`,
  },
  hosts: {
    title: "Hosts a team may reach from a shell",
    check: (value) => (names(value, 50, HOST) ? null : "Hosts such as api.example.com or *.example.com."),
    says: (value) => `only ${(value as string[]).join(", ")}, where a team lists them`,
  },
  "budget.daily": { title: "Spend a day", ...money("a day") },
  "budget.weekly": { title: "Spend a week", ...money("a week") },
};

// What's wrong with a lock, or null.
export function lockProblem(setting: string, value: unknown): string | null {
  const rule = lockable(setting);
  if (!rule) return `${setting} can't be locked: the factory doesn't hold teams to it.`;
  if (rule.choices) return rule.choices.some((c) => c.value === value) ? null : `${rule.title}: choose one of its values.`;
  return rule.check?.(value) ?? null;
}
export function lockWords(setting: string, value: unknown): { title: string; says: string } {
  const rule = lockProblem(setting, value) ? null : lockable(setting);
  if (!rule) return { title: setting, says: JSON.stringify(value) ?? "" };
  return { title: rule.title, says: rule.choices?.find((c) => c.value === value)?.says ?? rule.says?.(value) ?? String(value) };
}

// An organisation's locks, as the layer its teams stand on.
export const organisationLayer = (organisation: { name: string; locks: Record<string, { value: unknown; why: string }> }): Layer => {
  const good = Object.entries(organisation.locks).filter(([setting, lock]) => !lockProblem(setting, lock.value));
  return {
    name: "organisation",
    label: organisation.name,
    values: Object.fromEntries(good.map(([setting, lock]) => [setting, lock.value])),
    locks: Object.fromEntries(good.map(([setting, lock]) => [setting, { why: lock.why }])),
  };
};

// Why a team's own budget may not be what's asked, or null: one in dollars above what its organisation lets each team
// spend. One in shares of a subscription can't be compared until it's measured, so there the lock holds beside it.
export function budgetRefusal(
  organisation: { name: string; locks: Record<string, { value: unknown; why: string }> } | null,
  limits: { daily: number | null; weekly: number | null; unit?: "usd" | "subscription" }
): string | null {
  if (!organisation || limits.unit === "subscription") return null;
  const { values, locks } = organisationLayer(organisation);
  for (const [setting, asked, per] of [
    ["budget.daily", limits.daily, "a day"],
    ["budget.weekly", limits.weekly, "a week"],
  ] as const) {
    const most = values[setting];
    if (typeof most === "number" && asked !== null && asked > most)
      return `${organisation.name} lets each team spend at most $${most} ${per} (${locks?.[setting]?.why}): ask for less, or change it under its rules.`;
  }
  return null;
}

// A team's settings held to its locks: `raw` as the file has it with what's looser made as strict as the lock, and a
// line for each. `layers` are those under the team's own, the factory's defaults first.
export function heldTo(raw: Record<string, unknown>, layers: readonly Layer[]): { raw: Record<string, unknown>; said: string[] } {
  const own = settingsIn(raw);
  const settings = inForce([...layers, { name: "team", label: "team.json", values: own }]);
  const held = structuredClone(raw);
  const said: string[] = [];
  for (const [setting, s] of Object.entries(settings)) {
    if (!s.lock || same(s.value, own[setting] ?? defaultIn(layers, setting))) continue;
    // These are the watchdog's and the hand-off map's to hold; the file has no such keys.
    if (/^(budget|handoffs|models)\b/.test(setting)) continue;
    const path = setting.split(".");
    let at: Record<string, unknown> | null = held;
    for (const key of path.slice(0, -1)) {
      if (at === null || (at[key] !== undefined && !isObject(at[key]))) at = null;
      else at = (at[key] ??= {}) as Record<string, unknown>;
    }
    // A file whose own shape is wrong there is said by normalize, and stops the team as it always did.
    if (!at) continue;
    at[path.at(-1) as string] = s.value;
    if (own[setting] !== undefined && s.refused.some((r) => r.by.name === "team"))
      said.push(
        `${setting}: ${s.lock.by.label} holds it to ${JSON.stringify(s.value)} (${s.lock.why}), so team.json's ${JSON.stringify(own[setting])} isn't used`
      );
  }
  return { raw: held, said };
}
const defaultIn = (layers: readonly Layer[], setting: string): unknown =>
  layers.findLast((l) => !l.locks?.[setting] && l.values[setting] !== undefined)?.values[setting];
