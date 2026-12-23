import { createCollectionSelection, LocaleProvider } from "@k2b/ui";
import { For } from "solid-js";
import { render } from "solid-js/web";
import type { FileEntry } from "../contracts";
import FileList from "./FileList";
import FileThumbnail from "./FileThumbnail";

/** The file list of one invented folder, with every file's preview in its icon's place; the test serves the previews. */
declare global {
  interface Window {
    folder: { name: string; size: number }[];
  }
}

const file = (name: string, size: number): FileEntry => ({
  name,
  path: `Summer party/${name}`,
  directory: false,
  size,
  modified: "2026-09-28T10:15:00.000Z",
  revision: `r-${name}`,
  actions: { write: true, move: true, share: true },
});

const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
render(() => {
  const entries = window.folder.map((item) => file(item.name, item.size));
  const selection = createCollectionSelection({ ids: () => entries.map((entry) => entry.path) });
  return (
    <LocaleProvider locale={document.documentElement.lang || "en"}>
      <div class="filesv2-browser">
        <FileList
          baseId="personal"
          rows={entries}
          selection={selection}
          label="Files"
          messages={{
            name: "Name",
            size: "Size",
            modified: "Modified",
            modifiedBy: "Modified by",
            shared: "Shared by link",
            today: (time) => `Today, ${time}`,
            yesterday: (time) => `Yesterday, ${time}`,
            actions: (name) => `Actions for ${name}`,
            select: (name) => `Select ${name}`,
            selectSeveral: "Select",
          }}
          onOpen={() => {}}
          onMenu={() => {}}
          onPick={() => {}}
        />
        {/* tiles show what a row has no room for: the first page, the first lines */}
        <div style={{ display: "grid", "grid-template-columns": "repeat(auto-fill, 11rem)", gap: "1rem" }}>
          <For each={entries}>
            {(entry) => (
              <div class="filesv2-harness-tile" data-name={entry.name} style={{ height: "8rem" }}>
                <FileThumbnail baseId="personal" entry={entry} large />
              </div>
            )}
          </For>
        </div>
      </div>
    </LocaleProvider>
  );
}, host);
