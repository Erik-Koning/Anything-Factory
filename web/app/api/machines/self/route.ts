// A linked machine unlinks itself (a6g disconnect app, or linked for someone else), with its token: the token stops
// working, the machine leaves its person's Machines page, and what it was asked and hadn't done yet is withdrawn.
import { audit } from "../../../../server/audit.ts";
import { answer, bearerMachine, fromCdn, ipOf, unknownMachine } from "../../../../server/machine-api.ts";
import { unlinkMachine } from "../../../../server/machines.ts";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request): Promise<Response> {
  if (!fromCdn(request)) return new Response("Not here.", { status: 403 });
  const known = (await bearerMachine(request))?.machine;
  const machine = known ? await unlinkMachine(known.id, known.userId) : null;
  if (!machine) return unknownMachine();
  await audit({
    action: "machine.unlinked",
    outcome: "ok",
    userId: machine.userId,
    email: null,
    ip: ipOf(request),
    userAgent: request.headers.get("user-agent"),
    target: machine.name,
    detail: `by the machine (a6g disconnect app)${machine.withdrawn.length ? `; withdrew ${machine.withdrawn.length} it hadn't done` : ""}`,
  });
  return answer(null, 204);
}
