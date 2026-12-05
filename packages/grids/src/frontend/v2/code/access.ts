import type { BaseLevel } from "../bases/api";

/**
 * The Queries a Code calls at a v2 base. A refused one needs Read on the base; every other operation there is an
 * Action and needs Edit. `capabilities-code.test.ts` keeps this list equal to the manifest.
 */
export const BASE_READS: readonly string[] = [
  "grids.v2.base.read",
  "grids.v2.records.list",
  "grids.v2.record.read",
  "grids.v2.record.next-number",
];

/** The level "Give access" proposes for the Code account after `operation` was refused at a base. */
export const baseLevelFor = (operation: string): BaseLevel => (BASE_READS.includes(operation) ? "read" : "write");
