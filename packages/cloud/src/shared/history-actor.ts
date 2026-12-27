// The browser part of the shared display of who did something, free of JSX, so an API, `cld` and an export can use it.
import { i18n } from "@k2b/stdlib";
import { principalLabel } from "../access/principal-label";
import { cloudAvatarImage } from "../account/avatar-url";

/** Someone in a history: `name` is missing when nobody of that id exists anymore. */
export type HistoryPerson = { id: string; name?: string; avatarHash?: string };
export type HistoryAccount = HistoryPerson & { deleted?: true };

/** Who did something, named for one viewer by `resolveHistoryActors`. At least one of the two is there. */
export type HistoryActorNames = {
  /** The person who acted or owns the account. Null for an account of an object or of the organization. */
  person: HistoryPerson | null;
  /** The service account that acted. Null when the person acted. */
  account: HistoryAccount | null;
};

export const historyMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      /** One plain sentence, such as for `cld`, a tooltip or an export. */
      via: ({ person, account }: { person: string; account: string }) => `${person} via ${account}`,
      /** The same beside a picture, where the person stands out. */
      viaShown: ({ person, account }: { person: string; account: string }) => `${person} · via ${account}`,
    },
    de: {
      via: ({ person, account }) => `${person} über ${account}`,
      viaShown: ({ person, account }) => `${person} · über ${account}`,
    },
  },
});

export const historyPersonName = (person: HistoryPerson, locale: string | null | undefined) =>
  principalLabel({ principal: { type: "user", userId: person.id }, displayName: person.name }, locale);

export const historyAccountName = (account: HistoryAccount, locale: string | null | undefined) =>
  principalLabel({ principal: { type: "service_account", serviceAccountId: account.id }, displayName: account.name }, locale);

/** Who did something, as plain text: "Anna", "Anna via Backup script" or "Invoices". */
export const historyActorLabel = (actor: HistoryActorNames, locale: string | null | undefined): string => {
  const person = actor.person && historyPersonName(actor.person, locale);
  const account = actor.account && historyAccountName(actor.account, locale);
  if (person && account) return historyMessages.resolve([locale ?? "en"]).t.via({ person, account });
  return person || account || "";
};

/** The picture beside the name, for `Avatar` or the `person` of an activity entry. A key marks an account at work. */
export const historyActorFace = (
  actor: HistoryActorNames,
  locale: string | null | undefined,
): { name: string; image?: string; badge?: string } => {
  const { person, account } = actor;
  const image = person
    ? cloudAvatarImage({ kind: "user", userId: person.id, avatarHash: person.avatarHash })
    : account && !account.deleted
      ? cloudAvatarImage({ kind: "service_account", userId: account.id, avatarHash: account.avatarHash })
      : undefined;
  return {
    name: person ? historyPersonName(person, locale) : account ? historyAccountName(account, locale) : "",
    ...(image ? { image } : {}),
    ...(person && account ? { badge: "key" } : {}),
  };
};
