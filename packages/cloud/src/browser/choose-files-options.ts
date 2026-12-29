import type { FileProviderContext } from "../contracts/file-provider";
import type { FileProviderSource } from "./file-providers";

export type ChooseFilesOptions = {
  /** Render the chooser in the current settings dialog, with the same providers and validation. */
  openDetail?: import("@k2b/ui/v2").Settings["openDetail"];
  /** `<input accept>` syntax, for example `"image/*,.pdf"`. */
  accept?: string;
  /** Allow choosing several files. Defaults to `false`. */
  multiple?: boolean;
  /** The largest single file the consumer takes from a provider. The provider's own read limit applies as well. */
  maxBytes?: number;
  /** The most files one choice may hold, for example the attachments a draft can still take. */
  maxFiles?: number;
  /**
   * The most bytes the chosen provider files may hold together, for example a mail's attachment limit. It also bounds
   * what the browser holds while it reads them. Without it, only the limit per file applies.
   */
  maxTotalBytes?: number;
  /**
   * What the person is working on, as resource refs, for providers that understand it. Only providers whose `list`
   * accepts `context` receive it; others list as before. A function runs only when such a provider exists, as the
   * window asks it, at most once per window, and again after it failed. Refs are hints, never access.
   */
  context?: FileProviderContext | ((signal: AbortSignal) => Promise<FileProviderContext>);
  /** The empty root title for a provider that received context. Defaults to the chooser's "No matching files". */
  noMatchingFiles?: string;
  /** Closes the chooser, or stops waiting for the device's dialog, and resolves `[]` when aborted. */
  signal?: AbortSignal;
};

export type FileProviderList = { state: "loading" } | { state: "ready"; providers: readonly FileProviderSource[] } | { state: "error" };
