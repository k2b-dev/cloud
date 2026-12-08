import type { CodeProjectAccessRequest } from "@k2b/cloud/ssr/code-project";
import type { BaseLevel } from "../bases/api";

/**
 * The level "Give access" proposes for the Code account after an operation was refused at a base: Read for a Query,
 * Edit for an Action, by the kind Grids declared. Edit also when Core could not name the operation.
 */
export const baseLevelFor = (kind: CodeProjectAccessRequest["kind"]): BaseLevel => (kind === "query" ? "read" : "write");
