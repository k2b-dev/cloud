import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page, WebSocketRoute } from "playwright";
import { launchHookMs, settled } from "../../../../ui/test/browser";
import type { SchemaPreview } from "../../engine/schema-change";
import type { V2TableConfig } from "../../v2/tables";
import { WERKSTATT_BASE } from "./_fixtures/bases";
import { TABLE_CONFIGS } from "./_fixtures/werkstatt";
import { buildV2Browser, openV2, origin, startV2Browser, stopV2Browser, v2BuildMs, wide } from "./v2.browser-fixture";

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(), launchHookMs);
afterAll(stopV2Browser);

/** Real live client and mounted screens, with only the server socket and canonical reads replaced. */
const liveSocket = () => {
  const ready = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  let socket: WebSocketRoute;
  let id: string;
  let cursor = 1;
  const subscriptions: { channel: string; scope: unknown; after: string }[] = [];
  return {
    ready: ready.promise,
    resumed: resumed.promise,
    subscriptions,
    install: (tab: Page) =>
      tab.routeWebSocket("**/api/grids/live", (route) => {
        socket = route;
        route.onMessage((raw) => {
          const message = JSON.parse(String(raw));
          if (message.t !== "sub") return;
          id = message.id;
          subscriptions.push(message);
          route.send(JSON.stringify({ t: "ready", id, cursor: String(cursor) }));
          ready.resolve();
          if (subscriptions.length > 1) resumed.resolve();
        });
      }),
    restore: () =>
      socket.send(JSON.stringify({ t: "event", id, cursor: String(++cursor), data: { type: "v2.base.restored", version: 99 } })),
    record: () => {
      socket.send(
        JSON.stringify({
          t: "event",
          id,
          cursor: String(++cursor),
          data: { type: "v2.record.saved", table: "kunden", record: 1, revision: 1 },
        }),
      );
      return String(cursor);
    },
    schema: () =>
      socket.send(JSON.stringify({ t: "event", id, cursor: String(++cursor), data: { type: "v2.schema.changed", version: 99 } })),
    disconnect: () => socket.close(),
    refuse: () => socket.close({ code: 1008, reason: "access_denied" }),
    resync: () => socket.send(JSON.stringify({ t: "resync", id, cursor: String(++cursor) })),
  };
};

const markDocument = (tab: Page) =>
  tab.evaluate(() => {
    document.documentElement.dataset.liveDocument = "kept";
  });
const documentKept = (tab: Page) => tab.evaluate(() => document.documentElement.dataset.liveDocument);

describe("Grids v2 restore live data", () => {
  test("the home refetches on restore and reconnect without navigating or replacing the document", async () => {
    const live = liveSocket();
    let reads = 0;
    const address = `/app/grids/v2/${WERKSTATT_BASE.id}?live=1`;
    const { context, tab, errors } = await openV2(wide, address, async (tab) => {
      await live.install(tab);
      await tab.route(`${origin}/api/grids/v2/bases/**`, (route) => {
        reads++;
        return route.fulfill({
          json: {
            ...WERKSTATT_BASE,
            schemaVersion: 99,
            tables: WERKSTATT_BASE.tables.map((table) => ({ ...table, records: 900 + reads })),
          },
        });
      });
    });
    try {
      await live.ready;
      expect(live.subscriptions[0]).toMatchObject({ channel: "v2", scope: { base: WERKSTATT_BASE.id }, after: "0" });
      await markDocument(tab);
      live.restore();
      const row = tab
        .getByRole("table", { name: "Tabellen" })
        .locator("tr")
        .filter({ has: tab.getByRole("link", { name: "Aufträge", exact: true }) });
      await row.getByRole("cell", { name: "901", exact: true }).waitFor();
      live.resync();
      await row.getByRole("cell", { name: "902", exact: true }).waitFor();
      expect(await documentKept(tab)).toBe("kept");
      expect(tab.url()).toBe(`${origin}${address}`);
      // each event reads once; the new data the home sets keeps its subscription (no new one from the old cursor)
      await settled(tab);
      expect(reads).toBe(2);
      expect(live.subscriptions).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("settings refresh after a schema change or restore while keeping an unsaved name", async () => {
    const live = liveSocket();
    let reads = 0;
    const address = `/app/grids/v2/${WERKSTATT_BASE.id}/einstellungen?live=1`;
    const { context, tab, errors } = await openV2(wide, address, async (tab) => {
      await live.install(tab);
      await tab.route(`${origin}/api/grids/v2/bases/**`, (route) =>
        route.fulfill({
          json: { ...WERKSTATT_BASE, name: ++reads === 1 ? "Schema base" : "Restored base", tables: [WERKSTATT_BASE.tables[0]] },
        }),
      );
    });
    try {
      await live.ready;
      const input = tab.getByRole("textbox", { name: "Name", exact: true });
      await input.fill("Local draft");
      await markDocument(tab);
      live.schema();
      await tab.getByRole("heading", { name: "Schema base", exact: true }).waitFor();
      live.restore();
      await tab.getByRole("heading", { name: "Restored base", exact: true }).waitFor();
      expect(await input.inputValue()).toBe("Local draft");
      expect(reads).toBe(2);
      expect(await documentKept(tab)).toBe("kept");
      expect(tab.url()).toBe(`${origin}${address}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("settings without an unsaved change take a fresh page after a restore or a schema change, for what the server reads", async () => {
    for (const event of ["restore", "schema"] as const) {
      const live = liveSocket();
      let pages = 0;
      const address = `/app/grids/v2/${WERKSTATT_BASE.id}/einstellungen?live=1`;
      const { context, tab, errors } = await openV2(wide, address, async (tab) => {
        await live.install(tab);
        tab.on("framenavigated", (frame) => {
          if (frame === tab.mainFrame()) pages++;
        });
      });
      try {
        await live.ready;
        await markDocument(tab);
        const reloaded = tab.waitForEvent("load");
        live[event]();
        await reloaded;
        // storage and retention come from the server again, in a new document at the same address
        await tab.getByText("334 MB von 1 GB · Dateien 310 MB", { exact: true }).waitFor();
        expect(await documentKept(tab)).toBeUndefined();
        expect(pages).toBe(2);
        expect(tab.url()).toBe(`${origin}${address}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a second restore soon after does not reload the settings again; it says so and offers the reload", async () => {
    const live = liveSocket();
    let pages = 0;
    const address = `/app/grids/v2/${WERKSTATT_BASE.id}/einstellungen?live=1`;
    const { context, tab, errors } = await openV2(wide, address, async (tab) => {
      await live.install(tab);
      tab.on("framenavigated", (frame) => {
        if (frame === tab.mainFrame()) pages++;
      });
    });
    try {
      await live.ready;
      const reloaded = tab.waitForEvent("load");
      live.restore();
      await reloaded;
      // the fresh page subscribes again; its second restore lands inside the window of the first reload
      await live.resumed;
      await markDocument(tab);
      live.restore();
      const notice = tab.getByText("Diese Base hat sich geändert.", { exact: false });
      await notice.waitFor();
      await tab.getByRole("button", { name: "Neu laden" }).waitFor();
      await settled(tab);
      expect(await documentKept(tab)).toBe("kept");
      expect(pages).toBe(2);
      expect(tab.url()).toBe(`${origin}${address}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a record event leaves the schema dialog open without reading data, and advances the replay cursor", async () => {
    const live = liveSocket();
    let reads = 0;
    const config = TABLE_CONFIGS.kunden!;
    const stored: V2TableConfig = {
      ...config,
      recordName: config.recordName,
      finalised: null,
      baseSize: config.size,
      versions: [],
    };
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
    const address = "/app/grids/v2/werkstatt/kunden/konfiguration?field=name&live=1";
    const { context, tab, errors } = await openV2(wide, address, async (tab) => {
      await live.install(tab);
      await tab.route(`${origin}/api/grids/v2/bases/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/fields/preview")) return route.fulfill({ json: { issues: [], preview } });
        reads++;
        return route.fulfill({ json: path.endsWith("/tables/kunden") ? stored : { ...WERKSTATT_BASE, id: "werkstatt" } });
      });
    });
    try {
      await live.ready;
      await tab.getByRole("textbox", { name: "Name", exact: true }).fill("Local field draft");
      await tab.getByRole("region", { name: "Ungespeicherte Änderungen" }).getByRole("button", { name: "Vorschau" }).click();
      const dialog = tab.getByRole("dialog", { name: /Local field draft/ });
      await dialog.waitFor();
      const cursor = live.record();
      await settled(tab);
      live.disconnect();
      await live.resumed;
      // Replaying after this cursor proves that the client applied the ignored record event.
      expect(live.subscriptions[1]!.after).toBe(cursor);
      expect(reads).toBe(0);
      await dialog.waitFor({ state: "visible" });
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      expect(await tab.getByRole("textbox", { name: "Name", exact: true }).inputValue()).toBe("Local field draft");
      expect(tab.url()).toBe(`${origin}${address}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("after live updates stopped, its action follows again after the last applied event and keeps the document", async () => {
    const live = liveSocket();
    let reads = 0;
    const address = `/app/grids/v2/${WERKSTATT_BASE.id}?live=1`;
    const { context, tab, errors } = await openV2(wide, address, async (tab) => {
      await live.install(tab);
      await tab.route(`${origin}/api/grids/v2/bases/**`, (route) => {
        reads++;
        return route.fulfill({ json: WERKSTATT_BASE });
      });
    });
    try {
      await live.ready;
      await markDocument(tab);
      const cursor = live.record();
      await settled(tab);
      live.refuse();
      const notice = tab.getByText("Live-Updates sind unterbrochen. Änderungen von anderswo erscheinen hier nicht mehr.");
      await notice.waitFor();
      await tab.getByRole("button", { name: "Wieder verfolgen" }).click();
      await live.resumed;
      // not the page's cursor: the record event was applied, so the replay starts after it
      expect(live.subscriptions[1]).toMatchObject({ channel: "v2", scope: { base: WERKSTATT_BASE.id }, after: cursor });
      await notice.waitFor({ state: "detached" });
      await settled(tab);
      expect(reads).toBe(0);
      expect(await documentKept(tab)).toBe("kept");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("fields refetch the restored schema and keep the open field, local draft, and document", async () => {
    const live = liveSocket();
    const restored: V2TableConfig = {
      id: "kunden",
      name: "Kunden",
      recordName: "Kunde",
      schemaVersion: 99,
      records: 1,
      finalised: null,
      baseSize: 4096,
      rules: 0,
      fields: [
        { id: "name", name: "Name", type: "text" },
        { id: "restored", name: "Zurückgeholt", type: "text" },
      ],
      versions: [
        {
          version: 99,
          at: "2026-11-30T12:00:00.000Z",
          by: { id: "account:anna", name: "Anna", kind: "user" },
          steps: [{ kind: "restore", before: 98 }],
          backup: true,
        },
      ],
      examples: {},
    };
    const address = "/app/grids/v2/werkstatt/kunden/konfiguration?field=name&live=1";
    const { context, tab, errors } = await openV2(wide, address, async (tab) => {
      await live.install(tab);
      await tab.route(`${origin}/api/grids/v2/bases/**`, (route) =>
        route.fulfill({
          json: new URL(route.request().url()).pathname.endsWith("/tables/kunden") ? restored : { ...WERKSTATT_BASE, id: "werkstatt" },
        }),
      );
    });
    try {
      await live.ready;
      const name = tab.getByRole("textbox", { name: "Name", exact: true });
      await name.fill("Local field draft");
      await markDocument(tab);
      live.restore();
      await tab.getByRole("link", { name: /^Zurückgeholt\b/ }).waitFor();
      await tab.getByText(/Schema-Version 99/).waitFor();
      expect(await tab.getByRole("link", { name: /^E-Mail\b/ }).count()).toBe(0);
      expect(await name.inputValue()).toBe("Local field draft");
      expect(await documentKept(tab)).toBe("kept");
      expect(tab.url()).toBe(`${origin}${address}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
