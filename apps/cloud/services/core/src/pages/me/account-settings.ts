import { PERSON_SERVICE_ACCOUNTS_PAGE } from "@k2b/cloud/contracts";
import { appApprovalMessages } from "../app-approval/messages";
import { type AccountMessages, accountMessages } from "./messages";
import { ACCOUNT_ACTIVITY_PATH } from "./paths";

/**
 * Every setting of the account pages, once: what it is called, the words people type for it, and where it stands. The
 * Cloud search answers from this list (`account-search.ts`). A setting that moves takes its entry along; the browser
 * test of the account pages opens every entry and fails when its place does not name the setting.
 */
export type AccountSetting = {
  /** Part of the reference that "Recently opened" keeps; it stays when the setting moves. */
  id: string;
  icon: string;
  /** The name as its page writes it. */
  name: (words: AccountWords) => string;
  /** What people type besides the name, in both languages at once: many type the word of the other one. */
  words: string;
  page: AccountPage;
  /** The `id` of the section it stands in; absent where the page itself is the place. */
  place?: string;
  /** The parameters that the page needs to show it. */
  query?: string;
  /** Who has it; absent when everybody does. */
  only?: AccountCondition;
};

export type AccountWords = { account: AccountMessages; devices: string };
export type AccountPage = keyof typeof accountPages;
/** The conditions of the settings, as `account-conditions.ts` and the person's data answer them. */
export type AccountCondition =
  | "expires"
  | "contact"
  | "freeipa-request"
  | "freeipa"
  | "shared-computer"
  | "approval-devices"
  | "mobile-app"
  | "guest";

export const accountPages = {
  profile: { path: "/me", label: (t: AccountMessages) => t.profile },
  security: { path: "/me/security", label: (t: AccountMessages) => t.securityAndDevices },
  notifications: { path: "/me/notifications", label: (t: AccountMessages) => t.notifications },
  activity: { path: ACCOUNT_ACTIVITY_PATH, label: (t: AccountMessages) => t.activity },
  "service-accounts": { path: PERSON_SERVICE_ACCOUNTS_PAGE, label: (t: AccountMessages) => t.serviceAccounts },
} as const;

export const accountWords = (locale: string): AccountWords => ({
  account: accountMessages.resolve([locale]).t,
  devices: appApprovalMessages.resolve([locale]).t.devices,
});

/** In the order of the pages, which is the order of the list without a word. */
export const ACCOUNT_SETTINGS: readonly AccountSetting[] = [
  {
    id: "picture",
    icon: "camera",
    name: (w) => w.account.pictureLabel,
    words: "photo avatar initials picture image Foto Bild Avatar Initialen Profilfoto",
    page: "profile",
    place: "personal",
  },
  {
    id: "name",
    icon: "id",
    name: (w) => w.account.name,
    words: "first last display edit rename Vorname Nachname Anzeigename umbenennen",
    page: "profile",
    place: "personal",
  },
  {
    id: "email",
    icon: "mail",
    name: (w) => w.account.email,
    words: "email mail address contact E-Mail Mailadresse Adresse Kontakt Kontaktdaten",
    page: "profile",
    place: "personal",
  },
  {
    id: "username",
    icon: "at",
    name: (w) => w.account.username,
    words: "login user id Kennung Anmeldename Nutzername",
    page: "profile",
    place: "personal",
  },
  {
    id: "account-type",
    icon: "user-shield",
    name: (w) => w.account.accountType,
    words: "role admin guest rights Kontotyp Rolle Gast Rechte",
    page: "profile",
    place: "personal",
  },
  {
    id: "expiry",
    icon: "calendar-time",
    name: (w) => w.account.validUntil,
    words: "expiry expires extend renew Ablauf abgelaufen verlängern Verlängerung",
    page: "profile",
    place: "personal",
    only: "expires",
  },
  {
    id: "visibility",
    icon: "eye",
    name: (w) => w.account.visibility,
    words: "visibility visible privacy Sichtbarkeit sichtbar Datenschutz Privatsphäre",
    page: "profile",
    place: "personal",
  },
  {
    id: "contact",
    icon: "address-book",
    name: (w) => w.account.contactsTitle,
    words: "phone mobile number address street city Telefon Handy Mobil Nummer Adresse Anschrift Ort",
    page: "profile",
    place: "contact",
    only: "contact",
  },
  {
    id: "appearance",
    icon: "sun-moon",
    name: (w) => w.account.appearance,
    words: "dark light mode night theme colors screen dunkel hell Dunkelmodus Nachtmodus Design Farben Bildschirm",
    page: "profile",
    place: "screen",
  },
  {
    id: "hide-screen",
    icon: "eye-off",
    name: (w) => w.account.hideScreen,
    words: "privacy cover lock blank timer verdecken sperren Sichtschutz Datenschutz Bildschirmsperre",
    page: "profile",
    place: "screen",
  },
  {
    id: "shared-computer",
    icon: "device-desktop",
    name: (w) => w.account.sharedPC,
    words: "shared workstation counter kiosk screen automatic sign out Arbeitsplatz Theke Rechner Bildschirm automatisch abmelden",
    page: "profile",
    place: "screen",
    only: "shared-computer",
  },
  {
    id: "groups",
    icon: "users",
    name: (w) => w.account.groups,
    words: "my member membership team meine Mitglied Mitgliedschaft Gruppe",
    page: "profile",
    place: "groups",
  },
  {
    id: "freeipa-request",
    icon: "building-fortress",
    name: (w) => w.account.freeIpaAccount,
    words: "request apply central beantragen Antrag zentral",
    page: "profile",
    place: "freeipa",
    only: "freeipa-request",
  },
  {
    id: "passkeys",
    icon: "fingerprint",
    name: (w) => w.account.passkeys,
    words: "sign in login fingerprint face security key anmelden einloggen Fingerabdruck Gesicht Sicherheit Sicherheitsschlüssel",
    page: "security",
    place: "passkeys",
  },
  {
    id: "devices",
    icon: "device-mobile-check",
    name: (w) => w.devices,
    words: "phone app sign in confirm approve pair Handy Telefon Anmeldung bestätigen koppeln",
    page: "security",
    place: "devices",
    only: "approval-devices",
  },
  {
    id: "phones",
    icon: "device-mobile",
    name: (w) => w.account.pwaPhones,
    words: "mobile smartphone pair connect Handy Smartphone koppeln verbinden",
    page: "security",
    place: "phones",
    only: "mobile-app",
  },
  {
    id: "password",
    icon: "lock",
    name: (w) => w.account.password,
    words: "change FreeIPA ändern Kennwort",
    page: "security",
    place: "freeipa",
    only: "freeipa",
  },
  {
    id: "ssh-keys",
    icon: "terminal",
    name: (w) => w.account.sshKeys,
    words: "terminal server public key FreeIPA Schlüssel öffentlich",
    page: "security",
    place: "freeipa",
    only: "freeipa",
  },
  {
    id: "connect-tool",
    icon: "plug-connected",
    name: (w) => w.account.connectTool,
    words: "cli mcp codex claude setup einrichten",
    page: "security",
    place: "tools",
  },
  {
    id: "session",
    icon: "logout",
    name: (w) => w.account.signOutHere,
    words: "sign out log out logout session browser abmelden ausloggen Sitzung",
    page: "security",
    place: "session",
  },
  {
    id: "delete-account",
    icon: "trash",
    name: (w) => w.account.deleteAccount,
    words: "remove close leave entfernen auflösen kündigen",
    page: "security",
    place: "delete-account",
    only: "guest",
  },
  {
    id: "topics",
    icon: "bell",
    name: (w) => w.account.notifications,
    words: "topics email mail channels messages Themen E-Mail Kanäle Meldungen",
    page: "notifications",
  },
  {
    id: "browser-notifications",
    icon: "browser",
    name: (w) => w.account.allowNotifications,
    words: "browser push desktop Browserhinweise",
    page: "notifications",
    place: "browser",
  },
  {
    id: "pause",
    icon: "bell-pause",
    name: (w) => w.account.quietTitle,
    words: "pause mute silent dnd Pause pausieren stumm",
    page: "notifications",
    place: "browser",
  },
  {
    id: "quiet-hours",
    icon: "moon",
    name: (w) => w.account.quietHours,
    words: "night weekend schedule silent Ruhe Ruhezeiten Nacht Nachtruhe Wochenende Feierabend",
    page: "notifications",
    place: "quiet-hours",
  },
  {
    id: "time-zone",
    icon: "world",
    name: (w) => w.account.quietTimeZone,
    words: "timezone clock Uhrzeit",
    page: "notifications",
    place: "time-zone",
  },
  {
    id: "history",
    icon: "history",
    name: (w) => w.account.historyLabel,
    words: "log sign-ins Protokoll Anmeldungen",
    page: "activity",
    query: "kind=sign-ins",
  },
  {
    id: "deliveries",
    icon: "send",
    name: (w) => w.account.notifications,
    words: "deliveries delivered Zustellungen zugestellt",
    page: "activity",
    query: "kind=deliveries",
  },
  {
    id: "approvals",
    icon: "file-check",
    name: (w) => w.account.approvals,
    words: "open approve requests waiting offene freigeben Anfragen Genehmigung",
    page: "activity",
  },
  {
    id: "api-keys",
    icon: "robot",
    name: (w) => w.account.serviceAccounts,
    words:
      "API key keys access token developer script bot robot automation API-Schlüssel Zugang Token Entwickler Skript Roboter Automatisierung",
    page: "service-accounts",
  },
];

/** The address that opens a setting where it stands. */
export const accountSettingHref = ({ page, query, place }: AccountSetting): string =>
  `${accountPages[page].path}${query ? `?${query}` : ""}${place ? `#${place}` : ""}`;

/** Lower case without accents, split where a word ends: "E-Mail" is found as "e-mail", and "ändern" as "andern". */
const parts = (text: string): string[] =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

// Both languages count, whatever the person reads: the names and words never change while the process runs.
const languages = [accountWords("en"), accountWords("de")];
const index = ACCOUNT_SETTINGS.map((setting) => ({
  setting,
  /** What a match is worth: the name first, then the words for it, then the page it stands on. */
  tiers: [
    languages.flatMap((words) => parts(setting.name(words))),
    parts(setting.words),
    languages.flatMap((words) => parts(accountPages[setting.page].label(words.account))),
  ],
}));

/** The settings whose words begin with every word of the query, the best match first; all of them without a word. */
export const matchAccountSettings = (query: string): AccountSetting[] => {
  const typed = parts(query);
  if (!typed.length) return query.trim() ? [] : [...ACCOUNT_SETTINGS];
  /** A whole word first, so "bild" finds the picture before "Bildschirm"; then the beginning of one. */
  const rank = (tiers: string[][], part: string) => {
    const whole = tiers.findIndex((words) => words.includes(part));
    if (whole >= 0) return whole;
    const begun = tiers.findIndex((words) => words.some((word) => word.startsWith(part)));
    return begun < 0 ? Number.POSITIVE_INFINITY : tiers.length + begun;
  };
  return index
    .map(({ setting, tiers }) => ({ setting, rank: Math.max(...typed.map((part) => rank(tiers, part))) }))
    .filter(({ rank }) => rank < Number.POSITIVE_INFINITY)
    .sort((a, b) => a.rank - b.rank)
    .map(({ setting }) => setting);
};
