import type { CapabilityDefinitions } from "@k2b/cloud/contracts";
import { createAccess, deleteAccess, getEffectivePermission, updateAccess } from "@k2b/cloud/server";
import { ok } from "@k2b/stdlib";
import type { SQL } from "bun";

type ServiceAccounts = NonNullable<NonNullable<CapabilityDefinitions["types"]>[string]["serviceAccounts"]>;

/**
 * Who may do what with a bed. It stands in tables of the app, because locks and transactions decide it. Every app has its
 * own rows. `startExampleApp("full")` creates them; a test that serves the app itself calls this before.
 */
export const prepareBedAccess = (db: SQL, appId: string, bedIds: readonly string[]): Promise<void> =>
  db.begin(async (tx) => {
    // Two apps can start at the same time.
    await tx`SELECT pg_advisory_xact_lock(hashtext('greenhouse_beds'))`;
    await tx`CREATE TABLE IF NOT EXISTS greenhouse_beds (app_id text NOT NULL, id text NOT NULL, PRIMARY KEY (app_id, id))`;
    await tx`CREATE TABLE IF NOT EXISTS greenhouse_bed_access (
      app_id text NOT NULL, bed_id text NOT NULL, access_id uuid NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE,
      FOREIGN KEY (app_id, bed_id) REFERENCES greenhouse_beds(app_id, id) ON DELETE CASCADE)`;
    for (const id of bedIds) await tx`INSERT INTO greenhouse_beds (app_id, id) VALUES (${appId}, ${id}) ON CONFLICT DO NOTHING`;
  });

/** Its service accounts: an application writes exactly this and gets every route of Cloud for them. */
export const bedServiceAccounts = (appId: string): ServiceAccounts => {
  const accessOf = (tx: SQL, bedId: string) =>
    tx<{ accessId: string; serviceAccountId: string | null; level: "none" | "read" | "write" | "admin" }[]>`
      SELECT a.id AS "accessId", a.service_account_id AS "serviceAccountId", a.permission AS level
      FROM greenhouse_bed_access b JOIN auth.access a ON a.id = b.access_id WHERE b.app_id = ${appId} AND b.bed_id = ${bedId}`;
  const accountAccess = async (tx: SQL, bedId: string, serviceAccountId: string) =>
    (await accessOf(tx, bedId)).find((access) => access.serviceAccountId === serviceAccountId);

  return {
    levels: ["read", "write", "admin"],
    authorize: async (tx, { id }, { authority }) => {
      const [bed] = await tx<{ id: string }[]>`SELECT id FROM greenhouse_beds WHERE app_id = ${appId} AND id = ${id} FOR UPDATE`;
      if (!bed) return ok(null);
      const accessIds = (await accessOf(tx, id)).map(({ accessId }) => accessId);
      return ok({ id: bed.id, level: await getEffectivePermission({ accessIds, subject: authority.accessSubject }, tx) });
    },
    grants: {
      read: async (tx, { id }, serviceAccountIds) =>
        (await accessOf(tx, id)).flatMap(({ serviceAccountId, level }) =>
          serviceAccountId && serviceAccountIds.includes(serviceAccountId) && level !== "none" ? [{ serviceAccountId, level }] : [],
        ),
      write: async (tx, { id, ref }, { serviceAccountId, level }) => {
        const known = await accountAccess(tx, id, serviceAccountId);
        if (known) return updateAccess({ id: known.accessId, permission: level, object: ref }, tx);
        const created = await createAccess(
          { principal: { type: "service_account", serviceAccountId }, permission: level, object: ref },
          tx,
        );
        if (created.ok)
          await tx`INSERT INTO greenhouse_bed_access (app_id, bed_id, access_id) VALUES (${appId}, ${id}, ${created.data.id}::uuid)`;
        return created;
      },
      remove: async (tx, { id }, serviceAccountId) => {
        const known = await accountAccess(tx, id, serviceAccountId);
        return known ? deleteAccess({ id: known.accessId }, tx) : ok();
      },
    },
  };
};
