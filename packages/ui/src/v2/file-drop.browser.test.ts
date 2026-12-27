import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-file-drop.client";
import type {} from "../../test/v2-file-drop.fixture";
import type {} from "../../test/v2-file-drop-dialog.client";

// A place to drop or pick files (`FileDrop`) and the page as one (`FileDropTarget`), test/v2-file-drop.fixture.tsx and
// test/v2-file-drop-dialog.client.tsx: dragged files turn the place's edge whole and its words to release, a drop or a
// pick hands the files over, a kind `accept` rules out is rejected (wholly or in part); a drag that ends elsewhere
// (Escape, dragend, a hidden page, leaving the window) ends the edge; of two page targets the innermost active one
// takes a drop; behind a modal dialog the page takes nothing; at rest nothing shows the app's colour, also in a
// dialog on the phone. Rendered on the server and hydrated, in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const app = "#eab308";
const appRgb = "rgb(234, 179, 8)";
const testCss = `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .k2-pane { position: relative; } .k2-ui { --k2-app: ${app}; }`;

let browser: Browser;
let client: string;
let dialog: string;
let server: { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-file-drop-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-file-drop.server.tsx", "ssr"));
  const { render }: { render: () => { html: string; script: string } } = await import(serverFile);
  server = render();
  [client, dialog, browser] = await Promise.all([
    bundleV2Entry("v2-file-drop.client.tsx", "dom"),
    bundleV2Entry("v2-file-drop-dialog.client.tsx", "dom"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const withPage = async (phone: boolean, run: (page: Page) => Promise<void>, inDialog = false) => {
  const context = await browser.newContext(
    phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 800 } },
  );
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${inDialog ? "" : server.script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${inDialog ? "" : server.html}</div></body></html>`,
    );
    if (inDialog) {
      await page.addScriptTag({ content: dialog });
      await page.waitForFunction(() => window.__k2Mounted === true);
    } else {
      await page.evaluate(() => {
        window.__k2Sent = document.getElementById("root")!.cloneNode(true);
      });
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Hydrated === true);
    }
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Drags files of the given names and kinds onto `selector` (dragenter, dragover), drops them unless `drop` is false. */
const drag = (page: Page, selector: string, files: [string, string][], drop = true) =>
  page.evaluate(
    ([target, list, release]) => {
      const zone = document.querySelector(target)!;
      const data = new DataTransfer();
      for (const [name, type] of list) data.items.add(new File(["x"], name, { type }));
      const fire = (type: string, at: EventTarget) =>
        at.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
      fire("dragenter", zone);
      fire("dragover", zone);
      if (release) fire("drop", zone);
    },
    [selector, files, drop] as const,
  );

const received = (page: Page) => page.evaluate(() => window.__k2Files);
const image: [string, string] = ["Foto.jpg", "image/jpeg"];
const pageTarget = (page: Page) => page.locator('[data-k2-part="FileDropTarget"]').first();

test("1440 px: dragged files turn the edge whole and the words to release; a drop hands them over", async () => {
  await withPage(false, async (page) => {
    const zone = page.locator(".k2-file-drop-zone");
    await page.getByText("Dateien hierher ziehen", { exact: true }).waitFor({ state: "visible" });
    await drag(page, ".k2-file-drop-zone", [["Lageplan.png", "image/png"]], false);
    await page.getByText("Zum Anhängen loslassen", { exact: true }).waitFor({ state: "visible" });
    expect(await zone.evaluate((element) => getComputedStyle(element).borderTopStyle)).toBe("solid");
    await drag(page, ".k2-file-drop-zone", [
      ["Angebot.pdf", "application/pdf"],
      ["Lageplan.png", "image/png"],
    ]);
    await page.waitForFunction(() => window.__k2Files.length > 0);
    // the place took it; the page's targets around it nothing
    expect(await received(page)).toEqual(["drop:Angebot.pdf,Lageplan.png"]);
    await page.getByText("Dateien hierher ziehen", { exact: true }).waitFor({ state: "visible" });
  });
});

test("1440 px: the note's words stand evenly apart: or, the button, the dot, the hint", async () => {
  await withPage(false, async (page) => {
    const gaps = await page.locator(".k2-file-drop-note").evaluate((note) => {
      const parts = [...note.children].filter((part) => part.getClientRects().length > 0).map((part) => part.getBoundingClientRect());
      return parts.slice(1).map((part, index) => Math.round(part.left - parts[index]!.right));
    });
    expect(gaps).toEqual([4, 4, 4]);
  });
});

test("1440 px: a kind the place does not take is rejected; picking files hands them over", async () => {
  await withPage(false, async (page) => {
    await drag(page, ".k2-file-drop-zone", [["notes.zip", "application/zip"]]);
    await page.waitForFunction(() => window.__k2Files.length > 0);
    expect(await received(page)).toEqual(["reject:notes.zip"]);
    await page
      .locator(".k2-file-drop input[type=file]")
      .setInputFiles([{ name: "Rechnung.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") }]);
    await page.waitForFunction(() => window.__k2Files.length > 1);
    expect(await received(page)).toEqual(["reject:notes.zip", "drop:Rechnung.pdf"]);
  });
});

test("390 px, touch: the place is its one button, framed, above the hint, without words about dragging", async () => {
  await withPage(true, async (page) => {
    const choose = page.locator(".k2-file-drop-note > .k2-btn");
    await choose.waitFor({ state: "visible" });
    const look = await choose.evaluate((button) => ({
      framed: getComputedStyle(button).borderTopColor !== "rgba(0, 0, 0, 0)",
      tall: Math.round(button.getBoundingClientRect().height) >= 32,
    }));
    expect(look).toEqual({ framed: true, tall: true });
    await page.getByText("Dateien hierher ziehen", { exact: true }).waitFor({ state: "hidden" });
    await page.locator(".k2-file-drop-hint").waitFor({ state: "visible" });
    expect(await page.locator(".k2-file-drop .k2-btn").count()).toBe(1);
  });
});

for (const phone of [false, true])
  test(`${phone ? "390 px" : "1440 px"}, at rest in a dialog: nothing shows the app's colour, the dialog's frame holds no focus`, async () => {
    await withPage(
      phone,
      async (page) => {
        await page.locator(".k2-file-drop").waitFor({ state: "visible" });
        const found = await page.evaluate((accent) => {
          const marked = [...document.querySelectorAll<HTMLElement>("body *")].filter((element) => {
            if (element.getClientRects().length === 0) return false;
            const style = getComputedStyle(element);
            const sides = [
              [style.borderTopColor, style.borderTopWidth],
              [style.borderRightColor, style.borderRightWidth],
              [style.borderBottomColor, style.borderBottomWidth],
              [style.borderLeftColor, style.borderLeftWidth],
            ];
            const edged = sides.some(([color, width]) => color === accent && Number.parseFloat(width!) > 0);
            const outlined = style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0;
            return edged || outlined;
          });
          return {
            marked: marked.map((element) => `${element.tagName}.${element.className}`),
            frameFocused: document.activeElement?.classList.contains("k2-dialog") ?? false,
          };
        }, appRgb);
        expect(found).toEqual({ marked: [], frameFocused: false });
      },
      true,
    );
  });

test("behind a modal dialog the page takes nothing: not a drop on the dialog's place, not one beside it", async () => {
  await withPage(
    false,
    async (page) => {
      await drag(page, ".k2-file-drop-zone", [image]);
      await page.waitForFunction(() => window.__k2Files.length > 0);
      await drag(page, ".k2-dialog .k2-text", [image]);
      await settled(page);
      expect(await received(page)).toEqual(["drop:Foto.jpg"]);
      await pageTarget(page).waitFor({ state: "hidden" });
    },
    true,
  );
});

test("of two page targets the innermost active one takes a drop; one that is off takes nothing and hands it on", async () => {
  await withPage(false, async (page) => {
    const take = async (selector: string) => {
      await page.evaluate(() => {
        window.__k2Files.length = 0;
      });
      await drag(page, selector, [image]);
      await settled(page);
      return received(page);
    };
    expect(await take(".zz-box")).toEqual(["box:Foto.jpg"]);
    expect(await take(".k2-pane > .k2-scroll > .k2-text")).toEqual(["page:Foto.jpg"]);
    await page.evaluate(() => window.__k2Off.box(true));
    expect(await take(".zz-box")).toEqual(["page:Foto.jpg"]);
    await page.evaluate(() => {
      window.__k2Off.box(false);
      window.__k2Off.page(true);
    });
    expect(await take(".zz-box")).toEqual(["box:Foto.jpg"]);
  });
});

test("the page takes a drop on an editor inside it before the editor reads it; with no target on the editor has it", async () => {
  await withPage(false, async (page) => {
    await drag(page, ".zz-editor", [image]);
    await settled(page);
    expect(await received(page)).toEqual(["page:Foto.jpg"]);
    await page.evaluate(() => {
      window.__k2Files.length = 0;
      window.__k2Off.page(true);
      window.__k2Off.box(true);
    });
    await drag(page, ".zz-editor", [image]);
    await settled(page);
    expect(await received(page)).toEqual(["editor:Foto.jpg"]);
  });
});

test("a drop on a FileDrop in a shadow root is the FileDrop's, not the page's", async () => {
  await withPage(false, async (page) => {
    await page.evaluate(() => {
      // the place to drop moves, with its listeners, into an open shadow root of its own
      const place = document.querySelector(".k2-file-drop")!;
      const host = document.createElement("div");
      place.before(host);
      host.attachShadow({ mode: "open" }).append(place);
      const zone = host.shadowRoot!.querySelector(".k2-file-drop-zone")!;
      const data = new DataTransfer();
      data.items.add(new File(["x"], "Foto.jpg", { type: "image/jpeg" }));
      // a real drop crosses the shadow root (composed)
      for (const type of ["dragenter", "dragover", "drop"])
        zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: data }));
    });
    await settled(page);
    expect(await received(page)).toEqual(["drop:Foto.jpg"]);
  });
});

test("a target that takes folders gets a dropped folder's files with their paths, every folder, and what it could not read", async () => {
  await withPage(false, async (page) => {
    // a drop as the browser hands it over: entries of folders and files, read later (Playwright cannot drag a folder)
    const dropTree = (size: "fits" | "too many") =>
      page.evaluate((size) => {
        type Fake = { name: string; isFile: boolean; isDirectory: boolean };
        const file = (name: string): Fake & { file: (ok: (file: File) => void) => void } => ({
          name,
          isFile: true,
          isDirectory: false,
          file: (ok) => ok(new File(["x"], name, { type: "image/jpeg" })),
        });
        const folder = (name: string, children: Fake[], fails = false) => ({
          name,
          isFile: false,
          isDirectory: true,
          createReader: () => {
            let given = false;
            return {
              readEntries: (ok: (entries: Fake[]) => void, bad: (error: DOMException) => void) => {
                if (fails) return bad(new DOMException("Not readable", "NotReadableError"));
                ok(given ? [] : children);
                given = true;
              },
            };
          },
        });
        const tree = folder("Fotos", [
          folder("Vorher", [file("1.jpg")]),
          folder("Nachher", []),
          file("2.jpg"),
          folder("System", [], true),
          ...(size === "too many" ? [file("3.jpg")] : []),
        ]);
        const drop = new DragEvent("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(drop, "dataTransfer", {
          value: { types: ["Files"], files: [], items: [{ kind: "file", webkitGetAsEntry: () => tree }] },
        });
        document.querySelector(".zz-box")!.dispatchEvent(drop);
      }, size);
    await dropTree("fits");
    await page.waitForFunction(() => window.__k2Files.length >= 2);
    // the files as a folder dialog gives them, every folder (the empty one too), and the one it could not read
    expect(await received(page)).toEqual([
      "box:Fotos/Vorher/1.jpg,Fotos/2.jpg",
      "box-folders:Fotos,Fotos/Vorher,Fotos/Nachher,Fotos/System|Fotos/System",
    ]);
    // more entries than the budget: nothing is taken, and the target says so
    await page.evaluate(() => {
      window.__k2Files.length = 0;
    });
    await dropTree("too many");
    await page.waitForFunction(() => window.__k2Files.length >= 1);
    expect(await received(page)).toEqual(["box-too-many"]);
  });
});

/**
 * Drops a tree of made-up entries on `selector`, as the browser hands a folder drop over: `tree` describes it as nested
 * arrays (`[name, children]` a folder, a string a file), read back in batches of `batch` names; a folder named "slow"
 * answers its first read only when the test calls
 * `window.__k2Slow`, one named "silent" only when the test calls `window.__k2Late`.
 */
const dropFolders = (page: Page, selector: string, tree: unknown, batch: number) =>
  page.evaluate(
    ({ selector, tree, batch }) => {
      type Node = string | [string, Node[]];
      const make = (node: Node): object => {
        if (typeof node === "string")
          return {
            name: node,
            isFile: true,
            isDirectory: false,
            file: (ok: (file: File) => void) => ok(new File(["x"], node, { type: "image/jpeg" })),
          };
        const [name, children] = node;
        return {
          name,
          isFile: false,
          isDirectory: true,
          createReader: () => {
            let at = 0;
            return {
              readEntries: (ok: (entries: object[]) => void) => {
                if (name === "silent") {
                  window.__k2Late = () => ok(children.map(make));
                  return;
                }
                const next = children.slice(at, at + batch).map(make);
                at += batch;
                if (name === "slow" && at === batch) window.__k2Slow = () => ok(next);
                else ok(next);
              },
            };
          },
        };
      };
      const drop = new DragEvent("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", {
        value: { types: ["Files"], files: [], items: [{ kind: "file", webkitGetAsEntry: () => make(tree as Node) }] },
      });
      document.querySelector(selector)!.dispatchEvent(drop);
    },
    { selector, tree, batch },
  );

test("a folder of 120 files in three folders, read in batches, comes whole; one more than the budget takes nothing", async () => {
  await withPage(false, async (page) => {
    const folder = (name: string, count: number) => [name, Array.from({ length: count }, (_, index) => `${name}-${index + 1}.jpg`)];
    // 1 + 3 folders and 120 files: 124 entries of the page's 150, each folder read in batches of 25 names
    await dropFolders(page, ".k2-pane > .k2-scroll > .k2-text", ["Archiv", [folder("A", 40), folder("B", 40), folder("C", 40)]], 25);
    await page.waitForFunction(() => window.__k2Files.length >= 2);
    const [files, folders] = await received(page);
    expect(files!.split(",")).toHaveLength(120);
    expect(files!.startsWith("page:Archiv/A/A-1.jpg,")).toBe(true);
    expect(folders).toBe("page-folders:Archiv,Archiv/A,Archiv/B,Archiv/C|");
    await page.evaluate(() => {
      window.__k2Files.length = 0;
    });
    // 1 + 3 folders and 147 files: 151 entries, one more than the budget
    await dropFolders(page, ".k2-pane > .k2-scroll > .k2-text", ["Archiv", [folder("A", 49), folder("B", 49), folder("C", 49)]], 25);
    await page.waitForFunction(() => window.__k2Files.length >= 1);
    expect(await received(page)).toEqual(["page-too-many"]);
  });
}, 30_000);

test("a target that leaves the page while a folder drop is read hands nothing over", async () => {
  await withPage(false, async (page) => {
    await dropFolders(page, ".zz-box", ["slow", ["1.jpg"]], 25);
    await page.evaluate(() => window.__k2Off.removeBox());
    await page.evaluate(() => window.__k2Slow!());
    await settled(page);
    expect(await received(page)).toEqual([]);
  });
});

test("a folder that does not answer counts as unreadable after the read's deadline, the rest comes, and its late answer is ignored", async () => {
  await withPage(false, async (page) => {
    // the page's own clock, so the 10 s of the deadline pass at once
    await page.clock.install();
    await dropFolders(page, ".k2-pane > .k2-scroll > .k2-text", ["Fotos", ["1.jpg", ["silent", ["2.jpg"]]]], 25);
    await page.clock.runFor(9_000);
    expect(await received(page)).toEqual([]);
    await page.clock.runFor(1_001);
    await page.waitForFunction(() => window.__k2Files.length >= 2);
    expect(await received(page)).toEqual(["page:Fotos/1.jpg", "page-folders:Fotos,Fotos/silent|Fotos/silent"]);
    // the answer comes after all: nothing more is handed over
    await page.evaluate(() => window.__k2Late?.());
    await page.clock.runFor(1_000);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await received(page)).toEqual(["page:Fotos/1.jpg", "page-folders:Fotos,Fotos/silent|Fotos/silent"]);
  });
});

test("the page's target rejects the kinds it does not take, wholly or in part", async () => {
  await withPage(false, async (page) => {
    // the box is off, so the page takes what lands on the page
    await page.evaluate(() => window.__k2Off.box(true));
    await drag(page, ".k2-pane > .k2-scroll > .k2-text", [["Plan.pdf", "application/pdf"]]);
    await drag(page, ".k2-pane > .k2-scroll > .k2-text", [
      ["Foto.png", "image/png"],
      ["Brief.pdf", "application/pdf"],
    ]);
    await settled(page);
    expect(await received(page)).toEqual(["page-reject:Plan.pdf", "page:Foto.png", "page-reject:Brief.pdf"]);
  });
});

test("a drag that ends elsewhere ends the edge: Escape, dragend, a hidden page, leaving the window", async () => {
  await withPage(false, async (page) => {
    const over = () => drag(page, ".k2-pane > .k2-scroll > .k2-text", [image], false);
    const shown = () => pageTarget(page).waitFor({ state: "visible" });
    const gone = () => pageTarget(page).waitFor({ state: "hidden" });
    await over();
    await shown();
    await page.keyboard.press("Escape");
    await gone();
    await over();
    await shown();
    await page.evaluate(() => window.dispatchEvent(new DragEvent("dragend", { bubbles: true })));
    await gone();
    await over();
    await shown();
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    });
    await gone();
    await over();
    await shown();
    await page.evaluate(() =>
      document.body.dispatchEvent(new DragEvent("dragleave", { bubbles: true, clientX: -1, clientY: 300, relatedTarget: null })),
    );
    await gone();
    // the place's own edge too
    await drag(page, ".k2-file-drop-zone", [image], false);
    await page.locator(".k2-file-drop-zone[data-over]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".k2-file-drop-zone[data-over]").waitFor({ state: "detached" });
  });
});

test("behind a native modal dialog (inert without an attribute) the page takes nothing, also from a drop on its content", async () => {
  await withPage(false, async (page) => {
    await page.evaluate(() => {
      const native = document.createElement("dialog");
      native.innerHTML = "<p class='zz-free'>Frei</p>";
      document.body.append(native);
      native.showModal();
    });
    await drag(page, ".zz-free", [image]);
    await settled(page);
    expect(await received(page)).toEqual([]);
    await pageTarget(page).waitFor({ state: "hidden" });
  });
});

test("a target in a place out of sight takes nothing, also when no other may take a drop", async () => {
  await withPage(false, async (page) => {
    await page.evaluate(() => {
      window.__k2Off.page(true);
      window.__k2Off.box(true);
    });
    await drag(page, ".k2-pane > .k2-scroll > .k2-text", [image]);
    await settled(page);
    expect(await received(page)).toEqual([]);
  });
});

test("the window losing the focus ends the edge; a target taken away during a drag takes nothing and leaves no listener", async () => {
  await withPage(false, async (page) => {
    await drag(page, ".k2-pane > .k2-scroll > .k2-text", [image], false);
    await pageTarget(page).waitFor({ state: "visible" });
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await pageTarget(page).waitFor({ state: "hidden" });
    // the box's target goes while files are dragged over it
    await drag(page, ".zz-box", [image], false);
    await page.locator('.zz-box [data-k2-part="FileDropTarget"][data-dragging]').waitFor();
    await page.evaluate(() => window.__k2Off.removeBox());
    await page.locator('.zz-box [data-k2-part="FileDropTarget"]').waitFor({ state: "detached" });
    await drag(page, ".zz-box", [image]);
    await settled(page);
    expect(await received(page)).toEqual(["page:Foto.jpg"]);
  });
});

test("a drag of text or a link shows no edge and takes nothing", async () => {
  await withPage(false, async (page) => {
    await page.evaluate(() => {
      const zone = document.querySelector(".k2-file-drop-zone")!;
      for (const [type, value] of [
        ["text/plain", "Kühlkette"],
        ["text/uri-list", "https://example.org/"],
      ]) {
        const data = new DataTransfer();
        data.setData(type!, value!);
        for (const kind of ["dragenter", "dragover"])
          zone.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: data }));
      }
    });
    await settled(page);
    expect(await page.locator(".k2-file-drop-zone[data-over]").count()).toBe(0);
    await pageTarget(page).waitFor({ state: "hidden" });
    expect(await received(page)).toEqual([]);
  });
});

test("hydration: the live page is what the server sent", async () => {
  await withPage(false, async (page) => {
    expect(await page.evaluate(sentVsLive)).toEqual([]);
  });
});
