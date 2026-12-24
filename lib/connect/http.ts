// One HTTP request to a service a team is connected to: a time limit, no redirect followed, an answer read only up to a
// size, and what went wrong said without the address's query, which can hold a key.
import { PACKAGE } from "../paths.ts";
import { quoted } from "../untrusted.ts";

const MAX_ANSWER = 8 * 1024 * 1024;
export const AGENT = `a6g/${PACKAGE.version}`;

export interface Answer {
  // 0 when nothing answered.
  status: number;
  ok: boolean;
  text: string;
  headers: Headers;
  // What went wrong, in words; "" when nothing did.
  problem: string;
}

export async function call(
  url: string,
  { method = "GET", headers = {}, body, timeoutMs = 15_000 }: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}
): Promise<Answer> {
  let host = "the service";
  try {
    host = new URL(url).host;
    const response = await fetch(url, {
      method,
      headers: { "User-Agent": AGENT, ...headers },
      ...(body === undefined ? {} : { body }),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await limited(response);
    const problem = response.ok
      ? ""
      : response.status >= 300 && response.status < 400
        ? `${host} answered ${response.status}, a redirect: use the address it points at`
        : `${host} answered ${response.status}`;
    return { status: response.status, ok: response.ok, text, headers: response.headers, problem };
  } catch (error) {
    const { name, message, cause } = error as Error & { cause?: { code?: string } };
    const why = name === "TimeoutError" ? `nothing in ${Math.round(timeoutMs / 1000)} s` : (cause?.code ?? message);
    return { status: 0, ok: false, text: "", headers: new Headers(), problem: `${host} didn't answer (${why})` };
  }
}

async function limited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER) {
      await reader.cancel();
      throw new Error("its answer is too big");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// The answer's JSON, or null.
export function json<T>(answer: Answer): T | null {
  try {
    return JSON.parse(answer.text) as T;
  } catch {
    return null;
  }
}

// What a service says is wrong, in its own words where it gives any, on one line and short, and in «quotes»: they can
// hold someone else's (a check's name), and the planner reads them.
export function saidBy(answer: Answer): string {
  const words = wordsOf(answer);
  return `${answer.problem}${words ? `: ${quoted(words, 300)}` : ""}`;
}
export function wordsOf(answer: Answer): string {
  const body = json<{ message?: unknown; error?: unknown; errorMessages?: unknown; errors?: unknown }>(answer);
  const words = [
    body?.message,
    body?.error,
    (body?.error as { message?: unknown } | null | undefined)?.message,
    ...(Array.isArray(body?.errorMessages) ? body.errorMessages : []),
  ].find((w) => typeof w === "string" && w);
  return words ? String(words).replace(/\s+/g, " ").slice(0, 300) : "";
}

// How long a service asks us to wait before the next try, in ms; null when it doesn't say.
export function retryAfter(answer: Answer, now = Date.now()): number | null {
  const value = answer.headers.get("retry-after");
  if (!value) return null;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 86_400_000) : null;
}
