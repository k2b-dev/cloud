import type { SQL } from "bun";
import { audit } from "../audit";
import { listUsableAdmins, lockAdmins, losesAdminInvariant } from "./admin-guard";

export type SourceAdminReport = { id: string; admin: boolean; observedAt: string };

/** Caller holds the administrator lock and has confirmed this ownership preview.
 * Stamp every claim so a delayed report cannot restore the previous mapping.
 */
export const applyConfirmedSourceAdmins = async (
  tx: SQL,
  source: string,
  confirmed: { granted: string[]; revoked: string[] },
): Promise<void> => {
  await tx`UPDATE auth.users u SET is_admin=d.admin,admin_claim=d.admin,
    admin_observed_at=GREATEST(u.admin_observed_at,clock_timestamp())
    FROM (SELECT id,(is_admin OR id=ANY(${tx.array(confirmed.granted, "uuid")}))
      AND NOT id=ANY(${tx.array(confirmed.revoked, "uuid")} ) AS admin
      FROM auth.users WHERE source=${source} FOR NO KEY UPDATE) d WHERE u.id=d.id`;
};

/** Caller owns a READ COMMITTED transaction. No directory calls belong inside it. */
export const applySourceAdmins = async (tx: SQL, source: string, reports: SourceAdminReport[]): Promise<{ protected: string[] }> => {
  if (source === "core") throw new Error("Core administrator authority is managed on the account");
  if (new Set(reports.map((row) => row.id)).size !== reports.length) throw new Error("Duplicate administrator report");
  await lockAdmins(tx);
  const [owner] = await tx`SELECT may_set_admin FROM auth.sources WHERE id=${source}`;
  if (!owner) throw new Error("Unknown account source");
  // Compare timestamps in Postgres: JavaScript Dates would discard the observation's microseconds.
  const changed = await tx<{ id: string; claim_changed: boolean }[]>`
      WITH reports AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(reports)}::text::jsonb) AS r(id uuid,admin boolean,"observedAt" timestamptz)
      ), previous AS (
        SELECT u.id,u.admin_claim,r.admin,r."observedAt" FROM auth.users u JOIN reports r ON r.id=u.id
        WHERE u.source=${source} AND u.admin_observed_at<r."observedAt" FOR NO KEY UPDATE OF u
      )
      UPDATE auth.users u SET admin_claim=p.admin,admin_observed_at=p."observedAt"
      FROM previous p WHERE u.id=p.id RETURNING u.id,p.admin_claim IS DISTINCT FROM u.admin_claim AS claim_changed`;
  if (!owner.may_set_admin) return { protected: [] };
  const before = await listUsableAdmins(tx);
  const granted = await tx<{ id: string }[]>`UPDATE auth.users SET is_admin=true
    WHERE source=${source} AND admin_claim AND NOT is_admin RETURNING id`;
  const withdrawals = await tx<{ id: string }[]>`SELECT id FROM auth.users WHERE source=${source} AND is_admin AND NOT admin_claim`;
  const withdrawing = new Set(withdrawals.map((row) => row.id));
  const after = (await listUsableAdmins(tx)).filter((row) => !withdrawing.has(row.id));
  const held = losesAdminInvariant(before, after);
  if (!held && withdrawals.length) await tx`UPDATE auth.users SET is_admin=false WHERE source=${source} AND is_admin AND NOT admin_claim`;
  for (const row of granted)
    await audit.record(
      {
        action: "accounts.admin.granted",
        outcome: "allowed",
        actor: { uid: `source:${source}` },
        target: { type: "user", id: row.id },
        metadata: { source },
      },
      tx,
    );
  const claimsChanged = new Set(changed.filter((row) => row.claim_changed).map((row) => row.id));
  for (const row of withdrawals) {
    if (held && !claimsChanged.has(row.id)) continue;
    await audit.record(
      {
        action: held ? "accounts.admin.kept_last" : "accounts.admin.revoked",
        outcome: "allowed",
        ...(held ? {} : { actor: { uid: `source:${source}` } }),
        target: { type: "user", id: row.id },
        metadata: { source },
      },
      tx,
    );
  }
  return { protected: held ? withdrawals.map((row) => row.id).sort() : [] };
};
