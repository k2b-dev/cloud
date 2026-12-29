import { fileIcons } from "@k2b/stdlib";
import { Format } from "@k2b/ui";
import { type JSX, Show } from "solid-js";
import type { FileProviderEntry } from "../contracts/file-provider";
import { providerIcon } from "./file-providers";

const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const entryIcon = (entry: FileProviderEntry) =>
  providerIcon(entry.icon, `ti ${fileIcons.getFileIcon({ name: entry.name, type: entry.kind === "folder" ? "directory" : "file" })}`);

/** The neutral tile of a file or folder row; only the folder glyph carries a colour. */
export const EntryTile = (props: { entry: FileProviderEntry }): JSX.Element => (
  <span class="cloud-file-dialog__tile" data-kind={props.entry.kind} aria-hidden="true">
    <i class={entryIcon(props.entry)} />
  </span>
);

/** "1.2 MB · 28/10/2026" for a file, "Folder · 28/10/2026" for a folder. */
export const EntryFacts = (props: { entry: FileProviderEntry; folder: string }): JSX.Element => (
  <>
    {props.entry.kind === "file" ? <Format.Bytes value={props.entry.size} /> : props.folder}
    <Show when={props.entry.updatedAt}>
      {(updated) => (
        <>
          <span aria-hidden="true"> · </span>
          <Format.Date value={updated()} timeZone={localTimeZone()} />
        </>
      )}
    </Show>
  </>
);
