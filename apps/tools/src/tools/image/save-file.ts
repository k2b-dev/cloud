import { files } from "@k2b/stdlib/browser";

type SaveFilePicker = (options: { suggestedName: string; types: { accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;

declare global {
  interface Window {
    showSaveFilePicker?: SaveFilePicker;
  }
}

const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** The name of the chosen file with the ending of the saved format: `IMG_1.heic` saved as JPEG is `IMG_1.jpg`. */
export const savedName = (name: string, type: string): string => {
  const stem = name.replace(/\.[^.]*$/, "") || "photo";
  return `${stem}.${extensions[type] ?? "png"}`;
};

/**
 * Saves a file. Where the browser can ask for the place, it says whether the file was written or the person cancelled.
 * Elsewhere the file is handed over as a download, which is only "started": no browser tells a page what became of it.
 */
export const saveFile = async (blob: Blob, name: string, signal: AbortSignal): Promise<"saved" | "started" | "cancelled"> => {
  if (window.showSaveFilePicker) {
    let handle: FileSystemFileHandle | undefined;
    try {
      const extension = `.${extensions[blob.type] ?? "png"}`;
      handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ accept: { [blob.type]: [extension] } }] });
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      if (error.name === "AbortError") return "cancelled";
      // The browser asks only shortly after a press, and a large photo can take longer to make. It downloads then.
      if (error.name !== "SecurityError" && error.name !== "NotAllowedError") throw error;
    }
    if (handle) {
      signal.throwIfAborted();
      const writable = await handle.createWritable();
      try {
        await writable.write(blob);
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => {});
        throw error;
      }
      return "saved";
    }
  }
  signal.throwIfAborted();
  files.downloadFileFromContent(blob, name, blob.type);
  return "started";
};
