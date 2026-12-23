// How well a panel finds what's wrong: a version of a product, the defects known (later) to have been in it, and what a
// panel found without being told. The matching is somebody's judgement, written in the file beside each finding, so it
// can be read and disagreed with; this counts. Defects that weren't there yet at that version are left out by name.
export interface Defect {
  id: string;
  what: string;
  severity?: "blocker" | "major" | "minor";
  // How it's known to have been in this version (a file and line at that commit), or false: it came later.
  there: string | false;
}
export interface Finding {
  id: string;
  seat: string;
  what: string;
  // The known defects it is, by id.
  matches?: string[];
  // For one that matches nothing: whether it's a real defect nobody had listed. Left out, nobody has judged it.
  real?: boolean;
}
export interface Benchmark {
  version: string;
  scope: string;
  defects: Defect[];
  findings: Finding[];
}
export interface Score {
  there: number;
  later: number;
  found: string[];
  missed: string[];
  share: number | null;
  serious: { there: number; found: number };
  bySeat: Record<string, { findings: number; known: string[]; new: number; wrong: number }>;
  fresh: number;
  wrong: number;
  unjudged: number;
}

export function benchmarkProblems(b: Benchmark): string[] {
  const problems: string[] = [];
  const twice = (what: string, ids: string[]): void => {
    for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) problems.push(`${what} ${id} is there twice`);
  };
  if (!Array.isArray(b.defects) || !Array.isArray(b.findings)) return ["it needs a list of defects and a list of findings"];
  twice(
    "defect",
    b.defects.map((d) => d.id)
  );
  twice(
    "finding",
    b.findings.map((f) => f.id)
  );
  for (const d of b.defects)
    if (d.there !== false && !d.there?.trim()) problems.push(`defect ${d.id}: "there" says how it's known to have been in this version, or false`);
  const known = new Map(b.defects.map((d) => [d.id, d]));
  for (const f of b.findings)
    for (const id of f.matches ?? []) {
      if (!known.has(id)) problems.push(`finding ${f.id} matches ${id}, which isn't a defect listed`);
      else if (known.get(id)?.there === false) problems.push(`finding ${f.id} matches ${id}, which wasn't in this version`);
    }
  return problems;
}

export function scoreOf(b: Benchmark): Score {
  const there = b.defects.filter((d) => d.there !== false);
  const hit = new Set(b.findings.flatMap((f) => f.matches ?? []));
  const found = there.filter((d) => hit.has(d.id));
  const serious = there.filter((d) => d.severity === "blocker" || d.severity === "major");
  const bySeat: Score["bySeat"] = {};
  for (const f of b.findings) {
    const seat = (bySeat[f.seat] ??= { findings: 0, known: [], new: 0, wrong: 0 });
    seat.findings++;
    seat.known = [...new Set([...seat.known, ...(f.matches ?? [])])];
    if (!f.matches?.length && f.real === true) seat.new++;
    if (!f.matches?.length && f.real === false) seat.wrong++;
  }
  const loose = b.findings.filter((f) => !f.matches?.length);
  return {
    there: there.length,
    later: b.defects.length - there.length,
    found: found.map((d) => d.id),
    missed: there.filter((d) => !hit.has(d.id)).map((d) => d.id),
    share: there.length ? found.length / there.length : null,
    serious: { there: serious.length, found: serious.filter((d) => hit.has(d.id)).length },
    bySeat,
    fresh: loose.filter((f) => f.real === true).length,
    wrong: loose.filter((f) => f.real === false).length,
    unjudged: loose.filter((f) => f.real === undefined).length,
  };
}

export function scoreText(b: Benchmark, s = scoreOf(b)): string {
  const what = new Map(b.defects.map((d) => [d.id, d.what]));
  return [
    `${b.scope}, at ${b.version}`,
    `Known defects in this version: ${s.there}${s.later ? ` (${s.later} more listed came later, and aren't counted)` : ""}`,
    `Found: ${s.found.length}${s.share === null ? "" : ` (${Math.round(s.share * 100)}%)`}${s.serious.there ? `; of the blockers and majors, ${s.serious.found} of ${s.serious.there}` : ""}`,
    `Findings: ${b.findings.length}: ${b.findings.length - s.fresh - s.wrong - s.unjudged} known, ${s.fresh} real and not listed, ${s.wrong} not real${s.unjudged ? `, ${s.unjudged} not judged` : ""}`,
    ...Object.entries(s.bySeat).map(([seat, n]) => `  ${seat}: ${n.findings} findings, ${n.known.length} known, ${n.new} new, ${n.wrong} not real`),
    ...(s.missed.length ? [`Missed:`, ...s.missed.map((id) => `  ${id} ${what.get(id) ?? ""}`)] : []),
  ].join("\n");
}
