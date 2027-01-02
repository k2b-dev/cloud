import type { SQL } from "bun";
import { sql } from "../../runtime/clients";
import { audit } from "../../services/audit";
import { readMandates } from "../../services/identity/invocation-actor";
import { violatedConstraint } from "../../services/postgres";
import { requireCoreForPerson } from "../../services/service-accounts";
import { AGENT_MANDATE_WORKLOAD_TYPE, AGENT_RESOURCE_TYPE, AGENT_STAYS_STOPPED_CONSTRAINT } from "./contracts";

/**
 * The stopped mandates of the agents of this person. It starts at the accounts of the person, because the role of the
 * Assistant may not read which account an agent has. While somebody has disabled the account itself, opening changes nothing,
 * so such an agent does not count.
 */
const stoppedSql = (userId: string) => sql`SELECT mandate.id FROM auth.service_accounts account
  JOIN auth.mandates mandate ON mandate.subject_service_account_id = account.id
  WHERE account.owned_by_user_id = ${userId}::uuid AND account.managed_for_type = ${AGENT_RESOURCE_TYPE} AND account.status = 'active'
    AND mandate.owner_app_id = 'core' AND mandate.workload_type = ${AGENT_MANDATE_WORKLOAD_TYPE} AND mandate.state = 'paused'`;

/**
 * Whether the person has a default agent and none of their agents is stopped, with two reads by index. Every process may ask,
 * also one that may change nothing about it. Without the right to read mandates the agents count as stopped, so Core is asked.
 */
export const agentsAreReady = async (userId: string, db: SQL = sql): Promise<boolean> => {
  const [agent] = await db`SELECT 1 FROM ai.agents WHERE owner_user_id = ${userId}::uuid AND is_default`;
  if (!agent) return false;
  const [mandates] = await readMandates(() => db<{ stopped: boolean }[]>`SELECT EXISTS (${stoppedSql(userId)}) AS stopped`);
  return mandates?.stopped === false;
};

/**
 * The person opens their agents, so all of them go on after a lock or an expired account. Only the person themselves may
 * cause this: the caller checks that. Somebody who is locked at the same moment ends up with stopped agents, whichever of the
 * two comes first. What was bound to the old revision of a mandate does not come back.
 *
 * Whether the person may sign in at this moment, only the database decides, when it writes. If not, nothing goes on.
 */
export const resumeAgentMandates = async (userId: string): Promise<void> => {
  requireCoreForPerson();
  if ((await stoppedSql(userId)).length === 0) return;
  try {
    await sql.begin(async (tx) => {
      // The person, then the accounts, then the mandates, as everybody who stops them.
      await tx`SELECT 1 FROM auth.users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
      await tx`SELECT 1 FROM auth.service_accounts WHERE owned_by_user_id = ${userId}::uuid AND managed_for_type = ${AGENT_RESOURCE_TYPE}
        ORDER BY id FOR SHARE`;
      // The database refuses every other writer, see `./agent-mandates-migrate`.
      await tx`SELECT set_config('cloud.agent_mandates', 'written', true)`;
      const resumed = await tx<{ id: string; workload_id: string; subject_service_account_id: string }[]>`
        UPDATE auth.mandates SET state = 'active', revision = revision + 1, updated_at = now()
        WHERE state = 'paused' AND id IN (${stoppedSql(userId)})
        RETURNING id, workload_id, subject_service_account_id`;
      await tx`SELECT set_config('cloud.agent_mandates', '', true)`;
      await audit.recordMany(
        resumed.map((mandate) => ({
          action: "mandate.resume",
          outcome: "allowed",
          actor: { userId },
          target: { type: "mandate", id: mandate.id },
          reason: "The person opened their agents",
          metadata: {
            serviceAccountId: mandate.subject_service_account_id,
            ownerAppId: "core",
            workloadType: AGENT_MANDATE_WORKLOAD_TYPE,
            workloadId: mandate.workload_id,
          },
        })),
        tx,
      );
    });
  } catch (error) {
    if (violatedConstraint(error) !== AGENT_STAYS_STOPPED_CONSTRAINT) throw error;
  }
};
