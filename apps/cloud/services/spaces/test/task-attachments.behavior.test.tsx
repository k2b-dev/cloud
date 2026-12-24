import { describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { SpaceItemAttachment } from "../src/contracts";

/** The row of the named attachment. */
const row = (root: HTMLElement, filename: string) =>
  [...root.querySelectorAll<HTMLElement>(".it-rrow")].find((entry) => entry.querySelector(".it-rname")?.textContent === filename);
/** Lets the Lightbox resolve the shown file's address. */
const settle = () => new Promise((done) => setTimeout(done, 0));

const mount = async (attachments: SpaceItemAttachment[], canWrite: boolean) => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  // Solid delegated its clicks to the document of the first import.
  delegateEvents(["click"], dom.document);
  const { default: TaskAttachmentsSection } = await import("../src/frontend/[id]/_components/detail/TaskAttachmentsSection.port");
  const dispose = render(
    () =>
      createComponent(TaskAttachmentsSection, { spaceId: "Space1", itemId: "Item01", attachments, canWrite, onChanged: () => undefined }),
    dom.root,
  );
  return {
    dom,
    done: async () => {
      dispose();
      await dom.settlePopupTimers();
      dom.cleanup();
    },
  };
};
/** The entries of the Lightbox's "…" menu, which lists every command of the shown file. */
const deeds = async (dialog: HTMLElement | null | undefined) => {
  dialog?.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')?.click();
  await new Promise((done) => setTimeout(done, 40));
  return [...(dialog?.ownerDocument.querySelectorAll('[role="menuitem"]') ?? [])].map((deed) => deed.textContent?.trim());
};

const board = {
  id: "File01",
  filename: "broken-dialog.webp",
  mimeType: "image/webp",
  sizeBytes: 42_000,
  kind: "image",
  createdAt: "2026-08-20T10:00:00.000Z",
} satisfies SpaceItemAttachment;

describe("Spaces task attachments", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  test("a reader opens an attached image in the shared Lightbox, with Download and Save to Files and no Delete", async () => {
    const { dom, done } = await mount([board], false);
    const image = row(dom.root, "broken-dialog.webp");
    expect(image).not.toBeUndefined();
    expect(image!.textContent).toContain("Image · 41");
    expect(image!.querySelectorAll("button")).toHaveLength(1);
    image!.querySelector<HTMLButtonElement>("button.it-rmain")!.click();
    await settle();

    const dialog = dom.document.querySelector<HTMLDialogElement>("dialog.k2-lightbox");
    expect(dialog?.getAttribute("aria-label")).toBe("broken-dialog.webp");
    expect(dialog?.querySelector<HTMLImageElement>('img[alt="broken-dialog.webp"]')?.src).toContain(
      "/api/spaces/Space1/items/Item01/attachments/File01/content",
    );
    // the Lightbox repeats the same kind and size in the hint of the name
    expect(dialog?.querySelector(".k2-lightbox-name")?.getAttribute("title")).toContain("Image · 41");
    expect(dialog?.querySelector<HTMLAnchorElement>('a[aria-label="Download"]')?.href).toContain(
      "/attachments/File01/content?download=true",
    );
    const commands = await deeds(dialog);
    expect(commands.some((deed) => deed?.startsWith("Save"))).toBe(true);
    expect(commands).not.toContain("Delete attachment");

    dialog?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click();
    expect(dom.document.querySelector("dialog.k2-lightbox")).toBeNull();
    await done();
  });

  test("a writer finds Delete in the Lightbox and on the attachment row", async () => {
    const { dom, done } = await mount([board], true);
    const image = row(dom.root, "broken-dialog.webp")!;
    expect(image.querySelector('button[aria-label="Delete broken-dialog.webp"]')).not.toBeNull();
    image.querySelector<HTMLButtonElement>("button.it-rmain")!.click();
    await settle();
    // the one command that destroys stands last, in red
    expect((await deeds(dom.document.querySelector("dialog.k2-lightbox"))).at(-1)).toBe("Delete attachment");
    expect([...dom.document.querySelectorAll('[role="menuitem"][data-danger]')].map((deed) => deed.textContent?.trim())).toEqual([
      "Delete attachment",
    ]);
    await done();
  });

  test("a sound, which the server hands out as a download, offers no new tab; an image does", async () => {
    const sound = { ...board, id: "Sound1", filename: "voice.mp3", mimeType: "audio/mpeg", kind: "file" } satisfies SpaceItemAttachment;
    const { dom, done } = await mount([board, sound], false);
    const offersTab = async (filename: string) => {
      row(dom.root, filename)!.querySelector<HTMLButtonElement>("button.it-rmain")!.click();
      await settle();
      const dialog = dom.document.querySelector<HTMLElement>("dialog.k2-lightbox");
      const named = [...(dialog?.querySelectorAll("[aria-label]") ?? [])].map((control) => control.getAttribute("aria-label"));
      const commands = [...(await deeds(dialog)), ...named];
      dialog?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click();
      return commands.some((command) => /new tab/i.test(command ?? ""));
    };
    expect({ sound: await offersTab("voice.mp3"), image: await offersTab("broken-dialog.webp") }).toEqual({ sound: false, image: true });
    await done();
  });

  test("lists every file in its order, with a video's first frame, and the Lightbox steps through all of them", async () => {
    const { dom, done } = await mount(
      [
        { ...board, id: "Image1", filename: "Board.webp", createdAt: "2026-10-07T09:59:00.000Z" },
        {
          id: "Reel01",
          filename: "Reel for approval.mov",
          mimeType: "video/quicktime",
          sizeBytes: 4_200_000,
          kind: "file",
          createdAt: "2026-10-07T10:00:00.000Z",
        },
        {
          id: "Notes1",
          filename: "notes.pdf",
          mimeType: "application/pdf",
          sizeBytes: 12_000,
          kind: "file",
          createdAt: "2026-10-07T10:01:00.000Z",
        },
      ],
      false,
    );

    const content = "/api/spaces/Space1/items/Item01/attachments/Reel01/content";
    const reel = row(dom.root, "Reel for approval.mov");
    expect(reel).not.toBeUndefined();
    expect(reel!.querySelector(".it-art video")?.getAttribute("src")).toBe(`${content}#t=0.1`);
    expect([...dom.root.querySelectorAll(".it-rname")].map((title) => title.textContent)).toEqual([
      "Board.webp",
      "Reel for approval.mov",
      "notes.pdf",
    ]);
    expect(row(dom.root, "notes.pdf")!.querySelector(".it-art")?.getAttribute("data-kind")).toBe("pdf");
    expect(row(dom.root, "notes.pdf")!.textContent).toContain("PDF · 11.7 KB");

    reel!.querySelector<HTMLButtonElement>("button.it-rmain")!.click();
    await settle();
    const dialog = dom.document.querySelector<HTMLDialogElement>("dialog.k2-lightbox");
    expect(dialog?.getAttribute("aria-label")).toBe("Reel for approval.mov");
    // The shared player starts at the first frame, so the address carries its time fragment.
    expect(dialog?.querySelector<HTMLVideoElement>("video.k2-lightbox-video")?.getAttribute("src")).toBe(content);
    expect(dialog?.querySelector<HTMLAnchorElement>('a[aria-label="Download"]')?.getAttribute("href")).toBe(`${content}?download=true`);
    // the file after it is the document, the one before it the image
    dialog?.querySelector<HTMLButtonElement>('button[aria-label="Next file"]')?.click();
    await settle();
    expect(dialog?.getAttribute("aria-label")).toBe("notes.pdf");
    for (let step = 0; step < 2; step += 1) dialog?.querySelector<HTMLButtonElement>('button[aria-label="Previous file"]')?.click();
    await settle();
    expect(dialog?.getAttribute("aria-label")).toBe("Board.webp");
    expect(dialog?.querySelector<HTMLImageElement>('img[alt="Board.webp"]')).not.toBeNull();
    await done();
  });
});
