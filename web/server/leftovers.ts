// What's kept under an organisation's short name apart from the organisation itself: its own sign-in and directory, and its
// audit trail. Deleting an organisation takes all of it (records.ts), and a new one of the same name starts with none of
// it (organisations.ts), whatever stopped the deletion before it half way.
import type { Collection, Filter } from "mongodb";
import { organisationChain } from "../../lib/tasks/trail.ts";
import { authDb, graphDb } from "./db.ts";
import { forgetParts } from "./trail.ts";

type Row = Record<string, unknown> & { _id: string };
export const providerOf = (id: string): string => `org-${id}`;

// Drops it, and resolves to what couldn't be, in words.
export async function dropWhatWasUnder(id: string): Promise<string[]> {
  const provider = providerOf(id);
  const of: [string, () => Collection<Row>, Filter<Row>][] = [
    ...(
      [
        ["sign_on", { _id: id }],
        ["sign_on_people", { organisation: id }],
        ["ssoProvider", { providerId: provider }],
        ["account", { providerId: provider }],
        ["scimGroupMember", { connectionId: provider }],
        ["scimProjectionGrant", { connectionId: provider }],
        ["scimGroup", { connectionId: provider }],
        ["scimUser", { connectionId: provider }],
        ["scimIdentityTombstone", { connectionId: provider }],
        ["scimConnectionBinding", { connectionId: provider }],
      ] as [string, Filter<Row>][]
    ).map(([name, filter]): [string, () => Collection<Row>, Filter<Row>] => [`its own sign-in (${name})`, () => authDb().collection<Row>(name), filter]),
    ["its audit trail", () => graphDb().collection<Row>("trail"), { chain: organisationChain(id) }],
    ["its audit trail's end", () => graphDb().collection<Row>("trail_heads"), { _id: organisationChain(id) }],
    ["what the site had seen of its trail", () => authDb().collection<Row>("trail_seen"), { _id: organisationChain(id) }],
    ["its trail's last day", () => authDb().collection<Row>("trail_let_go"), { _id: id }],
  ];
  const work: [string, () => Promise<unknown>][] = [
    ...of.map(([what, collection, filter]): [string, () => Promise<unknown>] => [what, () => collection().deleteMany(filter)]),
    ["its part of the trails of teams that left it", () => forgetParts(id)],
  ];
  const left: string[] = [];
  for (const [what, drop] of work)
    try {
      await drop();
    } catch (error) {
      console.error(`what was under organisation ${id}: ${what}:`, (error as Error).message);
      left.push(what);
    }
  return left;
}
