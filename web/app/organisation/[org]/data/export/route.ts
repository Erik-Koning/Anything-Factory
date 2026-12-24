// What's kept of an organisation, a document a line, or of one of its people (?person=<id>), as a file for its admin.
import { PERSON_ID } from "../../../../../../lib/tasks/organisation.ts";
import { accountsOf } from "../../../../../server/accounts.ts";
import { lineStream } from "../../../../../server/line-stream.ts";
import { organisationsNow, peopleOf } from "../../../../../server/organisations.ts";
import { answersFor, organisationRecords, personRecords } from "../../../../../server/records.ts";
import { record } from "../../../../../server/viewer.ts";
import { organisationFor } from "../../organisation.ts";

export const dynamic = "force-dynamic";

const headers = (name: string, type: string): Record<string, string> => ({
  "content-type": `${type}; charset=utf-8`,
  "content-disposition": `attachment; filename="${name}"`,
  "cache-control": "private, no-store",
});

export async function GET(request: Request, { params }: { params: Promise<{ org: string }> }): Promise<Response> {
  const { viewer, organisation: o } = await organisationFor((await params).org, "organisation:manage");
  const id = new URL(request.url).searchParams.get("person");
  const asked = { action: "data.exported", outcome: "ok", organisation: o.id } as const;
  if (id === null) {
    await record(viewer, { ...asked, target: o.id });
    return new Response(lineStream(organisationRecords(o, await accountsOf(peopleOf(o)))), { headers: headers(`${o.id}.jsonl`, "application/x-ndjson") });
  }
  const person = PERSON_ID.test(id) && peopleOf(o).includes(id) ? (await accountsOf([id])).get(id) : undefined;
  if (!person) return new Response("No such person here.", { status: 404 });
  const whole = await answersFor(viewer, person, o, await organisationsNow());
  await record(viewer, { ...asked, target: person.email });
  return new Response(JSON.stringify(await personRecords(person, o, whole), null, 2), { headers: headers(`person-${id}.json`, "application/json") });
}
