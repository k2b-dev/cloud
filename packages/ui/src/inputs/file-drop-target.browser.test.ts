import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, browserTestConditions, launchBrowser } from "../../test/browser";

// The drag events, the top layer, and modal dialogs only behave like this in a real engine. The page fakes a drag
// from outside the browser with the events and the DataTransfer an engine hands the page for one.
const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");

setDefaultTimeout(30_000);

const entry = resolve(import.meta.dir, "file-drop-target.fixture.ts");
const fixtureSource = `
import { createComponent, render } from "solid-js/web";
import { FileDropTarget, FileDropzone, LocaleProvider, dialogCore, fileDropTarget, prompts } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};

window.drops = [];
const record = (target) => (files) => window.drops.push({ target, names: files.map((file) => file.name) });
const html = (tag, attributes, ...children) => {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  element.append(...children);
  return element;
};

const sidebar = html("nav", { id: "sidebar", style: "width:240px;flex:none" }, "Navigation");
const row = html("div", { id: "row", style: "height:40px" }, "Rechnungen");
const text = html("p", { id: "text", draggable: "true" }, "Ein Absatz");
const source = html("div", { id: "source", draggable: "true", style: "height:32px" }, "Angebot.pdf");
const card = html("div", { id: "card", draggable: "true", style: "height:32px" }, "Karte");
const zoneHost = html("div", { id: "zone", style: "width:320px" });
const pageHost = html("div", { id: "page-target" });
const main = html(
  "main",
  { id: "main", class: "k2b-app-workspace__main", style: "flex:1;min-width:0;padding:24px" },
  row,
  text,
  source,
  card,
  zoneHost,
  pageHost,
);
document.getElementById("app").append(html("div", { style: "display:flex;height:100vh" }, sidebar, main));
// Resting on the row opens it, as a folder in Files does: a row dragged onto it leaves the page mid-drag.
row.addEventListener("dragover", () => source.remove());
// Pointer drag-and-drop libraries cancel the native drag of their elements; it never reports an end.
card.addEventListener("dragstart", (event) => event.preventDefault());
const firstHost = html("div", { id: "first-body", style: "padding:24px" }, "Erster Dialog");
const dialogHost = html("div", { id: "dialog-body", style: "padding:24px" }, "Dateien wählen");
// The first dialog comes first in the document, so opening it last puts the earlier one on top.
for (const [id, body] of [["first", firstHost], ["dialog", dialogHost]])
  document.body.append(html("dialog", { id, style: "width:400px;height:240px" }, body));

const locale = () => "de";
render(
  () =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        fileDropTarget({ label: "Ablegen, um in „Rechnungen“ hochzuladen", onDrop: record("row") })(row);
        render(() => createComponent(FileDropzone, { label: "Bild", accept: "image/*", onDrop: record("zone") }), zoneHost);
        return createComponent(FileDropTarget, {
          label: "Ablegen, um an die Nachricht anzuhängen",
          accept: "image/*,.pdf",
          maxSize: 1000,
          onDrop: record("page"),
        });
      },
    }),
  pageHost,
);
for (const [host, label, target] of [
  [dialogHost, "Ablegen, um diese Dateien zu wählen", "dialog"],
  [firstHost, "Ablegen, um sie dem ersten Dialog zu geben", "first"],
])
  render(() => createComponent(FileDropTarget, { label, onDrop: record(target) }), host);

/** Opens a dialog level whose own target takes files by default, and asks a question on top of it. */
window.stackDialogs = () => {
  void dialogCore.open(() => [
    html("p", { id: "lower-body" }, "Upload-Dialog"),
    createComponent(FileDropTarget, { label: "Ablegen, um sie hochzuladen", onDrop: record("lower") }),
  ]);
  void prompts.confirm("Wirklich löschen?");
};
window.closeDialogs = () => dialogCore.close();
/** Adds a compact area, as a file field in a form is, whose sentence wraps. */
window.addShortArea = () => {
  const field = html("div", { id: "short", style: "position:fixed;right:16px;bottom:16px;width:220px;height:60px" }, "Datei");
  document.getElementById("app").append(field);
  render(() => createComponent(FileDropTarget, { for: field, label: "Ablegen, um die Datei an diesen Datensatz anzuhängen", onDrop: record("short") }), field);
};

const files = (list) => {
  const transfer = new DataTransfer();
  for (const [name, mime, size] of list) transfer.items.add(new File([new Uint8Array(size)], name, { type: mime }));
  return transfer;
};
/**
 * Fires one drag event at the element; \`list\` holds [name, type, size], \`kind\` "text" drags a selection instead and
 * "page" continues the drag that \`startPageDrag\` began.
 */
window.drag = (type, selector, kind = "files", list = [["foto.png", "image/png", 10]]) => {
  let transfer = window.pageDrag;
  if (kind === "files") transfer = files(list);
  else if (kind === "text") {
    transfer = new DataTransfer();
    transfer.setData("text/plain", "Ein Absatz");
  }
  // A constructed DataTransfer ignores \`dropEffect\`; keep what the page asks for.
  let effect = "none";
  Object.defineProperty(transfer, "dropEffect", { configurable: true, get: () => effect, set: (value) => (effect = value) });
  const event = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: transfer });
  document.querySelector(selector).dispatchEvent(event);
  window.dropEffect = effect;
  return event.defaultPrevented;
};
/** Starts dragging the element within the page, carrying a file as a dragged image does. */
window.startPageDrag = (selector) => {
  window.pageDrag = files([["foto.png", "image/png", 10]]);
  document.querySelector(selector).dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: window.pageDrag }));
};
window.overlays = () =>
  [...document.querySelectorAll(".k2b-file-drop")]
    .filter((overlay) => overlay.matches(":popover-open"))
    .map((overlay) => {
      const box = overlay.getBoundingClientRect();
      return { state: overlay.dataset.state, text: overlay.textContent, box: [box.left, box.top, box.width, box.height].map(Math.round) };
    });
/** How the shown overlay looks: its frame, and the chip that says what dropping does. */
window.look = () => {
  const open = [...document.querySelectorAll(".k2b-file-drop")].filter((element) => element.matches(":popover-open"));
  const overlay = open.find((element) => element.dataset.state !== "available") ?? open[0];
  const chip = overlay.querySelector(".k2b-file-drop__message");
  const box = chip.getBoundingClientRect();
  return {
    frame: getComputedStyle(overlay).boxShadow,
    message: overlay.dataset.message,
    chip: [box.left, box.top, box.width, box.height].map(Math.round),
  };
};
window.box = (selector) => {
  const box = document.querySelector(selector).getBoundingClientRect();
  return [box.left, box.top, box.width, box.height].map(Math.round);
};
window.announced = () => document.querySelector("[data-k2b-live]")?.textContent ?? "";
`;
const build = await Bun.build({
  entrypoints: [entry],
  files: { [entry]: fixtureSource },
  target: "browser",
  conditions: browserTestConditions,
  format: "iife",
});
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the FileDropTarget fixture for the browser.");
const script = await build.outputs[0]!.text();

type Overlay = { state: string; text: string; box: number[] };
type FixtureWindow = Window & {
  drops: { target: string; names: string[] }[];
  drag: (type: string, selector: string, kind?: "files" | "text" | "page", files?: [string, string, number][]) => boolean;
  dropEffect: string;
  startPageDrag: (selector: string) => void;
  stackDialogs: () => void;
  closeDialogs: () => void;
  addShortArea: () => void;
  overlays: () => Overlay[];
  box: (selector: string) => number[];
  look: () => { frame: string; message: string; chip: number[] };
  announced: () => string;
};

let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
beforeAll(async () => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/fixture.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
      if (path === "/styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
      return new Response(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
          `<link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui" style="margin:0"><div id="app"></div><script src="/fixture.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const open = async (): Promise<Page> => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
  await page.goto(server.url.href);
  await page.waitForFunction(() => document.querySelectorAll(".k2b-file-drop").length === 3);
  return page;
};
const drag = (page: Page, type: string, selector: string, kind: "files" | "text" | "page" = "files", files?: [string, string, number][]) =>
  page.evaluate(([type, selector, kind, files]) => (window as unknown as FixtureWindow).drag(type, selector, kind, files), [
    type,
    selector,
    kind,
    files,
  ] as const);
const overlays = (page: Page) => page.evaluate(() => (window as unknown as FixtureWindow).overlays());
const drops = (page: Page) => page.evaluate(() => (window as unknown as FixtureWindow).drops);
const look = (page: Page) => page.evaluate(() => (window as unknown as FixtureWindow).look());
const box = (page: Page, selector: string) => page.evaluate((selector) => (window as unknown as FixtureWindow).box(selector), selector);
const dropEffect = (page: Page) => page.evaluate(() => (window as unknown as FixtureWindow).dropEffect);
const startPageDrag = (page: Page, selector: string) =>
  page.evaluate((selector) => (window as unknown as FixtureWindow).startPageDrag(selector), selector);

describe(`FileDropTarget in ${browserName}`, () => {
  test("a file drag covers the workspace main area, not the sidebar, says what happens, and moves nothing", async () => {
    const page = await open();
    const before = await box(page, "#row");
    expect(await drag(page, "dragenter", "#text")).toBe(true);
    expect(await overlays(page)).toEqual([
      { state: "over", text: "Ablegen, um an die Nachricht anzuhängen", box: await box(page, "#main") },
    ]);
    expect(await box(page, "#row")).toEqual(before);
    await page.waitForFunction(() => (window as unknown as FixtureWindow).announced().includes("Ablegen, um an die Nachricht anzuhängen"));
    // Over the sidebar the area stays visible, but a drop there is refused instead of opening the file.
    await drag(page, "dragenter", "#sidebar");
    await drag(page, "dragleave", "#text");
    expect((await overlays(page)).map((overlay) => overlay.state)).toEqual(["available"]);
    expect(await drag(page, "drop", "#sidebar")).toBe(true);
    expect(await overlays(page)).toEqual([]);
    expect(await drops(page)).toEqual([]);
    await page.close();
  });

  test("text and in-page element drags never show it", async () => {
    const page = await open();
    expect(await drag(page, "dragenter", "#text", "text")).toBe(false);
    await drag(page, "dragover", "#text", "text");
    expect(await overlays(page)).toEqual([]);
    // An element dragged within the page may carry files (an image does), but it is not an upload.
    await startPageDrag(page, "#text");
    expect(await drag(page, "dragenter", "#main", "page")).toBe(false);
    await drag(page, "dragover", "#row", "page");
    expect(await overlays(page)).toEqual([]);
    expect(await drag(page, "drop", "#row", "page")).toBe(false);
    expect(await drops(page)).toEqual([]);
    await drag(page, "dragenter", "#main");
    expect(await overlays(page)).toHaveLength(1);
    await page.close();
  });

  test("a page drag that is cancelled or loses its source leaves the next file drag working", async () => {
    const page = await open();
    // Its start is cancelled, so it never reports an end.
    await startPageDrag(page, "#card");
    expect(await drag(page, "dragenter", "#main")).toBe(true);
    expect(await overlays(page)).toHaveLength(1);
    await drag(page, "dragleave", "#main");

    // A real drag whose source leaves the page on the way reports its end only to the removed source.
    const from = (await page.locator("#source").boundingBox())!;
    const to = (await page.locator("#row").boundingBox())!;
    await page.mouse.move(from.x + 20, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 30, from.y + from.height / 2 + 4);
    await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 8 });
    await page.mouse.move(to.x + 60, to.y + to.height / 2, { steps: 4 });
    await page.mouse.up();
    expect(await page.locator("#source").count()).toBe(0);
    expect(await overlays(page)).toEqual([]);
    expect(await drag(page, "dragenter", "#text")).toBe(true);
    expect((await overlays(page)).map((overlay) => overlay.text)).toEqual(["Ablegen, um an die Nachricht anzuhängen"]);
    expect(await drag(page, "drop", "#text")).toBe(true);
    expect(await drops(page)).toEqual([{ target: "page", names: ["foto.png"] }]);
    await page.close();
  });

  test("an extension in accept leaves the decision to the drop, a type that cannot fit is refused while dragging", async () => {
    const page = await open();
    // Systems report their own type for an extension; the page target accepts ".pdf" by name.
    await drag(page, "dragenter", "#text", "files", [["scan.pdf", "application/x-pdf", 10]]);
    expect((await overlays(page)).map((overlay) => overlay.state)).toEqual(["over"]);
    expect(await dropEffect(page)).toBe("copy");
    expect(await drag(page, "drop", "#text", "files", [["scan.pdf", "application/x-pdf", 10]])).toBe(true);
    expect(await drops(page)).toEqual([{ target: "page", names: ["scan.pdf"] }]);

    await drag(page, "dragenter", "#zone button", "files", [["scan.pdf", "application/pdf", 10]]);
    expect(await overlays(page)).toEqual([{ state: "invalid", text: "Dateityp wird nicht akzeptiert", box: await box(page, "#main") }]);
    expect(await page.getAttribute("#zone button", "data-file-drop")).toBe("invalid");
    expect(await dropEffect(page)).toBe("none");
    await page.close();
  });

  test("moving across elements does not flicker, and leaving, Escape, or a pointer move never leaves it stuck", async () => {
    const page = await open();
    await drag(page, "dragenter", "#main");
    // The engine enters the next element before it leaves the previous one.
    await drag(page, "dragenter", "#text");
    await drag(page, "dragleave", "#main");
    expect(await overlays(page)).toHaveLength(1);
    await drag(page, "dragleave", "#text");
    expect(await overlays(page)).toEqual([]);

    await drag(page, "dragenter", "#text");
    await page.keyboard.press("Escape");
    expect(await overlays(page)).toEqual([]);

    // A pointer moving right after a drag event belongs to another pointer, such as a second finger.
    await page.evaluate(() => {
      (window as unknown as FixtureWindow).drag("dragenter", "#text");
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    });
    expect(await overlays(page)).toHaveLength(1);
    await page.waitForTimeout(700);
    await page.mouse.move(20, 20);
    expect(await overlays(page)).toEqual([]);

    // An element that disappears under the pointer never reports leaving; it does not keep the overlay open.
    await drag(page, "dragenter", "#text");
    await drag(page, "dragenter", "#row");
    await page.evaluate(() => document.getElementById("text")!.remove());
    await drag(page, "dragleave", "#row");
    expect(await overlays(page)).toEqual([]);
    await page.close();
  });

  test("a more specific target wins and its sentence replaces the area's", async () => {
    const page = await open();
    await drag(page, "dragenter", "#row");
    expect(await overlays(page)).toEqual([
      { state: "over", text: "Ablegen, um in „Rechnungen“ hochzuladen", box: await box(page, "#main") },
    ]);
    expect(await page.getAttribute("#row", "data-file-drop")).toBe("over");
    expect(await drag(page, "drop", "#row", "files", [["rechnung.exe", "application/x-msdownload", 10]])).toBe(true);
    expect(await page.getAttribute("#row", "data-file-drop")).toBeNull();

    await drag(page, "dragenter", "#zone button");
    expect((await overlays(page))[0]?.text).toBe("Zum Hochladen ablegen");
    expect(await page.getAttribute("#zone button", "data-file-drop")).toBe("over");
    await drag(page, "drop", "#zone button");
    expect(await drops(page)).toEqual([
      { target: "row", names: ["rechnung.exe"] },
      { target: "zone", names: ["foto.png"] },
    ]);
    await page.close();
  });

  test("one calm overlay: no frame, one chip at the bottom of the area, never twice the same sentence", async () => {
    const page = await open();
    await drag(page, "dragenter", "#text");
    const main = await box(page, "#main");
    const over = await look(page);
    expect(over.frame).toBe("none");
    expect(over.message).toBe("shown");
    // The chip sits centered at the bottom of the area, below content such as a centered empty state.
    const [left, top, width, height] = over.chip;
    expect(Math.abs(left! + width! / 2 - (main[0]! + main[2]! / 2))).toBeLessThanOrEqual(1);
    expect(main[1]! + main[3]! - (top! + height!)).toBe(24);
    // Over the sidebar the area only shows its tint; nothing says to drop there.
    await drag(page, "dragenter", "#sidebar");
    await drag(page, "dragleave", "#text");
    expect((await look(page)).message).toBe("hidden");
    // A FileDropzone says the sentence itself, so the area's chip stays hidden instead of repeating it.
    await drag(page, "dragenter", "#zone button");
    expect((await look(page)).message).toBe("hidden");
    expect(await page.textContent("#zone button strong")).toBe("Zum Hochladen ablegen");
    // A folder row says nothing itself; the chip names it.
    await drag(page, "dragenter", "#row");
    expect((await look(page)).message).toBe("shown");
    await page.close();
  });

  test("in a short area the chip stays whole, centered instead of at the bottom", async () => {
    const page = await open();
    await page.evaluate(() => (window as unknown as FixtureWindow).addShortArea());
    await drag(page, "dragenter", "#short");
    const area = await box(page, "#short");
    const { chip, message } = await look(page);
    expect(message).toBe("shown");
    // The sentence wraps in 220px, and the whole chip stays inside the area.
    expect(chip[3]!).toBeGreaterThan(30);
    expect(chip[1]!).toBeGreaterThanOrEqual(area[1]!);
    expect(chip[1]! + chip[3]!).toBeLessThanOrEqual(area[1]! + area[3]!);
    await page.close();
  });

  test("a drop hands over the files that fit and says which ones it left out", async () => {
    const page = await open();
    await drag(page, "dragenter", "#text");
    expect(
      await drag(page, "drop", "#text", "files", [
        ["foto.png", "image/png", 10],
        ["setup.exe", "application/x-msdownload", 10],
        ["scan.pdf", "application/pdf", 5000],
      ]),
    ).toBe(true);
    expect(await drops(page)).toEqual([{ target: "page", names: ["foto.png"] }]);
    await page.waitForFunction(() =>
      document.body.textContent?.includes("Nicht hinzugefügt, dieser Dateityp wird hier nicht angenommen: setup.exe"),
    );
    await page.waitForFunction(() => document.body.textContent?.includes("Nicht hinzugefügt, größer als"));
    await page.waitForFunction(() => (window as unknown as FixtureWindow).announced().includes("foto.png abgelegt"));
    await page.close();
  });

  test("an open modal dialog takes the drop with its own target and turns the page's off", async () => {
    const page = await open();
    await page.evaluate(() => (document.getElementById("dialog") as HTMLDialogElement).showModal());
    await drag(page, "dragenter", "#dialog-body");
    expect(await overlays(page)).toEqual([{ state: "over", text: "Ablegen, um diese Dateien zu wählen", box: await box(page, "#dialog") }]);
    await drag(page, "drop", "#dialog-body");
    expect(await drops(page)).toEqual([{ target: "dialog", names: ["foto.png"] }]);
    await page.evaluate(() => (document.getElementById("dialog") as HTMLDialogElement).close());
    await drag(page, "dragenter", "#text");
    expect((await overlays(page)).map((overlay) => overlay.text)).toEqual(["Ablegen, um an die Nachricht anzuhängen"]);
    await page.close();
  });

  test("the topmost modal dialog takes it, even when it comes first in the document", async () => {
    const page = await open();
    await page.evaluate(() => {
      (document.getElementById("dialog") as HTMLDialogElement).showModal();
      (document.getElementById("first") as HTMLDialogElement).showModal();
    });
    await drag(page, "dragenter", "#first-body");
    expect(await overlays(page)).toEqual([
      { state: "over", text: "Ablegen, um sie dem ersten Dialog zu geben", box: await box(page, "#first") },
    ]);
    await drag(page, "drop", "#first-body");
    expect(await drops(page)).toEqual([{ target: "first", names: ["foto.png"] }]);
    await page.close();
  });

  test("a target whose own place is hidden takes nothing: a lower dialog level or a hidden pane", async () => {
    const page = await open();
    await page.evaluate(() => (window as unknown as FixtureWindow).stackDialogs());
    await page.waitForFunction(() => document.body.textContent?.includes("Wirklich löschen?"));
    // The question on top has no target; the upload level below it is hidden, but in the same dialog element.
    expect(await drag(page, "dragenter", ".k2b-dialog__body")).toBe(true);
    expect(await overlays(page)).toEqual([]);
    expect(await dropEffect(page)).toBe("none");
    expect(await drag(page, "drop", ".k2b-dialog__body")).toBe(true);
    expect(await drops(page)).toEqual([]);
    await page.click('.k2b-dialog__actions [data-variant="secondary"]');
    await drag(page, "dragenter", "#lower-body");
    expect((await overlays(page)).map((overlay) => overlay.text)).toEqual(["Ablegen, um sie hochzuladen"]);
    await drag(page, "drop", "#lower-body");
    expect(await drops(page)).toEqual([{ target: "lower", names: ["foto.png"] }]);
    await page.evaluate(() => (window as unknown as FixtureWindow).closeDialogs());

    // A pane hidden on a small screen keeps its target in the document.
    await page.evaluate(() => {
      document.getElementById("page-target")!.style.display = "none";
    });
    expect(await drag(page, "dragenter", "#text")).toBe(true);
    expect(await overlays(page)).toEqual([]);
    expect(await drag(page, "drop", "#text")).toBe(true);
    expect(await drops(page)).toEqual([{ target: "lower", names: ["foto.png"] }]);
    await page.close();
  });
});
