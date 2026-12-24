import { sql } from "@k2b/cloud";
import { type AccessSubject, getEffectivePermissions } from "@k2b/cloud/server";

export function loadSpaceGrants(accessSubject: AccessSubject, open: readonly string[], db: typeof sql) {
  // Public readers may open the Space, but only members may see who has access.
  return getEffectivePermissions(
    {
      resources: open.flatMap((id) =>
        [false, true].map((member) => ({
          subject: accessSubject,
          accessIds: sql`SELECT sa.access_id FROM spaces.space_access sa JOIN auth.access a ON a.id = sa.access_id
          WHERE sa.space_id = ${id}::uuid AND (${!member} OR a.user_id IS NOT NULL OR a.group_id IS NOT NULL
            OR a.service_account_id IS NOT NULL OR a.authenticated_only)`,
        })),
      ),
    },
    db,
  );
}
