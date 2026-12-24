"use server";
// An admin's own API tokens (server/api-tokens.ts): made with a code from their authenticator, since one acts for them
// without signing in, and revoked with a press.
import { refresh } from "next/cache";
import { grantProblem, type Scope } from "../../../../lib/connect/tokens.ts";
import type { ActionResult } from "../../../components/action-result.ts";
import { makeApiToken, MAX_TOKENS, revokeApiToken, tokensNotGranted } from "../../../server/api-tokens.ts";
import { notGranted } from "../../../server/db.ts";
import { allTeams } from "../../../server/factory.ts";
import { checkCode } from "../../../server/step-up.ts";
import { allowed, authHeaders, NotAllowed, record } from "../../../server/viewer.ts";

export interface TokenFormState {
  error: string | null;
  // The token, this once.
  token: string | null;
  // What was asked for, given back with a refusal: all but the code, which works once.
  name: string;
  scopes: string[];
  teams: string[];
  days: number;
}
const words = (form: FormData, key: string): string[] => form.getAll(key).filter((value): value is string => typeof value === "string");

export async function makeTokenAction(_previous: TokenFormState, form: FormData): Promise<TokenFormState> {
  const ask = { name: String(form.get("name") ?? "").trim(), scopes: words(form, "scope"), teams: words(form, "team"), days: Number(form.get("days")) };
  const again = (error: string): TokenFormState => ({ error, token: null, ...ask });
  try {
    const viewer = await allowed("api:tokens");
    const problem = grantProblem(ask);
    if (problem) return again(problem);
    const known = new Set((await allTeams()).map((t) => t.name));
    if (!ask.teams.every((team) => known.has(team))) return again("No such team.");
    const wrong = await checkCode(viewer.userId, String(form.get("code") ?? "").replace(/\s+/g, ""), await authHeaders());
    if (wrong) {
      await record(viewer, { action: "api-token.made", outcome: "failed", target: ask.name, detail: wrong });
      return again(wrong);
    }
    const token = await makeApiToken(viewer.userId, { ...ask, scopes: ask.scopes as Scope[] });
    if (!token) return again(`You have ${MAX_TOKENS} tokens, the most there may be: revoke one first.`);
    await record(viewer, {
      action: "api-token.made",
      outcome: "ok",
      target: ask.name,
      detail: `${ask.scopes.join(", ")} on ${ask.teams.join(", ")}, for ${ask.days} days`,
    });
    refresh();
    return { error: null, token, name: "", scopes: ["read"], teams: [], days: 30 };
  } catch (error) {
    if (error instanceof NotAllowed) return again(error.message);
    console.error(error);
    if (notGranted(error)) return again(tokensNotGranted());
    return again("Something went wrong; try again.");
  }
}

export async function revokeTokenAction(form: FormData): Promise<ActionResult> {
  let result: ActionResult;
  try {
    const viewer = await allowed("api:tokens");
    const name = await revokeApiToken(viewer.userId, String(form.get("id") ?? ""));
    if (name) await record(viewer, { action: "api-token.revoked", outcome: "ok", target: name });
    result = name ? { ok: `${name} is revoked: its next call is refused.` } : { error: "That token is gone already." };
  } catch (error) {
    if (!(error instanceof NotAllowed)) console.error(error);
    result = { error: error instanceof NotAllowed ? error.message : "Something went wrong; try again." };
  }
  refresh();
  return result;
}
