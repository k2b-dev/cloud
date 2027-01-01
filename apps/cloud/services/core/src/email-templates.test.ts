import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { coreSettings } from "@k2b/cloud/services";
import { prepareNotificationEmail } from "@k2b/cloud/services/notifications/email-frame";
import * as settings from "@k2b/cloud/services/settings";
import { SETTINGS, SETTINGS_MAP } from "@k2b/cloud/services/settings/defaults";
import * as templates from "@k2b/cloud/services/settings/templates";
import { renderLiquidTemplate } from "@k2b/cloud/shared";
import { accountKindWords } from "./account-kind";
import { app } from "./config";

// Synthetic values, each written nowhere else, so that a log entry with one of them is found.
const secrets = ["482913", "synthetic-link", "synthetic-password", "ada.fixture"];
const expires = "2026-12-31T12:00:00.000Z";
const magicLink = { token: "482913", magicLink: "https://cloud.example.test/auth/synthetic-link" };
const sends = app.notifications;
const context = (locale: string) => ({ locale });
const emails = {
  magicLink: {
    key: "mail.magic_link_login",
    send: (locale: string) => sends.magicLink.email!(magicLink, context(locale)),
  },
  loginLink: {
    key: "mail.magic_link_login",
    send: (locale: string) => sends.loginLink.email!(magicLink, context(locale)),
  },
  ipaLoginHint: {
    key: "mail.ipa_email_login_hint",
    send: (locale: string) =>
      sends.ipaLoginHint.email!({ email: "ada.fixture@example.test", loginUrl: "https://cloud.example.test/auth/login" }, context(locale)),
  },
  passwordReset: {
    key: "mail.password_reset",
    send: (locale: string) =>
      sends.passwordReset.email!({ resetLink: "https://cloud.example.test/auth/reset/synthetic-link" }, context(locale)),
  },
  accountExpiryReminder: {
    key: "mail.account_expiry_reminder",
    send: (locale: string) =>
      sends.accountExpiryReminder.email!(
        { firstName: "Ada", displayName: "Ada Fixture", expiresAt: expires, accountKind: "local-user" },
        context(locale),
      ),
  },
  freeIpaWelcome: {
    key: "mail.user_welcome_freeipa",
    send: (locale: string, accountExpires: string | null = expires) =>
      sends.freeIpaWelcome.email!({ uid: "ada.fixture", temporaryPassword: "synthetic-password", accountExpires }, context(locale)),
  },
  localWelcome: {
    key: "mail.user_welcome_local",
    send: (locale: string, accountExpires: string | null = expires) =>
      sends.localWelcome.email!({ email: "ada.fixture@example.test", accountExpires }, context(locale)),
  },
};

let stored: Record<string, unknown>;
const spies: { mockRestore(): void }[] = [];
let filled: ReturnType<typeof spyOn<typeof templates, "renderTemplateSetting">>;
let logs: ReturnType<typeof spyOn<typeof console, "warn">>[];
beforeEach(() => {
  stored = {
    "app.name": "Cloud",
    "app.url": "https://cloud.example.test",
    "app.contact_email": "support@example.test",
    "app.locale": "en",
  };
  const get = async (key: string) => (key in stored ? stored[key] : SETTINGS_MAP.get(key)?.default);
  spies.push(spyOn(settings, "get").mockImplementation(get as typeof settings.get), spyOn(coreSettings, "get").mockResolvedValue(""));
  filled = spyOn(templates, "renderTemplateSetting");
  logs = [spyOn(console, "warn"), spyOn(console, "error"), spyOn(console, "log")].map((spy) => spy.mockImplementation(() => {}));
  spies.push(filled, ...logs);
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

describe.each(Object.entries(emails))("%s", (_, { key, send }) => {
  const def = SETTINGS.flatMap((item) => (item.kind === "template" && item.key === key ? [item] : []))[0]!;
  const names = def.templateVars!;
  const logged = () => JSON.stringify(logs.flatMap((log) => log.mock.calls));

  test("passes a value for exactly the placeholders its template declares", async () => {
    await send("en");
    const [usedKey, values] = filled.mock.calls[0]!;
    expect(usedKey).toBe(key);
    expect(Object.keys(values).sort()).toEqual([...names].sort());
    for (const value of Object.values(values)) expect(value).toBeString();
  });

  test.each(["en", "de"])("goes out with the shipped and with a changed text (%s)", async (locale) => {
    const shipped = await send(locale);
    const values = filled.mock.calls[0]![1];
    expect(shipped.rawHtml).toBe(renderLiquidTemplate(String(def.default), values));
    stored[key] = `<p>Own text</p>${names.map((name) => `{{ ${name} }}`).join("|")}`;
    expect((await send(locale)).rawHtml).toBe(renderLiquidTemplate(String(stored[key]), values));
    expect(logged()).toBe("[]");
  });

  test.each(["en", "de"])("goes out with the shipped text when the stored one cannot be filled (%s)", async (locale) => {
    const shipped = (await send(locale)).rawHtml;
    for (const broken of ["<p>{{ MAGIC_LNK }}</p>", `{{ APP_NAME[${names[0]}] }}`, "{% if APP_NAME %}open"]) {
      stored[key] = broken;
      expect((await send(locale)).rawHtml).toBe(shipped);
      expect(stored[key]).toBe(broken);
    }
    expect(logs[0]!).toHaveBeenCalledTimes(3);
    expect(logged()).toContain(key);
    for (const secret of secrets) expect(logged()).not.toContain(secret);
  });

  test("goes out without a contact address", async () => {
    stored["app.contact_email"] = "";
    expect((await send("en")).rawHtml).toBeString();
    expect(logged()).toBe("[]");
  });
});

test("an account without an end is welcomed without a date", async () => {
  for (const email of [emails.freeIpaWelcome, emails.localWelcome]) {
    expect((await email.send("en")).rawHtml).toContain("valid until");
    expect((await email.send("en", null)).rawHtml).not.toContain("valid until");
  }
});

test.each([
  ["en", "FreeIPA account", "Full account", "Guest account"],
  ["de", "FreeIPA-Konto", "Vollkonto", "Gastkonto"],
])("the reminder names the kind of account in words (%s)", async (locale, ipa, user, guest) => {
  stored["mail.account_expiry_reminder"] = "{{ ACCOUNT_KIND }}";
  for (const [accountKind, words] of [
    ["ipa", ipa],
    ["local-user", user],
    ["local-guest", guest],
  ] as const) {
    const email = await sends.accountExpiryReminder.email!(
      { firstName: "Ada", displayName: "Ada Fixture", expiresAt: expires, accountKind },
      context(locale),
    );
    expect(email.rawHtml).toBe(words);
    expect(accountKindWords(locale)[accountKind]).toBe(words);
  }
});

test("the links and the sentence at the end follow the language of the subject", async () => {
  for (const [locale, subject, footer] of [
    ["de", "Passwort", ["Impressum", "Nutzungsbedingungen", "Datenschutz", "Diese Nachricht wurde automatisch verschickt."]],
    ["en", "password", ["Imprint", "Terms", "Privacy", "This message was sent automatically."]],
  ] as const) {
    const email = await emails.passwordReset.send(locale);
    expect(email.subject).toContain(subject);
    const { html } = await prepareNotificationEmail({ ...email, locale });
    for (const words of footer) expect(html).toContain(words);
  }
});
