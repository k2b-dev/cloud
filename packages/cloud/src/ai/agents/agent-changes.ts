import { err, fail, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL, SQLQuery, TransactionSQL } from "bun";
import { accessMessages } from "../../access/messages";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { lockAccessMutationAuthority, type Principal } from "../../server/services/access";
import { violatedConstraint } from "../../services/postgres";
import { busyOnLockConflict } from "../../services/resource-end";
import { requireCoreForPerson } from "../../services/service-accounts";
import { agentAccess } from "./agent-access";
import { agentSql } from "./agent-rows";
import { AGENT_LAST_MANAGER_CONSTRAINT, AGENT_RECIPIENT_CONSTRAINT, type Agent } from "./contracts";

/** Who asks for a change. `locale` is the language of an answer that names a level. */
export type AgentCaller = { authority: RequestAuthority; locale?: string };

/** Ends the transaction, so that nothing of it stays, and becomes the answer. */
class Refused extends Error {
  constructor(readonly reason: ServiceError) {
    super(reason.message);
  }
}

export const refuse = (reason: ServiceError): never => {
  throw new Refused(reason);
};

/** The value of a step, or the end of the whole change. */
export const orRefuse = <T>(result: Result<T>): T => (result.ok ? result.data : refuse(result.error));

const onlyInPerson = (): ServiceError => ({
  code: "ONLY_IN_PERSON",
  status: 403,
  message:
    "Only a person can manage an agent, and a program or an agent cannot do it for them. Do this in the browser or in the mobile app.",
});

/** The refusals of the database at the commit as an answer. A change checks nothing of this itself, so there is one rule. */
const refusalOf = (error: unknown, locale: string | undefined): ServiceError | null => {
  if (error instanceof Refused) return error.reason;
  const constraint = violatedConstraint(error);
  if (constraint === AGENT_LAST_MANAGER_CONSTRAINT) {
    const { t } = accessMessages.resolve(locale ? [locale] : []);
    return { code: "LAST_MANAGER", message: t.lastManager({ level: t.manage }), status: 409 };
  }
  // The functions refuse it before, with a sentence for the case. This is for the recipient that changed in between.
  if (constraint === AGENT_RECIPIENT_CONSTRAINT) return err.badInput("This recipient cannot get this level at the agent");
  return null;
};

/** One change of an agent in one transaction. It happens as a whole or not at all, and nobody sees an error of the database. */
export const changeAgent = async <T>(run: (tx: TransactionSQL) => Promise<Result<T>>, locale?: string): Promise<Result<T>> => {
  requireCoreForPerson();
  try {
    return await busyOnLockConflict(() => sql.begin(run));
  } catch (error) {
    const reason = refusalOf(error, locale);
    if (reason) return fail(reason);
    throw error;
  }
};

/**
 * Locks the agent and then what the change rests on, and ends the change unless the caller manages the agent. A message
 * goes on meanwhile. `touched` names whose entry the change is about.
 *
 * The agent comes first: a change that waits for it must not hold the groups of Cloud, which the end of the agent changes.
 */
export const lockManagedAgent = async (
  tx: SQL,
  { authority }: AgentCaller,
  shortId: string,
  touched: { principal?: Principal; accessId?: SQLQuery } = {},
): Promise<Agent> => {
  const missing = err.notFound("Agent");
  const [agent] = await tx<Agent[]>`SELECT ${agentSql()} FROM ai.agents agent WHERE agent.short_id = ${shortId} FOR NO KEY UPDATE`;
  if (!agent) return refuse(missing);
  if (!(await lockAccessMutationAuthority({ subject: authority.accessSubject, ...touched }, tx))) return refuse(missing);
  const { level, reason } = await agentAccess(authority, agent.id, { db: tx });
  if (level === "none") return refuse(missing);
  if (level !== "manage")
    return refuse(reason === "only_in_person" ? onlyInPerson() : err.forbidden("Only someone who manages this agent can do this"));
  return { ...agent };
};
