// Signing what goes out, and checking what comes in, by each sender's own published scheme. Pure: no clock, no files.
//
//   a6g, gitlab  Standard Webhooks (standardwebhooks.com): v1,<base64 HMAC-SHA256 of id.timestamp.body>
//   github       X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the body>
//   jira         X-Hub-Signature: sha256=<hex>, and a timestamp (ms) in the signed body
//   linear       Linear-Signature: <hex>, and webhookTimestamp (ms) in the signed body
//   slack        X-Slack-Signature: v0=<hex HMAC-SHA256 of v0:timestamp:body>
//   sentry       Sentry-Hook-Signature: <hex HMAC-SHA256 of the body>, and a time beside it that isn't signed
//   teams        Authorization: HMAC <base64>, the key base64-decoded, and a timestamp in the signed body
//
// GitHub and Sentry sign no time, so an old event of theirs can't be told by its age: the intake knows it by its words
// (intake.ts). Sentry's time is looked at all the same: a wrong one says something is off, a right one proves nothing.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SOURCES = ["a6g", "github", "gitlab", "jira", "linear", "sentry", "slack", "teams"] as const;
export type Source = (typeof SOURCES)[number];
export const isSource = (value: unknown): value is Source => typeof value === "string" && (SOURCES as readonly string[]).includes(value);

// How old (or how far ahead) a signed time may be. Jira sends an event again for over an hour when it wasn't taken.
const TOLERANCE_MS: Record<Source, number> = {
  a6g: 300_000,
  gitlab: 300_000,
  slack: 300_000,
  teams: 300_000,
  linear: 60_000,
  jira: 7_200_000,
  github: Number.POSITIVE_INFINITY,
  sentry: 3_600_000,
};

export const makeSecret = (): string => `whsec_${randomBytes(32).toString("base64")}`;
const keyBytes = (secret: string): Buffer => Buffer.from(secret.replace(/^whsec_/, ""), "base64");

const hmac = (key: string | Buffer, content: string | Buffer): Buffer => createHmac("sha256", key).update(content).digest();
const same = (a: string, b: string): boolean => {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
};

// Standard Webhooks' headers for a message: the id stays the same when it's sent again, the time doesn't.
export function signedHeaders(secret: string, id: string, body: string, now: number): Record<string, string> {
  const timestamp = String(Math.floor(now / 1000));
  return {
    "webhook-id": id,
    "webhook-timestamp": timestamp,
    "webhook-signature": `v1,${hmac(keyBytes(secret), `${id}.${timestamp}.${body}`).toString("base64")}`,
  };
}

// Our own word that something is as we kept it, by the key it came with, which only its sender and this machine have. In
// a shape no sender signs, so neither can stand for the other.
export const sealed = (secret: string, team: string, kept: object): string =>
  hmac(secret, `a6g kept\n${team}\n${JSON.stringify(Object.entries(kept).sort(([a], [b]) => (a < b ? -1 : 1)))}`).toString("hex");

export type Checked = { ok: true; key: string } | { ok: false; why: string };
const bodyTime = (body: Buffer, field: string): number => {
  try {
    const value = (JSON.parse(body.toString("utf8")) as Record<string, unknown>)[field];
    return typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
  } catch {
    return Number.NaN;
  }
};

// Whether `body` came from who holds `secret`, now. `key` names what was signed, the same each time it's sent, so the
// intake takes it once; it never rests on a header the signature doesn't cover.
export function checkSignature(source: Source, secret: string, headers: Record<string, string | undefined>, body: Buffer, now: number): Checked {
  const header = (name: string): string => headers[name.toLowerCase()] ?? "";
  const forged: Checked = { ok: false, why: "the signature doesn't match" };
  let at = Number.NaN;
  let unique: string;
  switch (source) {
    case "a6g":
    case "gitlab": {
      const [id, timestamp, given] = [header("webhook-id"), header("webhook-timestamp"), header("webhook-signature")];
      if (!id || !timestamp || !given) return { ok: false, why: "it isn't signed" };
      const expected = hmac(keyBytes(secret), Buffer.concat([Buffer.from(`${id}.${timestamp}.`), body])).toString("base64");
      if (!given.split(" ").some((one) => one.startsWith("v1,") && same(one.slice(3), expected))) return forged;
      at = /^\d+$/.test(timestamp) ? Number(timestamp) * 1000 : Number.NaN;
      unique = id;
      break;
    }
    case "slack": {
      const [timestamp, given] = [header("x-slack-request-timestamp"), header("x-slack-signature")];
      if (!timestamp || !given) return { ok: false, why: "it isn't signed" };
      const expected = `v0=${hmac(secret, Buffer.concat([Buffer.from(`v0:${timestamp}:`), body])).toString("hex")}`;
      if (!same(given, expected)) return forged;
      at = /^\d+$/.test(timestamp) ? Number(timestamp) * 1000 : Number.NaN;
      unique = expected;
      break;
    }
    case "teams": {
      const given = /^HMAC (\S+)$/i.exec(header("authorization"))?.[1];
      if (!given) return { ok: false, why: "it isn't signed" };
      if (!same(given, hmac(Buffer.from(secret, "base64"), body).toString("base64"))) return forged;
      at = bodyTime(body, "timestamp");
      unique = given;
      break;
    }
    case "sentry": {
      const [timestamp, given] = [header("sentry-hook-timestamp"), header("sentry-hook-signature")];
      if (!given) return { ok: false, why: "it isn't signed" };
      const expected = hmac(secret, body).toString("hex");
      if (!same(given, expected)) return forged;
      at = /^\d+$/.test(timestamp) ? Number(timestamp) * (timestamp.length > 11 ? 1 : 1000) : Number.NaN;
      unique = expected;
      break;
    }
    default: {
      const name = source === "github" ? "x-hub-signature-256" : source === "jira" ? "x-hub-signature" : "linear-signature";
      const given = header(name);
      if (!given) return { ok: false, why: "it isn't signed" };
      const hex = hmac(secret, body).toString("hex");
      if (!same(given, source === "linear" ? hex : `sha256=${hex}`)) return forged;
      if (source !== "github") at = bodyTime(body, source === "jira" ? "timestamp" : "webhookTimestamp");
      unique = hex;
    }
  }
  if (Number.isFinite(TOLERANCE_MS[source])) {
    if (Number.isNaN(at)) return { ok: false, why: "it doesn't say when it was sent" };
    if (Math.abs(now - at) > TOLERANCE_MS[source]) return { ok: false, why: "it's too old, or its time is ahead of this machine's" };
  }
  return { ok: true, key: createHash("sha256").update(`${source}\n${unique}`).digest("hex") };
}
