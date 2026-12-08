import type { SQL } from "bun";
import { HTTPException } from "hono/http-exception";
import type { MutationResult } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { switchTicketId } from "../account-source";
import { SourceBusy, switchSourceOwnerIn } from "../account-source/owner";
import { audit } from "../audit";
import { ConfirmedBrowserSignInError, requireConfirmedBrowserSignIn } from "../session/recent";
import { SETTINGS_MAP, validateSettingValue } from "../settings/defaults";
import { readStates } from "../settings/store";
import { adminMutation, listUsableAdmins, lockAdminsShared } from "./admin-guard";
import { adminRolloutError } from "./admins";
import { adminSql } from "./identity";
import { applyConfirmedSourceAdmins } from "./source-admins";

export type AdminSourcePreview = { granted: string[]; revoked: string[] };

/** Reads also allow a human's delegated credential; changing ownership requires the original web session. */
const requireAdmin = async (tx: SQL, authority: RequestAuthority) => {
  const actor = authority.actor;
  const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
  if (!user?.roles.includes("admin") || (actor.kind === "user" && actor.sessionKind === "app"))
    throw new HTTPException(403, { message: "Administrator access required" });
  const [current] = await tx`SELECT id FROM auth.users u WHERE u.id=${user.id}::uuid AND ${adminSql("u")}
    AND u.status='active' AND (u.account_expires IS NULL OR u.account_expires>now())`;
  if (!current) throw new HTTPException(403, { message: "Administrator access required" });
  return user;
};

const readAdminMappingPreview = async (tx: SQL, groups: unknown): Promise<AdminSourcePreview> => {
  const validated = validateSettingValue(SETTINGS_MAP.get("freeipa.admin_groups")!, groups);
  if (!validated.ok) throw new HTTPException(400, { message: validated.error });
  const names = Array.isArray(validated.value) ? validated.value.filter((name): name is string => typeof name === "string") : [];
  const rows = await tx<{ id: string; claim: boolean }[]>`WITH desired AS (
    SELECT u.id,u.is_admin,EXISTS (SELECT 1 FROM auth.ipa_user_effective_groups eg
      WHERE eg.user_id=u.id AND eg.group_name<>'cloud:admin' AND eg.group_name=ANY(${names}::text[])) AS claim
    FROM auth.users u WHERE u.source='freeipa'
  ) SELECT id,claim FROM desired WHERE is_admin IS DISTINCT FROM claim ORDER BY id`;
  return { granted: rows.filter((row) => row.claim).map((row) => row.id), revoked: rows.filter((row) => !row.claim).map((row) => row.id) };
};

const readPreview = async (tx: SQL, source: string, adminGroups?: string[]): Promise<AdminSourcePreview> => {
  if (source === "core" || !(await tx`SELECT 1 FROM auth.sources WHERE id=${source}`).length)
    throw new HTTPException(404, { message: "Account source not found" });
  if (source === "freeipa" && adminGroups === undefined) {
    const state = (await readStates(["freeipa.admin_groups"], tx)).get("freeipa.admin_groups");
    if (state?.stored === "unreadable")
      throw new HTTPException(409, {
        res: Response.json(
          { code: "setting_unreadable", message: "Restore a readable administrator group mapping before continuing." },
          { status: 409 },
        ),
      });
    return readAdminMappingPreview(tx, state?.value);
  }
  if (adminGroups !== undefined) {
    if (source !== "freeipa") throw new HTTPException(400, { message: "Only FreeIPA has an administrator group mapping." });
    return readAdminMappingPreview(tx, adminGroups);
  }
  const rows = await tx<{ id: string; admin_claim: boolean }[]>`SELECT id,admin_claim FROM auth.users
    WHERE source=${source} AND is_admin IS DISTINCT FROM admin_claim ORDER BY id`;
  return {
    granted: rows.filter((row) => row.admin_claim).map((row) => row.id),
    revoked: rows.filter((row) => !row.admin_claim).map((row) => row.id),
  };
};

export const previewSourceAdminOwner = (authority: RequestAuthority, source: string, adminGroups?: string[]): Promise<AdminSourcePreview> =>
  sql.begin(async (tx) => {
    await lockAdminsShared(tx);
    await requireAdmin(tx, authority);
    return readPreview(tx, source, adminGroups);
  });

/** Ownership and its administrator mapping require the same direct, recent browser proof. */
const requireSourceAdminBrowser = async (tx: SQL, authority: RequestAuthority): Promise<void> => {
  const actor = authority.actor,
    proof = authority.credentialProof;
  if (
    actor.kind !== "user" ||
    actor.sessionKind === "app" ||
    actor.delegation ||
    !actor.user.roles.includes("admin") ||
    authority.credentialKind !== "session" ||
    proof?.kind !== "session" ||
    proof.userId !== actor.user.id
  )
    throw new HTTPException(403, {
      res: Response.json({ code: "FORBIDDEN", message: "A recent administrator browser sign-in is required." }, { status: 403 }),
    });
  await requireAdmin(tx, authority);
  await requireConfirmedBrowserSignIn(tx, { userId: actor.user.id, sid: proof.sid }, (code) => {
    throw new ConfirmedBrowserSignInError(code);
  });
  const wait = await adminRolloutError(tx);
  if (wait && !wait.ok) throw new HTTPException(409, { res: Response.json({ code: wait.code, message: wait.error }, { status: 409 }) });
};

export const requireAdminMappingConfirmation = async (
  tx: SQL,
  authority: RequestAuthority,
  groups: unknown,
  confirmed?: AdminSourcePreview,
): Promise<void> => {
  const [owner] = await tx`SELECT may_set_admin FROM auth.sources WHERE id='freeipa'`;
  if (!owner?.may_set_admin) return;
  await requireSourceAdminBrowser(tx, authority);
  const preview = await readAdminMappingPreview(tx, groups);
  if (!confirmed || JSON.stringify(preview) !== JSON.stringify(confirmed))
    throw new HTTPException(409, {
      res: Response.json(
        { code: "ADMIN_PREVIEW_CHANGED", message: "The administrator list changed. Review the current list before confirming." },
        { status: 409 },
      ),
    });
};

export const changeSourceAdminOwner = async (
  authority: RequestAuthority,
  source: string,
  enabled: boolean,
  confirmed?: AdminSourcePreview,
): Promise<MutationResult<void>> => {
  const actor = authority.actor;
  const proof = authority.credentialProof;
  if (
    actor.kind !== "user" ||
    actor.sessionKind === "app" ||
    actor.delegation ||
    !actor.user.roles.includes("admin") ||
    authority.credentialKind !== "session" ||
    proof?.kind !== "session" ||
    proof.userId !== actor.user.id
  )
    return { ok: false, status: 403, code: "FORBIDDEN", error: "A recent administrator browser sign-in is required." };
  const auditActor = { userId: actor.user.id, uid: actor.user.uid, roles: actor.user.roles, provider: actor.user.provider };
  try {
    return await adminMutation(
      { action: "accounts.source.may_set_admin", actor: auditActor, target: { type: "account_source", id: source } },
      async (tx) => {
        await requireSourceAdminBrowser(tx, authority);
        const preview = enabled ? await readPreview(tx, source) : { granted: [], revoked: [] };
        const [owner] = await tx<{ may_set_admin: boolean }[]>`SELECT may_set_admin FROM auth.sources WHERE id=${source} FOR NO KEY UPDATE`;
        if (!owner || source === "core") throw new HTTPException(404, { message: "Account source not found" });
        if (enabled && (!confirmed || JSON.stringify(preview) !== JSON.stringify(confirmed)))
          return {
            ok: false,
            status: 409,
            code: "ADMIN_PREVIEW_CHANGED",
            error: "The administrator list changed. Review the current list before confirming.",
          };
        if (owner!.may_set_admin === enabled) return { ok: true, data: undefined };
        await tx`UPDATE auth.sources SET may_set_admin=${enabled},updated_at=clock_timestamp(),updated_by=${actor.user.id}::uuid WHERE id=${source}`;
        if (enabled) {
          if (source === "freeipa") {
            // Apply exactly the confirmed current mapping. A delayed pre-switch report
            // cannot reintroduce the previous mapping's claims afterwards.
            // The group projection can finish rebuilding without this lock. Do not
            // read it a second time and grant someone absent from the confirmation.
            await applyConfirmedSourceAdmins(tx, source, preview);
          } else await tx`UPDATE auth.users SET is_admin=admin_claim WHERE source=${source} AND is_admin IS DISTINCT FROM admin_claim`;
          for (const [action, ids] of [
            ["accounts.admin.granted", preview.granted],
            ["accounts.admin.revoked", preview.revoked],
          ] as const)
            for (const id of ids)
              await audit.record(
                { action, outcome: "allowed", actor: { uid: `source:${source}` }, target: { type: "user", id }, metadata: { source } },
                tx,
              );
        }
        await audit.record(
          {
            action: "accounts.source.may_set_admin",
            outcome: "allowed",
            actor: auditActor,
            target: { type: "account_source", id: source },
            metadata: { source, enabled },
          },
          tx,
        );
        return { ok: true, data: undefined };
      },
    );
  } catch (error) {
    return refusal(error);
  }
};

/** A refusal of an ownership change as its mutation result; any other failure is thrown. */
const refusal = async (error: unknown): Promise<MutationResult<never>> => {
  if (error instanceof HTTPException && error.status === 409) {
    const body = await error.getResponse().json();
    return { ok: false, status: 409, code: body.code, error: body.message };
  }
  if (error instanceof ConfirmedBrowserSignInError) return { ok: false, status: 403, code: error.code, error: error.message };
  if (error instanceof HTTPException && [403, 404].includes(error.status))
    return {
      ok: false,
      status: error.status === 404 ? 404 : 403,
      code: error.status === 404 ? "NOT_FOUND" : "FORBIDDEN",
      error: error.message,
    };
  throw error;
};

/** How long an administrator's switch ticket lasts: the takeover they just confirmed. */
const SWITCH_TICKET_SECONDS = 15 * 60;

/** A source an application can take over: not Core's own, and still Core's. */
const switchableSource = async (tx: SQL, source: string) => {
  const [row] = await tx<{ app_owned: boolean }[]>`SELECT app_owned FROM auth.sources WHERE id=${source}`;
  if (!row || source === "core") throw new HTTPException(404, { message: "Account source not found" });
  return row;
};

/**
 * Core's confirmation of a takeover of the whole source: a one-time ticket for exactly the preview with
 * `fingerprint`, which the source's application passes to `accountSource.takeOverSource`. Needs the same direct,
 * recent administrator browser sign-in as every ownership change. Core stores the token's SHA-256 only; the token is
 * in this answer alone. A newer ticket of the source replaces the older one.
 */
export const issueSourceSwitchTicket = async (
  authority: RequestAuthority,
  source: string,
  fingerprint: string,
): Promise<MutationResult<{ ticket: string; expiresAt: string }>> => {
  if (!/^[0-9a-f]{64}$/.test(fingerprint))
    return { ok: false, status: 400, code: "INVALID_FINGERPRINT", error: "The preview's fingerprint is missing or malformed." };
  try {
    return await sql.begin(async (tx) => {
      await lockAdminsShared(tx);
      await requireSourceAdminBrowser(tx, authority);
      const actor = authority.actor;
      if (actor.kind !== "user") throw new HTTPException(403, { message: "Administrator access required" });
      if ((await switchableSource(tx, source)).app_owned)
        return { ok: false, status: 409, code: "ALREADY_SWITCHED", error: "The application already manages these accounts." };
      const ticket = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
      const [issued] = await tx<{ expires_at: string }[]>`INSERT INTO auth.source_switch_tickets
          (id, source, issued_by, auth_epoch, fingerprint, expires_at)
        SELECT ${switchTicketId(ticket)}, ${source}, u.id, u.auth_epoch, ${fingerprint},
          now() + ${SWITCH_TICKET_SECONDS} * interval '1 second'
        FROM auth.users u WHERE u.id=${actor.user.id}::uuid
        ON CONFLICT (source) DO UPDATE SET id=EXCLUDED.id, issued_by=EXCLUDED.issued_by, auth_epoch=EXCLUDED.auth_epoch,
          fingerprint=EXCLUDED.fingerprint, expires_at=EXCLUDED.expires_at, created_at=now()
        RETURNING to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at`;
      // requireAdmin read the account in this transaction; without it there is no administrator to issue for.
      if (!issued) throw new HTTPException(403, { message: "Administrator access required" });
      await audit.record(
        {
          action: "accounts.source.switch_ticket_issued",
          outcome: "allowed",
          actor: { userId: actor.user.id },
          target: { type: "account_source", id: source },
          metadata: { source, fingerprint },
        },
        tx,
      );
      return { ok: true as const, data: { ticket, expiresAt: issued.expires_at } };
    });
  } catch (error) {
    return refusal(error);
  }
};

/**
 * Hands a source back to Core after a takeover, until its application takes it over again with a new ticket. Core's
 * own directory sync writes the source's accounts again; open switch tickets end. `returned` is false when Core
 * already owned the source. `SOURCE_BUSY` when another write of the source held its lock too long.
 */
export const returnSourceToCore = async (authority: RequestAuthority, source: string): Promise<MutationResult<{ returned: boolean }>> => {
  try {
    return await sql.begin(async (tx) => {
      await lockAdminsShared(tx);
      await requireSourceAdminBrowser(tx, authority);
      const actor = authority.actor;
      if (actor.kind !== "user") throw new HTTPException(403, { message: "Administrator access required" });
      await switchableSource(tx, source);
      if (!(await switchSourceOwnerIn(tx, source))) return { ok: true as const, data: { returned: false } };
      await tx`DELETE FROM auth.source_switch_tickets WHERE source=${source}`;
      await audit.record(
        {
          action: "accounts.source.returned",
          outcome: "allowed",
          actor: { userId: actor.user.id },
          target: { type: "account_source", id: source },
          metadata: { source },
        },
        tx,
      );
      return { ok: true as const, data: { returned: true } };
    });
  } catch (error) {
    if (error instanceof SourceBusy) return { ok: false, status: 409, code: "SOURCE_BUSY", error: error.message };
    return refusal(error);
  }
};

/** K1 can render held reports directly from the claim/field discrepancy, without another status store. */
export const listAdminSources = (authority: RequestAuthority) =>
  sql.begin(async (tx) => {
    await lockAdminsShared(tx);
    await requireAdmin(tx, authority);
    const sources = await tx<
      { id: string; maySetAdmin: boolean }[]
    >`SELECT id,may_set_admin AS "maySetAdmin" FROM auth.sources ORDER BY id`;
    const protectedReports = await tx<{ id: string; source: string; uid: string; displayName: string | null; observedAt: string }[]>`
    SELECT u.id,u.source,u.uid,u.display_name AS "displayName",
      to_char(u.admin_observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "observedAt"
    FROM auth.users u JOIN auth.sources s ON s.id=u.source
    WHERE s.may_set_admin AND u.is_admin AND NOT u.admin_claim ORDER BY u.source,u.id`;
    const usable = await listUsableAdmins(tx);
    const warning = !usable.length && (await tx`SELECT 1 FROM audit.events WHERE action='accounts.admin.none_left' LIMIT 1`).length > 0;
    return {
      sources,
      protectedReports,
      noneLeft: warning,
      hasPermanentUsableAdmin: usable.some((row) => row.account_expires === null),
      upgradePending: !!(await adminRolloutError(tx)),
    };
  });
