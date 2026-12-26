import type { ViewEntry } from "../view";
import { hours } from "./hours";
import { weeks } from "./weeks";

/** One entry for each picture that can be drawn, each in a file of its own. The slider offers no step without one. */
export const views: readonly ViewEntry[] = [hours, weeks];
