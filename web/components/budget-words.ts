// What a budget in percent of a subscription's week means, in the same words on Start a project and on a team's Settings.
// `week` is what one week of the subscription comes to in API-equivalent dollars, once the Mac has measured it: before
// that there's nothing to hold a percent budget to (lib/budget.ts), so it stops nothing.
import { dollars } from "../server/views.ts";

export const percentWords = (week: number | null): string =>
  `60 is three fifths of one subscription's weekly limit, 150 one and a half subscriptions' (${
    week ? `one is about ${dollars(week)} API-equivalent now` : "it stops nothing until the team's Mac has measured a week, which takes some use"
  })`;
