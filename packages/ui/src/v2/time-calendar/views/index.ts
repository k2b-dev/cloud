import type { ViewEntry } from "../view";
import { list } from "./list";
import { phone } from "./phone";
import { weeks } from "./weeks";
import { year } from "./year";

/** One entry for each picture that can be drawn, each in a file of its own. The slider offers no step without one. */
export const views: readonly ViewEntry[] = [weeks, phone, year, list];
