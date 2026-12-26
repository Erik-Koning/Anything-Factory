// Why a team's ready work has started nobody for a while, and what to do (lib/stuck.ts): in its status and above its board,
// for those who run the team. Nothing when nothing holds it (server/views.ts stuckShown).
import type { StuckView } from "../../lib/tasks/stuck.ts";
import { span } from "../server/machine-health.ts";

export const StuckNote = ({ stuck }: { stuck: StuckView | null }) =>
  stuck ? (
    <p className={`notice stuck small${stuck.ordinary ? " ordinary" : ""}`}>
      <b title={new Date(stuck.since).toUTCString()}>Work is ready, and nothing has started for {span(Date.now() - Date.parse(stuck.since))}.</b>{" "}
      {stuck.why} {stuck.advice}
    </p>
  ) : null;
