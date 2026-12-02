import { sql } from "@k2b/cloud";
import type { SQL } from "bun";

/** Forward-only, transactional installation. Old writers are covered by the same triggers. */
export const migrateCoreGroupClosure = async (db: SQL = sql): Promise<{ lockMs: number }> => {
  let lockStarted = 0;
  await db.begin(async (tx) => {
    await tx`SET LOCAL lock_timeout = '2s'`.simple();
    await tx`SET LOCAL statement_timeout = '10s'`.simple();
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('auth.core_group_closure.migrate', 0))`;
    // Install and backfill atomically: no reader can observe an incomplete closure.
    await tx`LOCK TABLE auth.groups, auth.group_groups_v2 IN SHARE ROW EXCLUSIVE MODE`.simple();
    lockStarted = performance.now();
    await tx`CREATE TABLE IF NOT EXISTS auth.core_group_closure_state (
      singleton boolean PRIMARY KEY CHECK(singleton), revision boolean NOT NULL DEFAULT false,
      initialized boolean NOT NULL DEFAULT false
    )`.simple();
    await tx`INSERT INTO auth.core_group_closure_state(singleton) VALUES(true) ON CONFLICT DO NOTHING`;
    await tx`CREATE TABLE IF NOT EXISTS auth.core_group_closure (
      ancestor_id uuid NOT NULL REFERENCES auth.groups(id) ON DELETE CASCADE,
      descendant_id uuid NOT NULL REFERENCES auth.groups(id) ON DELETE CASCADE,
      PRIMARY KEY(ancestor_id, descendant_id)
    )`.simple();
    await tx`CREATE INDEX IF NOT EXISTS core_group_closure_descendant
      ON auth.core_group_closure(descendant_id, ancestor_id)`.simple();
    await tx`CREATE OR REPLACE FUNCTION auth.rebuild_core_group_closure(roots uuid[] DEFAULT NULL)
      RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE auth.core_group_closure_state SET revision = NOT revision WHERE singleton;
        -- UNION bounds work by reachable pairs, not paths.
        DELETE FROM auth.core_group_closure WHERE roots IS NULL OR ancestor_id = ANY(roots);
        INSERT INTO auth.core_group_closure(ancestor_id, descendant_id)
        WITH RECURSIVE paths(ancestor_id, descendant_id) AS (
          SELECT id, id FROM auth.groups WHERE provider = 'local' AND (roots IS NULL OR id = ANY(roots))
          UNION
          SELECT p.ancestor_id, e.child_group_id FROM paths p
          JOIN auth.group_groups_v2 e ON e.parent_group_id = p.descendant_id
          JOIN auth.groups child ON child.id = e.child_group_id AND child.provider = 'local'
        ) SELECT * FROM paths;
        IF EXISTS(SELECT FROM auth.group_groups_v2 e
          JOIN auth.core_group_closure c ON c.ancestor_id=e.child_group_id AND c.descendant_id=e.parent_group_id) THEN
          RAISE EXCEPTION 'Local group nesting cannot create cycles'
            USING ERRCODE='23514', CONSTRAINT='core_group_closure_acyclic';
        END IF;
      END $$`.simple();
    await tx`CREATE OR REPLACE FUNCTION auth.lock_core_group_closure() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE relevant boolean;
      BEGIN
        IF TG_OP = 'TRUNCATE' THEN relevant := true;
        ELSIF TG_TABLE_NAME = 'groups' THEN
          relevant := (TG_OP <> 'INSERT' AND OLD.provider = 'local') OR (TG_OP <> 'DELETE' AND NEW.provider = 'local');
        ELSE
          -- Keep provider classification stable while choosing whether this edge
          -- participates in Core maintenance. FK KEY SHARE alone allows provider updates.
          PERFORM id FROM auth.groups WHERE id IN (
            CASE WHEN TG_OP <> 'INSERT' THEN OLD.parent_group_id END,
            CASE WHEN TG_OP <> 'INSERT' THEN OLD.child_group_id END,
            CASE WHEN TG_OP <> 'DELETE' THEN NEW.parent_group_id END,
            CASE WHEN TG_OP <> 'DELETE' THEN NEW.child_group_id END) ORDER BY id FOR SHARE;
          SELECT EXISTS(SELECT FROM auth.groups WHERE provider = 'local' AND id IN (
            CASE WHEN TG_OP <> 'INSERT' THEN OLD.parent_group_id END,
            CASE WHEN TG_OP <> 'DELETE' THEN NEW.parent_group_id END)) INTO relevant;
        END IF;
        IF relevant THEN
          -- An UPDATE (not merely an advisory lock) rejects stale REPEATABLE READ
          -- writers with 40001. At READ COMMITTED subsequent trigger queries see
          -- the committed predecessor before checking a cycle or changing paths.
          UPDATE auth.core_group_closure_state SET revision = NOT revision WHERE singleton;
        END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END $$`.simple();
    await tx`CREATE OR REPLACE FUNCTION auth.maintain_core_group_closure() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE roots uuid[];
      BEGIN
        IF TG_OP = 'TRUNCATE' THEN PERFORM auth.rebuild_core_group_closure(); RETURN NULL; END IF;
        IF TG_TABLE_NAME = 'groups' THEN
          IF TG_OP = 'INSERT' AND NEW.provider = 'local' THEN
            INSERT INTO auth.core_group_closure VALUES(NEW.id, NEW.id) ON CONFLICT DO NOTHING;
          ELSIF TG_OP = 'DELETE' AND OLD.provider = 'local' THEN
            PERFORM auth.rebuild_core_group_closure();
          ELSIF TG_OP = 'UPDATE' AND NEW.provider IS DISTINCT FROM OLD.provider THEN
            IF EXISTS(SELECT FROM auth.group_groups_v2 e JOIN auth.groups p ON p.id=e.parent_group_id
              JOIN auth.groups c ON c.id=e.child_group_id
              WHERE (p.id=NEW.id OR c.id=NEW.id) AND p.provider IS DISTINCT FROM c.provider) THEN
              RAISE EXCEPTION 'Group nesting must stay within the same provider tree';
            END IF;
            PERFORM auth.rebuild_core_group_closure();
          END IF;
          RETURN NULL;
        END IF;
        -- Every row's AFTER trigger sees the final graph of a multirow UPDATE.
        -- Rebuild it together instead of testing new edges against old paths
        -- belonging to another row which this statement has also rewired.
        IF TG_OP = 'UPDATE' THEN
          IF EXISTS(SELECT FROM auth.groups WHERE provider='local' AND id IN (OLD.parent_group_id,NEW.parent_group_id)) THEN
            PERFORM auth.rebuild_core_group_closure();
          END IF;
          RETURN NULL;
        END IF;
        IF TG_OP <> 'INSERT' AND EXISTS(SELECT FROM auth.groups WHERE id=OLD.parent_group_id AND provider='local') THEN
          SELECT array_agg(ancestor_id) INTO roots FROM auth.core_group_closure WHERE descendant_id=OLD.parent_group_id;
          IF roots IS NOT NULL THEN PERFORM auth.rebuild_core_group_closure(roots); END IF;
        END IF;
        IF TG_OP <> 'DELETE' AND EXISTS(SELECT FROM auth.groups WHERE id=NEW.parent_group_id AND provider='local') THEN
          IF NEW.parent_group_id=NEW.child_group_id OR EXISTS(SELECT FROM auth.core_group_closure
            WHERE ancestor_id=NEW.child_group_id AND descendant_id=NEW.parent_group_id) THEN
            RAISE EXCEPTION 'Local group nesting cannot create cycles'
              USING ERRCODE='23514', CONSTRAINT='core_group_closure_acyclic';
          END IF;
          INSERT INTO auth.core_group_closure(ancestor_id, descendant_id)
            SELECT a.ancestor_id, d.descendant_id FROM auth.core_group_closure a
            CROSS JOIN auth.core_group_closure d
            WHERE a.descendant_id=NEW.parent_group_id AND d.ancestor_id=NEW.child_group_id
            ON CONFLICT DO NOTHING;
        END IF;
        RETURN NULL;
      END $$`.simple();
    for (const table of ["groups", "group_groups_v2"]) {
      await tx
        .unsafe(`CREATE OR REPLACE TRIGGER core_group_closure_lock BEFORE INSERT OR UPDATE OR DELETE ON auth.${table}
        FOR EACH ROW EXECUTE FUNCTION auth.lock_core_group_closure()`)
        .simple();
      await tx
        .unsafe(`CREATE OR REPLACE TRIGGER core_group_closure_changed AFTER INSERT OR UPDATE OR DELETE ON auth.${table}
        FOR EACH ROW EXECUTE FUNCTION auth.maintain_core_group_closure()`)
        .simple();
      await tx
        .unsafe(`CREATE OR REPLACE TRIGGER core_group_closure_truncate_lock BEFORE TRUNCATE ON auth.${table}
        FOR EACH STATEMENT EXECUTE FUNCTION auth.lock_core_group_closure()`)
        .simple();
      await tx
        .unsafe(`CREATE OR REPLACE TRIGGER core_group_closure_truncated AFTER TRUNCATE ON auth.${table}
        FOR EACH STATEMENT EXECUTE FUNCTION auth.maintain_core_group_closure()`)
        .simple();
    }
    await tx`CREATE OR REPLACE FUNCTION auth.user_group_ids(subject uuid)
      RETURNS TABLE(group_id uuid, provider text) LANGUAGE sql STABLE AS $$
      WITH RECURSIVE ipa_groups(group_id) AS (
        SELECT ug.group_id FROM auth.user_groups_v2 ug JOIN auth.groups g ON g.id=ug.group_id
          WHERE ug.user_id=subject AND g.provider='ipa'
        UNION
        SELECT e.parent_group_id FROM auth.group_groups_v2 e JOIN ipa_groups m ON m.group_id=e.child_group_id
          JOIN auth.groups parent ON parent.id=e.parent_group_id AND parent.provider='ipa'
      )
      SELECT c.ancestor_id, 'local'::text FROM auth.user_groups_v2 ug
        JOIN auth.core_group_closure c ON c.descendant_id=ug.group_id WHERE ug.user_id=subject
      UNION SELECT m.group_id, g.provider FROM ipa_groups m JOIN auth.groups g ON g.id=m.group_id
    $$`.simple();
    const [state] = await tx<{ initialized: boolean }[]>`SELECT initialized FROM auth.core_group_closure_state WHERE singleton`;
    if (!state?.initialized) {
      const [mixed] = await tx`SELECT 1 FROM auth.group_groups_v2 e
        JOIN auth.groups p ON p.id=e.parent_group_id JOIN auth.groups c ON c.id=e.child_group_id
        WHERE p.provider IS DISTINCT FROM c.provider LIMIT 1`;
      if (mixed) throw new Error("Group nesting must stay within the same provider tree; repair existing mixed nesting before upgrading");
      const deadline = performance.now() + 10_000;
      // One root per statement; each traversal stores at most one row per group.
      for (const root of await tx<{ id: string }[]>`SELECT id FROM auth.groups WHERE provider='local' ORDER BY id`) {
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) throw new Error("Core group closure backfill exceeded its ten-second lock budget");
        await tx`SELECT set_config('statement_timeout', ${String(remaining)}, true)`;
        await tx`SELECT auth.rebuild_core_group_closure(ARRAY[${root.id}::uuid])`;
      }
      await tx`UPDATE auth.core_group_closure_state SET initialized=true WHERE singleton`;
    }
  });
  return { lockMs: performance.now() - lockStarted };
};
