import { git, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { normalize } from "../lib/config.ts";
import { detect, draftTeam } from "../lib/detect.ts";

function fixture() {
  const dir = tmp("a6g-detect-");
  write(dir, {
    "package.json": {
      name: "shop",
      scripts: { dev: "next dev", typecheck: "tsc", test: "vitest" },
      devDependencies: { "@playwright/test": "1", vitest: "1" },
    },
    "packages/web/package.json": { name: "web", dependencies: { next: "16", stripe: "1" } },
    "pnpm-lock.yaml": "lockfileVersion: 9\n",
    "pnpm-workspace.yaml": "packages: ['packages/*']\n",
    "vercel.json": "{}\n",
    "supabase/config.toml": "project_id = 'x'\n",
    "e2e/home.spec.ts": "test\n",
    "CLAUDE.md": "# Rules\n\nNever link production.\nUse the components.\nDon't run supabase config push.\n",
    ".claude/settings.local.json": "{}\n",
    ".github/workflows/ci.yml":
      "name: CI\non: [push]\njobs:\n  check:\n    steps:\n      - run: pnpm install --frozen-lockfile\n      - run: |\n          pnpm typecheck\n          pnpm test\n",
    ".github/workflows/migrate.yml":
      "name: Migrate\non:\n  workflow_dispatch:\n  push:\njobs:\n  migrate:\n    steps:\n      - run: supabase db push --linked\n",
  });
  git(dir, "init", "-q", "-b", "trunk");
  return dir;
}

describe("detect", () => {
  const found = detect(fixture());

  test("package manager, scripts, tests and UI", () => {
    assert.equal(found.packageManager, "pnpm");
    assert.equal(found.installCommand, "pnpm install --frozen-lockfile --prefer-offline");
    assert.equal(found.workspaces, true);
    assert.equal(found.scripts.typecheck, "tsc");
    assert.deepEqual(found.e2e, ["@playwright/test"]);
    assert.equal(found.e2eDir, "e2e");
    assert.deepEqual(found.unitTests, ["vitest"]);
    assert.ok(found.ui.includes("next"), "a workspace package's dependencies count");
    assert.equal(found.git.defaultBranch, "trunk", "no remote and no main or master: the current branch");
  });

  test("the ways out, with the policy each falls under", () => {
    const byId = Object.fromEntries(found.surfaces.map((s) => [s.id, s.policy]));
    assert.equal(byId.vercel, "deploy");
    assert.equal(byId.supabase, "hosted-data");
    assert.equal(byId.stripe, "payments");
  });

  test("CI: what it runs, and which workflows reach outside", () => {
    const ci = Object.fromEntries(found.ci.map((w) => [w.name, w]));
    assert.deepEqual(ci["CI"]?.runs, ["pnpm install --frozen-lockfile", "pnpm typecheck", "pnpm test"]);
    assert.equal(ci["CI"]?.outward, false);
    assert.equal(ci["Migrate"]?.outward, true);
    assert.equal(ci["Migrate"]?.manual, true);
  });

  test("agent configuration and the repository's own prohibitions", () => {
    assert.equal(found.agentConfig.claudeMd, true);
    assert.equal(found.agentConfig.localSettings, true);
    const lines = found.prohibitions.map((p) => p.line);
    assert.ok(lines.includes("Never link production."));
    assert.ok(lines.includes("Don't run supabase config push."));
    assert.ok(!lines.includes("Use the components."));
  });

  test("the draft team is valid, with a tester for e2e/ and builders kept out of it", () => {
    const draft = draftTeam(found, { name: "shop", branch: "a6g/next", owner: "op@example.com" });
    const { team, problems } = normalize(JSON.parse(JSON.stringify(draft)), "/tmp/x");
    assert.deepEqual(problems, []);
    assert.deepEqual(team.roles.tester?.write, ["^e2e/"]);
    assert.deepEqual(team.roles.builder?.deny, ["^e2e/"]);
    assert.ok(team.roles["ux-specialist"], "a UI gets a UX specialist");
    assert.equal(team.roles.scaffolder?.limit, 1, "an app gets the harness's owner");
    assert.deepEqual(team.review.required, ["builder", "scaffolder"]);
    assert.deepEqual(team.board, { type: "tasks" }, "no GitHub remote, so the task graph");
    assert.equal(team.environment.needsDocker, true, "Supabase runs in Docker");
    assert.equal(team.worktreeSetup, "pnpm install --frozen-lockfile --prefer-offline");
    assert.equal(team.environment.script, ".a6g/adapters/env.sh", "an app gets an environment");
  });

  test("a library or command-line tool gets no environment and nothing to restart after a merge; a page of HTML does", () => {
    const cli = tmp("a6g-detect-");
    write(cli, { "package.json": { name: "tally", bin: { tally: "bin/tally.js" }, scripts: { test: "node --test" } }, "bin/tally.js": "\n" });
    git(cli, "init", "-q", "-b", "main");
    git(cli, "add", "-A");
    const draft = draftTeam(detect(cli), { name: "tally", branch: "a6g/next" });
    assert.deepEqual([draft.environment?.script, draft.afterMerge], [null, null]);
    assert.equal(draft.roles?.["scaffolder"], undefined, "a library has no browser harness to own");
    write(cli, { "public/index.html": "<h1>Tally</h1>\n" });
    git(cli, "add", "-A");
    assert.equal(draftTeam(detect(cli), { name: "tally", branch: "a6g/next" }).environment?.script, ".a6g/adapters/env.sh");
    // Without a package.json saying it's a tool, a server in another language gets the environment to fill in.
    const flask = tmp("a6g-detect-");
    write(flask, { "app.py": "from flask import Flask\n", "requirements.txt": "flask\n" });
    git(flask, "init", "-q", "-b", "main");
    assert.equal(draftTeam(detect(flask), { name: "site", branch: "a6g/next" }).environment?.script, ".a6g/adapters/env.sh");
  });

  test("the other languages: package manager, tests, a sign-in, a server and payments, by their manifests", () => {
    const of = (files: Record<string, string>): [string | null, string[], string[], string[]] => {
      const dir = tmp("a6g-detect-");
      write(dir, files);
      git(dir, "init", "-q", "-b", "main");
      const one = detect(dir);
      assert.equal(one.installCommand, null, "nothing's guessed about how it installs");
      return [one.packageManager, one.unitTests, one.security, one.surfaces.map((surface) => surface.id)];
    };
    const all = ["sign-in", "payments", "an API"];
    const python =
      '[project]\ndependencies = [\n  "Django>=5",\n  "django-allauth[mfa]~=65.0",\n  "stripe",\n]\n[dependency-groups]\ndev = ["pytest>=8"]\n';
    assert.deepEqual(of({ "pyproject.toml": python }), ["python", ["pytest"], all, ["stripe"]]);
    assert.deepEqual(of({ "pyproject.toml": '[tool.poetry.dependencies]\nflask = "^3"\npyjwt = { version = "2" }\n' }), [
      "python",
      [],
      ["sign-in", "an API"],
      [],
    ]);
    assert.deepEqual(of({ Gemfile: 'gem "rails", "~> 8"\ngem "devise"\ngem "stripe"\n# gem "twilio-ruby"\ngem "rspec-rails"\n' }), [
      "bundler",
      ["rspec"],
      all,
      ["stripe"],
    ]);
    const go =
      "module acme.dev/x\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n\tgithub.com/golang-jwt/jwt/v5 v5.2.0\n\tgithub.com/stripe/stripe-go/v82 v82.0.0\n)\n";
    assert.deepEqual(of({ "go.mod": go, "a_test.go": "package a\n" }), ["go", ["go test"], all, ["stripe"]]);
    assert.deepEqual(
      of({ "Cargo.toml": '[package]\nname = "x"\n[dependencies]\naxum = "0.8"\nresend-rs = { version = "0.1" }\n[dependencies.oauth2]\nversion = "5"\n' }),
      ["cargo", ["cargo test"], ["sign-in", "an API"], ["email"]]
    );
    const pom =
      "<dependency><groupId>x</groupId><artifactId>spring-boot-starter-web</artifactId></dependency><dependency><artifactId>stripe-java</artifactId></dependency><dependency><artifactId>junit-jupiter</artifactId></dependency>";
    assert.deepEqual(of({ "pom.xml": pom }), ["maven", ["junit"], ["payments", "an API"], ["stripe"]]);
    assert.deepEqual(of({ "build.gradle.kts": 'dependencies { implementation("org.springframework.boot:spring-boot-starter-security:4.0") }\n' }), [
      "gradle",
      [],
      ["sign-in"],
      [],
    ]);
    assert.deepEqual(of({ "composer.json": '{"require":{"laravel/framework":"^12","laravel/sanctum":"^4"},"require-dev":{"phpunit/phpunit":"^11"}}' }), [
      "composer",
      ["phpunit"],
      ["sign-in", "an API"],
      [],
    ]);
    const csproj =
      '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Stripe.net" Version="48" /><PackageReference Include="xunit.v3" Version="3" /></ItemGroup></Project>';
    assert.deepEqual(of({ "Shop.sln": "", "src/Shop/Shop.csproj": csproj }), ["dotnet", ["xunit"], ["payments", "an API"], ["stripe"]]);
    // The other ways Python says what it needs; and what it only says of itself isn't one of them.
    const django = { "requirements/base.txt": "django==5.0\ndjango-allauth==65\nstripe==9\n", "requirements/local.in": "-r base.txt\npytest\n" };
    assert.deepEqual(of(django).slice(1), [["pytest"], all, ["stripe"]]);
    assert.deepEqual(of({ Pipfile: '[packages]\nflask = "*"\n"stripe" = "*"\n[requires]\npython_version = "3.12"\n' }).slice(2), [
      ["payments", "an API"],
      ["stripe"],
    ]);
    assert.deepEqual(of({ "setup.cfg": "[metadata]\nname = x\n[options]\ninstall_requires =\n    flask>=3\n    pyjwt\npackages = find:\n" })[2], [
      "sign-in",
      "an API",
    ]);
    assert.deepEqual(of({ "setup.py": 'setup(name="stripe", install_requires=["flask>=3"], keywords=["stripe"])\n' })[2], ["an API"]);
    const says =
      '[project]\nname = "x"\ndescription = "stripe for flask"\nkeywords = ["stripe", "flask"]\ndependencies = ["click"]\n[tool.ruff]\nselect = ["django"]\n';
    assert.deepEqual(of({ "pyproject.toml": says }), ["python", [], [], []]);
    const catalog =
      '[libraries]\nktor = { group = "io.ktor", name = "ktor-server-core", version.ref = "k" }\nstripe = { module = "com.stripe:stripe-java", version = "1" }\n';
    assert.deepEqual(of({ "gradle/libs.versions.toml": catalog, "build.gradle.kts": "" }), ["gradle", [], ["payments", "an API"], ["stripe"]]);
    assert.deepEqual(of({ "App.sln": "", "src/Services/Catalog/Catalog.API/Catalog.API.csproj": csproj })[2], ["payments", "an API"]);
    // A new team in one of them asks for its lockfiles' audit too; one in JavaScript alone is drafted as it was.
    const rails = tmp("a6g-detect-");
    write(rails, { Gemfile: 'gem "rails"\n' });
    git(rails, "init", "-q", "-b", "main");
    const [drafted, plain] = [detect(rails), found].map((each) => draftTeam(each, { name: "x", branch: "a6g/next" }));
    assert.deepEqual([drafted?.security, drafted?.blast], [{ audit: "all" }, "all"]);
    assert.deepEqual([plain?.security, plain?.blast], [undefined, undefined]);
  });
});
