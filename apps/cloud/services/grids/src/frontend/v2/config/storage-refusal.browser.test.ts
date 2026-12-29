import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import type { SchemaPreview } from "../../../engine/schema-change";
import type { V2TableConfig } from "../../../v2/tables";
import { WERKSTATT_BASE } from "../_fixtures/bases";
import { TABLE_CONFIGS } from "../_fixtures/werkstatt";
import { v2Messages } from "../messages";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  origin,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

/** The customers' fields served from the API: what the dry run is asked, what the change sends, and what it answers. */
const serveFields = async (
  tab: Page,
  on: { preview?: () => Promise<void>; save?: (fields: { id: string; name: string }[]) => Promise<V2TableConfig> },
) => {
  const config = TABLE_CONFIGS.kunden!;
  const stored: V2TableConfig = { ...config, recordName: config.recordName, finalised: null, baseSize: config.size, versions: [] };
  await tab.routeWebSocket("**/api/grids/live", () => {});
  await tab.route(`${origin}/api/grids/bases/**`, async (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname.endsWith("/fields/preview")) {
      await on.preview?.();
      const preview: SchemaPreview = {
        version: config.schemaVersion + 1,
        steps: [],
        destructive: false,
        blocked: [],
        trashed: [],
        trashReferences: [],
        references: [],
        conversions: [],
        violations: [],
        duplicates: [],
      };
      return route.fulfill({ json: { issues: [], preview } });
    }
    if (request.method() === "PUT" && on.save) return route.fulfill({ json: await on.save(request.postDataJSON().fields) });
    return route.fulfill({ json: stored });
  });
  return stored;
};

test("an edit made while the dry run runs asks for a new preview; nothing unchecked can be saved", async () => {
  const answer = Promise.withResolvers<void>();
  const { context, tab, errors } = await openV2(wide, "/app/grids/werkstatt/kunden/konfiguration?field=name&live=1", async (tab) => {
    await serveFields(tab, { preview: () => answer.promise });
  });
  try {
    const name = tab.getByRole("textbox", { name: "Name", exact: true });
    const unsaved = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
    await name.fill("Kundenname");
    await Promise.all([tab.waitForRequest("**/fields/preview"), unsaved.getByRole("button", { name: "Vorschau" }).click()]);
    await name.fill("Firma");
    answer.resolve();
    await tab
      .locator('[data-k2-part="Toast"]')
      .getByText(v2Messages.resolve(["de"]).t.checkAgain, { exact: true })
      .waitFor();
    expect(await tab.getByRole("dialog").count()).toBe(0);
    expect(await name.inputValue()).toBe("Firma");
    // the next preview is about what stands there now
    await unsaved.getByRole("button", { name: "Vorschau" }).click();
    await tab.getByRole("dialog", { name: "„Name“ heißt jetzt „Firma“" }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    answer.resolve();
    await context.close();
  }
}, 60_000);

test("a change holds its dialog until the base answers, and a new field stays once, under its lasting id", async () => {
  const sent: string[][] = [];
  const answer = Promise.withResolvers<void>();
  const { context, tab, errors } = await openV2(wide, "/app/grids/werkstatt/kunden/konfiguration?live=1", async (tab) => {
    const stored = await serveFields(tab, {
      save: async (fields) => {
        sent.push(fields.map((field) => field.name));
        await answer.promise;
        return {
          ...stored,
          schemaVersion: stored.schemaVersion + 1,
          fields: [...stored.fields, { id: "neues_feld", name: "Neues Feld", type: "date" }],
          versions: [
            {
              version: stored.schemaVersion + 1,
              at: "2026-11-30T09:15:00.000Z",
              by: { id: "account:fictional", kind: "user", name: "Anna Roth" },
              steps: [],
              backup: false,
            },
          ],
        };
      },
    });
  });
  try {
    const rows = tab.getByRole("list", { name: "Felder" }).getByRole("listitem");
    const before = await rows.count();
    await tab.getByRole("button", { name: "Feld", exact: true }).click();
    await tab.getByRole("menuitem", { name: "Datum" }).click();
    const unsaved = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
    await unsaved.getByRole("button", { name: "Vorschau" }).click();
    const dialog = tab.getByRole("dialog", { name: "Neues Feld „Neues Feld“" });
    await dialog.getByRole("button", { name: "Ändern", exact: true }).click();
    await tab.waitForFunction(() => document.querySelector('[role=dialog] [aria-busy="true"]'));
    await tab.keyboard.press("Escape");
    expect(await dialog.getByRole("button", { name: "Abbrechen" }).isDisabled()).toBe(true);
    answer.resolve();
    await dialog.waitFor({ state: "detached" });
    await tab.locator('[data-k2-part="Toast"]').getByText("Version 5 gespeichert").waitFor();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Neues Feld");
    // the draft's own id is gone with the save: no second field, nothing unsaved
    await unsaved.waitFor({ state: "detached" });
    expect(await rows.count()).toBe(before + 1);
    // the base made no backup, so the toast offers no way back that is none
    expect(await tab.locator(".k2-toast").getByRole("button", { name: "Rückgängig" }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    answer.resolve();
    await context.close();
  }
}, 60_000);

test("the base's live read of a change that comes before the change's own answer leaves the new field once", async () => {
  const answer = Promise.withResolvers<void>();
  const follow = Promise.withResolvers<() => void>();
  let config = TABLE_CONFIGS.kunden!.fields;
  const made = { id: "neues_feld", name: "Neues Feld", type: "date" } as const;
  const { context, tab, errors } = await openV2(wide, "/app/grids/werkstatt/kunden/konfiguration?live=1", async (tab) => {
    const table = TABLE_CONFIGS.kunden!;
    const stored = (): V2TableConfig => ({
      ...table,
      schemaVersion: table.schemaVersion + (config === table.fields ? 0 : 1),
      fields: config,
      recordName: table.recordName,
      finalised: null,
      baseSize: table.size,
      versions: [],
    });
    await serveFields(tab, {});
    await tab.routeWebSocket("**/api/grids/live", (route) =>
      route.onMessage((raw) => {
        const value = JSON.parse(String(raw));
        if (value.t !== "sub") return;
        route.send(JSON.stringify({ t: "ready", id: value.id, cursor: "0" }));
        follow.resolve(() =>
          route.send(
            JSON.stringify({ t: "event", id: value.id, cursor: "1", data: { type: "schema.changed", version: table.schemaVersion + 1 } }),
          ),
        );
      }),
    );
    await tab.route(
      (url) => url.pathname === "/api/grids/bases/werkstatt",
      (route) => route.fulfill({ json: WERKSTATT_BASE }),
    );
    await tab.route(`${origin}/api/grids/bases/*/tables/kunden**`, async (route) => {
      if (route.request().method() === "PUT") {
        // the base has the change and tells everyone; only the answer to the person who made it is slow
        config = [...table.fields, made];
        (await follow.promise)();
        await answer.promise;
      } else if (route.request().method() !== "GET") return route.fallback();
      return route.fulfill({ json: stored() });
    });
  });
  try {
    const rows = tab.getByRole("list", { name: "Felder" }).getByRole("listitem");
    const before = await rows.count();
    await tab.getByRole("button", { name: "Feld", exact: true }).click();
    await tab.getByRole("menuitem", { name: "Datum" }).click();
    const unsaved = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
    await unsaved.getByRole("button", { name: "Vorschau" }).click();
    const dialog = tab.getByRole("dialog", { name: "Neues Feld „Neues Feld“" });
    const read = tab.waitForResponse(
      (response) => response.request().method() === "GET" && new URL(response.url()).pathname.endsWith("/tables/kunden"),
    );
    await dialog.getByRole("button", { name: "Ändern", exact: true }).click();
    await read;
    await settled(tab);
    answer.resolve();
    await tab.locator('[data-k2-part="Toast"]').getByText("Version 5 gespeichert").waitFor();
    await dialog.waitFor({ state: "detached" });
    // the draft's own field is the stored one: it stands there once, and nothing is left to save
    await unsaved.waitFor({ state: "detached" });
    expect(await rows.count()).toBe(before + 1);
    expect(errors).toEqual([]);
  } finally {
    answer.resolve();
    await context.close();
  }
}, 60_000);

test("storage refusals preserve the field draft and show the recovery action at desktop and phone widths", async () => {
  const config = TABLE_CONFIGS.kunden!;
  const stored: V2TableConfig = { ...config, recordName: config.recordName, finalised: null, baseSize: config.size, versions: [] };
  const preview: SchemaPreview = {
    version: config.schemaVersion + 1,
    steps: [],
    destructive: false,
    blocked: [],
    trashed: [],
    trashReferences: [],
    references: [],
    conversions: [],
    violations: [],
    duplicates: [],
  };
  const words = v2Messages.resolve(["de"]).t;
  for (const [code, message, motif] of [
    ["BASE_STORAGE_QUOTA", words.storageQuota, "storage-quota"],
    ["BASE_BACKUP_CAPACITY", words.backupCapacity, "working-capacity"],
  ] as const) {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, "/app/grids/werkstatt/kunden/konfiguration?field=name&live=1", async (tab) => {
        await tab.routeWebSocket("**/api/grids/live", (route) =>
          route.onMessage((raw) => {
            const message = JSON.parse(String(raw));
            if (message.t === "sub") route.send(JSON.stringify({ t: "ready", id: message.id, cursor: "0" }));
          }),
        );
        await tab.route(`${origin}/api/grids/bases/**`, (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path.endsWith("/fields/preview")) return route.fulfill({ json: { issues: [], preview } });
          if (route.request().method() === "PUT") return route.fulfill({ status: 409, json: { code } });
          return route.fulfill({ json: stored });
        });
      });
      try {
        if (view === wide) {
          await tab.getByRole("textbox", { name: "Name", exact: true }).fill("Kundenname");
          await tab.getByRole("region", { name: "Ungespeicherte Änderungen" }).getByRole("button", { name: "Vorschau" }).click();
          const dialog = tab.getByRole("dialog", { name: /Kundenname/ });
          await dialog.getByRole("button", { name: "Ändern", exact: true }).click();
          await tab.locator('[data-k2-part="Toast"]').getByText(message, { exact: true }).waitFor();
          expect(await tab.getByRole("textbox", { name: "Name", exact: true }).inputValue()).toBe("Kundenname");
        } else {
          await tab.getByRole("heading", { name: "Tabellen richtest du am Computer ein" }).waitFor();
        }
        await settled(tab);
        await shoot(tab, `${motif}-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }
}, 120_000);

test("restore destruction barriers explain the durable result and keep the field draft", async () => {
  const config = TABLE_CONFIGS.kunden!;
  const stored: V2TableConfig = {
    ...config,
    recordName: config.recordName,
    finalised: null,
    baseSize: config.size,
    versions: [
      {
        version: config.schemaVersion,
        at: "2026-11-30T09:15:00.000Z",
        by: { id: "account:fictional", kind: "user", name: "Anna Roth" },
        steps: [{ kind: "edit_rules" }],
        backup: true,
      },
    ],
  };
  const words = v2Messages.resolve(["de"]).t;
  for (const [code, message, motif] of [
    ["RESTORE_CONTENT_DESTROYED", words.restoreContentDestroyed, "restore-destroyed"],
    ["RESTORE_DESTRUCTION_PENDING", words.restoreDestructionPending, "restore-pending"],
    ["RESTORE_DESTRUCTION_UNKNOWN", words.restoreDestructionUnknown, "restore-unknown"],
  ] as const) {
    for (const view of [wide, phone]) {
      const refresh = Promise.withResolvers<() => void>();
      const { context, tab, errors } = await openV2(view, "/app/grids/werkstatt/kunden/konfiguration?field=name&live=1", async (tab) => {
        await tab.routeWebSocket("**/api/grids/live", (route) =>
          route.onMessage((raw) => {
            const value = JSON.parse(String(raw));
            if (value.t === "sub") {
              route.send(JSON.stringify({ t: "ready", id: value.id, cursor: "0" }));
              refresh.resolve(() =>
                route.send(JSON.stringify({ t: "event", id: value.id, cursor: "1", data: { type: "schema.changed", version: 99 } })),
              );
            }
          }),
        );
        await tab.route(`${origin}/api/grids/bases/**`, (route) => {
          if (new URL(route.request().url()).pathname.endsWith("/restore")) return route.fulfill({ status: 409, json: { code } });
          return route.fulfill({ json: stored });
        });
      });
      try {
        if (view === wide) {
          (await refresh.promise)();
          await tab.getByRole("textbox", { name: "Name", exact: true }).fill("Kundenname");
          await tab.getByRole("button", { name: "Versionen", exact: true }).click();
          const versions = tab.getByRole("dialog", { name: "Versionen von Kunden" });
          await versions.getByRole("button", { name: "Sicherung zurückholen" }).first().click();
          await tab
            .getByRole("alertdialog", { name: /Sicherung vor Version/ })
            .getByRole("button", { name: "Zurückholen", exact: true })
            .click();
          await tab.locator('[data-k2-part="Toast"]').getByText(message, { exact: true }).waitFor();
          expect(await tab.getByRole("textbox", { name: "Name", exact: true }).inputValue()).toBe("Kundenname");
          expect(await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(0);
        } else {
          await tab.getByRole("heading", { name: "Tabellen richtest du am Computer ein" }).waitFor();
        }
        await settled(tab);
        await shoot(tab, `${motif}-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }
}, 120_000);
