import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";

// The trash on v2 with its island running: restoring where the old place is unknown or taken asks for a place, and a
// first page the server could not read loads in the browser with a way to try again.
type Call = { kind: "restore" | "trash"; input: unknown; resolve: (response: Response) => void };
const calls: Call[] = [];
const waiting = (kind: Call["kind"], input: unknown) =>
  new Promise<Response>((resolve) => {
    calls.push({ kind, input, resolve });
  });
if (!isServer)
  mock.module("../src/api/client", () => ({
    apiClient: {
      bases: {
        ":baseId": {
          entries: { $get: async () => Response.json({ items: [], next: null }) },
          trash: Object.assign(
            { $get: (input: unknown) => waiting("trash", input) },
            {
              ":id": { restore: { $post: (input: unknown) => waiting("restore", input) } },
            },
          ),
        },
      },
    },
  }));

const load = async () => {
  const dom = createDomTestHarness();
  try {
    return {
      FilesTrash: (await import("../src/frontend/trash/FilesTrash.island")).default,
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

describe("the trash on v2 with its island", () => {
  if (isServer) {
    test.skip("requires DOM runner", () => {});
    return;
  }
  let cleanup: () => Promise<void> = async () => {};
  beforeEach(() => {
    calls.length = 0;
  });
  afterEach(async () => {
    await cleanup();
    cleanup = async () => {};
  });
  const mount = (patch: Record<string, unknown> = {}) => {
    const dom = createDomTestHarness();
    const { FilesTrash, pages, ui } = modules!;
    const dispose = render(
      () =>
        createComponent(ui.LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(FilesTrash, { ...pages.trashStates.papierkorb!(), ...patch });
          },
        }),
      dom.root,
    );
    cleanup = async () => {
      dispose();
      // the dialog's closing leaves its timers; they settle before the document goes
      await dom.settlePopupTimers();
      dom.cleanup();
    };
    return dom;
  };
  const button = (dom: ReturnType<typeof createDomTestHarness>, name: string) =>
    [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) => element.getAttribute("aria-label") === name || element.textContent?.trim() === name,
    );
  const refusal = (code: string, message: string) => Response.json({ code, message }, { status: 409 });

  for (const [code, message, entry, prefilled] of [
    [
      "restore_destination_required",
      "Für diesen Eintrag ist kein Ort bekannt.",
      "Alter Entwurf.pdf",
      "Projekte/Küche Lindqvist/Angebote/Alter Entwurf.pdf",
    ],
    ["path_conflict", "Dort liegt schon etwas.", "Alte Fotos", "Projekte/Bad Oswald/Alte Fotos"],
  ] as const)
    test(`a refusal "${code}" asks for a place and restores there`, async () => {
      const dom = mount();
      await flush();
      button(dom, `${entry} wiederherstellen`)!.click();
      await flush();
      expect(calls.at(-1)?.input).toMatchObject({ query: {} });
      calls.at(-1)!.resolve(refusal(code, message));
      await flush();
      // the dialog names the entry, says why, and starts from the place it had
      const field = dom.document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
      expect(dom.document.querySelector('[role="dialog"]')?.textContent).toContain(message);
      expect(field.value).toBe(prefilled);
      field.value = `Archiv/${entry}`;
      field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      await flush();
      const confirm = [...dom.document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (element) => element.textContent?.trim() === "Wiederherstellen",
      )!;
      confirm.click();
      await flush();
      expect(calls.at(-1)?.input).toMatchObject({ query: { path: `Archiv/${entry}` } });
      calls.at(-1)!.resolve(Response.json({ entry: { path: `Archiv/${entry}` } }));
      await flush();
      expect(dom.document.querySelector('[role="dialog"]')).toBeNull();
      expect(button(dom, `${entry} wiederherstellen`)).toBeUndefined();
    });

  test("two entries go back at the same time, each says where to, and their conflicts are asked in turn", async () => {
    const dom = mount();
    await flush();
    const [first, second] = ["Alter Entwurf.pdf", "Alte Fotos"] as const;
    button(dom, `${first} wiederherstellen`)!.click();
    button(dom, `${second} wiederherstellen`)!.click();
    await flush();
    expect(calls.map((call) => (call.input as { param: { id: string } }).param.id)).toEqual(["t1", "t2"]);
    calls[0]!.resolve(refusal("path_conflict", "Dort liegt schon etwas."));
    calls[1]!.resolve(refusal("path_conflict", "Dort liegt schon etwas."));
    await flush();
    const dialog = () => dom.document.querySelector<HTMLElement>('[role="dialog"]');
    const confirm = (path: string) => {
      const field = dialog()!.querySelector<HTMLInputElement>("input")!;
      field.value = path;
      field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      [...dialog()!.querySelectorAll<HTMLButtonElement>("button")]
        .find((element) => element.textContent?.trim() === "Wiederherstellen")!
        .click();
    };
    expect(dialog()!.textContent).toContain(first);
    confirm(`Archiv/${first}`);
    await flush();
    calls[2]!.resolve(Response.json({ entry: { path: `Archiv/${first}` } }));
    await flush();
    // the toast names the place it went to, not the one it came from
    expect(dom.document.body.textContent).toContain(`Wiederhergestellt unter Archiv/${first}.`);
    expect(dialog()!.textContent).toContain(second);
    confirm(`Archiv/${second}`);
    await flush();
    calls[3]!.resolve(Response.json({ entry: { path: `Archiv/${second}` } }));
    await flush();
    expect(dialog()).toBeNull();
    for (const name of [first, second]) expect(button(dom, `${name} wiederherstellen`)).toBeUndefined();
  });

  test("a first page the server could not read loads in the browser, and a failure there offers to try again", async () => {
    const dom = mount({ page: null });
    await flush();
    expect(calls.at(-1)?.kind).toBe("trash");
    calls.at(-1)!.resolve(Response.json({ code: "unavailable", message: "Filegate ist nicht erreichbar." }, { status: 503 }));
    await flush();
    const failed = dom.root.querySelector('[data-k2-part="Failed"]')!;
    expect(failed.textContent).toBe("Der Papierkorb konnte nicht geladen werden. Erneut versuchen");
    expect(failed.querySelectorAll('[data-k2-part="Illustration"]')).toHaveLength(1);
    button(dom, "Erneut versuchen")!.click();
    await flush();
    const { pages } = modules!;
    calls.at(-1)!.resolve(Response.json({ entries: pages.trashEntries, next: null }));
    await flush();
    expect(dom.root.textContent).not.toContain("nicht geladen");
    expect(dom.root.textContent).toContain("Alter Entwurf.pdf");
  });
});
