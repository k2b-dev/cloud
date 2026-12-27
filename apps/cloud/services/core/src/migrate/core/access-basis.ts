import { sql } from "@k2b/cloud";
import { ACCESS_BASIS_ROWS_SETTING } from "@k2b/cloud/services/access-basis";
import { addColumns, createIndexes, replaceTrigger, withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * A grant to an account of a person with rights of its own names the grant through which that person manages the object:
 * its basis. It goes with the basis. Whether it counts is decided at every check, by `auth.access_basis_counts()`, because
 * a person can lose the level or a group without any change to this row.
 *
 * `auth.access` does not know objects. So the writer names the rows of the object for one statement, and a row without
 * that is refused: a grant written by hand cannot borrow the right of the person at another object.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  await addColumns(db, "auth.access", { basis_id: "UUID REFERENCES auth.access(id) ON DELETE CASCADE" });
  await createIndexes(db, "auth.access", [{ name: "idx_access_basis", definition: "(basis_id) WHERE basis_id IS NOT NULL" }]);
  await withTableLock(db, ["auth.access", "auth.service_accounts"], async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('auth.access.basis', 0))`;
    await tx
      .unsafe(`-- The person who owns the account manages the object through this grant today: it is still 'admin', and it
      -- is theirs, one of a group they are in, also a nested one, or one for all signed-in people. A lower level never
      -- counts, not even when it is as high as the grant that rests on it: an app can have shares of a part that
      -- auth.access does not show.
      -- STRICT and the low cost, because a check over many readers asks it for few of its rows: a reader who is a person
      -- has no account, and most grants have no basis.
      CREATE OR REPLACE FUNCTION auth.access_basis_counts(basis uuid, account uuid) RETURNS boolean AS $$
      DECLARE held record; person uuid;
      BEGIN
        SELECT user_id, group_id, authenticated_only INTO held FROM auth.access WHERE id = basis AND permission = 'admin';
        IF NOT FOUND THEN RETURN false; END IF;
        SELECT owned_by_user_id INTO person FROM auth.service_accounts WHERE id = account AND account_access = 'own';
        IF person IS NULL THEN RETURN false; END IF;
        IF held.authenticated_only OR held.user_id = person THEN RETURN true; END IF;
        IF held.group_id IS NULL THEN RETURN false; END IF;
        RETURN EXISTS (
          WITH RECURSIVE person_groups AS (
            SELECT ug.group_id, g.provider FROM auth.user_groups_v2 ug JOIN auth.groups g ON g.id = ug.group_id
            WHERE ug.user_id = person
            UNION
            SELECT gg.parent_group_id, parent.provider FROM auth.group_groups_v2 gg
            JOIN auth.groups parent ON parent.id = gg.parent_group_id
            JOIN person_groups child ON child.group_id = gg.child_group_id AND child.provider = parent.provider
          ) SELECT 1 FROM person_groups WHERE group_id = held.group_id
        );
      END $$ LANGUAGE plpgsql STABLE STRICT COST 1;
      CREATE OR REPLACE FUNCTION auth.check_access_basis() RETURNS trigger AS $$
      DECLARE person uuid; named text;
      BEGIN
        IF NEW.service_account_id IS NOT NULL THEN
          SELECT owned_by_user_id INTO person FROM auth.service_accounts
            WHERE id = NEW.service_account_id AND account_access = 'own' FOR SHARE;
        END IF;
        IF person IS NULL THEN
          IF NEW.basis_id IS NOT NULL THEN
            RAISE EXCEPTION 'Only a grant to an account of a person with rights of its own has a basis' USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.permission = 'admin' THEN
          RAISE EXCEPTION 'An account of a person with rights of its own cannot receive admin access' USING ERRCODE = '23514';
        END IF;
        IF NEW.basis_id IS NULL THEN
          RAISE EXCEPTION 'A grant to an account of a person with rights of its own needs a basis' USING ERRCODE = '23514';
        END IF;
        IF TG_OP = 'UPDATE' AND NEW.basis_id IS NOT DISTINCT FROM OLD.basis_id
          AND NEW.service_account_id IS NOT DISTINCT FROM OLD.service_account_id THEN
          RETURN NEW;
        END IF;
        -- Named for one grant only.
        named := COALESCE(current_setting('${ACCESS_BASIS_ROWS_SETTING}', true), '');
        PERFORM set_config('${ACCESS_BASIS_ROWS_SETTING}', '', true);
        IF named = '' OR NOT (NEW.basis_id = ANY(named::uuid[])) THEN
          RAISE EXCEPTION 'The basis is not named as a grant of the same object' USING ERRCODE = '23514';
        END IF;
        IF NOT auth.access_basis_counts(NEW.basis_id, NEW.service_account_id) THEN
          RAISE EXCEPTION 'The person does not manage the object through this basis' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      CREATE OR REPLACE FUNCTION auth.check_access_basis_transition() RETURNS trigger AS $$
      BEGIN
        IF ((OLD.owned_by_user_id IS NOT NULL AND OLD.account_access = 'own')
            OR (NEW.owned_by_user_id IS NOT NULL AND NEW.account_access = 'own'))
          AND EXISTS (SELECT 1 FROM auth.access WHERE service_account_id = NEW.id) THEN
          RAISE EXCEPTION 'An account with grants keeps its owner and whose rights it uses' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`)
      .simple();
    await replaceTrigger(
      tx,
      "auth.access",
      "access_basis",
      "CREATE TRIGGER access_basis BEFORE INSERT OR UPDATE OF service_account_id, permission, basis_id ON auth.access FOR EACH ROW EXECUTE FUNCTION auth.check_access_basis()",
    );
    // Runs after the update, because another trigger of the table may fill the facts before it.
    await replaceTrigger(
      tx,
      "auth.service_accounts",
      "access_basis_transition",
      "CREATE TRIGGER access_basis_transition AFTER UPDATE ON auth.service_accounts FOR EACH ROW WHEN (((old.owned_by_user_id IS DISTINCT FROM new.owned_by_user_id) OR (old.account_access IS DISTINCT FROM new.account_access))) EXECUTE FUNCTION auth.check_access_basis_transition()",
    );
  });
};
