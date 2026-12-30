import type { AccessMember, CapabilityActionCallReview, CapabilityActionReview } from "@k2b/cloud/contracts";
import { principalLabel } from "@k2b/cloud/shared";
import type { BookReaderChange } from "./service/book-readers";

const sentences = {
  en: {
    "tag.change": {
      action: "Change tags on {item}",
      running: "Changing tags on {item}",
      done: "Changed tags on {item}",
      confirm: "Change tags",
      decline: "Cancel",
    },
    "note.create": {
      action: "Add a note to {item}",
      running: "Adding a note to {item}",
      done: "Added a note to {item}",
      confirm: "Create note",
      decline: "Cancel",
    },
  },
  de: {
    "tag.change": {
      action: "Tags von {item} ändern",
      running: "Tags von {item} werden geändert",
      done: "Tags von {item} geändert",
      confirm: "Tags ändern",
      decline: "Abbrechen",
    },
    "note.create": {
      action: "Notiz zu {item} hinzufügen",
      running: "Notiz zu {item} wird hinzugefügt",
      done: "Notiz zu {item} hinzugefügt",
      confirm: "Notiz erstellen",
      decline: "Abbrechen",
    },
  },
};

/** A name as a slot holds it: one line without control characters. */
const line = (text: string): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, " ")
    .slice(0, 200)
    .toWellFormed() || "—";

/** Full proposed text remains available even when the compact review is shortened. */
export const contactAutomationReview = (
  operation: keyof typeof sentences.en,
  locale: string | undefined,
  proposal: {
    title: string;
    message: string;
    details: NonNullable<CapabilityActionReview["details"]>;
    scope: string;
    links: CapabilityActionCallReview["links"];
  },
): CapabilityActionCallReview => {
  const language = locale?.startsWith("de") ? "de" : "en";
  return {
    locale: language,
    sentence: sentences[language][operation],
    slots: { item: { kind: "object", title: line(proposal.title) } },
    view: {
      version: 1 as const,
      blocks: [
        {
          kind: "Text" as const,
          text: [proposal.message, ...proposal.details.map(({ label, value }) => `${label}: ${value}`)].join("\n\n"),
        },
      ],
    },
    scope: proposal.scope,
    links: proposal.links,
  };
};

const moveTexts = {
  en: {
    sentence: {
      action: "Move {contact} to {book}",
      running: "Moving {contact} to {book}",
      done: "Moved {contact} to {book}",
      confirm: "Move",
      decline: "Cancel",
    },
    loses: "The contact loses its tags and its links to other contacts. Moving it back does not restore them.",
    gained: "New access to the contact: {people}.",
    lost: "No more access to the contact: {people}.",
    changed: "Still access, but with other rights: {people}.",
    differs: "The two books are shared differently, so who can see or change the contact may change.",
    group: ({ name }: { name: string }) => `group ${name}`,
    everyoneSignedIn: "everyone who is signed in",
    everyone: "everyone, even without signing in",
  },
  de: {
    sentence: {
      action: "{contact} nach {book} verschieben",
      running: "{contact} wird nach {book} verschoben",
      done: "{contact} nach {book} verschoben",
      confirm: "Verschieben",
      decline: "Abbrechen",
    },
    loses: "Der Kontakt verliert seine Tags und seine Verknüpfungen mit anderen Kontakten. Zurückverschieben stellt sie nicht wieder her.",
    gained: "Neuer Zugriff auf den Kontakt: {people}.",
    lost: "Kein Zugriff mehr auf den Kontakt: {people}.",
    changed: "Weiter Zugriff, aber mit anderen Rechten: {people}.",
    differs: "Die beiden Adressbücher sind unterschiedlich geteilt. Deshalb kann sich ändern, wer den Kontakt sehen oder bearbeiten kann.",
    group: ({ name }: { name: string }) => `Gruppe ${name}`,
    everyoneSignedIn: "alle angemeldeten Personen",
    everyone: "alle, auch ohne Anmeldung",
  },
};

/** The question before a move. It says who gains and who loses access, or only that access changes if `who` is missing. */
export const contactMoveReview = (
  locale: string | undefined,
  move: {
    contact: { title: string; id: string };
    book: { title: string; id: string };
    readers: { differs: boolean; who: Omit<BookReaderChange, "differs"> | null };
    links: CapabilityActionCallReview["links"];
  },
): CapabilityActionCallReview => {
  const language = locale?.startsWith("de") ? "de" : "en";
  const { sentence, ...t } = moveTexts[language];
  const { differs, who } = move.readers;
  const person = (member: AccessMember) => {
    const { principal } = member;
    const name = line(principalLabel(member, language));
    if (principal.type === "user") return { name, userId: principal.userId };
    if (principal.type === "group") return { name: line(t.group({ name })) };
    return { name: principal.type === "public" ? t.everyone : principal.type === "authenticated" ? t.everyoneSignedIn : name };
  };
  const named = (["gained", "lost", "changed"] as const).flatMap((kind) => {
    const members = who?.[kind] ?? [];
    return members.length === 0
      ? []
      : [
          {
            text: t[kind],
            slots: { people: { kind: "person" as const, people: members.slice(0, 20).map(person), total: members.length } },
          },
        ];
  });
  return {
    locale: language,
    sentence,
    slots: {
      contact: { kind: "object", title: line(move.contact.title), ref: { type: "contacts.contact", id: move.contact.id } },
      book: { kind: "place", title: line(move.book.title), ref: { type: "contacts.book", id: move.book.id } },
    },
    ...(differs ? { ask: "changes_access" as const } : {}),
    consequences: [...(named.length > 0 ? named : differs ? [{ text: t.differs }] : []), { text: t.loses }],
    // Nobody can remember this action. The value makes Cloud ask again if the readers change after the question.
    ...(who ? { scope: `readers:${who.revision}` } : {}),
    links: move.links,
  };
};
