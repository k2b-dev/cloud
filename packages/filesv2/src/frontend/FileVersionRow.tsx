import { mutation } from "@k2b/stdlib/solid";
import { formatFileViewSize, prompts, toast, useLocale } from "@k2b/ui";
import { Button, Digest, Dot, Inline, SplitButton, Text } from "@k2b/ui/v2";
import { createMemo, createSignal, createUniqueId, onMount, Show } from "solid-js";
import { apiClient } from "../api/client";
import type { FileEntry, FileVersion } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import { startFileDownload } from "./downloads";
import type { Versions } from "./FileInspector";
import { apiFailure, checkedLease, FilesApiError } from "./file-preview";
import { actorOf, actorParts, formatWhen, type HistoryEnvironment, type HistoryRowModel, metaParts, plain } from "./history-actions";
import { restoreVersion } from "./history-api";
import { useHistoryMessages } from "./history-messages";
import { MetaLine } from "./history-text";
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
  let toggle: HTMLButtonElement | undefined;
  let actions: HTMLDivElement | undefined;
  onMount(() => {
    if (!saved() && toggle) props.file.onCurrent(toggle);
  });
  const author = createMemo(() => (props.line.change ? actorOf(props.line.change.lead, h(), props.env) : undefined));
  const action = createMemo(() => {
    const row = props.line.change;
    if (!row) return null;
    const change = row.lead;
    const actions: Partial<Record<typeof change.action, string>> = {
      "file.upload": h().runUploaded,
      "file.create": h().runCreated,
      "file.edit": h().runEdited,
      "version.restore": props.line.restoredFrom ? h().restoredFrom.replace("{n}", String(props.line.restoredFrom)) : h().runRestored,
    };
    return actions[change.action] ?? h().versionUpdated;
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
        case "download":
          startFileDownload(value.url, value.name);
      }
    },
  });
  const disabled = () =>
    props.file.busy || command.loading() || props.file.versions.state() !== "ready" || props.file.versions.refreshing();
  const write = () => props.file.versions.write();
  const copy = () => props.file.canCreate ?? props.file.entry.actions?.move !== false;
  const target = () => ({ baseId: props.file.baseId, path: props.file.entry.path, id: saved()!.id });
  const sameTarget = (selection: ReturnType<typeof target>) =>
    selection.baseId === props.file.baseId && selection.path === props.file.entry.path && selection.id === saved()?.id;
  const comment = async () => {
    const selection = target();
    const values = await prompts.form({
      title: t().commentVersion,
      fields: {
        comment: { type: "text", label: t().versionComment, default: saved()?.comment ?? "", maxLength: 2000, multiline: true, lines: 3 },
      },
    });
    if (values && sameTarget(selection) && !disabled() && write())
      void command.mutate({ ...selection, kind: "comment", comment: String(values.comment ?? "") });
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
    if (values && sameTarget(selection) && !disabled() && copy())
      void command.mutate({ ...selection, kind: "copy", name: String(values.name) });
  };
  const confirm = (value: boolean) => {
    setConfirming(value);
    queueMicrotask(() => {
      const buttons = actions?.querySelectorAll<HTMLButtonElement>("button");
      if (buttons) (value ? buttons[buttons.length - 1] : buttons[1])?.focus();
    });
  };
  const restoreHere = () => {
    const revision = props.file.entry.revision;
    if (revision && write() && !disabled()) void command.mutate({ ...target(), kind: "restore", revision });
  };
  const restore = () => write() && !!props.file.entry.revision;
  const restoreCopy = () => ({ label: t().restoreVersionAs, icon: "file-plus", disabled: disabled(), onClick: () => void restoreAs() });
  const commentAction = () => ({ label: t().commentVersion, icon: "message", disabled: disabled(), onClick: () => void comment() });
  const splits = () => restore() && copy();
  const restoreAction = () => ({ label: t().restore, icon: "restore", disabled: disabled(), onClick: () => confirm(true) });
  return (
    <Digest.Event
      timeline
      entry={{
        id: props.line.key,
        person: author()?.kind === "person" ? { name: author()!.label } : undefined,
        actor: author() ? plain(actorParts(author()!, h())) : undefined,
        current: !saved(),
        toggleRef: (button) => {
          toggle = button;
        },
        get open() {
          return props.open;
        },
        onOpenChange: () => {
          setConfirming(false);
          props.onToggle();
        },
        at: date(),
        time: formatWhen(date(), locale(), h(), props.env),
        text: (
          <>
            <Text weight="strong">{label()}</Text>
            <Show when={!saved()}>
              {"\u00a0 "}
              <Text type="meta" tone="ok">
                <Dot status="new" />
                {`\u00a0 ${h().versionCurrent}`}
              </Text>
            </Show>
          </>
        ),
        get description() {
          const error = command.error();
          return error ? (
            <span role="alert">
              <Text type="meta" tone="bad">
                {error.message}
              </Text>
            </span>
          ) : undefined;
        },
        detail: () => (
          <div>
            <Show when={action()}>
              {(text) => (
                <div>
                  <Text type="meta" muted>
                    {text()}
                  </Text>
                </div>
              )}
            </Show>
            <div>
              <Text type="meta" muted>
                {props.file.entry.name} · {formatFileViewSize(saved()?.size ?? props.file.entry.size, locale())}
              </Text>
            </div>
            <Show when={facts().length}>
              <MetaLine parts={facts()} />
            </Show>
            {/* Filegate records the comment editor, not the content author. */}
            <Show when={saved()?.comment}>
              {(text) => (
                <div>
                  <Text type="meta" muted>
                    {[text(), saved()?.author].filter(Boolean).join(" · ")}
                  </Text>
                </div>
              )}
            </Show>
            <Show when={confirming() && restore()}>
              <p id={id}>{t().confirmRestore(label())}</p>
            </Show>
            <div
              ref={actions}
              role="group"
              aria-labelledby={confirming() && restore() ? id : undefined}
              aria-label={confirming() && restore() ? undefined : label()}
            >
              <Inline wrap>
                <Show
                  when={confirming() && restore()}
                  fallback={
                    <>
                      <Button
                        variant="secondary"
                        icon="download"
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
                        <Show
                          when={restore()}
                          fallback={
                            <Show when={copy()}>
                              <Button variant="primary" icon="file-plus" disabled={disabled()} onClick={() => void restoreAs()}>
                                {t().restoreVersionAs}
                              </Button>
                            </Show>
                          }
                        >
                          <Show
                            when={splits()}
                            fallback={
                              <Button variant="primary" icon="restore" disabled={disabled()} onClick={() => confirm(true)}>
                                {t().restore}
                              </Button>
                            }
                          >
                            <SplitButton
                              variant="primary"
                              action={restoreAction()}
                              label={t().moreActions}
                              items={[restoreCopy(), commentAction()]}
                            />
                          </Show>
                        </Show>
                        <Show when={write() && !splits()}>
                          <Button
                            variant="ghost"
                            icon="message"
                            label={t().commentVersion}
                            disabled={disabled()}
                            onClick={() => void comment()}
                          />
                        </Show>
                      </Show>
                    </>
                  }
                >
                  <Button variant="primary" disabled={disabled()} busy={command.loading()} onClick={restoreHere}>
                    {t().restore}
                  </Button>
                  <Button variant="text" disabled={command.loading()} onClick={() => confirm(false)}>
                    {t().cancel}
                  </Button>
                </Show>
              </Inline>
            </div>
            <Show when={saved() && !props.file.entry.revision && copy()}>
              <p>{t().restoreNeedsRevision}</p>
            </Show>
          </div>
        ),
      }}
    />
  );
}
