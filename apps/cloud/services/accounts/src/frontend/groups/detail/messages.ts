import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { createMemo } from "solid-js";

/** The words of a group's page on v2 that the shared Accounts catalog does not have. */
export const groupDetailMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      details: "Details",
      searchManagers: "Search managers…",
      show: "Show",
      indirectMembers: "Indirect members",
      serviceAccountMemberships: "Service accounts",
      clearSearch: "Clear search",
      addMembersTitle: "Add members",
      addManagersTitle: "Add managers",
      addToGroupsTitle: "Add this group to groups",
      lookupPeople: ({ groups, serviceAccounts }: { groups: boolean; serviceAccounts: boolean }): string =>
        groups && serviceAccounts
          ? "Users, groups and service accounts"
          : groups
            ? "Users and groups"
            : serviceAccounts
              ? "Users and service accounts"
              : "Users",
      lookupGroups: "Groups",
      findPeople: ({ groups, serviceAccounts }: { groups: boolean; serviceAccounts: boolean }): string =>
        groups && serviceAccounts
          ? "Search people, groups and service accounts"
          : groups
            ? "Search people and groups"
            : serviceAccounts
              ? "Search people and service accounts"
              : "Search people",
      findGroup: "Search groups",
      nobodyFound: "Nobody found",
      noGroupFound: "No group found",
      chooseFirst: "Choose at least one entry.",
      addChosen: ({ count }: { count: number }) => (count > 1 ? `Add ${count}` : "Add"),
      addedSome: ({ count }: { count: number }) => i18n.plural(count, "en", { one: "1 added.", other: `${count} added.` }),
      alreadyIn: ({ role, names }: { role: "members" | "managers" | "parents"; names: string }) =>
        role === "members" ? `Already a member: ${names}.` : role === "managers" ? `Already a manager: ${names}.` : `Already in: ${names}.`,
      refusedFor: ({ name, reason }: { name: string; reason: string }) => `${name}: ${reason}`,
      done: "Done",
      added: "Added",
      removed: "Removed",
      descriptionSaved: "Saved",
      posixDone: "Converted",
      groupDeleted: "Group deleted",
      notRemoved: "Not removed",
      notConverted: "Not converted",
      notDeleted: "Not deleted",
      hide: "Hide",
      kind: "Kind",
      people: "People",
      groups: "Groups",
      serviceAccount: "Service account",
      serviceAccountsTitle: "Service accounts",
      subGroups: "Sub-groups",
      subGroupsMeta: "groups inside this one",
      managedBy: "Managed by",
      managersCount: (count: number) => i18n.plural(count, "en", { one: "1 manager", other: `${count} managers` }),
      changed: "Changed",
      parentsMeta: "groups that contain it",
      memberMix: ({ people, serviceAccounts }: { people: number; serviceAccounts: number }) =>
        serviceAccounts > 0
          ? `${i18n.plural(people, "en", { one: "1 person", other: `${people} people` })} · ${i18n.plural(serviceAccounts, "en", { one: "1 service account", other: `${serviceAccounts} service accounts` })}`
          : i18n.plural(people, "en", { one: "1 person", other: `${people} people` }),
      noManagers: "nobody yet",
      activity: "Activity",
      activityFailed: "The log could not be read. The group is unchanged.",
      activityCreate: "created the group",
      activityUpdate: "changed the description",
      activityPosix: "made it a POSIX group",
      activityMemberAdd: "added {subject}",
      activityMemberRemove: "removed {subject}",
      activityManagerAdd: "made {subject} a manager",
      activityManagerRemove: "removed {subject} as a manager",
      someone: "someone",
      personal: "Personal",
      personalTitle: "Personal Linux group",
      openOwner: "Open user",
      ownedBy: "Belongs to",
      descriptionHint: "Says what the group is for; everyone who can see the group reads it.",
      descriptionTooLong: "Use at most 4000 characters.",
      optional: "optional",
      discardTitle: "Discard changes?",
      discardText: "What you entered is lost.",
      discard: "Discard",
    },
    de: {
      details: "Angaben",
      searchManagers: "Verantwortliche durchsuchen…",
      show: "Anzeigen",
      indirectMembers: "Indirekte Mitglieder",
      serviceAccountMemberships: "Dienstkonten",
      clearSearch: "Suche leeren",
      addMembersTitle: "Mitglieder hinzufügen",
      addManagersTitle: "Verantwortliche hinzufügen",
      addToGroupsTitle: "Diese Gruppe zu Gruppen hinzufügen",
      lookupPeople: ({ groups, serviceAccounts }) =>
        groups && serviceAccounts
          ? "Benutzer, Gruppen und Dienstkonten"
          : groups
            ? "Benutzer und Gruppen"
            : serviceAccounts
              ? "Benutzer und Dienstkonten"
              : "Benutzer",
      lookupGroups: "Gruppen",
      findPeople: ({ groups, serviceAccounts }) =>
        groups && serviceAccounts
          ? "Person, Gruppe oder Dienstkonto suchen"
          : groups
            ? "Person oder Gruppe suchen"
            : serviceAccounts
              ? "Person oder Dienstkonto suchen"
              : "Person suchen",
      findGroup: "Gruppe suchen",
      nobodyFound: "Niemand gefunden",
      noGroupFound: "Keine Gruppe gefunden",
      chooseFirst: "Wähle mindestens einen Eintrag.",
      addChosen: ({ count }) => (count > 1 ? `${count} hinzufügen` : "Hinzufügen"),
      addedSome: ({ count }) => i18n.plural(count, "de", { one: "1 hinzugefügt.", other: `${count} hinzugefügt.` }),
      alreadyIn: ({ role, names }) =>
        role === "members"
          ? `Schon Mitglied: ${names}.`
          : role === "managers"
            ? `Schon verantwortlich: ${names}.`
            : `Schon darin: ${names}.`,
      refusedFor: ({ name, reason }) => `${name}: ${reason}`,
      done: "Fertig",
      added: "Hinzugefügt",
      removed: "Entfernt",
      descriptionSaved: "Gespeichert",
      posixDone: "Umgewandelt",
      groupDeleted: "Gruppe gelöscht",
      notRemoved: "Nicht entfernt",
      notConverted: "Nicht umgewandelt",
      notDeleted: "Nicht gelöscht",
      hide: "Ausblenden",
      kind: "Art",
      people: "Personen",
      groups: "Gruppen",
      serviceAccount: "Dienstkonto",
      serviceAccountsTitle: "Dienstkonten",
      subGroups: "Untergruppen",
      subGroupsMeta: "Gruppen in dieser Gruppe",
      managedBy: "Verwaltet von",
      managersCount: (count) => i18n.plural(count, "de", { one: "1 Verwalter", other: `${count} Verwalter` }),
      changed: "Geändert",
      parentsMeta: "Gruppen, die sie enthalten",
      memberMix: ({ people, serviceAccounts }) =>
        serviceAccounts > 0
          ? `${i18n.plural(people, "de", { one: "1 Person", other: `${people} Personen` })} · ${i18n.plural(serviceAccounts, "de", { one: "1 Dienstkonto", other: `${serviceAccounts} Dienstkonten` })}`
          : i18n.plural(people, "de", { one: "1 Person", other: `${people} Personen` }),
      noManagers: "noch niemand",
      activity: "Aktivität",
      activityFailed: "Das Protokoll konnte nicht gelesen werden. An der Gruppe ändert sich nichts.",
      activityCreate: "hat die Gruppe angelegt",
      activityUpdate: "hat die Beschreibung geändert",
      activityPosix: "hat sie zur POSIX-Gruppe gemacht",
      activityMemberAdd: "hat {subject} aufgenommen",
      activityMemberRemove: "hat {subject} entfernt",
      activityManagerAdd: "hat {subject} als verantwortlich eingetragen",
      activityManagerRemove: "hat {subject} als verantwortlich ausgetragen",
      someone: "jemanden",
      personal: "Persönlich",
      personalTitle: "Persönliche Linux-Gruppe",
      openOwner: "Benutzer öffnen",
      ownedBy: "Gehört zu",
      descriptionHint: "Sagt, wofür die Gruppe da ist; alle, die die Gruppe sehen, lesen es.",
      descriptionTooLong: "Höchstens 4000 Zeichen.",
      optional: "optional",
      discardTitle: "Änderungen verwerfen?",
      discardText: "Was du eingegeben hast, geht verloren.",
      discard: "Verwerfen",
    },
  },
});

export type GroupDetailMessages = ReturnType<typeof groupDetailMessages.resolve>["t"];

export const useGroupDetailMessages = () => {
  const locale = useLocale();
  return createMemo(() => groupDetailMessages.resolve([locale()]).t);
};
