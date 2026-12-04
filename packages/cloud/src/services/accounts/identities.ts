import type { SQLQuery } from "bun";
import { z } from "zod";
import { DEFAULT_LINUX_IDENTITY_CONFIGURATION, LinuxIdentityConfigurationSchema } from "../../contracts/posix";
import type { RequestActor, UserProfile, UserProvider } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { userFromActor } from "../../server/actor";
import { isAccountCategoryAllowed } from "../account-category-policy";
import { decryptValue } from "../settings/crypto";
import { buildMemberGroupScopeCondition } from "./group-sql";
import { adminSql } from "./identity";
import { type AccountIdentityReconciliation, readUpstreamIdentity } from "./identity-reconciliation";

export type AccountIdentityUser = {
  id: string;
  provider: UserProvider;
  username: string;
  profile: UserProfile;
  posix: { uidNumber: number; primaryGidNumber: number } | null;
};
/** `personal` marks a user's durably owned personal Linux group. */
export type AccountIdentityGroup = { id: string; provider: UserProvider; name: string; gidNumber: number | null; personal: boolean };
export type AccountIdentityPage<T> = { items: T[]; nextCursor: string | null };
/** The first people of a group by name, and how many people it holds in all (`groupPeople`). */
export type AccountIdentityGroupPeople = { people: { id: string; name: string }[]; total: number };
export type AccountIdentityAvailability = { localLinuxEnabled: boolean; freeipaEnabled: boolean };
type InventoryFilter = { provider: UserProvider; after?: string; id?: string; name?: string };

export class AccountIdentityError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: 400 | 401 | 403 = 403,
  ) {
    super(code);
  }
}

// The same bounded page size as Linux identity administration.
const PAGE_SIZE = 50;
const cursorSchema = z.uuid();
const positiveId = (value: number | null): value is number => Number.isSafeInteger(value) && value !== null && value > 0;
type UserRow = {
  id: string;
  provider: UserProvider;
  uid: string;
  profile: UserProfile;
  effective_admin: boolean;
  status: string;
  expired: boolean;
  managed_by: UserProvider | null;
  uid_number: number | null;
  primary_gid_number: number | null;
};
const projectUser = (row: UserRow): AccountIdentityUser => ({
  id: row.id,
  provider: row.provider,
  username: row.uid,
  profile: row.profile,
  posix:
    row.managed_by === row.provider && positiveId(row.uid_number) && positiveId(row.primary_gid_number)
      ? { uidNumber: row.uid_number, primaryGidNumber: row.primary_gid_number }
      : null,
});
const page = <T extends { id: string }>(rows: T[]): AccountIdentityPage<T> => ({
  items: rows.slice(0, PAGE_SIZE),
  nextCursor: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1]!.id : null,
});
const groupIdSchema = z.uuid();
/** People `groupPeople` names at most: faces beside a group, never its list of members. */
export const GROUP_PEOPLE_PREVIEW = 8;
const cursor = (after?: string): string | null => {
  if (after !== undefined && !cursorSchema.safeParse(after).success) throw new AccountIdentityError("invalid_cursor", 400);
  return after ?? null;
};

/** Server-side identity reads. Authentication and application resource authorization remain caller-owned. */
export const createAccountIdentityService = (injectedDb?: typeof sql, upstreamIdentity = readUpstreamIdentity) => {
  const db = () => injectedDb ?? sql;
  const setting = async (key: string, fallback: unknown): Promise<unknown> => {
    const [row] = await db()<{ value: string }[]>`SELECT value FROM settings.entries WHERE key = ${key}`;
    return row ? decryptValue(row.value) : fallback;
  };
  const availability = async (): Promise<AccountIdentityAvailability> => {
    const [raw, ipa] = await Promise.all([
      setting("linux.identity_config", DEFAULT_LINUX_IDENTITY_CONFIGURATION),
      setting("freeipa.enable", false),
    ]);
    try {
      const config = LinuxIdentityConfigurationSchema.parse(typeof raw === "string" ? JSON.parse(raw) : raw);
      if (typeof ipa !== "boolean") throw new Error("Invalid FreeIPA state");
      return { localLinuxEnabled: config.enabled, freeipaEnabled: ipa };
    } catch {
      throw new AccountIdentityError("invalid_identity_configuration");
    }
  };
  const userRows = (filter: SQLQuery) => db()<UserRow[]>`
    SELECT u.id, u.provider, u.uid, u.profile, u.status, ${adminSql("u")} AS effective_admin,
      (u.account_expires IS NOT NULL AND u.account_expires <= now()) AS expired,
      p.managed_by, p.uid_number, p.primary_gid_number
    FROM auth.users u LEFT JOIN auth.user_posix p ON p.user_id = u.id
    WHERE ${filter}
    ORDER BY u.id LIMIT ${PAGE_SIZE + 1}
  `;
  const requireUser = async (actor: RequestActor) => {
    const supplied = userFromActor(actor);
    if (!supplied) throw new AccountIdentityError("user_required", 401);
    const [row] = await userRows(sql`u.id = ${supplied.id}::uuid`);
    if (
      !row ||
      row.status !== "active" ||
      row.expired ||
      row.provider !== supplied.provider ||
      row.uid !== supplied.uid ||
      row.profile !== supplied.profile
    )
      throw new AccountIdentityError("identity_unavailable");
    if (!(await isAccountCategoryAllowed(row, db()))) throw new AccountIdentityError("identity_unavailable");
    const state = await availability();
    if (row.provider === "ipa" && !state.freeipaEnabled) throw new AccountIdentityError("identity_unavailable");
    return { row, state, supplied };
  };
  const requireAdmin = async (actor: RequestActor) => {
    const current = await requireUser(actor);
    if (!current.supplied.roles.includes("admin")) throw new AccountIdentityError("admin_required");
    if (!current.row.effective_admin) throw new AccountIdentityError("admin_required");
    return current;
  };
  const groupRows = async (filter: SQLQuery) => {
    const rows = await db()<{ id: string; provider: UserProvider; name: string; gid_number: number | null; personal: boolean }[]>`
      SELECT g.id, g.provider, g.name, g.gid_number,
        EXISTS(SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id) AS personal
      FROM auth.groups g
      WHERE ${filter} ORDER BY g.id LIMIT ${PAGE_SIZE + 1}
    `;
    return rows.map(
      (row): AccountIdentityGroup => ({
        id: row.id,
        provider: row.provider,
        name: row.name,
        gidNumber: positiveId(row.gid_number) ? row.gid_number : null,
        personal: row.personal,
      }),
    );
  };
  async function inventory(
    actor: RequestActor,
    options: InventoryFilter & { kind: "users" },
  ): Promise<AccountIdentityPage<AccountIdentityUser>>;
  async function inventory(
    actor: RequestActor,
    options: InventoryFilter & { kind: "groups" },
  ): Promise<AccountIdentityPage<AccountIdentityGroup>>;
  async function inventory(actor: RequestActor, options: InventoryFilter & { kind: "users" | "groups" }) {
    await requireAdmin(actor);
    const after = cursor(options.after);
    const id = cursor(options.id);
    const name = options.name ?? null;
    if (options.provider !== "local" && options.provider !== "ipa") throw new AccountIdentityError("invalid_provider", 400);
    if (options.kind === "users") {
      return page(
        (
          await userRows(sql`u.provider = ${options.provider} AND (${after}::uuid IS NULL OR u.id > ${after}::uuid)
        AND (${id}::uuid IS NULL OR u.id = ${id}::uuid) AND (${name}::text IS NULL OR u.uid = ${name})`)
        ).map(projectUser),
      );
    }
    if (options.kind !== "groups") throw new AccountIdentityError("invalid_inventory_kind", 400);
    return page(
      await groupRows(sql`g.provider = ${options.provider} AND (${after}::uuid IS NULL OR g.id > ${after}::uuid)
      AND (${id}::uuid IS NULL OR g.id = ${id}::uuid) AND (${name}::text IS NULL OR g.name = ${name})`),
    );
  }
  const readLocalIdentity = async (input: {
    kind: "users" | "groups";
    name: string;
    identityId?: string;
  }): Promise<AccountIdentityReconciliation> => {
    if (input.kind === "users") {
      const rows = await userRows(sql`(u.provider = 'local' AND u.uid = ${input.name}) OR u.id = ${input.identityId ?? null}::uuid`);
      const expected = rows.find((row) => row.id === input.identityId);
      if (expected && (expected.provider !== "local" || expected.uid !== input.name))
        return { state: "unknown", reason: "identity_conflict" };
      const matches = rows.filter((row) => row.provider === "local" && row.uid === input.name);
      if (!matches.length) return { state: "absent" };
      if (matches.length !== 1) return { state: "unknown", reason: "invalid_response" };
      const current = projectUser(matches[0]!);
      return {
        state: "present",
        identity: {
          id: current.id,
          name: current.username,
          uidNumber: current.posix?.uidNumber ?? null,
          gidNumber: current.posix?.primaryGidNumber ?? null,
        },
        eligible: current.profile === "user",
      };
    }
    const [ownership] = await db()<{ personal: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM auth.personal_groups p
      WHERE (${input.identityId ?? null}::uuid IS NOT NULL AND p.group_id = ${input.identityId ?? null}::uuid)
         OR (${input.identityId ?? null}::uuid IS NULL AND p.group_name = ${input.name})
    ) AS personal`;
    const personal = ownership?.personal === true;
    const rows = await groupRows(sql`(g.provider = 'local' AND g.name = ${input.name}) OR g.id = ${input.identityId ?? null}::uuid`);
    const expected = rows.find((row) => row.id === input.identityId);
    if (expected && (expected.provider !== "local" || expected.name !== input.name))
      return { state: "unknown", reason: "identity_conflict" };
    const matches = rows.filter((row) => row.provider === "local" && row.name === input.name);
    if (!matches.length) return personal ? { state: "absent", personal: true } : { state: "absent" };
    if (matches.length !== 1) return { state: "unknown", reason: "invalid_response" };
    const current = matches[0]!;
    return {
      state: "present",
      identity: { id: current.id, name: current.name, uidNumber: null, gidNumber: current.gidNumber },
      eligible: current.gidNumber !== null,
      ...(personal ? { personal: true } : {}),
    };
  };
  const validateLookup = (input: { kind: "users" | "groups"; name: string }) => {
    if ((input.kind !== "users" && input.kind !== "groups") || typeof input.name !== "string" || !input.name || input.name.includes("\0"))
      throw new AccountIdentityError("invalid_identity_lookup", 400);
  };
  const reconcileIdentity = async (
    input: { kind: "users" | "groups"; provider: UserProvider; name: string; identityId?: string; signal?: AbortSignal },
    state: AccountIdentityAvailability,
  ): Promise<AccountIdentityReconciliation> => {
    validateLookup(input);
    if (input.provider !== "local" && input.provider !== "ipa") throw new AccountIdentityError("invalid_identity_lookup", 400);
    if (input.identityId !== undefined) cursor(input.identityId);
    if (input.signal?.aborted) return { state: "unknown", reason: "provider_unavailable" };
    if (input.provider === "ipa") {
      if (!state.freeipaEnabled) return { state: "unknown", reason: "provider_disabled" };
      return upstreamIdentity(input);
    }
    const result = await readLocalIdentity(input);
    return input.signal?.aborted ? { state: "unknown", reason: "provider_unavailable" } : result;
  };
  return {
    /** Trusted application provisioning only; no profile, grants, credentials, or administrator impersonation. */
    async provisioningUsers(input: { provider?: UserProvider; id?: string; after?: string }) {
      if (input.provider !== undefined && input.provider !== "local" && input.provider !== "ipa")
        throw new AccountIdentityError("invalid_provider", 400);
      const id = cursor(input.id);
      const after = cursor(input.after);
      const state = await availability();
      const [localAllowed, ipaAllowed] = await Promise.all([
        isAccountCategoryAllowed({ provider: "local", profile: "user" }, db()),
        isAccountCategoryAllowed({ provider: "ipa", profile: "user" }, db()),
      ]);
      const rows = await db()<
        {
          id: string;
          provider: UserProvider;
          uid: string;
          managed_by: UserProvider | null;
          uid_number: number | null;
          primary_gid_number: number | null;
        }[]
      >`SELECT u.id,u.provider,u.uid,p.managed_by,p.uid_number,p.primary_gid_number
        FROM auth.users u LEFT JOIN auth.user_posix p ON p.user_id=u.id
        WHERE u.provider IN ('local','ipa') AND (${input.provider ?? null}::text IS NULL OR u.provider=${input.provider ?? null})
          AND u.profile='user'
          AND (u.account_expires IS NULL OR u.account_expires>now())
          AND (${id}::uuid IS NULL OR u.id=${id}::uuid)
          AND (${after}::uuid IS NULL OR u.id>${after}::uuid)
        ORDER BY u.id LIMIT ${PAGE_SIZE + 1}`;
      const source = page(rows);
      const items = source.items
        .filter((row) => (row.provider === "local" ? localAllowed : ipaAllowed && state.freeipaEnabled))
        .map((row) => ({
          id: row.id,
          provider: row.provider,
          username: row.uid,
          posix:
            row.managed_by === row.provider && positiveId(row.uid_number) && positiveId(row.primary_gid_number)
              ? { uidNumber: row.uid_number, primaryGidNumber: row.primary_gid_number }
              : null,
        }));
      return { items, nextCursor: source.nextCursor, availability: state };
    },
    async reconcile(
      actor: RequestActor,
      input: { kind: "users" | "groups"; provider: UserProvider; name: string; identityId?: string; signal?: AbortSignal },
    ): Promise<AccountIdentityReconciliation> {
      const { state } = await requireAdmin(actor);
      return reconcileIdentity(input, state);
    },
    /** Trusted provisioning services use the same live identity check as administrator provisioning. */
    async provisioningIdentity(input: { kind: "users"; provider: UserProvider; name: string; identityId: string; signal?: AbortSignal }) {
      return reconcileIdentity(input, await availability());
    },
    /** Trusted application jobs only; this read does not authorize an HTTP caller or a filesystem mutation. */
    async localLifecycle(input: { kind: "users" | "groups"; identityId: string; name: string }) {
      validateLookup(input);
      cursor(input.identityId);
      const { localLinuxEnabled } = await availability();
      return { localLinuxEnabled, identity: await readLocalIdentity(input) };
    },
    async self(actor: RequestActor) {
      const { row, state } = await requireUser(actor);
      return { user: projectUser(row), availability: state };
    },
    async groups(actor: RequestActor, options: { after?: string } = {}): Promise<AccountIdentityPage<AccountIdentityGroup>> {
      const { row, state } = await requireUser(actor);
      const after = cursor(options.after);
      return page(
        await groupRows(sql`
        (${after}::uuid IS NULL OR g.id > ${after}::uuid)
        AND (g.provider = 'local' OR ${state.freeipaEnabled})
        AND ${buildMemberGroupScopeCondition({ userId: row.id, groupProvider: sql`g.provider` })}
      `),
      );
    },
    /**
     * How many people belong to each of the given groups, members of nested groups of the same provider counted once;
     * an expired account does not count.
     * Only groups the actor belongs to themselves are counted; any other group is left out, so a count never tells
     * about a group the actor is not in. Counts only, no names. At most `PAGE_SIZE` groups per call.
     */
    async groupMemberCounts(actor: RequestActor, groupIds: readonly string[]): Promise<{ groupId: string; members: number }[]> {
      const { row, state } = await requireUser(actor);
      if (groupIds.length > PAGE_SIZE) throw new AccountIdentityError("too_many_groups", 400);
      if (!groupIds.every((id) => groupIdSchema.safeParse(id).success)) throw new AccountIdentityError("invalid_group_id", 400);
      const ids = [...new Set(groupIds)];
      if (!ids.length) return [];
      const rows = await db()<{ group_id: string; members: number }[]>`
        WITH RECURSIVE wanted AS (
          SELECT g.id AS root_id, g.id AS group_id, g.provider
          FROM auth.groups g
          WHERE g.id = ANY(${ids}::uuid[])
            AND (g.provider = 'local' OR ${state.freeipaEnabled})
            AND ${buildMemberGroupScopeCondition({ userId: row.id, groupProvider: sql`g.provider` })}
          UNION
          SELECT w.root_id, gg.child_group_id, w.provider
          FROM wanted w
          JOIN auth.group_groups_v2 gg ON gg.parent_group_id = w.group_id
          JOIN auth.groups child ON child.id = gg.child_group_id
          WHERE child.provider = w.provider
        )
        SELECT w.root_id AS group_id, count(DISTINCT ug.user_id)::integer AS members
        FROM wanted w JOIN auth.user_groups_v2 ug ON ug.group_id = w.group_id
        JOIN auth.users u ON u.id = ug.user_id AND (u.account_expires IS NULL OR u.account_expires > now())
        GROUP BY w.root_id
      `;
      return rows.map((value) => ({ groupId: value.group_id, members: value.members }));
    },
    /**
     * The first people of a group the actor belongs to, by name, and how many people it holds in all, for faces beside
     * the group (such as its storage), named as everywhere (the display name, else the username; never a mail address):
     * members of nested groups of the same provider once, an expired account not at all. The people and their total
     * are one statement however large the group; the whole call costs the same few as every read of this service. Only a group the actor belongs to answers; any other is `null`, so
     * it never tells about a group the actor is not in, not even that it is empty. At most `GROUP_PEOPLE_PREVIEW`
     * people; an ID that is not a UUID fails with `invalid_group_id`.
     */
    async groupPeople(actor: RequestActor, groupId: string, limit = GROUP_PEOPLE_PREVIEW): Promise<AccountIdentityGroupPeople | null> {
      const { row, state } = await requireUser(actor);
      if (!groupIdSchema.safeParse(groupId).success) throw new AccountIdentityError("invalid_group_id", 400);
      const take = Math.max(0, Math.min(Math.trunc(limit), GROUP_PEOPLE_PREVIEW));
      const [found] = await db()<{ known: boolean; total: number; people: AccountIdentityGroupPeople["people"] }[]>`
        WITH RECURSIVE wanted AS (
          SELECT g.id AS group_id, g.provider
          FROM auth.groups g
          WHERE g.id = ${groupId}::uuid
            AND (g.provider = 'local' OR ${state.freeipaEnabled})
            AND ${buildMemberGroupScopeCondition({ userId: row.id, groupProvider: sql`g.provider` })}
          UNION
          SELECT gg.child_group_id, w.provider
          FROM wanted w
          JOIN auth.group_groups_v2 gg ON gg.parent_group_id = w.group_id
          JOIN auth.groups child ON child.id = gg.child_group_id
          WHERE child.provider = w.provider
        ), members AS (
          -- the name the platform shows everywhere (as resolveDisplayNames): never a mail address
          SELECT DISTINCT u.id, COALESCE(NULLIF(u.display_name, ''), u.uid) AS name
          FROM wanted w JOIN auth.user_groups_v2 ug ON ug.group_id = w.group_id
          JOIN auth.users u ON u.id = ug.user_id AND (u.account_expires IS NULL OR u.account_expires > now())
        )
        SELECT EXISTS (SELECT 1 FROM wanted) AS known, (SELECT count(*)::integer FROM members) AS total,
          COALESCE((
            SELECT json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY lower(p.name), p.id)
            FROM (SELECT id, name FROM members ORDER BY lower(name), id LIMIT ${take}) p
          ), '[]'::json) AS people
      `;
      return found?.known ? { people: found.people, total: found.total } : null;
    },
    inventory,
  };
};

export const accountIdentities = createAccountIdentityService();
