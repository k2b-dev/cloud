import { remoteAdminMutation } from "./admin-remote";
import { setAccountAdmin } from "./admins";

export { setAccountLocked as setLocked } from "./admins";

import type { SQL } from "bun";
import type {
  BaseGroup,
  BaseUser,
  MutationResult,
  PaginationResponse,
  Role,
  User,
  UserProfile,
  UserProvider,
} from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { createAuthLoginUrl } from "../../shared/redirect";
import { isAccountCategoryAllowed } from "../account-category-policy";
import type { AuditActor } from "../audit";
import { getFreeIpaConfig } from "../freeipa-config";
import { getServiceIpaSession } from "../ipa/service-account";
import { toPgTextArray, toPgUuidArray } from "../postgres";
import { providers } from "../providers";
import { session } from "../session";
import * as settings from "../settings";
import { buildRoles } from "./authz";
import { buildBaseUser, resolveProviderProfile } from "./base-user";
import { findAccountsByEmail } from "./email-write";
import { managedGroupIdsSubquery, managedGroupsNamesSubquery, recursiveGroupIdsSubquery, recursiveUserGroupsSubquery } from "./group-sql";
import { adminSql, type EmergencyIdentityRow, hasReservedEmergencyUid } from "./identity";
import { buildIpaUserData, emptyIpaUserData, userIpaDataColumns, userIpaDataJoin } from "./ipa-data";
import {
  canPersistStoredAdmin,
  getDefaultAccountExpiry,
  parseManualAccountExpiry,
  resolveAccountExpires,
  resolveTargetAccountExpiry,
} from "./model";
import type { AccountsNotificationSender } from "./notification-sender";
import { transitionIpaUserToLocal } from "./switching";

export { clearAvatar, getAvatar, getAvatarState, parseAvatarDataUrl, setAvatar, updateAvatar } from "./avatar";
export { hasInstallationAdminInTransaction } from "./installation-admin";

type DbRow = Record<string, unknown>;
type UserMutationTarget = BaseUser & { accountExpires: string | null; storedAdmin: boolean; emergency_admin: boolean };

type CreateUserData = {
  provider: UserProvider;
  profile: UserProfile;
  admin?: boolean;
  /** Optional only for local full accounts while `user.local_email_optional` is on. */
  email?: string | null;
  givenname: string;
  sn: string;
  displayName?: string;
  autoSendNotification?: boolean;
  requestId?: string;
  accountExpires?: string | null;
  /** Local accounts: Core groups it stands in from the start, in the same transaction. */
  groupIds?: readonly string[];
};

type UpdateUserData = {
  givenname?: string;
  sn?: string;
  displayName?: string;
  /** `null` removes the address of a local account when its policy allows that. */
  mail?: string | null;
  ipa?: {
    phone?: string;
    address?: {
      street?: string;
      postalCode?: string;
      city?: string;
      state?: string;
    };
    sshPublicKeys?: string[];
  };
};

const buildUserMutationTarget = (row: DbRow): UserMutationTarget => ({
  ...buildBaseUser(row),
  accountExpires: resolveAccountExpires(row)?.toISOString() ?? null,
  storedAdmin: Boolean(row.is_admin),
  emergency_admin: row.emergency_admin === true,
});

const pgArrayLiteralToStrings = (value: string): string[] => {
  if (value === "{}") return [];
  if (!value.startsWith("{") || !value.endsWith("}")) return [];
  const items: string[] = [];
  let item = "";
  let quoted = false;
  let escaped = false;
  let wasQuoted = false;

  for (const char of value.slice(1, -1)) {
    if (escaped) {
      item += char;
      escaped = false;
      continue;
    }
    if (quoted && char === "\\") {
      escaped = true;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
      wasQuoted = true;
      continue;
    }
    if (!quoted && char === ",") {
      if (wasQuoted || (item !== "" && item !== "NULL")) items.push(item);
      item = "";
      wasQuoted = false;
      continue;
    }
    item += char;
  }

  if (wasQuoted || (item !== "" && item !== "NULL")) items.push(item);
  return items;
};

const stringArray = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") return pgArrayLiteralToStrings(value);
  return [];
};

const buildUser = (row: DbRow): User => {
  const { provider, profile } = resolveProviderProfile(row);
  const displayName = (row.display_name as string) ?? "";
  const mail = (row.mail as string) ?? null;
  const memberofGroup = stringArray(row.member_groups);
  const memberofGroupIds = stringArray(row.member_group_ids);
  const manages = stringArray(row.manages);
  const managesGroupIds = stringArray(row.manages_group_ids);
  const effectiveAdmin = row.effective_admin !== undefined ? Boolean(row.effective_admin) : Boolean(row.is_admin);
  const roles = buildRoles({
    provider,
    profile,
    memberofGroup,
    manages,
    admin: effectiveAdmin,
  });
  const common = {
    id: row.id as string,
    uid: row.uid as string,
    roles,
    profile,
    givenname: (row.given_name as string) ?? "",
    sn: (row.sn as string) ?? "",
    displayName: displayName || (profile === "guest" && mail ? mail : ""),
    mail,
    avatarHash: (row.avatar_hash as string | null | undefined) ?? null,
    accountExpires: resolveAccountExpires(row)?.toISOString() ?? null,
    lastLoginLocal: row.last_login_local ? (row.last_login_local as Date).toISOString() : null,
    memberofGroup,
    memberofGroupIds,
    manages,
    managesGroupIds,
  };

  if (provider === "ipa") {
    return {
      ...common,
      provider: "ipa",
      ipa: buildIpaUserData(row) ?? emptyIpaUserData(),
    };
  }

  return {
    ...common,
    provider: "local",
    ipa: null,
  };
};

export const get = async (params: { id: string } | { uid: string }, options: { db?: SQL } = {}): Promise<User | null> => {
  const db = options.db ?? sql;
  const whereClause = "id" in params ? db`u.id = ${params.id}` : db`u.uid = ${params.uid}`;
  const userIdExpr = "id" in params ? db`${params.id}` : db`u.id`;
  const rows = await db<DbRow[]>`
    SELECT u.*,
      ${userIpaDataColumns()},
      ${adminSql("u")} AS effective_admin,
      COALESCE(ARRAY(
        SELECT g.name
        FROM auth.user_groups_v2 ug
        JOIN auth.groups g ON g.id = ug.group_id
        WHERE ug.user_id = u.id
        ORDER BY g.name
      ), '{}') AS member_groups,
      COALESCE(ARRAY(
        SELECT ug.group_id
        FROM auth.user_groups_v2 ug
        JOIN auth.groups g ON g.id = ug.group_id
        WHERE ug.user_id = u.id
        ORDER BY g.name
      ), '{}') AS member_group_ids,
      COALESCE(ARRAY(
        ${managedGroupsNamesSubquery(userIdExpr)}
      ), '{}') AS manages,
      COALESCE(ARRAY(
        ${managedGroupIdsSubquery(userIdExpr)}
      ), '{}') AS manages_group_ids
    FROM auth.users u
    ${userIpaDataJoin()}
    WHERE ${whereClause}
  `;
  if (rows.length === 0) return null;
  return buildUser(rows[0]!);
};

export const getMinimal = async (params: { id: string } | { uid: string }): Promise<UserMutationTarget | null> => {
  const whereClause = "id" in params ? sql`id = ${params.id}` : sql`uid = ${params.uid}`;
  const rows = await sql<DbRow[]>`
    SELECT id, uid, provider, profile, is_admin, emergency_admin, given_name, sn, display_name, mail, avatar_hash, account_expires
    FROM auth.users
    WHERE ${whereClause}
  `;
  if (rows.length === 0) return null;
  return buildUserMutationTarget(rows[0]!);
};

/** Audience roles for a resolved access subject, including delegated users and group managers. */
export const getRoles = async (userId: string, options?: { db: typeof sql }): Promise<Role[]> => {
  const db = options?.db ?? sql;
  const [row] = await db<DbRow[]>`SELECT u.provider, u.profile,
    ${adminSql("u")} AS effective_admin,
    ARRAY(${managedGroupsNamesSubquery(sql`u.id`)}) AS manages
    FROM auth.users u WHERE u.id=${userId}::uuid`;
  if (!row) return [];
  const { provider, profile } = resolveProviderProfile(row);
  return buildRoles({ provider, profile, memberofGroup: [], manages: stringArray(row.manages), admin: Boolean(row.effective_admin) });
};

export const getByUid = async (params: { uid: string }): Promise<{ id: string; roles: Role[] } | null> => {
  const rows = await sql<DbRow[]>`
    SELECT u.id, u.provider, u.profile,
      ${adminSql("u")} AS effective_admin
    FROM auth.users u
    WHERE u.uid = ${params.uid}
  `;
  if (rows.length === 0) return null;
  const { provider, profile } = resolveProviderProfile(rows[0]!);
  const roles = buildRoles({
    provider,
    profile,
    memberofGroup: [],
    manages: [],
    admin: Boolean(rows[0]!.effective_admin),
  });
  return { id: rows[0]!.id as string, roles };
};

export const list = async (params: {
  ids?: string[];
  uids?: string[];
  search?: string;
  provider?: UserProvider;
  profile?: UserProfile;
  page?: number;
  perPage?: number;
}) => {
  const page = params.page ?? 1;
  const perPage = params.perPage ?? 100;
  const offset = (page - 1) * perPage;
  const search = params.search ? `%${freeipa.util.escapeLike(params.search.toLowerCase())}%` : null;
  const ids = params.ids;
  const uids = params.uids;

  if ((ids && ids.length === 0) || (uids && uids.length === 0)) {
    return {
      users: [],
      total: 0,
      pagination: {
        page,
        per_page: perPage,
        total: 0,
        total_pages: 0,
        has_next: false,
      } satisfies PaginationResponse,
    };
  }

  const conditions: SQL.Query<unknown>[] = [sql`TRUE`];
  if (ids) conditions.push(sql`id = ANY(${toPgUuidArray(ids)}::uuid[])`);
  if (uids) conditions.push(sql`uid = ANY(${toPgTextArray(uids)}::text[])`);
  if (params.provider) conditions.push(sql`provider = ${params.provider}`);
  if (params.profile) conditions.push(sql`profile = ${params.profile}`);
  if (search) {
    conditions.push(sql`(
      LOWER(uid) LIKE ${search} ESCAPE '\\' OR
      LOWER(display_name) LIKE ${search} ESCAPE '\\' OR
      LOWER(given_name) LIKE ${search} ESCAPE '\\' OR
      LOWER(sn) LIKE ${search} ESCAPE '\\' OR
      LOWER(mail) LIKE ${search} ESCAPE '\\'
    )`);
  }

  const where = conditions.reduce((acc, cond) => sql`${acc} AND ${cond}`);
  const countRows = await sql<DbRow[]>`SELECT COUNT(*)::int AS count FROM auth.users WHERE ${where}`;
  const total = (countRows[0]?.count as number) ?? 0;
  const totalPages = Math.ceil(total / perPage);
  const rows = await sql<DbRow[]>`
    SELECT u.*,
      ${adminSql("u")} AS effective_admin
    FROM auth.users u
    WHERE ${where}
    ORDER BY uid
    LIMIT ${perPage} OFFSET ${offset}
  `;

  return {
    users: rows.map(buildBaseUser),
    total,
    pagination: {
      page,
      per_page: perPage,
      total,
      total_pages: totalPages,
      has_next: page < totalPages,
    } satisfies PaginationResponse,
  };
};

/** Exported group names exclude personal groups; authorization uses the complete group ID projection. */
export const getGroups = async (params: { id: string; recursive?: boolean }): Promise<string[]> => {
  if (params.recursive) {
    const rows = await sql<DbRow[]>`${recursiveUserGroupsSubquery({
      userId: params.id,
      select: sql`
        SELECT DISTINCT g.name FROM user_all_groups ag
        JOIN auth.groups g ON g.id = ag.group_id
        WHERE NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
        ORDER BY g.name
      `,
    })}`;
    return rows.map((row) => row.name as string);
  }
  const rows = await sql<DbRow[]>`
    SELECT g.name FROM auth.groups g
    WHERE g.id IN (SELECT group_id FROM auth.user_groups_v2 WHERE user_id = ${params.id}::uuid)
      AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
    ORDER BY g.name
  `;
  return rows.map((row) => row.name as string);
};

/** Every group of the person, direct or through another group, with what names it; personal Linux groups left out. */
export const getNamedGroups = async (params: { id: string }): Promise<Pick<BaseGroup, "id" | "name" | "label">[]> => {
  const rows = await sql<DbRow[]>`${recursiveUserGroupsSubquery({
    userId: params.id,
    select: sql`
      SELECT g.id, g.name, g.label FROM auth.groups g
      WHERE g.id IN (SELECT group_id FROM user_all_groups)
        AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
    `,
  })}`;
  return rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    ...(typeof row.label === "string" ? { label: row.label } : {}),
  }));
};

export const getGroupIds = async (params: { id: string; recursive?: boolean }): Promise<string[]> => {
  if (params.recursive) {
    const rows = await sql<DbRow[]>`${recursiveGroupIdsSubquery(params.id)}`;
    return rows.map((row) => row.group_id as string);
  }

  const rows = await sql<DbRow[]>`
    SELECT ug.group_id
    FROM auth.user_groups_v2 ug
    JOIN auth.groups g ON g.id = ug.group_id
    WHERE ug.user_id = ${params.id}::uuid
    ORDER BY g.name
  `;
  return rows.map((row) => row.group_id as string);
};

export const getManagedGroups = async (params: { id: string; recursive?: boolean }): Promise<string[]> => {
  if (params.recursive === false) {
    const rows = await sql<DbRow[]>`
      SELECT DISTINCT g.name
      FROM auth.groups g
      LEFT JOIN auth.group_manager_users_v2 gmu ON gmu.group_id = g.id AND gmu.user_id = ${params.id}::uuid
      LEFT JOIN auth.group_manager_groups_v2 gmg ON gmg.group_id = g.id
      LEFT JOIN auth.user_groups_v2 ug ON ug.group_id = gmg.manager_group_id AND ug.user_id = ${params.id}::uuid
      LEFT JOIN auth.groups g_manager ON g_manager.id = gmg.manager_group_id
      WHERE gmu.user_id IS NOT NULL OR (ug.user_id IS NOT NULL AND g_manager.provider = g.provider)
      ORDER BY g.name
    `;
    return rows.map((row) => row.name as string);
  }

  const rows = await sql<DbRow[]>`${managedGroupsNamesSubquery(params.id)}`;
  return rows.map((row) => row.name as string);
};

/**
 * Same as `getManagedGroups` but returns group IDs. Prefer this for
 * authorization checks — group names are unique only per provider, so
 * comparing by name can authorize a local group based on a same-named
 * IPA group membership (or vice versa).
 */
export const getManagedGroupIds = async (params: { id: string; recursive?: boolean }): Promise<string[]> => {
  if (params.recursive === false) {
    const rows = await sql<DbRow[]>`
      SELECT DISTINCT g.id
      FROM auth.groups g
      LEFT JOIN auth.group_manager_users_v2 gmu ON gmu.group_id = g.id AND gmu.user_id = ${params.id}::uuid
      LEFT JOIN auth.group_manager_groups_v2 gmg ON gmg.group_id = g.id
      LEFT JOIN auth.user_groups_v2 ug ON ug.group_id = gmg.manager_group_id AND ug.user_id = ${params.id}::uuid
      LEFT JOIN auth.groups g_manager ON g_manager.id = gmg.manager_group_id
      WHERE gmu.user_id IS NOT NULL OR (ug.user_id IS NOT NULL AND g_manager.provider = g.provider)
      ORDER BY g.id
    `;
    return rows.map((row) => row.id as string);
  }

  const rows = await sql<DbRow[]>`${managedGroupIdsSubquery(params.id)}`;
  return rows.map((row) => row.id as string);
};

export const demoteToGuest = async (params: { id: string; actor: { userId: string; uid: string } }): Promise<MutationResult<void>> => {
  const user = await getMinimal({ id: params.id });
  if (!user) return { ok: false, error: "User not found", status: 404 };
  if (user.provider !== "ipa") {
    return { ok: false, error: "Only IPA-backed accounts can be demoted to local guests", status: 400 };
  }
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;

  return providers.ipa.users.demoteToGuest({
    ipaSession: serviceSession.data,
    id: params.id,
    actor: params.actor,
  });
};

export const create = async (params: {
  data: CreateUserData;
  actor?: AuditActor;
}): Promise<MutationResult<{ user: User; temporaryPassword?: string; reactivated?: boolean }>> => {
  if (!(await isAccountCategoryAllowed(params.data)))
    return { ok: false, error: "This account category is disabled. Contact an administrator.", status: 403 };
  if (params.data.provider === "local" && params.data.admin && !canPersistStoredAdmin("local", params.data.profile)) {
    return { ok: false, error: "Only local full accounts can be created as admins", status: 400 };
  }

  const accountExpires = await resolveTargetAccountExpiry({
    provider: params.data.provider,
    profile: params.data.profile,
    requested: params.data.accountExpires,
  });

  if (params.data.provider === "local") {
    const created = await providers.local.users.create({
      actor: params.actor,
      data: {
        email: params.data.email,
        givenname: params.data.givenname,
        sn: params.data.sn,
        displayName: params.data.displayName,
      },
      profile: params.data.profile,
      accountExpires,
      admin: params.data.admin,
      groupIds: params.data.groupIds,
    });
    if (!created.ok) return created;
    const user = await get({ id: created.data.id });
    if (!user) return { ok: false, error: "Created user not found", status: 500 };
    return { ok: true, data: { user } };
  }

  const email = params.data.email?.trim();
  if (!email) return { ok: false, error: "FreeIPA accounts need an email address.", status: 400 };
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;

  const createDirectoryUser = () =>
    providers.ipa.users.create({
      ipaSession: serviceSession.data,
      profile: params.data.profile,
      accountExpires,
      data: {
        email,
        givenname: params.data.givenname,
        sn: params.data.sn,
        displayName: params.data.displayName,
        autoSendNotification: params.data.autoSendNotification,
        requestId: params.data.requestId,
      },
    });
  // Match addIpa's existing promotion selection. New directory accounts retain their existing flow.
  const locals = (await findAccountsByEmail(sql, email)).filter((row) => row.provider === "local");
  const local = locals.find((row) => row.mail === email) ?? (locals.length === 1 ? locals[0] : undefined);
  const created = local
    ? await remoteAdminMutation(
        { id: local.id, source: "core", operation: "switch_provider", rejectAdmin: true, removesUsable: true, actor: params.actor },
        createDirectoryUser,
        async (_tx, data) => ({ ok: true, data }),
      )
    : await createDirectoryUser();
  if (!created.ok) return created;
  const user = await get({ id: created.data.id });
  if (!user) return { ok: false, error: "Created user not found", status: 500 };
  return {
    ok: true,
    data: {
      user,
      temporaryPassword: created.data._temporaryPassword,
      reactivated: created.data.reactivated,
    },
  };
};

export const update = async (params: { actor?: AuditActor; id: string; data: UpdateUserData }): Promise<MutationResult<void>> => {
  const user = await getMinimal({ id: params.id });
  if (!user) return { ok: false, error: "User not found", status: 404 };

  if (user.provider === "ipa") {
    const { mail, ...data } = params.data;
    if (mail === null) return { ok: false, error: "FreeIPA accounts need an email address.", status: 400 };
    const serviceSession = await getServiceIpaSession();
    if (!serviceSession.ok) return serviceSession;
    return providers.ipa.users.update({
      ipaSession: serviceSession.data,
      id: params.id,
      data: mail === undefined ? data : { ...data, mail },
    });
  }

  if (params.data.ipa) {
    if (hasReservedEmergencyUid(user) && params.data.ipa.sshPublicKeys !== undefined)
      return { ok: false, code: "SIGN_IN_METHOD_UNAVAILABLE", error: "This sign-in method is unavailable for this account.", status: 403 };
    return { ok: false, error: "IPA-only fields can only be updated for IPA-backed users", status: 400 };
  }

  return providers.local.users.update({
    actor: params.actor,
    id: params.id,
    data: params.data,
  });
};

export const setProfile = async (params: { id: string; profile: UserProfile; actor?: AuditActor }): Promise<MutationResult<void>> => {
  const user = await getMinimal({ id: params.id });
  if (!user) return { ok: false, error: "User not found", status: 404 };
  if (user.provider !== "local") {
    return { ok: false, error: "IPA profile is derived from IPA groups and cannot be set directly", status: 400 };
  }

  const accountExpires = user.accountExpires ? new Date(user.accountExpires) : await getDefaultAccountExpiry("local", params.profile);
  return providers.local.users.setProfile({
    actor: params.actor,
    id: params.id,
    profile: params.profile,
    accountExpires,
  });
};

export const setAdmin = setAccountAdmin;

export const setExpiry = async (params: {
  actor?: { userId: string; uid: string; roles: string[] };
  id: string;
  expiryDate: string | null;
}): Promise<MutationResult<void>> => {
  const user = await getMinimal({ id: params.id });
  if (!user) return { ok: false, error: "User not found", status: 404 };

  const selfTarget = params.actor?.userId === params.id;
  if (selfTarget && !params.actor?.roles.includes("admin")) {
    return { ok: false, error: "Only admins can change their own account expiry.", status: 403 };
  }

  // Explicit account-expiry management is allowed to target the acting admin
  // as well. Automatic self-extension remains handled separately by the
  // account-lifecycle service and must not turn non-expiring accounts back into
  // expiring ones implicitly.
  if (user.provider === "ipa") {
    const serviceSession = await getServiceIpaSession();
    if (!serviceSession.ok) return serviceSession;
    return providers.ipa.users.setExpiry({
      actor: params.actor,
      ipaSession: serviceSession.data,
      id: params.id,
      expiryDate: params.expiryDate,
    });
  }

  const parsed = parseManualAccountExpiry(params.expiryDate);
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 };

  return providers.local.users.setExpiry({
    actor: params.actor,
    id: params.id,
    profile: user.profile,
    accountExpires: parsed.date,
  });
};

/**
 * Administrators never receive sign-in tokens for the shared emergency
 * `admin` identity. Break-glass access uses `ADMIN_LOGIN_TOKEN`, so everyday
 * actions stay attributed to the administrator who performs them.
 */
const emergencyAdminSignInError = (user: EmergencyIdentityRow): MutationResult<never> | null =>
  hasReservedEmergencyUid(user)
    ? { ok: false, error: "The emergency admin account has no login tokens or links. Use the admin login token instead.", status: 403 }
    : null;

export const sendLoginLink = async (params: {
  id: string;
  notificationSender: Pick<AccountsNotificationSender, "sendLoginLink">;
  locale?: string;
}): Promise<MutationResult<void>> => {
  const user = await getMinimal({ id: params.id });
  if (!user) return { ok: false, error: "User not found", status: 404 };
  if (user.provider !== "local") {
    return { ok: false, error: "Login links are only available for local accounts", status: 400 };
  }
  const emergencyError = emergencyAdminSignInError(user);
  if (emergencyError) return emergencyError;
  if (!user.mail) return { ok: false, error: "A local account requires an email address to receive a login link", status: 400 };

  const token = await providers.local.auth.createAccountLoginToken({ userId: user.id, ttlSeconds: 300 });
  const rawAppUrl = await settings.get<string>("app.url");
  const appUrl = rawAppUrl.startsWith("http") ? rawAppUrl : `https://${rawAppUrl}`;
  try {
    const delivery = await params.notificationSender.sendLoginLink({
      email: user.mail,
      token,
      magicLink: createAuthLoginUrl(appUrl, { token }),
      locale: params.locale,
    });
    if (delivery.status !== "error" && delivery.status !== "suppressed") return { ok: true, data: undefined };
  } catch {
    // Keep the service contract result-based even when rendering or persistence fails.
  }
  return { ok: false, error: "The login link could not be delivered", status: 500 };
};

export const createLoginToken = async (params: {
  id: string;
}): Promise<MutationResult<{ token: string; magicLink: string; expiresInSeconds: number }>> => {
  const user = await getMinimal({ id: params.id });
  if (!user) return { ok: false, error: "User not found", status: 404 };
  if (user.provider !== "local") {
    return { ok: false, error: "Login tokens are only available for local accounts", status: 400 };
  }
  const emergencyError = emergencyAdminSignInError(user);
  if (emergencyError) return emergencyError;

  const expiresInSeconds = 300;
  const token = await providers.local.auth.createAccountLoginToken({ userId: user.id, ttlSeconds: expiresInSeconds });
  const rawAppUrl = await settings.get<string>("app.url");
  const appUrl = rawAppUrl.startsWith("http") ? rawAppUrl : `https://${rawAppUrl}`;

  return {
    ok: true,
    data: {
      token,
      magicLink: createAuthLoginUrl(appUrl, { token }),
      expiresInSeconds,
    },
  };
};

export const resetPassword = async (params: { id: string }): Promise<MutationResult<{ password: string }>> => {
  const user = await getMinimal({ id: params.id });
  if (!user) return { ok: false, error: "User not found", status: 404 };
  if (user.provider !== "ipa") {
    return { ok: false, error: "Password resets are only available for IPA-backed accounts", status: 400 };
  }
  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;

  const result = await providers.ipa.users.resetPassword({
    ipaSession: serviceSession.data,
    id: params.id,
  });
  if (!result.ok) return result;
  try {
    await session.endOtherSignIns(params.id, { reason: "password_reset" });
  } catch {
    return {
      ok: false,
      error: "The password was reset, but signing out the person's other sign-ins did not work. Reset the password again.",
      status: 500,
    };
  }
  return result;
};

export const switchProvider = async (params: { actor?: AuditActor; id: string; provider: UserProvider }): Promise<MutationResult<void>> => {
  const user = await getMinimal({ id: params.id });
  if (!user) return { ok: false, error: "User not found", status: 404 };
  const freeIpaConfig = await getFreeIpaConfig();

  const currentProvider = user.provider;
  const currentProfile = user.profile;
  const currentExpiry = user.accountExpires ? new Date(user.accountExpires) : null;

  if (currentProvider === params.provider) {
    return { ok: false, error: `Account already uses provider '${params.provider}'`, status: 400 };
  }

  if (!freeIpaConfig.enabled) {
    return { ok: false, error: "FreeIPA is disabled.", status: 400 };
  }

  const serviceSession = await getServiceIpaSession();
  if (!serviceSession.ok) return serviceSession;

  if (params.provider === "ipa") {
    const email = user.mail;
    if (!email) {
      return { ok: false, error: "A local account needs an email address before it can be switched to IPA", status: 400 };
    }

    return remoteAdminMutation(
      { id: params.id, source: "core", actor: params.actor, operation: "switch_provider", rejectAdmin: true, removesUsable: true },
      async () => {
        const result = await providers.ipa.users.create({
          ipaSession: serviceSession.data,
          profile: currentProfile,
          accountExpires: currentExpiry,
          data: {
            email,
            givenname: user.givenname,
            sn: user.sn,
            displayName: user.displayName || undefined,
            autoSendNotification: false,
          },
        });
        if (!result.ok) return result;
        return { ok: true, data: undefined };
      },
      async () => ({ ok: true, data: undefined }),
    );
  }

  const result = await remoteAdminMutation(
    { id: params.id, source: "freeipa", actor: params.actor, operation: "switch_provider", rejectAdmin: true, removesUsable: true },
    async () => {
      const response = await freeipa.client.call({
        url: freeIpaConfig.url,
        ipaSession: serviceSession.data,
        method: "user_del",
        args: [user.uid],
        options: {},
      });
      const message = (response.error?.message ?? "").toLowerCase();
      if (response.error && !message.includes("not found") && !message.includes("does not exist"))
        return {
          ok: false,
          error: response.error.message ?? "Failed to delete user from FreeIPA",
          status: freeipa.util.mapIpaErrorCode(response.error.code),
        };
      return { ok: true, data: undefined };
    },
    async (tx) => {
      await transitionIpaUserToLocal({ userId: params.id, targetProfile: currentProfile, accountExpires: currentExpiry, db: tx });
      return { ok: true, data: undefined };
    },
  );
  if (!result.ok) return result;

  await session.revokeAllForUser(params.id);

  return { ok: true, data: undefined };
};

export const remove = async (params: { id: string; actor: { userId: string; uid: string } }): Promise<MutationResult<void>> => {
  const user = await getMinimal({ id: params.id });
  if (!user) return { ok: false, error: "User not found", status: 404 };

  if (user.provider === "ipa") {
    const serviceSession = await getServiceIpaSession();
    if (!serviceSession.ok) return serviceSession;
    return providers.ipa.users.remove({
      ipaSession: serviceSession.data,
      id: params.id,
      actor: params.actor,
    });
  }

  return providers.local.users.remove({
    id: params.id,
    actor: params.actor,
  });
};
