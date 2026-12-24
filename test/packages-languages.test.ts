// The package audits of the languages beside JavaScript (lib/packages-languages.ts). None of the tools is on every
// machine, so each report here is written by hand in the shape its tool's own source prints (read on 2026-12-22); no
// real one has been read yet.
import { baseTeam, makeRepo, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import type { Vulnerable } from "../lib/advisories.ts";
import { auditedNow, auditFinding, auditLockfile, auditPackages, licencesNow, recordAudited, type Runner } from "../lib/packages.ts";
import { cvss3 } from "../lib/packages-languages.ts";
import { stateDir } from "../lib/paths.ts";
import { writeJson } from "../lib/util.ts";

const CRITICAL = "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H";
const CASES: {
  lockfile: string;
  beside: Record<string, string>;
  command: string;
  report: string;
  found: [string, string, boolean, string | null][];
  says: RegExp;
}[] = [
  {
    lockfile: "requirements.txt",
    beside: { "requirements.txt": "Flask==0.5\njinja2==2.0  # brought by flask\n" },
    command: "pip-audit -r requirements.txt --no-deps --disable-pip --progress-spinner off -f json",
    report: JSON.stringify({
      dependencies: [
        { name: "flask", version: "0.5", vulns: [{ id: "PYSEC-2019-179", fix_versions: ["1.0"], description: "Unexpected memory use.\nMore." }] },
        { name: "click", version: "8", vulns: [] },
      ],
      fixes: [],
    }),
    found: [["flask", "high", true, "1.0"]],
    says: /PYSEC-2019-179: Unexpected memory use\. \(this audit doesn't say how bad it is, so it's taken as high\)/,
  },
  {
    lockfile: "uv.lock",
    beside: { "uv.lock": "version = 1\n", "pyproject.toml": '[project]\ndependencies = ["ruamel.yaml>=0.1"]\n' },
    command: "uv audit --frozen --no-dev --output-format json",
    report: JSON.stringify({
      schema: { version: "preview" },
      summary: {},
      vulnerabilities: [
        {
          dependency: { name: "ruamel-yaml", version: "0.1" },
          id: "GHSA-1",
          display_id: "CVE-1",
          aliases: [],
          summary: "Runs code",
          link: null,
          fix_versions: ["0.2", "0.3"],
        },
      ],
      adverse_statuses: [],
    }),
    found: [["ruamel-yaml", "high", true, "0.2 or 0.3"]],
    says: /https:\/\/osv\.dev\/vulnerability\/CVE-1/,
  },
  {
    lockfile: "go.sum",
    beside: { "go.sum": "x\n", "go.mod": "module acme\n\nrequire (\n\tgolang.org/x/text v0.3.0\n\tgithub.com/x/deep v1.0.0 // indirect\n)\n" },
    command: "govulncheck -json ./...",
    report: [
      { config: { protocol_version: "v1.0.0" } },
      { progress: { message: "Scanning {\nyour} code" } },
      { osv: { id: "GO-2021-0113", summary: "Out-of-bounds read" } },
      { finding: { osv: "GO-2021-0113", fixed_version: "v0.3.7", trace: [{ module: "golang.org/x/text", version: "v0.3.0" }] } },
      {
        finding: {
          osv: "GO-2021-0113",
          fixed_version: "v0.3.7",
          trace: [{ module: "golang.org/x/text", version: "v0.3.0", package: "golang.org/x/text/language", function: "Parse" }],
        },
      },
      { finding: { osv: "GO-2022-1", trace: [{ module: "github.com/x/deep", version: "v1.0.0", package: "github.com/x/deep" }] } },
    ]
      .map((message) => JSON.stringify(message, null, 2))
      .join("\n"),
    // The other one's code is never reached.
    found: [["golang.org/x/text", "high", true, "v0.3.7"]],
    says: /GO-2021-0113: Out-of-bounds read \(the app's code reaches Parse\)/,
  },
  {
    lockfile: "Gemfile.lock",
    beside: { "Gemfile.lock": "GEM\n", Gemfile: 'gem "rails"\n' },
    command: "bundle-audit check --update --format json",
    report: `Updating ruby-advisory-db ...\n${JSON.stringify({
      version: "0.9.2",
      results: [
        { type: "insecure_source", source: "http://rubygems.org" },
        {
          type: "unpatched_gem",
          gem: { name: "rack", version: "2.0" },
          advisory: { id: "CVE-2", url: "https://x.dev/2", title: "Slow header", patched_versions: ["~> 2.1", ">= 3"], criticality: "critical" },
        },
        {
          type: "unpatched_gem",
          gem: { name: "rails", version: "5" },
          advisory: { id: "CVE-3", url: "https://x.dev/3", title: "Small", patched_versions: [], criticality: "medium" },
        },
      ],
    })}`,
    found: [["rack", "critical", false, "~> 2.1 or >= 3"]],
    says: /critical: Slow header/,
  },
  {
    lockfile: "Cargo.lock",
    beside: { "Cargo.lock": "x\n", "Cargo.toml": '[package]\nname = "acme"\n[dependencies]\ntime = "0.1"\n' },
    command: "cargo-audit audit --json",
    report: JSON.stringify({
      vulnerabilities: {
        found: true,
        count: 2,
        list: [
          {
            advisory: { id: "RUSTSEC-1", title: "Segfault", cvss: CRITICAL },
            versions: { patched: [">=0.2.23"], unaffected: [] },
            package: { name: "time", version: "0.1.0" },
          },
          {
            advisory: { id: "RUSTSEC-2", title: "Local", cvss: "CVSS:3.1/AV:L/AC:H/PR:H/UI:R/S:U/C:L/I:N/A:N" },
            versions: { patched: [] },
            package: { name: "old", version: "1" },
          },
        ],
      },
      warnings: {},
    }),
    found: [["time", "critical", true, ">=0.2.23"]],
    says: /https:\/\/rustsec\.org\/advisories\/RUSTSEC-1/,
  },
  {
    lockfile: "composer.lock",
    beside: { "composer.lock": "{}", "composer.json": '{"require":{"acme/http":"^1"}}' },
    command: "composer audit --locked --no-dev --no-plugins --no-scripts --no-interaction --format=json",
    report: JSON.stringify({
      advisories: { "acme/http": [{ advisoryId: "PKSA-1", title: "Header split", link: "https://x.dev/4", affectedVersions: "<1.9", severity: "high" }] },
      abandoned: { "acme/old": null },
    }),
    found: [["acme/http", "high", true, null]],
    says: /high: Header split \(in <1\.9\)/,
  },
  {
    lockfile: "packages.lock.json",
    beside: { "packages.lock.json": "{}" },
    command: "dotnet package list --vulnerable --include-transitive --no-restore --format json",
    report: JSON.stringify({
      version: 1,
      projects: [
        {
          path: "a.csproj",
          frameworks: [
            {
              framework: "net10.0",
              topLevelPackages: [
                {
                  id: "Acme.Json",
                  resolvedVersion: "9.0.1",
                  vulnerabilities: [{ severity: "Moderate", advisoryurl: "https://github.com/advisories/GHSA-a" }],
                },
              ],
              transitivePackages: [
                {
                  id: "Acme.Text",
                  resolvedVersion: "4.3.0",
                  vulnerabilities: [{ severity: "High", advisoryurl: "https://github.com/advisories/GHSA-b" }],
                },
              ],
            },
          ],
        },
      ],
    }),
    found: [["Acme.Text", "high", false, null]],
    says: /high: GHSA-b \(in 4\.3\.0\) https:\/\/github\.com\/advisories\/GHSA-b/,
  },
  {
    lockfile: "pom.xml",
    beside: { "pom.xml": "<dependency><groupId>org.acme</groupId><artifactId>log</artifactId></dependency>" },
    command: "osv-scanner scan --format json -L pom.xml",
    report: JSON.stringify({
      results: [
        {
          source: { path: "pom.xml", type: "lockfile" },
          packages: [
            {
              package: { name: "org.acme:log", version: "2.14.0", ecosystem: "Maven" },
              vulnerabilities: [{ id: "GHSA-c", summary: "Runs what it logs" }],
              groups: [{ ids: ["GHSA-c"], aliases: ["GHSA-c", "CVE-5"], max_severity: "10.0" }],
            },
          ],
        },
      ],
    }),
    found: [["org.acme:log", "critical", true, null]],
    says: /critical: GHSA-c: Runs what it logs/,
  },
];

test("each language's own audit is run beside its lockfile and read, those that ship at high or critical alone", async () => {
  for (const { lockfile, beside, command, report, found, says } of CASES) {
    const home = makeRepo(baseTeam(), beside);
    const asked: string[] = [];
    const run: Runner = (tool, args) => {
      asked.push([tool, ...args].join(" "));
      return Promise.resolve({ stdout: report, stderr: "" });
    };
    const read = await auditLockfile(home, lockfile, run);
    assert.ok(typeof read !== "string", `${lockfile}: ${JSON.stringify(read)}`);
    assert.deepEqual(asked, [command]);
    assert.deepEqual(
      read.vulnerable.map((pkg) => [pkg.name, pkg.severity, pkg.direct, pkg.advisories[0]?.fixed]),
      found,
      lockfile
    );
    assert.match(auditFinding(lockfile, read.command, read.vulnerable[0] as Vulnerable, "abcdef123456").body, says);
    // What isn't its report is a line, and never "nothing found".
    for (const odd of ["", "{}", "[1", "<html>"])
      assert.equal(
        typeof (await auditLockfile(home, lockfile, () => Promise.resolve({ stdout: odd, stderr: "it broke" }))),
        "string",
        `${lockfile}: ${odd}`
      );
  }
});

test("a tool that isn't here is said once a day, and the checklist doesn't take it for an audit", async () => {
  const home = makeRepo(baseTeam(), { "go.sum": "x\n", "poetry.lock": "x\n" });
  const state = stateDir(home);
  const now = Date.parse("2026-12-22T10:00:00Z");
  const gone: Runner = () => Promise.resolve({ stdout: "", stderr: "", failed: "missing" });
  const round = await auditPackages(home, state, { now, run: gone, every: true });
  assert.deepEqual(round.said, [
    "the package audit of go.sum didn't run: govulncheck isn't installed here",
    "packages: poetry.lock isn't audited (pip-audit's and uv's audits are the ones read)",
  ]);
  recordAudited(state, round);
  assert.deepEqual((await auditPackages(home, state, { now: now + 3_600_000, run: gone, every: true })).said, []);
  assert.equal((await auditPackages(home, state, { now: now + 25 * 3_600_000, run: gone, every: true })).said.length, 1);
  assert.match(auditedNow(home, state, true).problems.join("; "), /go\.sum hasn't been audited: govulncheck isn't installed here/);
  // Only for a team that asks: another's log and its checklist say what they always did.
  assert.deepEqual(await auditPackages(home, state, { now: now + 50 * 3_600_000, run: gone }), { said: [], audited: [], seen: {} });
  const mixed = makeRepo(baseTeam(), { "go.sum": "x\n", "package-lock.json": "{}\n" });
  const kept = { "package-lock.json": { hash: createHash("sha256").update("{}\n").digest("hex"), at: new Date(now).toISOString(), named: [] } };
  writeJson(join(stateDir(mixed), "package-audit.json"), kept);
  assert.deepEqual(auditedNow(mixed, stateDir(mixed)), { problems: [], at: new Date(now).toISOString(), named: [] });
  assert.match(auditedNow(mixed, stateDir(mixed), true).problems.join(), /^go\.sum hasn't been audited: the check after the next merge does it$/);
  assert.deepEqual(licencesNow(mixed, []).problems, ["package-lock.json lists no packages (npm 7 or later writes them)"]);
  assert.ok(licencesNow(mixed, [], true).problems.includes("go.sum names no licences: register a check for this line"));
  assert.equal(loadTeam(home).security.audit, true);
  assert.equal(loadTeam(makeRepo({ ...baseTeam(), security: { audit: "all" } })).security.audit, "all");
  assert.throws(() => loadTeam(makeRepo({ ...baseTeam(), security: { audit: "some" } } as never)), /security\.audit: true or false, or "all"/);
});

test("an audit that can't work on a project as it is runs once a day, and what the last one named still stands", async () => {
  const home = makeRepo(baseTeam(), { "requirements.txt": "django>=5\n", "package-lock.json": "{}\n" });
  const state = stateDir(home);
  const now = Date.parse("2026-12-22T10:00:00Z");
  let ran: string[] = [];
  const unpinned: Runner = (tool) => {
    ran.push(tool);
    return Promise.resolve({ stdout: "", stderr: "ERROR: requirement django is not pinned: django>=5" });
  };
  const round = async (hours: number, run = unpinned) => {
    ran = [];
    const done = await auditPackages(home, state, { now: now + hours * 3_600_000, run, every: true });
    recordAudited(state, done);
    return done.said.filter((line) => line.includes("requirements.txt"));
  };
  assert.match((await round(0)).join(), /requirements\.txt didn't run: .*django is not pinned/);
  // Every merge after that is quiet about it; npm, which every Node project has, is tried each time as ever.
  assert.deepEqual([await round(1), ran], [[], ["npm"]]);
  assert.equal((await round(25)).length, 1);
  assert.match(auditedNow(home, state, true).problems.join("; "), /requirements\.txt hasn't been audited: .*django is not pinned/);
  // Once one worked, a later one that doesn't takes nothing away from it.
  write(home, { "requirements.txt": "django==5\n" });
  const report = JSON.stringify({ dependencies: [{ name: "django", version: "5", vulns: [] }] });
  assert.match((await round(26, () => Promise.resolve({ stdout: report, stderr: "" }))).join(), /has none with an advisory/);
  assert.equal((await round(26 + 8 * 24)).length, 1);
  assert.doesNotMatch(auditedNow(home, state, true).problems.join("; "), /requirements\.txt/);
});

test("a CVSS 3 vector's score is the one first.org's calculator gives", () => {
  assert.deepEqual(
    [
      CRITICAL,
      "CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N",
      "CVSS:3.0/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:H",
      "CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:C/C:H/I:H/A:H",
      "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N",
    ].map(cvss3),
    [9.8, 6.1, 7.5, 8.8, 0]
  );
  assert.deepEqual([cvss3("CVSS:4.0/AV:N/AC:L"), cvss3(""), cvss3("CVSS:3.1/AV:X")], [null, null, null]);
});
