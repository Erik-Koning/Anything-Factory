// What each of a map's modes does (lib/tasks/map.ts MAP_MODES), in words.
import type { MapMode } from "../../lib/tasks/map.ts";

export const MODE_NAMES: Record<MapMode, string> = { off: "Off", shadow: "Shadow", half: "Half", on: "On" };
export const MODE_MEANS: Record<MapMode, string> = {
  off: "The planner does every hand-off itself, whatever the map gives to code.",
  shadow: "The planner still does every hand-off, and code writes down what it would have done.",
  half: "Code does the hand-offs it's given on odd-numbered tasks, and the planner the rest.",
  on: "Code does the hand-offs it's given, and the planner the rest.",
};
