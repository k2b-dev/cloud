import { sql } from "@k2b/cloud";
import { addColumns, createIndexes, withTableLock } from "@k2b/cloud/services/migration-ddl";

export const migrate = async (): Promise<void> => {
  await sql`CREATE SCHEMA IF NOT EXISTS freeipa`.simple();
  console.log("  ✓ freeipa schema");

  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.hosts (
      fqdn TEXT PRIMARY KEY,
      description TEXT,
      location TEXT,
      locality TEXT,
      mac_address TEXT[] NOT NULL DEFAULT '{}',
      platform TEXT,
      os_version TEXT,
      ssh_fingerprints TEXT[] NOT NULL DEFAULT '{}',
      synced_at TIMESTAMPTZ DEFAULT now()
    )
  `.simple();
  console.log("  ✓ freeipa.hosts table");

  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.hostgroups (
      cn TEXT PRIMARY KEY,
      description TEXT,
      synced_at TIMESTAMPTZ DEFAULT now()
    )
  `.simple();
  console.log("  ✓ freeipa.hostgroups table");

  // `synced_at` stays empty until a sync takes the record: a host or group read for one accepted change must not move
  // the last sync time. Installs from before created it NOT NULL; only while the catalog still says so does a start
  // change the column, under a bounded lock wait.
  const [notNull] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM pg_catalog.pg_attribute
    WHERE attrelid IN (to_regclass('freeipa.hosts'), to_regclass('freeipa.hostgroups')) AND attname = 'synced_at' AND attnotnull
  `;
  if (notNull?.count) {
    await withTableLock(sql, ["freeipa.hosts", "freeipa.hostgroups"], (tx) =>
      tx`
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'freeipa.hosts'::regclass AND attname = 'synced_at' AND attnotnull) THEN
            ALTER TABLE freeipa.hosts ALTER COLUMN synced_at DROP NOT NULL;
          END IF;
          IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'freeipa.hostgroups'::regclass AND attname = 'synced_at' AND attnotnull) THEN
            ALTER TABLE freeipa.hostgroups ALTER COLUMN synced_at DROP NOT NULL;
          END IF;
        END $$
      `.simple(),
    );
    console.log("  ✓ freeipa synced_at may stay empty");
  }

  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.host_hostgroups (
      host_fqdn TEXT NOT NULL REFERENCES freeipa.hosts(fqdn) ON DELETE CASCADE,
      hostgroup_cn TEXT NOT NULL REFERENCES freeipa.hostgroups(cn) ON DELETE CASCADE,
      PRIMARY KEY (host_fqdn, hostgroup_cn)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_freeipa_host_hostgroups_hostgroup
    ON freeipa.host_hostgroups(hostgroup_cn)
  `.simple();
  console.log("  ✓ freeipa.host_hostgroups table");

  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.hostgroup_hostgroups (
      parent_cn TEXT NOT NULL REFERENCES freeipa.hostgroups(cn) ON DELETE CASCADE,
      child_cn TEXT NOT NULL REFERENCES freeipa.hostgroups(cn) ON DELETE CASCADE,
      PRIMARY KEY (parent_cn, child_cn)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_freeipa_hostgroup_hostgroups_child
    ON freeipa.hostgroup_hostgroups(child_cn)
  `.simple();
  console.log("  ✓ freeipa.hostgroup_hostgroups table");

  // Account requests. `account` is the Core account of a signed-in person; a person without one confirms the email
  // first. `ticket` is Core's one-time proof for moving that account; `external_id` is the directory entry once created.
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.account_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      account UUID,
      handle TEXT,
      email TEXT NOT NULL,
      given_name TEXT NOT NULL,
      family_name TEXT NOT NULL,
      display_name TEXT,
      phone TEXT,
      comment TEXT,
      status TEXT NOT NULL CHECK (status IN ('unconfirmed', 'pending', 'approving', 'open', 'completed', 'denied', 'withdrawn')),
      confirm_token_hash TEXT UNIQUE,
      email_confirmed_at TIMESTAMPTZ,
      ticket UUID,
      external_id TEXT,
      failure TEXT,
      claimed_at TIMESTAMPTZ,
      attempt UUID,
      creating_at TIMESTAMPTZ,
      settles_at TIMESTAMPTZ,
      denied_reason TEXT,
      processed_by UUID,
      processed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  // One open request per email and per account; a later one waits until it is settled.
  await createIndexes(sql, "freeipa.account_requests", [
    {
      name: "uq_freeipa_account_requests_open_email",
      definition: "(email) WHERE status IN ('unconfirmed', 'pending', 'approving', 'open')",
      unique: true,
    },
    {
      name: "uq_freeipa_account_requests_open_account",
      definition: "(account) WHERE account IS NOT NULL AND status IN ('unconfirmed', 'pending', 'approving', 'open')",
      unique: true,
    },
    { name: "idx_freeipa_account_requests_status", definition: "(status, created_at, id)" },
  ]);
  // Core's code when Core refused the account of a stopped approval (`failure` is then `refused`).
  await addColumns(sql, "freeipa.account_requests", { failure_source: "TEXT" });
  console.log("  ✓ freeipa.account_requests table");

  // Linux identities of every FreeIPA user, also of preserved ones, as the last applied account sync read them;
  // `linux_identity_state` holds that sync's generation, so an older run never replaces a newer one.
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.linux_identities (
      external_id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      uid_number BIGINT,
      gid_number BIGINT,
      home TEXT,
      shell TEXT,
      preserved BOOLEAN NOT NULL
    )
  `.simple();
  await createIndexes(sql, "freeipa.linux_identities", [
    { name: "idx_freeipa_linux_identities_handle", definition: "(handle, external_id)" },
  ]);
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.linux_identity_state (
      id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
      generation BIGINT NOT NULL,
      stored_at TIMESTAMPTZ NOT NULL
    )
  `.simple();
  // The Linux group IDs of the groups Core receives and who belongs to them (also through nesting), from the same
  // sync as the identities: a person's group IDs on the network drives.
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.unix_groups (
      external_id TEXT PRIMARY KEY,
      gid_number BIGINT NOT NULL CHECK (gid_number > 0)
    )
  `.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.unix_memberships (
      account_external_id TEXT NOT NULL,
      group_external_id TEXT NOT NULL REFERENCES freeipa.unix_groups (external_id) ON DELETE CASCADE,
      PRIMARY KEY (account_external_id, group_external_id)
    )
  `.simple();
  console.log("  ✓ freeipa.linux_identities table");

  // Every FreeIPA group with its direct members and managers, from the same sync as the Linux identities and under its
  // generation. Excluded groups are kept and marked; nesting is resolved when read. `directory_state` holds the
  // generation of the sync that stored them, so facts no sync stored yet have no generation.
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.directory_state (
      id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
      generation BIGINT NOT NULL
    )
  `.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.directory_groups (
      external_id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      description TEXT,
      gid_number BIGINT CHECK (gid_number > 0),
      excluded BOOLEAN NOT NULL
    )
  `.simple();
  await createIndexes(sql, "freeipa.directory_groups", [
    { name: "idx_freeipa_directory_groups_handle", definition: "(handle, external_id)" },
  ]);
  // Direct relations: `group_external_id` names the account or group as a member or a manager.
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.directory_member_users (
      group_external_id TEXT NOT NULL REFERENCES freeipa.directory_groups (external_id) ON DELETE CASCADE,
      account_external_id TEXT NOT NULL,
      PRIMARY KEY (group_external_id, account_external_id)
    )
  `.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.directory_member_groups (
      group_external_id TEXT NOT NULL REFERENCES freeipa.directory_groups (external_id) ON DELETE CASCADE,
      member_external_id TEXT NOT NULL REFERENCES freeipa.directory_groups (external_id) ON DELETE CASCADE,
      PRIMARY KEY (group_external_id, member_external_id)
    )
  `.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.directory_manager_users (
      group_external_id TEXT NOT NULL REFERENCES freeipa.directory_groups (external_id) ON DELETE CASCADE,
      account_external_id TEXT NOT NULL,
      PRIMARY KEY (group_external_id, account_external_id)
    )
  `.simple();
  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.directory_manager_groups (
      group_external_id TEXT NOT NULL REFERENCES freeipa.directory_groups (external_id) ON DELETE CASCADE,
      manager_external_id TEXT NOT NULL REFERENCES freeipa.directory_groups (external_id) ON DELETE CASCADE,
      PRIMARY KEY (group_external_id, manager_external_id)
    )
  `.simple();
  await createIndexes(sql, "freeipa.directory_member_users", [
    { name: "idx_freeipa_directory_member_users_account", definition: "(account_external_id)" },
  ]);
  await createIndexes(sql, "freeipa.directory_member_groups", [
    { name: "idx_freeipa_directory_member_groups_member", definition: "(member_external_id)" },
  ]);
  await createIndexes(sql, "freeipa.directory_manager_users", [
    { name: "idx_freeipa_directory_manager_users_account", definition: "(account_external_id)" },
  ]);
  await createIndexes(sql, "freeipa.directory_manager_groups", [
    { name: "idx_freeipa_directory_manager_groups_manager", definition: "(manager_external_id)" },
  ]);
  console.log("  ✓ freeipa.directory_groups tables");
  await addColumns(sql, "freeipa.directory_state", {
    version: "BIGINT NOT NULL DEFAULT 0",
    accounts_ready: "BOOLEAN NOT NULL DEFAULT false",
    sync_due: "BOOLEAN NOT NULL DEFAULT false",
    // The version a full sync stored its facts at; it resets every `changed_version` stamp up to it.
    synced_version: "BIGINT NOT NULL DEFAULT 0",
  });
  await addColumns(sql, "freeipa.directory_groups", { private_group: "BOOLEAN NOT NULL DEFAULT false" });
  // The directory_state version of the last local commit that changed this group or account; a full sync resets it.
  await addColumns(sql, "freeipa.directory_groups", { changed_version: "BIGINT NOT NULL DEFAULT 0" });
  // The account fields of the last stored snapshot. Group writes change memberships only.
  await sql`CREATE TABLE IF NOT EXISTS freeipa.directory_accounts (
    external_id TEXT PRIMARY KEY,
    snapshot JSONB NOT NULL
  )`.simple();
  await addColumns(sql, "freeipa.directory_accounts", { changed_version: "BIGINT NOT NULL DEFAULT 0" });
  // One latest delivery per account or group; group_ids keeps every group whose UI must still show pending work.
  // No FK to directory_groups: deleting a group still has a durable Core delivery.
  await sql`CREATE TABLE IF NOT EXISTS freeipa.core_pending (
    kind TEXT NOT NULL CHECK (kind IN ('account', 'group', 'remove_group', 'release_handle')),
    external_id TEXT NOT NULL,
    revision UUID NOT NULL DEFAULT gen_random_uuid(),
    group_ids TEXT[] NOT NULL,
    observed_at TEXT NOT NULL,
    payload JSONB NOT NULL,
    failure TEXT,
    attempted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, external_id)
  )`.simple();
  await createIndexes(sql, "freeipa.core_pending", [
    { name: "idx_freeipa_core_pending_attempt", definition: "(attempted_at NULLS FIRST, created_at, kind, external_id)" },
    // what a group's open changes look up: `group_ids @> ARRAY[id]`, never `= ANY(group_ids)`, which no index serves
    { name: "idx_freeipa_core_pending_groups", definition: "USING gin (group_ids)" },
  ]);
  // One run of the takeover of Core's FreeIPA accounts; the lease keeps a second run from doing the same work. Never
  // the ticket: it lives in the running process only.
  await sql`CREATE TABLE IF NOT EXISTS freeipa.source_switches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source TEXT NOT NULL DEFAULT 'freeipa',
    state TEXT NOT NULL CHECK (state IN ('running', 'switched', 'failed')),
    attempt INT NOT NULL DEFAULT 0,
    reason TEXT,
    last_reason TEXT,
    message TEXT,
    report JSONB,
    sync_error TEXT,
    started_by UUID,
    started_by_service_account UUID,
    lease_owner UUID,
    lease_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`.simple();
  await createIndexes(sql, "freeipa.source_switches", [
    { name: "uq_freeipa_source_switches_running", definition: "(source) WHERE state = 'running'", unique: true },
  ]);
  console.log("  ✓ freeipa.source_switches table");
};
