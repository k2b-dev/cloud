import type { SQLQuery } from "bun";
import { sql } from "../runtime/clients";
import { signInAccountOfAppSql } from "./accounts/group-sql";

/**
 * A grant to an account of a person with rights of its own rests on another grant of the same object: the one through
 * which the person manages it. `auth.access.basis_id` names it. Core's migration `access-basis.ts` holds the one
 * definition of when it counts, the database function `auth.access_basis_counts()`.
 */

/**
 * Transaction-local settings that name the grants of one object for the next grant with a basis: those given at the object
 * itself, and those that only apply to it from above. The database refuses a basis that is named in neither, because
 * `auth.access` itself does not know to which object a grant belongs, and stores in `basis_inherited` where it found it.
 */
export const ACCESS_BASIS_ROWS_SETTING = "cloud.access_basis_rows";
export const ACCESS_BASIS_INHERITED_ROWS_SETTING = "cloud.access_basis_inherited_rows";

/** What the database names when the person lost the right to manage while the grant was written. */
export const ACCESS_BASIS_REFUSED_CONSTRAINT = "access_basis_counts";

export type AccessBasisColumns = {
  basisId: SQLQuery;
  basisInherited: SQLQuery;
  /** The grants that apply to the object now, as an array or a subquery of one uuid column. */
  resourceAccessIds?: SQLQuery;
};

/**
 * Whether a grant counts, as far as its account and its basis go. One to the account with which an app itself signs in
 * never does: that account only proves which app is calling.
 *
 * A grant to a person, a group or everybody needs no basis, and neither does one to an account, except to an account of a
 * person with rights of its own. A basis has to apply to the object and to fit the person who owns the account today. Where
 * the grants of the object are known, the basis has to be one of them, because the object can move to a place that the
 * person does not manage. Where they are not, only a basis at the object itself counts: it moves with the object.
 *
 * The last part is a function, because PostgreSQL would otherwise plan and compile the whole question for every caller, also
 * for the many that have no grant with a basis. In a batch a reader who is a person has no account, and leaves at once.
 *
 * Without a basis the account is loaded by its primary key, and never for a person: a subquery for one value is never turned
 * into a scan of all accounts, as `EXISTS` can be. Where the account is one value for the whole statement, PostgreSQL asks
 * for it once. So the question whether an app signs in with the account stands in the same lookup.
 */
export const basisCountsSql = (grant: AccessBasisColumns & { serviceAccountId: SQLQuery }): SQLQuery =>
  sql`(CASE WHEN ${grant.basisId} IS NOT NULL THEN ${grant.serviceAccountId} IS NOT NULL AND ${
    grant.resourceAccessIds ? sql`${grant.basisId} = ANY(${grant.resourceAccessIds})` : sql`NOT ${grant.basisInherited}`
  } AND auth.access_basis_counts(${grant.basisId}, ${grant.serviceAccountId})
    WHEN ${grant.serviceAccountId} IS NULL THEN true
    ELSE COALESCE((SELECT (basis_free.owned_by_user_id IS NULL OR basis_free.account_access <> 'own')
        AND NOT ${signInAccountOfAppSql(sql`basis_free`)}
      FROM auth.service_accounts basis_free WHERE basis_free.id = ${grant.serviceAccountId}), false) END)`;
