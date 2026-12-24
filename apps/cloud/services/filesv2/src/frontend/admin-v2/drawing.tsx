import { type JSX, Show } from "solid-js";

// The drawing parts of the Files administration: plain markup that the screens place inside their Canvas, styled by
// styles/admin.port.css. They take no @k2b/ui parts, so a screen hands those in as children or slots.

/** The type colours of the Files administration, shared by directory entries and templates. */
export const fileMark = (name: string, directory = false) => {
  if (directory) return { icon: "folder", color: "#c2410c" };
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return { icon: "file-type-pdf", color: "#c62f35" };
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return { icon: "file-spreadsheet", color: "#15803d" };
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"].includes(ext)) return { icon: "photo", color: "#0e7490" };
  return { icon: "file-text", color: "#1d4ed8" };
};

/** A state as a dot and a word: good is neutral, only problems carry colour. */
export const State = (props: { tone: "quiet" | "warn" | "bad" | "run"; children: JSX.Element }) => (
  <span class="fa-state" data-tone={props.tone}>
    {props.children}
  </span>
);

/** One setting row: name and hint on the left, the control at a fixed width on the right. */
export const SettingRow = (props: { label: string; hint?: JSX.Element; control: JSX.Element; toggle?: boolean }) => (
  <div class="fa-srow" data-switch={props.toggle ? "" : undefined}>
    <div>
      <div class="fa-l">{props.label}</div>
      <Show when={props.hint}>
        <div class="fa-d">{props.hint}</div>
      </Show>
    </div>
    <div class="fa-ctl">{props.control}</div>
  </div>
);

/** A fold with its current values in the summary, such as the paths of an area. */
export const Disclosure = (props: { chevron: JSX.Element; title: string; summary: string; children: JSX.Element }) => (
  <details class="fa-disc">
    <summary>
      <span class="fa-chev">{props.chevron}</span>
      {props.title}
      <span class="fa-muted">· {props.summary}</span>
    </summary>
    {props.children}
  </details>
);
