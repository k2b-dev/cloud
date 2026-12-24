import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";

export const migrate = async (): Promise<void> => {
  await sql`CREATE SCHEMA IF NOT EXISTS ipa_hosts`.simple();
  console.log("  ✓ ipa_hosts schema");

  await sql`
    CREATE TABLE IF NOT EXISTS ipa_hosts.hosts (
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
  console.log("  ✓ ipa_hosts.hosts table");

  await sql`
    CREATE TABLE IF NOT EXISTS ipa_hosts.hostgroups (
      cn TEXT PRIMARY KEY,
      description TEXT,
      synced_at TIMESTAMPTZ DEFAULT now()
    )
  `.simple();
  console.log("  ✓ ipa_hosts.hostgroups table");

  // `synced_at` stays empty until a sync takes the record: a host or group read for one accepted change must not move
  // the last sync time. Installs from before created it NOT NULL; only while the catalog still says so does a start
  // change the column, under a bounded lock wait.
  const [notNull] = await sql<{ count: number }[]>`
    SELECT count(*)::int AS count FROM pg_catalog.pg_attribute
    WHERE attrelid IN (to_regclass('ipa_hosts.hosts'), to_regclass('ipa_hosts.hostgroups')) AND attname = 'synced_at' AND attnotnull
  `;
  if (notNull?.count) {
    await withTableLock(sql, ["ipa_hosts.hosts", "ipa_hosts.hostgroups"], (tx) =>
      tx`
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'ipa_hosts.hosts'::regclass AND attname = 'synced_at' AND attnotnull) THEN
            ALTER TABLE ipa_hosts.hosts ALTER COLUMN synced_at DROP NOT NULL;
          END IF;
          IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'ipa_hosts.hostgroups'::regclass AND attname = 'synced_at' AND attnotnull) THEN
            ALTER TABLE ipa_hosts.hostgroups ALTER COLUMN synced_at DROP NOT NULL;
          END IF;
        END $$
      `.simple(),
    );
    console.log("  ✓ ipa_hosts synced_at may stay empty");
  }

  await sql`
    CREATE TABLE IF NOT EXISTS ipa_hosts.host_hostgroups (
      host_fqdn TEXT NOT NULL REFERENCES ipa_hosts.hosts(fqdn) ON DELETE CASCADE,
      hostgroup_cn TEXT NOT NULL REFERENCES ipa_hosts.hostgroups(cn) ON DELETE CASCADE,
      PRIMARY KEY (host_fqdn, hostgroup_cn)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_ipa_hosts_host_hostgroups_hostgroup
    ON ipa_hosts.host_hostgroups(hostgroup_cn)
  `.simple();
  console.log("  ✓ ipa_hosts.host_hostgroups table");

  await sql`
    CREATE TABLE IF NOT EXISTS ipa_hosts.hostgroup_hostgroups (
      parent_cn TEXT NOT NULL REFERENCES ipa_hosts.hostgroups(cn) ON DELETE CASCADE,
      child_cn TEXT NOT NULL REFERENCES ipa_hosts.hostgroups(cn) ON DELETE CASCADE,
      PRIMARY KEY (parent_cn, child_cn)
    )
  `.simple();
  await sql`
    CREATE INDEX IF NOT EXISTS idx_ipa_hosts_hostgroup_hostgroups_child
    ON ipa_hosts.hostgroup_hostgroups(child_cn)
  `.simple();
  console.log("  ✓ ipa_hosts.hostgroup_hostgroups table");
};
