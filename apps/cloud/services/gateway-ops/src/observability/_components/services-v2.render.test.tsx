import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "gateway-ops-services-v2-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const [
  { NatsScreenFixture },
  { SyncScreenFixture },
  { ValkeyScreenFixture },
  { PostgresScreenFixture },
  { MetricsScreenFixture },
  telemetry,
  { WorkflowsScreenFixture },
] = await Promise.all([
  import("../nats/_components/nats-screen.fixture"),
  import("../sync/_components/sync-screen.fixture"),
  import("../redis/_components/valkey-screen.fixture"),
  import("../postgres/_components/postgres-screen.fixture"),
  import("../metrics/_components/metrics-screen.fixture"),
  import("../telemetry/_components/telemetry-screen.fixture"),
  import("../workflows/_components/workflows-screen.fixture"),
]);
const { SettingsScreenFixture, BEREITSCHAFT } = await import("../settings/_components/settings-screen.fixture");

/**
 * The server HTML and the text a person reads. The text is taken from the markup itself: happy-dom stops parsing after
 * an inline chart SVG that holds <style> and <title> (a real browser does not), so a parsed document would lose the
 * rest of the page.
 */
const render = (screen: () => JSX.Element) => {
  const html = renderToString(screen);
  const text = html
    .replace(/<svg[\s\S]*?<\/svg>/g, " ")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
  return { html, text, loaders: html.match(/data-k2-part="Loading"/g)?.length ?? 0 };
};

const screens = {
  alerts: () => createComponent(SettingsScreenFixture, { open: BEREITSCHAFT }),
  general: () => createComponent(SettingsScreenFixture, { area: "general" }),
  nats: () => createComponent(NatsScreenFixture, { search: "state=problems&stream=MAIL_DLQ" }),
  sync: () => createComponent(SyncScreenFixture, { entry: true }),
  valkey: () => createComponent(ValkeyScreenFixture, { search: "depth=2" }),
  postgres: () => createComponent(PostgresScreenFixture, { search: "schema=mail&sort=rows.desc" }),
  metrics: () => createComponent(MetricsScreenFixture, { search: "type=gauge" }),
  telemetry: () => createComponent(telemetry.TelemetryScreenFixture, { route: true, search: "only=errors" }),
  browser: () => createComponent(telemetry.BrowserScreenFixture, {}),
  workflows: () => createComponent(WorkflowsScreenFixture, { run: true }),
};

describe("the service pages of Observability on the server", () => {
  test("every page renders its first view with data and without a loading state", () => {
    for (const [name, screen] of Object.entries(screens)) {
      const { loaders, text } = render(screen);
      // The service accounts of the metrics come from routes that Cloud adds, so only their section still loads.
      expect({ name, loaders }).toEqual({ name, loaders: name === "metrics" ? 1 : 0 });
      expect(text).toContain("Observability");
    }
  });

  test("the worst case of each page renders: longest names, huge numbers, failures", () => {
    const worst = [
      () => createComponent(NatsScreenFixture, { worst: true, search: "stream=MAIL_DLQ" }),
      () => createComponent(SyncScreenFixture, { worst: true, entry: true }),
      () => createComponent(ValkeyScreenFixture, { worst: true }),
      () => createComponent(PostgresScreenFixture, { worst: true }),
      () => createComponent(MetricsScreenFixture, { worst: true }),
      () => createComponent(telemetry.TelemetryScreenFixture, { worst: true }),
      () => createComponent(WorkflowsScreenFixture, { worst: true }),
    ];
    for (const screen of worst) expect(render(screen).text).toContain("kv_spaces_presence_cursor_shadow_workspace");
  });

  test("filters stand as statements and the open entry stands beside its list", () => {
    const nats = render(screens.nats).text;
    expect(nats).toContain("Zustand ist Braucht Aufmerksamkeit");
    expect(nats).toContain("mail-sender");
    expect(render(screens.postgres).text).toContain("Schema ist mail");
    expect(render(screens.metrics).text).toContain("Typ ist Gauge");
    expect(render(screens.valkey).text).toContain("Präfixtiefe ist Tiefe 2");
    const sync = render(screens.sync).text;
    expect(sync).toContain("SMTP 451: greylisted");
    expect(sync).toContain("Zwei Ebenen der Fehlerbehandlung");
    const workflows = render(screens.workflows).text;
    expect(workflows).toContain("„send_invoice“ braucht eine Entscheidung");
    expect(workflows).toContain("Läufe im Zeitverlauf");
  });

  test("the last run of a workflow has a column of its own beside its state", () => {
    const { text } = render(() => createComponent(WorkflowsScreenFixture, {}));
    expect(text).toContain("Zuletzt Letzter Lauf");
    expect(text).toContain("mail · mail.invoice.created · r4 Braucht Aufmerksamkeit vor 12 Minuten 214");
  });

  test("charts arrive as drawings in the first HTML", () => {
    for (const name of ["valkey", "postgres", "telemetry", "browser"] as const) {
      expect({ name, drawn: render(screens[name]).html.includes("data-chart-kind") }).toEqual({ name, drawn: true });
    }
  });

  test("settings: alerts beside their list, an empty or failed list shows a way on, unreadable values ask first", () => {
    expect(render(screens.alerts).text).toContain("HTTP 502 von alerts.internal");
    expect(render(() => createComponent(SettingsScreenFixture, { open: "new" })).text).toContain("Alarm anlegen");
    expect(render(() => createComponent(SettingsScreenFixture, { state: "empty" })).text).toContain("Alarm anlegen");
    expect(render(() => createComponent(SettingsScreenFixture, { state: "loadfail" })).text).toContain("Erneut versuchen");
    const general = render(() => createComponent(SettingsScreenFixture, { area: "general", state: "unreadable" })).text;
    expect(general).toContain("Gespeicherten Wert ersetzen: Prüfplan");
    expect(general).toContain("Gespeicherten Wert ersetzen: Anfragen");
    // the health check and the retention stand in one form, as two sections
    expect(render(screens.general).text).toContain("Gesundheitsprüfung");
    expect(render(screens.general).text).toContain("Aufbewahrung");
  });

  const times = (text: string, words: string) => text.split(words).length - 1;

  test("a browser read that failed keeps the switch and offers a retry in place of the data", () => {
    const { text } = render(() => createComponent(telemetry.BrowserScreenFixture, { failed: true }));
    expect(text).toContain("Web-Vitals erfassen");
    expect(times(text, "Browser-Messungen konnten nicht geladen werden")).toBe(1);
  });

  test("a storage that could not be read says so once, with its reason and a retry, and never that it is empty", () => {
    for (const { screen, title, empty } of [
      {
        screen: ValkeyScreenFixture,
        title: "Die Redis-Diagnose konnte nicht geladen werden: connection refused.",
        empty: "Noch keine Redis-Präfixe.",
      },
      {
        screen: PostgresScreenFixture,
        title: "Die Postgres-Diagnose konnte nicht geladen werden: connection refused.",
        empty: "Noch keine Tabellen.",
      },
    ]) {
      const { html, text } = render(() => createComponent(screen, { error: "connection refused" }));
      expect({
        title,
        failed: times(html, 'data-k2-part="Failed"'),
        said: times(text, title),
        why: times(text, "connection refused"),
      }).toEqual({
        title,
        failed: 1,
        said: 1,
        why: 1,
      });
      expect(text).toContain("Erneut versuchen");
      expect(text).not.toContain(empty);
    }
  });

  test("a storage without a match says so once: the list with its way back, no chart that repeats it", () => {
    for (const { screen, search, words } of [
      { screen: ValkeyScreenFixture, search: "q=zwetschge", words: "Keine passenden Redis-Präfixe" },
      { screen: PostgresScreenFixture, search: "q=zwetschge", words: "Keine passenden Tabellen" },
    ]) {
      const { html, text } = render(() => createComponent(screen, { search, none: true }));
      expect({ words, said: times(text, words), drawn: html.includes("data-chart-kind") }).toEqual({ words, said: 1, drawn: false });
    }
  });
});
