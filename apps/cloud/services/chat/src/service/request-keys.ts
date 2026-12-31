import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { type StoredActor, serviceAccounts } from "@k2b/cloud/services";
import { subjectPrincipal } from "./access";

/**
 * The `clientId` of a request with an idempotency key, from what `parts` says about its sender. A person and the programs
 * with all their rights are one sender, so the same request counts once, whichever of them repeats it. An account with
 * rights of its own is a sender of its own.
 *
 * Until now each program had a key of its own. `formerClientIds` are those keys, so a request from just before the update
 * is still found: the message stays, and its receipt lives for 24 hours.
 */
export const requestClientIds = async (
  context: CapabilityExecutionContext,
  parts: (sender: { type: string; id: string }, idempotencyKey: string) => readonly unknown[],
) => {
  const { idempotencyKey } = context;
  if (!idempotencyKey) return null;
  const self = subjectPrincipal(context.accessSubject);
  const clientId = ({ kind, id }: StoredActor) =>
    new Bun.CryptoHasher("sha256").update(JSON.stringify(parts({ type: kind, id }, idempotencyKey))).digest("hex");
  const [sender, ...programs] = await serviceAccounts.ownActors({ kind: self.type, id: self.id });
  return { clientId: clientId(sender), formerClientIds: programs.map(clientId) };
};
