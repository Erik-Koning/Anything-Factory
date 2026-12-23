// A walk: the finished product used as one person would, in a browser of the factory's own. A walker (or any seat of a
// journey's panel) says what to press and type; this keeps the page open between commands, answers with what a person
// could read and press on it, and records every step, so "I finished" can be checked against the screens it reached.
//
// The browser lives in a process of its own (serveWalk, started by a6g walk start), since a member's commands each run
// and end: a small server on this machine only, with a token, that ends by itself after a while with nobody walking.
// What a walk leaves is in .a6g/run/state/walks/<n>/: walk.json, and a screenshot for each look.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { Browser, BrowserContext, BrowserContextOptions, ElementHandle, FileChooser, Frame, Page } from "playwright";
import { factoryChromium } from "./browser.ts";
import { stateDir } from "./paths.ts";
import { sameProcess, startOf } from "./lock.ts";
import type { Device } from "./tasks/journey.ts";
import { readJson, writeFileAtomic, writeJson } from "./util.ts";

export const IDLE_MIN = 20;
const LONGEST_MIN = 90;
const ACTION_MS = 6_000;
const LOAD_MS = 30_000;
// The longest a command waits for its answer: a page that takes all of LOAD_MS, then as long again to stop moving.
const ANSWER_MS = LOAD_MS * 3;
// How much of a page one answer gives; the rest is a further look.
export const SCREEN_MOST = 9_000;
// The longest a screen is given to stop moving after something is done on it, and the fewest unchanged lines at its top
// worth leaving out.
const SETTLE_MS = 12_000;
const SAME_LEAST = 6;
const KEPT_TEXT = 100_000;
// The longest a page is given to answer a question about itself: one stuck in a loop, or a frame that never loads,
// answers nothing.
const PAGE_MS = 4_000;
// How long a walk's pictures are kept once it's over. What it did and read is kept.
const PICTURES_DAYS = 14;

export interface WalkStep {
  n: number;
  at: string;
  did: string;
  url: string;
  title: string;
  text: string;
  shot?: string;
  // What the page said or did besides: a dialog, a download, a new tab, a control that couldn't be pressed.
  notes: string[];
  // What a person wouldn't see: errors in the page's console, and requests that failed.
  errors: string[];
}
export interface Walk {
  id: string;
  journey: string;
  person: string;
  role: string;
  device: Device;
  as: string | null;
  // The commit the team's app ran when it began.
  commit: string;
  startedAt: string;
  endedAt?: string;
  steps: WalkStep[];
}
interface Live {
  port: number;
  token: string;
  pid: number;
  started: string | null;
}
// What a walk's process is started with (walk.start.json, which it reads and removes).
export interface WalkStart {
  walk: Omit<Walk, "steps" | "startedAt">;
  opens: string;
  // The pages it may be on: the app, and the person's inbox.
  origins: string[];
  // How the person is signed in: the cookies and storage the browser begins with.
  storage: Exclude<BrowserContextOptions["storageState"], string | undefined> | null;
}

export const walksDir = (home: string): string => join(stateDir(home), "walks");
export const walkDir = (home: string, id: string): string => join(walksDir(home), id);
const walkFile = (dir: string): string => join(dir, "walk.json");
const liveFile = (dir: string): string => join(dir, "live.json");
export const startFile = (dir: string): string => join(dir, "start.json");
export const readWalk = (home: string, id: string): Walk | null => (/^\d+$/.test(id) ? readJson<Walk | null>(walkFile(walkDir(home, id)), null) : null);
export function walksOf(home: string, journey: string, person?: string): Walk[] {
  let ids: string[] = [];
  try {
    ids = readdirSync(walksDir(home)).filter((name) => /^\d+$/.test(name));
  } catch {}
  return ids
    .sort((a, b) => Number(a) - Number(b))
    .flatMap((id) => readWalk(home, id) ?? [])
    .filter((walk) => walk.journey === journey && (person === undefined || walk.person === person));
}
// A new walk's folder, by the next number: made here, so two started at once get two.
export function newWalkDir(home: string): string {
  mkdirSync(walksDir(home), { recursive: true });
  dropOldPictures(home);
  for (let n = 1 + Math.max(0, ...readdirSync(walksDir(home)).map((name) => Number(name) || 0)); ; n++) {
    try {
      mkdirSync(walkDir(home, String(n)));
      return String(n);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

function dropOldPictures(home: string, now = Date.now()): void {
  for (const id of readdirSync(walksDir(home)).filter((name) => /^\d+$/.test(name))) {
    const dir = walkDir(home, id);
    if (now - statSync(dir).mtimeMs < PICTURES_DAYS * 86_400_000 || isLive(home, id)) continue;
    for (const name of readdirSync(dir)) if (name !== "walk.json") rmSync(join(dir, name), { force: true });
  }
}

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim();
// Whether the walk came to a screen that says `words`, which the one it opened on didn't: what was there before it did
// anything proves nothing, and nor does what it typed itself, in a field or said back.
export const sawWords = (walk: Walk, words: string): boolean => {
  const said = (step: WalkStep): string => plain(step.text.replace(/^(\W*\[\d+\] (?:field|list) (?:"[^"\n]*"|\(no name\))).*$/gm, "$1"));
  const has = (step: WalkStep | undefined): boolean => step !== undefined && said(step).includes(plain(words));
  const typed = walk.steps.some((step) => step.did.startsWith('typed "') && plain(step.did).includes(plain(words)));
  return plain(words).length >= 3 && !typed && !has(walk.steps[0]) && walk.steps.slice(1).some(has);
};

// --- Asking a walk's browser ----------------------------------------------------------------------------------------

export interface Ask {
  do: "see" | "press" | "type" | "choose" | "key" | "back" | "open" | "look" | "wait" | "scroll" | "attach" | "inbox" | "stop";
  n?: number;
  text?: string;
  from?: number;
  cancel?: boolean;
  // What to type when the page asks for an answer in a window of the browser's own.
  answer?: string;
}
export interface Answer {
  said: string;
  problem?: boolean;
}
const liveOf = (home: string, id: string): Live | null => {
  const live = readJson<Live | null>(liveFile(walkDir(home, id)), null);
  return live && sameProcess(live.pid, live.started) ? live : null;
};
export const isLive = (home: string, id: string): boolean => liveOf(home, id) !== null;
export async function askWalk(home: string, id: string, ask: Ask): Promise<Answer> {
  const live = liveOf(home, id);
  if (!live) {
    const walk = readWalk(home, id);
    return {
      problem: true,
      said: walk
        ? walk.endedAt
          ? `walk ${id} is over (stopped, or left alone for ${IDLE_MIN} minutes): start another (a6g walk start …)`
          : `walk ${id}'s browser stopped by itself. That's this tool's fault and not the product's: say so in your report, and start another (a6g walk start …)`
        : `there's no walk ${id}`,
    };
  }
  try {
    const answer = await fetch(`http://127.0.0.1:${live.port}/`, {
      method: "POST",
      headers: { "x-a6g-walk": live.token },
      body: JSON.stringify(ask),
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    return (await answer.json()) as Answer;
  } catch {
    return {
      problem: true,
      said: `walk ${id}'s browser gave no answer. That's this tool's fault and not the product's: stop it (a6g walk ${id} stop), say so in your report, and start another`,
    };
  }
}

// --- What a person can read and press -------------------------------------------------------------------------------

// What readScreen leaves in the page, for the command that comes after it.
interface InPage {
  controls: Element[];
  still: (i: number) => boolean;
}

// The numbers a walk's controls go by. One keeps its number while it says the same, and a number is never another
// control's: one read off an earlier screen presses that control or nothing. Alike in every way, several can't be told apart, so
// they're numbered anew whenever there are more of them, or fewer.
export function numbering(): (screen: { text: string; keys: string[] }, frame?: string) => { text: string; at: Map<number, number> } {
  const known = new Map<string, number>();
  return ({ text, keys }, frame = "") => {
    const seen = new Map<string, number>();
    const total = new Map<string, number>();
    for (const key of keys) total.set(key, (total.get(key) ?? 0) + 1);
    const numbers = keys.map((key) => {
      const nth = (seen.get(key) ?? 0) + 1;
      seen.set(key, nth);
      const id = [frame, key, nth, total.get(key)].join("\u0003");
      if (!known.has(id)) known.set(id, known.size + 1);
      return known.get(id) as number;
    });
    return { text: text.replace(/\u0001(\d+)\u0001/g, (_, i) => `[${numbers[Number(i)]}]`), at: new Map(numbers.map((n, i) => [n, i])) };
  };
}

// The top of a screen that's as it was on the one before (a menu, a banner), its controls keeping their numbers: how much
// of the text it is, and a line to say so in its place. Null when it's too little to be worth it.
export function sameTop(before: string, now: string): { length: number; said: string } | null {
  const [was, is] = [before.split("\n"), now.split("\n")];
  let lines = 0;
  while (lines < is.length && is[lines] === was[lines]) lines++;
  if (lines < SAME_LEAST) return null;
  return {
    length: is.slice(0, lines).join("\n").length + (lines < is.length ? 1 : 0),
    said: `(the first ${lines} lines are as they were, and so are their numbers: see shows them)`,
  };
}

// Runs in the page. Reads it in the order a person would: the text that shows, headings marked, each control kept
// in window.__a6gWalk so a later command can use it. What's hidden isn't there.
//
// A control's number is put in afterwards (numbering, above), so where it goes is marked here: \u0001, its place in
// `controls`, \u0001. Its key says which control it is, whatever else moves on the page.
export function readScreen(): { text: string; keys: string[] } {
  const w = window as unknown as { __a6gWalk?: InPage };
  const controls: Element[] = [];
  const keys: string[] = [];
  const out: string[] = [];
  let line = "";
  let folded = false;
  const flush = (): void => {
    const said = line.replace(/[\s\u00a0]+/g, " ").trim();
    // A list's mark waits for what it marks.
    if (/^(- ?)?(\(current\))?$/.test(said) && said) return;
    if (said) out.push(said);
    line = "";
  };
  const put = (text: string): void => {
    flush();
    const mark = line.trim();
    out.push(`${mark ? `${mark} ` : ""}${text}`);
    line = "";
  };
  const squash = (text: string | null | undefined): string => (text ?? "").replace(/[\s\u00a0]+/g, " ").trim();
  const shows = (el: Element): boolean => {
    const style = getComputedStyle(el);
    // A wrapper with no box of its own, which the browser calls not visible: what's in it shows, or not, by itself.
    if (style.display === "contents") return true;
    const check = (el as Element & { checkVisibility?: (o: object) => boolean }).checkVisibility;
    if (check && !check.call(el, { opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: false })) return false;
    const box = el.getBoundingClientRect();
    // A menu slid off the side until it's opened.
    if (style.position === "fixed" && box.width > 1 && (box.right <= 0 || box.left >= innerWidth || box.bottom <= 0)) return false;
    if (style.position === "absolute" && box.width > 1 && box.right <= 0) return false;
    // Kept for screen readers only (clipped to a pixel): a person looking doesn't see it.
    return !((box.width <= 1 || box.height <= 1) && (style.overflow !== "visible" || style.position === "absolute"));
  };
  // A tick box, a choice or a file field is often drawn by its label, itself hidden: the label is what a person presses.
  const drawn = (label: HTMLLabelElement): HTMLInputElement | null => {
    const input = label.control as HTMLInputElement | null;
    return input && input.tagName === "INPUT" && /^(checkbox|radio|file)$/.test(input.type) && !shows(input) ? input : null;
  };
  const source = (el: Element): Element => (el.tagName === "LABEL" ? ((el as HTMLLabelElement).control ?? el) : el);
  const ROLES = /^(button|link|checkbox|radio|switch|tab|menuitem|menuitemradio|menuitemcheckbox|option|combobox|textbox|searchbox|slider|spinbutton)$/;
  const isControl = (el: Element): boolean =>
    /^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(el.tagName)
      ? !(el.tagName === "A" && !el.hasAttribute("href") && !el.getAttribute("role")) && (el as HTMLInputElement).type !== "hidden"
      : ROLES.test(el.getAttribute("role") ?? "") || /^(true|plaintext-only)?$/.test(el.getAttribute("contenteditable") ?? "false");
  const named = (el: Element): string => {
    const by = squash(
      (el.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((id) => (id ? document.getElementById(id)?.textContent : ""))
        .join(" ")
    );
    if (by) return by;
    if (el.getAttribute("aria-label")) return squash(el.getAttribute("aria-label"));
    const labels = (el as HTMLInputElement).labels;
    if (labels?.length) return squash([...labels].map((label) => label.innerText).join(" "));
    const text = squash((el as HTMLElement).innerText);
    if (text && !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return text;
    // A component's own button says what's put in it from outside.
    const put = squash([...el.querySelectorAll("slot")].flatMap((slot) => slot.assignedNodes({ flatten: true }).map((n) => n.textContent)).join(" "));
    if (put) return put;
    const image = squash(el.querySelector("img[alt], svg[aria-label], svg title")?.getAttribute("alt") ?? el.querySelector("svg title")?.textContent);
    return image || squash(el.getAttribute("title")) || squash(el.getAttribute("placeholder"));
  };
  // What kind of control it is, and the name a person would call it by.
  const called = (at: Element): [string, string] => {
    const el = source(at);
    const input = el as HTMLInputElement;
    const role = el.getAttribute("role") ?? "";
    const type = el.tagName === "INPUT" ? input.type : "";
    const kind =
      el.tagName === "SELECT"
        ? "list"
        : type === "submit" || type === "button" || type === "reset" || type === "image"
          ? "button"
          : type === "checkbox" || type === "radio"
            ? type
            : type === "file"
              ? "file"
              : el.tagName === "INPUT" || el.tagName === "TEXTAREA" || role === "textbox" || role === "searchbox"
                ? "field"
                : role || (el.tagName === "A" ? "link" : el.tagName === "SUMMARY" ? "opener" : el.tagName === "BUTTON" ? "button" : "field");
    const name = kind === "button" && el.tagName === "INPUT" ? squash(input.value) || named(el) : named(el);
    return [kind, name];
  };
  // Which control it is: its kind and name, and where it leads or, for one of the page's own, the page. The same menu is
  // the same on every page; the same words on another page are another button.
  const inMenu = (el: Element): boolean => el.closest("nav, header, [role=navigation], [role=banner]") !== null;
  // A menu's link that counts (Basket (2)) is the same link whatever it counts to.
  const what = (el: Element): [string, string, string] => {
    const [kind, name] = called(el);
    const href = el.getAttribute("href");
    const leads = href && !/^(#|javascript:)/.test(href);
    return [kind, leads && inMenu(el) ? name.replace(/\s*\(?\d+\)?$/, "") : name, href ?? (inMenu(el) ? "" : location.pathname)];
  };
  // The row it's in: "End it" in one row isn't "End it" in the next.
  const around = (el: Element): string =>
    inMenu(el) ? "" : squash((el.closest("li, tr, article, fieldset, [role=row], [role=listitem]") as HTMLElement | null)?.innerText).slice(0, 300);
  const keyOf = (el: Element): string => [...what(el), around(el)].join("\u0002");
  const control = (at: Element): string => {
    controls.push(at);
    const [kind, name] = called(at);
    keys.push(keyOf(at));
    const el = source(at);
    const input = el as HTMLInputElement;
    const type = el.tagName === "INPUT" ? input.type : "";
    const bits = [`\u0001${controls.length - 1}\u0001 ${kind} ${name ? `"${name.slice(0, 400)}"` : "(no name)"}`];
    if (kind === "field")
      bits.push(
        type === "password"
          ? input.value
            ? "= (hidden)"
            : "= (empty)"
          : `= ${input.value || squash(el.textContent) ? `"${(input.value ?? squash(el.textContent)).slice(0, 200)}"` : "(empty)"}`
      );
    if (kind === "list") {
      const select = el as unknown as HTMLSelectElement;
      const options = [...select.options].map((o) => squash(o.label));
      bits.push(
        `= "${squash(select.selectedOptions[0]?.label)}" of ${options.slice(0, 12).join(" | ")}${options.length > 12 ? ` | … ${options.length} in all` : ""}`
      );
    }
    if (input.checked === true || el.getAttribute("aria-checked") === "true") bits.push("(on)");
    if (el.getAttribute("aria-selected") === "true" || (el.getAttribute("aria-current") ?? "false") !== "false") bits.push("(current)");
    if (el.getAttribute("aria-expanded") === "true") bits.push("(open)");
    if ((input as { disabled?: boolean }).disabled || el.getAttribute("aria-disabled") === "true" || at.closest("[inert]"))
      bits.push("(can't be pressed)");
    if (input.required || el.getAttribute("aria-required") === "true") bits.push("(needed)");
    if (el.getAttribute("aria-invalid") === "true") bits.push("(marked wrong)");
    return bits.join(" ");
  };
  const block = (el: Element): boolean => !/^(inline|inline-block|inline-flex|contents|ruby)/.test(getComputedStyle(el).display) || el.tagName === "BR";
  // Controls within another, such as Save on a card that's a link, or the terms in what one agrees to.
  const inside = (el: Element, but: Element | null = null): void => {
    if (/^(true|plaintext-only)?$/.test(el.getAttribute("contenteditable") ?? "false")) return;
    for (const inner of el.querySelectorAll("a[href], button, input, select")) if (inner !== but && isControl(inner) && shows(inner)) put(control(inner));
  };
  const visit = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      line += node.textContent ?? "";
      return;
    }
    if (!(node instanceof Element)) return;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD)$/.test(node.tagName) || !shows(node)) return;
    if (!folded && node.getBoundingClientRect().top + 1 > innerHeight && getComputedStyle(node).position !== "fixed") {
      flush();
      if (out.length) out.push("--- below here only once you scroll ---");
      folded = true;
    }
    if (isControl(node)) {
      put(control(node));
      inside(node);
      return;
    }
    // A drawn mark with a name (a tick that says a step is done), and where somebody is in a list of steps.
    if (node.tagName.toLowerCase() === "svg" || node.getAttribute("role") === "img") {
      const name = squash(node.getAttribute("aria-label")) || squash(node.querySelector("title")?.textContent);
      if (name) line += ` (picture: ${name}) `;
      return;
    }
    if (node.tagName === "LABEL") {
      // Its words are its control's name; said alone only when it names nothing on the page.
      const target = (node as HTMLLabelElement).control;
      if (target && shows(target)) {
        if (node.contains(target))
          for (const child of node.childNodes) if (child instanceof Element && (child === target || child.contains(target))) visit(child);
        inside(node, target);
        return;
      }
      if (drawn(node as HTMLLabelElement)) {
        put(control(node));
        inside(node);
        return;
      }
    }
    if (node.tagName === "IMG") {
      const alt = squash(node.getAttribute("alt"));
      if (alt) line += ` (picture: ${alt}) `;
      return;
    }
    if (node.tagName === "IFRAME") return;
    const own = block(node);
    if (own) flush();
    if (/^H[1-6]$/.test(node.tagName) || node.getAttribute("role") === "heading") {
      put(`# ${squash((node as HTMLElement).innerText)}`);
      for (const inner of node.querySelectorAll("a[href], button")) if (shows(inner)) out.push(control(inner));
      return;
    }
    if (node.tagName === "LI") line = "- ";
    if ((node.getAttribute("aria-current") ?? "false") !== "false") line += "(current) ";
    if (node.getAttribute("role") === "dialog" || node.tagName === "DIALOG") out.push("--- a window over the page ---");
    if (node.getAttribute("role") === "alert") line += "(!) ";
    const root = (node as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
    // What a page puts in a component shows where the component says (its slot).
    const given = node.tagName === "SLOT" ? (node as HTMLSlotElement).assignedNodes({ flatten: true }) : [];
    for (const child of given.length ? given : (root ?? node).childNodes) visit(child);
    if (node.tagName === "TD" || node.tagName === "TH") line += " | ";
    if (own) flush();
  };
  if (document.body) visit(document.body);
  flush();
  // Whether a control is still the one it was when the screen was read: a page may have moved on since, and put another in
  // its place, or another row around it. Only a time in it may have run on, and by no more than has gone by since: ten
  // o'clock isn't eleven.
  const TIME = /(\d{1,2}):(\d{2})(?::(\d{2}))?|(\d+)(?=\s?(s|sec|secs|seconds?|m|min|mins|minutes?|h|hrs?|hours?)\b)/gi;
  const timesIn = (key: string): { rest: string; times: { at: number; units: number[] }[] } => {
    const times: { at: number; units: number[] }[] = [];
    const rest = key.replace(TIME, (_, a, b, c, n, unit) => {
      if (n !== undefined) times.push({ at: Number(n), units: [/^s/i.test(unit) ? 1 : /^m/i.test(unit) ? 60 : 3600] });
      else if (c !== undefined) times.push({ at: Number(a) * 3600 + Number(b) * 60 + Number(c), units: [1] });
      else times.push({ at: Number(a) * 60 + Number(b), units: [1, 60] });
      return "#";
    });
    return { rest, times };
  };
  const was = [...keys];
  const readAt = Date.now();
  const same = (then: string, now: string): boolean => {
    if (then === now) return true;
    const gone = (Date.now() - readAt) / 1000;
    const [a, b] = [timesIn(then), timesIn(now)];
    return (
      a.rest === b.rest &&
      a.times.every((time, i) => {
        const moved = Math.abs(time.at - (b.times[i]?.at ?? Infinity));
        return moved === 0 || time.units.some((unit) => Math.abs(moved * unit - gone) <= unit + 3);
      })
    );
  };
  w.__a6gWalk = {
    controls,
    still: (i) => controls[i] !== undefined && controls[i].isConnected && same(was[i] ?? "", keyOf(controls[i])),
  };
  return { text: out.join("\n"), keys };
}

// --- The browser, in its own process ----------------------------------------------------------------------------------

const PHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
};
const DESKTOP = { viewport: { width: 1280, height: 800 } };
// A small picture to attach where a page asks for one: a grey square.
const PICTURE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAFElEQVR4nGNsaGhgwA2Y8MiNYGkAJOcBDwQYZCQAAAAASUVORK5CYII=", "base64");

const PICTURE_FILE = { name: "picture.png", mimeType: "image/png", buffer: PICTURE };
// What `work` comes to, or `instead` when it fails or takes too long.
const within = <T>(work: Promise<T>, instead: T, ms = PAGE_MS): Promise<T> =>
  new Promise((done) => {
    const late = setTimeout(() => done(instead), ms);
    const settled = (value: T): void => {
      clearTimeout(late);
      done(value);
    };
    work.then(settled, () => settled(instead));
  });
const onThisMachine = (origin: string): boolean => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);

const ASKS_FILE = "it asks you to choose a file: attach, with the same number, gives it a picture";

// Runs a walk until it's stopped or left alone: `dir` is the walk's folder, with start.json in it. Resolves when it ends.
export async function serveWalk(dir: string, { idleMin = IDLE_MIN }: { idleMin?: number } = {}): Promise<void> {
  const start = JSON.parse(readFileSync(startFile(dir), "utf8")) as WalkStart;
  rmSync(startFile(dir), { force: true });
  const walk: Walk = { ...start.walk, startedAt: new Date().toISOString(), steps: [] };
  const save = (): void => writeJson(walkFile(dir), walk);
  const chromium = factoryChromium() as unknown as { launch(): Promise<Browser> } | null;
  if (!chromium) throw new Error("the factory's Playwright isn't installed: a6g self-install");
  const browser = await chromium.launch();
  const context: BrowserContext = await browser.newContext({
    ...(walk.device === "phone" ? PHONE : DESKTOP),
    ...(start.storage ? { storageState: start.storage } : {}),
    acceptDownloads: true,
    // An app on this machine over https has a certificate it made itself.
    ignoreHTTPSErrors: start.origins.every(onThisMachine),
  });
  context.setDefaultTimeout(ACTION_MS);
  context.setDefaultNavigationTimeout(LOAD_MS);
  let notes: string[] = [];
  let errors: string[] = [];
  // What the walker said to do if the page asks: from the press until the next command, since a page may ask late.
  let asked: Pick<Ask, "cancel" | "answer"> = {};
  // The last address on the app, and the tabs whose page died.
  let inside = start.opens;
  const crashed = new WeakSet<Page>();
  // Where a walk may go: the app, over http, and nothing else. A browser opens this machine's files too.
  const allowed = (url: string): boolean => {
    try {
      const at = new URL(url);
      return /^https?:$/.test(at.protocol) && start.origins.includes(at.origin);
    } catch {
      return false;
    }
  };
  // Whether a page has ended up outside. One that's nowhere yet, or of the app's own making (a file it built), isn't.
  const outside = (url: string): boolean => url !== "" && !/^(about|blob|chrome-error):/.test(url) && !allowed(url);
  // A link out of the app ends at the door: what's beyond isn't the team's, and the walk says where it led.
  await context.route("**/*", async (route) => {
    const request = route.request();
    // A new tab's first request comes before the tab does, and asking for its frame then throws: it's a whole page's.
    const whole = (): boolean => {
      try {
        return request.frame().parentFrame() === null;
      } catch {
        return true;
      }
    };
    if (request.isNavigationRequest() && whole() && outside(request.url())) {
      notes.push(`that leads out of the app, to ${request.url().slice(0, 200)}: the walk doesn't follow it`);
      // Aborted, not blocked: the browser stays on the page it was on, rather than showing an error page of its own.
      return route.abort("aborted");
    }
    return route.continue();
  });
  // What the pages are still fetching. A page that changes in place fetches after a press without loading anew, which the
  // browser's own load states don't count; a stream left open, or a picture, isn't what a screen waits for.
  const pending = new Set<unknown>();
  const watch = (page: Page): void => {
    page.on("request", (request) => void (/^(document|fetch|xhr|script|stylesheet)$/.test(request.resourceType()) && pending.add(request)));
    page.on("requestfinished", (request) => void pending.delete(request));
    page.on("requestfailed", (request) => void pending.delete(request));
    page.on("close", () => pending.clear());
    page.on("console", (message) => void (message.type() === "error" && errors.push(message.text().slice(0, 300))));
    page.on("pageerror", (error) => void errors.push(`the page threw: ${error.message.slice(0, 300)}`));
    page.on(
      "response",
      (response) => void (response.status() >= 400 && errors.push(`${response.status()} ${response.request().method()} ${response.url().slice(0, 200)}`))
    );
    page.on("download", (download) => void notes.push(`a file downloaded: ${download.suggestedFilename()}`));
    page.on("dialog", (dialog) => {
      const said = dialog.message().slice(0, 300);
      const typed = dialog.type() === "prompt" ? asked.answer : undefined;
      const cancel = dialog.type() !== "alert" && (asked.cancel === true || (dialog.type() === "prompt" && typed === undefined));
      notes.push(
        dialog.type() === "prompt" && typed === undefined && !asked.cancel
          ? `the page asked you to type an answer to "${said}", and you pressed Cancel: press it again with --answer "<text>" to give one`
          : `the page asked "${said}" and you ${typed === undefined || cancel ? "" : `typed "${typed.slice(0, 200)}" and `}pressed ${cancel ? "Cancel" : "OK"}`
      );
      void (cancel ? dialog.dismiss() : dialog.accept(typed)).catch(() => {});
    });
    page.on("filechooser", () => void notes.push(ASKS_FILE));
    page.on("crash", () => void crashed.add(page));
  };
  context.on("page", (page) => {
    watch(page);
    if (walk.steps.length) notes.push("it opened in a new tab, which you're on now (back returns)");
  });
  await context.newPage();
  const page = (): Page => context.pages().at(-1) as Page;

  // Controls are numbered across the page and the frames in it (a payment form is often one).
  const number = numbering();
  let frames: { at: Map<number, number>; handle: (i: number) => Promise<ElementHandle<Element> | null> }[] = [];
  const read = async (): Promise<{ text: string; url: string; title: string }> => {
    const now = page();
    const main = now.mainFrame();
    const seen = async (frame: Frame): Promise<boolean> => {
      const parent = frame.parentFrame();
      if (!parent) return true;
      return (
        (await within(
          frame.frameElement().then((el) => el.isVisible()),
          false
        )) && seen(parent)
      );
    };
    const raws = await Promise.all(now.frames().map(async (frame) => ((await seen(frame)) ? within(frame.evaluate(readScreen), null) : null)));
    const shown = now.frames().flatMap((frame, i) => (raws[i]?.text ? [{ frame, raw: raws[i], address: frame.url().replace(/[?#].*$/, "") }] : []));
    if (!raws[0]) notes.push("the page isn't answering: it's still loading, or stuck");
    frames = [];
    const parts = shown.map(({ frame, raw, address }, i) => {
      // Two parts from one address are told apart by their order, and numbered anew when there are more of them or fewer.
      const alike = shown.filter((other) => other.frame !== main && other.address === address);
      const place = frame === main ? "" : `${address} ${shown.slice(0, i).filter((other) => alike.includes(other)).length + 1}/${alike.length}`;
      const screen = number(raw, place);
      frames.push({
        at: screen.at,
        handle: async (at) =>
          (
            await frame.evaluateHandle((n) => {
              const { controls, still } = (window as unknown as { __a6gWalk?: InPage }).__a6gWalk ?? {};
              return still?.(n) ? (controls?.[n] ?? null) : null;
            }, at)
          ).asElement() as ElementHandle<Element> | null,
      });
      return frame === main ? screen.text : `--- a part of the page from elsewhere ---\n${screen.text}`;
    });
    return { text: parts.join("\n"), url: now.url(), title: await within(now.title(), "") };
  };
  // Until the page stops moving: nothing loading and its words the same twice, or a few seconds.
  const settle = async (): Promise<void> => {
    const now = page();
    // A picture that never comes doesn't hold a person up.
    await now.waitForLoadState("load", { timeout: 5_000 }).catch(() => {});
    await now.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
    let was = "";
    let still = 0;
    const until = Date.now() + SETTLE_MS;
    while (Date.now() < until) {
      const is = await within(
        now.evaluate(() => `${document.body?.innerText.length}${location.href}`),
        ""
      );
      still = is === was && !pending.size ? still + 1 : 0;
      if (still >= 2) return;
      was = is;
      await now.waitForTimeout(200);
    }
    if (pending.size) notes.push("something on it was still loading: see it again in a moment");
    pending.clear();
  };
  const control = async (n: number | undefined): Promise<ElementHandle<Element>> => {
    const part = n === undefined ? undefined : frames.find((f) => f.at.has(n));
    if (!part || n === undefined) throw new Error(`there's no [${n ?? "?"}] on this screen now: see it again (a6g walk ${walk.id} see)`);
    const el = await within(part.handle(part.at.get(n) as number), null);
    if (!el) throw new Error(`the page has moved on since you read it, and [${n}] isn't there any more: see it again (a6g walk ${walk.id} see)`);
    return el;
  };
  const nameOf = (el: ElementHandle<Element>, n: number | undefined): Promise<string> =>
    within(
      el.evaluate((node) =>
        (
          (node as HTMLInputElement).labels?.[0]?.innerText ||
          node.getAttribute("aria-label") ||
          (node as HTMLElement).innerText ||
          node.getAttribute("placeholder") ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 80)
      ),
      ""
    ).then((name) => `[${n}]${name ? ` "${name}"` : ""}`);
  // A press where a person's finger would go. A label with a link in it is pressed at its start, not on the link.
  const press = async (el: ElementHandle<Element>): Promise<void> => {
    const start = await within(
      el.evaluate((node) => node.tagName === "LABEL" && node.querySelector("a[href], button") !== null),
      false
    );
    const at = start ? { position: { x: 4, y: 8 } } : {};
    await (walk.device === "phone" ? el.tap(at) : el.click(at));
  };
  const wrong = (error: unknown): string => {
    const said = String((error as Error).message ?? error);
    if (/intercepts pointer events/.test(said)) return "something on the page covers it";
    if (/not visible|outside of the viewport/.test(said)) return "it can't be reached on this screen";
    if (/not enabled|disabled/.test(said)) return "it can't be pressed: it's switched off";
    if (/ERR_CONNECTION_REFUSED|ERR_EMPTY_RESPONSE|ERR_CONNECTION_RESET/.test(said))
      return "the app isn't answering: it may be restarting, so wait a minute and open the page again. That isn't a finding unless it lasts";
    if (/Malformed value/.test(said)) return "this field takes a day as 2026-12-25, a time as 14:30, a month as 2026-12";
    if (/ERR_ABORTED/.test(said) && notes.some((note) => note.startsWith("that leads out"))) return "it isn't part of the app";
    const waited = /Timeout (\d+)ms exceeded/.exec(said);
    if (waited) return `nothing came of it in ${Math.round(Number(waited[1]) / 1000)} seconds`;
    return said.split("\n")[0]?.replace(/^\w+\.\w+: /, "") ?? "it didn't work";
  };

  const act = async (ask: Ask): Promise<{ did: string; shot?: string; quiet?: boolean }> => {
    const now = page();
    switch (ask.do) {
      case "see":
        return { did: "looked again", quiet: true };
      case "open": {
        const to = new URL(ask.text ?? "", now.url().startsWith("http") ? now.url() : start.opens).href;
        if (!allowed(to)) throw new Error(`${to} is outside the app`);
        await now.goto(to, { waitUntil: "domcontentloaded" }).catch((error: unknown) => {
          // An address that hands over a file leaves the page where it was.
          if (!/Download is starting/.test(String(error))) throw error;
        });
        return { did: `typed the address ${to}` };
      }
      case "inbox": {
        if (!ask.text) throw new Error("this person has nowhere to read messages in this journey");
        if (!allowed(ask.text)) throw new Error(`${ask.text} is outside the app`);
        // In a tab of their own, as people keep them: back closes it, and the app is where it was.
        const here = now.url().startsWith(new URL(ask.text).origin);
        const tab = here ? now : await context.newPage();
        await tab.goto(ask.text, { waitUntil: "domcontentloaded" });
        notes = notes.filter((note) => !note.startsWith("it opened in a new tab"));
        return { did: `opened their messages${here ? "" : ", in a tab of their own (back closes it)"}` };
      }
      case "back": {
        const deep = await within(
          now.evaluate(() => history.length),
          2
        );
        if (context.pages().length > 1 && deep <= 1) {
          await now.close();
          return { did: "closed the tab" };
        }
        await now.goBack({ waitUntil: "domcontentloaded" });
        // Before the first page of a tab there's nothing: whoever goes back past it is done with the tab.
        if (now.url() === "about:blank") {
          if (context.pages().length > 1) {
            await now.close();
            return { did: "closed the tab" };
          }
          await now.goForward({ waitUntil: "domcontentloaded" });
          throw new Error("there's nothing to go back to: this is where you came in");
        }
        return { did: "went back" };
      }
      case "press": {
        const el = await control(ask.n);
        const name = await nameOf(el, ask.n);
        await press(el);
        await now.waitForTimeout(150).catch(() => {});
        return { did: `pressed ${name}` };
      }
      case "type": {
        const el = await control(ask.n);
        const text = ask.text ?? "";
        const kind = await within(
          el.evaluate((node) => (node instanceof HTMLInputElement ? node.type : "text")),
          ""
        );
        const secret = kind === "password";
        // Key by key, as a person does: a search that answers as you type, or a field that adds its own spaces, needs it.
        if (text.length <= 200 && !text.includes("\n") && /^(text|search|email|tel|url|password|number)$/.test(kind)) {
          await el.fill("");
          await el.type(text);
        } else await el.fill(text);
        return { did: `typed ${secret ? "a password" : `"${(ask.text ?? "").slice(0, 200)}"`} in ${await nameOf(el, ask.n)}` };
      }
      case "choose": {
        const el = await control(ask.n);
        const options = await within(
          el.evaluate((node) => (node instanceof HTMLSelectElement ? [...node.options].map((o) => o.label.replace(/\s+/g, " ").trim()) : null)),
          null
        );
        if (!options) throw new Error("that isn't a list to choose from: press it, then press what you'd choose");
        const index = options.findIndex((option) => plain(option) === plain(ask.text ?? ""));
        if (index < 0) throw new Error(`"${ask.text ?? ""}" isn't in that list, which has: ${options.slice(0, 80).join(" | ")}`);
        await el.selectOption({ index });
        return { did: `chose "${ask.text}" in ${await nameOf(el, ask.n)}` };
      }
      case "attach": {
        const el = await control(ask.n);
        const field = (
          await el.evaluateHandle((node) => {
            const input = node.tagName === "LABEL" ? (node as HTMLLabelElement).control : node;
            return input instanceof HTMLInputElement && input.type === "file" ? input : null;
          })
        ).asElement() as ElementHandle<HTMLInputElement> | null;
        if (field) await field.setInputFiles(PICTURE_FILE);
        else {
          // A button that opens the browser's own window for choosing one.
          const chooser: Promise<FileChooser | null> = now.waitForEvent("filechooser", { timeout: ACTION_MS }).catch(() => null);
          await press(el);
          const window = await chooser;
          if (!window) throw new Error("it asked for no file when you pressed it");
          await window.setFiles(PICTURE_FILE);
          notes = notes.filter((note) => note !== ASKS_FILE);
        }
        return { did: `attached a picture to ${await nameOf(el, ask.n)}` };
      }
      case "key": {
        await now.keyboard.press(ask.text ?? "Enter");
        return { did: `pressed the ${ask.text ?? "Enter"} key` };
      }
      case "scroll": {
        await now.mouse.wheel(0, (ask.text === "up" ? -1 : 1) * 650);
        return { did: `scrolled ${ask.text === "up" ? "up" : "down"}`, quiet: true };
      }
      case "wait": {
        await now.waitForTimeout(Math.min(60, Math.max(1, Number(ask.text) || 5)) * 1000);
        return { did: `waited ${ask.text ?? 5} seconds` };
      }
      case "look": {
        if (ask.n !== undefined) await (await control(ask.n)).scrollIntoViewIfNeeded();
        const shot = join(dir, `${String(walk.steps.length + 1).padStart(3, "0")}.jpg`);
        await now.screenshot({ path: shot, type: "jpeg", quality: 70, scale: "css" });
        return { did: "looked at the screen", shot, quiet: true };
      }
      case "stop":
        return { did: "stopped", quiet: true };
    }
  };
  // A tab whose page died, as a browser's do at times: another in its place, where the walk last was.
  const revive = async (): Promise<void> => {
    const dead = page();
    const fresh = await context.newPage();
    await within(dead.close(), undefined);
    await fresh.goto(inside, { waitUntil: "domcontentloaded" });
    notes = [...notes.filter((note) => !note.startsWith("it opened in a new tab")), "the page had crashed, and was opened again"];
  };
  // Somewhere the app sent the walk itself, past the door (a redirect isn't seen until it's followed): back in, and said.
  const comeBack = async (tabs: number): Promise<void> => {
    const at = page().url();
    // A tab opened only to hand over a file: a browser shuts it once the file's saved.
    if (/^(about:blank)?$/.test(at) && context.pages().length > tabs && notes.some((note) => note.startsWith("a file downloaded"))) {
      await page().close();
      notes = notes.filter((note) => !note.startsWith("it opened in a new tab"));
      return;
    }
    if (!outside(at)) return;
    notes.push(`that leads out of the app, to ${at.slice(0, 200)}: the walk doesn't follow it`);
    if (context.pages().length > tabs) {
      await page().close();
      notes = notes.filter((note) => !note.startsWith("it opened in a new tab"));
    } else {
      await page()
        .goBack({ waitUntil: "domcontentloaded" })
        .catch(() => null);
      if (page().url() === "about:blank" || outside(page().url())) await page().goto(inside, { waitUntil: "domcontentloaded" });
    }
    await settle();
  };
  const answer = async (ask: Ask): Promise<Answer> => {
    // What the page did between commands is said with the next one: notes and errors are cleared once they're kept.
    if (crashed.has(page())) await revive().catch(() => {});
    const tabs = context.pages().length;
    const already = notes.length;
    asked = ask.do === "press" ? { cancel: ask.cancel === true, ...(ask.answer === undefined ? {} : { answer: ask.answer }) } : {};
    let did = `tried to ${ask.do}${ask.n === undefined ? "" : ` [${ask.n}]`}`;
    let shot: string | undefined;
    let quiet = false;
    let problem = false;
    try {
      const done = await act(ask);
      ({ did, shot, quiet = false } = done);
    } catch (error) {
      problem = true;
      notes.push(wrong(error));
    }
    if (!quiet) await settle();
    if (ask.cancel && !problem && !notes.slice(already).some((note) => note.startsWith("the page asked")))
      notes.push("the page asked nothing, so there was nothing to cancel: it went ahead");
    await comeBack(tabs).catch(() => {});
    // A tab that was only a way out of the app holds nothing: the person is still where they were.
    if (page().url() === "about:blank" && context.pages().length > 1 && notes.some((note) => note.startsWith("that leads out"))) {
      await page().close();
      notes = notes.filter((note) => !note.startsWith("it opened in a new tab"));
    }
    const screen = await read();
    if (allowed(screen.url)) inside = screen.url;
    const before = walk.steps.at(-1)?.text ?? "";
    walk.steps.push({
      n: walk.steps.length + 1,
      at: new Date().toISOString(),
      did,
      url: screen.url,
      title: screen.title,
      text: screen.text.slice(0, KEPT_TEXT),
      ...(shot ? { shot } : {}),
      notes: [...notes],
      errors: [...new Set(errors)].slice(0, 20),
    });
    save();
    const kept = notes;
    notes = [];
    errors = [];
    if (shot) return { said: `A picture of the screen as it is now: ${shot} (open it with the Read tool)` };
    // The menu a person has read once isn't read out again: only `see` gives the whole screen.
    const same = ask.do === "see" ? null : sameTop(before, screen.text);
    const from = Math.max(0, ask.from ?? 0) + (same?.length ?? 0);
    const part = screen.text.slice(from, from + SCREEN_MOST);
    const left = screen.text.length - from - part.length;
    return {
      problem,
      said: [
        problem ? `That didn't work: ${kept.join("; ")}` : `You ${did}.${kept.length ? ` (${kept.join("; ")})` : ""}`,
        `At ${screen.url}${screen.title ? ` · ${screen.title}` : ""}`,
        "",
        ...(same && part ? [same.said] : []),
        part || (same ? "(the screen says what it said before: see shows it)" : "(the page shows nothing)"),
        ...(left > 0 ? ["", `(${left} more characters: a6g walk ${walk.id} see --from ${from + part.length})`] : []),
      ].join("\n"),
    };
  };

  await new Promise<void>((done, failed) => {
    const token = randomBytes(24).toString("hex");
    let idle: NodeJS.Timeout;
    let turn: Promise<unknown> = Promise.resolve();
    const end = (): void => {
      clearTimeout(idle);
      clearTimeout(longest);
      walk.endedAt = new Date().toISOString();
      save();
      rmSync(liveFile(dir), { force: true });
      server.close();
      server.closeAllConnections();
      void within(browser.close(), undefined, 10_000).then(done);
    };
    const longest = setTimeout(end, LONGEST_MIN * 60_000);
    const again = (): void => {
      clearTimeout(idle);
      idle = setTimeout(end, idleMin * 60_000);
    };
    const send = (response: ServerResponse, said: Answer): void =>
      void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(said));
    const body = async (request: IncomingMessage): Promise<Ask> => {
      let text = "";
      for await (const chunk of request) text += String(chunk);
      return JSON.parse(text) as Ask;
    };
    const server = createServer((request, response) => {
      if (request.headers["x-a6g-walk"] !== token || request.method !== "POST") {
        response.writeHead(403).end();
        return;
      }
      void body(request).then(
        (ask) => {
          // Stopping waits for nothing: a page that's stuck would never let it.
          if (ask.do === "stop") {
            response.on("finish", end);
            return send(response, { said: `walk ${walk.id} is over: ${walk.steps.length} steps recorded` });
          }
          // One at a time, in the order they came.
          turn = turn.then(async () => {
            again();
            send(response, await answer(ask).catch((error: unknown) => ({ problem: true, said: `the browser couldn't do that: ${wrong(error)}` })));
          });
        },
        () => void response.writeHead(400).end()
      );
    });
    server.on("error", failed);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      // Before the first page is asked for, so a walk whose page never comes can be stopped.
      writeJson(liveFile(dir), { port, token, pid: process.pid, started: startOf(process.pid) } satisfies Live);
      again();
      turn = answer({ do: "open", text: start.opens }).then((first) => writeFileAtomic(join(dir, "first.txt"), first.said), failed);
    });
    process.once("SIGTERM", end);
  });
}

// What the start of a walk waits for: its first screen, or why it didn't come.
export async function firstScreen(home: string, id: string, waitMs = ANSWER_MS): Promise<string> {
  const dir = walkDir(home, id);
  const failed = join(dir, "failed.txt");
  const first = join(dir, "first.txt");
  for (const until = Date.now() + waitMs; Date.now() < until; await new Promise((done) => setTimeout(done, 150))) {
    if (existsSync(failed)) throw new Error(readFileSync(failed, "utf8").trim());
    if (existsSync(first)) return readFileSync(first, "utf8");
  }
  // Nobody will use it now, so it doesn't stay open.
  await askWalk(home, id, { do: "stop" });
  throw new Error(`the walk's browser showed nothing in ${waitMs / 1000} seconds`);
}
