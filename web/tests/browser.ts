// A browser that has only the site's own HTTP to go by, for the tests: its cookies, an address of its own, and the way
// through an organisation's identity provider (tests/identity-provider.ts) and back; and an organisation's directory, as
// it speaks to the site (SCIM 2.0).
import assert from "node:assert/strict";
import { auth } from "../server/auth.ts";
import type { Provider } from "./identity-provider.ts";

export const BASE = "http://localhost:3100";

let addresses = 0;
export class Browser {
  readonly cookies = new Map<string, string>();
  readonly address = `198.51.100.${(addresses += 1)}`;
  async fetch(url: string, init: { json?: unknown; form?: Record<string, string>; origin?: string } = {}): Promise<Response> {
    const headers = new Headers({ origin: init.origin ?? BASE, "x-forwarded-for": this.address });
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; "));
    const body = init.json !== undefined ? JSON.stringify(init.json) : init.form ? new URLSearchParams(init.form).toString() : undefined;
    if (body !== undefined) headers.set("content-type", init.form ? "application/x-www-form-urlencoded" : "application/json");
    const response = await auth().handler(
      new Request(url, { method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body }) })
    );
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      if (pair.slice(at + 1) && !/max-age=0/i.test(line)) this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
      else this.cookies.delete(pair.slice(0, at));
    }
    return response;
  }
  async session(): Promise<{ session: { signOn?: string | null; secondFactor?: boolean }; user: { id: string; email: string } } | null> {
    return (await (await this.fetch(`${BASE}/api/auth/get-session`)).json()) as never;
  }
}
export const errorOf = (response: Response): string => new URL(response.headers.get("location") ?? "/", BASE).searchParams.get("error") ?? "";
export const start = async (browser: Browser, email: string): Promise<Response> =>
  browser.fetch(`${BASE}/api/auth/sign-in/sso`, { json: { email, callbackURL: "/", errorCallbackURL: "/sign-in" } });
export const startUrl = async (browser: Browser, email: string): Promise<string> => {
  const response = await start(browser, email);
  assert.equal(response.status, 200, await response.clone().text());
  return ((await response.json()) as { url: string }).url;
};
// Through the provider's page as `as`, and back.
export async function through(browser: Browser, provider: Provider, email: string, as = email): Promise<Response> {
  const url = new URL(await startUrl(browser, email));
  assert.equal(url.origin, provider.issuer);
  url.searchParams.set("as", as);
  const back = (await fetch(url, { redirect: "manual" })).headers.get("location") ?? "";
  return browser.fetch(back);
}

// --- A directory --------------------------------------------------------------------------------------------------------

export const SCIM = {
  user: "urn:ietf:params:scim:schemas:core:2.0:User",
  group: "urn:ietf:params:scim:schemas:core:2.0:Group",
  patch: "urn:ietf:params:scim:api:messages:2.0:PatchOp",
};
export const scim = async (
  key: string | null,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: Record<string, unknown> }> => {
  const response = await auth().handler(
    new Request(`${BASE}/api/auth/scim/v2${path}`, {
      method,
      headers: { "content-type": "application/scim+json", "x-forwarded-for": "203.0.113.9", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  );
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
};
export const scimPerson = (email: string, name: string, active = true) => ({
  schemas: [SCIM.user],
  userName: email,
  externalId: `x-${email}`,
  displayName: name,
  name: { formatted: name },
  emails: [{ value: email, primary: true }],
  active,
});
