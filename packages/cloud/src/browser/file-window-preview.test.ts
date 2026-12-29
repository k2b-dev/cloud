import { describe, expect, test } from "bun:test";
import type { FileProviderSource } from "./file-providers";
import type { WindowFile } from "./file-window-model";
import { previewItem } from "./file-window-preview";

const provider: FileProviderSource = {
  appId: "drive",
  name: "Drive",
  icon: "ti ti-folders",
  list: "folder.list",
  context: false,
  tree: false,
  recent: false,
  parts: [],
  read: "file.read",
  maxBytes: 1_000,
};
const entry = (name: string, mediaType: string, size = 20): WindowFile => ({ kind: "file", id: name, name, size, mediaType });
/** The file in the large view; `known` are the bytes the page holds, so no test needs a stream. */
const item = (listed: WindowFile, options: { blocked?: boolean; known?: File } = {}) =>
  previewItem({
    entry: listed,
    provider,
    caller: () => {
      throw new Error("Nothing may be read");
    },
    maxBytes: 1_000,
    meta: "",
    blocked: options.blocked ?? false,
    known: () => options.known,
    onRead: () => undefined,
  });

describe("what the large view reads", () => {
  test.each([
    ["a file that cannot be chosen", item(entry("Notes.txt", "text/plain"), { blocked: true })],
    ["an empty file", item(entry("Notes.txt", "text/plain", 0))],
    ["an SVG", item(entry("Plan.svg", "image/svg+xml"))],
    ["a type without a view", item(entry("Backup.zip", "application/zip"))],
  ])("%s shows its facts and is not read", (_name, shown) => {
    expect(shown.load).toBeUndefined();
    expect(shown.src).toBeUndefined();
  });

  test("the bytes must be what the list said, also when the page holds them already", async () => {
    const text = item(entry("Notes.txt", "text/plain"), { known: new File(["words"], "Notes.txt", { type: "text/plain" }) });
    expect(await text.load?.(new AbortController().signal)).toMatchObject({ content: "words" });
    const other = item(entry("Photo.png", "image/png"), { known: new File(["<svg/>"], "Photo.png", { type: "image/svg+xml" }) });
    if (typeof other.src !== "function") throw new Error("A picture is read when it is shown");
    await expect(other.src(new AbortController().signal)).rejects.toThrow("Unsupported image type");
  });
});
