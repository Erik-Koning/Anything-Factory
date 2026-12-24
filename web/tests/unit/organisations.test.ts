// Who may see and do what where there are organisations (server/access.ts over lib/tasks/organisation.ts), and that
// every page, server action and API route in the app asks before it reads or writes: the list is the file tree, so a
// new one without a check fails here. tests/e2e/isolation.spec.ts walks the same list in the built app.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, test } from "node:test";
import { changed, newOrganisation, type Organisation, type Right, RIGHTS } from "../../../lib/tasks/organisation.ts";
import {
  type Ability,
  accessOf,
  can,
  canIn,
  decides,
  deletes,
  holds,
  isGiveable,
  mayGive,
  mayGiveRight,
  mayLinkMachines,
  nearestRole,
  ORGANISATION_ABILITIES,
  roleIn,
  runs,
  runsTeam,
  seesRules,
  TEAM_ABILITIES,
  type Viewer,
  visibleMachines,
  visibleOrganisations,
  visibleTeams,
} from "../../server/access.ts";

const T = "2026-12-01T00:00:00.000Z";
const acme = changed(
  newOrganisation("acme", "Acme", T),
  (o) => {
    o.teams = ["shop", "blog"];
    o.roles = { auditor: { name: "Auditor", abilities: ["decisions:read", "audit:read", "machines:all", "nonsense"] } };
    o.people = { boss: "admin", eye: "auditor", hr: "helper", dev: "contributor" };
    o.roles["helper"] = { name: "Helper", abilities: ["people:manage", "team:board"] };
    o.groups = { design: { name: "Design", people: ["dev"], teams: ["blog"], role: "member", budget: null } };
  },
  T
);
const other = changed(
  newOrganisation("other", "Other", T),
  (o) => {
    o.teams = ["elsewhere"];
    o.people = { rival: "admin" };
  },
  T
);
const viewer = (userId: string, rows: { team: string; role: string }[] = [], above: Organisation[] = [acme, other]): Viewer => ({
  userId,
  admin: false,
  secondFactor: true,
  twoFactor: false,
  ipConfirmed: true,
  ipCheck: true,
  authenticatorDue: false,
  ...accessOf(userId, rows, above),
});
const everything = [...Object.keys(TEAM_ABILITIES), ...Object.keys(ORGANISATION_ABILITIES)] as Ability[];

describe("organisations", () => {
  test("with none, access is what a person's roles on their teams give, and says nothing of organisations", () => {
    const alone = accessOf("dev", [{ team: "shop", role: "member" }], []);
    assert.deepEqual(alone, { teams: { shop: "member" } });
  });

  test("an organisation's admin does everything on its teams, and nothing on another's or across the installation", () => {
    const boss = viewer("boss");
    for (const ability of Object.keys(TEAM_ABILITIES) as Ability[]) {
      assert.ok(can(boss, ability, "shop"), ability);
      assert.ok(!can(boss, ability, "elsewhere"), ability);
      assert.ok(!can(boss, ability), `${ability} is no one's everywhere`);
    }
    for (const ability of Object.keys(ORGANISATION_ABILITIES) as Ability[]) {
      assert.ok(canIn(boss, ability, "acme"), ability);
      assert.ok(!canIn(boss, ability, "other"), ability);
      assert.ok(!can(boss, ability), `${ability}: the installation's page isn't theirs`);
      assert.ok(!can(boss, ability, "shop"), `${ability} isn't a team's`);
    }
    for (const ability of ["machines:all", "projects:start", "organisations:all"] as Ability[])
      assert.ok(!can(boss, ability) && !can(boss, ability, "shop"));
    assert.deepEqual(visibleTeams(boss, ["shop", "blog", "elsewhere"]), ["shop", "blog"]);
    assert.deepEqual(
      visibleOrganisations(boss, [acme, other]).map((o) => o.id),
      ["acme"]
    );
    assert.equal(roleIn(boss, "shop"), "admin");
    assert.equal(roleIn(boss, "elsewhere"), null);
    assert.deepEqual(visibleMachines(boss, [{ userId: "rival" }]), []);
  });

  test("another organisation's admin finds nothing here", () => {
    const rival = viewer("rival");
    for (const ability of everything) assert.ok(!can(rival, ability, "shop") && !canIn(rival, ability, "acme"), ability);
  });

  test("a role an organisation defines allows what it lists of what can be given, and a team's overview with it", () => {
    const eye = viewer("eye");
    assert.ok(can(eye, "decisions:read", "shop") && can(eye, "team:overview", "shop"));
    assert.ok(!can(eye, "team:board", "shop") && !can(eye, "machines:all"));
    assert.ok(canIn(eye, "audit:read", "acme") && !canIn(eye, "people:manage", "acme"));
    assert.equal(roleIn(eye, "shop"), "Auditor");
    assert.ok(!isGiveable("machines:all") && !isGiveable("projects:start") && !isGiveable("organisations:all"));
  });

  test("a group's role is on its own teams, beside the person's role on them all", () => {
    const dev = viewer("dev");
    assert.ok(can(dev, "team:board", "blog") && !can(dev, "team:board", "shop") && can(dev, "requests:send", "shop"));
    assert.equal(roleIn(dev, "blog"), "member");
    assert.equal(roleIn(dev, "shop"), "contributor");
    assert.equal(nearestRole(dev, "blog"), "member");
    assert.ok(mayLinkMachines(dev) && runsTeam(dev, "blog") && !runsTeam(dev, "shop") && !runsTeam(dev, "elsewhere"));
  });

  test("a session that still owes a step may do nothing, whatever its organisation gives", () => {
    const pending = { ...viewer("boss"), ipConfirmed: false };
    for (const ability of everything) assert.ok(!can(pending, ability, "shop") && !canIn(pending, ability, "acme"), ability);
    assert.deepEqual(visibleOrganisations(pending, [acme]), []);
  });

  test("nobody gives a role that allows more than they may do themselves", () => {
    const hr = viewer("hr");
    assert.ok(mayGive(hr, acme, "helper") && mayGive(hr, acme, null));
    assert.ok(!mayGive(hr, acme, "admin") && !mayGive(hr, acme, "auditor"));
    assert.ok(mayGive(viewer("boss"), acme, "admin"));
    assert.ok(!mayGive(viewer("boss"), other, "contributor"));
    assert.ok(!mayGive(viewer("dev"), acme, null), "someone who doesn't manage people gives none");
  });
});

describe("rights an organisation names holders for", () => {
  const rule = (people: string[], two = false) => ({ people, groups: [], two, since: "" });
  const named = changed(
    acme,
    (o) => {
      o.people["rel"] = "contributor";
      o.rights = { allow: rule(["rel"]), secret: rule(["rel", "boss"], true), rules: { ...rule([], true), anyone: true } };
    },
    T
  );
  const at = (userId: string, admin = false) => ({ ...viewer(userId, [], [named, other]), admin });

  test("only those named hold it, the installation's admin among the rest, and it opens the team's pages to them", () => {
    const rel = at("rel");
    assert.ok(holds(rel, "allow", "shop") && holds(rel, "secret", "shop") && !holds(rel, "proposals", "shop"));
    assert.ok(can(rel, "team:board", "shop") && !can(rel, "team:control", "shop"), "they see the work it's about, and run nothing");
    assert.ok(decides(rel, "shop"), "what waits there may be theirs");
    const boss = at("boss");
    assert.ok(!holds(boss, "allow", "shop") && holds(boss, "secret", "blog") && holds(boss, "proposals", "shop"));
    const operator = at("operator", true);
    assert.ok(!holds(operator, "allow", "shop") && !holds(operator, "secret", "shop"), "the installation's admin isn't one of them");
    assert.ok(holds(operator, "proposals", "shop") && holds(operator, "allow", "elsewhere"));
  });

  test("asking for two of whoever may names nobody: it's still theirs by their role", () => {
    assert.ok(holds(at("boss"), "rules", "shop") && holds(at("operator", true), "rules", "shop") && !holds(at("rel"), "rules", "shop"));
  });

  test("with none named, a right is whoever's role has it, as ever", () => {
    const plain = { ...viewer("m", [{ team: "shop", role: "member" }], []) };
    for (const right of Object.keys(RIGHTS) as Right[]) {
      assert.ok(holds({ ...plain, admin: true }, right, "shop"), right);
      assert.ok(!holds(plain, right, "shop") && !holds(null, right, "shop"), right);
    }
    assert.ok(!deletes(plain, "shop") && !runs(plain, "shop") && !seesRules(plain, "shop") && !decides(plain, "shop"));
  });

  test("nobody says who holds a right they couldn't hold themselves", () => {
    const o = changed(acme, (d) => (d.roles["clerk"] = { name: "Clerk", abilities: ["organisation:manage", "proposals:decide"] }), T);
    const withClerk = changed(o, (d) => (d.people["cl"] = "clerk"), T);
    const clerk = viewer("cl", [], [withClerk]);
    assert.ok(mayGiveRight(clerk, withClerk, "proposals") && !mayGiveRight(clerk, withClerk, "secret"));
    assert.ok(mayGiveRight(viewer("boss"), acme, "secret") && !mayGiveRight(viewer("eye"), acme, "secret"));
  });
});

// --- The file tree -------------------------------------------------------------------------------------------------

const APP = resolve(import.meta.dirname, "../../app");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [relative(APP, path)];
  });
const read = (file: string): string => readFileSync(join(APP, file), "utf8");
const tree = files(APP);

// What asks whether a person may: each ends in access.ts.
const PAGE_GATES = /\b(teamFor|organisationFor)\(|\bcan\(viewer, "[\w:]+"\)\) notFound\(\)/;
const ACTION_GATES = /\ballowed(In|Right|ToStop)?\(|\bwithin\(|\bbyAdmin\(|\brun\(|\baskWaiting\(/;

// The pages that show only what's the person's own, or are for someone who isn't signed in yet; each with why.
const OPEN_PAGES: Record<string, string> = {
  "page.tsx": "the teams they've a role on (roleIn)",
  "approvals/page.tsx": "what waits on a right they hold (asksFor)",
  "sign-on/page.tsx": "a session that must still come through its organisation",
  "inbox/page.tsx": "the teams they decide for (can, per team)",
  "machines/page.tsx": "their own machines (visibleMachines)",
  "status/page.tsx": "the teams and machines they see (visibleTeams, visibleMachines)",
  "machines/link/page.tsx": "a code they type, for their own account",
  "subscriptions/page.tsx": "their own machines' (visibleMachines)",
  "organisation/page.tsx": "the organisations they've a part in (visibleOrganisations)",
  "account/page.tsx": "their own account",
  "account/notifications/page.tsx": "their own settings",
  "sign-in/page.tsx": "for anyone",
  "sign-in/confirm/page.tsx": "for whoever holds the emailed link",
  "sign-in/confirm/done/page.tsx": "says only that it worked",
  "sign-up/page.tsx": "for anyone",
  "sign-up/confirmed/page.tsx": "says only that it worked",
  "forgot-password/page.tsx": "for anyone",
  "reset-password/page.tsx": "for whoever holds the emailed link",
  "reset-password/done/page.tsx": "says only that it worked",
  "second-factor/page.tsx": "their own session",
  "confirm-sign-in/page.tsx": "their own session",
  "welcome/page.tsx": "their own account",
};
// The actions on one's own account, session or machine: none names anyone or anything else's.
const OWN_ACTIONS: Record<string, string> = {
  "account/actions.ts": "their own account",
  "account/notifications/actions.ts": "their own settings",
  "confirm-sign-in/actions.ts": "their own session",
  "machines/actions.ts": "their own machines (machines:all for anyone's)",
  "reset-password/actions.ts": "whoever holds the emailed link",
  "second-factor/actions.ts": "their own session",
  "sign-on/actions.ts": "their own account",
  "sign-in/confirm/actions.ts": "whoever holds the emailed link",
  "welcome/actions.ts": "their own account",
};
const OPEN_ROUTES: Record<string, string> = {
  "api/auth/[...all]/route.ts": "Better Auth's, which asks for itself (server/auth.ts)",
  "api/health/route.ts": "says it's up",
  "api/health/deep/route.ts": "says it's up",
  "api/machines/link/route.ts": "a machine asking for a code",
  "api/machines/token/route.ts": "a machine with its code",
  "api/machines/self/route.ts": "a machine with its own token",
  "api/machines/report/route.ts": "a machine with its own token",
  "api/sign-in/step/route.ts": "their own session",
  "api/v1/[...path]/route.ts": "an admin's own token, for what its person may do on that team now (server/api-v1.ts)",
  "organisation/[org]/audit/export/route.ts": "whoever may read the organisation's trail (organisationFor)",
  "organisation/[org]/data/export/route.ts": "whoever manages the organisation (organisationFor)",
};

// Each exported function of a file, by name, with its text.
const exported = (source: string): [string, string][] =>
  source
    .split(/^(?=export (?:default )?async function )/m)
    .slice(1)
    .map((part) => [/function (\w+)/.exec(part)?.[1] ?? "", part]);

describe("every page, action and API route asks who may", () => {
  test("each page is a team's, an organisation's, an admin's, or only the person's own", () => {
    const pages = tree.filter((f) => /(^|\/)page\.tsx$/.test(f));
    assert.ok(pages.length >= 30);
    assert.deepEqual(
      pages.filter((f) => !PAGE_GATES.test(read(f)) && !Object.hasOwn(OPEN_PAGES, f)),
      [],
      "a page that asks nobody: teamFor, organisationFor or can(viewer, …) notFound(), or say in OPEN_PAGES why it needn't"
    );
    // A team's page shows nothing before teamFor, whatever else it does.
    assert.deepEqual(
      pages.filter((f) => f.startsWith("t/") && !read(f).includes("teamFor(") && !/redirect\(/.test(read(f))),
      []
    );
    assert.deepEqual(
      pages.filter((f) => f.startsWith("organisation/[") && !read(f).includes("organisationFor(")),
      []
    );
  });

  test("each server action checks before it does anything", () => {
    const actions = tree.filter((f) => /\.tsx?$/.test(f) && /^"use server";/m.test(read(f)));
    assert.ok(actions.length >= 12);
    const bare = actions.flatMap((f) =>
      Object.hasOwn(OWN_ACTIONS, f)
        ? []
        : exported(read(f))
            .filter(([, body]) => !ACTION_GATES.test(body))
            .map(([name]) => `${f} ${name}`)
    );
    assert.deepEqual(bare, [], "an action that asks nobody: allowed or allowedIn (server/viewer.ts), or say in OWN_ACTIONS why it needn't");
  });

  test("each API route is a machine's own, a session's own, or Better Auth's", () => {
    assert.deepEqual(
      tree.filter((f) => /(^|\/)route\.tsx?$/.test(f) && !Object.hasOwn(OPEN_ROUTES, f)),
      [],
      "a new route: say in OPEN_ROUTES how it asks"
    );
  });

  test("what's listed as open is there", () => {
    assert.deepEqual(
      [...Object.keys(OPEN_PAGES), ...Object.keys(OWN_ACTIONS), ...Object.keys(OPEN_ROUTES)].filter((f) => !tree.includes(f)),
      []
    );
  });
});
