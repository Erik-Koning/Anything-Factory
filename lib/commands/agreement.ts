// a6g agreement <team>: the working agreement between the operator and a team (lib/tasks/agreement.ts): how readily
// it asks them, which topics are always or never asked, and their standing instructions. With no options it shows the
// one in force, how the check-ins have gone and every earlier version; with some, it records a new one, which holds
// from that moment and reaches the planner at once (a control, like a6g pause and a6g budget). The operator's alone.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadTeam } from "../config.ts";
import { PACKAGE, type RegistryEntry, versionDir } from "../paths.ts";
import { operatorOnly } from "../session.ts";
import {
  DIRECTION_REVIEWS,
  type DirectionSetting,
  type Agreement,
  type AgreementContact,
  agreementChanges,
  agreementFrom,
  agreementLines,
  DEFAULT_AGREEMENT,
  isReserved,
  isTopic,
  LEVELS,
  sameAgreement,
  settingOf,
  TOPICS,
  type TopicSetting,
} from "../tasks/agreement.ts";
import { agreementControl, agreementOf, type Control } from "../tasks/controls.ts";
import { calibrationHints, checkIns, councilTightened, type Hint } from "../tasks/decisions.ts";
import { OPERATOR, Refused } from "../tasks/model.ts";
import { openStore } from "../tasks/store.ts";
import { die, localTime, minutes, parseArgs, text as optionText } from "../util.ts";
import { entryFor, recordControl } from "./team.ts";

const SETTABLE = TOPICS.filter((topic) => !isReserved(topic));
const USAGE = `usage: a6g agreement <team>                      the working agreement in force, how it has gone, and its history
       a6g agreement <team> [--level ${LEVELS.join("|")}]
                            [--ask <topics>] [--council <topics>] [--never <topics>] [--follow <topics>]
                                                   (${SETTABLE.join(", ")}) always ask you; leave it to the
                                                   team's council, which settles it when every seat agrees and asks
                                                   you when it doesn't (or the team has none); never ask; follow the level
                            [--notes "<your standing instructions>" | --notes-file <file> | --clear-notes]
                            [--messages digest --every <2h|30m|1d> | --messages priority | --messages team]
                                                   how often a message may reach you: everything open together at
                                                   most once per window, each as soon as it's needed, or as the
                                                   team's own settings say (team.json contact)
                            [--direction on|asked|off|default [--direction-every <cycles>]]
                                                   direction proposals: when the team has capacity and a step back
                                                   every few cycles; only when you ask; never; or as its mode has it
                            [--reset]              back to the default: balanced, scope left to the council (always
                                                   asked where the team has none), no instructions`;

// Whether the team's operator is technical and whether it has a council (team.json), for how the agreement reads; a
// checkout that can't be read (another machine's, a broken team.json) reads as technical, with none.
function operatorOf(entry: RegistryEntry): { technical: boolean; council: boolean } {
  try {
    const team = loadTeam(entry.home, { strict: false });
    return { technical: team.operator.technical, council: Boolean(team.roles["councillor"]) };
  } catch {
    return { technical: true, council: false };
  }
}

const whoSet = (by: string): string => (by.startsWith("web:") ? "the operator, on the web app" : "the operator");
const topicsIn = (value: string | undefined, flag: string): string[] => {
  const names = (value ?? "")
    .split(/[\s,]+/)
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  for (const name of names) {
    if (!isTopic(name)) die(`--${flag}: there's no topic ${name} (${SETTABLE.join(", ")})`);
    if (isReserved(name)) die(`--${flag}: ${name} is always asked (Article 3): it isn't the agreement's to set`);
  }
  return names;
};

export async function agreement(argv: string[]): Promise<number> {
  operatorOnly("agreement");
  const { positional, options } = parseArgs(argv, { booleans: ["clear-notes", "reset", "help"] });
  if (options["help"] === true) {
    console.info(USAGE);
    return 0;
  }
  const known = [
    "level",
    "ask",
    "council",
    "never",
    "follow",
    "notes",
    "notes-file",
    "clear-notes",
    "messages",
    "every",
    "direction",
    "direction-every",
    "reset",
  ];
  const unknown = Object.keys(options).filter((key) => key !== "--" && !known.includes(key));
  if (unknown.length) die(`${USAGE}\n(not ${unknown.map((k) => `--${k}`).join(", ")})`);
  const entry = entryFor(positional[0] ?? die(USAGE));
  // A team on a factory version that keeps no working agreement would never read one. The command line hands a
  // team's commands to its own version only when the team is the first argument and this runs from an installed
  // version (bin/a6g.ts), so it's refused here as well.
  const pinned = versionDir(entry.version);
  if (existsSync(pinned) && !existsSync(join(pinned, "lib", "commands", "agreement.ts")))
    die(
      `agreement: ${entry.name} runs factory ${entry.version}, which keeps no decision log or working agreement; a6g upgrade ${entry.name} moves it to ${PACKAGE.version}`
    );
  const tasks = entry.tasks ?? die(`${entry.name} keeps its tickets on a GitHub board, which has no working agreement`);
  const operator = operatorOf(entry);
  const store = await openStore({ name: entry.name, tasks }, entry.run);
  let controls: Control[];
  let stats: ReturnType<typeof checkIns>;
  let hints: Hint[];
  // The topics a council only advises on since the operator overturned one of its decisions there.
  let tightened: ReturnType<typeof councilTightened>;
  try {
    controls = await store.controls.all();
    const [decisions, all] = [await store.decisions.all(), await store.tasks.all()];
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    stats = checkIns(decisions, all, controls, since);
    hints = calibrationHints(decisions, all, controls, agreementOf(controls).agreement, since, operator);
    tightened = councilTightened(decisions, controls);
  } finally {
    await store.close();
  }
  const current = agreementOf(controls);
  const changing = known.some((key) => options[key] !== undefined);

  if (!changing) {
    const versions = controls.filter((c) => c.kind === "agreement");
    const history = versions.map((c, i) => {
      const before = i ? agreementOf(versions.slice(0, i)).agreement : DEFAULT_AGREEMENT;
      const changes = agreementChanges(before, agreementOf([c]).agreement);
      return `  ${c.id}  ${localTime(new Date(c.at))}  ${whoSet(c.by)}: ${changes.join("; ") || "nothing in it differed"}`;
    });
    console.info(
      [
        current.control
          ? `${entry.name}'s working agreement (${current.control.id}, set by ${whoSet(current.control.by)} at ${localTime(new Date(current.control.at))}):`
          : `${entry.name}'s working agreement (the default: you haven't changed it):`,
        ...agreementLines(current.agreement, operator),
        current.agreement.notes ? `\nYour standing instructions:\n\n${current.agreement.notes}` : "No standing instructions.",
        "",
        `The last 30 days: ${stats.asked} asked of you, ${stats.decided} decided for you (${stats.flagged} flagged, ${stats.overturned} overturned); ${stats.toReview} to review now (a6g decision list --to-review, in the team's checkout).`,
        ...(stats.council.held
          ? [
              `Its council: ${stats.council.held} held, ${stats.council.settled} settled${stats.council.overturned ? ` (${stats.council.overturned} of them overturned by you)` : ""}, ${stats.council.asked} left with you${stats.council.sentUp ? ` (${stats.council.sentUp} because a seat said it was yours)` : ""}.`,
            ]
          : []),
        ...tightened.map(
          (t) =>
            `The council only advises on ${t.topic} now: you overturned ${t.decision}, which it had settled. To let it settle ${t.topic} again: a6g agreement ${entry.name} --council ${t.topic}`
        ),
        ...(hints.length
          ? [
              "",
              "What your reviews and answers suggest (yours to take or leave):",
              ...hints.map((h) => `  ${h.why} a6g agreement ${entry.name} ${h.flag}`),
            ]
          : []),
        ...(history.length ? ["", "History:", ...history] : []),
        "",
        `Change it: a6g agreement ${entry.name} --level ${LEVELS.join("|")} [--ask cost] [--council scope] [--never design] [--notes "…"] [--messages digest --every 4h]`,
      ].join("\n")
    );
    return 0;
  }

  // What was asked for, made of an agreement: the one in force, or with --reset the default.
  const sets: [string, TopicSetting][] = [
    ["ask", "ask"],
    ["council", "council"],
    ["never", "decide"],
    ["follow", "follow"],
  ];
  const named = new Map<string, [string, TopicSetting]>();
  for (const [flag, rule] of sets)
    for (const topic of topicsIn(optionText(options[flag]), flag)) {
      if (named.has(topic)) die(`${topic} is in both --${named.get(topic)?.[0]} and --${flag}: say one`);
      named.set(topic, [flag, rule]);
    }
  if (!operator.technical && named.get("technical")?.[1] === "ask")
    die("--ask technical: this team's operator isn't technical (team.json operator.technical), so the platform and the stack are never asked");
  if ([options["notes"], options["notes-file"], options["clear-notes"]].filter((v) => v !== undefined).length > 1)
    die("give the standing instructions one way: --notes, --notes-file or --clear-notes");
  let notes: string | null = null;
  const file = optionText(options["notes-file"]);
  if (options["clear-notes"]) notes = "";
  else if (file !== undefined) {
    try {
      notes = readFileSync(resolve(file), "utf8");
    } catch {
      die(`can't read ${file}`);
    }
  } else if (options["notes"] !== undefined) notes = optionText(options["notes"]) ?? die('--notes "<your standing instructions>" (or --clear-notes)');
  const level = options["level"] === undefined ? null : (optionText(options["level"]) ?? die(`--level ${LEVELS.join("|")}`));
  // How often a message may go: a digest with its window, each as it's needed, or the team's own setting again.
  const MESSAGES = "--messages digest --every <2h|30m|1d>, --messages priority, or --messages team (as team.json contact says)";
  const messages = options["messages"] === undefined ? undefined : (optionText(options["messages"]) ?? die(MESSAGES));
  if (messages !== undefined && !["digest", "priority", "team"].includes(messages)) die(MESSAGES);
  if (options["every"] !== undefined && messages !== "digest") die(`--every is a digest's window: ${MESSAGES}`);
  let contact: AgreementContact | "team" | undefined;
  if (messages === "team") contact = "team";
  else if (messages === "priority") contact = { mode: "priority", everyMin: 0 };
  else if (messages === "digest") {
    let every: number;
    try {
      every = minutes(optionText(options["every"]) ?? die(`a digest goes at most once per window: ${MESSAGES}`), 0);
    } catch (error) {
      die(`--every: ${(error as Error).message}`);
    }
    contact = { mode: "digest", everyMin: Math.round(every) };
  }
  // Direction proposals: on, only when asked, off, or as the team's mode has them again (default).
  const DIRECTION = `--direction ${DIRECTION_REVIEWS.join("|")}|default [--direction-every <cycles>]`;
  const directionArg = options["direction"] === undefined ? undefined : (optionText(options["direction"]) ?? die(DIRECTION));
  if (directionArg !== undefined && ![...DIRECTION_REVIEWS, "default"].includes(directionArg)) die(DIRECTION);
  if (options["direction-every"] !== undefined && directionArg !== "on") die(`--direction-every goes with --direction on: ${DIRECTION}`);
  const directionOf = (base: Agreement): DirectionSetting | undefined =>
    directionArg === undefined
      ? base.direction
      : directionArg === "default"
        ? undefined
        : ({ reviews: directionArg, every: optionText(options["direction-every"]) ?? base.direction?.every ?? 3 } as unknown as DirectionSetting);
  const build = (inForce: Agreement): Agreement => {
    const base = options["reset"] ? DEFAULT_AGREEMENT : inForce;
    // Each topic as it's set now (the list of those left to the council is made again from these).
    const topics: Record<string, TopicSetting> = Object.fromEntries(SETTABLE.map((topic) => [topic, settingOf(base, topic)]));
    for (const [topic, [, rule]] of named) topics[topic] = rule;
    const made = agreementFrom({
      level: level ?? base.level,
      topics,
      notes: notes ?? base.notes,
      contact: contact ?? base.contact,
      direction: directionOf(base),
    });
    return "problem" in made ? die(made.problem) : made;
  };
  // Leaving a topic to the council again, after an overturn made it advise there, is recorded though nothing in the
  // agreement differs: the agreement set anew is where the council starts afresh.
  const again = tightened.filter((t) => named.get(t.topic)?.[1] === "council").map((t) => t.topic);
  if (sameAgreement(build(current.agreement), current.agreement) && !again.length) {
    console.info(`a6g: ${entry.name}'s working agreement is that already; nothing was recorded`);
    return 0;
  }
  // Made of the agreement in force as the control is recorded, read again there: a change from the web app a moment
  // ago is built on, not written over.
  let before = current.agreement;
  let made = before;
  const control = await recordControl(entry, async (store) => {
    before = agreementOf(await store.controls.all()).agreement;
    made = build(before);
    if (sameAgreement(made, before) && !again.length) throw new Refused(`${entry.name}'s working agreement is that already; nothing was recorded`);
    return agreementControl(entry.name, OPERATOR, made);
  });
  console.info(
    [
      `a6g: ${entry.name}'s working agreement is now ${control.id}: ${[...agreementChanges(before, made), ...again.map((topic) => `the council settles ${topic} again`)].join("; ")}.`,
      ...agreementLines(made, operator),
      "It holds from now; the planner is told, and re-checks its open questions against it.",
    ].join("\n")
  );
  return 0;
}
