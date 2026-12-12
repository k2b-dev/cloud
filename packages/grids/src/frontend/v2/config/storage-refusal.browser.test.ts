import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchHookMs, settled } from "../../../../../ui/test/browser";
import type { SchemaPreview } from "../../../engine/schema-change";
import type { V2TableConfig } from "../../../v2/tables";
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

test("edits made while checking invalidate the preview", async () => {
  const check = Promise.withResolvers<void>();
  const { context, tab } = await openV2(wide, "/app/grids/werkstatt/kunden/konfiguration?field=name&live=1", async (tab) => {
    await tab.routeWebSocket("**/api/grids/live", () => {});
    await tab.route("**/fields/preview", async (route) => {
      await check.promise;
      await route.fulfill({
        json: {
          issues: [],
          preview: {
            destructive: false,
            blocked: [],
            conversions: [],
            references: [],
            trashReferences: [],
            violations: [],
            duplicates: [],
          },
        },
      });
    });
  });
  try {
    const name = tab.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Kundenname");
    await Promise.all([tab.waitForRequest("**/fields/preview"), tab.getByRole("button", { name: "Vorschau" }).click()]);
    await name.fill("Firma");
    check.resolve();
    await tab.getByText(v2Messages.resolve(["de"]).t.checkAgain, { exact: true }).waitFor();
    expect(await tab.getByRole("dialog").count()).toBe(0);
    expect(await name.inputValue()).toBe("Firma");
  } finally {
    check.resolve();
    await context.close();
  }
}, 60000);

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
          await tab.getByText(message, { exact: true }).waitFor();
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
          await tab.getByText(message, { exact: true }).waitFor();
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
