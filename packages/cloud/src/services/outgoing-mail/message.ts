import type { RequestActor } from "../../contracts/shared";

export const mailBackoffMs = (attempt: number): number => Math.min(60_000 * 2 ** Math.min(Math.max(attempt - 1, 0), 6), 60 * 60_000);
export const mailMessageId = (id: string, address: string): string => `<${id}@${address.slice(address.lastIndexOf("@") + 1)}>`;
export const mailEnvelope = (profile: { fromAddress: string; fromName: string | null }, appName: string, fromName?: string | null) => ({
  from: { address: profile.fromAddress, name: fromName ?? profile.fromName ?? appName },
  envelope: { from: profile.fromAddress },
});
/** Who sent a mail, as the log stores it: the kind and the ID, never a name. */
export const mailActorSnapshot = (actor?: RequestActor) => {
  if (!actor) return undefined;
  return { type: actor.kind, id: actor.kind === "user" ? actor.user.id : actor.serviceAccount.id };
};
