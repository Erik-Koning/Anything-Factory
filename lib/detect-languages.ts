// What a repository in a language beside JavaScript depends on, by its manifests (lib/detect.ts reads package.json): the
// names alone, which say whether it has a sign-in, a server, payments or tests.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { git } from "./util.ts";

const all = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map((match) => match[1] ?? match[2] ?? "").filter(Boolean);
const keys = (value: unknown): string[] => (typeof value === "object" && value !== null ? Object.keys(value) : []);
function composer(text: string): string[] {
  try {
    const manifest = JSON.parse(text) as Record<string, unknown>;
    return [...keys(manifest["require"]), ...keys(manifest["require-dev"])];
  } catch {
    return [];
  }
}
// A TOML file's tables: each one's name and what's under it.
const tables = (text: string): { name: string; body: string }[] => {
  const heads = [...text.matchAll(/^\[+([^\]\n]+)\]+[^\n]*$/gm)];
  return heads.map((head, i) => ({ name: (head[1] ?? "").trim(), body: text.slice(head.index + head[0].length, heads[i + 1]?.index) }));
};
const KEY = /^["']?([A-Za-z0-9][\w.-]*)["']?\s*=/gm;
// "django[argon2]>=5; python_version > '3.9'"
const REQUIREMENT = /["']([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*(?:[<>=!~;@ ][^"\n]*?)?["']/g;
// What stands in a table's lists: those named, or every one.
const lists = (body: string, names = "[\\w.-]+"): string[] =>
  all(body, new RegExp(`^["']?(?:${names})["']?\\s*=\\s*\\[((?:[^\\]"']|"[^"\\n]*"|'[^'\\n]*')*)\\]`, "gm")).flatMap((each) => all(each, REQUIREMENT));
// A project's own list and its extras, dependency groups, and Poetry's and PDM's tables. Its keywords and what it says
// of itself name packages too, and it uses none of those.
const pyproject = (text: string): string[] =>
  tables(text).flatMap(({ name, body }) => {
    if (name === "project") return lists(body, "dependencies");
    if (/^(?:project\.optional-dependencies|dependency-groups|tool\.pdm\.dev-dependencies)$/.test(name)) return lists(body);
    if (name === "tool.uv") return lists(body, "dev-dependencies");
    return /^tool\.poetry\.(?:.*\.)?(?:dev-)?dependencies$/.test(name) ? all(body, KEY) : [];
  });
// install_requires = and extras_require = in setup.cfg (each on a line of its own, indented) and in setup.py (a list).
const setupCfg = (text: string): string[] =>
  tables(text).flatMap(({ name, body }) => {
    const lines = name === "options" ? (/^install_requires\s*=([^\n]*(?:\n[ \t]+[^\n]*|\n[ \t]*(?=\n))*)/m.exec(body)?.[1] ?? "") : "";
    return all(name === "options.extras_require" ? body.replace(/^[\w.-]+\s*=/gm, " ") : lines, /^[ \t]*([A-Za-z0-9][\w.-]*)/gm);
  });
const setupPy = (text: string): string[] =>
  all(text, /\b(?:install_requires|tests_require|extras_require)\s*=\s*([[{][\s\S]*?[\]}])\s*(?:,|\)|$)/g).flatMap((each) => all(each, REQUIREMENT));
// Each manifest by where it is, and the packages it names.
const MANIFESTS: [RegExp, (text: string) => string[]][] = [
  // requirements.txt, requirements-dev.in, requirements/base.txt.
  [/(?:^|\/)requirements(?:\/[^/]+|[^/]*)\.(?:txt|in)$/, (text) => all(text, /^\s*([A-Za-z0-9][\w.-]*)/gm)],
  [/(?:^|\/)pyproject\.toml$/, pyproject],
  [/(?:^|\/)Pipfile$/, (text) => tables(text).flatMap(({ name, body }) => (/packages$/.test(name) ? all(body, KEY) : []))],
  [/(?:^|\/)setup\.cfg$/, setupCfg],
  [/(?:^|\/)setup\.py$/, setupPy],
  [/(?:^|\/)Gemfile$/, (text) => all(text, /^\s*gem\s*\(?\s*["']([^"']+)["']/gm)],
  [/(?:^|\/)go\.mod$/, (text) => all(text, /^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/\S+)\s+v\d/gm)],
  [
    /(?:^|\/)Cargo\.toml$/,
    (text) => [...all(text, /^([A-Za-z][\w-]*)\s*=\s*(?:"[\d^~*=<>]|\{)/gm), ...all(text, /^\[(?:[^\]]*\.)?dependencies\.([\w-]+)\]/gm)],
  ],
  [/(?:^|\/)pom\.xml$/, (text) => all(text, /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/g)],
  [/(?:^|\/)build\.gradle(?:\.kts)?$/, (text) => all(text, /["'][\w.-]+:([\w.-]+)(?::[^"']*)?["']/g)],
  // A catalog's: module = "io.ktor:ktor-server-core", or group = and name =.
  [/(?:^|\/)[\w.-]*\.versions\.toml$/, (text) => all(text, /["'][\w.-]+:([\w.-]+)(?::[^"']*)?["']|\bname\s*=\s*["']([\w.-]+)["']/g)],
  [/(?:^|\/)composer\.json$/, composer],
  [/\.csproj$/, (text) => [...all(text, /<PackageReference\s+[^>]*Include="([^"]+)"/g), ...all(text, /\bSdk="(Microsoft\.NET\.Sdk\.Web)"/g)]],
  [/(?:^|\/)Directory\.Packages\.props$/, (text) => all(text, /<PackageVersion\s+[^>]*Include="([^"]+)"/g)],
];

const SIGN_IN = new RegExp(
  `^(?:${[
    "django-allauth|djangorestframework-simplejwt|authlib|pyjwt|python-jose|passlib|flask-login|flask-security[\\w-]*|fastapi-users",
    "devise|omniauth[\\w-]*|rodauth[\\w-]*|jwt|sorcery|warden",
    "github\\.com/golang-jwt/jwt.*|github\\.com/markbates/goth|golang\\.org/x/oauth2|github\\.com/coreos/go-oidc.*",
    "jsonwebtoken|oauth2|argon2|axum-login|openidconnect",
    "spring-boot-starter-(?:security|oauth2[\\w-]*)|spring-security[\\w-]*|java-jwt|jjwt[\\w-]*|keycloak[\\w-]*",
    "laravel/(?:sanctum|passport|breeze|fortify|jetstream|socialite)|firebase/php-jwt|symfony/security-bundle|league/oauth2-[\\w-]*",
    "microsoft\\.aspnetcore\\.(?:authentication|identity)[\\w.]*|microsoft\\.identity[\\w.]*|duende\\.[\\w.]*",
  ].join("|")})$`,
  "i"
);
const SERVER = new RegExp(
  `^(?:${[
    "django|djangorestframework|flask|fastapi|starlette|tornado|aiohttp|sanic|litestar",
    "rails|sinatra|grape|hanami",
    "github\\.com/(?:gin-gonic/gin|labstack/echo.*|gofiber/fiber.*|go-chi/chi.*|gorilla/mux)|google\\.golang\\.org/grpc",
    "axum|actix-web|rocket|warp|tonic",
    "spring-boot-starter-web(?:flux)?|ktor-server[\\w-]*|quarkus-rest[\\w-]*|quarkus-resteasy[\\w-]*|micronaut-http-server[\\w-]*|javalin",
    "laravel/framework|symfony/framework-bundle|slim/slim",
    "microsoft\\.net\\.sdk\\.web",
  ].join("|")})$`,
  "i"
);
const PAYMENTS = /(?:^|[/-])stripe(?:$|[-./])|^laravel\/cashier/i;
const MESSAGES = /(?:^|[/._-])(?:sendgrid|twilio|resend|postmark|mailgun)(?:$|[/._-])/i;
const TESTS: [RegExp, string][] = [
  [/^pytest$/i, "pytest"],
  [/^rspec(?:-rails)?$/, "rspec"],
  [/^minitest$/, "minitest"],
  [/^phpunit\/phpunit$/, "phpunit"],
  [/^pestphp\/pest$/, "pest"],
  [/^junit(?:$|-)/, "junit"],
  [/^kotest-/, "kotest"],
  [/^xunit/i, "xunit"],
  [/^nunit$/i, "nunit"],
  [/^mstest(?:$|\.)/i, "mstest"],
];
const MANAGERS: [RegExp, string][] = [
  [/^Gemfile$/, "bundler"],
  [/^pom\.xml$/, "maven"],
  [/^build\.gradle(?:\.kts)?$/, "gradle"],
  [/^composer\.json$/, "composer"],
  [/\.(?:csproj|sln|slnx)$/, "dotnet"],
];

// No deeper than a package of a monorepo's service (services/api/pyproject.toml): below that are examples and fixtures.
// A C# solution keeps its projects further down (src/Services/Catalog/Catalog.API/Catalog.API.csproj).
const DEPTH = 3;
const CSPROJ_DEPTH = 6;
export interface Languages {
  // The package manager by a manifest at the root, for one detect doesn't already name.
  manager: string | null;
  manifests: string[];
  signIn: boolean;
  server: boolean;
  payments: boolean;
  messages: boolean;
  tests: string[];
}
export function detectLanguages(root: string): Languages {
  let files: string[] = [];
  try {
    files = git(root, "ls-files", "-co", "--exclude-standard")
      .split("\n")
      .filter(
        (file) => file && file.split("/").length <= (file.endsWith(".csproj") ? CSPROJ_DEPTH : DEPTH) && !/(^|\/)(?:node_modules|vendor)\//.test(file)
      );
  } catch {
    // Not a checkout: nothing's known of it.
  }
  const manifests = files.filter((file) => MANIFESTS.some(([name]) => name.test(file)));
  const deps = manifests.flatMap((file) => {
    try {
      const text = readFileSync(join(root, file), "utf8");
      return MANIFESTS.flatMap(([name, read]) => (name.test(file) ? read(text) : []));
    } catch {
      return [];
    }
  });
  const named = (pattern: RegExp): boolean => deps.some((dep) => pattern.test(dep));
  return {
    manager: MANAGERS.find(([name]) => files.some((file) => !file.includes("/") && name.test(file)))?.[1] ?? null,
    manifests,
    signIn: named(SIGN_IN),
    server: named(SERVER),
    payments: named(PAYMENTS),
    messages: named(MESSAGES),
    tests: [
      ...TESTS.filter(([pattern]) => named(pattern)).map(([, name]) => name),
      // Go and Rust have their own.
      ...(files.some((file) => file.endsWith("_test.go")) ? ["go test"] : []),
      ...(manifests.some((file) => basename(file) === "Cargo.toml") ? ["cargo test"] : []),
    ],
  };
}
