import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as settings from "@k2b/cloud/services/settings";
import { SETTINGS, SETTINGS_MAP } from "@k2b/cloud/services/settings/defaults";
import * as templates from "@k2b/cloud/services/settings/templates";
import { renderLiquidTemplate } from "@k2b/cloud/shared";
import { app } from "./config";

const sends = app.notifications;
const magicLink = { token: "482913", magicLink: "https://cloud.example.test/auth/synthetic-link" };
const secrets = ["482913", "synthetic-link", "synthetic-password", "ada.fixture", "Synthetic reason"];
const emails = [
  ["mail.magic_link_login", (locale: string) => sends.loginLink.email!(magicLink, { locale })],
  [
    "mail.user_welcome_freeipa",
    (locale: string) =>
      sends.freeIpaWelcome.email!({ uid: "ada.fixture", temporaryPassword: "synthetic-password", accountExpires: null }, { locale }),
  ],
  [
    "mail.user_welcome_local",
    (locale: string) => sends.localWelcome.email!({ email: "ada.fixture@example.test", accountExpires: null }, { locale }),
  ],
  [
    "mail.account_request_denial",
    (locale: string) => sends.accountRequestDenied.email!({ firstName: "Ada", reason: "Synthetic reason" }, { locale }),
  ],
] as const;

let stored: Record<string, unknown>;
const spies: { mockRestore(): void }[] = [];
let filled: ReturnType<typeof spyOn<typeof templates, "renderTemplateSetting">>;
let logs: ReturnType<typeof spyOn<typeof console, "warn">>[];
beforeEach(() => {
  stored = { "app.name": "Cloud", "app.url": "https://cloud.example.test", "app.contact_email": "" };
  const get = async (key: string) => (key in stored ? stored[key] : SETTINGS_MAP.get(key)?.default);
  spies.push(spyOn(settings, "get").mockImplementation(get as typeof settings.get));
  filled = spyOn(templates, "renderTemplateSetting");
  logs = [spyOn(console, "warn"), spyOn(console, "error"), spyOn(console, "log")].map((spy) => spy.mockImplementation(() => {}));
  spies.push(filled, ...logs);
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

test.each(emails)("%s: every declared placeholder gets a value, and a broken stored text does not stop the email", async (key, send) => {
  const def = SETTINGS.flatMap((item) => (item.kind === "template" && item.key === key ? [item] : []))[0]!;
  for (const locale of ["en", "de"]) {
    delete stored[key];
    filled.mockClear();
    const shipped = (await send(locale)).rawHtml;
    const [usedKey, values] = filled.mock.calls[0]!;
    expect(usedKey).toBe(key);
    expect(Object.keys(values).sort()).toEqual([...def.templateVars!].sort());
    expect(shipped).toBe(renderLiquidTemplate(String(def.default), values));
    stored[key] = `Own text {{ APP_NAME }}`;
    expect((await send(locale)).rawHtml).toBe("Own text Cloud");
    for (const broken of ["<p>{{ MAGIC_LNK }}</p>", `{{ APP_NAME[${def.templateVars![0]}] }}`]) {
      stored[key] = broken;
      expect((await send(locale)).rawHtml).toBe(shipped);
    }
  }
  const logged = JSON.stringify(logs.flatMap((log) => log.mock.calls));
  expect(logged).toContain(key);
  for (const secret of secrets) expect(logged).not.toContain(secret);
});
