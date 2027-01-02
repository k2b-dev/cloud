import { sql } from "@k2b/cloud";
import { toOldChats } from "./old-chats.test-fixture";

/** Every table of cloud-v0.102.0 in the schemas that hold accounts, their keys, the names of both, the events and the chats. */
const RELEASE_TABLES: Record<string, string> = {
  ai: "app_skill_catalogs app_skills chat_send_receipts chat_task_occurrences chat_tasks conversation_creations conversation_resource_refs conversation_sources conversations cost_alerts cost_changes cost_config cost_resets dictation_cancellations dictations enrichment_runs files inference_calls inter_chat_messages live_invalidation_outbox maps memories memory_learning_runs memory_workflow_evidence messages model_access model_access_resources model_assignments model_change_notices model_credentials model_output_limits model_request_headers model_variants models pending_actions project_access project_files project_knowledge project_resource_refs project_skills projects provider_credentials provider_request_headers providers queued_message_files queued_messages skill_access skill_references skill_seeds skill_user_disabled skills structured_runs task_messages tool_approval_preferences tool_calls turn_files turn_generation_timings turn_skill_snapshots turn_steers turns user_prefs wakeups web_addresses workflow_scope_admission workflow_scope_budget workflow_task",
  audit: "events",
  auth: "access account_lifecycle_reminders account_requests app_access app_access_state app_device_changes app_device_proofs app_devices app_logins app_migration_legacy app_migration_observation app_migration_probes app_pairings app_proof_replays app_start_rejections app_workload_instances capability_revisions deleted_accounts device_trust_state directory_shares file_chooser_places group_groups_v2 group_manager_groups_v2 group_manager_service_accounts group_manager_users_v2 groups handle_reservations installation ipa_reactivations ipa_user_effective_groups known_browsers legal_acceptances mandates panel_context_consent personal_group_review personal_groups posix_allocations pwa_devices pwa_pairings rail_preferences rail_shortcut_access rail_shortcuts rail_state room_access_deadlines_initialized screen_preferences search_recent service_account_credentials service_account_groups service_accounts session_families sign_in_countries signing_keys source_id_ranges source_names sources user_groups_v2 user_ipa_data user_posix users webauthn_credentials",
  events: "app_broker_status app_declarations app_deliveries app_events app_manifests app_subscriptions outbox",
  outgoing_mail: "app_access app_log_access app_profiles messages profiles",
};

/** A table that nobody took away would count as one of the release, and no test would ask who may read it. */
const refuseNewerTables = async () => {
  const release = Object.entries(RELEASE_TABLES).flatMap(([schema, names]) => names.split(" ").map((name) => `${schema}.${name}`));
  const tables = await sql<{ name: string }[]>`SELECT schemaname || '.' || tablename AS name FROM pg_tables ORDER BY 1`;
  const newer = tables.map(({ name }) => name).filter((name) => name.split(".")[0]! in RELEASE_TABLES && !release.includes(name));
  if (newer.length)
    throw new Error(
      `cloud-v0.102.0 has no ${newer.join(", ")}: drop it in toReleaseSchema(), and grant it to applications in the update notes`,
    );
};

/** Takes the columns away that say who owns and manages an account, and puts the older checks back. */
export const withoutFacts = async () => {
  await sql`DROP TRIGGER IF EXISTS service_account_facts ON auth.service_accounts`.simple();
  await sql`DROP TRIGGER IF EXISTS access_basis_transition ON auth.service_accounts;
    DROP TRIGGER IF EXISTS agent_account_kept ON auth.service_accounts;
    DROP TRIGGER IF EXISTS agent_access_recipient ON auth.service_accounts;
    DROP TRIGGER IF EXISTS personal_agent_account_kept ON auth.service_accounts;
    DROP TRIGGER IF EXISTS personal_agent_account_refused ON auth.access;
    DROP TRIGGER IF EXISTS personal_agent_account_refused ON auth.service_account_groups;
    DROP TRIGGER IF EXISTS personal_agent_account_refused ON auth.group_manager_service_accounts`.simple();
  await sql`DROP TRIGGER IF EXISTS service_account_object_ended ON auth.service_accounts;
    DROP TRIGGER IF EXISTS managed_account_transition ON auth.service_accounts;
    DROP TRIGGER IF EXISTS own_account_transition ON auth.service_accounts;
    DROP TRIGGER IF EXISTS managed_account_permission ON auth.access;
    DROP TRIGGER IF EXISTS own_account_grant_with_basis ON auth.access;
    DROP TRIGGER IF EXISTS valid_account_tied ON code.codes`.simple();
  await sql`DROP TRIGGER IF EXISTS room_own_account_deadline ON auth.service_accounts`.simple();
  await sql`DROP TRIGGER IF EXISTS owner_mandates_with_person ON auth.users;
    DROP TRIGGER IF EXISTS owner_mandates_with_account ON auth.service_accounts;
    DROP TRIGGER IF EXISTS owner_mandate_active ON auth.mandates;
    DROP TRIGGER IF EXISTS owner_mandate_policy ON auth.mandates`.simple();
  await sql`DROP TRIGGER IF EXISTS access_basis ON auth.access`.simple();
  await sql`DROP FUNCTION IF EXISTS auth.fill_service_account_facts()`.simple();
  await sql`CREATE OR REPLACE TRIGGER service_account_credential_transition
    BEFORE UPDATE OF kind, app_id, resource_type, resource_id ON auth.service_accounts
    FOR EACH ROW EXECUTE FUNCTION auth.check_service_account_credential_transition()`.simple();
  await sql`CREATE OR REPLACE FUNCTION auth.check_code_access_permission() RETURNS trigger AS $$
    DECLARE account_kind TEXT;
    BEGIN
      SELECT kind INTO account_kind FROM auth.service_accounts WHERE id = NEW.service_account_id FOR SHARE;
      IF account_kind = 'code' AND NEW.permission = 'admin' THEN
        RAISE EXCEPTION 'Code accounts cannot receive admin access' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE OR REPLACE TRIGGER code_access_permission BEFORE INSERT OR UPDATE OF service_account_id, permission ON auth.access
      FOR EACH ROW EXECUTE FUNCTION auth.check_code_access_permission();
    CREATE OR REPLACE FUNCTION auth.check_code_access_transition() RETURNS trigger AS $$
    BEGIN
      IF NEW.kind = 'code' AND EXISTS (SELECT 1 FROM auth.access WHERE service_account_id = NEW.id AND permission = 'admin') THEN
        RAISE EXCEPTION 'Code accounts cannot retain admin access' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE OR REPLACE TRIGGER code_access_transition BEFORE UPDATE OF kind ON auth.service_accounts
      FOR EACH ROW EXECUTE FUNCTION auth.check_code_access_transition()`.simple();
  await sql`ALTER TABLE auth.service_accounts DROP COLUMN IF EXISTS owned_by_user_id, DROP COLUMN IF EXISTS owned_by_type,
    DROP COLUMN IF EXISTS owned_by_id, DROP COLUMN IF EXISTS account_access, DROP COLUMN IF EXISTS managed_by_app,
    DROP COLUMN IF EXISTS managed_for_type, DROP COLUMN IF EXISTS managed_for_id, DROP COLUMN IF EXISTS taken_over_at, ALTER COLUMN kind SET NOT NULL`.simple();
  await sql`CREATE OR REPLACE FUNCTION code.guard_account() RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.service_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.service_accounts WHERE id = NEW.service_account_id
        AND kind = 'code' AND name = CASE WHEN NEW.owner_kind = 'app' THEN 'code:app:' || NEW.owner_app_id ELSE 'code:' || NEW.owner_type || ':' || NEW.owner_id END) THEN
        RAISE EXCEPTION 'invalid code account' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql`.simple();
};

/** Chats that the test has created already name their person again. Their agents go, with the main chats, the mandates and the accounts. */
const withoutPersonalAgents = () =>
  sql.begin(async (tx) => {
    // Past the rules that a chat keeps its agent and a person their default agent.
    await tx`SET LOCAL session_replication_role = replica`.simple();
    await tx`DELETE FROM ai.conversations WHERE is_main`;
    await tx`UPDATE ai.conversations chat SET agent_id = NULL, created_by_user_id = agent.owner_user_id
      FROM ai.agents agent WHERE agent.id = chat.agent_id`;
    await tx`DELETE FROM auth.mandates WHERE subject_service_account_id IN (SELECT account_id FROM ai.agents)`;
    await tx`DELETE FROM auth.service_accounts WHERE id IN (SELECT account_id FROM ai.agents)`;
    await tx`DELETE FROM ai.agents`;
  });

/**
 * The tables of accounts and keys as the release cloud-v0.102.0 leaves them. Fails if a newer table is left. The release
 * cloud-v0.104.0 has the same ones in these schemas, so an update from there meets nothing else.
 */
export const toReleaseSchema = async () => {
  await sql`DROP TABLE auth.changeover_disabled_accounts, auth.service_account_changeover;
    ALTER TABLE auth.service_accounts DROP CONSTRAINT service_accounts_status_check, DROP COLUMN awaits_app,
      ADD CONSTRAINT service_accounts_status_check CHECK (status IN ('active', 'disabled'));
    DROP TRIGGER service_account_name_kept ON auth.service_accounts;
    DROP TRIGGER service_account_names_dropped ON auth.users;
    DROP FUNCTION auth.keep_service_account_name(), auth.drop_service_account_names();
    DROP TABLE auth.deleted_service_accounts;
    ALTER TABLE auth.service_account_credentials ALTER COLUMN scopes SET NOT NULL;
    CREATE UNIQUE INDEX uniq_service_accounts_user_delegated ON auth.service_accounts(delegated_user_id)
      WHERE kind = 'user_delegated' AND delegated_user_id IS NOT NULL`.simple();
  // A chat named the person who started it, and everybody who acts for this person heard of it.
  await toOldChats();
  await withoutPersonalAgents();
  await withoutFacts();
  await sql`CREATE OR REPLACE FUNCTION ai.enqueue_live_for_conversation(p_conversation_id uuid, p_domains text[]) RETURNS void AS $$
      SELECT ai.enqueue_live_for_user(gen_random_uuid(), created_by_user_id, short_id, NULL, p_domains)
      FROM ai.conversations WHERE id = p_conversation_id
    $$ LANGUAGE sql;
    CREATE OR REPLACE FUNCTION ai.live_conversation_row_changed() RETURNS trigger AS $$
    DECLARE chat record;
    BEGIN
      IF TG_OP = 'DELETE' THEN chat := OLD; ELSE chat := NEW; END IF;
      PERFORM ai.enqueue_live_for_user(gen_random_uuid(), chat.created_by_user_id, chat.short_id, NULL,
        ARRAY['conversation-list', 'conversation-detail']);
      RETURN NULL;
    END $$ LANGUAGE plpgsql`.simple();
  // The text in the input of a chat stood at the chat itself, and its files were files of the chat.
  await sql`DROP TABLE ai.message_drafts, ai.message_sends, ai.message_draft_files;
    DROP FUNCTION ai.live_message_draft_changed()`.simple();
  // The news of a recording went to everybody who acts for the person, and its sound was a file of the chat.
  await sql`DROP TRIGGER ai_live_dictations_changed ON ai.dictations;
    DROP TRIGGER ai_live_dictations_state_changed ON ai.dictations;
    DROP TRIGGER ai_recording_sound_kept ON ai.dictations;
    DROP FUNCTION ai.live_recording_changed(), ai.keep_recording_sound();
    ALTER TABLE ai.dictations DROP COLUMN keeps_sound;
    CREATE TRIGGER ai_live_dictations_changed AFTER INSERT OR DELETE ON ai.dictations
      FOR EACH ROW EXECUTE FUNCTION ai.live_conversation_child_changed('conversation-dictations');
    CREATE TRIGGER ai_live_dictations_state_changed AFTER UPDATE ON ai.dictations
      FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.disposition IS DISTINCT FROM NEW.disposition)
      EXECUTE FUNCTION ai.live_conversation_child_changed('conversation-dictations')`.simple();
  // What was learned belonged to the person alone, with every text once.
  await sql`DROP TABLE ai.memory_learning_bookings;
    ALTER TABLE ai.memories DROP COLUMN agent_id;
    ALTER TABLE ai.memory_learning_runs DROP COLUMN agent_id;
    ALTER TABLE ai.memory_workflow_evidence DROP COLUMN agent_id;
    CREATE UNIQUE INDEX idx_ai_memories_user_content_active ON ai.memories(user_id, lower(content))
      WHERE deleted_at IS NULL AND superseded_by_id IS NULL`.simple();
  // Agents and their jobs, with the rules that they need at grants and accounts, and what a chat says about them. CASCADE
  // takes the triggers at grants and at the members of groups, which tell who has got or lost an agent.
  await sql`DROP FUNCTION ai.live_agent_grant_changed(), ai.live_agent_group_changed() CASCADE;
    DROP FUNCTION ai.enqueue_agent_access_changed(uuid);
    DROP TRIGGER chat_agent_kept ON ai.conversations;
    DROP TRIGGER chat_fits_agent ON ai.conversations;
    ALTER TABLE ai.queued_messages DROP COLUMN job_id;
    ALTER TABLE ai.turns DROP COLUMN job_id;
    DROP TABLE ai.agent_jobs;
    DROP FUNCTION ai.check_agent_job_step(), ai.refuse_unknown_agent_job_giver(), ai.refuse_agent_job_delete(),
      ai.refuse_agent_job_in_foreign_chat(), ai.refuse_chat_agent_change(), ai.refuse_chat_unlike_agent();
    DROP INDEX ai.idx_ai_conversation_creations_chat;
    ALTER TABLE ai.conversations DROP COLUMN agent_id, DROP COLUMN private_to, DROP COLUMN is_main;
    DROP TRIGGER agent_access_level ON auth.access;
    DROP TRIGGER agent_manager_leaves ON auth.access;
    DROP TRIGGER agent_manager_comes ON auth.access;
    DROP TRIGGER agent_access_recipient ON auth.access;
    DROP TABLE ai.agent_changeover, ai.agent_places, ai.agent_rules, ai.agent_access, ai.agents;
    DROP FUNCTION ai.refuse_agent_identity_change(), ai.refuse_foreign_agent_account(), ai.end_agent_account(),
      ai.refuse_person_without_default_agent(), ai.keep_personal_agent_account(), ai.refuse_personal_agent_account(),
      ai.refuse_agent_account_change(), ai.refuse_at_personal_agent(), ai.refuse_agent_access_level(),
      ai.refuse_level_of_agent_access(), ai.entry_manages_agent(uuid), ai.note_manager_leaving_agent(),
      ai.note_manager_coming_to_agent(), ai.lock_entry_of_moving_place(), ai.refuse_agent_without_manager(),
      ai.refuse_agent_access_recipient(), auth.lock_chats_before_end(uuid, uuid), ai.delete_chats_of_ending_agent(uuid)`.simple();
  // Only Code had a mandate without a list.
  await sql`DROP TRIGGER agent_mandate_kept ON auth.mandates;
    DROP TRIGGER agent_mandate_only ON auth.mandates;
    DROP FUNCTION ai.refuse_agent_mandate_change(), ai.refuse_second_agent_mandate(), ai.give_new_agents_mandates(), ai.give_agent_mandates(uuid[]);
    ALTER TABLE auth.mandates DROP CONSTRAINT mandates_code_entry_policy_check,
      ADD CONSTRAINT mandates_code_entry_policy_check CHECK (
        (policy IS NULL AND owner_app_id='runner' AND workload_type='code.version') OR
        (policy IS NOT NULL AND policy->>'version' IS NOT DISTINCT FROM '1')
      )`.simple();
  // Which accounts of a person may use their AI models, and which of them made a call.
  await sql`DROP TABLE ai.gateway_access, ai.gateways;
    ALTER TABLE ai.inference_calls DROP COLUMN asking_account_id`.simple();
  // Each provider, model and variant counted its changes by itself.
  await sql`DROP TRIGGER ai_catalog_next_revision ON ai.providers;
    DROP TRIGGER ai_catalog_next_revision ON ai.models;
    DROP TRIGGER ai_catalog_next_revision ON ai.model_variants;
    DROP FUNCTION ai.next_catalog_revision();
    ALTER TABLE ai.providers ALTER COLUMN revision SET DEFAULT 1;
    ALTER TABLE ai.models ALTER COLUMN revision SET DEFAULT 1;
    ALTER TABLE ai.model_variants ALTER COLUMN revision SET DEFAULT 1;
    DROP SEQUENCE ai.catalog_revision`.simple();
  // The rules for the accounts of objects and for the accounts that an app looks after.
  await sql`DROP TRIGGER service_account_credential_unmanaged ON auth.service_account_credentials;
    DROP FUNCTION auth.refuse_account_of_ended_object(), auth.refuse_key_of_managed_account(),
      auth.refuse_manage_of_managed_account(), auth.refuse_managed_account_with_rights();
    DROP TABLE auth.ended_resources`.simple();
  // What an account of a person with rights of its own needs. Core writes it again: the last part with `room-access-events`.
  await sql`DROP TRIGGER service_account_credential_without_kind ON auth.service_account_credentials;
    DROP TRIGGER service_account_without_kind_transition ON auth.service_accounts;
    DROP TRIGGER service_account_credential_fits_account ON auth.service_account_credentials;
    DROP TRIGGER service_account_fits_credentials ON auth.service_accounts;
    DROP FUNCTION auth.refuse_app_key_without_kind(), auth.refuse_no_kind_with_app_key(), auth.refuse_key_that_does_not_fit_account(),
      auth.refuse_account_that_does_not_fit_keys();
    DROP TRIGGER own_account_key_without_scopes ON auth.service_account_credentials;
    DROP TRIGGER own_account_without_mandate ON auth.mandates;
    DROP TRIGGER service_account_id_kept ON auth.service_accounts;
    DROP FUNCTION auth.refuse_changed_service_account_id(), auth.refuse_scopes_of_own_account(), auth.refuse_mandate_of_own_account(),
      auth.refuse_grant_of_own_account_without_basis(), auth.refuse_own_account_with_scopes_or_mandate(), auth.own_account_of_person_locked(uuid);
    ALTER TABLE auth.access DROP COLUMN basis_id, DROP COLUMN basis_inherited;
    DROP FUNCTION auth.check_access_basis(), auth.check_access_basis_transition(), auth.access_basis_counts(uuid, uuid);
    DO $$ DECLARE own record; BEGIN
      FOR own IN SELECT tgname, tgrelid::regclass AS place FROM pg_trigger WHERE starts_with(tgname, 'room_own_') LOOP
        EXECUTE format('DROP TRIGGER %I ON %s', own.tgname, own.place);
      END LOOP;
    END $$;
    DROP FUNCTION auth.enqueue_own_accounts_changed(), auth.enqueue_own_account_deadline(),
      auth.schedule_own_account_deadline(uuid, timestamptz)`.simple();
  // The account beside an event.
  await sql`DROP TRIGGER forget_account ON events.outbox;
    DROP TRIGGER forget_all_accounts ON events.outbox;
    DROP FUNCTION events.forget_outbox_account();
    DROP TABLE events.outbox_accounts;
    ALTER TABLE events.app_events DROP COLUMN service_account_id`.simple();
  await refuseNewerTables();
};
