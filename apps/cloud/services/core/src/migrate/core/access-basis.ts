import { sql } from "@k2b/cloud";
import {
  ACCESS_BASIS_INHERITED_ROWS_SETTING,
  ACCESS_BASIS_REFUSED_CONSTRAINT,
  ACCESS_BASIS_ROWS_SETTING,
} from "@k2b/cloud/services/access-basis";
import { addColumns, createIndexes, replaceTrigger, withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * A grant to an account of a person with rights of its own names the grant through which that person manages the object:
 * its basis. It goes with the basis. Whether it counts is decided at every check, by `auth.access_basis_counts()`, because
 * a person can lose the level or a group without any change to this row.
 *
 * `auth.access` does not know objects. So the writer names the rows of the object for one statement, and a row without
 * that is refused: a grant written by hand cannot borrow the right of the person at another object. A basis from above,
 * such as that of a folder, stops applying when the object moves. `basis_inherited` keeps that apart, so that a reader who
 * does not know where the object is now does not count it.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  await addColumns(db, "auth.access", {
    basis_id: "UUID REFERENCES auth.access(id) ON DELETE CASCADE",
    basis_inherited: "BOOLEAN NOT NULL DEFAULT false",
  });
  await createIndexes(db, "auth.access", [{ name: "idx_access_basis", definition: "(basis_id) WHERE basis_id IS NOT NULL" }]);
  await withTableLock(db, ["auth.access", "auth.service_accounts"], async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('auth.access.basis', 0))`;
    await tx
      .unsafe(`-- The person who owns the account manages the object through this grant today: it is still 'admin', and it
      -- is theirs, one of a group they are in, also a nested one, or one for all signed-in people. A lower level never
      -- counts, not even when it is as high as the grant that rests on it: an app can have shares of a part that
      -- auth.access does not show. Nothing counts either while the person is locked or expired, also for work that was
      -- stored before and asks only for the grant. Whether their kind of account is disabled is a setting that only the
      -- platform can read.
      -- STRICT and the low cost, because a check over many readers asks it for few of its rows: a reader who is a person
      -- has no account, and most grants have no basis.
      CREATE OR REPLACE FUNCTION auth.access_basis_counts(basis uuid, account uuid) RETURNS boolean AS $$
      DECLARE held record; person uuid;
      BEGIN
        SELECT user_id, group_id, authenticated_only INTO held FROM auth.access WHERE id = basis AND permission = 'admin';
        IF NOT FOUND THEN RETURN false; END IF;
        SELECT owner.id INTO person FROM auth.service_accounts sa JOIN auth.users owner ON owner.id = sa.owned_by_user_id
          WHERE sa.id = account AND sa.account_access = 'own' AND owner.status = 'active'
            AND (owner.account_expires IS NULL OR owner.account_expires > statement_timestamp());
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
      -- Runs before the write, because it also fills basis_inherited. An account that comes later in the same statement is not
      -- there yet, so own_account_grant_with_basis in own-account-rules.ts asks again for a grant without a basis.
      CREATE OR REPLACE FUNCTION auth.check_access_basis() RETURNS trigger AS $$
      DECLARE person uuid; own_rows uuid[]; inherited_rows uuid[];
      BEGIN
        IF NEW.service_account_id IS NOT NULL THEN
          SELECT owned_by_user_id INTO person FROM auth.service_accounts
            WHERE id = NEW.service_account_id AND account_access = 'own' FOR SHARE;
        END IF;
        IF person IS NULL THEN
          IF NEW.basis_id IS NOT NULL THEN
            RAISE EXCEPTION 'Only a grant to an account of a person with rights of its own has a basis' USING ERRCODE = '23514';
          END IF;
          NEW.basis_inherited := false;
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
          NEW.basis_inherited := OLD.basis_inherited;
          RETURN NEW;
        END IF;
        -- Named for one grant only.
        own_rows := NULLIF(current_setting('${ACCESS_BASIS_ROWS_SETTING}', true), '')::uuid[];
        inherited_rows := NULLIF(current_setting('${ACCESS_BASIS_INHERITED_ROWS_SETTING}', true), '')::uuid[];
        PERFORM set_config('${ACCESS_BASIS_ROWS_SETTING}', '', true), set_config('${ACCESS_BASIS_INHERITED_ROWS_SETTING}', '', true);
        IF NEW.basis_id = ANY(own_rows) THEN
          NEW.basis_inherited := false;
        ELSIF NEW.basis_id = ANY(inherited_rows) THEN
          NEW.basis_inherited := true;
        ELSE
          RAISE EXCEPTION 'The basis is not named as a grant of the same object' USING ERRCODE = '23514';
        END IF;
        IF NOT auth.access_basis_counts(NEW.basis_id, NEW.service_account_id) THEN
          RAISE EXCEPTION 'The person does not manage the object through this basis'
            USING ERRCODE = '23514', CONSTRAINT = '${ACCESS_BASIS_REFUSED_CONSTRAINT}';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      CREATE OR REPLACE FUNCTION auth.check_access_basis_transition() RETURNS trigger AS $$
      BEGIN
        IF NOT ((OLD.owned_by_user_id IS NOT NULL AND OLD.account_access = 'own')
          OR (NEW.owned_by_user_id IS NOT NULL AND NEW.account_access = 'own')) THEN
          RETURN NEW;
        END IF;
        -- An older view of the data does not show a grant that came after it.
        IF current_setting('transaction_isolation') <> 'read committed' THEN
          RAISE EXCEPTION 'Giving an account of a person rights of its own, or taking them away, needs a READ COMMITTED transaction'
            USING ERRCODE = '25000';
        END IF;
        IF EXISTS (SELECT 1 FROM auth.access WHERE service_account_id = NEW.id) THEN
          RAISE EXCEPTION 'An account with grants keeps its owner and whose rights it uses' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`)
      .simple();
    await replaceTrigger(
      tx,
      "auth.access",
      "access_basis",
      "CREATE TRIGGER access_basis BEFORE INSERT OR UPDATE OF service_account_id, permission, basis_id, basis_inherited ON auth.access FOR EACH ROW EXECUTE FUNCTION auth.check_access_basis()",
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
