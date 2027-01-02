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
import { agentWords } from "./agent-messages";
import { agentSql } from "./agent-rows";
import { AGENT_LAST_MANAGER_CONSTRAINT, AGENT_RECIPIENT_CONSTRAINT, type Agent } from "./contracts";

/** Who asks for a change. `locale` is the language of a refusal. */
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

/** The same for an agent of somebody else and for one that does not exist. */
export const noAgent = (locale: string | undefined): ServiceError => ({ ...err.notFound("Agent"), message: agentWords(locale).notFound });
const onlyInPerson = (locale: string | undefined): ServiceError => ({
  code: "ONLY_IN_PERSON",
  status: 403,
  message: agentWords(locale).onlyInPerson,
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
  if (constraint === AGENT_RECIPIENT_CONSTRAINT) return err.badInput(agentWords(locale).recipientRefused);
  return null;
};

export type AgentChange<T> = (tx: TransactionSQL) => Promise<Result<T>>;

/** One change of an agent in one transaction. It happens as a whole or not at all, and nobody sees an error of the database. */
export const changeAgent = async <T>(run: AgentChange<T>, locale?: string): Promise<Result<T>> => {
  requireCoreForPerson();
  try {
    return await busyOnLockConflict(() => sql.begin(run));
  } catch (error) {
    const reason = refusalOf(error, locale);
    if (reason) return fail(reason);
    throw error;
  }
};

const readAgent = async (tx: SQL, { locale }: AgentCaller, shortId: string, lock: SQLQuery): Promise<Agent> => {
  const [agent] = await tx<Agent[]>`SELECT ${agentSql()} FROM ai.agents agent WHERE agent.short_id = ${shortId} ${lock}`;
  return agent ? { ...agent } : refuse(noAgent(locale));
};

const requireManager = async (tx: SQL, { authority, locale }: AgentCaller, agent: Agent): Promise<void> => {
  const { level, reason } = await agentAccess(authority, agent.id, { db: tx });
  if (level === "none") refuse(noAgent(locale));
  if (level !== "manage") refuse(reason === "only_in_person" ? onlyInPerson(locale) : err.forbidden(agentWords(locale).onlyManagers));
};

/** Ends the change unless the caller manages the agent now. It locks nothing, so `lockManagedAgent()` has to ask again. */
export const findManagedAgent = async (tx: SQL, caller: AgentCaller, shortId: string): Promise<Agent> => {
  const agent = await readAgent(tx, caller, shortId, tx``);
  await requireManager(tx, caller, agent);
  return agent;
};

/**
 * Locks the agent and then what the change rests on, and ends the change unless the caller manages the agent. A message
 * goes on meanwhile. `touched` names whose entry the change is about.
 *
 * Who manages the agent is asked before the first lock and again behind the last one. Without the first question somebody
 * without access would wait for another change, or read that one is running, and so learn that the agent exists.
 *
 * The agent comes first: a change that waits for it must not hold the groups of Cloud, which the end of the agent changes.
 * And a change that holds it never waits in the queue for the groups: the removal of a person can hold those and need the
 * agent.
 */
export const lockManagedAgent = async (
  tx: SQL,
  caller: AgentCaller,
  shortId: string,
  touched: { principal?: Principal; accessId?: SQLQuery; deletesAccount?: boolean } = {},
): Promise<Agent> => {
  await findManagedAgent(tx, caller, shortId);
  const agent = await readAgent(tx, caller, shortId, tx`FOR NO KEY UPDATE`);
  if (!(await lockAccessMutationAuthority({ subject: caller.authority.accessSubject, holdsRows: true, ...touched }, tx)))
    return refuse(noAgent(caller.locale));
  await requireManager(tx, caller, agent);
  return agent;
};
