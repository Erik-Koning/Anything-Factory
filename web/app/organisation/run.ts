// What an organisation's server actions share: who's asking is checked before anything is read or written, the work is
// done, both outcomes are recorded, and the page is read again where it is.
import "server-only";
import { refresh, revalidatePath } from "next/cache";
import { ORGANISATION_ID } from "../../../lib/tasks/organisation.ts";
import type { ActionResult } from "../../components/action-result.ts";
import type { Ability } from "../../server/access.ts";
import type { AuditAction } from "../../server/audit.ts";
import { Refused } from "../../server/factory.ts";
import { organisation, type Organisation } from "../../server/organisations.ts";
import { checkCode } from "../../server/step-up.ts";
import { allowedIn, authHeaders, getViewer, NotAllowed, type Person, record } from "../../server/viewer.ts";

export const text = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
};
export const all = (form: FormData, key: string): string[] => form.getAll(key).filter((v): v is string => typeof v === "string");

function reasonOf(error: unknown): string {
  if (error instanceof NotAllowed || error instanceof Refused) return error.message;
  console.error(error);
  return "Something went wrong; try again.";
}

export interface Done {
  ok: string;
  target?: string;
  team?: string;
  detail?: string;
  // What the audit trail says of it, where that isn't the detail (server/audit.ts).
  trail?: string;
}
// Each change: who's asking checked first, the work done, both outcomes recorded, and the page read again where it is.
export async function run(
  action: AuditAction,
  form: FormData,
  who: () => Promise<Person>,
  work: (viewer: Person) => Promise<Done>
): Promise<ActionResult> {
  const org = text(form, "org");
  const base = { action, organisation: ORGANISATION_ID.test(org) ? org : null };
  let result: ActionResult;
  let viewer: Person | null = null;
  try {
    viewer = await who();
    const done = await work(viewer);
    result = { ok: done.ok };
    const detail = done.detail ?? null;
    await record(viewer, { ...base, outcome: "ok", target: done.target ?? null, team: done.team ?? null, detail, trail: done.trail ?? detail });
  } catch (error) {
    result = { error: reasonOf(error) };
    await record(viewer ?? (await getViewer()), { ...base, outcome: "refused", detail: result.error });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}
// The same for what's done in one organisation, which `ability` allows there.
export const within = (
  action: AuditAction,
  form: FormData,
  ability: Ability,
  work: (viewer: Person, o: Organisation) => Promise<Done>
): Promise<ActionResult> => {
  const org = text(form, "org");
  return run(
    action,
    form,
    () => allowedIn(ability, org),
    async (viewer) => {
      const o = ORGANISATION_ID.test(org) ? await organisation(org) : null;
      if (!o) throw new Refused("No such organisation.");
      return work(viewer, o);
    }
  );
};

// What changes who may do what takes a code from the person's authenticator, on top of their session's.
export async function codeOf(viewer: Person, form: FormData): Promise<void> {
  const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
  if (wrong) throw new Refused(wrong);
}
