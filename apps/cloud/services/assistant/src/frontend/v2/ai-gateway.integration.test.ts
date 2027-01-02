import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { createAccess } from "@k2b/cloud/server";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { z } from "zod";
import { useTestAppRegistry } from "../../../../../../../scripts/fixtures/app-registry";
import { uniqueCallerAddress } from "../../../../../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";

// Anna lets a new program use her AI models in the browser, through the real routes and database, and the program's key
// gets an answer from an invented provider until she removes its account.
if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("assistant_ai_gateway");
  afterAll(() => database.drop());
}
await import("../../../../../../../scripts/fixtures/authorization-preload");
const { createCoreApiRouter } = await import("@k2b/cloud/api");
const { aiModelCatalog, createAiOpenAiRoutes } = await import("../../../../../../../scripts/fixtures/code-platform");
const { open, wide } = await import("./AssistantV2.browser.test-fixture");

const MODEL = "invented-model";
const noMail = async () => {
  throw new Error("This test sends no mail");
};
const core = createCoreApiRouter({
  notifications: { sendNewBrowserSignIn: noMail, sendMagicLink: noMail, sendIpaLoginHint: noMail, sendPasswordReset: noMail },
});
const app = new Hono().route("/api/ai/openai/v1", createAiOpenAiRoutes()).route("/api", core.api);

const RowSchema = z.tuple([z.object({ id: z.string() })]);
const addPerson = async (name: string, admin = false) => {
  const [{ id }] = RowSchema.parse(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`gateway-tab-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`,
  );
  return id;
};
/** The invented provider: it says the same to everybody. */
const provide = () => {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "invented", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  return new Response(`${chunk({ role: "assistant", content: "Hello" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("the AI gateway in Gustav's settings, with the real routes", () => {
  useTestAppRegistry(["core"]);
  useTestSettings({ "security.rate_limit_per_second": 1000, "ai.enabled": true, "ai.openai_api_enabled": true });
  let provider: ReturnType<typeof Bun.serve>;
  beforeAll(async () => {
    provider = Bun.serve({ port: 0, fetch: provide });
    const admin = await addPerson("Administrator", true);
    await aiModelCatalog.createProvider(
      { id: MODEL, label: "Invented", type: "vllm", baseUrl: `http://localhost:${provider.port}/v1`, dataBoundary: "private" },
      admin,
    );
    await aiModelCatalog.createModels(
      MODEL,
      [
        {
          id: MODEL,
          label: "Invented model",
          providerModel: "invented",
          capabilities: ["tools"],
          contextWindow: 128_000,
          maxOutputTokens: 4096,
        },
      ],
      admin,
    );
    const balanced = (await aiModelCatalog.assignments()).find(({ slot }) => slot === "balanced");
    await aiModelCatalog.assign("balanced", MODEL, balanced!.revision, admin);
  });
  afterAll(() => provider?.stop(true));

  test("Anna adds a new account in the tab, its key gets an answer, and after she removed it the next request fails", async () => {
    const anna = await addPerson("Anna Example");
    await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.model_access WHERE model_id = ${MODEL})`;
    const access = await createAccess({ principal: { type: "user", userId: anna }, permission: "read" });
    if (!access.ok) throw new Error(access.error.message);
    await sql`INSERT INTO ai.model_access (model_id, access_id) VALUES (${MODEL}, ${access.data.id}::uuid)`;
    const signedIn = { cookie: `session_token=${await createTestSession(anna)}`, "x-forwarded-for": uniqueCallerAddress() };

    const { page, context } = await open(wide, "/app/assistant?prefs=personalization", { open: false, locale: "en" });
    try {
      for (const path of ["**/api/ai/status", "**/api/ai/gateway/access**", "**/api/accounts/entities**", "**/api/me/service-accounts**"])
        await page.route(path, async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          const response = await app.request(`${url.pathname}${url.search}`, {
            method: request.method(),
            headers: { ...signedIn, "content-type": "application/json" },
            body: request.postData() ?? undefined,
          });
          await route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
        });
      await page.getByRole("link", { name: "AI gateway" }).click();
      const connection = page.getByRole("region", { name: "Connection" });
      await connection.getByText("cloud/balanced").waitFor();
      await connection.getByText(MODEL, { exact: true }).waitFor();

      const accounts = page.getByRole("region", { name: "Access", exact: true });
      await accounts.getByText("No service account yet.").waitFor();
      await accounts.getByRole("searchbox").click();
      await accounts.getByRole("button", { name: "New service account" }).click();
      await page.getByRole("textbox", { name: "Name", exact: true }).fill("Dictation app");
      await page.getByRole("button", { name: "Create", exact: true }).click();
      await page.getByText("Dictation app is ready").waitFor();
      const key = (await page.getByText(/^cld_/).first().innerText()).trim();
      await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Close without the key" }).click();

      const chat = async () => {
        const response = await app.request("/api/ai/openai/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
          body: JSON.stringify({ model: "cloud/balanced", messages: [{ role: "user", content: "Hi" }] }),
        });
        const body = await response.json();
        return response.ok ? body.choices[0].message.content : `${response.status} ${body.error.code}`;
      };
      // the account exists and waits in the list: only Save opens the address for its key
      const row = accounts.locator('[data-k2-part="Row"]').filter({ hasText: "Dictation app" });
      await row.waitFor();
      expect(await chat()).toBe("401 invalid_api_key");
      const save = page.getByRole("button", { name: "Save", exact: true });
      await save.click();
      await save.waitFor({ state: "detached" });
      expect(await chat()).toBe("Hello");

      // read again from the server: who is in, and that its program was there
      await page.getByRole("link", { name: "Personalization" }).click();
      await page.getByRole("link", { name: "AI gateway" }).click();
      await row.getByText(/^Last used /).waitFor();
      await row.getByRole("button", { name: "Remove Dictation app" }).click();
      await save.click();
      await page.getByRole("button", { name: "Remove access", exact: true }).click();
      await accounts.getByText("No service account yet.").waitFor();
      expect(await chat()).toBe("401 invalid_api_key");
    } finally {
      await context.close();
    }
  }, 90_000);
});
