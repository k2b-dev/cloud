import { afterEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../ui/test/dom";
import { historyRow } from "./history-row";

const load = async () => {
  const dom = createDomTestHarness();
  try {
    const { default: ItemHistorySection } = await import("./ItemHistorySection.port");
    const { LocaleProvider } = await import("@k2b/ui");
    return { ItemHistorySection, LocaleProvider };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();

const entry = (
  id: string,
  summary: string,
  origin?: { name: string; href: string | null; runHref: string | null },
  details: string[] = [],
) => ({
  actor: { kind: origin ? "service_account" : "user", displayName: origin ? "machine:name" : "Ben" },
  row: {
    id,
    at: "2026-11-01T09:41:00.000Z",
    icon: "ti ti-code",
    sentence: summary,
    summary,
    by: origin?.name ?? "Ben",
    count: 1,
    details,
    ...(origin ? { origin } : {}),
  },
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe.skipIf(isServer)("A card's history", () => {
  const realFetch = globalThis.fetch;
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    globalThis.fetch = realFetch;
  });
  const NOW = Date.parse("2026-11-01T12:00:00.000Z");
  const mount = (first: ReturnType<typeof entry>[], nextCursor: string | null = null) => {
    const dom = createDomTestHarness();
    delegateEvents(["click"], dom.document);
    const { ItemHistorySection, LocaleProvider } = modules!;
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(ItemHistorySection, {
              spaceId: "abc123",
              itemId: "def456",
              first: { rows: first.map(({ row, actor }) => historyRow(row, { ...actor, id: null, avatarHash: null })), nextCursor },
              now: NOW,
              dateConfig: { locale: "de", timeZone: "Europe/Berlin" },
            });
          },
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    return dom;
  };
  const older = (dom: ReturnType<typeof createDomTestHarness>) =>
    Array.from(dom.document.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Ältere anzeigen");

  test("shows its first rows without a press or a request, and links work and run only where the viewer may follow", () => {
    let requests = 0;
    globalThis.fetch = (async () => {
      requests++;
      return json({ data: [], nextCursor: null });
    }) as unknown as typeof fetch;
    const dom = mount([
      entry("1", "Aufgabe erstellt · Lieferungen eintragen", {
        name: "Code von info@",
        href: "/app/mail/m1/code",
        runHref: "/app/mail/m1/code?tab=runs&run=r1",
      }),
      entry("3", "Aufgabe erstellt · legacyJob", { name: "Code von info@", href: null, runHref: null }),
      entry("2", "Aufgabe erstellt", { name: "Code (gelöscht)", href: null, runHref: null }),
    ]);
    const events = dom.document.querySelectorAll('[data-k2-part="Digest.Entry"]');
    expect(events).toHaveLength(3);
    expect(dom.document.querySelector("button[aria-expanded]")).toBeNull();
    expect(older(dom)).toBeUndefined();
    expect(requests).toBe(0);
    expect(events[0]?.querySelector("time")?.getAttribute("datetime")).toBe("2026-11-01T09:41:00.000Z");
    expect(events[0]?.querySelector("time")?.textContent).toBe("Heute, 10:41");
    expect(events[1]?.querySelector("a")).toBeNull();
    // The row opens the work, the run opens beside it; a work the viewer may not follow opens nothing.
    const links = Array.from(dom.document.querySelectorAll("a")).map((link) => link.getAttribute("href"));
    expect(links).toEqual(["/app/mail/m1/code", "/app/mail/m1/code?tab=runs&run=r1"]);
    expect(events[0]?.querySelector("a")?.textContent).toBe("Aufgabe erstellt · Lieferungen eintragen");
    expect(events[0]?.querySelector("time")?.parentElement?.textContent).toContain("Code von info@");
    expect(events[1]?.textContent).toContain("Aufgabe erstellt · legacyJob");
    expect(events[2]?.textContent).toContain("Code (gelöscht)");
    expect(dom.document.body.textContent).not.toContain("machine:name");
  });

  test("a row opens onto the value before, and only where there is one", () => {
    const dom = mount([entry("1", "Status auf „In Arbeit“ gesetzt", undefined, ["Bisher Offen"]), entry("2", "Aufgabe erstellt")]);
    const [changed, created] = Array.from(dom.document.querySelectorAll('[data-k2-part="Digest.Entry"]'));
    expect(created?.querySelector("button")).toBeNull();
    expect(changed?.textContent).not.toContain("Bisher");
    changed!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    expect(changed?.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
    expect(changed?.textContent).toContain("Bisher Offen");
  });

  test("older rows load behind one press; a failed load says so, keeps the rows and retries in place", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost/");
      asked.push(`${url.pathname}?cursor=${url.searchParams.get("cursor")}`);
      return asked.length === 1 ? json({ message: "down" }, 503) : json({ data: [entry("1", "Aufgabe erstellt")], nextCursor: null });
    }) as unknown as typeof fetch;
    const dom = mount([entry("2", "Priorität auf „Hoch“ gesetzt")], "older");
    older(dom)!.click();
    await settle();
    const notice = dom.document.querySelector('[data-k2-part="Notice"]');
    expect(notice?.textContent).toContain("Der Verlauf konnte nicht geladen werden.");
    expect(dom.document.body.textContent).toContain("Priorität auf „Hoch“ gesetzt");
    Array.from(notice!.querySelectorAll("button")).at(-1)!.click();
    await settle();
    expect(asked).toEqual(Array(2).fill("/api/spaces/abc123/items/def456/activity?cursor=older"));
    expect(dom.document.querySelectorAll('[data-k2-part="Digest.Entry"]')).toHaveLength(2);
    expect(dom.document.body.textContent).toContain("Aufgabe erstellt");
    expect(dom.document.querySelector("[data-timeline] time")?.parentElement?.textContent).toContain("Ben");
    expect(dom.document.querySelector('[data-timeline] [data-k2-part="Avatar"]')).not.toBeNull();
    expect(dom.document.querySelector('[data-k2-part="Notice"]')).toBeNull();
    expect(older(dom)).toBeUndefined();
  });
});
