import { sql } from "@k2b/cloud";
import type { SourceAccount } from "@k2b/cloud/contracts";
import type { GroupFacts, LinuxIdentity, SourceSnapshot, UnixGroup } from "./snapshot";

/** Rows per insert: at most seven values each, well below Postgres' 65,535 parameters of one statement. */
const ROWS_PER_INSERT = 1_000;

/**
 * What one applied sync stores: every user's Linux identity, the groups' Linux IDs and who is in which group, and
 * every directory group with its direct members and managers.
 */
export type SyncFacts = {
  identities: LinuxIdentity[];
  groups: UnixGroup[];
  memberships: SourceSnapshot["memberships"];
  directory: GroupFacts;
  accounts?: SourceAccount[];
};

/** Local writes advance this counter without keeping a lock open during directory calls. */
export const directoryVersion = async (): Promise<string> => {
  const [row] = await sql<{ version: string }[]>`SELECT version::text FROM freeipa.directory_state`;
  return row?.version ?? "0";
};

/** `rows` in statements of at most `ROWS_PER_INSERT` rows each. */
const inChunks = async <T>(rows: T[], write: (chunk: T[]) => Promise<unknown>) => {
  for (let start = 0; start < rows.length; start += ROWS_PER_INSERT) await write(rows.slice(start, start + ROWS_PER_INSERT));
};

/** Identities per page of the administrators' list. */
export const LINUX_PAGE_SIZE = 100;

/**
 * Replaces the stored facts with those of the snapshot of `generation`, after Core applied it, in one transaction, so
 * identities, group IDs, memberships, groups and managers always come from the same directory read. Runs one after
 * another; a run that ends after a newer one keeps nothing, so an older directory never replaces a newer one.
 */
export const storeSyncFacts = async (generation: number, facts: SyncFacts, expectedVersion?: string): Promise<boolean> => {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('freeipa.linux_identities'))`;
    const [state] = await tx<{ version: string }[]>`SELECT version::text FROM freeipa.directory_state FOR UPDATE`;
    if (expectedVersion !== undefined && (state?.version ?? "0") !== expectedVersion) {
      await tx`UPDATE freeipa.directory_state SET sync_due = true`;
      return false;
    }
    const [stored] = await tx<{ generation: string }[]>`SELECT generation::text FROM freeipa.linux_identity_state`;
    if (stored && BigInt(stored.generation) > BigInt(generation)) return true;
    await tx`DELETE FROM freeipa.core_pending WHERE kind <> 'release_handle'`;
    await tx`DELETE FROM freeipa.directory_accounts`;
    await inChunks(
      (facts.accounts ?? []).map((account) => ({ external_id: account.externalId, snapshot: account })),
      (rows) => tx`INSERT INTO freeipa.directory_accounts ${tx(rows)}`,
    );
    await tx`DELETE FROM freeipa.linux_identities`;
    await tx`DELETE FROM freeipa.unix_memberships`;
    await tx`DELETE FROM freeipa.unix_groups`;
    await tx`DELETE FROM freeipa.directory_member_users`;
    await tx`DELETE FROM freeipa.directory_member_groups`;
    await tx`DELETE FROM freeipa.directory_manager_users`;
    await tx`DELETE FROM freeipa.directory_manager_groups`;
    await tx`DELETE FROM freeipa.directory_groups`;
    await inChunks(
      facts.identities.map((identity) => ({
        external_id: identity.externalId,
        handle: identity.handle,
        uid_number: identity.uidNumber,
        gid_number: identity.gidNumber,
        home: identity.home,
        shell: identity.shell,
        preserved: identity.preserved,
      })),
      (rows) => tx`INSERT INTO freeipa.linux_identities ${tx(rows)}`,
    );
    await inChunks(
      facts.groups.map((group) => ({ external_id: group.externalId, gid_number: group.gidNumber })),
      (rows) => tx`INSERT INTO freeipa.unix_groups ${tx(rows)}`,
    );
    const grouped = new Set(facts.groups.map((group) => group.externalId));
    await inChunks(
      facts.memberships
        .filter((membership) => grouped.has(membership.group))
        .map((membership) => ({ account_external_id: membership.account, group_external_id: membership.group })),
      (rows) => tx`INSERT INTO freeipa.unix_memberships ${tx(rows)}`,
    );
    const { directory } = facts;
    await inChunks(
      directory.groups.map((group) => ({
        external_id: group.externalId,
        handle: group.handle,
        description: group.description,
        gid_number: group.gidNumber,
        excluded: group.excluded,
        private_group: group.privateGroup === true,
      })),
      (rows) => tx`INSERT INTO freeipa.directory_groups ${tx(rows)}`,
    );
    const pairs = (edges: GroupFacts["memberUsers"], column: string) =>
      edges.map((edge) => ({ group_external_id: edge.group, [column]: edge.member }));
    await inChunks(
      pairs(directory.memberUsers, "account_external_id"),
      (rows) => tx`INSERT INTO freeipa.directory_member_users ${tx(rows)}`,
    );
    await inChunks(
      pairs(directory.memberGroups, "member_external_id"),
      (rows) => tx`INSERT INTO freeipa.directory_member_groups ${tx(rows)}`,
    );
    await inChunks(
      pairs(directory.managerUsers, "account_external_id"),
      (rows) => tx`INSERT INTO freeipa.directory_manager_users ${tx(rows)}`,
    );
    await inChunks(
      pairs(directory.managerGroups, "manager_external_id"),
      (rows) => tx`INSERT INTO freeipa.directory_manager_groups ${tx(rows)}`,
    );
    await tx`INSERT INTO freeipa.linux_identity_state (id, generation, stored_at) VALUES (true, ${generation}, now())
      ON CONFLICT (id) DO UPDATE SET generation = EXCLUDED.generation, stored_at = EXCLUDED.stored_at`;
    await tx`INSERT INTO freeipa.directory_state (id, generation, accounts_ready, sync_due)
      VALUES (true, ${generation}, ${facts.accounts !== undefined}, false)
      ON CONFLICT (id) DO UPDATE SET generation = EXCLUDED.generation, accounts_ready = EXCLUDED.accounts_ready, sync_due = false`;
    return true;
  });
};

export type LinuxIdentityPage = { identities: LinuxIdentity[]; next: string | null; storedAt: string | null };

type Row = {
  external_id: string;
  handle: string;
  // BIGINT, as text: Linux IDs reach 2^32 - 1
  uid_number: string | null;
  gid_number: string | null;
  home: string | null;
  shell: string | null;
  preserved: boolean;
};

/** One page of the identities by username, after `after`; `storedAt` is when the last sync stored them. */
export const listLinuxIdentities = async (after?: string): Promise<LinuxIdentityPage> => {
  const rows = await sql<Row[]>`
    SELECT external_id, handle, uid_number, gid_number, home, shell, preserved FROM freeipa.linux_identities
    WHERE ${after === undefined} OR handle > ${after ?? ""}
    ORDER BY handle, external_id LIMIT ${LINUX_PAGE_SIZE + 1}`;
  const [state] = await sql<{ stored_at: Date }[]>`SELECT stored_at FROM freeipa.linux_identity_state`;
  const page = rows.slice(0, LINUX_PAGE_SIZE);
  return {
    identities: page.map((row) => ({
      externalId: row.external_id,
      handle: row.handle,
      uidNumber: row.uid_number === null ? null : Number(row.uid_number),
      gidNumber: row.gid_number === null ? null : Number(row.gid_number),
      home: row.home,
      shell: row.shell,
      preserved: row.preserved,
    })),
    next: rows.length > LINUX_PAGE_SIZE ? (page.at(-1)?.handle ?? null) : null,
    storedAt: state ? state.stored_at.toISOString() : null,
  };
};
