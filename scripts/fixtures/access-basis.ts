import { sql } from "../../packages/cloud/src/runtime/clients";

/**
 * For a test that builds its own small `auth` schema instead of running Core's migrations: no account in it belongs to a
 * person and has rights of its own, so no grant has a basis. The shared access condition still names the function.
 */
export const createEmptyAccessBasis = () =>
  sql`CREATE OR REPLACE FUNCTION auth.access_basis_counts(basis uuid, account uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false'`.simple();
