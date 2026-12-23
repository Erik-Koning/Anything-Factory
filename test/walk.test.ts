// A walk's browser (lib/walk.ts) against pages that real products have and a simple reader trips on: choices drawn by
// their labels, lists that redraw under a press, questions asked late, parts from one address, pages that never finish.
// And where a walk may go: the app, and nothing else on this machine.
import { a6g, makeRepo, ROOT } from "./helpers.ts";
import { read, ready, wholeRaw } from "./journey-record.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { browserProblem } from "../lib/browser.ts";
import { sameProcess } from "../lib/lock.ts";
import { shellTakes } from "../lib/shell.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { update } from "../lib/tasks/store.ts";
import { readJson } from "../lib/util.ts";
import { newWalkDir, sawWords, type Walk, walkDir } from "../lib/walk.ts";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(userInfo().homedir, "Library", "Caches", "ms-playwright");
const noBrowser = browserProblem();

// Hidden to the eye, as styled forms hide the browser's own controls.
const HIDE = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)";
const PAGES: Record<string, string> = {
  "/": "<h1>Home</h1><a href='/choices'>Choices</a>",
  "/choices": `<h1>Choices</h1>
    <nav style="position:fixed;left:-300px;width:280px;top:0"><a href="/hidden">Slid away</a></nav>
    <form onsubmit="event.preventDefault();said.textContent=agree.checked&&red.checked&&pic.files.length?'All chosen':'Something is missing'">
      <input type=checkbox id=agree style="${HIDE}"><label for=agree>I agree to the <a href="/terms">terms</a></label>
      <label><input type=radio name=c id=red style="opacity:0;position:absolute"> Red</label>
      <input type=file id=pic style="display:none"><label for=pic>Add a photo</label>
      <button>Send</button></form>
    <button type=button onclick="pic2.click()">Upload a letter</button><input type=file id=pic2 style="display:none" onchange="said.textContent=this.files[0].name+' is up'">
    <a href="/card"><h3>A card</h3><button type=button onclick="event.preventDefault();said.textContent='Saved'">Save it</button></a>
    <div contenteditable>Write here</div><div inert><button>Not yet</button></div><p id=said></p>
    <my-box><b>Words from outside</b></my-box><script>customElements.define("my-box",class extends HTMLElement{connectedCallback(){
      this.attachShadow({mode:"open"}).innerHTML="<p>Boxed: <slot></slot></p>"}})</script>`,
  // The list redraws in place: the same buttons, another order in each.
  "/orders": `<h1>Orders</h1><ul><li><span>Order 12</span> <button onclick="said.textContent='Cancelled '+this.previousElementSibling.textContent">Cancel</button></li></ul>
    <p id=said></p><button onclick="setTimeout(()=>document.querySelector('li span').textContent='Order 13',2500)">Refresh</button>`,
  // A button that counts down is one button; ten o'clock and eleven are two.
  "/times": `<h1>Times</h1><button id=pay onclick="said.textContent='Paid'">Pay, 9:50 left</button><button id=slot onclick="said.textContent='Booked'">Book 10:00</button>
    <p id=said></p><script>let left=590;setInterval(()=>{left--;pay.textContent='Pay, '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0')+' left'},1000);
    </script><button onclick="setTimeout(()=>slot.textContent='Book 11:00',2500)">Refresh</button>`,
  "/asks": `<h1>Asks</h1><button onclick="fetch('/later').then(()=>{said.textContent=confirm('Delete all?')?'All deleted':'Kept'})">Delete all</button>
    <button onclick="said.textContent='Named '+prompt('A name?')">Name it</button><p id=said></p>`,
  "/parts": `<h1>Parts</h1><iframe src="/part?id=1" height=80></iframe><iframe src="/part?id=2" height=80></iframe>`,
  "/part": `<button onclick="document.body.append(' added '+new window.URL(location).searchParams.get('id'))">Add</button>`,
  "/fields": `<h1>Fields</h1><label>Search <input onkeyup="said.textContent='Found '+this.value"></label><label>Day <input type=date></label>
    <label>Town <select><option>Ayr<option>Bute<option>Crail</select></label><p id=said></p>`,
  "/away": "<h1>Away</h1><a href='/leaves'>Pay at the bank</a><a href='/receipt' target=_blank>Receipt</a>",
  "/picture": "<h1>With a picture</h1><img src='/never' alt='A map' width=20 height=20><button>Go on</button>",
  "/stuck": "<h1>Stuck</h1><button onclick='for(;;);'>Think</button>",
};

// A harness whose sign-in needs no browser: the app gives it a session, or, once there's a file named refused, none.
const HARNESS = {
  ".a6g/harness.json": {
    e2e: { config: "playwright.config.mjs", timeoutMin: 3 },
    auth: { project: "setup", states: { member: "e2e/.auth/member.json" } },
  },
  "playwright.config.mjs": "export default { testDir: 'e2e', projects: [{ name: 'setup', testMatch: /auth\\.setup\\.mjs/ }] };\n",
  "e2e/auth.setup.mjs": `import { test } from "playwright/test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
test("signs in as the member", async () => {
  if (existsSync("refused")) throw new Error("the app refused the password");
  const at = process.env.PLAYWRIGHT_BASE_URL;
  const value = await (await fetch(at + "/sign-in")).text();
  const cookie = { name: "sid", value, domain: new URL(at).hostname, path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" };
  mkdirSync("e2e/.auth", { recursive: true });
  writeFileSync("e2e/.auth/member.json", JSON.stringify({ cookies: [cookie], origins: [] }));
});
`,
  ".gitignore": "node_modules\ne2e/.auth\nrefused\n",
};

describe("a walk's browser", { skip: noBrowser ?? false, concurrency: 3 }, () => {
  let app: Server;
  let elsewhere: Server;
  let base = "";
  let session = "";
  let signIns = 0;
  const open: ServerResponse[] = [];
  before(async () => {
    const listen = async (server: Server): Promise<string> => {
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    elsewhere = createServer((_, response) => void response.end("<h1>The bank</h1>"));
    const bank = await listen(elsewhere);
    app = createServer((request, response) => {
      const at = new URL(request.url ?? "/", "http://x").pathname;
      // Who's signed in, as an app keeps it: signing out ends the session, whatever cookie a browser still has.
      if (at === "/sign-in") return void response.end((session = `s${++signIns}`));
      if (at === "/sign-out") session = "";
      if (at === "/" && session && request.headers.cookie?.includes(`sid=${session}`))
        return void response.writeHead(200, { "content-type": "text/html" }).end("<h1>Hello, member</h1><a href='/sign-out'>Sign out</a>");
      if (at === "/never") return void open.push(response);
      if (at === "/leaves") return void response.writeHead(303, { location: `${bank}/pay` }).end();
      if (at === "/receipt")
        return void response
          .writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="receipt.pdf"' })
          .end("%PDF-1.4");
      if (at === "/later") return void setTimeout(() => response.end("ok"), 600);
      response
        .writeHead(200, { "content-type": "text/html" })
        .end(`<!doctype html><meta name=viewport content=width=device-width><title>T</title>${PAGES[at] ?? "<h1>Nothing here</h1>"}`);
    });
    base = await listen(app);
  });
  after(() => {
    for (const response of open) response.destroy();
    app.closeAllConnections();
    app.close();
    elsewhere.closeAllConnections();
    elsewhere.close();
  });
  const at = (screen: string, words: string): string => new RegExp(`\\[(\\d+)\\] [\\w]+ "${words}`).exec(screen)?.[1] ?? `nothing called ${words}`;
  // A walk as the donor (on a phone), begun, with what runs its commands.
  const begin = async (as?: string): Promise<{ home: string; first: string; walk: (...args: string[]) => Promise<string> }> => {
    const home = makeRepo(wholeRaw({ pages: { appUrl: base } as never }), { ".env": "KEY=walkers-see-this\n", ...(as ? HARNESS : {}) });
    if (as) {
      // The repository's own Playwright: the factory's copy, linked in.
      mkdirSync(join(home, "node_modules"), { recursive: true });
      for (const name of ["playwright", "playwright-core"]) symlinkSync(join(ROOT, "node_modules", name), join(home, "node_modules", name));
    }
    const env = { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_RUN: `${home}-run` };
    await a6g(["task", "add", "Give one thing", "--kind", "journey"], { cwd: home, env: { ...env, A6G_ROLE: "planner" } });
    const record = read();
    if (as) record.people = record.people.map((person) => (person.id === "donor" ? { ...person, as } : person));
    await update(fileStore(`${home}-run`, "fixture").tasks, "1", (t) => ({ ...t, journey: ready({ record }) }));
    const walk = async (...args: string[]): Promise<string> => (await a6g(["walk", ...args], { cwd: home, env: { ...env, A6G_ROLE: "walker" } })).out;
    return { home, first: await walk("start", "1", "--as", "donor"), walk };
  };

  test("goes nowhere but the app: not this machine's files, nor where a redirect leads", async () => {
    const { home, first, walk } = await begin();
    assert.match(first, /# Home/);
    for (const address of [`file://${home}/.env`, `view-source:${base}/`, "data:text/html,<h1>x</h1>", "about:blank", "http://localhost:1/"]) {
      const said = await walk("1", "open", address);
      assert.match(said, /is outside the app/, address);
      assert.doesNotMatch(said, /walkers-see-this/);
    }
    const away = await walk("1", "open", "/away");
    const back = await walk("1", "press", at(away, "Pay at the bank"));
    assert.match(back, /leads out of the app, to http:\/\/127\.0\.0\.1:\d+\/pay/);
    assert.doesNotMatch(back, /The bank/);
    assert.match(await walk("1", "see"), /# Away/);
    const saved = await walk("1", "press", at(away, "Receipt"));
    assert.match(saved, /a file downloaded: receipt\.pdf/);
    assert.doesNotMatch(saved, /leads out|new tab/);
    assert.match(await walk("1", "see"), /# Away/, "and the page it was on is still there");
    assert.match(await walk("1", "open", "/receipt"), /You typed the address .*a file downloaded: receipt\.pdf[\s\S]*\/away/);
    assert.match(await walk("1", "open", "/"), /# Home/, "and the app still opens");
    await walk("1", "stop");
  });

  test("is signed in afresh each time, and a walker whose sign-in fails is told only that", async () => {
    const { home, first, walk } = await begin("member");
    assert.match(first, /# Hello, member/);
    assert.match(await walk("1", "press", at(first, "Sign out")), /# Nothing here/);
    assert.match(await walk("1", "open", "/"), /# Home/);
    await walk("1", "stop");
    assert.match(await walk("start", "1", "--as", "donor"), /# Hello, member/, "though the file the last one used is a moment old");
    await walk("2", "stop");
    writeFileSync(join(home, "refused"), "");
    const failed = await walk("start", "1", "--as", "donor");
    assert.match(failed, /couldn't be signed in as this person\. That's the set-up's fault and not the product's/);
    assert.doesNotMatch(failed, /password|auth|playwright/i);
    for (const id of ["1", "2"])
      assert.deepEqual(
        readdirSync(walkDir(home, id)).filter((name) => /start/.test(name)),
        [],
        "no sign-in is left with a walk"
      );
  });

  test("lists what a person can press, however it's drawn, and presses it", async () => {
    const { walk } = await begin();
    const screen = await walk("1", "open", "/choices");
    for (const line of [/\[\d+\] checkbox "I agree to the terms"/, /\[\d+\] link "terms"/, /\[\d+\] radio "Red"/, /\[\d+\] file "Add a photo"/])
      assert.match(screen, line);
    assert.match(screen, /\[\d+\] button "Save it"/, "a button on a card that's a link");
    assert.match(screen, /\[\d+\] field .*Write here/);
    assert.match(screen, /"Not yet" \(can't be pressed\)/);
    assert.match(screen, /Boxed: Words from outside/);
    assert.doesNotMatch(screen, /Slid away/);
    assert.match(await walk("1", "press", at(screen, "I agree")), /checkbox "I agree to the terms" \(on\)/, "its box, not the link in it");
    await walk("1", "press", at(screen, "Red"));
    await walk("1", "attach", at(screen, "Add a photo"));
    assert.match(await walk("1", "press", at(screen, "Send")), /All chosen/);
    assert.match(await walk("1", "press", at(screen, "Upload a letter")), /asks you to choose a file: attach/);
    assert.match(await walk("1", "attach", at(screen, "Upload a letter")), /picture\.png is up/);
    await walk("1", "stop");
  });

  test("a number is never another row's control, nor another part's; a question is answered as the walker said", async () => {
    const { walk } = await begin();
    const orders = await walk("1", "open", "/orders");
    await walk("1", "press", at(orders, "Refresh"));
    await new Promise((later) => setTimeout(later, 2_600));
    const late = await walk("1", "press", at(orders, "Cancel"));
    assert.match(late, /the page has moved on since you read it/);
    assert.doesNotMatch(late, /Cancelled/);

    const times = await walk("1", "open", "/times");
    await walk("1", "press", at(times, "Refresh"));
    await new Promise((later) => setTimeout(later, 2_600));
    const booked = await walk("1", "press", at(times, "Book 10:00"));
    assert.match(booked, /the page has moved on since you read it/, "it's eleven o'clock's by now");
    const counting = await walk("1", "see");
    await new Promise((later) => setTimeout(later, 1_500));
    assert.match(await walk("1", "press", at(counting, "Pay")), /Paid/, "the same button, a moment later");

    const parts = await walk("1", "open", "/parts");
    const [one, two] = [...parts.matchAll(/\[(\d+)\] button "Add"/g)].map((m) => m[1] as string);
    assert.ok(one && two && one !== two, parts);
    assert.match(await walk("1", "press", two as string), /added 2/);

    const asks = await walk("1", "open", "/asks");
    assert.match(await walk("1", "press", at(asks, "Delete all"), "--cancel"), /you pressed Cancel[\s\S]*Kept/, "though it asked late");
    assert.match(await walk("1", "press", at(asks, "Name it")), /asked you to type an answer to "A name\?".*--answer/);
    assert.match(await walk("1", "press", at(asks, "Name it"), "--answer", "Blue"), /typed "Blue" and pressed OK[\s\S]*Named Blue/);
    await walk("1", "stop");
  });

  test("fields are typed in key by key, and a wrong day or choice is explained; there's nothing before the first page", async () => {
    const { walk } = await begin();
    assert.match(await walk("1", "back"), /nothing to go back to/);
    assert.match(await walk("1", "see"), /# Home/);
    const fields = await walk("1", "open", "/fields");
    assert.match(await walk("1", "type", at(fields, "Search"), "socks"), /Found socks/);
    assert.match(await walk("1", "type", at(fields, "Day"), "12/25/2026"), /takes a day as 2026-12-25/);
    assert.match(await walk("1", "choose", at(fields, "Town"), "Dull"), /isn't in that list, which has: Ayr \| Bute \| Crail/);
    assert.match(await walk("1", "choose", at(fields, "Town"), "bute"), /= "Bute"/);
    await walk("1", "stop");
  });

  test("a picture that never comes holds nothing up, a page that dies is opened again, and one that's stuck can still be stopped", async () => {
    const { home, walk } = await begin();
    const began = Date.now();
    assert.match(await walk("1", "open", "/picture"), /# With a picture[\s\S]*button "Go on"/);
    assert.ok(Date.now() - began < 25_000, `${Date.now() - began} ms`);
    const live = readJson<{ pid: number; started: string } | null>(join(walkDir(home, "1"), "live.json"), null);
    assert.ok(live);
    // The page's own process dies, as a browser's do: it's opened again, where the walk was.
    const running = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
      .split("\n")
      .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
      .flatMap((m) => (m ? [{ pid: Number(m[1]), parent: Number(m[2]), command: m[3] as string }] : []));
    const under = (pid: number): typeof running => running.filter((p) => p.parent === pid).flatMap((p) => [p, ...under(p.pid)]);
    const pages = under(live.pid).filter((p) => p.command.includes("--type=renderer"));
    assert.ok(pages.length);
    for (const { pid } of pages) process.kill(pid, "SIGKILL");
    await new Promise((later) => setTimeout(later, 500));
    assert.match(await walk("1", "see"), /the page had crashed, and was opened again[\s\S]*# With a picture/);

    const stuck = await walk("1", "open", "/stuck");
    assert.match(await walk("1", "press", at(stuck, "Think")), /isn't answering/);
    assert.match(await walk("1", "stop"), /walk 1 is over/);
    for (const until = Date.now() + 15_000; sameProcess(live.pid, live.started) && Date.now() < until;)
      await new Promise((later) => setTimeout(later, 200));
    assert.equal(sameProcess(live.pid, live.started), false, "its browser ended with it");
  });
});

test("what a walker typed is no evidence, nor is what a field holds", () => {
  const step = (did: string, text: string) => ({ did, text }) as Walk["steps"][number];
  const walk = (...steps: Walk["steps"]): Walk => ({ steps }) as unknown as Walk;
  const opened = step("typed the address /", '[1] field "Name" = (empty)');
  assert.equal(sawWords(walk(opened, step("pressed [2]", "Your order is confirmed")), "your order is confirmed"), true);
  assert.equal(sawWords(walk(opened, step("looked again", '- [1] field "Name" = "Your order is confirmed"')), "Your order is confirmed"), false);
  const typed = step('typed "Your order is confirmed" in [1] "Name"', "Hello, Your order is confirmed");
  assert.equal(sawWords(walk(opened, typed), "Your order is confirmed"), false);
  assert.equal(sawWords(walk(opened, step("looked again", '[3] button "Order placed" (can\'t be pressed)')), "order placed"), true);
});

test("what the shell would take out of a walker's words is seen", () => {
  assert.equal(shellTakes('a6g task add "it said $40.00"'), "$40");
  assert.equal(shellTakes('a6g task add "it said \\$40.00"'), null);
  assert.equal(shellTakes("a6g task add 'it said $40.00 and `ls`'"), null);
  assert.equal(shellTakes(`a6g task add "it's $5"`), "$5");
  assert.equal(shellTakes('a6g task add "a `price`"'), "`");
  assert.equal(shellTakes('a6g task add "paid in $ or not"'), null);
  assert.equal(shellTakes("a6g walk 1 type 2 *"), "*");
  assert.equal(shellTakes("a6g walk 1 open /search?q=socks"), "?");
  assert.equal(shellTakes('a6g walk 1 open "/search?q=socks"'), null);
});

test("an old walk keeps what it did and drops its pictures", () => {
  const home = makeRepo(wholeRaw());
  const dir = walkDir(home, newWalkDir(home));
  mkdirSync(dir, { recursive: true });
  for (const name of ["walk.json", "003.jpg", "browser.log"]) writeFileSync(join(dir, name), "{}");
  const id = newWalkDir(home);
  assert.equal(readdirSync(dir).length, 3, "a new one keeps all of it");
  const old = new Date(Date.now() - 15 * 86_400_000);
  utimesSync(dir, old, old);
  newWalkDir(home);
  assert.deepEqual(readdirSync(dir), ["walk.json"]);
  assert.ok(existsSync(walkDir(home, id)));
});
