// The steps a team's stored data has moved through, one per form after the first (lib/data.ts says what one must do).
// package.json's a6g.data is the last one's `to`. There has been no need of one yet.
import type { DataStep } from "./data.ts";

export const STEPS: readonly DataStep[] = [];
