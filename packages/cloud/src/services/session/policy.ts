import type { SQLQuery } from "bun";
import { sql } from "../../runtime/clients";
import { reservedEmergencyIdentitySql } from "../accounts/identity";

/** Durable token provenance is required for every session-backed use of the reserved local account. */
export const reservedSessionMethodBlockedSql = (userAlias: string, familyAlias: string): SQLQuery =>
  sql`(${reservedEmergencyIdentitySql(userAlias)} AND
    (${sql(`${familyAlias}.sign_in_method`)} IS DISTINCT FROM 'admin_token'
      OR ${sql(`${familyAlias}.pwa_device_id`)} IS NOT NULL OR ${sql(`${familyAlias}.app_device_id`)} IS NOT NULL))`;
