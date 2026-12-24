// The site's own server actions and pages, called as a browser's request would call them, over the real code and a
// throwaway MongoDB: so a test asks what someone can do with a form, not only what a function under it does. Next's part
// (the request's headers, redirects, refreshes, the TSX) is stood in for here, in plain Node.
//
// Import this and types; get the app's own modules through `site()`, which loads them once the stand-ins are there.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import type { ReactNode } from "react";
import { ROOT_USER, siteUser } from "./older-grants.ts";
import type { ActionResult } from "../components/action-result.ts";
import { BASE } from "./browser.ts";

// --- Next's part --------------------------------------------------------------------------------------------------------

interface Sent {
  headers: Headers;
  jar: { toString(): string };
}
const request = new AsyncLocalStorage<Sent>();
class Redirected extends Error {
  readonly to: string;
  constructor(to: string) {
    super(`NEXT_REDIRECT ${to}`);
    this.to = to;
  }
}
const later: Promise<unknown>[] = [];
const standIns = {
  request: () => request.getStore() ?? { headers: new Headers(), jar: { toString: () => "" } },
  redirect: (to: string) => {
    throw new Redirected(decodeURIComponent(to));
  },
  after: (work: unknown) => {
    const done = typeof work === "function" ? Promise.resolve().then(work as () => unknown) : Promise.resolve(work);
    later.push(done.catch(() => {}));
  },
};
(globalThis as typeof globalThis & { a6gStandIns?: typeof standIns }).a6gStandIns = standIns;
const STAND_IN: Record<string, string> = {
  "server-only": "export {};",
  "next/headers":
    "const its = () => globalThis.a6gStandIns.request(); export const headers = async () => its().headers; export const cookies = async () => its().jar;",
  "next/cache": "export const refresh = () => {}; export const revalidatePath = () => {};",
  "next/navigation": `export const redirect = globalThis.a6gStandIns.redirect;
    export const notFound = () => { throw new Error("NOT_FOUND"); };
    export const usePathname = () => "/"; export const useRouter = () => ({ refresh() {}, replace() {}, push() {} }); export const useSearchParams = () => new URLSearchParams();`,
  "next/server": "export const after = globalThis.a6gStandIns.after;",
  "next/link":
    'import { createElement } from "react"; export default ({ href, children, prefetch, ...rest }) => createElement("a", { href: String(href), ...rest }, children);',
};
const require = createRequire(import.meta.url);
// Next's own compiler, since Node strips types and leaves TSX alone.
const { loadBindings } = require("next/dist/build/swc/index.js") as {
  loadBindings(): Promise<{ transformSync(source: string, options: object): { code: string } }>;
};
const compiler = await loadBindings();
const compiled = (path: string): string =>
  compiler.transformSync(readFileSync(path, "utf8"), {
    filename: path,
    jsc: { parser: { syntax: "typescript", tsx: true }, target: "es2022", transform: { react: { runtime: "automatic" } } },
    module: { type: "es6" },
  }).code;
registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(STAND_IN, specifier) && !(context.parentURL ?? "").includes("/node_modules/"))
      // Beside this file, so what a stand-in imports is found from here.
      return { url: `${import.meta.url}?stand-in=${encodeURIComponent(specifier)}`, shortCircuit: true, format: "module" };
    return next(specifier, context);
  },
  load(url, context, next) {
    const standIn = new URL(url).searchParams.get("stand-in");
    if (standIn) return { format: "module", shortCircuit: true, source: STAND_IN[standIn] ?? "" };
    if (!url.endsWith(".tsx")) return next(url, context);
    return { format: "module", shortCircuit: true, source: compiled(fileURLToPath(url)) };
  },
});

// --- The app, over its own databases -------------------------------------------------------------------------------------

const load = async () => ({
  ...(await import("../server/auth.ts")),
  ...(await import("../server/db.ts")),
  ...(await import("../server/organisations.ts")),
  factory: await import("../server/factory.ts"),
  viewer: await import("../server/viewer.ts"),
  approvals: await import("../server/approvals.ts"),
  people: await import("../server/people.ts"),
  signOn: await import("../server/sign-on.ts"),
  provider: await import("../server/sign-on-provider.ts"),
  records: await import("../server/records.ts"),
  trail: await import("../server/trail.ts"),
  organisationActions: await import("../app/organisation/actions.ts"),
  accessActions: await import("../app/organisation/[org]/access/actions.ts"),
  signOnActions: await import("../app/organisation/[org]/sign-on/actions.ts"),
  dataActions: await import("../app/organisation/[org]/data/actions.ts"),
  dataExport: await import("../app/organisation/[org]/data/export/route.ts"),
  approvalActions: await import("../app/approvals/actions.ts"),
  teamActions: await import("../app/t/[team]/actions.ts"),
});
export type Site = Awaited<ReturnType<typeof load>>;

let database: MongoMemoryReplSet | null = null;
let loaded: Site | null = null;
// What the site said in its log.
export const log: string[] = [];
// The emails it sent: its email service is stood in for below, so none leaves this machine.
export const mail: { to: string; subject: string; text: string }[] = [];
const postbox = (reach: typeof fetch): typeof fetch =>
  async function (input, init) {
    if (!String(input instanceof Request ? input.url : input).startsWith("https://api.resend.com/")) return reach(input, init);
    const { to, subject, text } = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; text: string };
    mail.push({ to: [to].flat().join(", "), subject, text });
    return Response.json({ id: "sent" });
  };

// Leaves the site's database user what it had before there were organisations (older-grants.ts); for a `guarded` site.
export let narrow: () => Promise<void> = () => assert.fail("start the site guarded first");
export async function site(settings: Record<string, string> = {}, { guarded = false } = {}): Promise<Site> {
  if (loaded) return loaded;
  const binary = process.env.MONGOMS_SYSTEM_BINARY ?? join(homedir(), ".cache/mongodb-binaries/mongod-arm64-darwin-8.2.6");
  if (!existsSync(binary)) throw new Error(`no mongod at ${binary}: set MONGOMS_SYSTEM_BINARY to a cached mongod binary`);
  database = await MongoMemoryReplSet.create({
    binary: { systemBinary: binary, version: "8.2.6" },
    replSet: { count: 1, storageEngine: "wiredTiger", ...(guarded ? { auth: { enable: true, ...ROOT_USER } } : {}) },
  });
  let uri = database.getUri();
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\//, "these tests only ever run against the throwaway MongoDB on this machine");
  if (guarded) ({ uri, narrow } = await siteUser(uri));
  Object.assign(process.env, {
    MONGODB_URI: uri,
    A6G_DATABASE: "a6g",
    AUTH_DATABASE: "a6g_web",
    BETTER_AUTH_SECRET: "a-secret-for-these-tests-alone-0123456789",
    BETTER_AUTH_URL: BASE,
    BETTER_AUTH_TELEMETRY: "0",
    RESEND_API_KEY: "re_nothing_of_the_kind",
    ...settings,
  });
  mock.method(globalThis, "fetch", postbox(globalThis.fetch));
  for (const level of ["info", "warn", "error"] as const) mock.method(console, level, (...said: unknown[]) => void log.push(said.map(String).join(" ")));
  return (loaded = await load());
}
export async function closeSite(): Promise<void> {
  mock.restoreAll();
  await loaded?.closeMongo();
  await database?.stop();
}
const app = (): Site => loaded ?? assert.fail("call site() first");

// --- Its people ----------------------------------------------------------------------------------------------------------

export interface Someone {
  id: string;
  email: string;
  // Their session's, on a machine of their own.
  headers: Headers;
  code: () => string;
}
// Someone with an account, an authenticator, and a session that owes nothing.
export async function someone(email: string, { admin = false } = {}): Promise<Someone> {
  const { totpCode } = await import("../server/totp.ts");
  const { createAdmin } = await import("../server/bootstrap.ts");
  const { auth } = app();
  const name = email.split("@")[0] ?? email;
  let uri: string;
  if (admin) uri = (await createAdmin({ email, name })).totpURI;
  else {
    const password = "a-long-enough-password-0";
    await auth().api.createUser({ body: { email, password, name, role: "user", data: { emailVerified: true } } });
    const first = await auth().api.signInEmail({ body: { email, password }, returnHeaders: true });
    const cookie = first.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const enrolled = await auth().api.enableTwoFactor({ body: { password }, headers: new Headers({ cookie }) });
    uri = "totpURI" in enrolled ? enrolled.totpURI : assert.fail("no authenticator");
    await auth().api.verifyTOTP({ body: { code: totpCode(uri) }, headers: new Headers({ cookie }) });
  }
  const found = await (await auth().$context).internalAdapter.findUserByEmail(email);
  const id = found?.user.id ?? assert.fail(`no account for ${email}`);
  return { id, email, headers: await sessionFor(id), code: () => totpCode(uri) };
}
let addresses = 0;
export async function sessionFor(userId: string, more: Record<string, unknown> = {}): Promise<Headers> {
  const { auth, authDb } = app();
  const context = await auth().$context;
  const { token } = await context.internalAdapter.createSession(userId);
  await authDb()
    .collection("session")
    .updateOne({ token }, { $set: { secondFactor: true, keepDays: 30, ...more } });
  const { makeSignature } = await import("better-auth/crypto");
  const cookie = `${context.authCookies.sessionToken.name}=${encodeURIComponent(`${token}.${await makeSignature(token, context.secret)}`)}`;
  return new Headers({ cookie, "x-forwarded-for": `203.0.113.${(addresses += 1)}`, "user-agent": "a test" });
}

// --- What they do --------------------------------------------------------------------------------------------------------

export type Fields = Record<string, string | string[]>;
export function formOf(fields: Fields): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const one of [value].flat()) form.append(name, one);
  return form;
}
export function as<T>(who: Someone | Headers | null, work: () => T): T {
  const headers = who instanceof Headers ? who : (who?.headers ?? new Headers());
  return request.run({ headers, jar: { toString: () => headers.get("cookie") ?? "" } }, work);
}
type Said = ActionResult & { redirected?: string };
const settled = async <T>(work: () => Promise<T>): Promise<T | { redirected: string }> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Redirected) return { redirected: error.to };
    throw error;
  } finally {
    await Promise.all(later.splice(0));
  }
};
// `who` sends the form to the action, with their code when it says `code: true`.
export async function send(who: Someone, action: (form: FormData) => Promise<ActionResult>, fields: Fields & { code?: string }): Promise<Said> {
  return as(who, () => settled(() => action(formOf(fields))));
}
// The same for an action that's given the form's last state.
export async function sendOver<S>(who: Someone, action: (before: S, form: FormData) => Promise<S>, before: S, fields: Fields): Promise<S> {
  return as(who, () => settled(() => action(before, formOf(fields)))) as Promise<S>;
}
export const viewerOf = async (who: Someone | Headers) => (await as(who, () => app().viewer.getViewer())) ?? assert.fail("nobody is signed in");

// A page as its reader gets it: its words and fields, without the markup.
export async function page(who: Someone, module: { default: (props: never) => Promise<ReactNode> }, props: Record<string, unknown>): Promise<string> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  return renderToStaticMarkup(await as(who, () => module.default(props as never)));
}
export const wordsOf = (html: string): string =>
  html
    .replace(/<script>.*?<\/script>/gs, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

// --- A team, and an organisation around it -----------------------------------------------------------------------------------

export async function teamAt(name: string, more: Record<string, unknown> = {}): Promise<void> {
  await app()
    .graphDb()
    .collection<{ _id: string }>("teams")
    .insertOne({
      _id: name,
      name,
      title: name,
      mode: "cycles",
      levels: 5,
      roles: ["planner", "approver", "builder"],
      approval: { mode: "thresholds", maxSize: "M", findings: "planner", stakeholders: "operator" },
      publishedAt: new Date(Date.now() - 86_400_000).toISOString(),
      status: { at: new Date().toISOString(), factory: "0.9.0", untilReset: true, held: {} },
      ...more,
    } as never);
}
