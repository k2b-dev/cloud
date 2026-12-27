import { historyActivity } from "@k2b/cloud/history/v2";
import { resolveHistoryActors } from "@k2b/cloud/server";
import { type HistoryActorNames, historyActorLabel } from "@k2b/cloud/shared";
import { Digest } from "@k2b/ui/v2";

type StoredChange = {
  id: string;
  text: string;
  at: string;
  accountKind: "person" | "service_account";
  accountId: string;
  personId: string | null;
};
type NamedChange = { id: string; text: string; at: string; actor: HistoryActorNames | null };

// On the server, after your application decided that this viewer may read the history.
export const nameChanges = async (
  changes: StoredChange[],
  viewer: { locale: string; canManageTarget: boolean },
): Promise<NamedChange[]> => {
  const actors = await resolveHistoryActors(
    changes.map(({ accountKind, accountId, personId }) => ({ account: { kind: accountKind, id: accountId }, personId })),
    viewer,
  );
  return changes.map(({ id, text, at }, index) => ({ id, text, at, actor: actors[index] ?? null }));
};

// On the page.
export function Changes(props: { changes: NamedChange[]; locale: string }) {
  return (
    <Digest
      timeline
      label="Changes"
      activity={props.changes.map(({ id, text, at, actor }) => ({
        id,
        text,
        at,
        time: new Date(at).toLocaleString(props.locale),
        ...historyActivity(actor, props.locale),
      }))}
    />
  );
}

// The same as one plain sentence, for `cld`, a tooltip or an export.
export const madeBy = (actor: HistoryActorNames, locale: string) => historyActorLabel(actor, locale);
