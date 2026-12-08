import type { MutationResult, UserProfile } from "../../../contracts/shared";
import { coreUserEventPublisher } from "../../../events/core-user-created";
import { sql } from "../../../runtime/clients";
import { isAccountCategoryAllowed } from "../../account-category-policy";
import { writeDeletedAccountAudit } from "../../account-lifecycle/audit";
import { directoryClaimHeld } from "../../account-source/operations";
import { adminMutation } from "../../accounts/admin-guard";
import { setAccountAdmin } from "../../accounts/admins";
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
        // A directory change that is giving an account this address holds it too.
        if ((await findAccountsByEmail(tx, email)).length > 0 || (await directoryClaimHeld(tx, `email:${email}`)))
          return emailAlreadyUsed();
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
        is_admin,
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
  actor?: AuditActor;
  id: string;
  data: {
    givenname?: string;
    sn?: string;
    displayName?: string;
    /** `null` or blank removes the address when the email policy below allows it. */
    mail?: string | null;
  };
}): Promise<MutationResult<void>> => {
  return adminMutation({ action: "accounts.user.update", actor: params.actor, target: { type: "user", id: params.id } }, async (tx) => {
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
    if (
      changed &&
      email &&
      ((await findAccountsByEmail(tx, email)).some((row) => row.id !== params.id) || (await directoryClaimHeld(tx, `email:${email}`)))
    )
      return emailAlreadyUsed();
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
  const result = await writeLocalAccount(
    async (tx) => {
      const rows = await tx<{ uid: string; provider: "local" | "ipa"; profile: UserProfile; is_admin: boolean; mail: string | null }[]>`
    SELECT uid, provider, profile, is_admin, mail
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
        currentAdmin: Boolean(rows[0]!.is_admin),
      });

      await tx`
    UPDATE auth.users
    SET ${ordinaryAccountIdentity({ source: "core", profile: params.profile })},
        is_admin = ${admin},
        account_expires = ${hasReservedEmergencyUid(rows[0]!) ? null : params.accountExpires}
    WHERE id = ${params.id}::uuid
  `;

      return { ok: true, data: { id: params.id, assignIdentity: rows[0]!.profile === "guest" && params.profile === "user" } };
    },
    params.actor,
    { action: "accounts.user.set_profile", actor: params.actor, target: { type: "user", id: params.id } },
  );
  return result.ok ? { ok: true, data: undefined } : result;
};

export const setExpiry = async (params: {
  actor?: AuditActor;
  id: string;
  profile: UserProfile;
  accountExpires: Date | null;
}): Promise<MutationResult<void>> => {
  return adminMutation({ action: "accounts.user.set_expiry", actor: params.actor, target: { type: "user", id: params.id } }, async (tx) => {
    const [row] = await tx<{ uid: string; provider: "local" | "ipa" }[]>`
      SELECT uid,provider FROM auth.users WHERE id=${params.id}::uuid FOR UPDATE`;
    if (!row) return { ok: false, error: "User not found", status: 404 };
    if (row.provider !== "local") return { ok: false, error: "Only local accounts support local expiry changes", status: 400 };
    if (params.accountExpires !== null && hasReservedEmergencyUid(row))
      return { ok: false, error: "The emergency admin account cannot have an expiration date.", status: 400 };
    await tx`UPDATE auth.users SET account_expires=${params.accountExpires} WHERE id=${params.id}::uuid`;
    return { ok: true, data: undefined };
  });
};

export const setAdmin = setAccountAdmin;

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
  return adminMutation({ action: "accounts.user.remove", actor: params.actor, target: { type: "user", id: params.id } }, async (tx) => {
    const [current] = await tx`SELECT source FROM auth.users WHERE id=${params.id}::uuid FOR UPDATE`;
    if (current?.source !== "core") return { ok: false, error: "Local user not found", status: 404 };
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
    return { ok: true, data: undefined };
  });
};
