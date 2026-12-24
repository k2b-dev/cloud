import { afterEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";

// The star of a favorite tile with the island running: the tile leaves at once, and the way to every favorite stays.
const posted: unknown[] = [];
let answer: () => Response | Promise<Response> = () => Response.json({ favorite: false });
if (!isServer)
  mock.module("../src/api/client", () => ({
    apiClient: {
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
  const mount = (state = "zuletzt") => {
    const dom = createDomTestHarness();
    const { FilesStart, fixtures, ui } = modules!;
    const dispose = render(
      () =>
        createComponent(ui.LocaleProvider, {
          locale: "de",
          get children() {
            // "zuletzt" has six favorites: the server sends one more than the row holds when more exist
            return createComponent(FilesStart, fixtures.startStates[state]!());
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

  test("a second star does not wait for the first", async () => {
    const waiting: ((response: Response) => void)[] = [];
    answer = () => new Promise((resolve) => waiting.push(resolve));
    const dom = mount();
    const gone = ["Ansicht Front Eiche.jpg", "Angebot 2026-118.pdf"];
    for (const name of gone) star(dom, name).click();
    await flush();
    expect(posted).toHaveLength(2);
    for (const resolve of waiting) resolve(Response.json({ favorite: false }));
    await flush();
    const tiles = [...dom.root.querySelectorAll(".fz-tile .fz-name")].map((name) => name.textContent);
    for (const name of gone) expect(tiles).not.toContain(name);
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

  test("two favorites removed right after each other both reach the server and stay away", async () => {
    const answers = Promise.withResolvers<void>();
    answer = async () => {
      await answers.promise;
      return Response.json({ favorite: false });
    };
    const dom = mount("alle");
    const names = () => [...dom.root.querySelectorAll(".fz-tile .fz-name")].map((name) => name.textContent);
    const [first, second, ...others] = names() as string[];
    star(dom, first!).click();
    await flush();
    star(dom, second!).click();
    await flush();
    expect(posted).toHaveLength(2);
    answers.resolve();
    await flush();
    expect(names()).toEqual(others);
  });

  test("the tile of a folder and its entry in the quick access are one mark and leave together", async () => {
    const dom = mount("alle");
    const quick = () => [...dom.root.querySelectorAll('[data-k2-part="Nav"] a[href*="path="]')].map((link) => link.textContent?.trim());
    expect(quick()).toContain("Küche Lindqvist");
    star(dom, "Küche Lindqvist").click();
    await flush();
    expect(quick()).not.toContain("Küche Lindqvist");
    expect(star(dom, "Küche Lindqvist")).toBeNull();
    expect(posted).toHaveLength(1);
  });
});
