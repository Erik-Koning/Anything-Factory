// A linked machine's report (lib/fleet.ts), with its token: kept as the machine's latest, for the Machines page. The
// report is rebuilt from the fields it may have, and refused whole when one is wrong or it's too big. When the token is
// due for replacing, the answer carries the new one; it always carries the key the operator's asks are signed with.
import { parseReport, REPORT_LIMITS } from "../../../../../lib/fleet.ts";
import { answer, bearerMachine, fromCdn, ipOf, oauthError, readBody, unknownMachine } from "../../../../server/machine-api.ts";
import { controlPublicKey } from "../../../../server/control-key.ts";
import { recordReport, REPORT_GAP_SECONDS } from "../../../../server/machines.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  if (!fromCdn(request)) return new Response("Not here.", { status: 403 });
  const bearing = await bearerMachine(request);
  if (!bearing) return unknownMachine();
  const body = await readBody(request, REPORT_LIMITS.bytes);
  if (body === "too big") return oauthError("invalid_request", `A report is at most ${REPORT_LIMITS.bytes / 1024} KB.`, 413);
  const report = parseReport(body);
  if (!report) return oauthError("invalid_request", "That isn't a machine's report.");
  const kept = await recordReport(bearing, report, ipOf(request));
  if (!kept) return oauthError("slow_down", `Report at most every ${REPORT_GAP_SECONDS} seconds.`, 429, { "Retry-After": String(REPORT_GAP_SECONDS) });
  // With the key the operator's asks are signed with, which the Mac keeps the first time (lib/app.ts).
  return answer({ ...(kept.token ? { access_token: kept.token } : {}), control_key: controlPublicKey(), signs: "all" });
}
