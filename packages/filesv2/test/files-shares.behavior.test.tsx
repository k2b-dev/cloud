import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../ui/test/dom";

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
    expect(dom.root.textContent).toContain("Deine Freigaben ließen sich nicht laden.");
    expect(dom.root.textContent).not.toContain("Front für Kundin");
    [...dom.document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Erneut versuchen")!
      .click();
    await flush();
    expect(asked).toHaveLength(2);
    asked[1]!.resolve(Response.json({ items: pages.shareItems, next: null }));
    await flush();
    expect(dom.root.textContent).not.toContain("ließen sich nicht laden");
    expect(dom.root.textContent).toContain("Front für Kundin");
  });
});
