import type { ReactNode } from "react";
import { Tabs } from "../../../components/tabs.tsx";
import { organisationFor, sectionsOf } from "./organisation.ts";

export default async function OrganisationLayout({ children, params }: { children: ReactNode; params: Promise<{ org: string }> }) {
  const { viewer, organisation } = await organisationFor((await params).org);
  return (
    <>
      <div className="head team-head">
        <h1>{organisation.name}</h1>
      </div>
      <Tabs label="Organisation" links={sectionsOf(viewer, organisation.id)} />
      {children}
    </>
  );
}
