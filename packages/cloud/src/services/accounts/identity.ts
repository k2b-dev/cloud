import type { SQLQuery } from "bun";
import type { UserProfile, UserProvider } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { EMERGENCY_ADMIN_UID } from "../providers/local/constants";

export type EmergencyIdentityRow = { uid: string; provider: UserProvider; emergency_admin: boolean };

/** Installation authority is stored on the person; guest profiles suspend the role. */
export const adminSql = (alias: string): SQLQuery => sql`(${sql(`${alias}.is_admin`)} AND ${sql(`${alias}.profile`)}='user')`;

/** Reserved-name restrictions and the email exemption also apply to unmarked legacy accounts. */
export const hasReservedEmergencyUid = (row: Pick<EmergencyIdentityRow, "uid" | "provider">): boolean =>
  row.provider === "local" && row.uid === EMERGENCY_ADMIN_UID;

/** Reviewer exclusion requires the stored marker as well as the reserved local identity. */
export const isEmergencyIdentity = (row: EmergencyIdentityRow): boolean => row.emergency_admin === true && hasReservedEmergencyUid(row);

/** SQL counterpart of hasReservedEmergencyUid for a user-table alias. */
export const reservedEmergencyIdentitySql = (alias: string): SQLQuery =>
  sql`(${sql(`${alias}.provider`)}='local' AND ${sql(`${alias}.uid`)}=${EMERGENCY_ADMIN_UID})`;

/** SQL counterpart of isEmergencyIdentity for a user-table alias. */
export const emergencyIdentitySql = (alias: string): SQLQuery =>
  sql`(${sql(`${alias}.emergency_admin`)} AND ${reservedEmergencyIdentitySql(alias)})`;

/**
 * Update ordinary identity fields atomically; only an actual change ends the emergency marker.
 * Give `uid` only when it changes: Postgres locks the whole account for an update that names the username, whatever its value,
 * and everybody who writes in a chat as this person waits.
 */
export const ordinaryAccountIdentity = (identity: { source: "core" | "freeipa"; profile: UserProfile; uid?: string }): SQLQuery =>
  sql`emergency_admin = (users.emergency_admin AND users.source=${identity.source} AND users.profile=${identity.profile}
      AND ${identity.uid === undefined ? sql`true` : sql`users.uid=${identity.uid}`}),
    source=${identity.source}, profile=${identity.profile}${identity.uid === undefined ? sql`` : sql`, uid=${identity.uid}`}`;
