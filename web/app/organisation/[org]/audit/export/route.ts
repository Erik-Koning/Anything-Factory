// An audit trail as a file, for whoever may read it: JSON lines, whose last line says where it ends, or CSV. It's sent as
// it's read, a thousand entries at a time.
import { param } from "../../../../../components/ui.tsx";
import { lineStream } from "../../../../../server/line-stream.ts";
import { closeOf, csvHead, csvLine, entriesIn, reachOf, type TrailEntry } from "../../../../../server/trail.ts";
import { record } from "../../../../../server/viewer.ts";
import { organisationFor } from "../../organisation.ts";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ org: string }> }): Promise<Response> {
  const { viewer, organisation: o } = await organisationFor((await params).org, "audit:read");
  const asked = new URL(request.url).searchParams;
  const reach = await reachOf(o, param(asked.get("of") ?? undefined));
  if (!reach) return new Response("No such trail.", { status: 404 });
  const { chain } = reach;
  const csv = asked.get("as") === "csv";
  await record(viewer, { action: "trail.exported", outcome: "ok", organisation: o.id, target: chain, detail: csv ? "CSV" : "JSON lines" });
  const lines = async function* (): AsyncGenerator<string> {
    if (csv) yield csvHead;
    let first: TrailEntry | null = null;
    let last: TrailEntry | null = null;
    let count = 0;
    for await (const entry of entriesIn(reach)) {
      first ??= entry;
      last = entry;
      count++;
      yield csv ? csvLine(entry) : JSON.stringify(entry);
    }
    if (!csv) yield JSON.stringify(closeOf(chain, first, last, count));
  };
  return new Response(lineStream(lines()), {
    headers: {
      "content-type": csv ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
      "content-disposition": `attachment; filename="${chain.replace(/[^a-z0-9-]+/gi, "-")}-audit.${csv ? "csv" : "jsonl"}"`,
      "cache-control": "private, no-store",
    },
  });
}
