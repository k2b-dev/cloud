import { afterEach, describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../ui/test/dom";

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
  const mount = () => {
    const dom = createDomTestHarness();
    delegateEvents(["click"], dom.document);
    const { ItemHistorySection, LocaleProvider } = modules!;
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(ItemHistorySection, { spaceId: "abc123", itemId: "def456" });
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

  test("links the change and its run separately and only when the viewer may follow", async () => {
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    globalThis.fetch = Object.assign(
      () => {
        started.resolve();
        return response.promise;
      },
      { preconnect: realFetch.preconnect },
    );
    const dom = mount();
    // The history waits behind one press, so the open item shows without loading.
    Array.from(dom.document.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === "Verlauf")!
      .click();
    await started.promise;
    expect(dom.document.querySelectorAll('[data-k2-part="Loading"] [data-timeline]')).toHaveLength(2);
    response.resolve(
      json({
        data: [
          entry("1", "Aufgabe erstellt · Lieferungen eintragen", {
            name: "Code von info@",
            href: "/app/mail/m1/code",
            runHref: "/app/mail/m1/code?tab=runs&run=r1",
          }),
          entry("3", "Aufgabe erstellt · legacyJob", { name: "Code von info@", href: null, runHref: null }),
          entry("2", "Aufgabe erstellt", { name: "Code (gelöscht)", href: null, runHref: null }),
        ],
        nextCursor: null,
      }),
    );
    await settle();
    const events = dom.document.querySelectorAll('[data-k2-part="Digest.Entry"]');
    expect(events).toHaveLength(3);
    expect(events[0]?.querySelector("time")?.getAttribute("datetime")).toBe("2026-11-01T09:41:00.000Z");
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

  test("a row opens onto the value before, and only where there is one", async () => {
    globalThis.fetch = (async () =>
      json({
        data: [entry("1", "Status auf „In Arbeit“ gesetzt", undefined, ["Bisher Offen"]), entry("2", "Aufgabe erstellt")],
        nextCursor: null,
      })) as unknown as typeof fetch;
    const dom = mount();
    Array.from(dom.document.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === "Verlauf")!
      .click();
    await settle();
    const [changed, created] = Array.from(dom.document.querySelectorAll('[data-k2-part="Digest.Entry"]'));
    expect(created?.querySelector("button")).toBeNull();
    expect(changed?.textContent).not.toContain("Bisher");
    changed!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
    expect(changed?.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
    expect(changed?.textContent).toContain("Bisher Offen");
  });

  test("a failed load says so and retries in place", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return calls === 1 ? json({ message: "down" }, 503) : json({ data: [entry("1", "Aufgabe erstellt")], nextCursor: null });
    }) as unknown as typeof fetch;
    const dom = mount();
    expect(calls).toBe(0);
    // The history waits behind one press, so the open item shows without loading.
    Array.from(dom.document.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === "Verlauf")!
      .click();
    await settle();
    expect(dom.document.querySelector('[data-k2-part="Failed"]')?.textContent).toContain("Der Verlauf konnte nicht geladen werden.");
    dom.document.querySelector<HTMLButtonElement>('[data-k2-part="Failed"] button')!.click();
    await settle();
    expect(dom.document.body.textContent).toContain("Aufgabe erstellt");
    expect(dom.document.querySelector("[data-timeline] time")?.parentElement?.textContent).toContain("Ben");
    expect(dom.document.querySelector('[data-timeline] [data-k2-part="Avatar"]')).not.toBeNull();
    expect(dom.document.querySelector('[data-k2-part="Failed"]')).toBeNull();
  });
});
