import { type RequestCaller, resolveHistoryActors } from "@k2b/cloud/server";
import { historyActorLabel } from "@k2b/cloud/shared";

/** Who did something, as Notebooks stores it: the account that acted. `personId` is stored beside it only in the page discussion. */
export type HistoryActor = { kind: "user" | "service_account" | "system"; id: string | null; personId?: string | null };
export type HistoryName = {
  name: string;
  /** The picture of the person who acted. An account shows its initials. */
  avatarHash: string | null;
  /** Cloud still knows who it was, also after the account was deleted. */
  known: boolean;
};

/** The account that makes this request, as a history stores it. */
export const actingAccount = ({ account }: RequestCaller) => ({
  kind: account.kind === "person" ? ("user" as const) : account.kind,
  id: account.id,
});

const keyOf = ({ kind, id, personId }: HistoryActor) => `${kind}:${id}:${personId ?? ""}`;

/**
 * Names those who did something, in the language of the reader: "Anna", "Anna via Backup script", or the name that a deleted
 * account had. `load` takes a whole page at once and asks only for those it has not named yet.
 */
export const historyNames = (locale: string | undefined) => {
  const names = new Map<string, HistoryName>();
  const load = async (actors: readonly HistoryActor[]): Promise<void> => {
    const missing = [...new Map(actors.map((actor) => [keyOf(actor), actor])).values()].filter((actor) => !names.has(keyOf(actor)));
    if (missing.length === 0) return;
    const resolved = await resolveHistoryActors(
      missing.map(({ kind, id, personId }) => ({
        account: id && kind !== "system" ? { kind: kind === "user" ? ("person" as const) : kind, id } : null,
        personId,
      })),
      { locale },
    );
    for (const [index, actor] of missing.entries()) {
      const entry = resolved[index];
      names.set(keyOf(actor), {
        name: entry ? historyActorLabel(entry, locale) : actor.kind === "system" ? "System" : "",
        avatarHash: actor.kind === "user" ? (entry?.person?.avatarHash ?? null) : null,
        known: Boolean(entry?.person?.name || entry?.account?.name),
      });
    }
  };
  /** Only for actors that `load` was given. */
  const of = (actor: HistoryActor): HistoryName => {
    const name = names.get(keyOf(actor));
    if (!name) throw new Error("The name of this actor was not loaded");
    return name;
  };
  return { load, of };
};
export type HistoryNames = ReturnType<typeof historyNames>;
