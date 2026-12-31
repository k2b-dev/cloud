import { files } from "@k2b/stdlib/browser";
import { endingOf } from "./fileName";

type SaveFilePicker = (options: { suggestedName: string; types: { accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;

declare global {
  interface Window {
    showSaveFilePicker?: SaveFilePicker;
  }
}

/**
 * Gives the person a file. Where the browser can ask for the place, it says whether the file was written or the person
 * cancelled. Elsewhere the file is handed over as a download, which is only "started": no browser tells a page what became of it.
 */
export const downloadFile = async (blob: Blob, name: string, signal: AbortSignal): Promise<"written" | "started" | "cancelled"> => {
  if (window.showSaveFilePicker) {
    let handle: FileSystemFileHandle | undefined;
    try {
      handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ accept: { [blob.type]: [endingOf(blob.type)] } }] });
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
      return "written";
    }
  }
  signal.throwIfAborted();
  files.downloadFileFromContent(blob, name, blob.type);
  return "started";
};
