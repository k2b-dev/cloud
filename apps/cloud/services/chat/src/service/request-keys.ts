import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { serviceAccounts } from "@k2b/cloud/services";
import { actingPrincipal, subjectPrincipal } from "./access";

/**
 * The `clientId` of a request with an idempotency key, from what `parts` says about its sender. A person and the programs
 * with all their rights are one sender, so the same request counts once, whichever of them repeats it. An account with
 * rights of its own is a sender of its own.
 *
 * Until now each program had a key of its own, so two of them could use the same one for different requests.
 * `receiptClientIds` are all keys under which this request can already be stored, in the order in which they count: first
 * that of the program that asks, then that of the person, then those of the other programs.
 */
export const requestClientIds = async (
  context: CapabilityExecutionContext,
  parts: (sender: { type: string; id: string }, idempotencyKey: string) => readonly unknown[],
) => {
  const { idempotencyKey } = context;
  if (!idempotencyKey) return null;
  const clientId = (sender: { type: string; id: string }) =>
    new Bun.CryptoHasher("sha256").update(JSON.stringify(parts(sender, idempotencyKey))).digest("hex");
  const self = subjectPrincipal(context.accessSubject);
  const [sender, ...programs] = await serviceAccounts.ownActors({ kind: self.type, id: self.id });
  const shared = clientId({ type: sender.kind, id: sender.id });
  const former = programs.map(({ kind, id }) => clientId({ type: kind, id }));
  return { clientId: shared, receiptClientIds: [...new Set([clientId(actingPrincipal(context.actor)), shared, ...former])] };
};
