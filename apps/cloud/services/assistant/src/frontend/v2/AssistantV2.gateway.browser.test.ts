import { describe, expect, test } from "bun:test";
import type { AiModelClass } from "@k2b/cloud/ai";
import { robotAvatarFromSeed } from "@k2b/cloud/contracts/avatar";
import { renderAvatarSvg } from "@k2b/cloud/shared";
import type { Locator, Page } from "playwright";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { layoutProblems, open, phone, shoot, until, wide } from "./AssistantV2.browser.test-fixture";

// The tab "AI gateway" of Gustav's settings: the address and the model IDs to copy, and the person's service accounts that
// may use the models. The test stands in for the server and holds what it stores; `ai-gateway.integration.test.ts` asks
// the real routes.

type Account = { id: string; name: string };
const account = (index: number, name: string): Account => ({ id: `20000000-0000-4000-8000-0000000000${10 + index}`, name });
const dictation = account(0, "Diktier-App");
const weather = account(1, "Wetterstation");
const website = account(30, "Website-Formular");
const register = account(31, "Kassensystem");

const model = (id: string, label: string) => ({ id, label, description: "", icon: { kind: "mark", text: "AI", color: "0" }, classes: [] });
const CLASSES: AiModelClass[] = ["fast", "balanced", "thorough"];

/** What the server holds. A test changes it between two presses. */
const gatewayOf = (start: { added?: [Account, lastUsedAt: string | null][]; own?: Account[] } = {}) => {
  const own = start.own ?? [dictation, weather, website, register];
  const entryOf = (of: Account, lastUsedAt: string | null) => ({
    id: of.id.replace("20000000", "50000000"),
    principal: { type: "service_account", serviceAccountId: of.id },
    permission: "read",
    createdAt: "2026-11-20T09:00:00.000Z",
    displayName: of.name,
    serviceAccountOwner: "person",
    serviceAccountOwnerName: "Mira Sander",
    lastUsedAt,
  });
  return {
    on: true,
    classes: CLASSES,
    options: [] as ReturnType<typeof model>[],
    own,
    entries: (start.added ?? []).map(([of, lastUsedAt]) => entryOf(of, lastUsedAt)),
    entryOf,
    /** Answers the next request of this kind instead of the server, once. */
    next: {} as Partial<Record<"GET" | "POST" | "DELETE" | "create" | "status", () => Response | Promise<Response>>>,
    writes: [] as string[],
  };
};
type Gateway = ReturnType<typeof gatewayOf>;

const answer = async (gateway: Gateway, url: URL, method: string, body: () => unknown): Promise<Response | undefined> => {
  const instead = async (kind: keyof Gateway["next"]) => {
    const once = gateway.next[kind];
    delete gateway.next[kind];
    return once?.();
  };
  if (url.pathname === "/api/ai/status") {
    const classes = gateway.classes.map((name) => ({ class: name, variantId: "standard" }));
    return (
      (await instead("status")) ??
      Response.json({ status: "ok", classes, options: gateway.options, openaiApi: { enabled: gateway.on }, selection: null })
    );
  }
  if (url.pathname === "/api/ai/gateway/access" && method === "GET")
    return (await instead("GET")) ?? Response.json({ access: gateway.entries });
  if (url.pathname === "/api/ai/gateway/access") {
    const { principal } = body() as { principal: { serviceAccountId: string } };
    gateway.writes.push(`add ${gateway.own.find(({ id }) => id === principal.serviceAccountId)?.name}`);
    const refused = await instead("POST");
    if (refused) return refused;
    const entry = gateway.entryOf(gateway.own.find(({ id }) => id === principal.serviceAccountId)!, null);
    gateway.entries.push(entry);
    return Response.json({ access: entry }, { status: 201 });
  }
  if (url.pathname.startsWith("/api/ai/gateway/access/")) {
    const entry = gateway.entries.find(({ id }) => url.pathname.endsWith(id));
    gateway.writes.push(`remove ${entry?.displayName}`);
    const refused = await instead("DELETE");
    if (refused) return refused;
    gateway.entries = gateway.entries.filter((each) => each !== entry);
    return Response.json({ message: "Removed" });
  }
  if (url.pathname === "/api/accounts/entities" && url.searchParams.get("service_account_owner") === "me") {
    const ids = url.searchParams.get("service_account_ids")?.split(",");
    const without = url.searchParams.get("exclude_service_account_ids")?.split(",") ?? [];
    const found = gateway.own.filter(({ id }) => (!ids || ids.includes(id)) && !without.includes(id));
    return Response.json({
      items: found.map((each) => ({ kind: "service_account", serviceAccount: { ...each, status: "active" } })),
      pagination: { total: found.length },
    });
  }
  if (url.pathname === "/api/me/service-accounts" && method === "POST") {
    const refused = await instead("create");
    if (refused) return refused;
    const { name, access } = body() as { name: string; access: string };
    const created = account(50 + gateway.own.length, name);
    gateway.own.push(created);
    gateway.writes.push(`create ${name} ${access}`);
    const createdAt = "2026-11-26T09:30:00.000Z";
    const key = { id: "60000000-0000-4000-8000-000000000001", expiresAt: null };
    return Response.json(
      {
        account: {
          ...created,
          access,
          avatarHash: null,
          status: "active",
          key: { ...key, createdAt, lastUsedAt: null, state: "active" },
          createdAt,
        },
        key: { ...key, token: "cld_invented-key-for-the-test" },
      },
      { status: 201 },
    );
  }
};

/** The tab in a browser whose server is `gateway`. */
const openGateway = async (view: typeof wide, gateway: Gateway, locale: "de" | "en" = "en") => {
  const opened = await open(view, "/app/assistant?prefs=api-access", { open: false, locale, shell: true });
  const { page } = opened;
  for (const path of ["**/api/ai/status", "**/api/ai/gateway/access**", "**/api/accounts/entities**", "**/api/me/service-accounts**"])
    await page.route(path, async (route) => {
      const request = route.request();
      const response = await answer(gateway, new URL(request.url()), request.method(), () => request.postDataJSON());
      if (!response) return route.fallback();
      await route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
    });
  await page.route("**/api/accounts/users/*/avatar", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: renderAvatarSvg(robotAvatarFromSeed(route.request().url())) }),
  );
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => void Reflect.set(window, "__copied", text) },
    }),
  );
  await page.reload();
  await page.waitForSelector('body[data-ready="true"]');
  const access = page.getByRole("region", { name: locale === "de" ? "Zugriff" : "Access", exact: true });
  const row = (of: Account) => access.locator('[data-k2-part="Row"]').filter({ hasText: of.name });
  const field = access.getByRole("searchbox");
  return {
    ...opened,
    access,
    row,
    field,
    save: () => page.getByRole("button", { name: "Save", exact: true }),
    again: () => page.getByRole("button", { name: "Try again", exact: true }),
  };
};
const focusedName = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim());
const unavailable = () => Response.json({ message: "Unavailable" }, { status: 503 });

describe("the AI gateway in Gustav's settings", () => {
  test("the address and every model ID stand there to copy, and a screen reader hears that it worked", async () => {
    const gateway = gatewayOf();
    gateway.options = [model("qwen-small", "Qwen small")];
    const { page, context, errors } = await openGateway(wide, gateway);
    try {
      const connection = page.getByRole("region", { name: "Connection" });
      await connection.getByText("qwen-small").waitFor();
      expect(await connection.locator("dt").allInnerTexts()).toEqual(["Address", "Light", "Balanced", "Thorough", "Qwen small"]);
      for (const [label, value] of [
        ["Address", "https://cloud.example.test/api/ai/openai/v1"],
        ["Thorough", "cloud/thorough"],
        ["Qwen small", "qwen-small"],
      ] as const) {
        await connection.getByRole("button", { name: `Copy: ${label}` }).press("Enter");
        await page.getByRole("status").getByText(`Copied: ${label}`).waitFor({ state: "attached" });
        expect(await page.evaluate(() => Reflect.get(window, "__copied"))).toBe(value);
      }
      gateway.classes = [];
      gateway.options = [];
      await page.reload();
      await page.getByText("An administrator has to give you access to an AI model first.").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("with the keyboard alone an account is added and another one removed, and both wait for Save", async () => {
    const gateway = gatewayOf({
      added: [
        [dictation, "2026-11-26T07:12:00.000Z"],
        [weather, null],
      ],
    });
    const { page, context, errors, unanswered, access, row, field, save } = await openGateway(wide, gateway);
    try {
      await row(dictation).getByText("Last used today at 08:12").waitFor();
      await row(weather).getByText("Never used").waitFor();
      await shoot(page, "ai-gateway");

      await field.focus();
      const offered = access.getByRole("list", { name: "Your service accounts" });
      await offered.getByText(register.name).waitFor();
      // what counts already is not offered again
      expect(await offered.locator('[data-k2-part="Row"]').count()).toBe(2);
      await shoot(page, "ai-gateway-add");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await row(website).getByText("New", { exact: true }).waitFor();
      await row(weather).getByRole("button", { name: "Remove Wetterstation" }).press("Enter");
      await row(weather).getByText("Will be removed").waitFor();
      expect(await focusedName(page)).toBe("Undo");
      expect(gateway.writes).toEqual([]);

      await save().press("Enter");
      await page.getByRole("button", { name: "Remove access", exact: true }).press("Enter");
      await row(weather).waitFor({ state: "detached" });
      await row(website).getByText("Never used").waitFor();
      await save().waitFor({ state: "detached" });
      expect(gateway.writes.toSorted()).toEqual(["add Website-Formular", "remove Wetterstation"]);
      expect(errors).toEqual([]);
      expect(unanswered).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a new service account shows its key once and gets access with Save, also after the server failed first", async () => {
    const gateway = gatewayOf({ own: [] });
    const { page, context, errors, access, field, save } = await openGateway(wide, gateway);
    try {
      await access.getByText("No service account yet.").waitFor();
      await field.click();
      await access.getByRole("button", { name: "New service account" }).click();
      const name = page.getByRole("textbox", { name: "Name", exact: true });
      const create = page.getByRole("button", { name: "Create", exact: true });
      await name.fill("Diktier-App");
      gateway.next.create = unavailable;
      await create.click();
      await until(() => gateway.next.create === undefined);
      await create.and(page.locator(":enabled")).waitFor();
      expect(await name.inputValue()).toBe("Diktier-App");
      await create.click();
      await page.getByText("cld_invented-key-for-the-test").waitFor();
      await page.getByRole("dialog").getByRole("button", { name: "Copy" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Done", exact: true }).click();

      await access.getByText("Diktier-App").waitFor();
      expect(gateway.writes).toEqual(["create Diktier-App own"]);
      await save().click();
      await access.getByText("Never used").waitFor();
      expect(gateway.writes).toEqual(["create Diktier-App own", "add Diktier-App"]);
      expect(await page.getByText("cld_invented-key-for-the-test").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a list, an addition and a removal that fail say so where they belong, and work the next time", async () => {
    const gateway = gatewayOf({ added: [[dictation, null]] });
    gateway.next.GET = unavailable;
    const { page, context, access, row, field, save, again } = await openGateway(wide, gateway);
    try {
      await access.getByRole("button", { name: "Retry" }).click();
      await row(dictation).waitFor();

      // a slow server: the change stays in sight, and a second press sends nothing
      const slow = Promise.withResolvers<Response>();
      gateway.next.POST = () => slow.promise;
      await field.click();
      await access.getByRole("button", { name: website.name }).click();
      await save().click();
      await until(() => gateway.writes.length === 1);
      expect(await row(website).getByRole("button", { name: "Remove Website-Formular" }).isDisabled()).toBe(true);
      slow.resolve(Response.json({ code: "ACCOUNT_NOT_AVAILABLE", message: "You cannot add this service account." }, { status: 403 }));
      await row(website).getByText("You cannot add this service account.").waitFor();
      await again().click();
      await row(website).getByText("Never used").waitFor();

      gateway.next.DELETE = unavailable;
      await row(dictation).getByRole("button", { name: "Remove Diktier-App" }).click();
      const removeWith = async (button: Locator) => {
        await button.click();
        await page.getByRole("button", { name: "Remove access", exact: true }).click();
      };
      await removeWith(save());
      await row(dictation).getByText("The service account could not be removed.").waitFor();
      await removeWith(again());
      await row(dictation).waitFor({ state: "detached" });
      expect(gateway.writes).toEqual(["add Website-Formular", "add Website-Formular", "remove Diktier-App", "remove Diktier-App"]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a gateway that is switched off meanwhile says so, saves nothing and keeps the change until it is back", async () => {
    const gateway = gatewayOf();
    const { page, context, access, row, field, save, again } = await openGateway(wide, gateway);
    try {
      await access.getByText("No service account yet.").waitFor();
      await field.click();
      await access.getByRole("button", { name: website.name }).click();
      gateway.on = false;
      await save().click();
      const off = page.getByText("The AI gateway is switched off.");
      const check = page.getByRole("button", { name: "Check again" });
      await check.waitFor();
      expect(await off.count()).toBeGreaterThan(0);
      expect(await access.count()).toBe(0);

      gateway.next.status = unavailable;
      await check.click();
      await page.getByText("The AI gateway could not be read.").waitFor();
      gateway.on = true;
      await page.getByRole("button", { name: "Retry" }).click();
      await row(website).getByText("New", { exact: true }).waitFor();
      expect(gateway.writes).toEqual([]);
      await again().click();
      await row(website).getByText("Never used").waitFor();
      expect(gateway.writes).toEqual(["add Website-Formular"]);

      // off while the list was read for the first time: the check brings the list too
      gateway.on = false;
      await page.reload();
      await check.waitFor();
      gateway.on = true;
      await check.click();
      await row(website).getByText("Never used").waitFor();
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Back and the sidebar ask before they lose an open change, also while it is being saved", async () => {
    const gateway = gatewayOf({ added: [[dictation, null]] });
    const { page, context, errors, access, row, save } = await openGateway(wide, gateway);
    try {
      const settingsTab = (name: string) => page.getByRole("navigation", { name: "Gustav settings" }).getByRole("link", { name });
      await settingsTab("Personalization").click();
      await access.waitFor({ state: "detached" });
      await settingsTab("AI gateway").click();
      const remove = row(dictation).getByRole("button", { name: "Remove Diktier-App" });
      await remove.click();

      const question = page.getByRole("alertdialog");
      const stay = async (open: Locator = row(dictation).getByText("Will be removed")) => {
        await question.getByText("Unsaved changes will be lost.").waitFor();
        await question.getByRole("button", { name: "Cancel" }).click();
        await question.waitFor({ state: "detached" });
        await open.waitFor();
        expect(new URL(page.url()).searchParams.get("prefs")).toBe("api-access");
      };
      const back = () => page.evaluate(() => window.history.back());
      const waiting = page.getByRole("link", { name: "Waiting for you" });
      await back();
      await stay();
      await waiting.click();
      await stay();

      const slow = Promise.withResolvers<Response>();
      gateway.next.status = () => slow.promise;
      await save().click();
      await page.getByRole("button", { name: "Remove access", exact: true }).click();
      await until(() => gateway.next.status === undefined);
      await back();
      await stay();
      expect(gateway.writes).toEqual([]);
      slow.resolve(Response.json({ status: "ok", classes: [], options: [], openaiApi: { enabled: true }, selection: null }));
      await row(dictation).waitFor({ state: "detached" });
      expect(gateway.writes).toEqual(["remove Diktier-App"]);

      // without an open change nothing asks; with one, "Discard" leaves and changes nothing
      await access.getByRole("searchbox").click();
      await access.getByRole("button", { name: website.name }).click();
      await waiting.click();
      await question.getByRole("button", { name: "Discard" }).click();
      await access.waitFor({ state: "detached" });
      expect(new URL(page.url()).searchParams.get("approvals")).toBe("1");
      await back();
      await access.getByText("No service account yet.").waitFor();
      await back();
      await access.waitFor({ state: "detached" });
      expect(await question.count()).toBe(0);
      expect(gateway.writes).toEqual(["remove Diktier-App"]);

      // the command "New chat" asks too: behind the settings is a chat of a Project, which gets the new one
      await page.getByRole("link", { name: "Rechnung 2026-118 prüfen" }).first().click();
      await page.waitForURL(/conversation=Tod003/);
      await page.getByRole("button", { name: "Personalize" }).click();
      await settingsTab("AI gateway").click();
      await access.getByRole("searchbox").click();
      await access.getByRole("button", { name: website.name }).click();
      await page.keyboard.press("Control+Alt+n");
      await stay(row(website).getByText("New", { exact: true }));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("390: many models and accounts with long names fit, and a tap adds and removes", async () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      account(index, `Diktier-App für die Werkstatt und das Büro in der Lindenstraße ${index + 1}`),
    );
    const gateway = gatewayOf({ own: [...many, website], added: many.map((each) => [each, null]) });
    gateway.options = Array.from({ length: 10 }, (_, index) =>
      model(
        `anbieter-mit-langem-namen/modell-fuer-lange-texte-${index + 1}-2026-11-preview`,
        `Modell für lange Texte und Tabellen ${index + 1}`,
      ),
    );
    const { page, context, errors, access, row, field } = await openGateway(phone, gateway, "de");
    try {
      await access.getByRole("button", { name: /12 anzeigen/ }).click();
      expect(await access.locator('[data-k2-part="Row"]').count()).toBe(12);
      await settled(page);
      expect(await layoutProblems(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

      await field.tap();
      await access.getByRole("button", { name: website.name }).tap();
      const remove = row(website).getByRole("button", { name: "Website-Formular entfernen" });
      await remove.tap();
      await row(website).waitFor({ state: "detached" });
      expect(errors).toEqual([]);

      gateway.options = [];
      gateway.own = [dictation, weather, website, register];
      gateway.entries = [gateway.entryOf(dictation, "2026-11-26T07:12:00.000Z"), gateway.entryOf(weather, null)];
      await page.reload();
      await row(weather).waitFor();
      await settled(page);
      await shoot(page, "390-ai-gateway");
    } finally {
      await context.close();
    }
  }, 60_000);
});
