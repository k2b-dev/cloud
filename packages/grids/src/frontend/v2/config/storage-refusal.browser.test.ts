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
          await tab.locator(".gv-back").waitFor({ state: "hidden" });
          expect(
            await tab
              .locator(".gv-ef")
              .first()
              .evaluate((element) => getComputedStyle(element).display),
          ).toBe("grid");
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
        if (view === wide) {
          const end = await tab.locator('[data-k2-part="Pane.Split"]').evaluate((split) => {
            const seam = split.querySelector<HTMLElement>(":scope > .k2-seam")!;
            return { seam: seam.getBoundingClientRect().bottom, workspace: split.closest(".k2-ws-main")!.getBoundingClientRect().bottom };
          });
          expect(end.seam).toBeCloseTo(end.workspace, 1);
        }
        await shoot(tab, `${motif}-light-${view.name}`);
        if (code === "BASE_BACKUP_CAPACITY") await shoot(tab, `15-6256-kopien-nachher-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }
}, 120_000);

test("the shared field divider fills a short viewport and survives scrolling, closing and reopening", async () => {
  const { context, tab, errors } = await openV2({ ...wide, height: 500 }, "/app/grids/werkstatt/rechnungen/konfiguration?field=positionen");
  try {
    const list = tab.locator('[data-k2-part="Pane"][aria-label="Felder"] > .k2-scroll');
    const seam = tab.locator('[data-k2-part="Pane.Split"] > .k2-seam').first();
    const bottom = async () => {
      await settled(tab);
      const workspace = await tab.locator(".k2-ws-main").boundingBox();
      const line = await seam.boundingBox();
      expect(line!.y + line!.height).toBeCloseTo(workspace!.y + workspace!.height, 1);
    };
    await bottom();
    expect(await list.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await bottom();
    await tab.getByRole("link", { name: "Schließen", exact: true }).click();
    await tab.locator(".gv-editor").waitFor({ state: "hidden" });
    await tab.locator('.gv-r-open[href$="field=positionen"]').click();
    await tab.locator(".gv-editor").waitFor();
    await bottom();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("opening and closing a field at 1024px preserves the workspace sidebar mode", async () => {
  const { context, tab, errors } = await openV2({ ...wide, width: 1024 }, "/app/grids/werkstatt/rechnungen/konfiguration?field=positionen");
  try {
    const layout = () =>
      tab.locator(".k2-ws-main").evaluate((main) => ({
        left: main.getBoundingClientRect().left,
        width: main.getBoundingClientRect().width,
        drawer: getComputedStyle(main).getPropertyValue("--k2-ws-drawer").trim(),
      }));
    await settled(tab);
    const opened = await layout();
    await tab.getByRole("link", { name: "Schließen", exact: true }).click();
    await tab.locator(".gv-editor").waitFor({ state: "hidden" });
    await settled(tab);
    expect(await layout()).toEqual(opened);
    await tab.locator('.gv-r-open[href$="field=positionen"]').click();
    await tab.locator(".gv-editor").waitFor();
    await settled(tab);
    expect(await layout()).toEqual(opened);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("tablet configuration hides field creation with the editor and save controls", async () => {
  const { context, tab, errors } = await openV2(wide, "/app/grids/werkstatt/rechnungen/konfiguration?field=positionen");
  try {
    const name = tab.getByRole("textbox", { name: "Name", exact: true });
    const save = tab.getByRole("region", { name: "Ungespeicherte Änderungen" });
    await name.fill("Positionen Entwurf");
    await save.waitFor();
    await tab.setViewportSize({ width: 900, height: wide.height });
    await tab.getByRole("heading", { name: "Tabellen richtest du am Computer ein" }).waitFor();
    await tab.locator(".gv-editor").waitFor({ state: "hidden" });
    await tab.getByRole("region", { name: "Ungespeicherte Änderungen" }).waitFor({ state: "hidden" });
    await tab.getByRole("button", { name: "Feld", exact: true }).waitFor({ state: "hidden", timeout: 2000 });
    await tab.setViewportSize({ width: 1440, height: wide.height });
    await tab.getByRole("button", { name: "Feld", exact: true }).waitFor();
    await save.waitFor();
    expect(await name.inputValue()).toBe("Positionen Entwurf");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 15000);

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
