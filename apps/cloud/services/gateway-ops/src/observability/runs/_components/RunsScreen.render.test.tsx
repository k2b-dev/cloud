import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../packages/ui/test/dom";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "gateway-ops-runs-screen-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { RunsScreenFixture } = await import("./RunsScreen.browser-fixture");
const { default: RunRecordPane } = await import("./RunRecordPane");
const { LocaleProvider } = await import("@k2b/ui");

const dom = createDomTestHarness();
dom.cleanup();
const parser = new dom.window.DOMParser();

/**
 * The server picture of an address: its document and the text a person reads. A chart's drawing is no text, and its
 * inline style stops the test parser, so it leaves before parsing.
 */
const render = (search: string) => {
  const html = renderToString(() => createComponent(RunsScreenFixture, { search })).replace(/<svg[\s\S]*?<\/svg>/g, "");
  const body = parser.parseFromString(html, "text/html").body;
  const copy = parser.parseFromString(html, "text/html").body;
  for (const element of copy.querySelectorAll("*")) element.after(" ");
  return { body, text: copy.textContent?.replace(/\s+/g, " ") ?? "" };
};

describe("the runs list on the server", () => {
  test("every kind stands in its own group with its newest runs and a way to all of them", () => {
    const { body, text } = render("");
    for (const kind of ["Jobs", "Workflows", "Zustellungen", "Dead Letters"]) expect(text).toContain(kind);
    expect(text).toContain("Alle 48 Jobs zeigen");
    expect(text).toContain("Alle 30 Zustellungen zeigen");
    expect(text).toContain("Postfach abgleichen");
    // a run's state in colour, symbol and word; its app with the app's symbol
    expect(text).toContain("Fehlgeschlagen");
    expect(body.querySelector('[data-name="player-play"]')).not.toBeNull();
    expect(text).toContain("Notizbücher");
    // workflow runs and dead letters open their own records
    const links = ["kind=workflow", "kind=deadLetter"].flatMap((search) =>
      [...render(search).body.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    );
    expect(links).toContain("/admin/observability/workflows?run=00000000-0000-4000-8000-000000000000");
    expect(links).toContain("/admin/observability/nats/sync?storeApp=mail&kind=queue&store=send&message=m-1");
    expect(text).not.toContain("Wird geladen");
  });

  test("one kind pages through all of its runs; a filter narrows them", () => {
    const one = render("kind=job");
    expect(one.text).toContain("48 von 48 Läufen");
    expect(one.text).not.toContain("Alle 48 Jobs zeigen");
    const failed = render("kind=job&status=failed");
    expect(failed.text).toContain("7 von 7 Läufen");
    const statuses = [...failed.body.querySelectorAll('[data-k2-part="Table"] tbody tr[data-virtual-index]')].map(
      (row) => row.textContent ?? "",
    );
    expect(statuses.length).toBe(7);
    expect(statuses.every((row) => row.includes("Fehlgeschlagen"))).toBe(true);
  });

  test("no match offers to reset; an open job run shows its record and events beside the list", () => {
    expect(render("q=gibtesnicht").text).toContain("Keine Läufe passen zu diesen Filtern.");
    const open = render(`kind=job&run=job:${"0".repeat(32)}:${"3".repeat(16)}`);
    expect(open.text).toContain("Zeitüberschreitung nach 30 s");
    expect(open.text).toContain("index.timeout");
    expect(open.text).toContain("notebooks:reindex");
  });

  test("the schedules tab lists schedules with their next run and a way to run them now", () => {
    const { text } = render("tab=schedules");
    expect(text).toContain("nightly-calendar-sync");
    expect(text).toContain("0 3 * * *");
    expect(text).toContain("Jetzt ausführen");
  });

  test("a workflow filter from a link names the definition, not its ID", () => {
    const id = "00000000-0000-4000-8000-000000000000";
    const { text } = render(`kind=workflow&workflow=${id}`);
    expect(text).toContain("Workflow-Definition ist Neue Anfrage zuordnen");
    expect(text).not.toContain(`ist ${id}`);
  });

  test("the hero says what failed in the window, the figures beside it, the exceptions in one line", () => {
    const mixed = render("").text;
    // the failed jobs and deliveries are the hero; the figures a person reads them against stand beside it
    expect(mixed).toContain("10 Läufe fehlgeschlagen in 24 Std");
    expect(mixed).toContain("Laufen gerade 1");
    expect(mixed).toMatch(/Erfolgreich 1\.284\s?p95 12,4 Sek\./);
    expect(mixed).toMatch(/Zugestellt 97,7 %\s?von 1\.502 Zustellungen/);
    // each exception names its count and the runs it means, and leads to them
    expect(mixed).toContain("7 fehlgeschlagen · Nachtabgleich Kalender");
    expect(mixed).toContain("3 fehlgeschlagen");
    expect(mixed).toContain("1 hängt");
    // beside the other kinds the lanes draw the newest job runs the list already holds, and say how many
    expect(mixed).toContain("Verlauf");
    expect(mixed).toContain("neueste 20 von 48 Jobs je Quelle");
    expect(mixed).toContain("Läufe53+");
    const jobs = render("kind=job").text;
    expect(jobs).toContain("7 Läufe fehlgeschlagen in 24 Std");
    expect(jobs).not.toContain("Zugestellt");
    const deliveries = render("kind=delivery").text;
    expect(deliveries).toMatch(/Offene Zustellungen 2/);
    expect(deliveries).toContain("Unterdrückt 29");
    expect(deliveries).not.toContain("Laufen gerade");
  });

  test("only jobs: their lanes stand above the list, a mark opens its run; an open run takes the room", () => {
    const { body, text } = render("kind=job");
    expect(text).toContain("Verlauf");
    // a lane per source; a slice with a run links to it
    expect(body.querySelectorAll(".gw-rn-lanes > a.gw-rn-ln").length).toBe(4);
    expect(body.querySelector('.gw-rn-tk a[href*="run=job"]')).not.toBeNull();
    const open = render(`kind=job&run=job:${"0".repeat(32)}:${"3".repeat(16)}`).text;
    expect(open).not.toContain("Verlauf");
  });

  test("per minute: the successful runs the list cannot show one by one, counted per minute and job", () => {
    const { body, text } = render("tab=minutes");
    expect(text).toContain("Kurze erfolgreiche Läufe werden nur je Minute gezählt");
    expect(text).toMatch(/[\d.]+ erfolgreiche Läufe/);
    expect(text).toContain("Postfach abgleichen");
    const table = body.querySelector('[data-k2-part="Table"] table')!;
    expect(table.getAttribute("aria-rowcount")).toBe("-1");
    const rendered = table.querySelectorAll("tbody tr[data-virtual-index]").length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(100);
    expect(render("tab=minutes&page=2").text).toContain("Erste Seite");
    const tab = [...body.querySelectorAll("a")].find((link) => link.textContent?.includes("Je Minute"));
    expect(tab?.getAttribute("aria-current")).toBe("page");
  });

  test("a delivered notification whose mail bounced afterwards says so beside its delivery", () => {
    const { text } = render("kind=delivery");
    expect(text).toContain("Mia Muster · E-Mail · E-Mail: unzustellbar");
  });

  test("a parameter the list cannot apply is named, not dropped", () => {
    expect(render("window=2d").text).toContain("window=2d");
  });

  test("a kind whose store does not answer offers Retry, and the other kinds still show their runs", () => {
    const html = renderToString(() => createComponent(RunsScreenFixture, { search: "", data: "storefailed" })).replace(
      /<svg[\s\S]*?<\/svg>/g,
      "",
    );
    const body = parser.parseFromString(html, "text/html").body;
    const notice = [...body.querySelectorAll('[data-k2-part="Notice"][data-tone="bad"]')].find((element) =>
      element.textContent?.includes("Zustellungen waren nicht lesbar"),
    );
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(notice?.textContent).toContain("Erneut versuchen");
    expect(notice?.textContent).toContain("Die anderen Arten zeigen, was sie haben.");
    const onlyKind = renderToString(() => createComponent(RunsScreenFixture, { search: "kind=delivery", data: "storefailed" }));
    expect(onlyKind).toContain("Zustellungen waren nicht lesbar.");
    expect(onlyKind).not.toContain("Die anderen Arten zeigen, was sie haben.");
    for (const element of body.querySelectorAll("*")) element.after(" ");
    const text = body.textContent?.replace(/\s+/g, " ") ?? "";
    expect(text).toContain("Jobs");
    expect(text).toContain("Workflows");
  });
});

describe("a delivery's record", () => {
  const record = (outgoingMailStatus: string | null) => {
    const html = renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(RunRecordPane, {
            ref: { kind: "delivery", id: "22222222-0000-4000-8000-000000000001" },
            record: {
              record: {
                kind: "delivery",
                item: {
                  id: "22222222-0000-4000-8000-000000000001",
                  appId: "mail",
                  title: "Neue Nachricht",
                  label: "Nachricht",
                  status: "delivered",
                  recipientLabel: "Mia Muster",
                  channel: "email",
                  destinationLabel: "m***@example.test",
                  attemptCount: 1,
                  outgoingMailStatus,
                  errorMessage: null,
                  targetHref: null,
                  createdAt: new Date("2026-11-24T09:00:00Z"),
                  deliveredAt: new Date("2026-11-24T09:00:01Z"),
                } as never,
              },
              error: null,
            },
            timeZone: "Europe/Berlin",
            closeHref: "/admin/observability/runs",
            kindLabel: "Zustellung",
            app: { label: "Mail", icon: "mail", color: "#2563eb" },
          });
        },
      }),
    );
    const body = parser.parseFromString(html, "text/html").body;
    for (const element of body.querySelectorAll("*")) element.after(" ");
    return body.textContent?.replace(/\s+/g, " ") ?? "";
  };

  test("names its mail's state only where it says more than the delivery, once and without a prefix", () => {
    const bounced = record("bounced");
    expect(bounced).toContain("E-Mail Unzustellbar");
    expect(bounced).not.toContain("E-Mail: ");
    expect(record("sent")).not.toContain("Gesendet");
    expect(record(null)).not.toContain("Unzustellbar");
  });
});
