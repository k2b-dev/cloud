import { i18n } from "@k2b/stdlib";

/** Why an agent or its access cannot be changed, for the person who tries it. */
const agentMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      notFound: "This agent does not exist, or you have no access to it.",
      entryNotFound: "This entry is gone. Load the access again.",
      onlyInPerson:
        "Only a person can manage an agent, and a program or an agent cannot do it for them. Do this in the browser or in the mobile app.",
      onlyManagers: "Only someone who manages this agent can do this.",
      changedMeanwhile: "Somebody else changed the access to this agent. Load it again and repeat your change.",
      busy: "Somebody else is changing access right now. Try again.",
      publicRefused: "An agent cannot be public. Share it with all signed-in people instead.",
      signedInOnlyUse: "All signed-in people can use an agent, but only people and groups can manage it.",
      onlyPeopleUse: "Everyone has a chat of their own with this agent, so only people can use it, not a service account.",
      accountOnlyUses: "A service account can use an agent, but only people and groups can manage it.",
      accountNotAvailable:
        "This service account cannot be added. It does not exist, it is disabled, or it belongs to somebody else, who can only add it themselves.",
      accountActsAsYou: "This service account can do everything you can do, so it can use the agent already.",
      accountSignsAppIn: "An app only signs in with this service account, so it cannot use an agent.",
      personGone: "This person does not exist any more. Choose somebody else.",
      groupGone: "This group does not exist any more. Choose another one.",
      alreadyHasAccess: "This recipient already has access. Change the entry instead.",
      recipientRefused: "This recipient cannot get this level at the agent.",
    },
    de: {
      notFound: "Diesen Agenten gibt es nicht, oder du hast keinen Zugriff auf ihn.",
      entryNotFound: "Diesen Eintrag gibt es nicht mehr. Lade den Zugriff neu.",
      onlyInPerson:
        "Nur eine Person kann einen Agenten verwalten. Ein Programm oder ein Agent kann das nicht für sie tun. Mach das im Browser oder in der App.",
      onlyManagers: "Das kann nur, wer diesen Agenten verwaltet.",
      changedMeanwhile: "Jemand anderes hat den Zugriff auf diesen Agenten geändert. Lade ihn neu und wiederhole deine Änderung.",
      busy: "Jemand anderes ändert gerade Zugriffe. Versuch es noch einmal.",
      publicRefused: "Ein Agent kann nicht öffentlich sein. Teile ihn stattdessen mit allen angemeldeten Personen.",
      signedInOnlyUse: "Alle angemeldeten Personen können einen Agenten nutzen, aber nur Personen und Gruppen können ihn verwalten.",
      onlyPeopleUse: "Mit diesem Agenten hat jede Person einen eigenen Chat. Deshalb können ihn nur Personen nutzen, kein Dienstkonto.",
      accountOnlyUses: "Ein Dienstkonto kann einen Agenten nutzen, aber nur Personen und Gruppen können ihn verwalten.",
      accountNotAvailable:
        "Dieses Dienstkonto lässt sich nicht hinzufügen. Es existiert nicht, es ist deaktiviert, oder es gehört jemand anderem und nur diese Person kann es hinzufügen.",
      accountActsAsYou: "Dieses Dienstkonto kann alles, was du kannst. Es kann den Agenten deshalb schon nutzen.",
      accountSignsAppIn: "Mit diesem Dienstkonto meldet sich nur eine App an. Es kann deshalb keinen Agenten nutzen.",
      personGone: "Diese Person gibt es nicht mehr. Wähle jemand anderen aus.",
      groupGone: "Diese Gruppe gibt es nicht mehr. Wähle eine andere aus.",
      alreadyHasAccess: "Dieser Empfänger hat schon Zugriff. Ändere stattdessen den Eintrag.",
      recipientRefused: "Dieser Empfänger kann dieses Recht an dem Agenten nicht bekommen.",
    },
  },
});

export const agentWords = (locale: string | undefined) => agentMessages.resolve(locale ? [locale] : []).t;
