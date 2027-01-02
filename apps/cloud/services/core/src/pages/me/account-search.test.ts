import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { factsOfSort } from "../../../../../../../scripts/fixtures/service-account-facts";
import { person as anna } from "./account-pages.test-fixture";
import { searchAccountSettings } from "./account-search";
import { type Installation, mockInstallation } from "./account-search.test-fixture";
import { ACCOUNT_SETTINGS, accountSettingHref, accountWords, matchAccountSettings } from "./account-settings";

const session = { kind: "invocation", callingAppId: "core", credentialKind: "session", invocationId: "test" } as const;
type Caller = Pick<CapabilityExecutionContext, "actor" | "origin" | "via" | "locale">;
const browser = (user: Partial<User> = {}, locale = "de"): Caller => ({
  actor: { kind: "user", user: { ...anna, ...user } as User, delegation: session },
  origin: "http",
  via: null,
  locale,
});
/** The call as Core hands it to the search, with what it knows about the sign-in. */
const asked = ({ actor, ...call }: Caller): Parameters<typeof searchAccountSettings>[0] => ({
  ...call,
  authority: { actor, accessSubject: { type: "user", userId: anna.id }, credentialKind: "invocation", scopes: [] },
});
const titles = async (query: string, caller = browser(), tags: string[] = [], limit = 11) =>
  (await searchAccountSettings(asked(caller), { query, tags, limit })).map((item) => item.title);
const all = async (caller: Caller) =>
  (await searchAccountSettings(asked(caller), { query: "", tags: ["profile"], limit: 31 })).map((item) => item.ref.id);

let installation: Installation;
let spies: Array<{ mockRestore(): void }> = [];
let reads: string[] = [];
beforeEach(() => {
  installation = { freeIpa: false, requests: false, approval: false, mobileApp: false };
  reads = [];
  spies = mockInstallation(() => installation, reads);
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

describe("the list of settings", () => {
  test("names every setting in both languages, with one id and one address each", () => {
    expect(new Set(ACCOUNT_SETTINGS.map((setting) => setting.id)).size).toBe(ACCOUNT_SETTINGS.length);
    for (const locale of ["en", "de"])
      for (const setting of ACCOUNT_SETTINGS) expect(setting.name(accountWords(locale)), `${setting.id} ${locale}`).toBeTruthy();
    expect(ACCOUNT_SETTINGS.map(accountSettingHref)).toContain("/me/notifications#quiet-hours");
    expect(ACCOUNT_SETTINGS.map(accountSettingHref)).toContain("/me/service-accounts");
    expect(ACCOUNT_SETTINGS.map(accountSettingHref)).toContain("/me#groups");
  });

  test("the common words of both languages find their setting first, whatever the person reads", async () => {
    const expected: Record<string, string> = {
      passkey: "Passkeys",
      fingerabdruck: "Passkeys",
      dark: "Darstellung",
      dunkel: "Darstellung",
      ruhe: "Ruhezeit",
      quiet: "Ruhezeit",
      abmelden: "Hier abmelden",
      "sign out": "Hier abmelden",
      bild: "Profilbild",
      bildschirm: "Bildschirm verdecken",
      foto: "Profilbild",
      "E-Mail": "E-Mail",
      name: "Name",
      gruppen: "Gruppen",
      token: "Dienstkonten",
      verlauf: "Verlauf",
      freigaben: "Freigaben",
      stören: "Nicht stören",
      storen: "Nicht stören",
      zeitzone: "Zeitzone",
      push: "Hinweise erlauben",
    };
    for (const [query, title] of Object.entries(expected)) {
      expect((await titles(query))[0], query).toBe(title);
      expect((await titles(query, browser(), ["profil"], 31))[0], `#profil ${query}`).toBe(title);
    }
    expect(await titles("quiet", browser({}, "en"))).toEqual(["Quiet hours"]);
  });

  // Words with one clear meaning, the name first. A new entry that takes one of them over has to change this table.
  const clear: Record<string, string> = {
    picture: "Profile picture|Profilbild|photo|avatar|initials|foto|bild|initialen",
    name: "Name|first name|last name|display name|Vorname|Nachname|Anzeigename|umbenennen",
    email: "Email|E-Mail|mail|Mailadresse",
    username: "Username|Benutzername|user id|Kennung|Anmeldename|Nutzername",
    "account-type": "Account type|Accounttyp|Kontotyp|role|rights|Rolle|Rechte",
    expiry: "Account valid until|Konto gültig bis|expires|extend|renew|Ablauf|verlängern",
    visibility: "Who can see this?|Wer sieht das?|visibility|visible|Sichtbarkeit|Privatsphäre",
    contact: "Contact information|Kontaktdaten|phone number|street|city|Telefon|Anschrift",
    appearance: "Appearance|Darstellung|dark|dark mode|light|theme|colors|dunkel|hell|Dunkelmodus|Nachtmodus|Design|Farben",
    "hide-screen": "Hide screen|Bildschirm verdecken|cover|lock|blank|sperren|Sichtschutz|Bildschirmsperre",
    "shared-computer": "Shared computer|Gemeinsam genutzter PC|workstation|kiosk|automatic sign out|Arbeitsplatz|automatisch abmelden",
    groups: "Groups|Gruppen|my groups|meine Gruppen|membership|team|Mitgliedschaft",
    "freeipa-request": "FreeIPA account|FreeIPA-Konto|apply|beantragen|Antrag",
    passkeys: "Passkeys|passkey|sign in|fingerprint|face|security key|anmelden|einloggen|Fingerabdruck|Gesicht|Sicherheitsschlüssel",
    devices: "Paired devices|Gekoppelte Geräte|confirm|bestätigen",
    phones: "Phones with the app|Telefone mit der App|smartphone",
    "connect-tool": "Connect a tool|Werkzeug verbinden|connect|verbinden|tool|Werkzeug|cli|mcp",
    password: "Password|Passwort|change password|Passwort ändern|Kennwort",
    "ssh-keys": "SSH keys|SSH-Schlüssel|ssh|public key|terminal",
    session: "Sign out here|Hier abmelden|sign out|log out|logout|session|abmelden|ausloggen|Sitzung",
    "delete-account": "Delete account|Konto löschen|remove|close|leave|entfernen|kündigen|auflösen",
    topics: "Notifications|Benachrichtigungen|channels|topics|Kanäle|Themen|Meldungen",
    "browser-notifications": "Allow notifications|Hinweise erlauben|push|desktop|Browserhinweise",
    pause: "Do not disturb|Nicht stören|pause|mute|dnd|pausieren|stumm",
    "quiet-hours": "Quiet hours|Ruhezeit|quiet|weekend|schedule|Ruhe|Nachtruhe|Wochenende|Feierabend",
    "time-zone": "Time zone|Zeitzone|timezone|clock|Uhrzeit",
    approvals: "Approvals|Freigaben|Open approvals|Offene Freigaben|requests|waiting|freigeben|Anfragen|Genehmigung",
    history: "History|Verlauf|sign-ins|Protokoll|Anmeldungen",
    // its name, "Notifications", leads to the topics first
    deliveries: "deliveries|delivered|Zustellung|Zustellungen|zugestellt",
    "api-keys":
      "Service accounts|Dienstkonten|API keys|API-Schlüssel|token|developer|Zugang|Entwickler|Skript|robot|Roboter|automation|Automatisierung",
  };
  test.each(ACCOUNT_SETTINGS.map((setting) => setting.id))("a word that clearly means %s puts it first", (id) => {
    const words = clear[id]?.split("|") ?? [];
    expect(words.length, "a setting without its clear words").toBeGreaterThan(2);
    const elsewhere = words.flatMap((word) => {
      const first = matchAccountSettings(word)[0]?.id;
      return first === id ? [] : [`${word} → ${first}`];
    });
    expect(elsewhere).toEqual([]);
  });

  test("every word of the window before still finds its page", async () => {
    installation = { freeIpa: true, requests: false, approval: true, mobileApp: true };
    const before = {
      "/me":
        "Profile photo avatar initials name contact Profilbild Foto Avatar Initialen Name Kontaktdaten Profil Appearance Darstellung Groups Gruppen Screen Bildschirm",
      "/me/security": "Passkey password SSH devices security Passwort Geräte Sicherheit",
      "/me/notifications": "Email pause quiet hours browser E-Mail Ruhezeit Benachrichtigungen",
      "/me/activity": "approvals Freigaben Activity Aktivität",
      "/me/service-accounts": "API key access token developer Zugang Entwickler",
    };
    for (const [page, words] of Object.entries(before))
      for (const word of words.split(" ")) {
        const found = await searchAccountSettings(asked(browser({ provider: "ipa" })), { query: word, tags: ["profile"], limit: 31 });
        const places = found.map((item) => item.links[0]!.href.replace(/#.*/, ""));
        expect(places, `${word} → ${page}`).toContain(page);
      }
  });
});

describe("what a search answers", () => {
  test("the filter lists every setting, and a word among other apps brings only a few", async () => {
    expect((await all(browser())).length).toBeGreaterThan(15);
    expect(await titles("s", browser())).toEqual([]);
    expect(await titles("an", browser())).toEqual([]);
    expect((await titles("anm", browser())).length).toBeLessThanOrEqual(3);
    expect(await titles("anna", browser())).toEqual([]);
    expect(await titles("???", browser(), ["profile"])).toEqual([]);
  });

  test("a result names the setting, its page and its place, and no value of the person", async () => {
    installation.freeIpa = true;
    const [quiet] = await searchAccountSettings(asked(browser()), { query: "ruhe", tags: [], limit: 11 });
    expect(quiet).toMatchObject({
      ref: { type: "core.account.setting", id: "quiet-hours" },
      title: "Ruhezeit",
      context: "Mein Konto · Benachrichtigungen",
      // below what the other apps found
      priority: 0,
      links: [{ rel: "open", href: "/me/notifications#quiet-hours" }],
    });
    const everything = await searchAccountSettings(asked(browser({ accountExpires: "2027-03-31T00:00:00.000Z" })), {
      query: "",
      tags: ["profile"],
      limit: 31,
    });
    for (const value of [anna.id, anna.uid, anna.mail!, anna.sn, "2027"]) expect(JSON.stringify(everything)).not.toContain(value);
  });

  test("each condition decides alone who finds its setting", async () => {
    const conditional = ["expiry", "contact", "freeipa-request", "devices", "phones", "password", "ssh-keys", "delete-account"];
    const has = async (user: Partial<User>, change: Partial<Installation> = {}) => {
      Object.assign(installation, { freeIpa: false, requests: false, approval: false, mobileApp: false }, change);
      const found = await all(browser(user));
      expect(found).toContain("shared-computer");
      return conditional.filter((id) => found.includes(id));
    };
    expect(await has({})).toEqual([]);
    expect(await has({ profile: "guest" })).toEqual(["delete-account"]);
    expect(await has({ accountExpires: "2027-03-31T00:00:00.000Z" })).toEqual(["expiry"]);
    expect(await has({ provider: "ipa" })).toEqual(["contact"]);
    expect(await has({ provider: "ipa" }, { freeIpa: true })).toEqual(["contact", "password", "ssh-keys"]);
    expect(await has({}, { freeIpa: true })).toEqual([]);
    expect(await has({}, { freeIpa: true, requests: true })).toEqual(["freeipa-request"]);
    expect(await has({ roles: ["admin"] })).toEqual(["devices"]);
    expect(await has({}, { approval: true })).toEqual(["devices"]);
    expect(await has({}, { mobileApp: true })).toEqual(["phones"]);
  });

  test("the phone of the mobile app finds no shared computer", async () => {
    const caller = browser();
    if (caller.actor.kind !== "user") throw new Error("a person");
    const found = await all({ ...caller, actor: { ...caller.actor, sessionKind: "app" } });
    expect(found).toContain("passkeys");
    expect(found).not.toContain("shared-computer");
  });

  test("only a person at the browser finds anything", async () => {
    const { user } = browser().actor as { user: User };
    const serviceAccount = {
      id: "00000000-0000-4000-8000-000000000044",
      name: "Export",
      ...factsOfSort("user_delegated", { userId: user.id }),
    } as never;
    const callers: Record<string, Partial<Caller>> = {
      "a personal API key": {
        actor: {
          kind: "service_account",
          serviceAccount,
          delegatedUser: user,
          scopes: ["read"],
          delegation: { ...session, credentialKind: "api_key" },
        },
      },
      "a service account": { actor: { kind: "service_account", serviceAccount, delegatedUser: null, scopes: ["admin"] } },
      "an OAuth client": { actor: { kind: "user", user, oauthScopes: ["read"], delegation: { ...session, credentialKind: "oauth" } } },
      "a mandate": { actor: { kind: "user", user, delegation: { ...session, credentialKind: "mandate", mandateId: "m" } } },
      "background work": { actor: { kind: "user", user, delegation: { ...session, workloadType: "code.version", workloadId: "w" } } },
      "a call of another app": { actor: { kind: "user", user, delegation: { ...session, parentInvocationId: "p" } } },
      "an unknown credential": { actor: { kind: "user", user } },
      "the Assistant": { origin: "assistant", via: "assistant" },
      "an MCP client": { origin: "mcp", via: "mcp" },
      "an app": { origin: "app" },
    };
    for (const [name, change] of Object.entries(callers)) {
      const caller = { ...browser(), ...change };
      expect(await all(caller), name).toEqual([]);
      expect(await titles("passkey", caller), name).toEqual([]);
      const refs = [{ type: "core.account.setting", id: "passkeys" }];
      expect(await searchAccountSettings(asked(caller), { query: "", tags: [], limit: 20, refs }), name).toEqual([]);
    }
    // A caller inside the process that says nothing about the sign-in.
    expect(await searchAccountSettings(browser(), { query: "passkey", tags: [], limit: 11 })).toEqual([]);
    expect(reads).toEqual([]);
  });

  test("a word reads only what its settings depend on, most words nothing", async () => {
    await titles("rechnung");
    await titles("passkey");
    await titles("quiet");
    expect(reads).toEqual([]);
    await titles("passwort", browser({ provider: "ipa" }));
    expect(reads).toEqual(["freeipa.enable"]);
  });

  test("a setting opened before is described while the person still has it", async () => {
    const refs = ["password", "quiet-hours", "gone"].map((id) => ({ type: "core.account.setting", id }));
    const known = async () =>
      (await searchAccountSettings(asked(browser({ provider: "ipa" })), { query: "", tags: [], limit: 20, refs })).map(
        (item) => item.ref.id,
      );
    expect(await known()).toEqual(["quiet-hours"]);
    installation.freeIpa = true;
    expect(await known()).toEqual(["password", "quiet-hours"]);
  });
});
