import { sql } from "@k2b/cloud";
import { resolveHistoryActors } from "@k2b/cloud/server";
import { historyActorLabel } from "@k2b/cloud/shared";
import { MAIL_APP_ID, MAILBOX_RESOURCE_TYPE } from "../app-identity";

type HistoryEntryActor = {
  kind: string;
  id: string | null;
  displayName: string;
  /** From an entry of the audit log: the person whose rights applied, and how this person signed in. */
  personId?: string | null;
  signInName?: string | null;
};

/**
 * Names the service accounts among those who did something in Mail, as every history of Cloud does: a deleted
 * account keeps its name, an account of a person appears with this person, and Code shows its title only to those who manage
 * the mailbox (`managedMailboxId`). Everybody else keeps their name. Without a service account it takes no query. Call it outside a transaction.
 */
export const nameHistoryAccounts = async <Actor extends HistoryEntryActor>(
  actors: readonly Actor[],
  viewer: { locale?: string; managedMailboxId?: string | null },
): Promise<Actor[]> => {
  const isAccount = (actor: Actor) => actor.kind === "service_account" && actor.id !== null;
  if (!actors.some(isAccount)) return [...actors];
  const [mailbox] = viewer.managedMailboxId
    ? await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${viewer.managedMailboxId}::uuid`
    : [];
  const named = await resolveHistoryActors(
    actors.map((actor) =>
      isAccount(actor) && actor.id
        ? { account: { kind: "service_account", id: actor.id }, personId: actor.personId, signInName: actor.signInName }
        : {},
    ),
    {
      locale: viewer.locale,
      ...(mailbox ? { managedObject: { type: `${MAIL_APP_ID}.${MAILBOX_RESOURCE_TYPE}`, id: mailbox.short_id } } : {}),
    },
  );
  return actors.map((actor, index) => {
    const found = named[index];
    return found ? { ...actor, displayName: historyActorLabel(found, viewer.locale) } : actor;
  });
};
