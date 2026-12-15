import { mutation } from "@k2b/stdlib/solid";
import { Button, Dropdown, formatFileViewSize, prompts, Tag, toast, useLocale } from "@k2b/ui";
import { createMemo, createSignal, createUniqueId, onMount, Show } from "solid-js";
import { apiClient } from "../api/client";
import type { FileEntry, FileVersion } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import type { Versions } from "./FileInspector";
import { apiFailure, checkedLease, FilesApiError } from "./file-preview";
import { actorOf, actorParts, formatWhen, type HistoryEnvironment, type HistoryRowModel, metaParts, plain } from "./history-actions";
import { restoreVersion } from "./history-api";
import { useHistoryMessages } from "./history-messages";
import { MetaLine } from "./history-rows";
import { useFilesMessages } from "./messages";

export type VersionFile = {
  baseId: string;
  entry: FileEntry;
  versions: Versions;
  busy?: boolean;
  canCreate?: boolean;
  onDownload: () => void;
  onChanged: (path: string) => void;
  onRestored: (entry: FileEntry) => void;
  onCurrent: (button: HTMLButtonElement) => void;
};

export type VersionLine = {
  kind: "version";
  key: string;
  time: number;
  number: number;
  saved?: FileVersion;
  change?: HistoryRowModel;
  restoredFrom?: number;
};

type Command = { baseId: string; path: string; id: string } & (
  | { kind: "download"; name: string }
  | { kind: "restore"; revision: string }
  | { kind: "copy"; name: string }
  | { kind: "comment"; comment: string }
);

export default function FileVersionRow(props: {
  file: VersionFile;
  line: VersionLine;
  env: HistoryEnvironment;
  open: boolean;
  onToggle: () => void;
  onActivity: () => void;
}) {
  const h = useHistoryMessages();
  const t = useBrowserMessages();
  const f = useFilesMessages();
  const locale = useLocale();
  const id = createUniqueId();
  const label = () => h().versionN.replace("{n}", String(props.line.number));
  const saved = () => props.line.saved;
  const date = () => saved()?.created ?? props.line.change?.lead.time ?? props.file.entry.modified;
  const [confirming, setConfirming] = createSignal(false);
  let toggle!: HTMLButtonElement;
  let cancel: HTMLButtonElement | undefined;
  let restore: HTMLButtonElement | undefined;
  onMount(() => {
    if (!saved()) props.file.onCurrent(toggle);
  });
  const by = createMemo(() => {
    const row = props.line.change;
    if (!row) return null;
    const change = row.lead;
    const actions: Partial<Record<typeof change.action, string>> = {
      "file.upload": h().runUploaded,
      "file.create": h().runCreated,
      "file.edit": h().runEdited,
      "version.restore": props.line.restoredFrom ? h().restoredFrom.replace("{n}", String(props.line.restoredFrom)) : h().runRestored,
    };
    const action = actions[change.action] ?? h().versionUpdated;
    return [plain(actorParts(actorOf(change, h(), props.env), h())), action].join(" · ");
  });
  const facts = createMemo(() => {
    const row = props.line.change;
    return row ? metaParts(row, h(), locale(), props.env, { context: "item", dated: false }).filter((part) => part.kind !== "time") : [];
  });
  const command = mutation.create({
    abortOnCleanup: true,
    mutation: async (intent: Command, { abortSignal }) => {
      const { baseId, path, id } = intent;
      const param = { baseId };
      const json = { path, id };
      const options = { init: { signal: abortSignal } };
      const versions = apiClient.bases[":baseId"].versions;
      switch (intent.kind) {
        case "restore":
          return {
            kind: intent.kind,
            result: await restoreVersion(baseId, { path, revision: intent.revision }, id, h().actionFailed, abortSignal),
          };
        case "copy": {
          const response = await versions["restore-as"].$post({ param, json: { ...json, name: intent.name } }, options);
          if (!response.ok) return apiFailure(response, f().unavailable);
          return { kind: intent.kind, result: await response.json() };
        }
        case "comment": {
          const response = await versions.comment.$post({ param, json: { ...json, comment: intent.comment } }, options);
          if (!response.ok) return apiFailure(response, f().unavailable);
          return { kind: intent.kind };
        }
        case "download": {
          const response = await versions.download.$post({ param, json }, options);
          if (!response.ok) return apiFailure(response, f().downloadFailed);
          return { kind: intent.kind, url: checkedLease(await response.json(), f().downloadFailed).url, name: intent.name };
        }
      }
    },
    onError: (error) => {
      // A stale revision must be read again before another in-place restore.
      if (error instanceof FilesApiError && error.code === "version_restore_changed") {
        setConfirming(false);
        void props.file.versions.refresh();
      }
    },
    onSuccess: (value) => {
      switch (value.kind) {
        case "restore":
          toast.success(t().versionRestored);
          props.onActivity();
          props.file.onRestored(value.result.entry);
          break;
        case "copy":
          toast.success(t().versionRestored);
          props.file.onChanged(value.result.entry.path);
          break;
        case "comment":
          toast.success(t().versionCommented);
          props.onActivity();
          void props.file.versions.refresh();
          break;
        case "download": {
          const link = document.createElement("a");
          link.href = value.url;
          link.download = value.name;
          link.rel = "noreferrer";
          document.body.append(link);
          link.click();
          link.remove();
        }
      }
    },
  });
  const disabled = () =>
    props.file.busy || command.loading() || props.file.versions.state() !== "ready" || props.file.versions.refreshing();
  const write = () => props.file.versions.write();
  const copy = () => props.file.canCreate ?? props.file.entry.actions?.move !== false;
  const target = () => ({ baseId: props.file.baseId, path: props.file.entry.path, id: saved()!.id });
  const comment = async () => {
    const selection = target();
    const values = await prompts.form({
      title: t().commentVersion,
      fields: {
        comment: { type: "text", label: t().versionComment, default: saved()?.comment ?? "", maxLength: 2000, multiline: true, lines: 3 },
      },
    });
    if (values && !disabled() && write()) void command.mutate({ ...selection, kind: "comment", comment: String(values.comment ?? "") });
  };
  const restoreAs = async () => {
    const selection = target();
    const name = props.file.entry.name;
    const dot = name.lastIndexOf(".");
    const suffix = ` (${t().versions.toLowerCase()})`;
    const suggested = dot > 0 ? name.slice(0, dot) + suffix + name.slice(dot) : name + suffix;
    const values = await prompts.form({
      title: t().restoreVersionAs,
      fields: { name: { type: "text", label: t().restoreAsName, default: suggested, required: true, maxLength: 255 } },
    });
    if (values && !disabled() && copy()) void command.mutate({ ...selection, kind: "copy", name: String(values.name) });
  };
  const confirm = (value: boolean) => {
    setConfirming(value);
    queueMicrotask(() => (value ? cancel : restore)?.focus());
  };
  const restoreHere = () => {
    const revision = props.file.entry.revision;
    if (revision && write() && !disabled()) void command.mutate({ ...target(), kind: "restore", revision });
  };
  return (
    <article class="filesv2-version">
      <Button
        ref={toggle}
        class="filesv2-version__toggle"
        variant="ghost"
        align="start"
        wrap
        aria-expanded={props.open}
        aria-controls={id}
        aria-current={!saved() ? "true" : undefined}
        onClick={() => {
          setConfirming(false);
          props.onToggle();
        }}
      >
        <span>
          <span class="filesv2-version__name">{label()}</span>
          <Show when={!saved()}>
            {" "}
            <Tag size="sm">{h().versionCurrent}</Tag>
          </Show>
          <Show when={by()}>{(text) => <span class="filesv2-version__by">{text()}</span>}</Show>
        </span>
        <time datetime={date()}>{formatWhen(date(), locale(), h(), props.env)}</time>
        <i class={props.open ? "ti ti-chevron-up" : "ti ti-chevron-down"} aria-hidden="true" />
      </Button>
      <Show when={facts().some((part) => part.kind !== "via") || (props.open && facts().length)}>
        <MetaLine parts={facts()} />
      </Show>
      <div id={id} hidden={!props.open}>
        <Show when={props.open}>
          <div class="filesv2-version__details">
            <p>
              {props.file.entry.name} · {formatFileViewSize(saved()?.size ?? props.file.entry.size, locale())}
            </p>
            {/* Filegate records the comment editor, not the content author. */}
            <Show when={saved()?.comment}>{(text) => <p>{[text(), saved()?.author].filter(Boolean).join(" · ")}</p>}</Show>
            <Show
              when={confirming() && write() && props.file.entry.revision}
              fallback={
                <div class="filesv2-version__actions">
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={disabled()}
                    onClick={() =>
                      saved()
                        ? void command.mutate({ ...target(), kind: "download", name: props.file.entry.name })
                        : props.file.onDownload()
                    }
                  >
                    {f().download}
                  </Button>
                  <Show when={saved()}>
                    <Show when={write() && props.file.entry.revision}>
                      <Button ref={restore} size="xs" variant="secondary" disabled={disabled()} onClick={() => confirm(true)}>
                        {t().restore}
                      </Button>
                    </Show>
                    <Show when={write() || copy()}>
                      <Dropdown.Root
                        items={[
                          ...(write() ? [{ label: t().commentVersion, icon: "ti ti-message", action: () => void comment() }] : []),
                          ...(copy() ? [{ label: t().restoreVersionAs, icon: "ti ti-file-plus", action: () => void restoreAs() }] : []),
                        ]}
                      >
                        <Dropdown.Trigger size="xs" iconOnly variant="ghost" disabled={disabled()} label={t().moreActions}>
                          <i class="ti ti-dots" aria-hidden="true" />
                        </Dropdown.Trigger>
                      </Dropdown.Root>
                    </Show>
                  </Show>
                </div>
              }
            >
              <p id={id + "-question"}>{t().confirmRestore(label())}</p>
              <div class="filesv2-version__actions">
                <Button
                  size="xs"
                  variant="secondary"
                  aria-describedby={id + "-question"}
                  disabled={disabled()}
                  loading={command.loading()}
                  onClick={restoreHere}
                >
                  {t().restore}
                </Button>
                <Button ref={cancel} size="xs" variant="text" disabled={command.loading()} onClick={() => confirm(false)}>
                  {t().cancel}
                </Button>
              </div>
            </Show>
            <Show when={saved() && !props.file.entry.revision && copy()}>
              <p>{t().restoreNeedsRevision}</p>
            </Show>
          </div>
        </Show>
      </div>
      <Show when={command.error()}>
        {(error) => (
          <p role="alert" class="filesv2-history-row__error">
            {error().message}
          </p>
        )}
      </Show>
    </article>
  );
}
