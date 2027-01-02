import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL } from "bun";
import { wakeIdentityAccessChanged } from "../../events/app-access";
import { sql } from "../../runtime/clients";
import {
  type AccessSubject,
  createAccess,
  deleteAccess,
  type OwnAccountGrant,
  type Principal,
  renewAccess,
  updateAccess,
} from "../../server/services/access";
import { resolveDisplayNames } from "../../server/services/access-display";
import { accessRevision } from "../../server/services/access-revision";
import { type AiAccessEntry, linkAccess, linkedAccessId, listAccessEntries } from "../access-entries";
import { type AgentCaller, type AgentChange, changeAgent, lockManagedAgent, orRefuse, refuse } from "./agent-changes";
import type { Agent, AgentAccessLevel } from "./contracts";
import { AGENT_KINDS, agentKindOf } from "./kinds";

/** Who can use or manage a shared agent. `read` is "Use" and `admin` is "Manage". */
export type AgentGrant = AiAccessEntry<AgentAccessLevel>;

type GrantChange = {
  shortId: string;
  /** `accessRevision()` of the entries that the person saw. Without it the change does not look at what others did. */
  expectedRevision?: string;
};

const entriesOf = (agentId: string, db: SQL) => listAccessEntries<AgentAccessLevel>("agent", agentId, db);
/**
 * For an account of a person with rights of its own: its entry rests on the one through which this person manages the agent,
 * and nobody else than this person can add it.
 */
const ownAccountAt = (agentId: string, requestedBy: AccessSubject | null): OwnAccountGrant => ({
  resourceAccess: { own: sql`SELECT access_id FROM ai.agent_access WHERE agent_id = ${agentId}::uuid`, inherited: null },
  requestedBy,
});

/**
 * Why this recipient cannot have this level, as a sentence. The database refuses the same whoever writes. It says nothing
 * about the service account that somebody named: `createAccess()` does, and not everybody learns whose account it is.
 */
const refusalFor = (agent: Agent, principal: Principal, level: AgentAccessLevel): ServiceError | null => {
  if (principal.type === "user" || principal.type === "group") return null;
  if (principal.type === "public") return err.badInput("An agent cannot be public. Share it with all signed-in people instead");
  if (principal.type === "authenticated")
    return level === "read" ? null : err.badInput("All signed-in people can use an agent, but only people and groups can manage it");
  if (AGENT_KINDS[agentKindOf(agent)].privateChats)
    return err.badInput("Everyone has a chat of their own with this agent, so only people can use it, not a service account");
  return level === "read" ? null : err.badInput("A service account can use an agent, but only people and groups can manage it");
};

const checkRevision = async (agentId: string, expected: string | undefined, db: SQL) => {
  if (expected !== undefined && accessRevision(await entriesOf(agentId, db)) !== expected)
    refuse(err.conflict("Somebody else changed the access to this agent. Load it again and repeat your change"));
};

const accessIdOf = ({ shortId, id }: { shortId: string; id: string }) => sql`(SELECT entry.access_id FROM ai.agent_access entry
  JOIN ai.agents agent ON agent.id = entry.agent_id WHERE agent.short_id = ${shortId} AND entry.short_id = ${id})`;

/** Changes who may use the agent. Open windows hear it right after the commit, so whoever lost the agent sees nothing more. */
const changeAccess = async <T>(run: AgentChange<T>, caller: AgentCaller): Promise<Result<T>> => {
  const changed = await changeAgent(run, caller.locale);
  if (changed.ok) wakeIdentityAccessChanged();
  return changed;
};

/**
 * Writes an entry without asking who may do it. The caller has locked the agent. `requestedBy` is the access subject of the
 * request, or `null` if nobody adds an account of their own.
 */
export const addAgentGrant = async (
  tx: SQL,
  agentId: string,
  input: { principal: Principal; permission: AgentAccessLevel },
  requestedBy: AccessSubject | null,
): Promise<string> => {
  const { id } = orRefuse(await createAccess({ ...input, ...ownAccountAt(agentId, requestedBy) }, tx));
  return linkAccess("agent", agentId, id, tx);
};

/** Everyone with access, for somebody who manages the agent. */
export const listAgentGrants = async (params: { shortId: string }, caller: AgentCaller): Promise<Result<AgentGrant[]>> => {
  const entries = await changeAgent(async (tx) => {
    const agent = await lockManagedAgent(tx, caller, params.shortId);
    return ok(await entriesOf(agent.id, tx));
  }, caller.locale);
  return entries.ok ? ok(await resolveDisplayNames(entries.data, { canManageTarget: true, locale: caller.locale })) : entries;
};

/** Gives somebody "Use" or "Manage". Whoever has access already keeps their entry, unless it does not count any more. */
export const grantAgentAccess = async (
  params: GrantChange & { principal: Principal; permission: AgentAccessLevel },
  caller: AgentCaller,
): Promise<Result<AgentGrant>> => {
  const { principal, permission } = params;
  const requestedBy = caller.authority.accessSubject;
  const granted = await changeAccess(async (tx) => {
    const agent = await lockManagedAgent(tx, caller, params.shortId, { principal });
    if (!AGENT_KINDS[agentKindOf(agent)].shareable) return refuse(err.badInput("The agent of a person cannot be shared"));
    await checkRevision(agent.id, params.expectedRevision, tx);
    const refusal = refusalFor(agent, principal, permission);
    if (refusal) return refuse(refusal);
    const recipient = JSON.stringify(principal);
    const existing = (await entriesOf(agent.id, tx)).find((entry) => JSON.stringify(entry.principal) === recipient);
    let id = existing?.id;
    if (existing) {
      if (!existing.atRest) return refuse(err.conflict("This recipient already has access. Change the entry instead"));
      const accessId = await linkedAccessId("agent", agent.id, existing.id, tx);
      if (accessId) orRefuse(await renewAccess({ id: accessId, permission, ...ownAccountAt(agent.id, requestedBy) }, tx));
    } else id = await addAgentGrant(tx, agent.id, { principal, permission }, requestedBy);
    const entry = (await entriesOf(agent.id, tx)).find((item) => item.id === id);
    return entry ? ok(entry) : fail(err.internal("Failed to read the new entry"));
  }, caller);
  if (!granted.ok) return granted;
  const [entry] = await resolveDisplayNames([granted.data], { canManageTarget: true, locale: caller.locale });
  return entry ? ok(entry) : granted;
};

/** Changes the level of an entry. `id` is the one from the list. */
export const updateAgentAccess = (
  params: GrantChange & { id: string; permission: AgentAccessLevel },
  caller: AgentCaller,
): Promise<Result<void>> =>
  changeAccess<void>(async (tx) => {
    const agent = await lockManagedAgent(tx, caller, params.shortId, { accessId: accessIdOf(params) });
    await checkRevision(agent.id, params.expectedRevision, tx);
    const entry = (await entriesOf(agent.id, tx)).find((item) => item.id === params.id);
    const accessId = await linkedAccessId("agent", agent.id, params.id, tx);
    if (!entry || !accessId) return refuse(err.notFound("Access entry"));
    const refusal = refusalFor(agent, entry.principal, params.permission);
    if (refusal) return refuse(refusal);
    return ok(orRefuse(await updateAccess({ id: accessId, permission: params.permission }, tx)));
  }, caller);

/** Takes an entry away. `id` is the one from the list. */
export const revokeAgentAccess = (params: GrantChange & { id: string }, caller: AgentCaller): Promise<Result<void>> =>
  changeAccess<void>(async (tx) => {
    const agent = await lockManagedAgent(tx, caller, params.shortId, { accessId: accessIdOf(params) });
    await checkRevision(agent.id, params.expectedRevision, tx);
    const accessId = await linkedAccessId("agent", agent.id, params.id, tx);
    if (!accessId) return refuse(err.notFound("Access entry"));
    return ok(orRefuse(await deleteAccess({ id: accessId }, tx)));
  }, caller);
