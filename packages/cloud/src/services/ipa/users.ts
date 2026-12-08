import { password } from "@k2b/stdlib";
import type { SQL } from "bun";
import type { MutationResult, UserProfile } from "../../contracts/shared";
import { coreUserEventPublisher } from "../../events/core-user-created";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { writeDeletedAccountAudit } from "../account-lifecycle/audit";
import { ACCOUNT_SOURCE_OWNED, coreMayWriteAccount } from "../account-source/fence";
import {
  boundedPrepare,
  boundLockWait,
  commitDirectoryOperation,
  type DirectoryOperation,
  directoryClaimHeld,
  directoryOperation,
  runDirectoryOperation,
} from "../account-source/operations";
import { adminMutation } from "../accounts/admin-guard";
import { remoteAdminMutation } from "../accounts/admin-remote";
import { resolveBaseUserDisplayName, resolveProviderProfile } from "../accounts/base-user";
import { emailAlreadyUsed, findAccountsByEmail, lockAccountEmail, normalizeAccountEmail } from "../accounts/email-write";
import { hasReservedEmergencyUid, ordinaryAccountIdentity } from "../accounts/identity";
import { transitionIpaUserToLocal } from "../accounts/switching";
import { type AuditActor, audit } from "../audit";
import { getFreeIpaConfig } from "../freeipa-config";
import { logger } from "../logging";
import { EMERGENCY_ADMIN_UID } from "../providers/local/constants";
import { session } from "../session";
import * as settings from "../settings";
import { ensureFreeIpaMutationAvailable, getIpaUrl } from "./guard";
import { mirrorIpaPosix } from "./posix";
import { IPA_IDENTITY_CONFLICT, IPA_MISSING_CONFLICT, ipaEntryId, reactivationConflict } from "./reactivation";

type CreateUser = {
  email: string;
  givenname: string;
  sn: string;
  displayName?: string;
  autoSendNotification?: boolean;
  requestId?: string;
};

type IpaPatchData = {
  givenname?: string;
  sn?: string;
  displayName?: string;
  mail?: string;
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

type DbRow = Record<string, unknown>;
const isIpaEntry = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const log = logger("auth:ipa");

/**
 * Full-row replacement upsert. Every column is written on UPDATE; omitted
 * fields become NULL (or empty arrays). Use this only for the initial IPA-data
 * insert after user creation or after a full user_show payload. For partial
 * profile patches call `patchUserIpaData` — otherwise SSH keys, uid_number,
 * password expiry, etc. get wiped.
 */
const upsertUserIpaData = async (
  params: {
    userId: string;
    /** FreeIPA's entry ID (`ipaEntryId`); never replaces a stored one. */
    entryId?: string | null;
    uidNumber?: number | null;
    primaryGidNumber?: number | null;
    homeDirectory?: string | null;
    loginShell?: string | null;
    phone?: string | null;
    employeeType?: string | null;
    mobile?: string | null;
    street?: string | null;
    postalCode?: string | null;
    city?: string | null;
    state?: string | null;
    passwordExpires?: Date | null;
    lastLoginIpa?: Date | null;
    syncedAt?: Date | null;
    sshPublicKeys?: string[];
    sshFingerprints?: string[];
  },
  tx: typeof sql,
) => {
  await mirrorIpaPosix(tx, {
    userId: params.userId,
    uidNumber: params.uidNumber ?? null,
    primaryGidNumber: params.primaryGidNumber ?? null,
    homeDirectory: params.homeDirectory ?? null,
    loginShell: params.loginShell ?? null,
  });
  await tx`
    INSERT INTO auth.user_ipa_data (
      user_id, ipa_entry_id, uid_number, phone, employee_type, mobile, addr_street, addr_postal_code,
      addr_city, addr_state, ipa_password_expires, last_login_ipa, synced_at, ssh_public_keys, ssh_fingerprints
    )
    VALUES (
      ${params.userId},
      ${params.entryId ?? null},
      ${params.uidNumber ?? null},
      ${params.phone ?? null},
      ${params.employeeType ?? null},
      ${params.mobile ?? null},
      ${params.street ?? null},
      ${params.postalCode ?? null},
      ${params.city ?? null},
      ${params.state ?? null},
      ${params.passwordExpires ?? null},
      ${params.lastLoginIpa ?? null},
      ${params.syncedAt ?? null},
      ${freeipa.util.toPgTextArray(params.sshPublicKeys ?? [])}::text[],
      ${freeipa.util.toPgTextArray(params.sshFingerprints ?? [])}::text[]
    )
    ON CONFLICT (user_id) DO UPDATE SET
      ipa_entry_id = COALESCE(auth.user_ipa_data.ipa_entry_id, EXCLUDED.ipa_entry_id),
      uid_number = EXCLUDED.uid_number,
      phone = EXCLUDED.phone,
      employee_type = EXCLUDED.employee_type,
      mobile = EXCLUDED.mobile,
      addr_street = EXCLUDED.addr_street,
      addr_postal_code = EXCLUDED.addr_postal_code,
      addr_city = EXCLUDED.addr_city,
      addr_state = EXCLUDED.addr_state,
      ipa_password_expires = EXCLUDED.ipa_password_expires,
      last_login_ipa = EXCLUDED.last_login_ipa,
      synced_at = EXCLUDED.synced_at,
      ssh_public_keys = EXCLUDED.ssh_public_keys,
      ssh_fingerprints = EXCLUDED.ssh_fingerprints
  `;
};

/**
 * Partial patch for an existing IPA-data row. Only columns whose value is not
 * `undefined` are updated — `null` is still treated as an explicit clear.
 * If no row exists yet the UPDATE is a no-op; callers that need to guarantee a
 * row must use `upsertUserIpaData` first.
 */
const patchUserIpaData = async (
  params: {
    userId: string;
    phone?: string | null;
    street?: string | null;
    postalCode?: string | null;
    city?: string | null;
    state?: string | null;
    sshPublicKeys?: string[];
    sshFingerprints?: string[];
    syncedAt?: Date | null;
  },
  tx: typeof sql,
) => {
  const has = (v: unknown) => v !== undefined;
  await tx`
    UPDATE auth.user_ipa_data SET
      phone = CASE WHEN ${has(params.phone)} THEN ${params.phone ?? null} ELSE phone END,
      addr_street = CASE WHEN ${has(params.street)} THEN ${params.street ?? null} ELSE addr_street END,
      addr_postal_code = CASE WHEN ${has(params.postalCode)} THEN ${params.postalCode ?? null} ELSE addr_postal_code END,
      addr_city = CASE WHEN ${has(params.city)} THEN ${params.city ?? null} ELSE addr_city END,
      addr_state = CASE WHEN ${has(params.state)} THEN ${params.state ?? null} ELSE addr_state END,
      ssh_public_keys = CASE WHEN ${has(params.sshPublicKeys)}
        THEN ${freeipa.util.toPgTextArray(params.sshPublicKeys ?? [])}::text[]
        ELSE ssh_public_keys END,
      ssh_fingerprints = CASE WHEN ${has(params.sshFingerprints)}
        THEN ${freeipa.util.toPgTextArray(params.sshFingerprints ?? [])}::text[]
        ELSE ssh_fingerprints END,
      synced_at = CASE WHEN ${has(params.syncedAt)} THEN ${params.syncedAt ?? null} ELSE synced_at END
    WHERE user_id = ${params.userId}
  `;
};

// ==========================
// MUTATION: addIpa (create FreeIPA user)
// ==========================

/** Generate random lowercase abbreviation of specified length */
export const generateAbbreviation = (length: number): string => {
  const chars = "abcdefghijklmnopqrstuvwxyz";
  const limit = Math.floor(256 / chars.length) * chars.length;
  let value = "";
  while (value.length < length) {
    const bytes = new Uint8Array(length - value.length);
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte >= limit) continue;
      value += chars[byte % chars.length]!;
      if (value.length === length) break;
    }
  }
  return value;
};

/** Generate a unique abbreviation that doesn't exist in the database */
/** Core issues no username an account source reserved or reports as known. */
const uidAvailable = async (uid: string): Promise<boolean> =>
  (
    await sql`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM auth.users WHERE uid = ${uid})
      AND NOT EXISTS (SELECT 1 FROM auth.handle_reservations WHERE kind = 'account' AND handle = ${uid})
      AND NOT EXISTS (SELECT 1 FROM auth.source_names WHERE name = ${uid})`
  ).length > 0;

export const generateUniqueAbbreviation = async (length: number, maxAttempts = 100): Promise<string> => {
  for (let i = 0; i < maxAttempts; i++) {
    const abbr = generateAbbreviation(length);
    if (abbr !== EMERGENCY_ADMIN_UID && (await uidAvailable(abbr))) {
      return abbr;
    }
  }
  throw new Error(`Failed to generate unique abbreviation after ${maxAttempts} attempts`);
};

/**
 * Generate a secure random password that meets FreeIPA policy requirements.
 * Delegates to @k2b/stdlib `password.random` which uses rejection
 * sampling over `crypto.getRandomValues`. A length of 20 with all 4 classes
 * makes the probability of any one class being entirely absent astronomically
 * small (~4 × (3/4)^20 ≈ 0.4%) — acceptable for a temporary admin-generated
 * password; operators can retry if FreeIPA rejects on policy.
 */
const generateFreeIpaPassword = (): string => password.random({ length: 20, uppercase: true, numbers: true, symbols: true });

/** Calculate account expiration date based on config */
const calculateAccountExpiration = async (): Promise<Date | null> => {
  const expiresDays = await settings.get<number | null>("user.account.ipa_expires_days");
  const days = expiresDays;

  if (days && days > 0) {
    const expiry = new Date();
    expiry.setDate(expiry.getDate() + days);
    return expiry;
  }

  return null;
};

export type AddIpaResult = {
  id: string;
  uid: string;
  accountExpires: string | null;
  /** The temporary password - only for internal use (email sending), not exposed to client */
  _temporaryPassword: string;
  reactivated: boolean;
};

/**
 * The most directory requests `addIpa` makes: the lookup, the creation or reuse, per base group the membership and
 * its check, the renewal, the release, and the two that undo a reuse (one undoes a creation).
 */
const addIpaCalls = async (profile: UserProfile = "user"): Promise<number> => {
  const config = await getFreeIpaConfig();
  return 6 + 2 * new Set([...config.groupsBaseSync, ...(profile === "user" ? config.groupsBaseIpaRealm : [])]).size;
};

type AddIpaParams = {
  ipaSession: string;
  data: CreateUser;
  profile?: UserProfile;
  accountExpires?: Date | null;
  actor?: AuditActor;
};

/** The terms of a local account that a promotion carries over: a change of them during the promotion refuses it. */
type AccountTerms = {
  profile: string;
  accountExpires: Date | null;
  givenname: string | null;
  sn: string | null;
  displayName: string | null;
};

/** The local account a promotion takes over, with the terms its caller planned with when it read them. */
type PromotedAccount = { id: string; uid: string; mail: string; terms?: AccountTerms };

/** Who gets the directory account and under which name; fixed before the operation claims it. */
type AddIpaPlan = {
  local?: PromotedAccount;
  uid: string;
  email: string;
  targetProfile: UserProfile;
  displayName: string;
  accountExpiry: Date | null;
};

/**
 * The directory's answer, and how to undo what the calls changed: a created entry, or a reused entry's access. `undo`
 * answers whether it did; when it did not, it kept the claim and recorded why.
 */
type AddIpaDone = {
  reactivated: boolean;
  entry: Record<string, unknown> | undefined;
  temporaryPassword: string;
  undo: () => Promise<boolean>;
};

const ACCOUNT_CHANGED = {
  ok: false as const,
  code: "ACCOUNT_CHANGED",
  status: 409 as const,
  error: "The account changed. Refresh and retry.",
};

/** The local account a promotion selects by address: an exact legacy match first, else the only local match. */
const selectPromoted = async (db: SQL, email: string) => {
  const matches = await findAccountsByEmail(db, email);
  const locals = matches.filter((row) => row.provider === "local");
  return { matches, local: locals.find((row) => row.mail === email) ?? (locals.length === 1 ? locals[0] : undefined) };
};

const sameTerms = (a: AccountTerms, b: AccountTerms) =>
  a.profile === b.profile &&
  (a.accountExpires?.getTime() ?? null) === (b.accountExpires?.getTime() ?? null) &&
  (a.givenname ?? "") === (b.givenname ?? "") &&
  (a.sn ?? "") === (b.sn ?? "") &&
  (a.displayName ?? "") === (b.displayName ?? "");

/**
 * A change in FreeIPA that the operation could not undo, or whose commit's outcome is unknown: the claim stays until
 * it expires or an operator discards it, and the audit log names the account, whether the operation created its entry
 * or reused an existing one, and the reason.
 */
const compensationFailed = async (
  params: AddIpaParams,
  plan: AddIpaPlan,
  entry: "created" | "reused",
  reason: string,
  error?: unknown,
): Promise<void> => {
  const subject = { uid: plan.uid, userId: plan.local?.id ?? null, entry, reason };
  log.error("A FreeIPA change could not be undone; its claim stays until it expires or is discarded.", {
    ...subject,
    error: error === undefined ? undefined : error instanceof Error ? error.message : String(error),
  });
  try {
    await audit.record({
      action: "accounts.user.directory_compensation",
      outcome: "failed",
      actor: params.actor,
      target: { type: "user", id: plan.local?.id ?? null, label: plan.uid },
      metadata: subject,
    });
  } catch (auditError) {
    log.error("Recording a failed FreeIPA compensation failed.", {
      ...subject,
      error: auditError instanceof Error ? auditError.message : String(auditError),
    });
  }
};

/**
 * Under the address's lock: the address still selects the account the operation claimed, with the same terms, or
 * still no account. The preparation and the commit both check it, so a change during the directory calls commits
 * nothing. Returns the promoted account's terms for the commit's check.
 */
const checkAddIpa = async (
  tx: SQL,
  params: AddIpaParams,
  plan: AddIpaPlan,
  terms: AccountTerms | undefined,
): Promise<MutationResult<AccountTerms | undefined>> => {
  await lockAccountEmail(tx, params.data.email);
  const { matches, local } = await selectPromoted(tx, params.data.email);
  if (!local && matches.length > 0) return emailAlreadyUsed();
  const expected = plan.local;
  if (expected ? !local || local.id !== expected.id || local.uid !== expected.uid || local.mail !== expected.mail : local)
    return ACCOUNT_CHANGED;
  if (local) {
    // This row lock prevents promotion from overwriting a concurrent email edit.
    // NO KEY UPDATE remains compatible with the independent claim's FK KEY SHARE lock.
    const [current] = await tx<
      {
        uid: string;
        provider: string;
        mail: string;
        is_admin: boolean;
        profile: string;
        account_expires: Date | null;
        given_name: string | null;
        sn: string | null;
        display_name: string | null;
      }[]
    >`SELECT uid,provider,mail,is_admin,profile,account_expires,given_name,sn,display_name
      FROM auth.users WHERE id=${local.id}::uuid FOR NO KEY UPDATE`;
    if (!current || current.provider !== "local" || current.mail !== local.mail) return emailAlreadyUsed();
    // As the account's readers resolve them, so a caller's terms compare equal to an unchanged account.
    const observed = {
      profile: resolveProviderProfile(current).profile,
      accountExpires: current.account_expires,
      givenname: current.given_name,
      sn: current.sn,
      displayName: resolveBaseUserDisplayName(current),
    };
    if (terms && !sameTerms(terms, observed)) return ACCOUNT_CHANGED;
    if (current.is_admin && current.profile === "user")
      return {
        ok: false,
        code: "ADMIN_REMOVE_FIRST",
        status: 409,
        error: "Remove administrator authority through its owner before changing this account's source or deleting it.",
      };
    return { ok: true, data: observed };
  }
  if ((await tx`SELECT 1 FROM auth.users WHERE uid = ${plan.uid}`).length > 0) {
    return { ok: false, error: `UID '${plan.uid}' already exists`, status: 400 };
  }
  return { ok: true, data: undefined };
};

const planAddIpa = async (params: AddIpaParams, uid: string, local?: PromotedAccount): Promise<AddIpaPlan> => ({
  local,
  uid,
  email: local?.mail ?? normalizeAccountEmail(params.data.email),
  targetProfile: params.profile ?? "user",
  displayName: params.data.displayName || `${params.data.givenname} ${params.data.sn}`,
  accountExpiry: params.accountExpires === undefined ? await calculateAccountExpiration() : params.accountExpires,
});

/** The keys an `addIpa` operation claims besides the promoted account: its address and its directory name. */
const addIpaKeys = (plan: AddIpaPlan): string[] => [`email:${normalizeAccountEmail(plan.email)}`, `name:${plan.uid}`];

/** The directory calls under the operation's claim, without a database lock. */
const remoteAddIpa = async (directory: DirectoryOperation, params: AddIpaParams, plan: AddIpaPlan): Promise<MutationResult<AddIpaDone>> => {
  const { ipaSession } = params;
  const { local, uid, email, accountExpiry } = plan;
  const directoryUrl = await getIpaUrl();
  const remote = await freeipa.client.read({ url: directoryUrl, ipaSession, method: "user_show", args: [uid], options: { all: true } });
  // Only FreeIPA's exact NotFound response establishes absence. Denied/unavailable lookups never permit creation.
  if (remote.error && !(remote.error.kind === "rpc" && remote.error.code === 4001 && remote.error.name === "NotFound")) {
    return { ok: false, error: remote.error.message, status: freeipa.util.mapIpaErrorCode(remote.error.code) };
  }
  const [retry] = local
    ? await sql<
        { directory_url: string; uid: string; mail: string; remote_id: string; previous_expiry: Date | null; was_disabled: boolean }[]
      >`
      SELECT directory_url, uid, mail, remote_id, previous_expiry, was_disabled FROM auth.ipa_reactivations WHERE user_id = ${local.id}::uuid`
    : [];
  const [posix] = local
    ? await sql<{ uid_number: number | null }[]>`
      SELECT uid_number FROM auth.user_posix WHERE user_id = ${local.id}::uuid AND managed_by = 'ipa'`
    : [];
  if (retry && remote.error) return { ok: false, error: IPA_IDENTITY_CONFLICT, status: 409 };
  if (remote.error && posix?.uid_number !== null && posix?.uid_number !== undefined) {
    return { ok: false, error: IPA_MISSING_CONFLICT, status: 409 };
  }
  const reactivated = !remote.error;
  let remoteEntry: Record<string, unknown> | undefined;
  if (reactivated) {
    const entry = remote.result?.result;
    if (!local || !isIpaEntry(entry)) {
      return { ok: false, error: IPA_IDENTITY_CONFLICT, status: 409 };
    }
    remoteEntry = entry;
    const conflict = reactivationConflict({
      entry: remoteEntry,
      uid,
      mail: email,
      uidNumber: posix?.uid_number ?? null,
      retry,
      directoryUrl,
      now: new Date(),
    });
    if (conflict) return { ok: false, error: conflict, status: 409 };
    // Committed on its own: this identity claim must survive failure after user_mod/user_enable.
    await sql`INSERT INTO auth.ipa_reactivations(user_id, directory_url, uid, mail, remote_id, previous_expiry, was_disabled)
      VALUES (${local.id}::uuid, ${directoryUrl}, ${uid}, ${email}, ${ipaEntryId(remoteEntry)!},
        ${freeipa.util.parseGeneralizedTime(remoteEntry.krbprincipalexpiration)}, ${freeipa.util.str(remoteEntry.nsaccountlock).toLowerCase() === "true"})
      ON CONFLICT(user_id) DO NOTHING`;
  }

  const temporaryPassword = generateFreeIpaPassword();
  const ipaOpts: Record<string, unknown> = {
    givenname: params.data.givenname,
    sn: params.data.sn,
    cn: plan.displayName,
    displayname: plan.displayName,
    mail: email,
    userpassword: temporaryPassword,
  };
  // Reusing an entry must preserve its additional directory email addresses.
  if (reactivated) delete ipaOpts.mail;
  if (!reactivated && accountExpiry) {
    ipaOpts.krbprincipalexpiration = freeipa.util.toGeneralizedTime(accountExpiry);
  }

  const response = await directory.call({
    url: directoryUrl,
    ipaSession,
    method: reactivated ? "user_mod" : "user_add",
    args: [uid],
    options: ipaOpts,
  });
  if (response.error) {
    const code = response.error.code;
    if (code === 4001 && response.error.name === "NotFound") return { ok: false, error: IPA_IDENTITY_CONFLICT, status: 409 };
    if (code === 4001)
      return {
        ok: false,
        error: "IPA session expired. Please log in again.",
        status: 401,
      };
    if (code === 4301)
      return {
        ok: false,
        error: "You don't have permission to create users.",
        status: 403,
      };
    return {
      ok: false,
      error: response.error.message || "Failed to create user.",
      status: 400,
    };
  }

  if (!reactivated) {
    // The operation created the entry: a refused commit deletes it, so a retry starts from the same state.
    const undo = async () => {
      try {
        const deleted = await directory.call({ url: directoryUrl, ipaSession, method: "user_del", args: [uid], options: {} });
        if (deleted.error) throw new Error(deleted.error.message);
        return true;
      } catch (error) {
        directory.keepClaim();
        await compensationFailed(params, plan, "created", "delete_failed", error);
        return false;
      }
    };
    return {
      ok: true,
      data: { reactivated, entry: response.result?.result as Record<string, unknown> | undefined, temporaryPassword, undo },
    };
  }

  const config = await getFreeIpaConfig();
  const groups = new Set([...config.groupsBaseSync, ...(plan.targetProfile === "user" ? config.groupsBaseIpaRealm : [])]);
  for (const group of groups) {
    const membership = await directory.call({
      url: directoryUrl,
      ipaSession,
      method: "group_add_member",
      args: [group],
      options: { user: [uid] },
    });
    if (membership.error)
      return { ok: false, error: membership.error.message, status: freeipa.util.mapIpaErrorCode(membership.error.code) };
    const added = membership.result?.result;
    // FreeIPA can report membership failures inside a successful RPC response. Verify already-members on retry.
    if (!isIpaEntry(added) || !Array.isArray(added.member_user) || !added.member_user.includes(uid)) {
      const shown = await freeipa.client.read({ url: directoryUrl, ipaSession, method: "group_show", args: [group] });
      const entry = shown.result?.result;
      if (shown.error || !isIpaEntry(entry) || !Array.isArray(entry.member_user) || !entry.member_user.includes(uid)) {
        return { ok: false, error: "FreeIPA group membership could not be restored. Retry the approval.", status: 500 };
      }
    }
  }

  const isDisabled = freeipa.util.str(remoteEntry?.nsaccountlock).toLowerCase() === "true";
  const wasDisabled = retry?.was_disabled ?? isDisabled;
  const previousExpiry = retry ? retry.previous_expiry : freeipa.util.parseGeneralizedTime(remoteEntry?.krbprincipalexpiration);
  const undo = async () => {
    try {
      if (wasDisabled) {
        const disabled = await directory.call({ url: directoryUrl, ipaSession, method: "user_disable", args: [uid] });
        if (disabled.error) throw new Error(disabled.error.message);
      }
      const restored = await directory.call({
        url: directoryUrl,
        ipaSession,
        method: "user_mod",
        args: [uid],
        options: { krbprincipalexpiration: previousExpiry ? freeipa.util.toGeneralizedTime(previousExpiry) : "" },
      });
      if (restored.error) throw new Error(restored.error.message);
      return true;
    } catch (error) {
      // Keep the request pending: a retry of the reactivation reconciles the entry once the claim ends.
      directory.keepClaim();
      await compensationFailed(params, plan, "reused", "access_rollback_failed", error);
      return false;
    }
  };
  // Restore access only after password and group work succeeds. A later failure, the commit's included, undoes it.
  try {
    const renewed = await directory.call({
      url: directoryUrl,
      ipaSession,
      method: "user_mod",
      args: [uid],
      options: { krbprincipalexpiration: accountExpiry ? freeipa.util.toGeneralizedTime(accountExpiry) : "" },
    });
    if (renewed.error) {
      await undo();
      return { ok: false, error: renewed.error.message, status: freeipa.util.mapIpaErrorCode(renewed.error.code) };
    }
    if (isDisabled) {
      const enabled = await directory.call({ url: directoryUrl, ipaSession, method: "user_enable", args: [uid] });
      if (enabled.error) {
        await undo();
        return { ok: false, error: enabled.error.message, status: freeipa.util.mapIpaErrorCode(enabled.error.code) };
      }
    }
  } catch (error) {
    await undo();
    throw error;
  }
  // user_mod may omit unchanged POSIX fields: preserve the verified user_show snapshot.
  return { ok: true, data: { reactivated, entry: remoteEntry, temporaryPassword, undo } };
};

/** The local effect, after the check again, in the transaction that ends the operation. */
const commitAddIpa = async (
  tx: SQL,
  params: AddIpaParams,
  plan: AddIpaPlan,
  terms: AccountTerms | undefined,
  done: AddIpaDone,
): Promise<MutationResult<AddIpaResult>> => {
  const checked = await checkAddIpa(tx, params, plan, terms);
  if (!checked.ok) return checked;
  const { local, uid, email, targetProfile, displayName, accountExpiry } = plan;
  const { givenname, sn } = params.data;
  const ipaResult = done.entry;
  const uidNumber = ipaResult ? freeipa.util.num(ipaResult.uidnumber) : null;
  const now = new Date();
  let id: string;
  try {
    if (local) {
      // Provider switch: update existing local account to IPA user
      const updateRows: DbRow[] = await tx`
        UPDATE auth.users SET
          ${ordinaryAccountIdentity({ source: "freeipa", profile: targetProfile })},
          admin = false,
          given_name = ${givenname},
          sn = ${sn},
          display_name = ${displayName},
          mail = ${email},
          account_expires = ${accountExpiry}
        WHERE id = ${local.id}
        RETURNING id
      `;
      id = updateRows[0]!.id as string;
    } else {
      // New user: insert
      const insertRows: DbRow[] = await tx`
        INSERT INTO auth.users (uid, source, profile, admin, given_name, sn, display_name, mail, account_expires)
        VALUES (${uid}, 'freeipa', ${targetProfile}, false, ${givenname}, ${sn}, ${displayName}, ${email}, ${accountExpiry})
        RETURNING id
      `;
      id = insertRows[0]!.id as string;
    }
    await upsertUserIpaData(
      {
        userId: id,
        entryId: ipaResult ? ipaEntryId(ipaResult) : null,
        uidNumber,
        primaryGidNumber: ipaResult ? freeipa.util.num(ipaResult.gidnumber) : null,
        homeDirectory: ipaResult ? freeipa.util.str(ipaResult.homedirectory) || null : null,
        loginShell: ipaResult ? freeipa.util.str(ipaResult.loginshell) || null : null,
        passwordExpires: now,
        syncedAt: now,
      },
      tx,
    );
    if (!local) await coreUserEventPublisher().publish(tx, "user.created", { subject: id, data: { userId: id, provider: "ipa" } });
  } catch (dbError) {
    log.error("FreeIPA account changed but local DB update failed. Retry promotion to reconcile reactivation.", {
      uid,
      email,
      userId: local?.id ?? null,
      uidNumber,
      targetProfile,
      error: dbError instanceof Error ? dbError.message : String(dbError),
    });
    throw dbError;
  }

  if (done.reactivated) await tx`DELETE FROM auth.ipa_reactivations WHERE user_id = ${id}::uuid`;

  return {
    ok: true,
    data: {
      id,
      uid,
      reactivated: done.reactivated,
      accountExpires: accountExpiry ? accountExpiry.toISOString() : null,
      _temporaryPassword: done.temporaryPassword,
    },
  };
};

/**
 * After a refused or failed commit: undoes what the directory calls changed if the commit rolled back, then releases
 * the claim. Never throws, so the commit's own error stays the caller's. The claim stays, with an audit entry, when
 * the undo failed, when a newer operation took the claim over, or when the commit's outcome is unknown.
 */
const giveBack = async (directory: DirectoryOperation, params: AddIpaParams, plan: AddIpaPlan, done: AddIpaDone): Promise<void> => {
  const entry = done.reactivated ? "reused" : "created";
  try {
    if (await directory.stillClaimed()) {
      // The commit rolled back. A failed undo keeps the claim and records itself.
      await done.undo();
      try {
        await directory.release();
      } catch (error) {
        await compensationFailed(params, plan, entry, "release_failed", error);
      }
      return;
    }
    // The claim is gone: the commit went through, or a newer operation took the claim over.
    if ((await sql`SELECT 1 FROM auth.users WHERE uid = ${plan.uid} AND provider = 'ipa'`).length > 0) return;
    await compensationFailed(params, plan, entry, "superseded");
  } catch (error) {
    await compensationFailed(params, plan, entry, "outcome_unknown", error);
  }
};

/**
 * Promotes a local account to FreeIPA as one directory operation of `remoteAdminMutation`: it claims the account, its
 * address and its name, calls the directory without a database lock, and commits after checking the account and its
 * terms again. A refused commit deletes the entry it created or undoes the access a reused entry got back, and
 * releases the claim, so the approval can be retried.
 */
const promote = async (params: AddIpaParams & { account: PromotedAccount }): Promise<MutationResult<AddIpaResult>> => {
  const plan = await planAddIpa(params, params.account.uid, params.account);
  let terms: AccountTerms | undefined;
  let giveUp: (() => Promise<void>) | undefined;
  let result: MutationResult<AddIpaResult>;
  try {
    result = await remoteAdminMutation(
      {
        id: params.account.id,
        source: "core",
        operation: "switch_provider",
        rejectAdmin: true,
        removesUsable: true,
        actor: params.actor,
        calls: await addIpaCalls(plan.targetProfile),
        keys: addIpaKeys(plan),
        prepare: async (tx) => {
          const checked = await checkAddIpa(tx, params, plan, params.account.terms);
          if (!checked.ok) return checked;
          terms = checked.data;
          return { ok: true, data: undefined };
        },
      },
      async (directory) => {
        const done = await remoteAddIpa(directory, params, plan);
        if (done.ok) giveUp = () => giveBack(directory, params, plan, done.data);
        return done;
      },
      (tx, done) => commitAddIpa(tx, params, plan, terms, done),
    );
  } catch (error) {
    await giveUp?.();
    throw error;
  }
  if (!result.ok) await giveUp?.();
  else await session.revokeAllForUser(params.account.id);
  return result;
};

/** `promote` for a caller that names the account, such as a provider switch. */
export const promoteIpa = async (params: AddIpaParams & { account: PromotedAccount }): Promise<MutationResult<AddIpaResult>> =>
  (await ensureFreeIpaMutationAvailable()) ?? promote(params);

/**
 * Creates a FreeIPA account for an address, or promotes the local account the address selects (`promoteIpa`). A new
 * account is one directory operation that claims its address and its new name.
 */
export const addIpa = async (params: AddIpaParams): Promise<MutationResult<AddIpaResult>> => {
  const unavailable = await ensureFreeIpaMutationAvailable();
  if (unavailable) return unavailable;
  const { local } = await selectPromoted(sql, params.data.email);
  if (local) return promote({ ...params, account: { id: local.id, uid: local.uid, mail: local.mail } });
  let uid: string;
  try {
    uid = await generateUniqueAbbreviation(await settings.get<number>("user.abbr_length"));
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Failed to generate UID", status: 500 };
  }
  const plan = await planAddIpa(params, uid);
  const directory = directoryOperation({ operation: "add_ipa", keys: addIpaKeys(plan), calls: await addIpaCalls(plan.targetProfile) });
  const claimed = await boundedPrepare(() =>
    sql.begin(async (tx): Promise<MutationResult<void>> => {
      await boundLockWait(tx);
      const ready = await checkAddIpa(tx, params, plan, undefined);
      return ready.ok ? directory.claim(tx) : ready;
    }),
  );
  if (!claimed.ok) return claimed;
  let done: MutationResult<AddIpaDone>;
  try {
    done = await remoteAddIpa(directory, params, plan);
  } catch (error) {
    await directory.release();
    throw error;
  }
  if (!done.ok) {
    await directory.release();
    return done;
  }
  const { data } = done;
  let result: MutationResult<AddIpaResult>;
  try {
    result = await commitDirectoryOperation(
      directory,
      (work) => sql.begin(work),
      (tx) => commitAddIpa(tx, params, plan, undefined, data),
    );
  } catch (error) {
    await giveBack(directory, params, plan, data);
    throw error;
  }
  if (!result.ok) await giveBack(directory, params, plan, data);
  return result;
};

// ==========================
// MUTATION: updateProfile
// ==========================

/**
 * Update user profile. Handles all realms internally.
 */
export const updateProfile = async (params: {
  ipaSession?: string | null;
  id: string;
  data: IpaPatchData;
}): Promise<MutationResult<void>> => {
  const { id } = params;
  const data = { ...params.data };
  const newMail = data.mail ? normalizeAccountEmail(data.mail) : undefined;
  const directory = directoryOperation({
    operation: "update_profile",
    keys: [`account:${id}`, ...(newMail ? [`email:${newMail}`] : [])],
    calls: 1,
  });
  /** The account and its new email address under their locks; the commit of a directory change checks them again. */
  const check = async (tx: SQL): Promise<MutationResult<{ uid: string; provider: string }>> => {
    if (!(await coreMayWriteAccount(tx, id))) return ACCOUNT_SOURCE_OWNED;
    if (data.mail !== undefined) await lockAccountEmail(tx, data.mail);
    else await tx`LOCK TABLE auth.users IN ROW EXCLUSIVE MODE`;

    const userRows: DbRow[] = await tx`SELECT uid, provider, profile, mail FROM auth.users WHERE id = ${id} FOR UPDATE`;
    if (userRows.length === 0) {
      return { ok: false, error: "User not found", status: 404 };
    }
    if (data.mail !== undefined) {
      const email = normalizeAccountEmail(data.mail);
      const existingEmail = (userRows[0]!.mail as string | null) ?? "";
      if (email === normalizeAccountEmail(existingEmail)) {
        // Keep the stored spelling: legacy provider/mail uniqueness is case-sensitive.
        delete data.mail;
      } else {
        if (email && (await findAccountsByEmail(tx, email)).some((row) => row.id !== id)) return emailAlreadyUsed();
        data.mail = email;
      }
    }
    return { ok: true, data: { uid: userRows[0]!.uid as string, provider: resolveProviderProfile(userRows[0]!).provider } };
  };
  const writeAccount = async (tx: SQL) => {
    await tx`
    UPDATE auth.users
    SET given_name = CASE WHEN ${data.givenname !== undefined} THEN ${data.givenname ?? ""} ELSE given_name END,
        sn = CASE WHEN ${data.sn !== undefined} THEN ${data.sn ?? ""} ELSE sn END,
        display_name = CASE WHEN ${data.displayName !== undefined} THEN ${data.displayName ?? ""} ELSE display_name END
    WHERE id = ${id}
  `;

    if (data.mail !== undefined) {
      await tx`UPDATE auth.users SET mail = ${data.mail || null} WHERE id = ${id}`;
    }
  };

  const prepared = await boundedPrepare(() =>
    sql.begin(async (tx): Promise<MutationResult<{ uid: string; ipaSession: string } | null>> => {
      await boundLockWait(tx);
      const checked = await check(tx);
      if (!checked.ok) return checked;
      if (checked.data.provider !== "ipa") {
        // Only here: a directory change claims its new address after this check, so `check` would see its own claim.
        if (data.mail && (await directoryClaimHeld(tx, `email:${data.mail}`))) return emailAlreadyUsed();
        await writeAccount(tx);
        return { ok: true, data: null };
      }
      const unavailable = await ensureFreeIpaMutationAvailable();
      if (unavailable) return unavailable;
      if (!params.ipaSession) {
        return {
          ok: false,
          error: "IPA session required to update IPA user",
          status: 400,
        };
      }
      const claimed = await directory.claim(tx);
      return claimed.ok ? { ok: true, data: { uid: checked.data.uid, ipaSession: params.ipaSession } } : claimed;
    }),
  );
  if (!prepared.ok) return prepared;
  if (!prepared.data) return { ok: true, data: undefined };
  const { uid, ipaSession } = prepared.data;

  const ipaOptions: Record<string, unknown> = {};
  if (data.givenname !== undefined) ipaOptions.givenname = data.givenname;
  if (data.sn !== undefined) ipaOptions.sn = data.sn;
  if (data.displayName !== undefined) ipaOptions.displayname = data.displayName;
  if (data.mail !== undefined) ipaOptions.mail = data.mail || "";
  if (data.ipa?.phone !== undefined) ipaOptions.telephonenumber = data.ipa.phone || "";
  if (data.ipa?.address?.street !== undefined) ipaOptions.street = data.ipa.address.street || "";
  if (data.ipa?.address?.postalCode !== undefined) ipaOptions.postalcode = data.ipa.address.postalCode || "";
  if (data.ipa?.address?.city !== undefined) ipaOptions.l = data.ipa.address.city || "";
  if (data.ipa?.address?.state !== undefined) ipaOptions.st = data.ipa.address.state || "";
  if (data.ipa?.sshPublicKeys !== undefined) {
    ipaOptions.ipasshpubkey = data.ipa.sshPublicKeys.length > 0 ? data.ipa.sshPublicKeys : "";
  }

  let response: Awaited<ReturnType<typeof directory.call>>;
  try {
    response = await directory.call({ url: await getIpaUrl(), ipaSession, method: "user_mod", args: [uid], options: ipaOptions });
  } catch (error) {
    await directory.release();
    throw error;
  }
  if (response.error) {
    await directory.release();
    return {
      ok: false,
      error: response.error.message ?? "Failed to update user in FreeIPA",
      status: freeipa.util.mapIpaErrorCode(response.error.code),
    };
  }

  const result = response.result?.result as Record<string, unknown> | undefined;
  return commitDirectoryOperation<void>(
    directory,
    (work) => sql.begin(work),
    async (tx) => {
      // The account or the address changed during the directory call: nothing commits, the claim stays until it expires.
      const checked = await check(tx);
      if (!checked.ok) return checked;
      // Partial patch: never touch uid_number, password expiry, last-login, or
      // other full-sync fields when the user is only editing profile attributes.
      await patchUserIpaData(
        {
          userId: id,
          phone: data.ipa?.phone,
          street: data.ipa?.address?.street,
          postalCode: data.ipa?.address?.postalCode,
          city: data.ipa?.address?.city,
          state: data.ipa?.address?.state,
          sshPublicKeys:
            data.ipa?.sshPublicKeys !== undefined
              ? Array.isArray(result?.ipasshpubkey)
                ? (result?.ipasshpubkey as string[])
                : []
              : undefined,
          sshFingerprints:
            data.ipa?.sshPublicKeys !== undefined
              ? Array.isArray(result?.sshpubkeyfp)
                ? (result?.sshpubkeyfp as string[])
                : []
              : undefined,
          syncedAt: new Date(),
        },
        tx,
      );
      await writeAccount(tx);
      return { ok: true, data: undefined };
    },
  );
};

// ==========================
// MUTATION: resetPassword
// ==========================

/**
 * Reset a user's password to a new random password.
 */
export const resetPassword = async (params: {
  ipaSession: string;
  /** User ID (database UUID) */
  id: string;
}): Promise<MutationResult<{ password: string }>> => {
  const unavailable = await ensureFreeIpaMutationAvailable();
  if (unavailable) return unavailable;
  const { ipaSession, id } = params;

  // Look up uid from database
  const userRows: DbRow[] = await sql`SELECT uid FROM auth.users WHERE id = ${id}`;
  if (userRows.length === 0) {
    return { ok: false, error: "User not found", status: 404 };
  }
  const uid = userRows[0]!.uid as string;

  const newPassword = generateFreeIpaPassword();
  const url = await getIpaUrl();

  return runDirectoryOperation<{ password: string }, { password: string }>(
    { operation: "reset_password", keys: [`account:${id}`], calls: 1 },
    {
      remote: async (directory) => {
        const response = await directory.call({ url, ipaSession, method: "user_mod", args: [uid], options: { userpassword: newPassword } });
        if (response.error) {
          return {
            ok: false,
            error: response.error.message ?? "Failed to reset password",
            status: freeipa.util.mapIpaErrorCode(response.error.code),
          };
        }
        return { ok: true, data: { password: newPassword } };
      },
      // Update password expiry in local DB (password is now "expired" / temporary)
      commit: async (tx, data) => {
        await tx`
    INSERT INTO auth.user_ipa_data (user_id, ipa_password_expires, synced_at)
    VALUES (${id}, now(), now())
    ON CONFLICT (user_id) DO UPDATE SET
      ipa_password_expires = EXCLUDED.ipa_password_expires,
      synced_at = EXCLUDED.synced_at
  `;
        return { ok: true, data };
      },
    },
  );
};

// ==========================
// MUTATION: setExpiry
// ==========================

/**
 * Set or remove account expiration date.
 */
export const setExpiry = async (params: {
  actor?: AuditActor;
  ipaSession: string;
  id: string;
  expiryDate: string | null;
}): Promise<MutationResult<void>> => {
  const unavailable = await ensureFreeIpaMutationAvailable();
  if (unavailable) return unavailable;
  const [user] = await sql<{ uid: string; source: string }[]>`SELECT uid,source FROM auth.users WHERE id=${params.id}::uuid`;
  if (!user) return { ok: false, error: "User not found", status: 404 };
  const expires = params.expiryDate ? new Date(params.expiryDate) : null;
  if (expires && !Number.isFinite(expires.getTime())) return { ok: false, error: "Invalid account expiry", status: 400 };
  expires?.setUTCHours(23, 59, 59, 0);
  if (user.source === "core")
    return adminMutation(
      { action: "accounts.user.set_expiry", actor: params.actor, target: { type: "user", id: params.id } },
      async (tx) => {
        const [current] = await tx<{ uid: string; provider: "local" | "ipa" }[]>`
          SELECT uid,provider FROM auth.users WHERE id=${params.id}::uuid FOR UPDATE`;
        if (!current) return { ok: false, error: "User not found", status: 404 };
        if (current.provider !== "local") return { ok: false, error: "Only local accounts support local expiry changes", status: 400 };
        if (expires && hasReservedEmergencyUid(current))
          return { ok: false, error: "The emergency admin account cannot have an expiration date.", status: 400 };
        await tx`UPDATE auth.users SET account_expires=${expires} WHERE id=${params.id}::uuid`;
        return { ok: true, data: undefined };
      },
    );
  const url = await getIpaUrl();
  return remoteAdminMutation(
    {
      id: params.id,
      actor: params.actor,
      source: "freeipa",
      operation: "set_expiry",
      rejectAdmin: false,
      removesUsable: true,
      nextExpiry: expires,
      calls: 1,
    },
    async (directory) => {
      const response = await directory.call({
        url,
        ipaSession: params.ipaSession,
        method: "user_mod",
        args: [user.uid],
        options: { krbprincipalexpiration: expires ? freeipa.util.toGeneralizedTime(expires) : null },
      });
      return response.error
        ? {
            ok: false,
            error: response.error.message ?? "Failed to update account expiry",
            status: freeipa.util.mapIpaErrorCode(response.error.code),
          }
        : { ok: true, data: undefined };
    },
    async (tx, _data, observedAt) => {
      await tx`UPDATE auth.users SET account_expires=${expires},account_expires_observed_at=${observedAt}::timestamptz
      WHERE id=${params.id}::uuid AND source='freeipa' AND account_expires_observed_at<=${observedAt}::timestamptz`;
      await tx`INSERT INTO auth.user_ipa_data(user_id,synced_at) VALUES (${params.id}::uuid,now())
      ON CONFLICT(user_id) DO UPDATE SET synced_at=EXCLUDED.synced_at`;
      return { ok: true, data: undefined };
    },
  );
};

// ==========================
// MUTATION: demoteToGuest
// ==========================

/**
 * Demote IPA user to guest (removes from FreeIPA, keeps in local DB as guest).
 */
export const demoteToGuest = async (params: {
  ipaSession: string;
  /** User ID (database UUID) */
  id: string;
  actor: { userId: string; uid: string };
}): Promise<MutationResult<void>> => {
  const unavailable = await ensureFreeIpaMutationAvailable();
  if (unavailable) return unavailable;
  const { ipaSession, id, actor } = params;

  const userRows: DbRow[] = await sql`
    SELECT uid, mail, display_name, provider, profile
    FROM auth.users
    WHERE id = ${id} AND provider = 'ipa'
  `;
  if (userRows.length === 0) {
    return {
      ok: false,
      error: "User not found or not an IPA user",
      status: 404,
    };
  }
  const { provider: previousProvider, profile: previousProfile } = resolveProviderProfile(userRows[0]!);
  const uid = userRows[0]!.uid as string;
  const mail = (userRows[0]!.mail as string) ?? null;
  const displayName = (userRows[0]!.display_name as string) ?? null;
  const guestExpiresDays = await settings.get<number | null>("user.account.local_guest_expires_days");
  const accountExpires = guestExpiresDays && guestExpiresDays > 0 ? new Date(Date.now() + guestExpiresDays * 24 * 60 * 60 * 1000) : null;

  const directoryUrl = await getIpaUrl();
  let ipaDeleteNotFound = false;
  const result = await remoteAdminMutation(
    { id, source: "freeipa", operation: "demote_to_guest", rejectAdmin: true, removesUsable: true, actor, calls: 1 },
    async (directory) => {
      const response = await directory.call({ url: directoryUrl, ipaSession, method: "user_del", args: [uid], options: {} });
      const message = (response.error?.message ?? "").toLowerCase();
      ipaDeleteNotFound = message.includes("not found") || message.includes("does not exist");
      if (response.error && !ipaDeleteNotFound)
        return {
          ok: false,
          error: response.error.message ?? "Failed to delete user from FreeIPA",
          status: freeipa.util.mapIpaErrorCode(response.error.code),
        };
      return { ok: true, data: undefined };
    },
    async (tx) => {
      await transitionIpaUserToLocal({ userId: id, targetProfile: "guest", accountExpires, db: tx });
      await writeDeletedAccountAudit({
        db: tx,
        userId: id,
        uid,
        mail,
        displayName,
        previousProvider,
        previousProfile,
        reason: "manual_demote",
        meta: {
          actorUserId: actor.userId,
          actorUid: actor.uid,
          guestExpiresAt: accountExpires?.toISOString() ?? null,
          freeIpaUserAlreadyMissing: ipaDeleteNotFound,
        },
      });
      return { ok: true, data: undefined };
    },
  );
  if (!result.ok) return result;
  await session.revokeAllForUser(id);

  return { ok: true, data: undefined };
};

// ==========================
// MUTATION: delete
// ==========================

/**
 * Permanently delete user (from FreeIPA if applicable, and from local DB).
 */
export const deleteUser = async (params: {
  ipaSession?: string | null;
  /** User ID (database UUID) */
  id: string;
  actor: { userId: string; uid: string };
}): Promise<MutationResult<void>> => {
  const { ipaSession, id, actor } = params;

  const userRows: DbRow[] = await sql`
    SELECT uid, provider, profile, mail, display_name
    FROM auth.users
    WHERE id = ${id}
  `;
  if (userRows.length === 0) {
    return { ok: false, error: "User not found", status: 404 };
  }
  const uid = userRows[0]!.uid as string;
  const { provider, profile } = resolveProviderProfile(userRows[0]!);
  const mail = (userRows[0]!.mail as string) ?? null;
  const displayName = (userRows[0]!.display_name as string) ?? null;
  let ipaDeleteNotFound = false;

  if (provider === "ipa") {
    const unavailable = await ensureFreeIpaMutationAvailable();
    if (unavailable) return unavailable;
    if (!ipaSession) return { ok: false, error: "IPA session required to delete IPA user", status: 400 };
  }
  const directoryUrl = provider === "ipa" ? await getIpaUrl() : "";
  const commit = async (tx: typeof sql): Promise<MutationResult<void>> => {
    await writeDeletedAccountAudit({
      db: tx,
      userId: id,
      uid,
      mail,
      displayName,
      previousProvider: provider,
      previousProfile: profile,
      reason: "manual_delete",
      meta: {
        actorUserId: actor.userId,
        actorUid: actor.uid,
        deletedFromFreeIpa: provider === "ipa",
        freeIpaUserAlreadyMissing: provider === "ipa" ? ipaDeleteNotFound : false,
      },
    });
    await tx`DELETE FROM auth.users WHERE id = ${id}`;
    return { ok: true, data: undefined };
  };
  if (provider !== "ipa") return adminMutation({ action: "accounts.user.delete", actor, target: { type: "user", id } }, commit);
  return remoteAdminMutation(
    { id, source: "freeipa", operation: "remove", rejectAdmin: true, removesUsable: true, actor, calls: 1 },
    async (directory) => {
      const response = await directory.call({
        url: directoryUrl,
        ipaSession: ipaSession!,
        method: "user_del",
        args: [uid],
        options: {},
      });
      const message = (response.error?.message ?? "").toLowerCase();
      ipaDeleteNotFound = message.includes("not found") || message.includes("does not exist");
      if (response.error && !ipaDeleteNotFound)
        return {
          ok: false,
          error: response.error.message ?? "Failed to delete user from FreeIPA",
          status: freeipa.util.mapIpaErrorCode(response.error.code),
        };
      return { ok: true, data: undefined };
    },
    commit,
  );
};
