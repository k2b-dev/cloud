import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";

// The shares on v2 with their island running: a first page the server could not read loads in the browser, and a
// failure there offers to try again until the links appear.
const asked: { input: unknown; resolve: (response: Response) => void }[] = [];
if (!isServer)
  mock.module("../src/api/client", () => ({
    apiClient: {
      bases: { ":baseId": { entries: { $get: async () => Response.json({ items: [], next: null }) } } },
      shares: Object.assign(
        {
          $get: (input: unknown) =>
            new Promise<Response>((resolve) => {
              asked.push({ input, resolve });
            }),
        },
        { ":id": { revoke: { $post: async () => Response.json({}) } } },
      ),
    },
  }));

const load = async () => {
  const dom = createDomTestHarness();
  try {
    return {
      FilesShares: (await import("../src/frontend/shares/FilesShares.island")).default,
      pages: await import("../src/frontend/v2/files-pages.fixture"),
      ui: await import("@k2b/ui"),
    };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

describe("the shares on v2 with their island", () => {
  if (isServer) {
    test.skip("requires DOM runner", () => {});
    return;
  }
  let cleanup: () => Promise<void> = async () => {};
  beforeEach(() => {
    asked.length = 0;
  });
  afterEach(async () => {
    await cleanup();
    cleanup = async () => {};
  });

  test("a first page the server could not read loads in the browser, and a failure there offers to try again", async () => {
    const dom = createDomTestHarness();
    const { FilesShares, pages, ui } = modules!;
    const dispose = render(
      () =>
        createComponent(ui.LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(FilesShares, { ...pages.sharesStates.freigaben!(), page: null });
          },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      await dom.settlePopupTimers();
      dom.cleanup();
    };
    await flush();
    expect(asked).toHaveLength(1);
    asked[0]!.resolve(Response.json({ code: "unavailable", message: "Die Freigaben sind gerade nicht erreichbar." }, { status: 503 }));
    await flush();
    const failed = dom.root.querySelector('[data-k2-part="Failed"]')!;
    expect(failed.textContent).toBe("Die Freigaben konnten nicht geladen werden. Erneut versuchen");
    expect(failed.querySelectorAll('[data-k2-part="Illustration"]')).toHaveLength(1);
    expect(dom.root.textContent).not.toContain("Front für Kundin");
    [...dom.document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Erneut versuchen")!
      .click();
    await flush();
    expect(asked).toHaveLength(2);
    asked[1]!.resolve(Response.json({ items: pages.shareItems, next: null }));
    await flush();
    expect(dom.root.textContent).not.toContain("nicht geladen");
    expect(dom.root.textContent).toContain("Front für Kundin");
  });

  test("a link that shares more than five things names all of them on request", async () => {
    const dom = createDomTestHarness();
    // happy-dom has no layout; the open link's head watches its own place in the column
    const observer = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
    const still = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, writable: true, value: still });
    const { FilesShares, pages, ui } = modules!;
    const open = { ...pages.shareItems[1]!, id: "many", items: Array.from({ length: 7 }, (_, index) => `Mappe ${index + 1}`) };
    const dispose = render(
      () =>
        createComponent(ui.LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(FilesShares, { ...pages.sharesStates.freigaben!(), open });
          },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      if (observer) Object.defineProperty(globalThis, "IntersectionObserver", observer);
      else Reflect.deleteProperty(globalThis, "IntersectionObserver");
      await dom.settlePopupTimers();
      dom.cleanup();
    };
    await flush();
    const detail = () => dom.root.querySelector("[data-detail]")!;
    const all = () =>
      [...detail().querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Alle 7 anzeigen");
    expect(detail().textContent).toContain("Mappe 5");
    expect(detail().textContent).not.toContain("Mappe 6");
    all()!.click();
    await flush();
    expect(detail().textContent).toContain("Mappe 7");
    expect(all()).toBeUndefined();
  });
});
