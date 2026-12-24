// The package audits of the languages beside JavaScript, each through its ecosystem's own tool where it's installed,
// read into the same shape as npm's (lib/packages.ts). An audit only reads, so each is run the way that runs nothing of the
// repository's: pip-audit resolves nothing (its usual way is an install), Composer loads no plugins, dotnet doesn't
// restore, and cargo-audit is started itself, since a repository's .cargo/config.toml can give "cargo audit" another
// meaning.
//
// Not every audit says how bad an advisory is. govulncheck says something better, whether the app's code reaches it;
// one that says nothing at all is taken as high, so it's looked at, and the finding says that's why.
import { type Advisory, array, record, text, type Tool, type Vulnerable, vulnerable, worstFirst } from "./advisories.ts";
import { escapeRegex } from "./util.ts";

const NO_WORD = " (this audit doesn't say how bad it is, so it's taken as high)";
type Found = { name: string; direct: boolean; advisory: Advisory; fix?: string | null };
function gathered(found: Found[]): Vulnerable[] {
  const byName = Map.groupBy(found, (one) => one.name);
  return worstFirst(
    [...byName].flatMap(([name, all]) => {
      // The same advisory may be told more than once: the first is kept.
      const once = all
        .map((one) => one.advisory)
        .filter((one, at, list) => list.findIndex((each) => (each.url || each.title) === (one.url || one.title)) === at);
      const fix = all.find((one) => one.fix)?.fix ?? null;
      return vulnerable(name, once, { direct: all.some((one) => one.direct), through: [], fix }) ?? [];
    })
  );
}

// Whether the app's own list of packages names it. Python's names are the same with - _ and . and in any case.
const names = (manifest: string, name: string): boolean => {
  const same = escapeRegex(name).replace(/(?:\\[.-]|-|_)+/g, "[-_.]+");
  return new RegExp(`(?<![\\w.-])${same}(?![\\w-]|\\.\\w)`, "i").test(manifest);
};
const toFixed = (versions: string[]): string | null => (versions.length ? versions.join(" or ") : null);

// pip-audit -f json: {"dependencies": [{"name", "version", "vulns": [{"id", "fix_versions", "description"}]}]}, or the
// bare list older versions print.
export function readPipAudit(report: unknown, manifest: string): Vulnerable[] | null {
  const list = Array.isArray(report) ? report : record(report)?.["dependencies"];
  if (!Array.isArray(list)) return null;
  return gathered(
    list.flatMap((value): Found[] => {
      const pkg = record(value);
      const name = text(pkg?.["name"]);
      return array(pkg?.["vulns"]).map((each) => {
        const vuln = record(each);
        const [id, fixed] = [text(vuln?.["id"]), toFixed(array(vuln?.["fix_versions"]).map(text))];
        const title = `${id}: ${text(vuln?.["description"]).split("\n")[0]?.slice(0, 160) ?? ""}${NO_WORD}`;
        return {
          name,
          direct: names(manifest, name),
          advisory: { title, severity: "high", url: id ? `https://osv.dev/vulnerability/${id}` : "", affects: text(pkg?.["version"]), fixed },
        };
      });
    })
  );
}
// uv audit --output-format json: {"vulnerabilities": [{"dependency": {"name", "version"}, "display_id", "summary", "link",
// "fix_versions"}]}. Its schema says it's a preview.
export function readUv(report: unknown, manifest: string): Vulnerable[] | null {
  const list = record(report)?.["vulnerabilities"];
  if (!Array.isArray(list)) return null;
  return gathered(
    list.map(record).map((vuln): Found => {
      const dependency = record(vuln?.["dependency"]);
      const name = text(dependency?.["name"]);
      const id = text(vuln?.["display_id"]) || text(vuln?.["id"]);
      return {
        name,
        direct: names(manifest, name),
        advisory: {
          title: `${id}: ${text(vuln?.["summary"])}${NO_WORD}`,
          severity: "high",
          url: text(vuln?.["link"]) || `https://osv.dev/vulnerability/${id}`,
          affects: text(dependency?.["version"]),
          fixed: toFixed(array(vuln?.["fix_versions"]).map(text)),
        },
      };
    })
  );
}

// govulncheck -json: messages one after another, each with one of config, osv or finding. A finding whose trace names a
// function is one the app's code calls; one that only names a package or a module isn't reached, and isn't filed.
export function readGovulncheck(report: unknown, manifest: string): Vulnerable[] | null {
  const messages = array(report).map(record);
  if (!messages.some((message) => message?.["config"])) return null;
  const known = new Map(
    messages.flatMap((message) => (record(message?.["osv"]) ? [[text(record(message?.["osv"])?.["id"]), record(message?.["osv"])] as const] : []))
  );
  return gathered(
    messages
      .flatMap((message): Found[] => {
        const finding = record(message?.["finding"]);
        const frame = record(array(finding?.["trace"])[0]);
        if (!finding || !frame) return [];
        const [id, name, called] = [text(finding["osv"]), text(frame["module"]), text(frame["function"])];
        const fixed = text(finding["fixed_version"]) || null;
        return [
          {
            name,
            direct: new RegExp(`^\\s*(?:require\\s+)?${escapeRegex(name)}\\s+\\S+(?!.*// indirect)`, "m").test(manifest) || name === "stdlib",
            advisory: {
              title: `${id}: ${text(known.get(id)?.["summary"]) || "see the advisory"}${called ? ` (the app's code reaches ${called})` : ""}`,
              severity: called ? "high" : "moderate",
              url: `https://pkg.go.dev/vuln/${id}`,
              affects: text(frame["version"]),
              fixed,
            },
          },
        ];
      })
      // The same one is told at each level it's found at: the deepest says the most.
      .sort((a, b) => Number(b.advisory.severity === "high") - Number(a.advisory.severity === "high"))
  );
}

const WORDS: Record<string, string> = { medium: "moderate", none: "info" };
const worded = (severity: string): string | null => {
  const word = severity.toLowerCase();
  return ["low", "moderate", "high", "critical", "info"].includes(WORDS[word] ?? word) ? (WORDS[word] ?? word) : null;
};
// bundle-audit check --format json: {"results": [{"type": "unpatched_gem", "gem": {…}, "advisory": {…, "criticality"}}]}.
export function readBundleAudit(report: unknown, manifest: string): Vulnerable[] | null {
  const list = record(report)?.["results"];
  if (!Array.isArray(list)) return null;
  return gathered(
    list.map(record).flatMap((result): Found[] => {
      const [gem, advisory] = [record(result?.["gem"]), record(result?.["advisory"])];
      if (!gem || !advisory) return [];
      const name = text(gem["name"]);
      const severity = worded(text(advisory["criticality"]));
      return [
        {
          name,
          direct: names(manifest, name),
          advisory: {
            title: `${text(advisory["title"]) || text(advisory["id"])}${severity ? "" : NO_WORD}`,
            severity: severity ?? "high",
            url: text(advisory["url"]),
            affects: text(gem["version"]),
            fixed: toFixed(array(advisory["patched_versions"]).map((each) => (typeof each === "string" ? each : JSON.stringify(each)))),
          },
        },
      ];
    })
  );
}

// A CVSS 3 vector's base score (first.org, "Base Metrics Equations"), or null for one that isn't.
export function cvss3(vector: string): number | null {
  const m = Object.fromEntries(vector.split("/").map((part) => part.split(":") as [string, string]));
  if (!/^CVSS:3\.[01]\//.test(vector)) return null;
  const wide = m["S"] === "C";
  const pick = (key: string, of: Record<string, number>): number => of[m[key] ?? ""] ?? Number.NaN;
  const cia = { H: 0.56, L: 0.22, N: 0 };
  const iss = 1 - (1 - pick("C", cia)) * (1 - pick("I", cia)) * (1 - pick("A", cia));
  const impact = wide ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  const reach =
    8.22 *
    pick("AV", { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }) *
    pick("AC", { L: 0.77, H: 0.44 }) *
    pick("PR", wide ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 }) *
    pick("UI", { N: 0.85, R: 0.62 });
  const score = impact <= 0 ? 0 : Math.min((wide ? 1.08 : 1) * (impact + reach), 10);
  return Number.isNaN(score) ? null : Math.ceil(Math.round(score * 100_000) / 10_000) / 10;
}
const ofScore = (score: number | null): string | null =>
  score === null ? null : score >= 9 ? "critical" : score >= 7 ? "high" : score >= 4 ? "moderate" : "low";
// cargo audit --json: {"vulnerabilities": {"list": [{"advisory": {…, "cvss"}, "versions": {"patched"}, "package": {…}}]}}.
export function readCargoAudit(report: unknown, manifest: string): Vulnerable[] | null {
  const list = record(record(report)?.["vulnerabilities"])?.["list"];
  if (!Array.isArray(list)) return null;
  return gathered(
    list.map(record).map((each): Found => {
      const [advisory, pkg] = [record(each?.["advisory"]), record(each?.["package"])];
      const name = text(pkg?.["name"]);
      const id = text(advisory?.["id"]);
      const severity = ofScore(cvss3(text(advisory?.["cvss"])));
      return {
        name,
        direct: new RegExp(`^\\s*(?:"?${escapeRegex(name)}"?\\s*=|\\[(?:[\\w-]+\\.)*dependencies\\.${escapeRegex(name)}\\])`, "m").test(manifest),
        advisory: {
          title: `${id}: ${text(advisory?.["title"])}${severity ? "" : NO_WORD}`,
          severity: severity ?? "high",
          url: `https://rustsec.org/advisories/${id}`,
          affects: text(pkg?.["version"]),
          fixed: toFixed(array(record(each?.["versions"])?.["patched"]).map(text)),
        },
      };
    })
  );
}
// composer audit --format=json: {"advisories": {"<package>": [{"title", "link", "affectedVersions", "severity"}]}}, an empty
// list when there are none, and no "advisories" at all when they weren't looked at.
export function readComposer(report: unknown, manifest: string): Vulnerable[] | null {
  const advisories = record(report)?.["advisories"];
  if (Array.isArray(advisories) && !advisories.length) return [];
  const byPackage = record(advisories);
  if (!byPackage) return null;
  return gathered(
    Object.entries(byPackage).flatMap(([name, list]) =>
      Object.values(record(list) ?? array(list))
        .map(record)
        .map((advisory): Found => {
          const severity = worded(text(advisory?.["severity"]));
          return {
            name,
            direct: manifest.includes(`"${name}"`),
            advisory: {
              title: `${text(advisory?.["title"])}${severity ? "" : NO_WORD}`,
              severity: severity ?? "high",
              url: text(advisory?.["link"]),
              affects: text(advisory?.["affectedVersions"]),
              fixed: null,
            },
          };
        })
    )
  );
}
// dotnet package list --vulnerable --include-transitive --format json (.NET 10): projects, their frameworks, and the packages of each,
// the app's own (topLevelPackages) and the ones they bring (transitivePackages).
export function readDotnet(report: unknown): Vulnerable[] | null {
  const projects = record(report)?.["projects"];
  if (!Array.isArray(projects)) return null;
  // What it couldn't read (a project that isn't restored) is said beside what it could.
  if (array(record(report)?.["problems"]).some((problem) => text(record(problem)?.["level"]) === "error")) return null;
  return gathered(
    projects
      .flatMap((project) => array(record(project)?.["frameworks"]).map(record))
      .flatMap((framework) =>
        (["topLevelPackages", "transitivePackages"] as const).flatMap((list) =>
          array(framework?.[list])
            .map(record)
            .flatMap((pkg) =>
              array(pkg?.["vulnerabilities"])
                .map(record)
                .map((vuln): Found => {
                  const url = text(vuln?.["advisoryurl"]);
                  return {
                    name: text(pkg?.["id"]),
                    direct: list === "topLevelPackages",
                    advisory: {
                      title: url.split("/").at(-1) ?? "",
                      severity: worded(text(vuln?.["severity"])) ?? "high",
                      url,
                      affects: text(pkg?.["resolvedVersion"]),
                      fixed: null,
                    },
                  };
                })
            )
        )
      )
  );
}
// osv-scanner scan --format json: {"results": [{"packages": [{"package", "vulnerabilities", "groups": [{"ids", "max_severity"}]}]}]}.
// Maven and Gradle have no audit of their own, so theirs are read through it.
export function readOsv(report: unknown, manifest: string): Vulnerable[] | null {
  const results = record(report)?.["results"];
  if (!Array.isArray(results)) return null;
  return gathered(
    results
      .flatMap((result) => array(record(result)?.["packages"]).map(record))
      .flatMap((found) => {
        const pkg = record(found?.["package"]);
        const name = text(pkg?.["name"]);
        const vulns = array(found?.["vulnerabilities"]).map(record);
        return array(found?.["groups"])
          .map(record)
          .map((group): Found => {
            const id = text(array(group?.["ids"])[0]);
            const score = Number(text(group?.["max_severity"]));
            const severity = score > 0 ? ofScore(score) : null;
            return {
              name,
              // com.acme:thing is two words in a build file.
              direct: manifest.includes(name) || name.split(":").every((part) => part !== "" && manifest.includes(part)),
              advisory: {
                title: `${id}: ${text(vulns.find((vuln) => text(vuln?.["id"]) === id)?.["summary"])}${severity ? "" : NO_WORD}`,
                severity: severity ?? "high",
                url: `https://osv.dev/vulnerability/${id}`,
                affects: text(pkg?.["version"]),
                fixed: null,
              },
            };
          });
      })
  );
}

// A stream of JSON objects, as a list.
const stream = (out: string): unknown => JSON.parse(`[${out.trim().replace(/^\}\s*^\{/gm, "},\n{")}]`);
export const LANGUAGE_TOOLS: Record<string, Tool> = {
  "requirements.txt": {
    tool: "pip-audit",
    args: ["-r", "requirements.txt", "--no-deps", "--disable-pip", "--progress-spinner", "off", "-f", "json"],
    read: readPipAudit,
    manifests: ["requirements.txt"],
  },
  "pylock.toml": {
    tool: "pip-audit",
    args: ["--locked", ".", "--progress-spinner", "off", "-f", "json"],
    read: readPipAudit,
    manifests: ["pyproject.toml"],
  },
  "uv.lock": { tool: "uv", args: ["audit", "--frozen", "--no-dev", "--output-format", "json"], read: readUv, manifests: ["pyproject.toml"] },
  "go.sum": { tool: "govulncheck", args: ["-json", "./..."], read: readGovulncheck, manifests: ["go.mod"], parse: stream },
  "Gemfile.lock": { tool: "bundle-audit", args: ["check", "--update", "--format", "json"], read: readBundleAudit, manifests: ["Gemfile"] },
  "Cargo.lock": { tool: "cargo-audit", args: ["audit", "--json"], read: readCargoAudit, manifests: ["Cargo.toml"] },
  "composer.lock": {
    tool: "composer",
    args: ["audit", "--locked", "--no-dev", "--no-plugins", "--no-scripts", "--no-interaction", "--format=json"],
    read: readComposer,
    manifests: ["composer.json"],
  },
  "packages.lock.json": {
    tool: "dotnet",
    args: ["package", "list", "--vulnerable", "--include-transitive", "--no-restore", "--format", "json"],
    read: readDotnet,
  },
  "gradle.lockfile": {
    tool: "osv-scanner",
    args: ["scan", "--format", "json", "-L", "gradle.lockfile"],
    read: readOsv,
    manifests: ["build.gradle", "build.gradle.kts"],
  },
  "pom.xml": { tool: "osv-scanner", args: ["scan", "--format", "json", "-L", "pom.xml"], read: readOsv, manifests: ["pom.xml"] },
};
