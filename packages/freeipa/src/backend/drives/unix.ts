import { sql } from "@k2b/cloud";
import { accountSource } from "@k2b/cloud/services";

/**
 * Who a person is on the network drives: their Linux user ID and every group ID that grants them access, as Files
 * computes it today from Core's FreeIPA data: the primary group, and the group ID of every FreeIPA group the person
 * belongs to, also through nesting.
 */
export type UnixIdentity = { uid: number; gids: Set<number> };

/**
 * Why the drives stay closed for a person. `not_owner`: this application does not own the accounts yet (before the
 * operator's switch), so Files still serves the drives; `not_freeipa`: the account is not one of this source;
 * `no_identity`: no applied sync gave it a usable Linux identity (none, root's, or a preserved entry);
 * `unavailable`: Core could not answer.
 */
export type DrivesClosed = "not_owner" | "not_freeipa" | "no_identity" | "unavailable";

type IdentityRow = { uid_number: string | null; gid_number: string | null; gids: string[] };

export type UnixDeps = {
  source: Pick<typeof accountSource, "externalIdOf">;
  read: (externalId: string) => Promise<IdentityRow | null>;
};

/** A Linux ID that may act on a drive: a whole number above 0, as 0 is root's. IDs reach 2^32 - 1, so they come as text. */
const positive = (value: string | null | undefined): number | null => {
  const number = value === null || value === undefined ? Number.NaN : Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

/** The identity of one directory user as the last applied sync stored it; a preserved entry has none. */
export const readUnixIdentity = async (externalId: string): Promise<IdentityRow | null> => {
  const [row] = await sql<IdentityRow[]>`
    SELECT i.uid_number::text, i.gid_number::text,
      ARRAY(
        SELECT g.gid_number::text FROM freeipa.unix_memberships m
        JOIN freeipa.unix_groups g ON g.external_id = m.group_external_id
        WHERE m.account_external_id = i.external_id ORDER BY g.gid_number
      ) AS gids
    FROM freeipa.linux_identities i
    WHERE i.external_id = ${externalId} AND NOT i.preserved`;
  return row ?? null;
};

const defaults: UnixDeps = { source: accountSource, read: readUnixIdentity };

/**
 * The Unix identity of the signed-in person, by their Core account. It is the gate of every drive path a person
 * uses: the drives open only while this application owns the accounts and its sync stored the person's identity, so
 * before the switch nothing here doubles what Files serves. One read in Core and one here, no write.
 */
export type IdentityAnswer = { ok: true; data: UnixIdentity } | { ok: false; error: DrivesClosed };
const closed = (error: DrivesClosed): IdentityAnswer => ({ ok: false, error });

export const unixIdentityOf = async (account: string, deps: UnixDeps = defaults): Promise<IdentityAnswer> => {
  const bound = await deps.source.externalIdOf({ account });
  if (!bound.ok) return closed("unavailable");
  if (!bound.data.owned) return closed("not_owner");
  if (!bound.data.externalId) return closed("not_freeipa");
  const row = await deps.read(bound.data.externalId);
  const uid = positive(row?.uid_number);
  const gid = positive(row?.gid_number);
  if (!row || uid === null || gid === null) return closed("no_identity");
  const groups = row.gids.map(positive).filter((value): value is number => value !== null);
  return { ok: true, data: { uid, gids: new Set([gid, ...groups]) } };
};

/** The parts of a Filegate node and its ACL that decide access. */
export type Owned = { uid: number; gid: number };
export type AclEntry = { tag: string; id?: number; permissions: string };

const bits = (permissions: string) =>
  (permissions[0] === "r" ? 4 : 0) | (permissions[1] === "w" ? 2 : 0) | (permissions[2] === "x" ? 1 : 0);

/**
 * Whether `identity` has the `required` rights (4 read, 2 write, 1 execute, combined) on `node`: POSIX ACL owner, then
 * named user, then a matching group, then other; no root bypass. As Files checks it today.
 */
export const permits = (node: Owned, acl: { entries: AclEntry[] }, identity: UnixIdentity, required: number): boolean => {
  const entry = (tag: string) => acl.entries.find((item) => item.tag === tag);
  const mask = bits(entry("mask")?.permissions ?? "rwx");
  let allowed: number;
  if (node.uid === identity.uid) allowed = bits(entry("owner")?.permissions ?? "---");
  else {
    const user = acl.entries.find((item) => item.tag === "user" && item.id === identity.uid);
    if (user) allowed = bits(user.permissions) & mask;
    else {
      const groups = acl.entries.filter(
        (item) =>
          (item.tag === "owningGroup" && identity.gids.has(node.gid)) ||
          (item.tag === "group" && item.id !== undefined && identity.gids.has(item.id)),
      );
      if (groups.length) return groups.some((group) => (bits(group.permissions) & mask & required) === required);
      allowed = bits(entry("other")?.permissions ?? "---");
    }
  }
  return (allowed & required) === required;
};
