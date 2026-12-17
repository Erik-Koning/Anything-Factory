"use client";
// The task graph by level, in BetterDiagrams' editor, read-only: the journeys on the top level, a double-click (or a
// card's ⊞) to open one, breadcrumbs and Esc to come back out; no minimap, since a level is small, and no legend on a
// phone. The level it's on goes in the address (?at=), so a reload, a link or going back opens the same one. Light or
// dark as the system is, in the app's paper and ink (its bar and keys are restyled in globals.css, under .level-graph).
import "@mosphere/better-diagrams/styles.css";
import type { RegistryExtensions, StudioHandle } from "@mosphere/better-diagrams";
import dynamic from "next/dynamic";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LEVEL_KINDS, NO_JOURNEY } from "../../lib/tasks/graph.ts";
import { spriteOf } from "./pixel-frames.ts";

// Claude's asterisk, as a team at work shows it (components/pixel-loader.tsx), for the cards at work: the editor draws
// those, so the stylesheet puts it before their titles from this (globals.css, --spark).
const SPARK = `url("data:image/svg+xml,${encodeURIComponent(spriteOf("spark"))}")`;
// The cards at work (status "active", lib/tasks/graph.ts), marked by their ids for the stylesheet (--at-work): the
// editor takes "active" for its default and drops it, so its card says nothing of it.
function atWorkRule(nodes: unknown): string {
  const ids = Array.isArray(nodes)
    ? nodes.flatMap((n: { id?: unknown; status?: unknown }) => (n.status === "active" && typeof n.id === "string" && /^[\w:-]+$/.test(n.id) ? [n.id] : []))
    : [];
  return ids.length ? `${ids.map((id) => `.level-graph .react-flow__node[data-id="${id}"]`).join(",\n")} { --at-work: ""; }` : "";
}

// One colour per kind of card, the key's (components/graph-key.tsx, globals.css) and the overview's: work a member may
// take, is taking or has done in the app's blue (BetterDiagrams' own task); work that waits on other work in slate;
// work not approved yet in stone, outlined in dashes; put to the operator in amber; stopped in rose. A journey is
// emerald, the work in no journey slate, and what the team decided in the operator's place violet: it carries the day it
// was made, and its arrows lead to the task it was decided on and the work that followed. The editor's checks leave
// out what doesn't fit a task graph: tasks with no dependencies, no one holding open work (members claim it), and
// cycles among services.
const REGISTRY: RegistryExtensions = {
  nodeKinds: {
    [LEVEL_KINDS.ready]: { label: "Ready to build", fill: "#082f49", accent: "#7dd3fc", text: "#e0f2fe", icon: "none" },
    [LEVEL_KINDS.progress]: { label: "In progress", fill: "#172554", accent: "#93b2ff", text: "#dbeafe", icon: "none" },
    [LEVEL_KINDS.done]: { label: "Done", fill: "#052e16", accent: "#70d49c", text: "#bbf7d0", icon: "none" },
    // Done, where a run of the queue picks up from: faded by globals.css.
    [LEVEL_KINDS.lead]: { label: "Done", fill: "#052e16", accent: "#70d49c", text: "#bbf7d0", icon: "none" },
    [LEVEL_KINDS.journey]: { label: "Journey", fill: "#1e293b", accent: "#cbd5e1", text: "#f1f5f9", icon: "layers" },
    [LEVEL_KINDS.none]: { label: "Tasks", fill: "#0f172a", accent: "#94a3b8", text: "#e2e8f0", icon: "folder" },
    [LEVEL_KINDS.unapproved]: { label: "Not approved yet", fill: "#1c1917", accent: "#a8a29e", text: "#e7e5e4", icon: "none" },
    [LEVEL_KINDS.idea]: { label: "Not approved yet", fill: "#1c1917", accent: "#a8a29e", text: "#e7e5e4", icon: "none" },
    // A piece of the bar over a card on the top level, coloured by globals.css.
    [LEVEL_KINDS.bar]: { label: "", fill: "#1c1917", accent: "#a8a29e", text: "#e7e5e4", icon: "none" },
    [LEVEL_KINDS.question]: { label: "Question", fill: "#451a03", accent: "#fbbf24", text: "#fde68a", icon: "none" },
    [LEVEL_KINDS.blocked]: { label: "Blocked", fill: "#4c0519", accent: "#fb7185", text: "#fecdd3", icon: "none" },
    [LEVEL_KINDS.waiting]: { label: "Waiting on other work", fill: "#0f172a", accent: "#94a3b8", text: "#cbd5e1", icon: "none" },
    [LEVEL_KINDS.decision]: { label: "Team decision", fill: "#2e1065", accent: "#a78bfa", text: "#ddd6fe", icon: "balance" },
  },
  lintRules: { "no-orphans": null, "no-cycles": null, "task-unassigned": null },
};
// The same hues dark enough to read on a light card (the registry's are for a dark canvas); a task in the app's blue.
const LIGHT_ACCENTS: Record<string, string> = {
  [LEVEL_KINDS.ready]: "#0369a1",
  [LEVEL_KINDS.progress]: "#1f4bc6",
  [LEVEL_KINDS.done]: "#17663f",
  [LEVEL_KINDS.lead]: "#17663f",
  [LEVEL_KINDS.journey]: "#334155",
  [LEVEL_KINDS.none]: "#475569",
  [LEVEL_KINDS.unapproved]: "#78716c",
  [LEVEL_KINDS.idea]: "#78716c",
  [LEVEL_KINDS.question]: "#b45309",
  [LEVEL_KINDS.blocked]: "#be123c",
  [LEVEL_KINDS.waiting]: "#475569",
  [LEVEL_KINDS.decision]: "#6d28d9",
};

// The app's own colours (globals.css) in place of BetterDiagrams' slate: the canvas is the page's ground, the bar, the
// legend and the cards the panels' surface. Written out rather than the app's variables, since a picture export takes
// them out of the page; the type and the corners are the app's own.
const PAPER = {
  bg: "#eceef0",
  surface: "#fbfbfc",
  surface2: "#e2e5e8",
  border: "#d5d8dc",
  text: "#111315",
  textDim: "#50575e",
  accent: "#1f4bc6",
  accentInk: "#ffffff",
  gridDot: "#d0d4d8",
  shadowInk: "rgb(17 19 21 / 16%)",
};
const NIGHT = {
  bg: "#0c0d0f",
  surface: "#15171a",
  surface2: "#07080a",
  border: "#2c2f33",
  text: "#e8eaec",
  textDim: "#959ca4",
  accent: "#93b2ff",
  accentInk: "#0c0d0f",
  gridDot: "#23262a",
  shadowInk: "rgb(0 0 0 / 55%)",
};
const TYPE = { font: "var(--font-text)", mono: "var(--font-code)", radius: "4px" };

interface Props {
  diagram: Record<string, unknown>;
  dark: boolean;
  narrow: boolean;
  filename: string;
  // Called when it opens and on every move to another level (the card it's inside, or null for the top), once the
  // editor has fitted the level to the box.
  onLevel: (level: string | null) => void;
  // Where the editor's handle goes once it's there.
  handle: { current: StudioHandle | null };
  // Only the level's first steps are in view: its bar says the rest is a drag away.
  partial: boolean;
}

// The editor, and all of the package it needs, load in the browser once the page is there: none of it is drawn on the
// server, and the page's own script stays small.
const Studio = dynamic(
  async () => {
    const bd = await import("@mosphere/better-diagrams");
    const validate = bd.registryValidateOptions(bd.createRegistry(REGISTRY));
    const light = { ...bd.LIGHT_THEME, ...PAPER, ...TYPE, nodeAccents: { ...bd.LIGHT_THEME.nodeAccents, ...LIGHT_ACCENTS } };
    const night = { ...bd.DARK_THEME, ...NIGHT, ...TYPE };
    return function LevelStudio({ diagram, dark, filename, onLevel, handle, partial }: Props) {
      const doc = useMemo(() => bd.validateTemplate(diagram, validate), [diagram]);
      // Open the level the address asks for once, when the editor is there: inside a card that holds something, or
      // where a task is. With nothing asked for and no journeys, the only card is the work in none: open it.
      const opened = useRef(false);
      const ready = useCallback(
        (studio: StudioHandle | null) => {
          if (!studio || opened.current) return;
          opened.current = true;
          handle.current = studio;
          // A card's own id (the tasks in no journey, or a decision's, d7), or a task's number.
          const asked = new URLSearchParams(window.location.search).get("at");
          const at = asked ? (doc.nodes.some((n) => n.id === asked) ? asked : `t${asked}`) : null;
          const top = doc.nodes.filter((n) => !n.parentId && !n.id.startsWith("bar:"));
          const open = at && doc.nodes.some((n) => n.id === at) ? at : top.length === 1 && top[0]!.id === NO_JOURNEY ? NO_JOURNEY : null;
          if (!open) return;
          if (doc.nodes.some((n) => n.parentId === open)) studio.drillTo([open]);
          else studio.navigateTo(open);
        },
        [doc, handle]
      );
      // Passing no state lets Next's router follow the address (its own state would make it skip the change).
      // It reports the level on opening too, so the first level is settled here as well as each one after it.
      const moved = useCallback(
        (stack: string[]) => {
          const url = new URL(window.location.href);
          const level = stack.at(-1);
          if (level) url.searchParams.set("at", level.replace(/^t/, ""));
          else url.searchParams.delete("at");
          window.history.replaceState(null, "", url);
          onLevel(level ?? null);
        },
        [onLevel]
      );
      return (
        <bd.ArchitectureStudio
          ref={ready}
          value={doc}
          registry={REGISTRY}
          readOnly
          welcome={false}
          minimap={false}
          // The key above the drawing says what its cards mean; the editor's own counts what it sees as tasks.
          legend={false}
          theme={dark ? night : light}
          filename={filename}
          onFocusChange={moved}
          toolbarExtras={partial ? <span className="graph-partial">More to the right: drag the sheet, or Fit for all of it</span> : null}
        />
      );
    };
  },
  { ssr: false, loading: () => <p className="empty">Drawing the graph…</p> }
);

// Whether a media query holds, kept up to date (false on the server, which draws none of this).
const DARK = "(prefers-color-scheme: dark)";
const NARROW = "(max-width: 560px)";
function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (changed: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    [query]
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false
  );
}

// The editor fits a level to the box at up to two and a half times life size, so a level of two cards would fill the
// window with them. Once the view has been still for a moment after a fit, anything over life size goes back to it with
// the editor's own 100% key, which keeps the middle where it is; then `done`. Pressed by the script, not the person:
// their own zooming afterwards is left alone.
// A level fitted smaller than READABLE is fitted again to its first steps instead (`first`, which says whether it did),
// at a size its cards can be read at; the rest is a drag away.
const READABLE = 50;
function settle(box: HTMLElement | null, done: () => void, first?: () => boolean) {
  if (!box) return;
  let last = "";
  let still = 0;
  let polls = 0;
  const timer = window.setInterval(() => {
    const reset = box.querySelector<HTMLButtonElement>(".as-zoom");
    const now = reset?.textContent ?? "";
    still = now === last ? still + 1 : 0;
    last = now;
    polls += 1;
    // At least 0.6 s, for the fit to start, and still for 0.3 s; never longer than 4 s.
    if (polls < 6 || (still < 3 && polls < 40)) return;
    window.clearInterval(timer);
    const zoom = Number.parseInt(now, 10);
    if (reset && zoom > 100) {
      reset.click();
      // The key's own move takes 120 ms.
      window.setTimeout(done, 160);
    } else if (zoom < READABLE && first?.()) window.setTimeout(done, 400);
    else done();
  }, 100);
}

// The level a card is on, or opens: the card itself when something is inside it, else the one it's inside (null for
// the top). `at` is a card's id or a task's number, as in the address.
type Card = { id: string; parentId?: string | null; x: number; y: number; w: number; h: number };
function levelOf(nodes: Card[], at: string | null): string | null {
  const top = nodes.filter((n) => !n.parentId && !n.id.startsWith("bar:"));
  if (!at) return top.length === 1 && top[0]!.id === NO_JOURNEY ? NO_JOURNEY : null;
  const card = nodes.find((n) => n.id === at) ?? nodes.find((n) => n.id === `t${at}`);
  if (!card) return null;
  return nodes.some((n) => n.parentId === card.id) ? card.id : (card.parentId ?? null);
}
// How tall the sheet is for a level: its cards fitted to the sheet's width (at most at life size), with room around
// them, under the editor's two bars; at least MIN, at most most of the window. A level wider than it is tall leaves no
// band of empty sheet above and below it.
const MIN_SHEET = 380;
const BARS = 112;
function sheetFor(nodes: Card[], level: string | null, width: number): number | null {
  const on = nodes.filter((n) => (n.parentId ?? null) === level);
  if (!on.length || width <= 0) return null;
  const left = Math.min(...on.map((n) => n.x));
  const right = Math.max(...on.map((n) => n.x + n.w));
  const top = Math.min(...on.map((n) => n.y));
  // A card's text wraps and it grows: a little more than it was given.
  const bottom = Math.max(...on.map((n) => n.y + n.h + 36));
  // The level's own frame around it, when inside a card, and the editor's margin when it fits.
  const frame = level ? 96 : 48;
  const scale = Math.min(1, (width - 48) / (right - left + frame));
  return Math.round(Math.min(Math.max(MIN_SHEET, (bottom - top + frame) * scale + BARS + 56), window.innerHeight * 0.9));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The day in the browser's own zone, as a diagram dates a card (YYYY-MM-DD).
const localDay = (at: string): string => {
  const then = new Date(at);
  const two = (n: number): string => String(n).padStart(2, "0");
  return Number.isNaN(then.getTime()) ? at.slice(0, 10) : `${then.getFullYear()}-${two(then.getMonth() + 1)}-${two(then.getDate())}`;
};

// `moments`: when each dated card happened (a decision's id to its ISO time). The page dates them in UTC, not knowing
// where its reader is; here they're dated again, by the reader's own day.
export function LevelGraph({ diagram, filename, moments }: { diagram: Record<string, unknown>; filename: string; moments?: Record<string, string> }) {
  const local = useMemo(() => {
    const nodes = diagram["nodes"];
    if (!moments || !Array.isArray(nodes)) return diagram;
    // The days in words the page wrote in UTC ("25 Nov 2026", and "25 Nov" on the tasks a decision was about), in the
    // reader's own: the same day the rest of the page gives.
    const swaps = Object.values(moments).flatMap((at) => {
      const then = new Date(at);
      if (Number.isNaN(then.getTime())) return [];
      const utc = [then.getUTCDate(), MONTHS[then.getUTCMonth()], then.getUTCFullYear()] as const;
      const here = [then.getDate(), MONTHS[then.getMonth()], then.getFullYear()] as const;
      return utc.join(" ") === here.join(" ")
        ? []
        : [
            [utc.join(" "), here.join(" ")],
            [`${utc[0]} ${utc[1]}`, `${here[0]} ${here[1]}`],
          ];
    });
    const swap = (text: string) => swaps.reduce((out, [from, to]) => out.split(from!).join(to!), text);
    return {
      ...diagram,
      nodes: nodes.map((n: { id: string; description?: string }) => ({
        ...n,
        ...(moments[n.id] ? { date: localDay(moments[n.id]!) } : {}),
        ...(swaps.length && n.description ? { description: swap(n.description) } : {}),
      })),
    };
  }, [diagram, moments]);
  const dark = useMedia(DARK);
  // On a phone the legend would cover most of the canvas.
  const narrow = useMedia(NARROW);
  const box = useRef<HTMLDivElement>(null);
  // The cards show once the first level has settled, so they don't open large and then shrink (globals.css); at the
  // latest after 5 s, whatever happened.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), 5000);
    return () => window.clearTimeout(timer);
  }, []);
  // The level it's on (undefined until it's known, in the browser), and the sheet's height for it.
  const [focus, setFocus] = useState<string | null | undefined>(undefined);
  const cards = useMemo(() => (Array.isArray(local["nodes"]) ? (local["nodes"] as Card[]) : []), [local]);
  const handle = useRef<StudioHandle | null>(null);
  const focused = useRef<string | null>(null);
  focused.current = focus ?? null;
  // Whether only the first steps of a level are in view, with more to drag to.
  const [partial, setPartial] = useState(false);
  // The cards of the level in view that fit its width at about 85%, from its left: fitted to those.
  const first = useCallback((): boolean => {
    const studio = handle.current;
    const width = box.current?.clientWidth ?? 0;
    const on = cards.filter((n) => (n.parentId ?? null) === focused.current);
    if (!studio || !width || !on.length) return false;
    const left = Math.min(...on.map((n) => n.x));
    const fits = on.filter((n) => n.x + n.w <= left + (width - 80) / 0.85);
    if (!fits.length || fits.length === on.length) return false;
    studio.fitView(fits.map((n) => n.id));
    setPartial(true);
    return true;
  }, [cards]);
  const level = useCallback(() => {
    setPartial(false);
    settle(box.current, () => setShown(true), first);
  }, [first]);
  useEffect(() => setFocus(levelOf(cards, new URLSearchParams(window.location.search).get("at"))), [cards]);
  const [sheet, setSheet] = useState<number | null>(null);
  useEffect(() => {
    if (focus === undefined || !box.current) return;
    const size = () => setSheet(sheetFor(cards, focus, box.current?.clientWidth ?? 0));
    size();
    window.addEventListener("resize", size);
    return () => window.removeEventListener("resize", size);
  }, [cards, focus, narrow]);
  // Once the editor has fitted a level, a new height fits it again, settled as any is.
  const sized = useRef<number | null>(null);
  useEffect(() => {
    if (sheet === null) return;
    const before = sized.current;
    sized.current = sheet;
    if (before === null || before === sheet) return;
    const timer = window.setTimeout(() => {
      handle.current?.fitView();
      level();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [sheet, level]);
  const moved = useCallback(
    (at: string | null) => {
      setFocus(at);
      level();
    },
    [level]
  );
  const atWork = useMemo(() => atWorkRule(diagram["nodes"]), [diagram]);
  // On a phone the graph is a list (components/graph-steps.tsx): a drawing that wide would be too small to read.
  if (narrow) return null;
  return (
    <div
      ref={box}
      className="level-graph"
      style={{ ...(sheet ? { height: sheet } : {}), "--spark": SPARK } as CSSProperties}
      data-shown={shown ? "" : undefined}
      data-partial={partial ? "" : undefined}
      // The editor's Fit keys fit at up to the same size: settled the same way, but the whole level, as asked.
      onClickCapture={(event) => {
        const key = (event.target as Element).closest("button");
        if (key?.matches(".react-flow__controls-fitview") || (key?.matches(".as-toolbar .as-btn") && key.textContent === "Fit")) {
          setPartial(false);
          settle(box.current, () => setShown(true));
        }
      }}
    >
      {atWork ? <style>{atWork}</style> : null}
      <Studio diagram={local} dark={dark} narrow={narrow} filename={filename} onLevel={moved} handle={handle} partial={partial} />
    </div>
  );
}
