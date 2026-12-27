import type { SQLQuery } from "bun";
import { sql } from "../runtime/clients";
import { recursiveGroupIdsSubquery } from "./accounts/group-sql";

/**
 * A grant to an account of a person with rights of its own rests on another grant of the same object: the one through
 * which the person manages it. `auth.access.basis_id` names it. This file holds the one definition of when it counts.
 */

/**
 * Transaction-local setting that names the grants of one object for the next grant with a basis. The database refuses a
 * basis that is not named here, because `auth.access` itself does not know to which object a grant belongs.
 */
export const ACCESS_BASIS_ROWS_SETTING = "cloud.access_basis_rows";

/** The person who owns the account and gave it rights of its own, as one value. Null for every other account. */
export const ownAccountPersonSql = (serviceAccountId: SQLQuery): SQLQuery => sql`(
    SELECT basis_account.owned_by_user_id FROM auth.service_accounts basis_account
    WHERE basis_account.id = ${serviceAccountId} AND basis_account.account_access = 'own'
  )`;

/**
 * The person manages the object through the row `basis` of `auth.access` today: it is still `admin`, and it is theirs, one
 * of a group they are in, also a nested one, or one for all signed-in people. A lower level never counts, not even when
 * it is as high as the grant that rests on it: an app can have shares of a part that `auth.access` does not show.
 */
export const basisFitsSql = (person: SQLQuery): SQLQuery => sql`(
    basis.permission = 'admin'::auth.permission_level AND (
      basis.user_id = ${person} OR basis.authenticated_only OR basis.group_id IN (${recursiveGroupIdsSubquery(person)})
    )
  )`;

/** Whether a grant counts as far as its basis goes: it needs none, or its basis fits the person who owns the account today. */
export const basisCountsSql = (grant: { basisId: SQLQuery; serviceAccountId: SQLQuery }): SQLQuery => sql`(
    ${grant.basisId} IS NULL OR EXISTS (
      SELECT 1 FROM auth.access basis
      WHERE basis.id = ${grant.basisId} AND ${basisFitsSql(ownAccountPersonSql(grant.serviceAccountId))}
    )
  )`;
