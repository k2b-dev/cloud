import { sql } from "@k2b/cloud";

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
      synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  console.log("  ✓ freeipa.hosts table");

  await sql`
    CREATE TABLE IF NOT EXISTS freeipa.hostgroups (
      cn TEXT PRIMARY KEY,
      description TEXT,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.simple();
  console.log("  ✓ freeipa.hostgroups table");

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
};
