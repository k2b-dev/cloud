import type { SQLQuery } from "bun";
import { sql } from "../runtime/clients";

/**
 * A grant to an account of a person with rights of its own rests on another grant of the same object: the one through
 * which the person manages it. `auth.access.basis_id` names it. Core's migration `access-basis.ts` holds the one
 * definition of when it counts, the database function `auth.access_basis_counts()`.
 */

/**
 * Transaction-local setting that names the grants of one object for the next grant with a basis. The database refuses a
 * basis that is not named here, because `auth.access` itself does not know to which object a grant belongs.
 */
export const ACCESS_BASIS_ROWS_SETTING = "cloud.access_basis_rows";

/**
 * Whether a grant counts as far as its basis goes: it needs none, or its basis fits the person who owns the account today.
 * A function, because PostgreSQL would otherwise plan and compile the whole question for every caller, also for the many
 * that have no grant with a basis.
 */
export const basisCountsSql = (grant: { basisId: SQLQuery; serviceAccountId: SQLQuery }): SQLQuery =>
  sql`(${grant.basisId} IS NULL OR auth.access_basis_counts(${grant.basisId}, ${grant.serviceAccountId}))`;
