import { sql } from "@k2b/cloud";
import { lockAdmins } from "@k2b/cloud/services/accounts/admin-guard";
import { addColumns, withTableLock } from "@k2b/cloud/services/migration-ddl";
import { readStates } from "@k2b/cloud/services/settings/store";
import { resolveWebAuthnRp } from "@k2b/cloud/services/webauthn-rp";

/** Old registration processes omit rp_id. Revisit only those rows on every Core start. */
export const migratePasskeyRpIds = async (db: typeof sql = sql): Promise<void> => {
  await addColumns(db, "auth.webauthn_credentials", { rp_id: "TEXT" });
  // Keep the upgrade's legacy RP even when there are no credentials yet. A host
  // change between Core starts cannot relabel a key written by an older process.
  await addColumns(db, "auth.installation", { legacy_passkey_rp_id: "TEXT" });
  const [pending] = await db`SELECT 1 FROM auth.installation WHERE legacy_passkey_rp_id IS NULL
    OR EXISTS (SELECT 1 FROM auth.webauthn_credentials WHERE rp_id IS NULL) LIMIT 1`;
  if (!pending) return;
  await withTableLock(db, "auth.webauthn_credentials", async (tx) => {
    await lockAdmins(tx);
    const state = (await readStates(["app.url"], tx)).get("app.url");
    let rp = "";
    try {
      if (state?.stored !== "unreadable" && typeof state?.value === "string")
        rp = resolveWebAuthnRp({ appUrl: state.value, appName: "" }).rpID;
    } catch {
      // An unknown initial host must never make a later host look like the legacy RP.
    }
    const [installation] = await tx<{ legacy_passkey_rp_id: string }[]>`UPDATE auth.installation
      SET legacy_passkey_rp_id=COALESCE(legacy_passkey_rp_id,${rp}) WHERE singleton=true RETURNING legacy_passkey_rp_id`;
    if (!rp) return;
    await tx`LOCK TABLE auth.webauthn_credentials IN SHARE ROW EXCLUSIVE MODE`;
    const sameHost = installation?.legacy_passkey_rp_id === rp;
    if (!sameHost) {
      const [column] = await tx`SELECT pg_get_expr(d.adbin,d.adrelid) AS default_value FROM pg_attribute a
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid='auth.webauthn_credentials'::regclass AND a.attname='rp_id' AND NOT a.attisdropped`;
      if (column?.default_value !== "''::text") await tx`ALTER TABLE auth.webauthn_credentials ALTER COLUMN rp_id SET DEFAULT ''`;
    }
    await tx`UPDATE auth.webauthn_credentials SET rp_id=${sameHost ? rp : ""} WHERE rp_id IS NULL`;
  });
};
