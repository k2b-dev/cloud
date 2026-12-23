import { describe, expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../_harness/ssr-test-plugin";

const { default: Automations } = await import("./Automations.island.tsx");
const { SWITCHER, WERKSTATT_BASE } = await import("../_fixtures/bases");
const { werkstattBaseCode, werkstattCode } = await import("../_fixtures/code");
const { v2Paths } = await import("../paths");
const { LocaleProvider } = await import("@k2b/ui");

// A base's Code as the server renders it: the first HTML holds the sidebar's group Seiten, the Code's head and either
// its overview, the empty state with the base's suggestions or the note about a refused run; nothing waits.

const text = (html: string) => html.replace(/<!--[^>]*-->/g, "");
const render = (children: () => JSX.Element) =>
  text(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return children();
        },
      }),
    ),
  );
const PAGE = v2Paths.automations(WERKSTATT_BASE.id);

describe("Grids v2 › Automationen on the server", () => {
  test("an incomplete template install has a persistent retry alongside the shared Code page", () => {
    const html = render(() =>
      createComponent(Automations, {
        base: WERKSTATT_BASE,
        bases: SWITCHER,
        code: werkstattCode({ empty: true }),
        nav: werkstattBaseCode(false, false),
        templateCode: true,
      }),
    );
    expect(html).toContain("Der Code ist noch nicht gespeichert");
    expect(html).toContain("Code installieren");
    expect(html).not.toContain("USt-Automation");
    expect(html).not.toContain("der Vorlage");
    expect(html).toContain("Noch kein Code für Werkstatt");
    expect(html.indexOf("<h1")).toBeLessThan(html.indexOf('data-k2-part="Notice"'));
  });
  test("the sidebar's Seiten hold the Code's pages and Automationen, current; the Code's head stands in the pane", () => {
    const html = render(() =>
      createComponent(Automations, { base: WERKSTATT_BASE, bases: SWITCHER, code: werkstattCode(), nav: werkstattBaseCode() }),
    );
    expect(html).toContain("Seiten");
    expect(html).toContain(`href="${v2Paths.codePage(WERKSTATT_BASE.id, "/code/c_w7f3a9/rechnung")}"`);
    expect(html).toContain(`href="${v2Paths.codePage(WERKSTATT_BASE.id, "/code/c_w7f3a9/mahnliste")}"`);
    expect(html).toMatch(new RegExp(`href="${PAGE}"[^>]*aria-current="page"|aria-current="page"[^>]*href="${PAGE}"`));
    expect(html).toContain("Code von Werkstatt");
    expect(html).not.toContain("keinen Zugriff");
    expect(html).not.toMatch(/data-k2-loading|aria-busy="true"/);
  });

  test("without Code the page says what it brings and offers three requests and the CLI command", () => {
    const html = render(() =>
      createComponent(Automations, {
        base: WERKSTATT_BASE,
        bases: SWITCHER,
        code: werkstattCode({ empty: true }),
        nav: werkstattBaseCode(false, false),
      }),
    );
    expect(html).toContain("Noch kein Code für Werkstatt.");
    expect(html).toContain("Mit Code bekommt die Base eigene Seiten");
    expect(html.match(/<li><button type="button"/g)?.length).toBe(3);
    expect(html.replace(/<[^>]*>/g, "")).toContain("cld code init grids/werkstatt");
    expect(html).not.toContain("--owner-type");
  });

  test("the short reference retains Unicode names and quotes names with spaces", () => {
    const html = render(() =>
      createComponent(Automations, {
        base: { ...WERKSTATT_BASE, name: "İstanbul Centre" },
        bases: SWITCHER,
        code: werkstattCode({ empty: true }),
        nav: werkstattBaseCode(false, false),
      }),
    );
    const words = html.replace(/<[^>]*>/g, "");
    expect(words).toMatch(/cld code init (?:'|&#39;)grids\/İstanbul centre(?:'|&#39;)/);
  });

  test.each(["Werkstatt", "WERKSTATT", "werkstatt"])("another visible base named %s makes the command use this base's ID", (name) => {
    const html = render(() =>
      createComponent(Automations, {
        base: WERKSTATT_BASE,
        bases: [...SWITCHER, { id: "22222222-2222-4222-8222-222222222222", name }],
        code: werkstattCode({ empty: true }),
        nav: werkstattBaseCode(false, false),
      }),
    );
    const words = html.replace(/<[^>]*>/g, "");
    expect(words).toContain(`cld code init grids/${WERKSTATT_BASE.id}`);
    expect(words).not.toContain("cld code init grids/werkstatt");
  });

  test("a run refused at the base: the head says access is missing, Rights offers Zugriff geben for the base", () => {
    const at = (tab?: string) =>
      render(() =>
        createComponent(Automations, {
          base: WERKSTATT_BASE,
          bases: SWITCHER,
          code: werkstattCode({ refused: true, tab }),
          nav: werkstattBaseCode(true),
        }),
      );
    // the head names the Code's account and the refused base (the shared page's sentence)
    expect(at()).toContain("„Code von Werkstatt“ hat keinen Zugriff auf Werkstatt.");
    const rights = at("rights");
    expect(rights).toContain("Datensätze lesen");
    expect(rights).toContain("Datensatz ändern");
    expect(rights).toContain("zuerst in Version 4");
    expect(rights).not.toContain("Unterhaltungen lesen");
    expect(rights).not.toContain('class="cloud-code__refusal"');
    // Grids opens the access dialog of its bases, so the refused right offers the grant instead of the handle
    expect(rights).toContain("Zugriff geben");
    expect(rights).not.toContain("Kennung kopieren");
  });

  test("a member who may not see the Code: its head, the lock line and the pages Core lets them open", () => {
    const html = render(() =>
      createComponent(Automations, {
        base: WERKSTATT_BASE,
        bases: SWITCHER,
        code: werkstattCode({ hidden: true }),
        nav: werkstattBaseCode(),
      }),
    );
    expect(html).toContain('data-state="hidden"');
    expect(html).toContain("Code von Werkstatt");
    expect(html).toContain("Nur wer den Code bearbeiten darf, sieht ihn.");
    expect(html).toContain("Wer Werkstatt verwaltet, kann das Recht „Bearbeiten“ erteilen.");
    expect(html).toContain("Verfügbare Seiten");
    expect(html).not.toContain('href="/code/c_w7f3a9/');
    expect(html).toContain("/rechnung");
    expect(html).toContain("/mahnliste");
    expect(html).not.toContain('class="cp-tabs"');
  });
});
