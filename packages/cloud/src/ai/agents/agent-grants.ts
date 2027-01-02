import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL } from "bun";
import { usesOwnerRights } from "../../access/service-account-facts";
import { sql } from "../../runtime/clients";
import { createAccess, deleteAccess, type Principal, type ResourceAccess, renewAccess, updateAccess } from "../../server/services/access";
import { resolveDisplayNames } from "../../server/services/access-display";
import { accessRevision } from "../../server/services/access-revision";
import { type AiAccessEntry, linkAccess, linkedAccessId, listAccessEntries } from "../access-entries";
import { type AgentCaller, changeAgent, findManagedAgent, lockManagedAgent, noAgent, orRefuse, refuse } from "./agent-changes";
import { agentWords } from "./agent-messages";
import type { Agent, AgentAccessLevel } from "./contracts";
import { AGENT_KINDS, agentKindOf } from "./kinds";

/** Who can use or manage a shared agent. `read` is "Use" and `admin` is "Manage". */
export type AgentGrant = AiAccessEntry<AgentAccessLevel>;
/** `accessRevision()` of all entries after the change, for the next one that the same person makes. */
type Changed = { revision: string };

type GrantChange = {
  shortId: string;
  /** `accessRevision()` of the entries that the person saw. Without it the change does not look at what others did. */
  expectedRevision?: string;
};

const entriesOf = (agentId: string, db: SQL) => listAccessEntries<AgentAccessLevel>("agent", agentId, db);
const revisionOf = async (agentId: string, db: SQL) => accessRevision(await entriesOf(agentId, db));
/** For an account of a person with rights of its own: its entry rests on the one through which this person manages the agent. */
const resourceAccessOf = (agentId: string): ResourceAccess => ({
  own: sql`SELECT access_id FROM ai.agent_access WHERE agent_id = ${agentId}::uuid`,
  inherited: null,
});

/** Why this recipient cannot have this level, as a sentence. The database refuses the same whoever writes. */
const refusalFor = async (
  agent: Agent,
  { principal, level, locale }: { principal: Principal; level: AgentAccessLevel; locale: string | undefined },
  db: SQL,
): Promise<ServiceError | null> => {
  const t = agentWords(locale);
  if (principal.type === "user" || principal.type === "group") return null;
  if (principal.type === "public") return err.badInput(t.publicRefused);
  if (principal.type === "authenticated") return level === "read" ? null : err.badInput(t.signedInOnlyUse);
  if (AGENT_KINDS[agentKindOf(agent)].privateChats) return err.badInput(t.onlyPeopleUse);
  if (level !== "read") return err.badInput(t.accountOnlyUses);
  const [account] = await db<{ access: "own" | "owner" }[]>`
    SELECT account_access AS access FROM auth.service_accounts WHERE id = ${principal.serviceAccountId}::uuid`;
  return account && usesOwnerRights({ access: account.access }) ? err.badInput(t.actsAsPerson) : null;
};

/**
 * An agent of a person has no entries, so it answers everybody like one that does not exist, its owner and their programs
 * too. The kind of an agent never changes, so this locks nothing.
 */
const requireShareable = async (tx: SQL, { locale }: AgentCaller, shortId: string): Promise<void> => {
  const [agent] = await tx<Pick<Agent, "ownerUserId" | "privateChats">[]>`
    SELECT owner_user_id AS "ownerUserId", private_chats AS "privateChats" FROM ai.agents WHERE short_id = ${shortId}`;
  if (!agent || !AGENT_KINDS[agentKindOf(agent)].shareable) refuse(noAgent(locale));
};

/** The agent for a change of its entries, locked. What the person saw is still there. */
const lockForChange = async (
  tx: SQL,
  caller: AgentCaller,
  { shortId, expectedRevision }: GrantChange,
  touched: Parameters<typeof lockManagedAgent>[3],
): Promise<Agent> => {
  await requireShareable(tx, caller, shortId);
  const agent = await lockManagedAgent(tx, caller, shortId, touched);
  if (expectedRevision !== undefined && (await revisionOf(agent.id, tx)) !== expectedRevision)
    refuse(err.conflict(agentWords(caller.locale).changedMeanwhile));
  return agent;
};

const noEntry = ({ locale }: AgentCaller): ServiceError => ({
  ...err.notFound("Access entry"),
  message: agentWords(locale).entryNotFound,
});

const accessIdOf = ({ shortId, id }: { shortId: string; id: string }) => sql`(SELECT entry.access_id FROM ai.agent_access entry
  JOIN ai.agents agent ON agent.id = entry.agent_id WHERE agent.short_id = ${shortId} AND entry.short_id = ${id})`;

/** Writes an entry without asking who may do it. The caller has locked the agent. */
export const addAgentGrant = async (
  tx: SQL,
  agentId: string,
  input: { principal: Principal; permission: AgentAccessLevel },
): Promise<string> => {
  const { id } = orRefuse(await createAccess({ ...input, resourceAccess: resourceAccessOf(agentId) }, tx));
  return linkAccess("agent", agentId, id, tx);
};

/**
 * Everyone with access, for somebody who manages the agent. It locks nothing: a dialog that opens does not wait for somebody
 * who changes the access, and `revision` tells the next change whether anything is different since.
 */
export const listAgentGrants = async (
  params: { shortId: string },
  caller: AgentCaller,
): Promise<Result<{ access: AgentGrant[] } & Changed>> => {
  const entries = await changeAgent(async (tx) => {
    await requireShareable(tx, caller, params.shortId);
    return ok(await entriesOf((await findManagedAgent(tx, caller, params.shortId)).id, tx));
  }, caller.locale);
  if (!entries.ok) return entries;
  const access = await resolveDisplayNames(entries.data, { canManageTarget: true, locale: caller.locale });
  return ok({ access, revision: accessRevision(entries.data) });
};

/** Gives somebody "Use" or "Manage". Whoever has access already keeps their entry, unless it does not count any more. */
export const grantAgentAccess = async (
  params: GrantChange & { principal: Principal; permission: AgentAccessLevel },
  caller: AgentCaller,
): Promise<Result<{ access: AgentGrant } & Changed>> => {
  const { principal, permission } = params;
  const granted = await changeAgent(async (tx) => {
    const agent = await lockForChange(tx, caller, params, { principal });
    const refusal = await refusalFor(agent, { principal, level: permission, locale: caller.locale }, tx);
    if (refusal) return refuse(refusal);
    const recipient = JSON.stringify(principal);
    const existing = (await entriesOf(agent.id, tx)).find((entry) => JSON.stringify(entry.principal) === recipient);
    let id = existing?.id;
    if (existing) {
      if (!existing.atRest) return refuse(err.conflict(agentWords(caller.locale).alreadyHasAccess));
      const accessId = await linkedAccessId("agent", agent.id, existing.id, tx);
      if (accessId) orRefuse(await renewAccess({ id: accessId, permission, resourceAccess: resourceAccessOf(agent.id) }, tx));
    } else id = await addAgentGrant(tx, agent.id, { principal, permission });
    const entries = await entriesOf(agent.id, tx);
    const entry = entries.find((item) => item.id === id);
    return entry ? ok({ access: entry, revision: accessRevision(entries) }) : fail(err.internal("Failed to read the new entry"));
  }, caller.locale);
  if (!granted.ok) return granted;
  const { access, revision } = granted.data;
  const [entry = access] = await resolveDisplayNames([access], { canManageTarget: true, locale: caller.locale });
  return ok({ access: entry, revision });
};

/** Changes the level of an entry. `id` is the one from the list. */
export const updateAgentAccess = (
  params: GrantChange & { id: string; permission: AgentAccessLevel },
  caller: AgentCaller,
): Promise<Result<Changed>> =>
  changeAgent(async (tx) => {
    const agent = await lockForChange(tx, caller, params, { accessId: accessIdOf(params) });
    const entry = (await entriesOf(agent.id, tx)).find((item) => item.id === params.id);
    const accessId = await linkedAccessId("agent", agent.id, params.id, tx);
    if (!entry || !accessId) return refuse(noEntry(caller));
    const refusal = await refusalFor(agent, { principal: entry.principal, level: params.permission, locale: caller.locale }, tx);
    if (refusal) return refuse(refusal);
    orRefuse(await updateAccess({ id: accessId, permission: params.permission }, tx));
    return ok({ revision: await revisionOf(agent.id, tx) });
  }, caller.locale);

/** Takes an entry away. `id` is the one from the list. */
export const revokeAgentAccess = (params: GrantChange & { id: string }, caller: AgentCaller): Promise<Result<Changed>> =>
  changeAgent(async (tx) => {
    const agent = await lockForChange(tx, caller, params, { accessId: accessIdOf(params) });
    const accessId = await linkedAccessId("agent", agent.id, params.id, tx);
    if (!accessId) return refuse(noEntry(caller));
    orRefuse(await deleteAccess({ id: accessId }, tx));
    return ok({ revision: await revisionOf(agent.id, tx) });
  }, caller.locale);
