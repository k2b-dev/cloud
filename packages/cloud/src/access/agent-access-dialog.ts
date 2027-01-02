import { i18n } from "@k2b/stdlib";
import { coreClient } from "../clients/core";
import type { Principal } from "../contracts/shared";
import type { AllowedLevel } from "./permission-levels";
import { openAccessDialog } from "./v2";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      use: "Use",
      useTeam: "Takes part in the chats of the agent.",
      usePrivate: "Gets a private chat with the agent.",
      manageDescription: "Also changes the agent and who has access to it, and can delete it.",
      loadFailed: "The access could not be loaded.",
      grantFailed: "The access could not be given.",
      updateFailed: "The access could not be changed.",
      revokeFailed: "The access could not be removed.",
    },
    de: {
      use: "Nutzen",
      useTeam: "Schreibt in den Chats des Agenten mit.",
      usePrivate: "Bekommt einen eigenen, privaten Chat mit dem Agenten.",
      manageDescription: "Ändert dazu den Agenten und wer Zugriff auf ihn hat, und kann ihn löschen.",
      loadFailed: "Der Zugriff konnte nicht geladen werden.",
      grantFailed: "Der Zugriff konnte nicht gegeben werden.",
      updateFailed: "Der Zugriff konnte nicht geändert werden.",
      revokeFailed: "Der Zugriff konnte nicht entfernt werden.",
    },
  },
});

/** The server says why in the language of the person. */
const reasonOf = async (response: Pick<Response, "json">, otherwise: string): Promise<Error> => {
  const body: unknown = await response.json().catch(() => null);
  const message = body && typeof body === "object" && "message" in body ? body.message : undefined;
  return new Error(typeof message === "string" && message ? message : otherwise);
};

/** A shared agent as the page that opens its dialog knows it. `id` is the public one, from a `core.agent` ref. */
export type AgentAccessTarget = { id: string; name: string; privateChats: boolean };

/**
 * Opens who can use and manage a shared agent, on a page built with `@k2b/ui/v2`. Resolves `true` when a change was stored,
 * also when a later one of the same save failed. It throws the reason when the entries cannot be loaded.
 *
 * Core decides every change. The dialog only leaves out what Core always refuses: "Manage" for everybody signed in and for a
 * service account, and a service account at an agent with which each person has a chat of their own.
 */
export const openAgentAccess = async (agent: AgentAccessTarget, { locale, signal }: { locale: string; signal?: AbortSignal }) => {
  const { t } = messages.resolve([locale]);
  const api = coreClient.ai.agents[":agentId"].access;
  const param = { agentId: agent.id };
  const loaded = await api.$get({ param }, { init: { signal } });
  if (!loaded.ok) throw await reasonOf(loaded, t.loadFailed);
  const stored = await loaded.json();
  if (signal?.aborted) return false;
  let expectedRevision = stored.revision;
  let wrote = false;
  const changed = ({ revision }: { revision: string }) => {
    expectedRevision = revision;
    wrote = true;
  };
  const use: AllowedLevel = {
    level: "read",
    label: t.use,
    icon: "ti-message",
    description: agent.privateChats ? t.usePrivate : t.useTeam,
  };
  const manage: AllowedLevel = { level: "admin", description: t.manageDescription };
  const levelsOf = ({ type }: Principal) => (type === "user" || type === "group" ? [use, manage] : [use]);
  const levelOf = (permission: "read" | "write" | "admin"): "read" | "admin" => (permission === "admin" ? "admin" : "read");

  await openAccessDialog({
    resourceName: agent.name,
    initialEntries: stored.access,
    allowedLevels: levelsOf,
    allowPublic: false,
    // The target also lets a manager add the account of a Code by its handle.
    ...(agent.privateChats ? { allowAgents: false } : { target: { type: "core.agent", id: agent.id } }),
    signal,
    grantAccess: async (principal, permission) => {
      const answer = await api.$post({ param, json: { principal, permission: levelOf(permission), expectedRevision } });
      if (!answer.ok) throw await reasonOf(answer, t.grantFailed);
      const granted = await answer.json();
      changed(granted);
      return granted.access;
    },
    updateAccess: async (accessId, permission) => {
      const json = { permission: levelOf(permission), expectedRevision };
      const answer = await api[":accessId"].$patch({ param: { ...param, accessId }, json });
      if (!answer.ok) throw await reasonOf(answer, t.updateFailed);
      changed(await answer.json());
    },
    revokeAccess: async (accessId) => {
      const answer = await api[":accessId"].$delete({ param: { ...param, accessId }, query: { expectedRevision } });
      if (!answer.ok) throw await reasonOf(answer, t.revokeFailed);
      changed(await answer.json());
    },
  });
  return wrote;
};
