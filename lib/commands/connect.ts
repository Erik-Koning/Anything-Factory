// a6g connect: the ways the factory reaches the operator away from this Mac (lib/channels.ts). The watchdog sends its
// alerts and the planner's outbox through each, and passes their replies to the planner.
//
//   a6g connect                                   what's connected
//   a6g connect email [--to <address>] [--from <sender>] [--replies <domain> | --no-replies]
//   a6g connect whatsapp [--phone-number-id <id>] [--account-id <id>] [--to <number>]
//   a6g connect heartbeat <url>                   an outside check the watchdog pings, which tells them when it stops
//   a6g connect mongo [--machine <name>] [--no-check]   this machine's connection to a team's shared task graph
//   a6g connect app [--url <url>] [--machine <name>] [--no-open]   link this machine to the operator's account on the
//                                                 web app, which shows them it and the teams it runs (lib/fleet.ts)
//   a6g connect app --signed | --unsigned   whether the teams it leads act only on asks the web app signed
//   a6g connect app --projects <dir> | --no-projects   whether this machine starts the projects the web app asks for,
//                                                 in that folder only (lib/orders.ts); off until it's said here
//   a6g connect email|whatsapp|heartbeat|app --test   send another test message, ping, or report
//   a6g disconnect email|whatsapp|heartbeat|app
//   a6g connect webhooks|events|… --team <team>   a team's connections to other tools (./connections.ts)
//
// Email goes through Resend with the operator's own API key (lib/email.ts); WhatsApp through their WhatsApp Business
// number on Meta's Cloud API (lib/whatsapp.ts). Each key or token is typed at a prompt or piped in, goes in the
// Keychain, and is kept only after a test message goes through (or, for WhatsApp, while Meta reviews the template).
// The heartbeat (lib/heartbeat.ts) is kept only after a test ping goes through. The web app's link (lib/app.ts) is
// made by signing in to the app in a browser and approving this machine there.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  APP_FILE,
  appSettings,
  appUrl,
  awaitLink,
  DEFAULT_APP,
  forgetLink,
  hasAppLink,
  readAppLink,
  saveLink,
  sendReport,
  setProjects,
  signedOnly,
  startLink,
  takeSignedOnly,
  unlinkSelf,
} from "../app.ts";
import { IDLE_DAYS } from "../fleet.ts";
import { guardedFolder } from "../orders.ts";
import { MACHINE_NAME, machineName, saveMachineName, savedMachineName, teamsHere } from "../machine.ts";
import { type InTheWay, nameInTheWay } from "../on-team.ts";
import { driver, MONGO_URI, shownUri } from "../tasks/mongo.ts";
import { forgetUri, hasUri, readUri, storeUri } from "../tasks/mongoUri.ts";
import { hostname } from "node:os";
import { createInterface } from "node:readline/promises";
import {
  ADDRESS,
  canReadReplies,
  DEFAULT_FROM,
  EMAIL_FILE,
  emailSettings,
  forgetEmail,
  readKey,
  RESEND_KEY,
  saveEmailSettings,
  sendEmail,
  storeKey,
} from "../email.ts";
import { recordSend } from "../channels.ts";
import { forgetHeartbeat, HEARTBEAT_FILE, heartbeatSettings, heartbeatUrl, hostOf, lastPing, ping, saveHeartbeat } from "../heartbeat.ts";
import { A6G_HOME, entryOf, readRegistry, teamFile } from "../paths.ts";
import { platform } from "../platform/index.ts";
import { operatorOnly } from "../session.ts";
import { connectionJobs, connectionsStatus, connectKind, disconnectKind, isConnection, KIND_IDS } from "./connections.ts";
import { ensureWatchdog, watchdogInstalled } from "./watchdog.ts";
import { die, localTime, parseArgs, readJson, text } from "../util.ts";
import {
  businessNumber,
  ensureTemplate,
  forgetWhatsApp,
  readToken,
  saveWhatsAppSettings,
  sendWhatsApp,
  storeToken,
  TEMPLATE,
  WHATSAPP_FILE,
  type WhatsAppSettings,
  whatsappSettings,
} from "../whatsapp.ts";
import { teamNames } from "./team.ts";
import { machineNeeds, machineReport } from "./watchdog.ts";
import { keychainVault, keyIdOf, machineSealKey } from "../seal-key.ts";
import { shownKeyId } from "../tasks/sealed.ts";

const TEST_SUBJECT = "[Anything Factory] Email is connected";
const testText = (replies: boolean): string => `This is Anything Factory on ${hostname()}. From now on the watchdog emails you here when a team needs you:

- a planner waiting for your answer, or stuck;
- a planner that couldn't start, or T3 Code down;
- a message the planner left in its outbox.
${replies ? "\nReply to any of them and your answer goes to that team's planner.\n" : ""}
a6g disconnect email turns this off.
`;

// The operator's address from the registered teams' team.json, when they all name the same one.
function ownerOfTeams(): string | undefined {
  const owners = new Set<string>();
  for (const name of teamNames()) {
    const home = readRegistry(name)?.home;
    try {
      const owner = home ? readJson<{ owner?: string }>(teamFile(home))?.owner : undefined;
      if (owner) owners.add(owner);
    } catch {}
  }
  return owners.size === 1 ? [...owners][0] : undefined;
}

export async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

// A line typed without echo, for the key. Ctrl-C stops; Ctrl-D ends the line like Enter.
export function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stdout.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((done) => {
    let typed = "";
    const finish = (): void => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === "\u0003") {
          finish();
          process.exit(130);
        }
        if (char === "\r" || char === "\n" || char === "\u0004") {
          finish();
          return done(typed.trim());
        }
        typed = char === "\u007f" ? typed.slice(0, -1) : typed + char;
      }
    };
    stdin.on("data", onData);
  });
}

function status(): number {
  const settings = emailSettings();
  if (!settings) console.info("email  not connected: a6g connect email");
  else if (!readKey()) console.info(`email  ${settings.to}, but its key isn't in the ${platform.vault} any more: a6g connect email`);
  else
    console.info(
      `email  to ${settings.to}, from ${settings.from}, ${settings.replyDomain ? `replies through ${settings.replyDomain}` : "no replies"}, since ${localTime(new Date(settings.connectedAt))} (a6g connect email --test sends one)`
    );
  return 0;
}

async function sendTest(): Promise<number> {
  const settings = emailSettings();
  const key = readKey();
  if (!settings || !key) die("email isn't connected: a6g connect email");
  const problem = await sendEmail(settings, key, TEST_SUBJECT, testText(Boolean(settings.replyDomain)));
  if (problem) {
    console.error(`a6g: ${problem}`);
    return 1;
  }
  recordSend("email", null);
  console.info(`a6g: sent a test email to ${settings.to}`);
  return 0;
}

async function connectEmail(argv: string[]): Promise<number> {
  const { options } = parseArgs(argv, { booleans: ["test", "no-replies"] });
  if (options["test"]) return sendTest();
  const interactive = Boolean(process.stdin.isTTY);
  const previous = emailSettings();
  const from = text(options["from"]) ?? previous?.from ?? DEFAULT_FROM;
  if (!/@/.test(from)) die(`--from: a sender address, like "Anything Factory <a6g@example.com>"`);

  if (interactive)
    console.info(`Anything Factory emails you through Resend, with your own API key:
  1. Sign up at https://resend.com with the address you want the emails at (the free plan sends 100 a day).
  2. Create an API key at https://resend.com/api-keys: with full access, so your replies can reach your teams,
     or with sending access only, for email one way.
Until you verify a domain at Resend, it sends only to the address you signed up with.
`);
  const known = previous?.to ?? ownerOfTeams();
  let to = text(options["to"]);
  if (!to && interactive) to = (await ask(`Your email address${known ? ` [${known}]` : ""}: `)) || known;
  to ??= known;
  if (!to) die("name the address to email: a6g connect email --to <address>");
  if (!ADDRESS.test(to)) die(`${to} isn't an email address`);

  const key = interactive ? await askHidden("Resend API key (it isn't shown): ") : readFileSync(0, "utf8").trim();
  if (!RESEND_KEY.test(key)) die("that isn't a Resend API key (they start with re_); create one at https://resend.com/api-keys");

  // Replies come back through the account's receiving domain (Resend > Emails > Receiving, <id>.resend.app).
  let replyDomain = options["no-replies"] ? undefined : (text(options["replies"]) ?? previous?.replyDomain);
  if (!replyDomain && !options["no-replies"] && interactive) {
    const domain = await ask("Your Resend receiving address or its domain, for replies (Resend > Emails > Receiving; Enter for none): ");
    replyDomain = domain.replace(/^.*@/, "") || undefined;
  }
  if (replyDomain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(replyDomain)) die(`${replyDomain} isn't a domain, like abc123.resend.app`);
  if (replyDomain) {
    const problem = await canReadReplies(key);
    if (problem) {
      console.error(`a6g: replies through ${replyDomain} won't work: ${problem}.`);
      console.error("  Use a key with full access, or connect without replies (--no-replies). Nothing was saved.");
      return 1;
    }
  }

  const problem = await sendEmail({ to, from }, key, TEST_SUBJECT, testText(Boolean(replyDomain)));
  if (problem) {
    console.error(`a6g: the test email didn't go: ${problem}`);
    if (/own email address|not verified/i.test(problem))
      console.error(
        `  Resend sends from ${DEFAULT_FROM} only to the address you signed up with. Use that one (--to), or verify a domain at https://resend.com/domains and send from it (--from).`
      );
    console.error("  Nothing was saved.");
    return 1;
  }
  if (!storeKey(key)) die(`the test email went, but the key couldn't be saved in the ${platform.vault} (${platform.vaultFailed})`, 1);
  // Reconnecting the same address keeps its start, so replies and drafts from before aren't dropped.
  const connectedAt = previous?.to === to ? previous.connectedAt : new Date().toISOString();
  saveEmailSettings({ provider: "resend", to, from, ...(replyDomain ? { replyDomain } : {}), connectedAt });
  recordSend("email", null);
  console.info(`a6g: sent a test email to ${to}. If it isn't there in a minute, look in spam and mark it as not spam.
  The watchdog now emails the planner's outbox and its alerts there${replyDomain ? ", and gives each planner your replies" : ""}.
  The key is in the ${platform.vault}, the rest in ${EMAIL_FILE}.`);
  return 0;
}

const WHATSAPP_TEST = [
  "[Anything Factory] WhatsApp is connected",
  `This is Anything Factory on ${hostname()}. The watchdog messages you here when a team needs you.`,
] as const;

function whatsappStatus(): void {
  const settings = whatsappSettings();
  if (!settings) console.info("whatsapp  not connected: a6g connect whatsapp");
  else if (!readToken()) console.info(`whatsapp  +${settings.to}, but its token isn't in the ${platform.vault} any more: a6g connect whatsapp`);
  else
    console.info(
      `whatsapp  to +${settings.to}, from number ${settings.phoneNumberId}, one way, since ${localTime(new Date(settings.connectedAt))} (a6g connect whatsapp --test sends one)`
    );
}

// The test message, once the template is approved; otherwise what Meta says about it.
async function sendWhatsAppTest(settings: WhatsAppSettings, token: string): Promise<number> {
  const template = await ensureTemplate(settings.accountId, token);
  if ("problem" in template) {
    console.error(`a6g: couldn't read the ${TEMPLATE} template: ${template.problem}`);
    return 1;
  }
  if (template.status !== "APPROVED") {
    console.info(
      `a6g: the ${TEMPLATE} template is ${template.status.toLowerCase()}${template.reason ? ` (${template.reason})` : ""}, so nothing can be sent yet. Meta usually reviews it within minutes.`
    );
    return template.status === "REJECTED" ? 1 : 0;
  }
  const problem = await sendWhatsApp(settings, token, ...WHATSAPP_TEST);
  if (problem) {
    console.error(`a6g: the test message didn't go: ${problem}`);
    return 1;
  }
  recordSend("whatsapp", null);
  console.info(`a6g: Meta accepted a test message to +${settings.to}. If it doesn't arrive in a minute, check the number.`);
  return 0;
}

async function connectWhatsApp(argv: string[]): Promise<number> {
  const { options } = parseArgs(argv, { booleans: ["test"] });
  const previous = whatsappSettings();
  if (options["test"]) {
    const token = readToken();
    if (!previous || !token) die("WhatsApp isn't connected: a6g connect whatsapp");
    return sendWhatsAppTest(previous, token);
  }
  const interactive = Boolean(process.stdin.isTTY);
  if (interactive)
    console.info(`Anything Factory messages you from your WhatsApp Business number, through Meta's Cloud API. You need:
  - the number's phone number ID and its WhatsApp Business Account ID, from your Meta app's WhatsApp > API Setup;
  - a permanent access token: a system user's, with whatsapp_business_messaging and whatsapp_business_management
    (Meta Business Settings > Users > System users).
WhatsApp lets a business message you first only with a template Meta has approved, so this adds one, ${TEMPLATE},
to the account. Replies to it don't reach your teams.
`);
  const field = async (option: string, question: string, fallback?: string): Promise<string | undefined> =>
    text(options[option]) ?? (interactive ? (await ask(`${question}${fallback ? ` [${fallback}]` : ""}: `)) || fallback : fallback);
  const phoneNumberId = await field("phone-number-id", "Phone number ID", previous?.phoneNumberId);
  if (!phoneNumberId || !/^\d+$/.test(phoneNumberId)) die("--phone-number-id: the business number's id from WhatsApp > API Setup (digits)");
  const accountId = await field("account-id", "WhatsApp Business Account ID", previous?.accountId);
  if (!accountId || !/^\d+$/.test(accountId)) die("--account-id: the WhatsApp Business Account ID from WhatsApp > API Setup (digits)");
  const to = (await field("to", "Your own WhatsApp number, with its country code", previous ? `+${previous.to}` : undefined))?.replace(/[\s()+.-]/g, "");
  if (!to || !/^\d{8,15}$/.test(to)) die("--to: your WhatsApp number with its country code, like +1 604 555 0123");

  const token = interactive ? await askHidden("Access token (it isn't shown): ") : readFileSync(0, "utf8").trim();
  if (!/^[\w.-]{20,}$/.test(token)) die("that doesn't look like a Meta access token");
  const number = await businessNumber(phoneNumberId, token);
  if ("problem" in number) {
    console.error(`a6g: couldn't reach the business number ${phoneNumberId} with that token: ${number.problem}. Nothing was saved.`);
    return 1;
  }
  const template = await ensureTemplate(accountId, token);
  if ("problem" in template) {
    console.error(`a6g: couldn't find or add the ${TEMPLATE} template on account ${accountId}: ${template.problem}.`);
    console.error("  The token needs whatsapp_business_management for that account. Nothing was saved.");
    return 1;
  }
  if (template.status === "REJECTED") {
    console.error(
      `a6g: Meta rejected the ${TEMPLATE} template${template.reason ? ` (${template.reason})` : ""}; see WhatsApp Manager. Nothing was saved.`
    );
    return 1;
  }
  // Reconnecting the same number keeps its start, so drafts from before aren't dropped.
  const connectedAt = previous?.to === to ? previous.connectedAt : new Date().toISOString();
  const settings: WhatsAppSettings = { provider: "meta", phoneNumberId, accountId, to, connectedAt };
  if (template.status === "APPROVED") {
    const problem = await sendWhatsApp(settings, token, ...WHATSAPP_TEST);
    if (problem) {
      console.error(`a6g: the test message didn't go: ${problem}. Nothing was saved.`);
      return 1;
    }
  }
  if (!storeToken(token)) die(`the token couldn't be saved in the ${platform.vault} (${platform.vaultFailed})`, 1);
  saveWhatsAppSettings(settings);
  recordSend("whatsapp", null);
  console.info(
    template.status === "APPROVED"
      ? `a6g: Meta accepted a test message from ${number.name} to +${to}. If it doesn't arrive in a minute, check the number.`
      : `a6g: connected to ${number.name}. The ${TEMPLATE} template is waiting for Meta's review, usually minutes; until then nothing can be sent. a6g connect whatsapp --test sends one once it's approved.`
  );
  console.info(`  The watchdog now sends the planner's outbox and its alerts there. The token is in the ${platform.vault}, the rest in ${WHATSAPP_FILE}.`);
  return 0;
}

function heartbeatStatus(): void {
  const settings = heartbeatSettings();
  if (!settings) console.info("heartbeat  not connected: a6g connect heartbeat <url>");
  else {
    const last = lastPing();
    console.info(
      `heartbeat  pings ${hostOf(settings.url)} each watchdog run, last ${last ? localTime(last) : "never"} (a6g connect heartbeat --test pings it)`
    );
  }
}

const HEARTBEAT_HELP = `An outside service tells you when ${platform.here} stops pinging it: when it's off, asleep or at the login screen
after a restart, when the watchdog stops, or when T3 Code won't start. The watchdog pings it at the end of every
run (every 5 minutes) in which T3 Code answers.
  1. Make a check at a service that alerts you when pings stop, such as https://healthchecks.io (free): period
     5 minutes, grace 15, so a restart of T3 Code doesn't alert you. One check per Mac: a check two Macs ping
     alerts you only when both stop.
  2. a6g connect heartbeat <the check's ping URL>`;

async function connectHeartbeat(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["test"] });
  const previous = heartbeatSettings();
  if (options["test"]) {
    if (!previous) die("the heartbeat isn't connected: a6g connect heartbeat <url>");
    const problem = await ping(previous.url);
    if (problem) {
      console.error(`a6g: the ping to ${hostOf(previous.url)} didn't go through: ${problem}`);
      return 1;
    }
    console.info(`a6g: pinged ${hostOf(previous.url)}`);
    return 0;
  }
  if (!positional[0]) {
    console.info(HEARTBEAT_HELP);
    return 2;
  }
  const url = heartbeatUrl(positional[0]);
  if (!url) die(`${positional[0]} isn't a URL; give the check's ping URL, like https://hc-ping.com/<uuid>`);
  const problem = await ping(url);
  if (problem) {
    console.error(`a6g: the test ping to ${hostOf(url)} didn't go through: ${problem}. Nothing was saved.`);
    return 1;
  }
  saveHeartbeat({ url, connectedAt: previous?.url === url ? previous.connectedAt : new Date().toISOString() });
  console.info(`a6g: pinged ${hostOf(url)}. The watchdog now pings it at the end of every run in which T3 Code answers.
  Give the check a period of 5 minutes and a grace of 15. The URL is in ${HEARTBEAT_FILE}.`);
  return 0;
}

function mongoStatus(): void {
  const uri = hasUri() ? readUri() : null;
  console.info(
    uri
      ? `mongo  ${shownUri(uri)}, as the machine ${machineName()} (a6g connect mongo --machine <name> renames it)`
      : "mongo  not connected: a6g connect mongo (for a team whose tasks are in Mongo)"
  );
}

// Whether this machine may take `name`: not while another machine of a team it runs has it (lib/on-team.ts), which is said.
async function mayBeCalled(name: string): Promise<boolean> {
  for (const team of teamsHere()) {
    const { tasks, run } = readRegistry(team) ?? {};
    if (!tasks || !run) continue;
    let found: InTheWay | null = null;
    try {
      found = await nameInTheWay({ name: team, tasks }, run, name);
    } catch (error) {
      console.warn(`a6g: couldn't check that no other machine of ${team} is called ${name} (${(error as Error).message.split("\n")[0]})`);
    }
    if (!found) continue;
    console.error(`a6g: this machine is still ${machineName()}: ${found.why}. Choose another name for it.`);
    return false;
  }
  return true;
}
// Gives this machine `name`, if it may have it, and where it ran teams under another says what becomes of what they have
// under that one. False when it keeps the name it has.
export async function nameMachine(name: string): Promise<boolean> {
  if (!(await mayBeCalled(name))) return false;
  takeName(name);
  return true;
}
function takeName(name: string): void {
  const before = machineName();
  const teams = teamsHere();
  saveMachineName(name);
  if (before === name || !teams.length) return;
  console.info(`a6g: this machine is ${name} now, and was ${before}. It runs ${teams.join(", ")}, and their work carries on: what ${teams.length === 1 ? "it has" : "they have"}
  under ${before} (tasks claimed, the lead, what was used) is still this machine's, and a team.json that names ${before}
  still means this one. Give the name ${before} to no other machine that runs ${teams.length === 1 ? "it" : "them"}.`);
}

// a6g connect mongo: the connection string, typed at a prompt or piped in (never an argument, which other processes
// can read), kept in the Keychain once a connection goes through; and this machine's name in the task graph.
async function connectMongo(argv: string[]): Promise<number> {
  const { options } = parseArgs(argv, { booleans: ["no-check"] });
  const machine = typeof options["machine"] === "string" ? options["machine"] : undefined;
  if (machine !== undefined && !MACHINE_NAME.test(machine)) die("--machine: lowercase letters, digits and dashes, such as studio");
  // Already connected, and nothing piped in: --machine only renames this machine.
  if (machine && hasUri() && process.stdin.isTTY) {
    if (!(await nameMachine(machine))) return 1;
    console.info(`a6g: this machine is ${machine} in the task graph`);
    return 0;
  }
  const uri = process.stdin.isTTY ? await askHidden("MongoDB connection string (mongodb+srv://…): ") : readFileSync(0, "utf8").trim();
  if (!MONGO_URI.test(uri)) die("that isn't a MongoDB connection string (mongodb://… or mongodb+srv://…)");
  if (!options["no-check"]) {
    try {
      const { MongoClient } = await driver();
      const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000, appName: "a6g" });
      await client.connect();
      await client.close();
    } catch (error) {
      console.error(`a6g: couldn't connect to ${shownUri(uri)}: ${(error as Error).message}. Nothing was saved.`);
      return 1;
    }
  }
  if (!storeUri(uri)) die(`couldn't keep the connection string in the ${platform.vault}`);
  // The name is kept either way, so a network that changes the host's name doesn't change which machine this is.
  const named = await nameMachine(machine ?? machineName());
  console.info(
    `a6g: connected to ${shownUri(uri)} as the machine ${machineName()}. A team whose team.json says "tasks": {"store": "mongo"} keeps its task graph there.`
  );
  return named ? 0 : 1;
}

function appStatus(): void {
  const settings = appSettings();
  if (!settings) console.info("app  not linked: a6g connect app (shows you this machine and its teams on the web app)");
  else if (!readAppLink()) console.info(`app  ${settings.url}, but this machine's link isn't in the ${platform.vault} any more: a6g connect app`);
  else {
    console.info(
      `app  ${settings.url}, as the machine ${settings.machine.name}, since ${localTime(new Date(settings.linkedAt))} (a6g connect app --test reports it now); ${
        settings.projects
          ? `starts the projects the web app asks for, in ${settings.projects.dir} (--no-projects stops it)`
          : "starts no projects for it (a6g connect app --projects <dir>)"
      }`
    );
    if (signedOnly()) console.info("     takes only asks it signed, or made at this terminal (a6g connect app --unsigned ends it)");
    // What the web app shows beside a secret it seals to this Mac, to compare (lib/seal-key.ts).
    const key = machineSealKey(keychainVault, { make: false });
    if (key)
      console.info(
        `     secrets set on the web app are sealed to ${platform.here}'s key ${shownKeyId(keyIdOf(key))}; only ${platform.here} can open them`
      );
  }
}

// The folder this machine starts projects in, as given: one that exists, by its real path, and never the whole home
// folder or the disk, since any repository in it can then be made a team's from the web app.
function projectsFolder(given: string): string {
  const path = resolve(given.replace(/^~(?=\/|$)/, homedir()));
  let real: string;
  try {
    real = realpathSync.native(path);
    if (!statSync(real).isDirectory()) throw new Error("not a folder");
  } catch {
    die(`--projects: ${path} isn't a folder; make it first, or name the one your projects are in`);
  }
  if (real === "/" || real === realpathSync.native(homedir()))
    die("--projects: name a folder for projects (like ~/code), not the whole home folder or the disk");
  // The watchdog picks the asks up, and macOS doesn't let a background job read these without asking.
  const guarded = guardedFolder(real);
  if (guarded) die(`--projects: the watchdog can't read ~/${guarded} (macOS asks first for a background job); name a folder outside it, like ~/code`);
  return real;
}

// Keeps whether this machine starts projects for the web app, and says what that lets the app do.
function keepProjects(dir: string | null): number {
  if (!setProjects(dir)) die("this machine isn't linked to the web app yet: a6g connect app links it");
  if (!dir) {
    console.info("a6g: this machine starts no projects for the web app now. One being set up carries on; a6g projects shows it.");
    return 0;
  }
  console.info(`a6g: this machine now starts the projects the web app asks for, in ${dir} and nowhere else.
  An admin's ask there, with their authenticator code, makes a repository in that folder (or uses one), sets a team up
  on it and starts it; this machine's report now names the repositories in the folder. You hear of each one here
  (a6g connect email), and a6g projects shows them. a6g connect app --no-projects stops it.`);
  if (!hasUri()) console.warn("a6g: a project from the web app keeps its tasks in MongoDB, and this machine isn't connected to it yet: a6g connect mongo");
  // Nothing but the watchdog sees the asks, and a machine that has started no team yet has none.
  if (!watchdogInstalled() && !existsSync(entryOf(join(A6G_HOME, "current"))))
    console.warn(`a6g: nothing here looks for its asks yet: the watchdog does, each minute, and it runs the installed factory, which this
  machine doesn't have. In your Anything Factory checkout: node bin/a6g.ts self-install, then a6g watchdog install`);
  else ensureWatchdog();
  return 0;
}

// Whether this machine's teams take only asks the web app signed (lib/signed-asks.ts). Said here and nowhere else.
function takeSigned(on: boolean): number {
  if (!on) {
    if (!signedOnly()) console.info("a6g: this machine takes unsigned asks already.");
    else {
      takeSignedOnly(false);
      console.info(
        "a6g: the teams this machine leads take unsigned asks again. Allowing a commit, storing a secret and changing the map still need a signature."
      );
    }
    return 0;
  }
  const settings = appSettings();
  if (!settings) die("this machine isn't linked to the web app yet, which signs them: a6g connect app links it");
  if (!settings.controlKey) die("this machine hasn't the web app's key yet: a6g connect app --test fetches it, then try again");
  if (!settings.signsAll)
    die("the web app doesn't sign every ask it makes yet, so none would be taken: update it, then a6g connect app --test, and try again");
  takeSignedOnly(true);
  console.info(`a6g: from the watchdog's next run, the teams this machine leads act only on asks ${settings.url} signed, and on those made
  at this terminal. Anything else that turns up in the task graph's database is refused, and said in the team's log: a
  pause, a budget or a start as much as a deletion. Asks there already are taken as they stand. At another of your
  machines' terminals, a6g pause and the like say to ask here or on the web app. a6g connect app --unsigned ends it.`);
  return 0;
}

// Sends this machine's report now, as the watchdog does at the end of every run.
async function reportNow(): Promise<number> {
  const link = readAppLink();
  if (!link) die("this machine isn't linked to the web app: a6g connect app");
  const sent = await sendReport(link, machineReport(await machineNeeds()));
  if (!sent.ok) {
    console.error(`a6g: the web app didn't take the report: ${sent.problem}`);
    if (sent.unlinked) console.error("  It no longer knows this machine (unlinked there, or quiet too long): a6g connect app links it again.");
    return 1;
  }
  console.info(
    `a6g: reported ${appSettings()?.machine.name ?? machineName()} to ${link.url}${sent.token ? "; its token was replaced, as it is every week" : ""}`
  );
  return 0;
}

// a6g connect app: the device authorization grant (lib/fleet.ts). The CLI shows a code and opens the app's page for it;
// the person signs in there, checks the code and the machine, and approves; the CLI then keeps the machine's token.
// Linking again (to the same app) shows the app the link so far, which the new one replaces.
async function connectApp(argv: string[]): Promise<number> {
  const { options } = parseArgs(argv, { booleans: ["test", "no-open", "no-projects", "signed", "unsigned"] });
  if (options["signed"] && options["unsigned"]) die("--signed or --unsigned, not both");
  if (options["signed"] || options["unsigned"]) return takeSigned(Boolean(options["signed"]));
  if (options["test"]) return reportNow();
  const previous = readAppLink();
  const named = text(options["url"]);
  // Whether it starts projects for the app: said here, at its own terminal, and nowhere else.
  if (options["no-projects"] && options["projects"] !== undefined) die("--projects <dir> or --no-projects, not both");
  if (options["projects"] === true) die("--projects: the folder this machine starts projects in, like ~/code");
  const folder = text(options["projects"]);
  const projects = options["no-projects"] ? null : folder !== undefined ? projectsFolder(folder) : undefined;
  // Linked already, and nothing about the link asked for: only that changes.
  if (projects !== undefined && previous && appSettings() && named === undefined && options["machine"] === undefined) return keepProjects(projects);
  const given = named ?? previous?.url ?? DEFAULT_APP;
  const base = appUrl(given);
  if (!base) die(`--url: the web app's address, https://… (or http://localhost:<port> for one on ${platform.here}), not ${given}`);
  let name = text(options["machine"]);
  // The host's name often names its owner, and every member of a team sees a machine's name: asked, the first time it's
  // linked, also when a command before it (a6g connect mongo) kept the host's.
  if (name === undefined && (!savedMachineName() || !appSettings()) && process.stdin.isTTY)
    name = (await ask(`What should the web app call this machine? (team members see it) [${machineName()}]: `)) || machineName();
  name ??= machineName();
  if (!MACHINE_NAME.test(name)) die("--machine: lowercase letters, digits and dashes, such as studio");
  // Before the link, which is made under it.
  if (!(await mayBeCalled(name))) return 1;

  const started = await startLink(base, name, previous?.url === base ? previous.token : null);
  if ("problem" in started) {
    console.error(`a6g: couldn't start linking this machine: ${started.problem}`);
    // The first link goes to the default address unless --url names another deployment.
    if (named === undefined && !previous)
      console.error(`  That's the default address, ${DEFAULT_APP}; name your deployment with a6g connect app --url https://…`);
    return 1;
  }
  const { link } = started;
  const minutes = Math.max(1, Math.round(link.expires_in / 60));
  console.info(`To link this machine, ${name}, to your account, open
  ${link.verification_uri}
sign in, and check that the page shows this code:

  ${link.user_code}

Approve it only if you started this, here, just now. The code works for ${minutes} minute${minutes === 1 ? "" : "s"}.`);
  if (!options["no-open"] && process.stdout.isTTY) platform.openUrl(link.verification_uri_complete);
  console.info("Waiting for you to approve it on the web app…");

  const outcome = await awaitLink(base, link);
  if ("refused" in outcome) {
    console.error("a6g: it was refused on the web app. Nothing was saved.");
    return 1;
  }
  if ("expired" in outcome) {
    console.error("a6g: the code expired before it was approved. Nothing was saved; a6g connect app starts again.");
    return 1;
  }
  if ("problem" in outcome) {
    console.error(`a6g: ${outcome.problem}. Nothing was saved.`);
    return 1;
  }
  // The app gave this machine another place than it had, for another person's account or on another app: the one it had is
  // ended first, with the token only this machine holds, and what it let that one ask of it isn't the new one's.
  const before = appSettings();
  const moved = previous && (previous.url !== base || before?.machine.id !== outcome.token.machine.id) ? previous : null;
  const left = moved ? await unlinkSelf(moved) : null;
  if (!saveLink(base, outcome.token))
    die(`the app linked this machine, but its token couldn't be kept in the ${platform.vault}; unlink it from the web app's Machines page`, 1);
  // Kept either way, like a6g connect mongo's, so a network that changes the host's name doesn't change which machine this is.
  takeName(name);
  const watched = watchdogInstalled() || projects ? "" : " once it's installed (a6g start does it, or a6g watchdog install)";
  console.info(`a6g: ${name} is linked to ${outcome.token.account || "your account"} on ${base}.
  The watchdog reports it and its teams there every five minutes${watched}; a machine that reports nothing
  for ${IDLE_DAYS} days is unlinked. Unlink it from the app's Machines page, or with a6g disconnect app. Its token is in the
  ${platform.vault}, and ${APP_FILE} says what it's linked to.`);
  if (moved && left)
    console.warn(`a6g: its link before this one couldn't be ended (${left}): whoever it was linked to unlinks it, from Machines on ${moved.url}`);
  if (projects !== undefined) keepProjects(projects);
  else if (before?.projects && !appSettings()?.projects)
    console.info(`  It started projects for the account it was linked to, in ${before.projects.dir}, and starts no projects for the web app now:
  a6g connect app --projects ${before.projects.dir} turns that on for this one.`);
  const linked = readAppLink();
  const sent = linked ? await sendReport(linked, machineReport(await machineNeeds())) : null;
  if (sent && !sent.ok) console.error(`a6g: its first report didn't go through: ${sent.problem}. The watchdog tries again in five minutes.`);
  // Made with that report on a Mac that leads a team the app shows (lib/seal-key.ts): the web app shows the same id.
  const key = machineSealKey(keychainVault, { make: false });
  if (key)
    console.info(
      `  Secrets you set on the web app for its teams are sealed to ${platform.here}'s key ${shownKeyId(keyIdOf(key))}: only ${platform.here} opens them.`
    );
  return 0;
}

export async function connect(argv: string[]): Promise<number> {
  operatorOnly("connect");
  const [what, ...rest] = argv;
  if (!what) {
    status();
    whatsappStatus();
    heartbeatStatus();
    mongoStatus();
    appStatus();
    connectionsStatus();
    return 0;
  }
  if (what === "email") return connectEmail(rest);
  if (what === "whatsapp") return connectWhatsApp(rest);
  if (what === "heartbeat") return connectHeartbeat(rest);
  if (what === "mongo") return connectMongo(rest);
  if (what === "app") return connectApp(rest);
  if (what === "run" || what === "listen") return connectionJobs(what, rest);
  if (isConnection(what)) return connectKind(what, rest, { ask, askHidden });
  die(`usage: a6g connect [email|whatsapp|heartbeat|mongo|app], or a6g connect ${KIND_IDS.join("|")} --team <team>`);
}

export async function disconnect(argv: string[]): Promise<number> {
  operatorOnly("disconnect");
  if (argv[0] === "app") {
    const settings = appSettings();
    const link = readAppLink();
    if (!settings && !link && !hasAppLink()) console.info("a6g: this machine wasn't linked to the web app");
    else {
      const problem = link ? await unlinkSelf(link) : `its link wasn't in the ${platform.vault}`;
      forgetLink();
      console.info(
        problem
          ? `a6g: this machine forgot its link, but the app wasn't told (${problem}): unlink it from the app's Machines page.`
          : `a6g: this machine is unlinked from ${link?.url}; the app no longer lists it.`
      );
      if (signedOnly())
        console.info("  It still takes only signed asks, so nothing asked on a web app reaches its teams (a6g connect app --unsigned ends that).");
    }
    return 0;
  }
  if (argv[0] === "mongo") {
    if (!hasUri()) console.info("a6g: Mongo wasn't connected");
    else {
      forgetUri();
      console.info("a6g: this machine no longer reaches the shared task graph; the database and its tasks are as they were.");
    }
    return 0;
  }
  if (argv[0] === "heartbeat") {
    const settings = heartbeatSettings();
    if (!settings) console.info("a6g: the heartbeat wasn't connected");
    else {
      forgetHeartbeat();
      console.info(`a6g: the heartbeat is off. Pause or delete the check at ${hostOf(settings.url)}, or it alerts you when the pings stop.`);
    }
    return 0;
  }
  if (argv[0] === "whatsapp") {
    if (!whatsappSettings() && !readToken()) console.info("a6g: WhatsApp wasn't connected");
    else {
      forgetWhatsApp();
      console.info(`a6g: WhatsApp is off. The ${TEMPLATE} template stays on the account, and the token still works at Meta.`);
    }
    return 0;
  }
  if (isConnection(argv[0])) return disconnectKind(argv[0], argv.slice(1));
  if (argv[0] !== "email") die(`usage: a6g disconnect email|whatsapp|heartbeat|mongo|app, or a6g disconnect ${KIND_IDS.join("|")} --team <team>`);
  if (!emailSettings() && !readKey()) {
    console.info("a6g: email wasn't connected");
    return 0;
  }
  forgetEmail();
  console.info("a6g: email is off. The key still works at Resend; delete it at https://resend.com/api-keys if you won't use it again.");
  return 0;
}
