// Small pieces every page uses: the result of an action, status chips, times. Server-only (the notices are signed).
import { createHmac, timingSafeEqual } from "node:crypto";
import type { ReactNode } from "react";
import { config } from "../server/config.ts";
import { NoticeToast } from "./notice-toast.tsx";

// A notice is signed with the app's secret, so a link someone else made can't put its own words in the notice box.
const signature = (kind: string, text: string): string =>
  createHmac("sha256", config().secret).update(`notice\n${kind}\n${text}`).digest("base64url").slice(0, 22);
const signed = (kind: string, text: string, sig: string): boolean => {
  const want = Buffer.from(signature(kind, text));
  const got = Buffer.from(sig);
  return got.length === want.length && timingSafeEqual(got, want);
};

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;
export const param = (value: string | string[] | undefined): string => (Array.isArray(value) ? (value[0] ?? "") : (value ?? ""));

// What an action that went to another page came back with (?ok=… or ?error=…), said once, as a toast
// (components/notice-toast.tsx): nothing on the page moves for it.
export async function Notice({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const sig = param(params["sig"]);
  const error = param(params["error"]).slice(0, 500);
  const ok = error ? "" : param(params["ok"]).slice(0, 300);
  if ((error && !signed("error", error, sig)) || (ok && !signed("ok", ok, sig))) return null;
  if (error) return <NoticeToast text={error} tone="error" />;
  if (ok) return <NoticeToast text={ok} tone="ok" />;
  return null;
}

// A state's colour says what it asks of you: red stops (blocked, rejected), amber holds (paused), green is done. A
// state in the ordinary run of work (active, proposed, a question, researching, new) says nothing in colour.
const TONE: Record<string, string> = {
  done: "ok",
  approved: "ok",
  promoted: "ok",
  built: "ok",
  complete: "ok",
  blocked: "warn",
  rejected: "warn",
  paused: "caution",
};
export function Chip({ children, tone }: { children: ReactNode; tone?: string }) {
  const text = typeof children === "string" ? children : "";
  const cls = tone ?? TONE[text] ?? "";
  return <span className={`chip ${cls}`.trim()}>{children}</span>;
}

// A team no Mac runs now (server/views.ts quietSince), beside its state; when it was last heard from is in its title.
export function QuietMark({ last }: { last: string | null }) {
  return (
    <span className="chip caution" title={last ? `Last heard from ${new Date(last).toUTCString()}` : "Never heard from"}>
      no Mac runs it
    </span>
  );
}

// What an answer to such a team does, where the operator answers it: waits.
export function QuietNote({ last }: { last: string | null }) {
  return (
    <p className="small quiet-note">
      {last ? (
        <>
          No Mac runs this team now (last heard from <Ago at={last} />)
        </>
      ) : (
        "No Mac has run this team yet"
      )}
      : an answer waits until one does.
    </p>
  );
}

// "3 min ago", from an ISO time; the exact time is in the element's title and datetime.
export function Ago({ at }: { at: string | null | undefined }) {
  if (!at) return <span className="muted">never</span>;
  const then = Date.parse(at);
  if (Number.isNaN(then)) return <span className="muted">unknown</span>;
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  const text =
    seconds < 60
      ? "just now"
      : seconds < 3600
        ? `${Math.round(seconds / 60)} min ago`
        : seconds < 86_400
          ? `${Math.round(seconds / 3600)} h ago`
          : `${Math.round(seconds / 86_400)} d ago`;
  return (
    <time dateTime={at} title={new Date(then).toUTCString()}>
      {text}
    </time>
  );
}

export const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// A path with ?ok= or ?error=, for an action's redirect.
export function withNotice(path: string, notice: { ok?: string; error?: string }): string {
  const query = new URLSearchParams();
  const error = notice.error?.slice(0, 500);
  const ok = notice.ok?.slice(0, 300);
  if (error) query.set("error", error);
  else if (ok) query.set("ok", ok);
  if (error || ok) query.set("sig", signature(error ? "error" : "ok", (error || ok) ?? ""));
  return `${path}?${query}`;
}
