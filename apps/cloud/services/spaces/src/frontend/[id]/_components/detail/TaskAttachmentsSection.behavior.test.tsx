import { expect, mock, spyOn, test } from "bun:test";
import type { ChooseFilesOptions } from "@k2b/cloud/browser/files";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { MAX_TASK_ATTACHMENT_SIZE_BYTES, type SpaceItemAttachment } from "../../../../contracts";

const domTest = isServer ? test.skip : test;

/** The shared chooser stands in for "This device" and every Cloud app; each call answers with `nextChoice`. */
const choices: ChooseFilesOptions[] = [];
let nextChoice: File[] = [];
// "Save to Files" is not under test here; its own tests cover it.
mock.module("@k2b/cloud/browser/files", () => ({
  SAVE_FILES_ICON: "ti ti-folder-down",
  SaveFilesButton: () => null,
  saveFiles: async () => [],
  saveFilesLabel: () => "Save to…",
  chooseFiles: async (options: ChooseFilesOptions) => {
    choices.push(options);
    return nextChoice;
  },
}));

const attachment = (id: string, filename: string, mimeType: string): SpaceItemAttachment => ({
  id,
  filename,
  mimeType,
  sizeBytes: 4,
  kind: "file",
  createdAt: "2026-10-08T09:00:00.000Z",
});

/** The row of the named attachment: its open button and picture. */
const item = (root: HTMLElement, filename: string) =>
  [...root.querySelectorAll<HTMLElement>(".it-rrow")].find((entry) => entry.querySelector(".it-rname")?.textContent === filename);

const waitFor = async (condition: () => boolean, label: string) => {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (condition()) return;
    await Bun.sleep(5);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

domTest("Add file takes every kind of file from the shared chooser and uploads it like a dropped one", async () => {
  const dom = createDomTestHarness();
  const uploads: string[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const file = init?.body instanceof FormData ? init.body.get("file") : null;
        if (!(file instanceof File)) return Response.json({ message: "Unexpected" }, { status: 500 });
        uploads.push(`${init?.method} ${new URL(String(input), "http://localhost/").pathname} ${file.name} ${file.type}`);
        return Response.json(attachment("Att002", file.name, file.type));
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  let changed = 0;
  const { default: TaskAttachmentsSection } = await import("./TaskAttachmentsSection.port");
  const dispose = render(
    () => (
      <TaskAttachmentsSection
        spaceId="Space1"
        itemId="Item01"
        attachments={[attachment("Att001", "tour.mp4", "video/mp4")]}
        canWrite
        onChanged={() => changed++}
      />
    ),
    dom.root,
  );
  try {
    // In the browser the row names its video and reads only its start, so the first frame shows.
    const frame = () => item(dom.root, "tour.mp4")?.querySelector<HTMLVideoElement>(".it-art video");
    await waitFor(() => Boolean(frame()?.getAttribute("src")), "the video's address");
    expect(frame()?.getAttribute("src")).toBe("/api/spaces/Space1/items/Item01/attachments/Att001/content#t=0.1");

    const add = () =>
      [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.getAttribute("aria-label") === "Add file")!;

    // Cancelling the chooser uploads nothing.
    nextChoice = [];
    add().click();
    await Bun.sleep(10);
    expect(choices).toEqual([
      // Nineteen attachments are left, so files from a Cloud app may hold at most that many attachments' worth.
      { multiple: true, maxFiles: 19, maxTotalBytes: 19 * MAX_TASK_ATTACHMENT_SIZE_BYTES },
    ]);
    expect(uploads).toEqual([]);

    // A video from a Cloud app arrives as a plain File and takes the upload path, untouched.
    nextChoice = [new File(["mov!"], "walkthrough.mov", { type: "video/quicktime" })];
    add().click();
    await waitFor(() => changed === 1, "the upload");
    expect(uploads).toEqual(["POST /api/spaces/Space1/items/Item01/attachments walkthrough.mov video/quicktime"]);
    expect(item(dom.root, "walkthrough.mov")?.querySelector("button.it-rmain")).not.toBeNull();

    // A document and an archive go up as they are; one above the limit says so and is not sent.
    nextChoice = [
      new File(["%PDF"], "quote.pdf", { type: "application/pdf" }),
      new File(["zip!"], "drawings.zip", { type: "application/zip" }),
      new File([new Uint8Array(MAX_TASK_ATTACHMENT_SIZE_BYTES + 1)], "backup.zip", { type: "application/zip" }),
    ];
    add().click();
    await waitFor(() => changed === 2, "the second upload");
    expect(uploads.slice(1)).toEqual([
      "POST /api/spaces/Space1/items/Item01/attachments quote.pdf application/pdf",
      "POST /api/spaces/Space1/items/Item01/attachments drawings.zip application/zip",
    ]);
    expect(item(dom.root, "quote.pdf")?.textContent).toContain("PDF");
    expect(item(dom.root, "drawings.zip")).not.toBeUndefined();
    expect(item(dom.root, "backup.zip")).toBeUndefined();
    await waitFor(() => Boolean(dom.document.body.textContent?.includes("Files can be at most 10 MB")), "the reason");
  } finally {
    dispose();
    fetchSpy.mockRestore();
    dom.cleanup();
  }
});
