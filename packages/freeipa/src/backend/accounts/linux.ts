import { sql } from "@k2b/cloud";
import type { LinuxIdentity } from "./snapshot";

/** Rows per insert: seven values each, well below Postgres' 65,535 parameters of one statement. */
const ROWS_PER_INSERT = 1_000;

/** Identities per page of the administrators' list. */
export const LINUX_PAGE_SIZE = 100;

/**
 * Replaces the Linux identities with those of the snapshot of `generation`, after Core applied it. Runs one after
 * another; a run that ends after a newer one keeps nothing, so an older directory never replaces a newer one.
 */
export const storeLinuxIdentities = async (generation: number, identities: LinuxIdentity[]): Promise<void> => {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('freeipa.linux_identities'))`;
    const [stored] = await tx<{ generation: string }[]>`SELECT generation::text FROM freeipa.linux_identity_state`;
    if (stored && BigInt(stored.generation) > BigInt(generation)) return;
    await tx`DELETE FROM freeipa.linux_identities`;
    for (let start = 0; start < identities.length; start += ROWS_PER_INSERT) {
      const rows = identities.slice(start, start + ROWS_PER_INSERT).map((identity) => ({
        external_id: identity.externalId,
        handle: identity.handle,
        uid_number: identity.uidNumber,
        gid_number: identity.gidNumber,
        home: identity.home,
        shell: identity.shell,
        preserved: identity.preserved,
      }));
      await tx`INSERT INTO freeipa.linux_identities ${tx(rows)}`;
    }
    await tx`INSERT INTO freeipa.linux_identity_state (id, generation, stored_at) VALUES (true, ${generation}, now())
      ON CONFLICT (id) DO UPDATE SET generation = EXCLUDED.generation, stored_at = EXCLUDED.stored_at`;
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
