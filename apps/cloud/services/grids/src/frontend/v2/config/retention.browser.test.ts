import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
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
const PATH = "/app/grids/werkstatt/rechnungen/konfiguration/regeln";

async function fixture(tab: Page, readOnly = false) {
  const { engine } = await werkstattEngine();
  const view = await rulesProps(engine, PATH);
  if (!view) throw new Error("Missing table fixture");
  let state: TableRetention = { ...view.retention, editable: !readOnly };
  let refusal = 0;
  let loseAnswer = false;
  let gatewayCode: "upstream_connection_closed" | "app_unavailable" | undefined;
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
      return gatewayCode ? route.fulfill({ status: 503, json: { code: gatewayCode } }) : route.abort("failed");
    }
    return route.fulfill({ json: state.policy });
  });
  return {
    writes,
    state: () => state,
    refuse: (status: number) => {
      refusal = status;
      if (status === 403) state = { ...state, editable: false };
    },
    loseAnswer: (code?: typeof gatewayCode) => {
      loseAnswer = true;
      gatewayCode = code;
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

for (const gatewayCode of [undefined, "upstream_connection_closed", "app_unavailable"] as const)
  test(`a committed save followed by ${gatewayCode ?? "a lost answer"} requires a stored-policy read before another save`, async () => {
    let own: Awaited<ReturnType<typeof fixture>>;
    const { context, tab } = await openV2(wide, PATH, async (tab) => {
      own = await fixture(tab);
      own.loseAnswer(gatewayCode);
    });
    try {
      await pick(tab, "30 Tage");
      await tab.getByRole("alert").filter({ hasText: "Das Speichern konnte nicht bestätigt werden." }).waitFor();
      expect(await tab.getByRole("combobox", { name: "Papierkorb", exact: true }).isDisabled()).toBe(true);
      expect(await tab.getByRole("combobox", { name: "Papierkorb", exact: true }).textContent()).toContain("30 Tage");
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

for (const status of [400, 403, 404, 409, 503])
  test(`a clear ${status} refusal resets the attempted period and explains recovery`, async () => {
    let own: Awaited<ReturnType<typeof fixture>>;
    const failed = await openV2(wide, PATH, async (tab) => {
      own = await fixture(tab);
    });
    try {
      await pick(failed.tab, "90 Tage");
      await failed.tab.getByRole("status").filter({ hasText: "Gespeichert" }).waitFor();
      own!.refuse(status);
      await pick(failed.tab, "30 Tage");
      const section = failed.tab.getByRole("region", { name: "Aufbewahren", exact: true });
      await section
        .getByRole("alert")
        .filter({
          hasText:
            status === 409
              ? "Die Frist oder Tabelle hat sich inzwischen geändert. Wähle „Frist neu laden“"
              : status === 403
                ? "Aufbewahrung ändern"
                : "Die Frist wurde nicht geändert.",
        })
        .waitFor();
      const select = section.getByRole("combobox", { name: "Papierkorb", exact: true });
      expect(await select.textContent()).toContain("90 Tage");
      expect(await select.isDisabled()).toBe(true);
      await failed.tab.getByRole("button", { name: "Frist neu laden" }).click();
      await section.getByRole("alert").waitFor({ state: "detached" });
      expect(await select.textContent()).toContain("90 Tage");
      expect(await select.isDisabled()).toBe(status === 403);
      if (status === 403) {
        await section.getByText("Aufbewahrung ändern braucht Verwalten-Rechte auf der Base.", { exact: true }).waitFor();
        await select.click({ force: true });
        expect(await failed.tab.getByRole("option").filter({ visible: true }).count()).toBe(0);
        expect(own!.writes).toHaveLength(2);
      }
    } finally {
      await failed.context.close();
    }
  }, 60_000);

test("a reader sees retention-specific guidance and cannot change a period", async () => {
  const reader = await openV2(wide, PATH, (tab) => fixture(tab, true).then(() => undefined));
  try {
    await reader.tab.getByRole("heading", { name: "Aufbewahren", exact: true }).waitFor();
    await reader.tab.getByText("Aufbewahrung ändern braucht Verwalten-Rechte auf der Base.", { exact: true }).waitFor();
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
