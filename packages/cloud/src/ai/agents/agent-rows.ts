import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { withTransaction } from "../../_internal/sql-transaction";
import { sql } from "../../runtime/clients";
import { isUniqueViolation, violatedConstraint } from "../../services/postgres";
import { isObjectEndedError } from "../../services/resource-end";
import { createAiShortId } from "../short-id";
import { AGENT_ENDED_CONSTRAINT } from "./contracts";

const MAX_NAME_LENGTH = 120;
const SHORT_ID_ATTEMPTS = 5;
/** Each of them keeps an id of an agent from being given twice. The last two also know the personal agents that are gone. */
const SHORT_ID_CONSTRAINTS = ["ai_agents_short_id_key", "uniq_service_accounts_managed", "uniq_service_accounts_agent"];

/** The columns of an `Agent`, for a query that calls `ai.agents` `agent`. */
export const agentSql =
  () => sql`agent.id, agent.short_id AS "shortId", agent.owner_user_id AS "ownerUserId", agent.private_chats AS "privateChats",
  agent.is_default AS "isDefault", agent.account_id AS "accountId", agent.name, agent.avatar, agent.summary, agent.instructions, agent.model,
  agent.revision, agent.created_at AS "createdAt", agent.updated_at AS "updatedAt"`;

/** The name as it is stored, for an agent and its account alike. */
export const agentName = (input: string): Result<string> => {
  const name = input.trim();
  if (!name) return fail(err.badInput("The name of the agent is required"));
  if (name.length > MAX_NAME_LENGTH) return fail(err.badInput(`The name of the agent must be ${MAX_NAME_LENGTH} characters or fewer`));
  return ok(name);
};

/** The id belongs to an agent, or belonged to one that was deleted. */
const isGivenBefore = (error: unknown): boolean =>
  SHORT_ID_CONSTRAINTS.some((constraint) => isUniqueViolation(error, constraint)) ||
  violatedConstraint(error) === AGENT_ENDED_CONSTRAINT ||
  isObjectEndedError(error);

/** Runs `insert` again with other ids when one was given before. Nothing else of `tx` is lost. */
export const withNewShortIds = async <T>(
  tx: SQL,
  insert: (db: SQL, createShortId: () => string) => Promise<T>,
  createShortId: () => string = createAiShortId,
): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await withTransaction(tx, (db) => insert(db, createShortId));
    } catch (error) {
      if (attempt >= SHORT_ID_ATTEMPTS || !isGivenBefore(error)) throw error;
    }
  }
};
