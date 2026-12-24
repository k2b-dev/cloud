import { Button, type DroppedFolders, FileDrop, FileDropTarget, Row, Section, useToast } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

type Attachment = { name: string; size: number };

const saved: Attachment[] = [
  { name: "Quote 118.pdf", size: 312_000 },
  { name: "Front view.jpg", size: 4_200_000 },
];
const sizeOf = (bytes: number) => (bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);

export default showcase(FileDropTarget, {
  lead: "Makes a whole page or pane a place to drop files. Drag a file from your computer over the preview to see it.",
  start: { label: "Drop to attach", filled: true, images: false, folders: false, disabled: false },
  options: ["label", { name: "images", label: "Pictures only" }, { name: "folders", label: "Take whole folders" }, "disabled"],
  variants: {
    "With files": {},
    "No files yet": { filled: false },
    Disabled: { disabled: true },
  },
  place: "pane",
  height: 400,
  example: (p) => {
    const [files, setFiles] = createSignal<Attachment[]>(p.filled ? saved : []);
    const toast = useToast();
    const remove = (file: Attachment) => setFiles(files().filter((each) => each !== file));
    const skip = (rejected: File[]) => toast(`Skipped ${rejected.length} files`, { status: "bad" });
    const add = (added: File[], dropped?: DroppedFolders) => {
      setFiles([...files(), ...added.map((file) => ({ name: file.webkitRelativePath || file.name, size: file.size }))]);
      if (dropped) toast(`Added ${added.length} files from ${dropped.folders.length} folders`);
    };
    return (
      <>
        <FileDropTarget
          label={p.label}
          onFiles={add}
          onReject={skip}
          accept={p.images ? "image/*" : undefined}
          folders={p.folders ? { maxEntries: 500, onTooMany: () => toast("At most 500 files at once") } : undefined}
          disabled={p.disabled}
        />
        <Section title="Attachments" count={files().length} measure>
          <FileDrop onFiles={add} onReject={skip} accept={p.images ? "image/*" : undefined} disabled={p.disabled} />
          <For each={files()}>
            {(file) => (
              <Row
                icon="paperclip"
                lines={[file.name]}
                meta={sizeOf(file.size)}
                end={
                  <Button
                    danger
                    variant="ghost"
                    icon="x"
                    label={`Remove ${file.name}`}
                    disabled={p.disabled}
                    onClick={() => remove(file)}
                  />
                }
              />
            )}
          </For>
        </Section>
      </>
    );
  },
});
