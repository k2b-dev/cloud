import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { sql } from "@k2b/cloud";
import type { AuthContext } from "@k2b/cloud/server";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { z } from "zod";
import { newShortId } from "@/lib/short-id";
import { launchHookMs } from "../../../../../../../../../packages/ui/test/browser";
import { watchWindows } from "../../../../../../../../../packages/ui/test/windows";
import { uniqueCallerAddress } from "../../../../../../../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../../../../scripts/fixtures/test-infra";
import { createScreenBrowser, wide } from "../../../../../test/v2-screen-browser";

// Anna shares a Space with a new service account of her own, in the browser and through the real routes and database.
if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("spaces_own_account_dialog");
  afterAll(() => database.drop());
}
await import("../../../../../../../../../scripts/fixtures/authorization-preload");
const { default: spacesApi } = await import("@/api");
const { createCoreApiRouter } = await import("@k2b/cloud/api");

const noMail = async () => {
  throw new Error("This test sends no mail");
};
const core = createCoreApiRouter({
  notifications: { sendNewBrowserSignIn: noMail, sendMagicLink: noMail, sendIpaLoginHint: noMail, sendPasswordReset: noMail },
});
const app = new Hono<AuthContext>().route("/api/spaces", spacesApi).route("/api", core.api);
const screen = createScreenBrowser(resolve(import.meta.dir, "settings.browser-harness.tsx"));

const RowSchema = z.tuple([z.object({ id: z.string() })]);
const addPerson = async (name: string, spaceId: string) => {
  const [{ id }] = RowSchema.parse(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
      VALUES (${`own-dialog-${crypto.randomUUID()}`}, 'local', 'user', ${name}) RETURNING id`,
  );
  const [access] = RowSchema.parse(await sql`INSERT INTO auth.access (user_id, permission) VALUES (${id}::uuid, 'admin') RETURNING id`);
  await sql`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${spaceId}::uuid, ${access.id}::uuid)`;
  return { cookie: `session_token=${await createTestSession(id)}`, "x-forwarded-for": uniqueCallerAddress() };
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("a new service account from the settings of a Space", () => {
  beforeAll(screen.start, launchHookMs);
  afterAll(screen.stop);

  test("Anna creates it, saves, and its key opens the Space with the chosen level; Ben never finds it", async () => {
    const shortId = newShortId();
    const [space] = RowSchema.parse(await sql`INSERT INTO spaces.spaces (short_id, name) VALUES (${shortId}, 'Harbour') RETURNING id`);
    const anna = await addPerson("Anna Example", space.id);
    const ben = await addPerson("Ben Example", space.id);
    const as = (headers: Record<string, string>, method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { ...headers, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const foundBy = async (person: Record<string, string>) =>
      JSON.stringify(
        await Promise.all(
          ["search=Harbour", "service_account_owner=me"].map(async (query) =>
            (await as(person, "GET", `/api/accounts/entities?kinds=service_account&${query}`)).json(),
          ),
        ),
      );

    // the page of the harness stands for the real Space, and Anna's browser asks the real routes
    const { context, tab } = await screen.open(wide, "/app/spaces/Space1/settings?tab=access", {
      pages: ["/app/spaces/Space1/settings"],
      state: "stored",
      api: (url, route) => {
        const request = route.request();
        return app.request(`${url.pathname.replace("Space1", shortId)}${url.search}`, {
          method: request.method(),
          headers: { ...anna, "content-type": "application/json" },
          body: request.postData() ?? undefined,
        });
      },
    });
    try {
      const mostWindows = await watchWindows(tab);
      await tab.getByText("Ben Example").waitFor();
      await tab.getByRole("button", { name: /^as View/ }).click();
      await tab.getByRole("menuitemradio", { name: /^Edit/ }).click();
      await tab.getByRole("searchbox", { name: "Add a person, group, service account or handle" }).click();
      await tab.getByRole("button", { name: "New service account" }).click();
      await tab.getByRole("textbox", { name: "Name", exact: true }).fill("Harbour scale");
      await tab.getByRole("button", { name: "Create", exact: true }).click();
      await tab.getByText("Harbour scale is ready").waitFor();
      const key = await tab.getByText(/^cld_/).first().innerText();
      const program = { authorization: `Bearer ${key.trim()}`, "x-forwarded-for": uniqueCallerAddress() };
      await tab.getByRole("button", { name: "Done" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Close without the key" }).click();

      // the account exists and waits in the list: nothing is shared before Save
      await tab.getByText("Harbour scale").waitFor();
      expect((await as(program, "GET", `/api/spaces/${shortId}`)).ok).toBe(false);
      expect(await foundBy(anna)).toContain("Harbour scale");
      expect(await foundBy(ben)).not.toContain("Harbour scale");

      await tab.getByRole("button", { name: "Save", exact: true }).click();
      await tab.getByRole("button", { name: "Save", exact: true }).waitFor({ state: "detached" });
      expect((await as(program, "GET", `/api/spaces/${shortId}`)).status).toBe(200);
      expect((await as(program, "PATCH", `/api/spaces/${shortId}`, { description: "Weighed" })).status).toBe(200);
      expect((await as(program, "GET", `/api/spaces/${shortId}/access`)).status).toBe(403);
      // Ben reads in the list whose account it is, and still finds it nowhere
      expect(await (await as(ben, "GET", `/api/spaces/${shortId}/access`)).json()).toContainEqual(
        expect.objectContaining({ displayName: "Harbour scale", permission: "write", serviceAccountOwnerName: "Anna Example" }),
      );
      expect(await foundBy(ben)).not.toContain("Harbour scale");
      expect(await mostWindows()).toBe(1);
    } finally {
      await context.close();
    }
  }, 90_000);
});
