// What a package audit found, in one shape whichever tool said it (lib/packages.ts, lib/packages-languages.ts), and how one
// tool is run and read.
export interface Advisory {
  title: string;
  severity: string;
  url: string;
  // The versions it's in, and (where the report says) the versions it's fixed in.
  affects: string;
  fixed: string | null;
}

// A package with an advisory of its own at high or critical.
export interface Vulnerable {
  name: string;
  severity: "high" | "critical";
  // The app's own dependency, or one that comes with another: `through` names the app's own that bring it.
  direct: boolean;
  through: string[];
  // Every advisory the report has for it, the worst first.
  advisories: Advisory[];
  // What moves the app off it, where the report says.
  fix: string | null;
}

const RANK = ["info", "low", "moderate", "high", "critical"];
export const rank = (severity: string): number => RANK.indexOf(severity);
export const FILED_FROM = rank("high");
export const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
export const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

// A package's advisories as a finding, or null when none of its own reaches high.
export function vulnerable(name: string, advisories: Advisory[], rest: Pick<Vulnerable, "direct" | "through" | "fix">): Vulnerable | null {
  const sorted = [...advisories].sort((a, b) => rank(b.severity) - rank(a.severity) || a.url.localeCompare(b.url));
  const worst = sorted[0]?.severity ?? "";
  if (rank(worst) < FILED_FROM) return null;
  return { name, severity: worst as Vulnerable["severity"], ...rest, advisories: sorted };
}
export const worstFirst = (found: Vulnerable[]): Vulnerable[] =>
  found.sort((a, b) => rank(b.severity) - rank(a.severity) || Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));

export interface Tool {
  tool: string;
  args: string[];
  // `manifest`: the app's own list of packages beside the lockfile, for a report that doesn't say which are its own.
  read: (report: unknown, manifest: string) => Vulnerable[] | null;
  manifests?: string[];
  // How its output is read, when it isn't one JSON document.
  parse?: (out: string) => unknown;
}
