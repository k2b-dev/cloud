import { afterAll, beforeAll, expect, test } from "bun:test";
import { browserName, launchHookMs, settled } from "../../../../../ui/test/browser";
import { TRANSFER_EXPORT_MS, type Transfer } from "../../../v2/transfer-contracts";
import { WERKSTATT_BASE } from "../_fixtures/bases";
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
const settings = `/app/grids/${WERKSTATT_BASE.id}/einstellungen`;
const root = "/api/grids/transfers";
const id = "b5eb3350-2be2-4e51-95ed-731b030e1807";
const job = (status: Transfer["status"], error: Transfer["error"] = null): Transfer => ({
  id,
  kind: "export",
  status,
  stage: status === "ready" ? "done" : "snapshot",
  attempt: 1,
  fileName: "werkstatt-2026-11-30.sqlite",
  bytes: 42_000,
  maxBytes: 1_000_000_000,
  expectedBytes: null,
  nextPart: 0,
  checks: [],
  baseId: WERKSTATT_BASE.id,
  error,
  createdAt: "2026-11-30T09:00:00.000Z",
  expiresAt: "2026-12-07T09:00:00.000Z",
});

for (const view of [wide, phone])
  test(`settings export prepares one job and offers its streaming download (${view.name})`, async () => {
    const calls: string[] = [];
    const completedDownload = Promise.withResolvers<void>();
    const { context, tab, errors } = await openV2(view, `${settings}?as=read`, async (tab) => {
      await tab.route(`${origin}${root}**`, async (route) => {
        const request = route.request();
        calls.push(request.method() + " " + new URL(request.url()).pathname);
        if (request.url().endsWith("/download")) {
          await route.fulfill({
            contentType: "application/vnd.sqlite3",
            headers: { "content-disposition": 'attachment; filename="werkstatt-2026-11-30.sqlite"' },
            body: "sqlite fixture",
          });
          completedDownload.resolve();
          return;
        }
        if (request.method() === "POST") {
          expect(request.postDataJSON()).toMatchObject({ kind: "export", baseId: WERKSTATT_BASE.id, key: expect.any(String) });
        }
        await route.fulfill({ json: job(request.method() === "POST" ? "queued" : "ready") });
      });
    });
    try {
      await tab.clock.install({ time: new Date("2026-11-30T09:00:00.000Z") });
      await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
      const dialog = tab.getByRole("dialog", { name: "Werkstatt exportieren" });
      await dialog.waitFor();
      expect(calls).toEqual([]);
      expect(await dialog.getByText(/einschließlich Anhängen/).count()).toBe(1);
      expect(await dialog.getByRole("checkbox").count()).toBe(0);
      expect(await dialog.getByText("werkstatt-2026-11-30.sqlite", { exact: true }).count()).toBe(1);
      await shoot(tab, `bases-export-light-${view.name}`);
      await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
      await dialog.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
      expect(calls).toEqual([`POST ${root}`, `GET ${root}/${id}`]);
      expect(await dialog.getByText("42 KB", { exact: true }).count()).toBe(1);
      expect(await dialog.getByRole("button", { name: "Neu exportieren", exact: true }).count()).toBe(1);
      expect(await dialog.getByRole("button", { name: /speichern/i }).count()).toBe(1);
      if (browserName === "webkit") {
        // WebKit's intercepted attachment responses emit no download event, even for an ordinary
        // download anchor. Pin its request here; Chromium and the HTTP suite pin the saved filename.
        const downloading = tab.waitForRequest((request) => request.url().endsWith(`/${id}/download`));
        await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
        await downloading;
      } else {
        const downloading = tab.waitForEvent("download");
        await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
        const downloaded = await downloading;
        expect(downloaded.suggestedFilename()).toBe("werkstatt-2026-11-30.sqlite");
        expect(await downloaded.failure()).toBeNull();
      }
      await completedDownload.promise;
      await settled(tab);
      expect(await dialog.getByText("Der Export ist zum Herunterladen bereit.", { exact: true }).count()).toBe(1);
      expect(
        await dialog
          .getByText("Der Download ist fehlgeschlagen. Lade die Datei erneut herunter oder bereite einen neuen Export vor.", {
            exact: true,
          })
          .count(),
      ).toBe(0);
      await expectClean(tab);
      expect(await axeViolations(tab, "[role=dialog]")).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

test("an uncertain start reuses its key and a failed job retries its existing intent", async () => {
  const keys: string[] = [];
  const paths: string[] = [];
  const { context, tab, errors } = await openV2(wide, settings, async (tab) => {
    await tab.route(`${origin}${root}**`, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      paths.push(path);
      if (path === root) {
        keys.push(request.postDataJSON().key);
        if (keys.length === 1) return route.fulfill({ status: 503, json: { message: "private diagnostic" } });
      }
      await route.fulfill({ json: job(path.endsWith("/retry") ? "ready" : "failed", path.endsWith("/retry") ? null : "rsql_timeout") });
    });
  });
  try {
    await tab.clock.install({ time: new Date("2026-11-30T09:00:00.000Z") });
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    const dialog = tab.getByRole("dialog");
    await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
    await dialog.getByText("Der Export konnte nicht vorbereitet werden. Versuche es erneut.").waitFor();
    expect(await dialog.getByText("private diagnostic").count()).toBe(0);
    await dialog.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await dialog.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await dialog.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(paths).toEqual([root, root, `${root}/${id}/retry`]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("closing stops progress reads; reopening resumes the same job, and automatic checks have a time budget", async () => {
  const paths: string[] = [];
  let ready = false;
  const { context, tab } = await openV2(wide, settings, async (tab) => {
    await tab.route(`${origin}${root}**`, (route) => {
      paths.push(new URL(route.request().url()).pathname);
      return route.fulfill({ json: job(ready ? "ready" : "running") });
    });
  });
  try {
    await tab.clock.install({ time: new Date("2026-11-30T09:00:00.000Z") });
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    const started = tab.waitForResponse((response) => response.url().endsWith(root) && response.request().method() === "POST");
    await tab.getByRole("button", { name: "Herunterladen", exact: true }).click();
    await started;
    await settled(tab);
    await tab.getByText("Der Export wird vorbereitet.", { exact: true }).waitFor();
    expect(await tab.getByText("Der Export wird vorbereitet.", { exact: true }).count()).toBe(1);
    await tab.getByRole("button", { name: "Abbrechen", exact: true }).click();
    const closed = paths.length;
    await tab.clock.runFor(TRANSFER_EXPORT_MS + 2000);
    expect(paths).toHaveLength(closed);
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    await tab.getByText("Der Export wird vorbereitet.", { exact: true }).first().waitFor();
    await tab.clock.runFor(TRANSFER_EXPORT_MS + 2000);
    await tab.getByText("Der Export dauert länger. Prüfe den Fortschritt erneut.").waitFor();
    expect(paths.filter((path) => path === root)).toHaveLength(1);
    const paused = paths.length;
    await tab.clock.runFor(10_000);
    expect(paths).toHaveLength(paused);
    ready = true;
    await tab.getByRole("button", { name: "Fortschritt prüfen", exact: true }).click();
    await tab.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
  } finally {
    await context.close();
  }
}, 60_000);

test("a request that never answers ends at the progress budget and retries with the same key", async () => {
  const keys: string[] = [];
  const { context, tab } = await openV2(wide, settings, async (tab) => {
    await tab.route(`${origin}${root}**`, (route) => {
      keys.push(route.request().postDataJSON().key);
      if (keys.length === 1) return; // Hold the first response until the browser aborts it.
      return route.fulfill({ json: job("ready") });
    });
  });
  try {
    await tab.clock.install({ time: new Date("2026-11-30T09:00:00.000Z") });
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    const requested = tab.waitForRequest((request) => request.url().endsWith(root));
    await tab.getByRole("button", { name: "Herunterladen", exact: true }).click();
    await requested;
    await tab.clock.runFor(TRANSFER_EXPORT_MS + 2000);
    await tab.getByText("Der Export dauert länger. Prüfe den Fortschritt erneut.").waitFor();
    await tab.getByRole("button", { name: "Fortschritt prüfen", exact: true }).click();
    await tab.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a retry conflict refreshes an expired job once and the next attempt uses a new key", async () => {
  const keys: string[] = [];
  let reads = 0;
  let retries = 0;
  const { context, tab } = await openV2(wide, settings, async (tab) => {
    await tab.route(`${origin}${root}**`, (route) => {
      const request = route.request();
      if (request.url().endsWith("/retry")) {
        retries++;
        return route.fulfill({ status: 409, json: {} });
      }
      if (request.method() === "GET") {
        reads++;
        return route.fulfill({ json: { ...job("failed"), expiresAt: "2026-11-30T08:59:59.000Z" } });
      }
      keys.push(request.postDataJSON().key);
      return route.fulfill({ json: job(keys.length === 1 ? "failed" : "ready") });
    });
  });
  try {
    await tab.clock.install({ time: new Date("2026-11-30T09:00:00.000Z") });
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    const dialog = tab.getByRole("dialog");
    await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
    await dialog.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await dialog.getByText("Der Export konnte nicht vorbereitet werden. Versuche es erneut.").waitFor();
    expect(reads).toBe(1);
    expect(retries).toBe(1);
    await dialog.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await dialog.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
    expect(retries).toBe(1);
  } finally {
    await context.close();
  }
}, 60_000);

test("reopening refreshes a ready job, a failed download refreshes it, and a fresh export uses a new key", async () => {
  const keys: string[] = [];
  let reads = 0;
  let missing = false;
  let denied = false;
  const { context, tab, errors } = await openV2(wide, settings, async (tab) => {
    await tab.route(`${origin}${root}**`, (route) => {
      const request = route.request();
      if (request.url().endsWith("/download")) {
        missing = true;
        return route.fulfill({ status: 409, json: { message: "private" } });
      }
      if (request.method() === "GET") {
        reads++;
        if (denied) return route.fulfill({ status: 403, json: {} });
      } else if (!request.url().endsWith("/retry")) keys.push(request.postDataJSON().key);
      return route.fulfill({ json: job(missing ? "failed" : "ready", missing ? "artifact_missing" : null) });
    });
  });
  try {
    await tab.clock.install({ time: new Date("2026-11-30T09:00:00.000Z") });
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    const dialog = tab.getByRole("dialog");
    await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
    await dialog.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
    await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
    await dialog.getByText("Der Export konnte nicht vorbereitet werden. Versuche es erneut.").waitFor();
    expect(reads).toBe(2);
    expect(await dialog.getByText("private").count()).toBe(0);
    missing = false;
    await dialog.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await dialog.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
    await dialog.getByRole("button", { name: "Neu exportieren", exact: true }).click();
    await dialog.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
    denied = true;
    await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
    await dialog.getByText("Du kannst diese Base nicht mehr exportieren. Lade die Seite neu, um deinen Zugriff zu prüfen.").waitFor();
    expect(await dialog.getByRole("button", { name: "Herunterladen", exact: true }).count()).toBe(0);
    // The browser reports the intentionally refused frame request as an HTTP error.
    expect(errors.filter((error) => !error.includes("409") && !error.includes("403"))).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a retry above the whole transfer budget offers no futile retry", async () => {
  const { context, tab } = await openV2(wide, settings, async (tab) => {
    await tab.route(`${origin}${root}**`, (route) =>
      route.request().url().endsWith("/retry") ? route.fulfill({ status: 413, json: {} }) : route.fulfill({ json: job("failed") }),
    );
  });
  try {
    await tab.clock.install({ time: new Date("2026-11-30T09:00:00.000Z") });
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    const dialog = tab.getByRole("dialog");
    await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
    await dialog.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await dialog.getByText("Dieser Export überschreitet dein Transferbudget. Wende dich an die Administration.").waitFor();
    expect(await dialog.getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(0);
  } finally {
    await context.close();
  }
}, 60_000);

test("reopening a ready export past its keep window starts a new intent", async () => {
  const keys: string[] = [];
  let expired = false;
  const { context, tab } = await openV2(wide, settings, async (tab) => {
    await tab.route(`${origin}${root}**`, (route) => {
      if (route.request().method() === "POST") {
        keys.push(route.request().postDataJSON().key);
        expired = false;
      }
      return route.fulfill({ json: { ...job("ready"), ...(expired ? { expiresAt: "2026-11-30T08:59:59.000Z" } : {}) } });
    });
  });
  try {
    await tab.clock.install({ time: new Date("2026-11-30T09:00:00.000Z") });
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    const dialog = tab.getByRole("dialog");
    await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
    await dialog.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
    await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
    expired = true;
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    await dialog.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await dialog.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  } finally {
    await context.close();
  }
}, 60_000);
