import type { ViewEntry } from "../view";
import { hours } from "./hours";
import { list } from "./list";
import { phone } from "./phone";
import { weeks } from "./weeks";
import { year } from "./year";

/** One entry for each picture of the calendar, each in a file of its own. */
export const views: readonly ViewEntry[] = [weeks, hours, year, list, phone];
