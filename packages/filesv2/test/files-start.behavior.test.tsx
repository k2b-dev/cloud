import { afterEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../ui/test/dom";

// The star of a favorite tile with the island running: the tile leaves at once, and the way to every favorite stays.
const posted: unknown[] = [];
let answer: () => Response | Promise<Response> = () => Response.json({ favorite: false });
if (!isServer)
  mock.module("../src/api/client", () => ({
    apiClient: {
      favorites: { $get: async () => Response.json(modules!.fixtures.favorites) },
      bases: {
        ":baseId": {
          favorite: {
            $post: async (input: unknown) => {
              posted.push(input);
              return answer();
            },
          },
          entries: { $get: async () => Response.json({ items: [], next: null }) },
        },
      },
    },
  }));

const load = async () => {
  const dom = createDomTestHarness();
  try {
    return {
      FilesStart: (await import("../src/frontend/start/FilesStart.island")).default,
      fixtures: await import("../src/frontend/start/files-start.fixture"),
      ui: await import("@k2b/ui"),
    };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("Zuletzt with its island", () => {
  if (isServer) {
    test.skip("requires DOM runner", () => {});
    return;
  }
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    posted.length = 0;
    answer = () => Response.json({ favorite: false });
  });
  const mount = (failed = false) => {
    const dom = createDomTestHarness();
    const { FilesStart, fixtures, ui } = modules!;
    const dispose = render(
      () =>
        createComponent(ui.LocaleProvider, {
          locale: "de",
          get children() {
            // six favorites: the server sends one more than the row holds when more exist
            return createComponent(FilesStart, {
              ...fixtures.startStates.zuletzt!(),
              ...(failed ? { favorites: null, recent: null } : {}),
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
  const star = (dom: ReturnType<typeof createDomTestHarness>, name: string) =>
    dom.root.querySelector<HTMLButtonElement>(`.fz-star button[aria-label="${name} aus den Favoriten entfernen"]`)!;

  test("removing a favorite keeps the way to all of them, and the next favorite takes its place", async () => {
    const dom = mount();
    expect(dom.root.querySelectorAll(".fz-tile")).toHaveLength(5);
    star(dom, "Ansicht Front Eiche.jpg").click();
    await flush();
    expect(posted).toHaveLength(1);
    const tiles = () => [...dom.root.querySelectorAll(".fz-tile .fz-name")].map((name) => name.textContent);
    expect(tiles()).not.toContain("Ansicht Front Eiche.jpg");
    // the sixth favorite moves up, and "Alle anzeigen" stays: more may exist than the server sent
    expect(dom.root.querySelectorAll(".fz-tile")).toHaveLength(5);
    expect(dom.root.querySelector('a[href="/app/filesv2?favorites=all"]')).not.toBeNull();
  });

  test("retrying favorites leaves failed recent files and available news in place", async () => {
    const dom = mount(true);
    expect(dom.root.textContent).toContain("Favoriten ließen sich nicht laden.");
    const news = dom.root.querySelector(".fz-feed");
    expect(news).not.toBeNull();
    const retry = [...dom.root.querySelectorAll<HTMLButtonElement>(".fz-page > .fz:first-child button")].find(
      (button) => button.textContent?.trim() === "Erneut versuchen",
    );
    retry!.click();
    await flush();
    expect(star(dom, "Ansicht Front Eiche.jpg")).not.toBeNull();
    expect(dom.root.textContent).toContain("Die zuletzt geöffneten Dateien ließen sich nicht laden.");
    expect(dom.root.querySelector(".fz-feed")).toBe(news);
  });
  test("two stars can be removed before either request completes", async () => {
    const first = Promise.withResolvers<Response>();
    answer = () => (posted.length === 1 ? first.promise : Response.json({ favorite: false }));
    const dom = mount();
    star(dom, "Ansicht Front Eiche.jpg").click();
    star(dom, "Angebot 2026-118.pdf").click();
    await flush();
    expect(posted).toHaveLength(2);
    first.resolve(Response.json({ code: "unavailable", message: "Storage unavailable" }, { status: 503 }));
    await flush();
    expect(star(dom, "Ansicht Front Eiche.jpg")).not.toBeNull();
    expect(star(dom, "Angebot 2026-118.pdf")).toBeNull();
  });
  test("a favorite the server keeps comes back", async () => {
    answer = () => Response.json({ code: "unavailable", message: "Storage unavailable" }, { status: 503 });
    const dom = mount();
    star(dom, "Angebot 2026-118.pdf").click();
    await flush();
    expect(posted).toHaveLength(1);
    expect(dom.root.querySelectorAll(".fz-tile")).toHaveLength(5);
    expect(star(dom, "Angebot 2026-118.pdf")).not.toBeNull();
  });
});
