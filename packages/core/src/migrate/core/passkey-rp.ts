import { sql } from "@k2b/cloud";
import { lockAdmins } from "@k2b/cloud/services/accounts/admin-guard";
import { addColumns, withTableLock } from "@k2b/cloud/services/migration-ddl";
import { readStates } from "@k2b/cloud/services/settings/store";
import { resolveWebAuthnRp } from "@k2b/cloud/services/webauthn-rp";

/** Old registration processes omit rp_id. Revisit only those rows on every Core start. */
export const migratePasskeyRpIds = async (db: typeof sql = sql): Promise<void> => {
  await addColumns(db, "auth.webauthn_credentials", { rp_id: "TEXT" });
  const [pending] = await db`SELECT 1 FROM auth.webauthn_credentials WHERE rp_id IS NULL LIMIT 1`;
  if (!pending) return;
  await withTableLock(db, "auth.webauthn_credentials", async (tx) => {
    await lockAdmins(tx);
    const state = (await readStates(["app.url"], tx)).get("app.url");
    if (state?.stored === "unreadable" || typeof state?.value !== "string") return;
    let rp: string;
    try {
      rp = resolveWebAuthnRp({ appUrl: state.value, appName: "" }).rpID;
    } catch {
      return;
    }
    await tx`LOCK TABLE auth.webauthn_credentials IN SHARE ROW EXCLUSIVE MODE`;
    await tx`UPDATE auth.webauthn_credentials SET rp_id=${rp} WHERE rp_id IS NULL`;
  });
};
