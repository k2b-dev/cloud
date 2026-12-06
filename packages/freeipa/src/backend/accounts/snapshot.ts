import {
  ACCOUNT_SOURCE_LIMITS,
  SourceAccountSchema,
  SourceGroupSchema,
  SourceHandleSchema,
  type SourceIdRange,
  type SourceSyncInput,
} from "@k2b/cloud/contracts";
import { freeipa } from "@k2b/cloud/server/services";
import { getFreeIpaConfig } from "@k2b/cloud/services";

type Raw = Record<string, unknown>;

/** What a snapshot covers: the sync scope and the administrator mapping of Core's FreeIPA settings. */
export type SnapshotScope = {
  /** Accounts in at least one of these groups (also through nesting) are in scope. */
  baseGroups: string[];
  /** Groups Core never receives; their members still count through the groups that contain them. */
  excludedGroups: string[];
  /** Membership in one of these groups is the account's administrator claim. */
  adminGroups: string[];
};

/** The raw directory lists one snapshot reads. */
export type DirectoryLists = {
  users: Raw[];
  /** Preserved (deleted but retained) users: their names stay known, they are never in scope. */
  preservedUsers: Raw[];
  groups: Raw[];
  idRanges: Raw[];
};

export type SourceSnapshot = Pick<SourceSyncInput, "accounts" | "groups" | "memberships"> & {
  knownNames: string[];
  idRanges: SourceIdRange[];
  /** Directory entries the contract cannot carry (for example a name with a colon); the administrator sees them. */
  skipped: { kind: "account" | "group"; name: string }[];
};

export class SnapshotRefused extends Error {}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const text = (value: unknown, max: number): string => freeipa.util.str(value).slice(0, max);
const entryId = (raw: Raw): string => freeipa.util.str(raw.ipauniqueid);

/** Groups that contain each group, directly or through nesting; a cycle in the directory ends at the first repeat. */
const ancestors = (groups: Raw[]): Map<string, Set<string>> => {
  const parents = new Map<string, string[]>();
  for (const group of groups)
    for (const child of list(group.member_group)) parents.set(child, [...(parents.get(child) ?? []), freeipa.util.str(group.cn)]);
  const closure = new Map<string, Set<string>>();
  for (const group of groups) {
    const cn = freeipa.util.str(group.cn);
    const seen = new Set<string>([cn]);
    const queue = [cn];
    while (queue.length)
      for (const parent of parents.get(queue.shift()!) ?? []) if (!seen.has(parent)) queue.push(parent), seen.add(parent);
    closure.set(cn, seen);
  }
  return closure;
};

/**
 * Builds one final snapshot of the FreeIPA source from the directory lists. It refuses, rather than truncates,
 * a directory above the contract's bounds, and a directory that uses Core's reserved administrator group name.
 */
export const buildSourceSnapshot = (lists: DirectoryLists, scope: SnapshotScope): SourceSnapshot => {
  const names = [...lists.users, ...lists.preservedUsers, ...lists.groups].flatMap((raw) => [
    freeipa.util.str(raw.uid),
    freeipa.util.str(raw.cn),
  ]);
  if (names.includes("cloud:admin")) throw new SnapshotRefused("FreeIPA uses the reserved name cloud:admin.");

  const closure = ancestors(lists.groups);
  const effective = new Map<string, Set<string>>();
  for (const group of lists.groups)
    for (const uid of list(group.member_user))
      for (const cn of closure.get(freeipa.util.str(group.cn)) ?? []) effective.set(uid, (effective.get(uid) ?? new Set()).add(cn));

  const excluded = new Set(scope.excludedGroups);
  const skipped: SourceSnapshot["skipped"] = [];
  const valid = <T>(kind: "account" | "group", name: string, entry: T, schema: { safeParse: (value: unknown) => { success: boolean } }) => {
    if (schema.safeParse(entry).success) return [entry];
    skipped.push({ kind, name });
    return [];
  };
  const groups = lists.groups
    .filter((raw) => !excluded.has(freeipa.util.str(raw.cn)) && entryId(raw))
    .map((raw) => ({
      externalId: entryId(raw),
      handle: freeipa.util.str(raw.cn),
      label: null,
      description: freeipa.util.str(raw.description).slice(0, 2000) || null,
    }))
    .flatMap((group) => valid("group", group.handle, group, SourceGroupSchema));
  const groupIds = new Map(groups.map((group) => [group.handle, group.externalId]));

  const inScope = lists.users.filter((raw) => {
    const memberOf = effective.get(freeipa.util.str(raw.uid));
    return entryId(raw) && scope.baseGroups.some((group) => memberOf?.has(group));
  });
  const accounts = inScope.flatMap((raw) => {
    const uid = freeipa.util.str(raw.uid);
    const givenName = text(raw.givenname, 500);
    const familyName = text(raw.sn, 500);
    const expires = freeipa.util.parseGeneralizedTime(raw.krbprincipalexpiration);
    const memberOf = effective.get(uid) ?? new Set<string>();
    const account = {
      externalId: entryId(raw),
      handle: uid,
      profile: "user" as const,
      givenName,
      familyName,
      displayName: text(raw.displayname, 500) || [givenName, familyName].filter(Boolean).join(" ") || uid,
      email: freeipa.util.str(raw.mail) || null,
      expiresAt: expires ? expires.toISOString() : null,
      locked: freeipa.util.str(raw.nsaccountlock).toLowerCase() === "true",
      admin: scope.adminGroups.some((group) => memberOf.has(group)),
    };
    return valid("account", uid, account, SourceAccountSchema);
  });
  const accountIds = new Set(accounts.map((account) => account.externalId));
  const memberships = inScope
    .filter((raw) => accountIds.has(entryId(raw)))
    .flatMap((raw) =>
      [...(effective.get(freeipa.util.str(raw.uid)) ?? [])].flatMap((cn) => {
        const group = groupIds.get(cn);
        return group ? [{ group, account: entryId(raw) }] : [];
      }),
    );
  const knownNames = [...new Set(names.filter((name) => SourceHandleSchema.safeParse(name).success))].sort();
  const idRanges = lists.idRanges.flatMap((raw) => {
    const first = freeipa.util.num(raw.ipabaseid);
    const size = freeipa.util.num(raw.ipaidrangesize);
    return first !== null && size !== null && size > 0 ? [{ first, last: first + size - 1 }] : [];
  });

  const sizes = {
    accounts: accounts.length,
    groups: groups.length,
    memberships: memberships.length,
    knownNames: knownNames.length,
    idRanges: idRanges.length,
  };
  for (const [part, size] of Object.entries(sizes))
    if (size > ACCOUNT_SOURCE_LIMITS[part as keyof typeof ACCOUNT_SOURCE_LIMITS])
      throw new SnapshotRefused(
        `FreeIPA has ${size} ${part}; one snapshot carries at most ${ACCOUNT_SOURCE_LIMITS[part as keyof typeof ACCOUNT_SOURCE_LIMITS]}.`,
      );
  return { accounts, groups, memberships, knownNames, idRanges, skipped };
};

/** A partial list could look like deletions; every list must be complete or the snapshot fails. */
const complete = (response: Awaited<ReturnType<typeof freeipa.client.call>>, entity: string): Raw[] => {
  if (response.error) throw new Error(`FreeIPA ${entity} list failed: ${response.error.message}`);
  const result = response.result as { result?: unknown; truncated?: unknown } | null;
  if (!Array.isArray(result?.result) || result.truncated !== false) throw new Error(`FreeIPA returned an incomplete ${entity} list`);
  return result.result as Raw[];
};

/** Reads the directory with Core's FreeIPA connection and builds one final snapshot. Writes nothing. */
export const readSourceSnapshot = async (signal?: AbortSignal): Promise<SourceSnapshot> => {
  const config = await getFreeIpaConfig();
  if (!config.enabled || !config.configured) throw new SnapshotRefused("Configure and enable FreeIPA first.");
  const ipaSession = await freeipa.session.getServiceSession({
    url: config.url,
    serviceUser: config.serviceUser,
    servicePassword: config.servicePassword,
    signal,
  });
  const call = (method: string, options: Record<string, unknown>) =>
    freeipa.client.call({ url: config.url, ipaSession, method, args: [], options: { sizelimit: 0, ...options }, signal });
  const [users, preservedUsers, groups, idRanges] = await Promise.all([
    call("user_find", { all: true }),
    call("user_find", { preserved: true }),
    call("group_find", { all: true, no_members: false }),
    call("idrange_find", {}),
  ]);
  return buildSourceSnapshot(
    {
      users: complete(users, "user"),
      preservedUsers: complete(preservedUsers, "preserved user"),
      groups: complete(groups, "group"),
      idRanges: complete(idRanges, "ID range"),
    },
    { baseGroups: config.groupsBaseSync, excludedGroups: config.groupsExcluded, adminGroups: config.adminGroups },
  );
};
