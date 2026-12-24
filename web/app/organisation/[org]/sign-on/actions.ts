"use server";
// How an organisation's people sign in (server/sign-on.ts): its domains, its identity provider, whether everyone must
// use it, and its directory. Whoever controls that can come in as any of them, so only an admin of the organisation
// changes it, with a code each time, and every admin is told by email what changed and by whom.
import type { ActionResult } from "../../../../components/action-result.ts";
import { isAdminOf, mayGive } from "../../../../server/access.ts";
import type { AuditAction } from "../../../../server/audit.ts";
import { auth } from "../../../../server/auth.ts";
import { Refused } from "../../../../server/factory.ts";
import type { Organisation } from "../../../../server/organisations.ts";
import { tellSignOnChanged } from "../../../../server/places.ts";
import { addDomain, changeSignOn, newDirectoryKey, proveDomain, provenDomains, signOnOf } from "../../../../server/sign-on.ts";
import { type Asked, removeProvider, setProvider, syncProvider } from "../../../../server/sign-on-provider.ts";
import { authHeaders, type Person } from "../../../../server/viewer.ts";
import { codeOf, type Done, text, within } from "../../run.ts";

// `check` says what's wrong with what was typed, or resolves to the change; the code is asked for between the two. `says`
// is what the admins read of it, after "changed how its people sign in".
interface Change extends Done {
  says: string;
}
const byAdmin = (action: AuditAction, form: FormData, check: (viewer: Person, o: Organisation) => Promise<() => Promise<Change>>): Promise<ActionResult> =>
  within(action, form, "organisation:manage", async (viewer, o) => {
    if (!isAdminOf(viewer, o)) throw new Refused(`Only an admin of ${o.name} changes how its people sign in.`);
    const change = await check(viewer, o);
    await codeOf(viewer, form);
    const { says, ...done } = await change();
    await tellSignOnChanged(o, viewer, says);
    return done;
  });

export async function domainAction(form: FormData): Promise<ActionResult> {
  return byAdmin("organisation.domain", form, async (_viewer, o) => {
    const move = text(form, "move");
    const domain = text(form, "domain").toLowerCase();
    if (move === "add")
      return async () => {
        const added = await addDomain(o.id, domain);
        const ok = `${added.domain} is here. Add its record to your DNS, then check it.`;
        return { ok, target: added.domain, detail: "added", says: `the domain ${added.domain} was added, and isn't proven yet` };
      };
    if (move === "check")
      return async () => {
        await proveDomain(o.id, domain);
        await syncProvider(o.id);
        return { ok: `${domain} is ${o.name}'s.`, target: domain, detail: "proven", says: `the domain ${domain} is proven, so its sign-in speaks for it` };
      };
    if (move !== "remove") throw new Refused("Choose what to do from the page.");
    return async () => {
      await changeSignOn(o.id, (s) => {
        s.domains = s.domains.filter((d) => d.domain !== domain);
      });
      await syncProvider(o.id);
      return { ok: `${domain} is gone from here.`, target: domain, detail: "removed", says: `the domain ${domain} was removed` };
    };
  });
}

export async function providerAction(form: FormData): Promise<ActionResult> {
  return byAdmin("organisation.sign-on", form, async (_viewer, o) => {
    const move = text(form, "move");
    if (move === "remove")
      return async () => {
        await removeProvider(o.id);
        const ok = `${o.name}'s own sign-in is gone: its people sign in as anyone does.`;
        return { ok, target: o.id, detail: "provider removed", says: "its own sign-in was removed" };
      };
    const asked: Asked | null =
      move === "oidc"
        ? { kind: "oidc", issuer: text(form, "issuer").replace(/\/+$/, ""), clientId: text(form, "clientId"), clientSecret: text(form, "clientSecret") }
        : move === "saml"
          ? { kind: "saml", issuer: text(form, "issuer"), entryPoint: text(form, "entryPoint"), certificate: text(form, "certificate") }
          : null;
    if (!asked) throw new Refused("Choose OpenID Connect or SAML.");
    return async () => {
      await setProvider(o.id, asked, await authHeaders());
      return {
        ok: "Set up. Try it in another browser before you ask everyone to use it.",
        target: o.id,
        detail: `${asked.kind}: ${asked.issuer}`,
        says: `they sign in with ${asked.kind === "saml" ? "SAML" : "OpenID Connect"} through ${asked.issuer} from now on`,
      };
    };
  });
}

// Whether everyone in its domains must use it, and the role they come in with.
export async function requireAction(form: FormData): Promise<ActionResult> {
  return byAdmin("organisation.sign-on", form, async (viewer, o) => {
    const required = text(form, "required") === "yes";
    const joinAs = text(form, "joinAs") || null;
    if (joinAs !== null && !mayGive(viewer, o, joinAs)) throw new Refused("That role allows more than you may do here yourself.");
    const now = await signOnOf(o.id);
    if (required && !now.provider) throw new Refused("Set up its sign-in first.");
    if (required && !provenDomains(now).length) throw new Refused("Prove one of its domains first: it's who has to use it.");
    return async () => {
      await changeSignOn(o.id, (s) => {
        s.required = required;
        s.joinAs = joinAs;
      });
      const everyone = `everyone at ${provenDomains(now).join(", ")}`;
      return {
        ok: required ? `E${everyone.slice(1)} signs in through ${o.name} from now on.` : "Saved.",
        target: o.id,
        detail: `${required ? "required" : "not required"}; ${joinAs ? `joins as ${joinAs}` : "joins by hand"}`,
        says: `${required ? `${everyone} must use its own sign-in` : "nobody has to use its own sign-in"}, and whoever comes in that way ${joinAs ? `joins as ${joinAs}` : "joins nothing by themselves"}`,
      };
    };
  });
}

// Which of the directory's groups are the organisation's; told at once of who's in them.
export async function groupsAction(form: FormData): Promise<ActionResult> {
  return byAdmin("organisation.directory", form, async (_viewer, o) => {
    const named = Object.keys(o.groups).flatMap((id) => {
      const theirs = text(form, `group-${id}`);
      return theirs ? [[id, theirs.slice(0, 200)] as const] : [];
    });
    return async () => {
      await changeSignOn(o.id, (s) => {
        s.groups = Object.fromEntries(named);
      });
      await auth().api.reconcileSCIMProjection({ body: { provisioningDomainId: o.id } });
      const names = named.map(([id]) => o.groups[id]?.name ?? id).join(", ");
      return {
        ok: "Saved: the directory says who's in those from now on.",
        target: o.id,
        detail: named.map(([id, theirs]) => `${id}: ${theirs}`).join("; ") || "none",
        says: names ? `its directory says who's in ${names}` : "its directory fills none of the groups any more",
      };
    };
  });
}

export interface KeyState {
  key: string | null;
  error: string | null;
}
// A key for the directory, shown the once; or the directory turned off.
export async function directoryAction(_before: KeyState, form: FormData): Promise<KeyState> {
  let key: string | null = null;
  const result = await byAdmin("organisation.directory", form, async (_viewer, o) => {
    if (text(form, "move") === "off")
      return async () => {
        await changeSignOn(o.id, (s) => {
          s.directory = null;
        });
        return { ok: "Off.", target: o.id, detail: "off: its key works no more", says: "its directory was turned off" };
      };
    if (!provenDomains(await signOnOf(o.id)).length)
      throw new Refused("Prove one of its domains first: the directory speaks for the people in them alone.");
    return async () => {
      key = await newDirectoryKey(o.id);
      return { ok: "Made.", target: o.id, detail: "a new key", says: "a new key was made for its directory, and any before it stopped working" };
    };
  });
  return { key, error: result.error ?? null };
}
