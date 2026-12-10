import {
  ACCOUNT_SOURCE_LIMITS,
  type SourceAccount,
  SourceAccountSchema,
  SourceGroupSchema,
  SourceHandleSchema,
  type SourceIdRange,
  type SourceSyncInput,
} from "@k2b/cloud/contracts";
import { freeipa } from "@k2b/cloud/server/services";
import { getFreeIpaConfig } from "@k2b/cloud/services";

type Raw = Record<string, unknown>;

/** What a snapshot covers: the sync scope, profiles and the administrator mapping of Core's FreeIPA settings. */
export type SnapshotScope = {
  /** Accounts in at least one of these groups (also through nesting) are in scope. */
  baseGroups: string[];
  /** Members of one of these groups (also through nesting) are full users; everyone else in scope is a guest. */
  realmGroups: string[];
  /** Groups Core never receives; their members still count through the groups that contain them. */
  excludedGroups: string[];
  /** Membership in one of these groups is the account's administrator claim. */
  adminGroups: string[];
};

/**
 * How the scope classes an account by the handles of every group it belongs to (also through nesting): the snapshot,
 * the sign-in and the group writes all ask here, so they agree.
 */
export const classifyAccount = (memberOf: ReadonlySet<string>, scope: SnapshotScope) => ({
  inScope: scope.baseGroups.some((group) => memberOf.has(group)),
  profile: scope.realmGroups.some((group) => memberOf.has(group)) ? ("user" as const) : ("guest" as const),
  admin: scope.adminGroups.some((group) => memberOf.has(group)),
});

/** The raw directory lists one snapshot reads. */
export type DirectoryLists = {
  users: Raw[];
  /** Preserved (deleted but retained) users: their names stay known, they are never in scope. */
  preservedUsers: Raw[];
  groups: Raw[];
  idRanges: Raw[];
};

/** The Linux identity of a directory user, also of one outside the sync scope or preserved (deleted but retained). */
export type LinuxIdentity = {
  externalId: string;
  handle: string;
  uidNumber: number | null;
  gidNumber: number | null;
  home: string | null;
  shell: string | null;
  preserved: boolean;
};

/** A FreeIPA group with its Linux group ID, by the group's external ID. */
export type UnixGroup = { externalId: string; gidNumber: number };

/** A FreeIPA group as the application keeps it: every group of the directory, also one Core never receives. */
export type DirectoryGroup = {
  externalId: string;
  handle: string;
  description: string | null;
  gidNumber: number | null;
  /** One of the operator's excluded groups: Core never receives it, and it bridges no membership or manager right. */
  excluded: boolean;
  /** FreeIPA manages a user private group together with its account; group actions cannot edit it. */
  privateGroup?: true;
};

/** One direct relation of the directory, by external IDs: `group` names `member` as a member or a manager. */
export type DirectoryEdge = { group: string; member: string };

/**
 * The directory's groups and their direct relations, as FreeIPA stores them: no nesting resolved. Users are the
 * active directory users; a relation to an entry without its unique ID is left out.
 */
export type GroupFacts = {
  groups: DirectoryGroup[];
  memberUsers: DirectoryEdge[];
  memberGroups: DirectoryEdge[];
  managerUsers: DirectoryEdge[];
  managerGroups: DirectoryEdge[];
};

export type SourceSnapshot = Pick<SourceSyncInput, "accounts" | "groups" | "memberships"> & {
  knownNames: string[];
  idRanges: SourceIdRange[];
  /** Directory entries the contract cannot carry (for example a name with a colon); the administrator sees them. */
  skipped: { kind: "account" | "group"; name: string }[];
  /**
   * Directory users whose accounts keep waiting when Core holds them as removed: locked ones until the lock ends, and
   * ones the contract cannot carry until an administrator fixes the entry. By external ID, and by username for an
   * account Core never bound to an entry.
   */
  held: DirectoryUsers;
  /** Directory users whose account expired: they leave with the reason `expired`. */
  expired: DirectoryUsers;
  /** Every directory user's Linux identity; the application keeps them, Core never receives them. */
  linux: LinuxIdentity[];
  /**
   * The Linux group IDs of the groups Core receives. With `memberships` (also through nesting) they give a person's
   * group IDs on the network drives, as Core's FreeIPA groups give them today; excluded groups count for nobody.
   */
  unixGroups: UnixGroup[];
  /** Every directory group with its direct members and managers; the application keeps them, Core never receives them. */
  directory: GroupFacts;
};

/** Directory users by external ID, and by username for an account Core never bound to an entry. */
export type DirectoryUsers = { externalIds: string[]; handles: string[] };

export class SnapshotRefused extends Error {}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const text = (value: unknown, max: number): string => freeipa.util.str(value).slice(0, max);
const entryId = (raw: Raw): string => freeipa.util.str(raw.ipauniqueid);
const tooLarge = (part: keyof typeof ACCOUNT_SOURCE_LIMITS, size: number | string): never => {
  throw new SnapshotRefused(`FreeIPA has ${size} ${part}; one snapshot carries at most ${ACCOUNT_SOURCE_LIMITS[part]}.`);
};

/**
 * The most directory entries one snapshot can carry. Every user, preserved user and group name is a known name, so
 * their sum is bounded by `knownNames`; groups also by `groups` plus the excluded ones Core never receives.
 */
export const directoryBounds = (excludedGroups: number) => ({
  names: ACCOUNT_SOURCE_LIMITS.knownNames,
  groups: Math.min(ACCOUNT_SOURCE_LIMITS.groups + excludedGroups, ACCOUNT_SOURCE_LIMITS.knownNames),
  idRanges: ACCOUNT_SOURCE_LIMITS.idRanges,
  /**
   * Direct member and manager relations of all groups together, as the application stores them: the member lists of a
   * directory at the contract's bounds stay within its memberships, and the manager lists get as many again.
   */
  relations: 2 * ACCOUNT_SOURCE_LIMITS.memberships,
});

const RELATIONS = ["member_user", "member_group", "membermanager_user", "membermanager_group"] as const;

/**
 * Memory budget of one directory answer. Entry limits alone do not bound an answer: one group's member list can name
 * a whole oversized directory. A directory at the contract's bounds with ordinary entries (4,000 entries of a few KiB,
 * member lists within 20,000 memberships) stays well below it; a larger answer is refused while it arrives.
 */
export const DIRECTORY_RESPONSE_LIMIT_BYTES = 32 * 1024 * 1024;

const expiresOf = (raw: Raw): Date | null => freeipa.util.parseGeneralizedTime(raw.krbprincipalexpiration);
const lockedOf = (raw: Raw): boolean => freeipa.util.str(raw.nsaccountlock).toLowerCase() === "true";
const linuxOf = (raw: Raw, preserved: boolean): LinuxIdentity => ({
  externalId: entryId(raw),
  handle: freeipa.util.str(raw.uid),
  uidNumber: freeipa.util.num(raw.uidnumber),
  gidNumber: freeipa.util.num(raw.gidnumber),
  home: freeipa.util.str(raw.homedirectory) || null,
  shell: freeipa.util.str(raw.loginshell) || null,
  preserved,
});

/** A user or group ID Core can store; anything else, also root's 0, is none rather than a reason to skip the entry. */
export const posixIdOf = (value: unknown): number | null => {
  const id = freeipa.util.num(value);
  return id !== null && Number.isSafeInteger(id) && id > 0 && id <= 2 ** 31 - 1 ? id : null;
};
const posixTextOf = (value: unknown): string | null => {
  const text = freeipa.util.str(value);
  return text && text.length <= 1024 ? text : null;
};

/**
 * One directory user as an account of the source, given every group it belongs to (also through nesting):
 * `out_of_scope` outside the base groups, `skipped` when the contract cannot carry it.
 */
export const sourceAccountOf = (
  raw: Raw,
  memberOf: ReadonlySet<string>,
  scope: SnapshotScope,
): SourceAccount | "out_of_scope" | "skipped" => {
  const uid = freeipa.util.str(raw.uid);
  const classed = classifyAccount(memberOf, scope);
  if (!entryId(raw) || !classed.inScope) return "out_of_scope";
  const expires = expiresOf(raw);
  const givenName = text(raw.givenname, 500);
  const familyName = text(raw.sn, 500);
  const account = {
    externalId: entryId(raw),
    handle: uid,
    profile: classed.profile,
    givenName,
    familyName,
    displayName: text(raw.displayname, 500) || [givenName, familyName].filter(Boolean).join(" ") || uid,
    email: freeipa.util.str(raw.mail) || null,
    expiresAt: expires ? expires.toISOString() : null,
    locked: lockedOf(raw),
    admin: classed.admin,
    // Core keeps it for applications that read Linux identities, as its own FreeIPA sync did.
    posix: {
      uidNumber: posixIdOf(raw.uidnumber),
      primaryGidNumber: posixIdOf(raw.gidnumber),
      homeDirectory: posixTextOf(raw.homedirectory),
      loginShell: posixTextOf(raw.loginshell),
    },
  };
  return SourceAccountSchema.safeParse(account).success ? account : "skipped";
};

/**
 * Builds one final snapshot of the FreeIPA source from the directory lists, as observed at `now`. It refuses, rather
 * than truncates, a directory above the contract's bounds, as soon as a bound is exceeded, and a directory that uses
 * Core's reserved administrator group name. Scope and profile follow Core's FreeIPA sync: the base and realm groups,
 * resolved through nesting, and only accounts that have not expired.
 */
export const buildSourceSnapshot = (lists: DirectoryLists, scope: SnapshotScope, now: Date): SourceSnapshot => {
  const bounds = directoryBounds(scope.excludedGroups.length);
  const nameCount = lists.users.length + lists.preservedUsers.length + lists.groups.length;
  if (nameCount > bounds.names) tooLarge("knownNames", `at least ${nameCount}`);
  if (lists.groups.length > bounds.groups) tooLarge("groups", lists.groups.length);
  if (lists.idRanges.length > bounds.idRanges) tooLarge("idRanges", lists.idRanges.length);
  const relations = lists.groups.reduce((sum, raw) => sum + RELATIONS.reduce((count, key) => count + list(raw[key]).length, 0), 0);
  if (relations > bounds.relations)
    throw new SnapshotRefused(`FreeIPA has ${relations} group relations; the application keeps at most ${bounds.relations}.`);
  // Relations name groups and users: a name or ID twice would let one entry stand in for another.
  const twice = (values: string[]) => {
    const seen = new Set<string>();
    for (const value of values) {
      if (value && seen.has(value)) return value;
      seen.add(value);
    }
    return undefined;
  };
  const repeated =
    twice(lists.groups.map((raw) => freeipa.util.str(raw.cn))) ??
    twice(lists.groups.map(entryId)) ??
    twice(lists.users.map((raw) => freeipa.util.str(raw.uid))) ??
    twice(lists.users.map(entryId));
  if (repeated) throw new SnapshotRefused(`FreeIPA returned the entry ${repeated.slice(0, 64)} twice.`);

  const names = [
    ...[...lists.users, ...lists.preservedUsers].map((raw) => freeipa.util.str(raw.uid)),
    ...lists.groups.map((raw) => freeipa.util.str(raw.cn)),
  ];
  if (names.includes("cloud:admin")) throw new SnapshotRefused("FreeIPA uses the reserved name cloud:admin.");
  const knownNames = [...new Set(names.filter((name) => SourceHandleSchema.safeParse(name).success))].sort();

  const skipped: SourceSnapshot["skipped"] = [];
  const excluded = new Set(scope.excludedGroups);
  const groups = lists.groups.flatMap((raw) => {
    const handle = freeipa.util.str(raw.cn);
    if (excluded.has(handle)) return [];
    // A group the snapshot omits is deleted with its grants: one without its unique ID refuses the snapshot instead.
    if (!entryId(raw)) throw new SnapshotRefused(`FreeIPA returned the group ${handle.slice(0, 64)} without its unique ID.`);
    const group = {
      externalId: entryId(raw),
      handle,
      label: null,
      description: freeipa.util.str(raw.description).slice(0, 2000) || null,
      gidNumber: posixIdOf(raw.gidnumber),
    };
    if (SourceGroupSchema.safeParse(group).success) return [group];
    skipped.push({ kind: "group", name: handle });
    return [];
  });
  if (groups.length > ACCOUNT_SOURCE_LIMITS.groups) tooLarge("groups", groups.length);
  const groupIds = new Map(groups.map((group) => [group.handle, group.externalId]));
  // A group ID of 0 is root's: it never grants anything on a drive.
  const gidOf = (raw: Raw): number | null => {
    const gidNumber = freeipa.util.num(raw.gidnumber);
    return gidNumber !== null && Number.isSafeInteger(gidNumber) && gidNumber > 0 ? gidNumber : null;
  };
  const unixGroups = lists.groups.flatMap((raw) => {
    const externalId = groupIds.get(freeipa.util.str(raw.cn));
    const gidNumber = gidOf(raw);
    return externalId && gidNumber !== null ? [{ externalId, gidNumber }] : [];
  });

  // Groups that contain each group, directly or through nesting; a cycle ends at the first repeat. Bounded by the
  // number of groups squared, and the group count is bounded above. Scope and the admin claim see every group; the
  // memberships Core receives see no excluded group, so an excluded group also bridges nothing, as in Core's own
  // FreeIPA sync.
  const parents = new Map<string, string[]>();
  const bridged = new Map<string, string[]>();
  const directGroups = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, value: string) => {
    const values = map.get(key);
    if (values) values.push(value);
    else map.set(key, [value]);
  };
  for (const raw of lists.groups) {
    const cn = freeipa.util.str(raw.cn);
    for (const child of list(raw.member_group)) {
      add(parents, child, cn);
      if (!excluded.has(cn) && !excluded.has(child)) add(bridged, child, cn);
    }
    for (const uid of list(raw.member_user)) add(directGroups, uid, cn);
  }
  const closureOver = (edges: Map<string, string[]>) => {
    const closures = new Map<string, Set<string>>();
    return (cn: string): Set<string> => {
      const known = closures.get(cn);
      if (known) return known;
      const seen = new Set<string>([cn]);
      const queue = [cn];
      while (queue.length)
        for (const parent of edges.get(queue.shift() ?? "") ?? [])
          if (!seen.has(parent)) {
            seen.add(parent);
            queue.push(parent);
          }
      closures.set(cn, seen);
      return seen;
    };
  };
  const closure = closureOver(parents);
  const reach = closureOver(bridged);

  // One account at a time, so only in-scope results accumulate, and each bound refuses as soon as it is exceeded.
  const accounts: SourceSnapshot["accounts"] = [];
  const memberships: SourceSnapshot["memberships"] = [];
  const held: DirectoryUsers = { externalIds: [], handles: [] };
  const expired: DirectoryUsers = { externalIds: [], handles: [] };
  const name = (users: DirectoryUsers, raw: Raw) => {
    users.externalIds.push(entryId(raw));
    users.handles.push(freeipa.util.str(raw.uid));
  };
  const hold = (raw: Raw) => name(held, raw);
  for (const raw of lists.users) {
    const uid = freeipa.util.str(raw.uid);
    // Without its unique ID a user cannot be told apart from one that left: the snapshot would settle it as gone.
    if (!entryId(raw)) throw new SnapshotRefused(`FreeIPA returned the user ${uid.slice(0, 64)} without its unique ID.`);
    if (lockedOf(raw)) hold(raw);
    // An expired account is outside the scope, as in Core's own FreeIPA sync: the rule for leaving accounts settles it.
    const expires = expiresOf(raw);
    if (expires && expires <= now) {
      name(expired, raw);
      continue;
    }
    const memberOf = new Set((directGroups.get(uid) ?? []).flatMap((cn) => [...closure(cn)]));
    const account = sourceAccountOf(raw, memberOf, scope);
    if (account === "out_of_scope") continue;
    if (account === "skipped") {
      skipped.push({ kind: "account", name: uid });
      if (!lockedOf(raw)) hold(raw);
      continue;
    }
    accounts.push(account);
    if (accounts.length > ACCOUNT_SOURCE_LIMITS.accounts) tooLarge("accounts", `more than ${ACCOUNT_SOURCE_LIMITS.accounts}`);
    const granted = (directGroups.get(uid) ?? []).filter((cn) => !excluded.has(cn)).flatMap((cn) => [...reach(cn)]);
    for (const cn of new Set(granted)) {
      const group = groupIds.get(cn);
      if (!group) continue;
      memberships.push({ group, account: account.externalId });
      if (memberships.length > ACCOUNT_SOURCE_LIMITS.memberships) tooLarge("memberships", `more than ${ACCOUNT_SOURCE_LIMITS.memberships}`);
    }
  }
  const idRanges = lists.idRanges.flatMap((raw) => {
    const first = freeipa.util.num(raw.ipabaseid);
    const size = freeipa.util.num(raw.ipaidrangesize);
    return first !== null && size !== null && size > 0 ? [{ first, last: first + size - 1 }] : [];
  });
  // A preserved user without its unique ID cannot be told apart from another of the same name; it has no identity here.
  const linux = [
    ...lists.users.map((raw) => linuxOf(raw, false)),
    ...lists.preservedUsers.filter((raw) => entryId(raw) && freeipa.util.str(raw.uid)).map((raw) => linuxOf(raw, true)),
  ];
  // Every group and its direct relations, also of excluded groups and accounts out of scope: the application decides
  // members and managers from them, within `bounds.relations`. Names and IDs are unique, checked above.
  const userIds = new Map(lists.users.map((raw) => [freeipa.util.str(raw.uid), entryId(raw)]));
  // An excluded group without its unique ID cannot be told apart from another; it has no facts here.
  const directoryIds = new Map(lists.groups.filter(entryId).map((raw) => [freeipa.util.str(raw.cn), entryId(raw)]));
  const directory: GroupFacts = { groups: [], memberUsers: [], memberGroups: [], managerUsers: [], managerGroups: [] };
  for (const raw of lists.groups) {
    const handle = freeipa.util.str(raw.cn);
    const group = entryId(raw);
    if (!group) continue;
    directory.groups.push({
      externalId: group,
      handle,
      description: freeipa.util.str(raw.description).slice(0, 2000) || null,
      gidNumber: gidOf(raw),
      excluded: excluded.has(handle),
      ...(freeipa.util.str(raw.mepmanagedby) || list(raw.objectclass).some((c) => c.toLowerCase() === "mepmanagedentry")
        ? { privateGroup: true as const }
        : {}),
    });
    const relate = (names: unknown, ids: Map<string, string>, edges: DirectoryEdge[]) => {
      for (const name of new Set(list(names))) {
        const member = ids.get(name);
        if (member) edges.push({ group, member });
      }
    };
    relate(raw.member_user, userIds, directory.memberUsers);
    relate(raw.member_group, directoryIds, directory.memberGroups);
    relate(raw.membermanager_user, userIds, directory.managerUsers);
    relate(raw.membermanager_group, directoryIds, directory.managerGroups);
  }
  return { accounts, groups, memberships, knownNames, idRanges, skipped, held, expired, linux, unixGroups, directory };
};

type Call = (method: string, options: Record<string, unknown>, maxResponseBytes: number) => ReturnType<typeof freeipa.client.call>;

/**
 * Reads one list with a size limit one above what a snapshot can carry: FreeIPA marks a list it cut as truncated, so
 * an oversized directory is refused after at most `limit + 1` entries. A partial list could look like deletions; any
 * other incomplete answer fails the snapshot.
 */
const readList = async (call: Call, method: string, options: Record<string, unknown>, entity: string, limit: number) => {
  // FreeIPA reads `sizelimit: 0` as unlimited, so the limit asked is at least 1: with no room left, one entry proves
  // the list is not empty and refuses, an empty answer fits.
  if (limit < 0) throw new SnapshotRefused(`FreeIPA has more names than one snapshot carries; no room for ${entity} entries.`);
  const response = await call(method, { ...options, sizelimit: limit + 1 }, DIRECTORY_RESPONSE_LIMIT_BYTES);
  if (response.error?.kind === "too_large")
    throw new SnapshotRefused(`FreeIPA's ${entity} list is larger than ${DIRECTORY_RESPONSE_LIMIT_BYTES} bytes.`);
  if (response.error) {
    if (method === "idrange_find")
      throw new SnapshotRefused(
        "FreeIPA ID-range read failed. Allow idrange_find and visibility of all ID ranges for the service account before preview or account sync.",
      );
    throw new Error(`FreeIPA ${entity} list failed: ${response.error.message}`);
  }
  const result = response.result as { result?: unknown; truncated?: unknown } | null;
  if (!Array.isArray(result?.result)) throw new Error(`FreeIPA returned an incomplete ${entity} list`);
  if (result.result.length > limit) throw new SnapshotRefused(`FreeIPA has more ${entity} entries than one snapshot carries.`);
  if (result.truncated !== false) throw new Error(`FreeIPA returned an incomplete ${entity} list`);
  return result.result as Raw[];
};

/**
 * Reads the lists one after another, each bounded by what the earlier ones left of the snapshot's bounds, so an
 * oversized directory is refused before it is held in memory.
 */
export const readDirectoryLists = async (call: Call, excludedGroups: number): Promise<DirectoryLists> => {
  const bounds = directoryBounds(excludedGroups);
  const groups = await readList(call, "group_find", { all: true, no_members: false }, "group", bounds.groups);
  const users = await readList(call, "user_find", { all: true }, "user", bounds.names - groups.length);
  const preservedUsers = await readList(
    call,
    "user_find",
    { preserved: true, all: true },
    "preserved user",
    bounds.names - groups.length - users.length,
  );
  const idRanges = await readList(call, "idrange_find", {}, "ID range", bounds.idRanges);
  return { users, preservedUsers, groups, idRanges };
};

/** A snapshot and the rule for the accounts it leaves out. */
export type DirectoryRead = SourceSnapshot & {
  /** What happens to an account that expired or left the sync scope, from Core's FreeIPA settings. */
  transitionPolicy: Awaited<ReturnType<typeof getFreeIpaConfig>>["accountTransitionPolicy"];
};

/** Reads the directory with Core's FreeIPA connection and builds one final snapshot as of `observedAt`. Writes nothing. */
export const readSourceSnapshot = async (observedAt: string, signal?: AbortSignal): Promise<DirectoryRead> => {
  const config = await getFreeIpaConfig();
  if (!config.enabled || !config.configured) throw new SnapshotRefused("Configure and enable FreeIPA first.");
  const ipaSession = await freeipa.session.getServiceSession({
    url: config.url,
    serviceUser: config.serviceUser,
    servicePassword: config.servicePassword,
    signal,
  });
  const call: Call = (method, options, maxResponseBytes) =>
    freeipa.client.call({ url: config.url, ipaSession, method, args: [], options, signal, maxResponseBytes });
  const snapshot = buildSourceSnapshot(
    await readDirectoryLists(call, config.groupsExcluded.length),
    {
      baseGroups: config.groupsBaseSync,
      realmGroups: config.groupsBaseIpaRealm,
      excludedGroups: config.groupsExcluded,
      adminGroups: config.adminGroups,
    },
    new Date(observedAt),
  );
  return { ...snapshot, transitionPolicy: config.accountTransitionPolicy };
};
