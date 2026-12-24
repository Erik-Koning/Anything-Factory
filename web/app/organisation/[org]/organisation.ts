// The organisation a page under /organisation/<id> is about, for someone who may do `ability` there; otherwise not
// found, whether it exists or not, so nobody learns of one they've no part in (as team.ts does for a team).
import "server-only";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ORGANISATION_ID } from "../../../../lib/tasks/organisation.ts";
import { type Ability, canIn, type Viewer, visibleOrganisations } from "../../../server/access.ts";
import { type Organisation, organisation } from "../../../server/organisations.ts";
import { type Person, requireViewer } from "../../../server/viewer.ts";

export const organisationFor = cache(async (id: string, ability?: Ability): Promise<{ viewer: Person; organisation: Organisation }> => {
  const viewer = await requireViewer();
  const found = ORGANISATION_ID.test(id) ? await organisation(id) : null;
  if (!found || !visibleOrganisations(viewer, [found]).length || (ability && !canIn(viewer, ability, id))) notFound();
  return { viewer, organisation: found };
});

// An organisation's pages, each for whoever may do what's on it.
const SECTIONS: { path: string; label: string; needs: Ability }[] = [
  { path: "", label: "People and teams", needs: "people:manage" },
  { path: "access", label: "Access", needs: "organisation:manage" },
  { path: "rules", label: "Rules", needs: "organisation:manage" },
  { path: "sign-on", label: "Sign-on", needs: "organisation:manage" },
  { path: "spend", label: "Spend", needs: "organisation:spend" },
  { path: "audit", label: "Audit trail", needs: "audit:read" },
  { path: "data", label: "Data", needs: "organisation:manage" },
];
export function sectionsOf(viewer: Viewer, id: string): { href: string; label: string; exact: boolean }[] {
  const base = `/organisation/${id}`;
  return SECTIONS.filter(({ needs }) => canIn(viewer, needs, id)).map(({ path, label }) => ({
    href: path ? `${base}/${path}` : base,
    label,
    exact: path === "",
  }));
}
