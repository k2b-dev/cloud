import { sql } from "../runtime/clients";

/**
 * The live updates of AI data as cloud-v0.102.0 writes them, copied from its migrations: every function and trigger of
 * the Projects, and the functions that looked for the Project of a chat. That release installs them at every start, so this
 * is the database before the update, and also after an older Core started once more.
 */
export const installReleaseLiveUpdates = async () => {
  await sql.unsafe(RELEASE_AI).simple();
  await sql.unsafe(RELEASE_CARD).simple();
};

const RELEASE_AI = `
CREATE OR REPLACE FUNCTION ai.enqueue_live_for_user(
  p_change_id UUID,
  p_user_id UUID,
  p_conversation_short_id TEXT,
  p_project_short_id TEXT,
  p_domains TEXT[]
) RETURNS void AS $$
BEGIN
  IF p_user_id IS NULL OR cardinality(p_domains) = 0 THEN RETURN; END IF;
  PERFORM events.enqueue(
    gen_random_uuid(),
    'core',
    'live',
    'u:' || p_user_id::text,
    jsonb_build_object(
      'v', 1,
      'k', 'u:' || p_user_id::text,
      'd', jsonb_build_object(
        'type', 'ai.invalidated',
        'changeId', p_change_id,
        'conversationId', p_conversation_short_id,
        'projectId', p_project_short_id,
        'domains', to_jsonb(ARRAY(SELECT DISTINCT domain FROM unnest(p_domains) domain ORDER BY domain)),
        'at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      )
    )
  );
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION ai.enqueue_live_for_conversation(
  p_conversation_id UUID,
  p_domains TEXT[]
) RETURNS void AS $$
DECLARE
  target RECORD;
BEGIN
  SELECT conversation.created_by_user_id, conversation.short_id,
         project.short_id AS project_short_id
  INTO target
  FROM ai.conversations conversation
  LEFT JOIN ai.projects project ON project.id = conversation.project_id
  WHERE conversation.id = p_conversation_id;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM ai.enqueue_live_for_user(
    gen_random_uuid(), target.created_by_user_id, target.short_id, target.project_short_id, p_domains
  );
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION ai.enqueue_live_for_project(
  p_project_id UUID,
  p_domains TEXT[]
) RETURNS void AS $$
DECLARE
  change UUID := gen_random_uuid();
  project_short TEXT;
  recipient RECORD;
BEGIN
  SELECT short_id INTO project_short FROM ai.projects WHERE id = p_project_id;
  IF NOT FOUND THEN RETURN; END IF;

  FOR recipient IN
    WITH RECURSIVE
      access_rows AS (
        SELECT access.*
        FROM ai.project_access project_access
        JOIN auth.access access ON access.id = project_access.access_id
        WHERE project_access.project_id = p_project_id
          AND access.permission <> 'none'
      ),
      root_groups(group_id) AS (
        SELECT group_id
        FROM access_rows
        WHERE group_id IS NOT NULL
        -- Reachability needs each group once, including when paths overlap or cycle.
        UNION
        SELECT nested.child_group_id
        FROM auth.group_groups_v2 nested
        JOIN root_groups root ON root.group_id = nested.parent_group_id
      ),
      recipients(user_id) AS (
        SELECT user_id FROM access_rows WHERE user_id IS NOT NULL
        UNION
        SELECT membership.user_id
        FROM root_groups root
        JOIN auth.user_groups_v2 membership ON membership.group_id = root.group_id
        UNION
        SELECT users.id
        FROM auth.users users
        WHERE EXISTS (
          SELECT 1 FROM access_rows
          WHERE authenticated_only OR (
            user_id IS NULL AND group_id IS NULL AND service_account_id IS NULL AND NOT authenticated_only
          )
        )
      )
    SELECT DISTINCT user_id FROM recipients WHERE user_id IS NOT NULL
  LOOP
    PERFORM ai.enqueue_live_for_user(change, recipient.user_id, NULL, project_short, p_domains);
  END LOOP;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION ai.live_conversation_row_changed() RETURNS trigger AS $$
DECLARE
  row_data RECORD;
  project_short TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN row_data := OLD; ELSE row_data := NEW; END IF;
  SELECT short_id INTO project_short FROM ai.projects WHERE id = row_data.project_id;
  PERFORM ai.enqueue_live_for_user(
    gen_random_uuid(), row_data.created_by_user_id, row_data.short_id, project_short,
    ARRAY['conversation-list', 'conversation-detail']::text[]
  );
  -- Domain access changes use the existing Core live outbox. No output/message
  -- update emits this hint: only changes that can end an admitted stream.
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND (
    OLD.archived_at IS DISTINCT FROM NEW.archived_at
    OR OLD.created_by_user_id IS DISTINCT FROM NEW.created_by_user_id
    OR OLD.created_by_service_account_id IS DISTINCT FROM NEW.created_by_service_account_id
  )) THEN
    PERFORM events.enqueue(
      gen_random_uuid(), 'core', 'live', 'ai.conversation:' || row_data.id::text,
      jsonb_build_object('v', 1, 'k', 'ai.conversation:' || row_data.id::text, 'a', true),
      'ai.conversation.access:' || row_data.id::text
    );
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION ai.live_project_row_changed() RETURNS trigger AS $$
DECLARE row_data RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN row_data := OLD; ELSE row_data := NEW; END IF;
  PERFORM ai.enqueue_live_for_project(
    row_data.id,
    ARRAY['project-list', 'project-detail', 'project-context', 'conversation-list']::text[]
  );
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS ai_live_projects_changed ON ai.projects;
DROP TRIGGER IF EXISTS ai_live_projects_deleted ON ai.projects;
CREATE TRIGGER ai_live_projects_changed
AFTER INSERT OR UPDATE ON ai.projects
FOR EACH ROW EXECUTE FUNCTION ai.live_project_row_changed();
CREATE TRIGGER ai_live_projects_deleted
BEFORE DELETE ON ai.projects
FOR EACH ROW EXECUTE FUNCTION ai.live_project_row_changed();

CREATE OR REPLACE FUNCTION ai.live_project_child_changed() RETURNS trigger AS $$
DECLARE row_data RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN row_data := OLD; ELSE row_data := NEW; END IF;
  PERFORM ai.enqueue_live_for_project(row_data.project_id, string_to_array(TG_ARGV[0], ','));
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS ai_live_project_skills_changed ON ai.project_skills;
CREATE TRIGGER ai_live_project_skills_changed AFTER INSERT OR DELETE ON ai.project_skills
FOR EACH ROW EXECUTE FUNCTION ai.live_project_child_changed('project-detail,project-context');
DROP TRIGGER IF EXISTS ai_live_project_knowledge_changed ON ai.project_knowledge;
CREATE TRIGGER ai_live_project_knowledge_changed AFTER INSERT OR UPDATE OR DELETE ON ai.project_knowledge
FOR EACH ROW EXECUTE FUNCTION ai.live_project_child_changed('project-detail,project-context');
DROP TRIGGER IF EXISTS ai_live_project_files_changed ON ai.project_files;
CREATE TRIGGER ai_live_project_files_changed AFTER INSERT OR UPDATE OR DELETE ON ai.project_files
FOR EACH ROW EXECUTE FUNCTION ai.live_project_child_changed('project-detail,project-context');
DROP TRIGGER IF EXISTS ai_live_project_resource_refs_changed ON ai.project_resource_refs;
CREATE TRIGGER ai_live_project_resource_refs_changed AFTER INSERT OR UPDATE OR DELETE ON ai.project_resource_refs
FOR EACH ROW EXECUTE FUNCTION ai.live_project_child_changed('project-detail,project-context');
DROP TRIGGER IF EXISTS ai_live_project_access_added ON ai.project_access;
CREATE TRIGGER ai_live_project_access_added AFTER INSERT OR UPDATE ON ai.project_access
FOR EACH ROW EXECUTE FUNCTION ai.live_project_child_changed('project-list,project-detail,project-context,conversation-list');
DROP TRIGGER IF EXISTS ai_live_project_access_removed ON ai.project_access;
CREATE TRIGGER ai_live_project_access_removed BEFORE DELETE ON ai.project_access
FOR EACH ROW EXECUTE FUNCTION ai.live_project_child_changed('project-list,project-detail,project-context,conversation-list');

CREATE OR REPLACE FUNCTION ai.live_project_access_permission_changed() RETURNS trigger AS $$
DECLARE
  project UUID;
  changed_access UUID;
BEGIN
  changed_access := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
  FOR project IN SELECT project_id FROM ai.project_access WHERE access_id = changed_access
  LOOP
    PERFORM ai.enqueue_live_for_project(
      project,
      ARRAY['project-list', 'project-detail', 'project-context', 'conversation-list']::text[]
    );
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS ai_live_project_access_permission_changed ON auth.access;
DROP TRIGGER IF EXISTS ai_live_project_access_permission_changing ON auth.access;
CREATE TRIGGER ai_live_project_access_permission_changing
BEFORE UPDATE OF permission ON auth.access
FOR EACH ROW
WHEN (OLD.permission IS DISTINCT FROM NEW.permission)
EXECUTE FUNCTION ai.live_project_access_permission_changed();
CREATE TRIGGER ai_live_project_access_permission_changed
AFTER UPDATE OF permission ON auth.access
FOR EACH ROW
WHEN (OLD.permission IS DISTINCT FROM NEW.permission)
EXECUTE FUNCTION ai.live_project_access_permission_changed();
DROP TRIGGER IF EXISTS ai_live_project_access_deleting ON auth.access;
CREATE TRIGGER ai_live_project_access_deleting
BEFORE DELETE ON auth.access
FOR EACH ROW
EXECUTE FUNCTION ai.live_project_access_permission_changed();

CREATE OR REPLACE FUNCTION ai.live_project_group_membership_changed() RETURNS trigger AS $$
DECLARE
  changed_group UUID;
  project UUID;
BEGIN
  IF TG_TABLE_NAME = 'user_groups_v2' THEN
    changed_group := CASE WHEN TG_OP = 'DELETE' THEN OLD.group_id ELSE NEW.group_id END;
  ELSE
    changed_group := CASE WHEN TG_OP = 'DELETE' THEN OLD.parent_group_id ELSE NEW.parent_group_id END;
  END IF;
  FOR project IN
    WITH RECURSIVE ancestors(group_id) AS (
      SELECT changed_group
      -- Project lookup needs group identities, not every path to those groups.
      UNION
      SELECT relation.parent_group_id
      FROM auth.group_groups_v2 relation
      JOIN ancestors ON relation.child_group_id = ancestors.group_id
    )
    SELECT DISTINCT project_access.project_id
    FROM ancestors
    JOIN auth.access access ON access.group_id = ancestors.group_id AND access.permission <> 'none'
    JOIN ai.project_access project_access ON project_access.access_id = access.id
  LOOP
    PERFORM ai.enqueue_live_for_project(
      project,
      ARRAY['project-list', 'project-detail', 'project-context', 'conversation-list']::text[]
    );
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS ai_live_project_user_group_added ON auth.user_groups_v2;
DROP TRIGGER IF EXISTS ai_live_project_user_group_removed ON auth.user_groups_v2;
CREATE TRIGGER ai_live_project_user_group_added AFTER INSERT ON auth.user_groups_v2
FOR EACH ROW EXECUTE FUNCTION ai.live_project_group_membership_changed();
CREATE TRIGGER ai_live_project_user_group_removed BEFORE DELETE ON auth.user_groups_v2
FOR EACH ROW EXECUTE FUNCTION ai.live_project_group_membership_changed();
DROP TRIGGER IF EXISTS ai_live_project_group_group_added ON auth.group_groups_v2;
DROP TRIGGER IF EXISTS ai_live_project_group_group_removed ON auth.group_groups_v2;
CREATE TRIGGER ai_live_project_group_group_added AFTER INSERT ON auth.group_groups_v2
FOR EACH ROW EXECUTE FUNCTION ai.live_project_group_membership_changed();
CREATE TRIGGER ai_live_project_group_group_removed BEFORE DELETE ON auth.group_groups_v2
FOR EACH ROW EXECUTE FUNCTION ai.live_project_group_membership_changed();
`;

const RELEASE_CARD = `
CREATE OR REPLACE FUNCTION code.enqueue_card_live(p_user_id UUID,p_code_id TEXT,p_domains TEXT[]) RETURNS void AS $$
BEGIN
  IF p_user_id IS NULL OR to_regclass('ai.conversations') IS NULL THEN RETURN; END IF;
  PERFORM events.enqueue(gen_random_uuid(),'core','live','u:' || p_user_id::text,
    jsonb_build_object('v',1,'k','u:' || p_user_id::text,'d',jsonb_build_object(
      'type','ai.invalidated','changeId',gen_random_uuid(),'conversationId',NULL,'projectId',NULL,
      'codeId',p_code_id,'domains',to_jsonb(p_domains),
      'at',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))));
END $$ LANGUAGE plpgsql
`;
