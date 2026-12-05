import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../ui/test/browser";
import type { TableRetention } from "../../../v2/retention-contracts";
import { rulesProps, serveWerkstatt, werkstattEngine } from "../_fixtures/werkstatt-engine";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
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
const PATH = "/app/grids/v2/werkstatt/rechnungen/konfiguration/regeln";

async function fixture(tab: Page, readOnly = false) {
  const { engine } = await werkstattEngine();
  const view = await rulesProps(engine, PATH);
  if (!view) throw new Error("Missing table fixture");
  let state: TableRetention = view.retention;
  let refusal = 0;
  let loseAnswer = false;
  const writes: unknown[] = [];
  await serveWerkstatt(tab, engine);
  await tab.route("**/__grids-view/**", (route) => route.fulfill({ json: { ...view, retention: state, editable: !readOnly } }));
  await tab.route("**/retention/tables/rechnungen/policy", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: state });
    const body = route.request().postDataJSON();
    writes.push(body);
    if (refusal) return route.fulfill({ status: refusal, json: { code: refusal === 409 ? "CONFLICT" : "UNAVAILABLE" } });
    state = {
      ...state,
      policy: {
        baseId: "werkstatt",
        table: "rechnungen",
        tableId: state.tableId,
        revision: body.revision + 1,
        minimumDays: body.minimumDays,
        updatedAt: "2026-12-05T12:00:00Z",
        updatedBy: "account:anna",
      },
    };
    if (loseAnswer) {
      loseAnswer = false;
      return route.abort("failed");
    }
    return route.fulfill({ json: state.policy });
  });
  return {
    writes,
    state: () => state,
    refuse: (status: number) => {
      refusal = status;
    },
    loseAnswer: () => {
      loseAnswer = true;
    },
  };
}
const pick = async (tab: Page, label: string) => {
  await tab.getByRole("combobox", { name: "Papierkorb", exact: true }).click();
  await tab.getByRole("option", { name: label, exact: true }).click();
};

test("1440: a manager sets and clears a trash period, preserving the incarnation and policy revision", async () => {
  let own: Awaited<ReturnType<typeof fixture>>;
  const { context, tab, errors } = await openV2(wide, PATH, async (tab) => {
    own = await fixture(tab);
  });
  try {
    await tab.getByRole("heading", { name: "Aufbewahren", exact: true }).waitFor();
    await tab.getByText("Protokoll und finalisierte Datensätze bleiben erhalten.").waitFor();
    await pick(tab, "30 Tage");
    await tab.getByRole("status").filter({ hasText: "Gespeichert" }).waitFor();
    expect(own!.writes).toEqual([{ tableId: own!.state().tableId, revision: 0, minimumDays: 30 }]);
    await tab.getByRole("heading", { name: "Aufbewahren", exact: true }).scrollIntoViewIfNeeded();
    await settled(tab);
    await shoot(tab, "table-retention-light-1440");
    await expectClean(tab);
    expect(await axeViolations(tab)).toEqual([]);
    await tab.reload();
    await tab.getByRole("combobox", { name: "Papierkorb", exact: true }).filter({ hasText: "30 Tage" }).waitFor();
    await pick(tab, "Keine Frist");
    await tab.getByRole("status").filter({ hasText: "Gespeichert" }).waitFor();
    expect(own!.writes[1]).toEqual({ tableId: own!.state().tableId, revision: 1, minimumDays: null });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 90_000);

test("a lost committed answer requires a stored-policy read before another save", async () => {
  let own: Awaited<ReturnType<typeof fixture>>;
  const { context, tab } = await openV2(wide, PATH, async (tab) => {
    own = await fixture(tab);
    own.loseAnswer();
  });
  try {
    await pick(tab, "30 Tage");
    await tab.getByRole("alert").filter({ hasText: "Das Speichern konnte nicht bestätigt werden." }).waitFor();
    expect(await tab.getByRole("combobox", { name: "Papierkorb", exact: true }).isDisabled()).toBe(true);
    expect(own!.writes).toHaveLength(1);
    await tab.getByRole("button", { name: "Frist neu laden" }).click();
    await tab.getByRole("region", { name: "Aufbewahren", exact: true }).getByRole("alert").waitFor({ state: "detached" });
    await pick(tab, "90 Tage");
    await tab.getByRole("status").filter({ hasText: "Gespeichert" }).waitFor();
    expect(own!.writes[1]).toMatchObject({ revision: 1, minimumDays: 90 });
  } finally {
    await context.close();
  }
}, 60_000);

test("a policy conflict explains reloading; a reader cannot change a period", async () => {
  const failed = await openV2(wide, PATH, async (tab) => {
    const own = await fixture(tab);
    own.refuse(409);
  });
  try {
    await pick(failed.tab, "30 Tage");
    await failed.tab.getByRole("alert").filter({ hasText: "Die Tabelle hat sich inzwischen geändert" }).waitFor();
    expect(await failed.tab.getByRole("combobox", { name: "Papierkorb", exact: true }).isDisabled()).toBe(true);
    await failed.tab.getByRole("button", { name: "Frist neu laden" }).click();
    await failed.tab.getByRole("region", { name: "Aufbewahren", exact: true }).getByRole("alert").waitFor({ state: "detached" });
  } finally {
    await failed.context.close();
  }
  const reader = await openV2(wide, PATH, (tab) => fixture(tab, true).then(() => undefined));
  try {
    await reader.tab.getByRole("heading", { name: "Aufbewahren", exact: true }).waitFor();
    expect(await reader.tab.getByRole("combobox", { name: "Papierkorb", exact: true }).isDisabled()).toBe(true);
  } finally {
    await reader.context.close();
  }
}, 60_000);

test("390: the configuration keeps v3's computer note and return to the table", async () => {
  const { context, tab, errors } = await openV2(phone, PATH, (tab) => fixture(tab).then(() => undefined));
  try {
    await tab.getByText("Tabellen richtest du am Computer ein", { exact: true }).waitFor();
    await tab.getByRole("combobox", { name: "Papierkorb", exact: true }).waitFor({ state: "hidden" });
    await tab.getByRole("link", { name: "Zur Tabelle", exact: true }).waitFor();
    await settled(tab);
    await shoot(tab, "table-retention-light-390");
    await expectClean(tab);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
