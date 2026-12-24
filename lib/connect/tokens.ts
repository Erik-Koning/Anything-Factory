// The tokens an outside program shows to reach a team, over HTTP (web/app/api/v1) or MCP (a6g mcp): what each may do,
// on which teams, and until when. Only a token's hash is ever kept, so it's shown once, when it's made. Nothing that
// takes an authenticator's code on the site has a scope here. Pure: the web app and the CLI both read it.
import { createHash, randomBytes } from "node:crypto";

export const SCOPES = {
  read: "read the team's state, tasks, requests and questions",
  requests: "add requests",
  answers: "answer what waits on you, as you",
  control: "pause and resume the team",
  trail: "read the audit trail, to keep a copy of it elsewhere (your SIEM)",
} as const;
export type Scope = keyof typeof SCOPES;
export const isScope = (value: unknown): value is Scope => typeof value === "string" && Object.hasOwn(SCOPES, value);

export const MAX_DAYS = 90;
export const TOKEN = /^a6gt_[A-Za-z0-9_-]{43}$/;
export const makeToken = (): string => `a6gt_${randomBytes(32).toString("base64url")}`;
export const hashOf = (token: string): string => createHash("sha256").update(token).digest("hex");

export interface Grant {
  name: string;
  scopes: Scope[];
  teams: string[];
  expiresAt: string;
}

// Why a token can't be made as asked, or null.
export function grantProblem(ask: { name: string; scopes: readonly string[]; teams: readonly string[]; days: number }): string | null {
  if (!/^[A-Za-z0-9][\w .-]{0,39}$/.test(ask.name)) return "Give it a name of up to 40 letters, numbers, spaces and dashes, for what will use it.";
  if (!ask.scopes.length) return "Choose what it may do.";
  const unknown = ask.scopes.find((scope) => !isScope(scope));
  if (unknown !== undefined) return `There's no scope ${unknown}: ${Object.keys(SCOPES).join(", ")}.`;
  if (!ask.teams.length) return "Choose the teams it's for.";
  if (!Number.isInteger(ask.days) || ask.days < 1 || ask.days > MAX_DAYS) return `It lasts from 1 to ${MAX_DAYS} days.`;
  return null;
}

// Why this token may not do that now, or null: `gone` when it no longer works at all.
export function refusal(grant: Grant, ask: { scope: Scope; team: string | null }, now: number): { gone: boolean; why: string } | null {
  if (now >= Date.parse(grant.expiresAt)) return { gone: true, why: "this token has expired" };
  if (!grant.scopes.includes(ask.scope)) return { gone: false, why: `this token has no "${ask.scope}" scope` };
  if (ask.team !== null && !grant.teams.includes(ask.team)) return { gone: false, why: "this token isn't for that team" };
  return null;
}
