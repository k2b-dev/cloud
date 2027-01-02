import { logger } from "../logging";
import { hasDatabaseErrorCode } from "../storage-buckets/rows";

/** What the database role of an application needs to read mandates. The update notes name the same. */
const MANDATE_GRANT =
  "GRANT SELECT (id, subject_service_account_id, owner_app_id, workload_type, workload_id, state, revision, confirmed_at, expires_at) ON auth.mandates TO application_role;";
/** One line in the log of a process, however many calls it refuses. */
let reported = false;
/**
 * The mandates that `read` finds. An application with a database role of its own may not read any until somebody grants it,
 * and then none of them counts. Every other error stays one. Nothing is remembered, so a grant counts at once.
 */
export const readMandates = async <T>(read: () => Promise<T[]>): Promise<T[]> => {
  try {
    return await read();
  } catch (error) {
    if (!hasDatabaseErrorCode(error, ["42501"])) throw error;
    if (!reported)
      logger("identity").warn(
        `This application may not read mandates, so it refuses every call that depends on one, and every agent counts as stopped. Its database role needs this right: ${MANDATE_GRANT} See https://cloud.k2b.dev/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles`,
      );
    reported = true;
    return [];
  }
};
