import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { redis, sql } from "../runtime/clients";
import type { AuthContext } from "../server";
import { settingsService } from "../services";
import { session } from "../services/session";
import { buildProjectedUser } from "../services/session/user";
import * as settings from "../services/settings";
import { encryptValue } from "../services/settings/crypto";
import { registerSettings } from "../services/settings/defaults";
import { renderTemplateSetting } from "../services/settings/templates";
import routes from "./admin-core-settings";
import { createSettingsOpsRoutes } from "./settings-ops";

if (testInfra.database && testInfra.valkey) {
  const database = await useMigratedDatabase("template_settings");
  afterAll(async () => {
    await settings.remove(key);
    await database.drop();
  });
}
const suite = suiteFor("database", "valkey");
// A template of its own, so that no other test that reads the templates of Cloud sees this one.
const key = `test.template_${crypto.randomUUID().replaceAll("-", "")}`;
const broken = "<p>{{ MAGIC_LNK }}</p>";
registerSettings([
  {
    key,
    kind: "template",
    default: "<p>{{ TOKEN }}</p>",
    description: "Test only.",
    label: "Template probe",
    group: "test",
    templateVars: ["TOKEN", "APP_NAME"],
  },
]);
const user = buildProjectedUser({ id: "00000000-0000-4000-8000-000000000003", provider: "local", profile: "user", effective_admin: true });
// The settings route that every application mounts, for an administrator whom the application has signed in.
const applicationSettings = new Hono<AuthContext>()
  .use("*", async (c, next) => {
    c.set("user", user);
    await next();
  })
  .route("/", createSettingsOpsRoutes([key]));
const words = {
  en: "This template does not know {{ MAGIC_LNK }}. It knows: {{ TOKEN }}, {{ APP_NAME }}.",
  de: "Diese Vorlage kennt {{ MAGIC_LNK }} nicht. Sie kennt: {{ TOKEN }}, {{ APP_NAME }}.",
};

suite("templates with a placeholder they do not know", () => {
  const restores: { mockRestore(): void }[] = [];
  const row = async () =>
    (await sql<{ value: string; updated_at: Date }[]>`SELECT value, updated_at FROM settings.entries WHERE key = ${key}`)[0];
  beforeEach(async () => {
    await settings.remove(key);
    restores.push(
      spyOn(session, "authenticateRequest").mockResolvedValue({
        user,
        data: { userId: user.id, sid: "test", authEpoch: 0, kind: "web", expiresAt: "2099-01-01T00:00:00.000Z" },
      }),
    );
  });
  afterEach(() => {
    for (const spy of restores.splice(0)) spy.mockRestore();
  });
  const put = (app: Pick<Hono<AuthContext>, "request">, path: string, body: unknown, locale: string) =>
    app.request(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "Accept-Language": locale, Cookie: "session_token=test" },
      body: JSON.stringify(body),
    });

  // The settings page and `cld admin settings set` save through this route.
  test.each(["en", "de"] as const)("the settings API refuses them at their field (%s)", async (locale) => {
    const response = await put(routes, "/", { updates: { [key]: broken } }, locale);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      message: locale === "de" ? "Ungültige Werte." : "Invalid values.",
      errors: { [key]: words[locale] },
    });
    expect(await row()).toBeUndefined();
  });

  test.each(["en", "de"] as const)("the settings of an application refuse them (%s)", async (locale) => {
    const response = await put(applicationSettings, `/${key}`, { value: broken }, locale);
    expect(response.status).toBe(400);
    expect((await response.json()).message).toContain(words[locale]);
    expect(await row()).toBeUndefined();
  });

  test("the service and the store refuse them", async () => {
    const result = await settingsService.entry.update({ key, value: broken });
    expect(result.ok ? null : result.error.message).toContain(words.en);
    await expect(settings.set(key, broken)).rejects.toThrow(`Template probe: ${words.en}`);
    expect(await row()).toBeUndefined();
  });

  test("a valid template is saved", async () => {
    expect((await put(routes, "/", { updates: { [key]: "{{ APP_NAME }}: {{ TOKEN }}" } }, "en")).status).toBe(204);
    expect(await settings.get<string>(key)).toBe("{{ APP_NAME }}: {{ TOKEN }}");
    expect((await settings.getAll("en")).find((entry) => entry.key === key)?.templateProblem).toBeUndefined();
  });

  test("one that was stored before is explained, and stays as it is", async () => {
    const stamp = "2026-01-02T03:04:05.000Z";
    const ciphertext = await encryptValue(broken);
    await sql`INSERT INTO settings.entries (key, value, updated_at) VALUES (${key}, ${ciphertext}, ${stamp}::timestamptz)`;
    await redis.del(`settings:${key}`);
    for (const locale of ["en", "de"] as const) {
      const entry = (await settings.getAll(locale)).find((item) => item.key === key)!;
      expect(entry).toMatchObject({ value: broken, isCustom: true, unreadable: false, templateProblem: words[locale] });
    }
    const values = { TOKEN: "482913", APP_NAME: "Cloud" };
    expect(await renderTemplateSetting(key, values)).toBe("<p>482913</p>");
    // Saving another value of the page does not touch it, and saving it again unchanged is refused.
    expect((await put(routes, "/", { updates: { [key]: broken } }, "en")).status).toBe(400);
    const after = await row();
    expect(after?.value).toBe(ciphertext);
    expect(after?.updated_at.toISOString()).toBe(stamp);
  });
});
