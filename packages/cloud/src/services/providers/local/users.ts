import type { MutationResult, UserProfile } from "../../../contracts/shared";
import { coreUserEventPublisher } from "../../../events/core-user-created";
import { sql } from "../../../runtime/clients";
import { isAccountCategoryAllowed } from "../../account-category-policy";
import { writeDeletedAccountAudit } from "../../account-lifecycle/audit";
import { emailAlreadyUsed, findAccountsByEmail, lockAccountEmail, normalizeAccountEmail } from "../../accounts/email-write";
import { type EmergencyIdentityRow, hasReservedEmergencyUid, ordinaryAccountIdentity } from "../../accounts/identity";
import { resolveStoredAdminState } from "../../accounts/model";
import { writeLocalAccount } from "../../accounts/posix";
import type { AuditActor } from "../../audit";
import { generateUniqueAbbreviation } from "../../ipa/users";
import { isUniqueViolation, toPgUuidArray } from "../../postgres";
import * as settings from "../../settings";

export { EMERGENCY_ADMIN_UID } from "./constants";

type DbRow = Record<string, unknown>;

export type LocalUserCreateData = {
  /** Blank or missing stores NULL, which the email policy below allows only for full accounts. */
  email?: string | null;
  givenname?: string;
  sn?: string;
  displayName?: string;
};

/**
 * A local account may lack an email only as a full account while
 * `user.local_email_optional` is on. The setting guards writes only, so
 * existing accounts stay valid when it is turned off.
 */
const missingEmailError = async (profile: UserProfile, identity?: EmergencyIdentityRow): Promise<MutationResult<never> | null> => {
  if (identity && hasReservedEmergencyUid(identity)) return null;
  if (profile !== "user") return { ok: false, error: "Guest accounts need an email address.", status: 400 };
  if (await settings.get<boolean>("user.local_email_optional")) return null;
  return {
    ok: false,
    error: "Local accounts need an email address. Administrators can allow accounts without one in the account settings.",
    status: 400,
  };
};

const createLocalUid = async (): Promise<string> => {
  const abbrLen = await settings.get<number>("user.abbr_length");
  return generateUniqueAbbreviation(abbrLen);
};

export const create = async (params: {
  data: LocalUserCreateData;
  profile: UserProfile;
  accountExpires: Date | null;
  admin?: boolean;
  /** Core groups the account stands in from the start, in the same transaction. */
  groupIds?: readonly string[];
  actor?: AuditActor;
}): Promise<MutationResult<{ id: string }>> => {
  const groupIds = [...new Set(params.groupIds ?? [])];
  const email = normalizeAccountEmail(params.data.email ?? "") || null;
  if (!email) {
    const missing = await missingEmailError(params.profile);
    if (missing) return missing;
  }
  const uid = await createLocalUid();
  const admin = resolveStoredAdminState({
    provider: "local",
    profile: params.profile,
    requestedAdmin: params.admin,
  });

  try {
    return await writeLocalAccount(async (tx) => {
      if (!(await isAccountCategoryAllowed({ provider: "local", profile: params.profile }, tx)))
        return { ok: false, error: "This account category is disabled. Contact an administrator.", status: 403 };
      if (email) {
        await lockAccountEmail(tx, email);
        if ((await findAccountsByEmail(tx, email)).length > 0) return emailAlreadyUsed();
      }
      if (groupIds.length > 0) {
        // before anything is written: every group is a Core group that may hold people
        const [known] = await tx<{ count: number }[]>`
          SELECT COUNT(*)::int AS count FROM auth.groups g
          WHERE g.id = ANY(${toPgUuidArray(groupIds)}::uuid[]) AND g.source = 'core'
            AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)`;
        if (known?.count !== groupIds.length) return { ok: false, error: "Only existing Core groups can be chosen.", status: 400 };
      }
      const rows = await tx<{ id: string }[]>`
      INSERT INTO auth.users (
        uid,
        source,
        profile,
        mail,
        given_name,
        sn,
        display_name,
        admin,
        account_expires
      )
      VALUES (
        ${uid},
        'core',
        ${params.profile},
        ${email},
        ${params.data.givenname ?? ""},
        ${params.data.sn ?? ""},
        ${params.data.displayName ?? ""},
        ${admin},
        ${params.accountExpires}
      )
      RETURNING id
    `;
      if (groupIds.length > 0)
        await tx`INSERT INTO auth.user_groups_v2 (user_id, group_id)
          SELECT ${rows[0]!.id}::uuid, g FROM unnest(${toPgUuidArray(groupIds)}::uuid[]) g`;
      await coreUserEventPublisher().publish(tx, "user.created", {
        subject: rows[0]!.id,
        data: { userId: rows[0]!.id, provider: "local" },
      });
      return { ok: true, data: { id: rows[0]!.id } };
    }, params.actor);
  } catch (error) {
    // Map Postgres unique violations to a typed 409 instead of leaking raw DB
    // errors. Two possible collisions: generated uid (extremely rare, retry at
    // next call) or email already used by another local account.
    if (isUniqueViolation(error, "users_uid_key")) {
      return { ok: false, error: "Generated UID collided. Please retry.", status: 409 };
    }
    if (isUniqueViolation(error, "idx_users_provider_mail")) {
      return { ok: false, error: "A local account with this email already exists.", status: 409 };
    }
    throw error;
  }
};

export const createGuest = async (params: {
  email: string;
  givenname?: string;
  sn?: string;
  displayName?: string;
  accountExpires?: Date | null;
}): Promise<MutationResult<{ id: string }>> => {
  let accountExpires = params.accountExpires ?? null;
  if (params.accountExpires === undefined) {
    const configured = await settings.get<number | null>("user.account.local_guest_expires_days");
    const days = typeof configured === "number" ? configured : 365;
    accountExpires = days > 0 ? new Date(Date.now() + days * 24 * 60 * 60 * 1000) : null;
  }

  return create({
    data: {
      email: params.email,
      givenname: params.givenname,
      sn: params.sn,
      displayName: params.displayName,
    },
    profile: "guest",
    accountExpires,
  });
};

export const update = async (params: {
  id: string;
  data: {
    givenname?: string;
    sn?: string;
    displayName?: string;
    /** `null` or blank removes the address when the email policy below allows it. */
    mail?: string | null;
  };
}): Promise<MutationResult<void>> => {
  return sql.begin(async (tx) => {
    const email = params.data.mail === undefined ? undefined : normalizeAccountEmail(params.data.mail ?? "");
    if (email) await lockAccountEmail(tx, email);
    else await tx`LOCK TABLE auth.users IN ROW EXCLUSIVE MODE`;
    const [existing] = await tx<(EmergencyIdentityRow & { profile: UserProfile; mail: string | null })[]>`
      SELECT uid, provider, emergency_admin, profile, mail FROM auth.users WHERE id = ${params.id}::uuid AND provider = 'local' FOR UPDATE
    `;
    if (!existing) return { ok: false, error: "Local user not found", status: 404 };
    const changed = email !== undefined && email !== normalizeAccountEmail(existing.mail ?? "");
    if (changed && !email) {
      const missing = await missingEmailError(existing.profile, existing);
      if (missing) return missing;
    }
    if (changed && email && (await findAccountsByEmail(tx, email)).some((row) => row.id !== params.id)) return emailAlreadyUsed();
    await tx`
      UPDATE auth.users
      SET given_name = CASE WHEN ${params.data.givenname !== undefined} THEN ${params.data.givenname ?? ""} ELSE given_name END,
          sn = CASE WHEN ${params.data.sn !== undefined} THEN ${params.data.sn ?? ""} ELSE sn END,
          display_name = CASE WHEN ${params.data.displayName !== undefined} THEN ${params.data.displayName ?? ""} ELSE display_name END,
          mail = CASE WHEN ${changed} THEN ${email || null} ELSE mail END
      WHERE id = ${params.id}::uuid
    `;
    return { ok: true, data: undefined };
  });
};

export const setProfile = async (params: {
  id: string;
  profile: UserProfile;
  accountExpires: Date | null;
  actor?: AuditActor;
}): Promise<MutationResult<void>> => {
  const result = await writeLocalAccount(async (tx) => {
    const rows = await tx<{ provider: string; profile: UserProfile; admin: boolean; mail: string | null }[]>`
    SELECT provider, profile, admin, mail
    FROM auth.users
    WHERE id = ${params.id}::uuid
  `;
    if (rows.length === 0) return { ok: false, error: "User not found", status: 404 };
    if (rows[0]!.provider !== "local") {
      return { ok: false, error: "Only local accounts can change profile locally", status: 400 };
    }
    if (params.profile === "guest" && !rows[0]!.mail?.trim())
      return { ok: false, error: "Guest accounts need an email address.", status: 400 };
    if (rows[0]!.profile !== params.profile && !(await isAccountCategoryAllowed({ provider: "local", profile: params.profile }, tx)))
      return { ok: false, error: "This account category is disabled. Contact an administrator.", status: 403 };

    const admin = resolveStoredAdminState({
      provider: "local",
      profile: params.profile,
      currentAdmin: Boolean(rows[0]!.admin),
    });

    await tx`
    UPDATE auth.users
    SET ${ordinaryAccountIdentity({ source: "core", profile: params.profile })},
        admin = ${admin},
        account_expires = ${params.accountExpires}
    WHERE id = ${params.id}::uuid
  `;

    return { ok: true, data: { id: params.id, assignIdentity: rows[0]!.profile === "guest" && params.profile === "user" } };
  }, params.actor);
  return result.ok ? { ok: true, data: undefined } : result;
};

export const setExpiry = async (params: {
  id: string;
  profile: UserProfile;
  accountExpires: Date | null;
}): Promise<MutationResult<void>> => {
  const rows = await sql<DbRow[]>`
    SELECT provider
    FROM auth.users
    WHERE id = ${params.id}::uuid
  `;
  if (rows.length === 0) return { ok: false, error: "User not found", status: 404 };
  if ((rows[0]!.provider as string) !== "local") {
    return { ok: false, error: "Only local accounts support local expiry changes", status: 400 };
  }

  await sql`
    UPDATE auth.users
    SET account_expires = ${params.accountExpires}
    WHERE id = ${params.id}::uuid
  `;

  return { ok: true, data: undefined };
};

export const setAdmin = async (params: { id: string; admin: boolean }): Promise<MutationResult<void>> => {
  const rows = await sql<DbRow[]>`
    SELECT provider, profile, admin
    FROM auth.users
    WHERE id = ${params.id}::uuid
  `;
  if (rows.length === 0) return { ok: false, error: "User not found", status: 404 };
  const row = rows[0]!;
  if ((row.provider as string) !== "local") {
    return { ok: false, error: "Only local full accounts can be granted admin access", status: 400 };
  }
  if ((row.profile as string) !== "user") {
    return { ok: false, error: "Guest accounts cannot be granted admin access", status: 400 };
  }
  const currentAdmin = Boolean(row.admin);
  if (currentAdmin === params.admin) {
    return { ok: false, error: params.admin ? "Account is already an admin" : "Account is not an admin", status: 409 };
  }

  await sql`
    UPDATE auth.users
    SET admin = ${params.admin}
    WHERE id = ${params.id}::uuid
  `;

  return { ok: true, data: undefined };
};

export const remove = async (params: { id: string; actor: { userId: string; uid: string } }): Promise<MutationResult<void>> => {
  const rows = await sql<DbRow[]>`
    SELECT uid, profile, mail, display_name
    FROM auth.users
    WHERE id = ${params.id}::uuid
      AND provider = 'local'
  `;
  if (rows.length === 0) return { ok: false, error: "Local user not found", status: 404 };

  const row = rows[0]!;
  const uid = row.uid as string;
  await sql.begin(async (tx) => {
    await writeDeletedAccountAudit({
      db: tx,
      userId: params.id,
      uid,
      mail: (row.mail as string) ?? null,
      displayName: (row.display_name as string) ?? null,
      previousProvider: "local",
      previousProfile: (row.profile as UserProfile | null) ?? "guest",
      reason: "manual_delete",
      meta: {
        actorUserId: params.actor.userId,
        actorUid: params.actor.uid,
        deletedFromFreeIpa: false,
        freeIpaUserAlreadyMissing: false,
      },
    });
    await tx`DELETE FROM auth.users WHERE id = ${params.id}::uuid`;
  });
  // Deleting the row invalidates every session: session lookups find no user.
  // A separate epoch bump would fail because the row is gone.

  return { ok: true, data: undefined };
};
