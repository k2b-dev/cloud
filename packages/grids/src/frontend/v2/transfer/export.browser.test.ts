import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchHookMs, settled } from "../../../../../ui/test/browser";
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
const settings = `/app/grids/v2/${WERKSTATT_BASE.id}/einstellungen`;
const root = "/api/grids/v2/transfers";
const id = "b5eb3350-2be2-4e51-95ed-731b030e1807";
const job = (status: Transfer["status"], error: Transfer["error"] = null): Transfer => ({
  id,
  kind: "export",
  status,
  stage: status === "ready" ? "done" : "snapshot",
  attempt: 1,
  fileName: "werkstatt-export.sqlite",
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
    const { context, tab, errors } = await openV2(view, `${settings}?as=read`, async (tab) => {
      await tab.route(`${origin}${root}**`, async (route) => {
        const request = route.request();
        calls.push(request.method() + " " + new URL(request.url()).pathname);
        if (request.method() === "POST") {
          expect(request.postDataJSON()).toMatchObject({ kind: "export", baseId: WERKSTATT_BASE.id, key: expect.any(String) });
        }
        await route.fulfill({ json: job(request.method() === "POST" ? "queued" : "ready") });
      });
    });
    try {
      await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
      const dialog = tab.getByRole("dialog", { name: "Werkstatt exportieren" });
      await dialog.waitFor();
      expect(calls).toEqual([]);
      expect(await dialog.getByText(/einschließlich Anhängen/).count()).toBe(1);
      expect(await dialog.getByRole("checkbox").count()).toBe(0);
      await shoot(tab, `bases-export-light-${view.name}`);
      await dialog.getByRole("button", { name: "Herunterladen", exact: true }).click();
      await dialog.getByText("Der Export ist zum Herunterladen bereit.").waitFor();
      expect(calls).toEqual([`POST ${root}`, `GET ${root}/${id}`]);
      expect(await dialog.getByText("42 KB", { exact: true }).count()).toBe(1);
      expect(await dialog.getByRole("link", { name: "Herunterladen", exact: true }).getAttribute("href")).toBe(`${root}/${id}/download`);
      expect(await dialog.getByRole("button", { name: /speichern/i }).count()).toBe(1);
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
    await tab.getByText("Der Export wird vorbereitet.", { exact: true }).first().waitFor();
    await tab.getByRole("button", { name: "Abbrechen", exact: true }).click();
    const closed = paths.length;
    await tab.clock.runFor(TRANSFER_EXPORT_MS + 2000);
    expect(paths).toHaveLength(closed);
    await tab.getByRole("button", { name: "Exportieren", exact: true }).click();
    await tab.getByRole("button", { name: "Fortschritt prüfen", exact: true }).click();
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
