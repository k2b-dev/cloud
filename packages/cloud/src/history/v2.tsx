import { type ActivityEntry, Avatar, Inline, Text, useLocale } from "@k2b/ui/v2";
import { createMemo, For } from "solid-js";
import {
  type HistoryActorNames,
  historyAccountName,
  historyActorFace,
  historyActorLabel,
  historyMessages,
  historyPersonName,
} from "../shared/history-actor";

export type { HistoryAccount, HistoryActorNames, HistoryPerson } from "../shared/history-actor";
export { historyActorFace, historyActorLabel };

// Private-use characters stand for the two names while the message orders them, so the word order is the language's own.
const PERSON = "\uE000";
const ACCOUNT = "\uE001";
const PLACES = /([\uE000\uE001])/;

/**
 * Who did something, in words: "Anna", "Anna · via Backup script" with the person in bold, or the name of an account
 * with rights of its own. `actor` comes from `resolveHistoryActors`. `historyActorLabel` gives the same as plain text.
 */
export const HistoryActorName = (props: { actor: HistoryActorNames }) => {
  const locale = useLocale();
  const parts = createMemo((): { text: string; name?: "person" | "account" }[] => {
    const { person, account } = props.actor;
    if (!person || !account) return [{ text: historyActorLabel(props.actor, locale()), name: "account" }];
    return historyMessages
      .resolve([locale()])
      .t.viaShown({ person: PERSON, account: ACCOUNT })
      .split(PLACES)
      .filter(Boolean)
      .map((part) =>
        part === PERSON
          ? { text: historyPersonName(person, locale()), name: "person" }
          : part === ACCOUNT
            ? { text: historyAccountName(account, locale()), name: "account" }
            : { text: part },
      );
  });
  return (
    <For each={parts()}>
      {(part) =>
        // A name in another script keeps its own direction and does not turn the words around it.
        part.name === "person" ? (
          <Text weight="strong">
            <bdi>{part.text}</bdi>
          </Text>
        ) : part.name ? (
          <bdi>{part.text}</bdi>
        ) : (
          part.text
        )
      }
    </For>
  );
};

/** Who did something, with the picture before the words. A list of events takes `historyActivity` for `Digest` instead. */
export const HistoryActor = (props: { actor: HistoryActorNames }) => {
  const locale = useLocale();
  return (
    <Inline>
      <Avatar {...historyActorFace(props.actor, locale())} decorative />
      <span>
        <HistoryActorName actor={props.actor} />
      </span>
    </Inline>
  );
};

/** The parts of a `Digest` entry that say who did it: spread them into the entry. Null is work of Cloud itself. */
export const historyActivity = (
  actor: HistoryActorNames | null,
  locale: string | null | undefined,
): Pick<ActivityEntry, "person" | "badge" | "actor"> => {
  if (!actor) return { actor: null };
  const { badge, ...person } = historyActorFace(actor, locale);
  return { person, badge, actor: <HistoryActorName actor={actor} /> };
};
