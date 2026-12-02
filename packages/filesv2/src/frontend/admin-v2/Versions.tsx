import { mutation, query } from "@k2b/stdlib/solid";
import { Button, Canvas, Dialog, Failed, Icon, Input, Notice, Table, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { AdminBrowseResult, FileEntry, FileVersion } from "../../contracts";
import { fullPath, locator, read } from "./actions";
import { type AdminClock, useAdminFormat } from "./format";
import { filesAdminMessages } from "./messages";

/**
 * The saved versions of one file, in a dialog (cloud-dev/files-admin-v2 v2, screen 09): when, size, comment and who.
 * Only the administration deletes a version for good; it types the file's full path first, as for every deletion.
 */
export default function Versions(props: {
  browse: AdminBrowseResult;
  entry: FileEntry | undefined;
  onClose: () => void;
  clock: AdminClock;
}) {
  const locale = useLocale();
  const t = () => filesAdminMessages.resolve([locale()]).t;
  const f = useAdminFormat(() => props.clock);
  const toast = useToast();
  const versionSource = createMemo(() => (props.entry ? locator(props.browse, props.entry) : undefined));
  const versions = query.create({
    enabled: () => !!props.entry,
    source: versionSource,
    load: async (source, { abortSignal }) => ({
      source,
      items: source
        ? await read<FileVersion[]>(await apiClient.admin.versions.$get({ query: source }, { init: { signal: abortSignal } }), t().failed)
        : [],
    }),
  });
  const currentVersions = () => (versions.data()?.source === versionSource() ? versions.data()?.items : undefined);
  const foreground = () => (versions.loading() || versions.refreshing()) && currentVersions() === undefined;
  const readFailed = createMemo<boolean>((failed) => Boolean(versions.error()) || (versions.refreshing() && failed), false);
  const failedMessage = createMemo<string>((message) => versions.error()?.message ?? message, t().failed);
  const [deleteTarget, setDeleteTarget] = createSignal<FileVersion>();
  const [typed, setTyped] = createSignal("");
  const path = () => (props.entry ? fullPath(props.browse, props.entry) : "");
  const removal = mutation.create({
    mutation: async (input: ReturnType<typeof locator> & { id: string; confirmPath: string }, { abortSignal }) => {
      await read(await apiClient.admin.versions.$delete({ json: input }, { init: { signal: abortSignal } }), t().failed);
      setDeleteTarget(undefined);
      toast(t().done, { status: "ok" });
      await versions.refresh();
    },
  });
  const remove = async (version: FileVersion) => {
    if (!props.entry) return;
    await removal.mutate({ ...locator(props.browse, props.entry), id: version.id, confirmPath: path() });
  };
  return (
    <Dialog
      wide
      title={t().versions}
      open={!!props.entry}
      onOpenChange={(open) => {
        if (open) return;
        setDeleteTarget(undefined);
        props.onClose();
      }}
      foot={
        <Show when={deleteTarget()} fallback={<Button onClick={props.onClose}>{t().close}</Button>}>
          {(version) => (
            <>
              <Button onClick={() => setDeleteTarget(undefined)}>{t().cancel}</Button>
              <Button
                variant="primary"
                mutation={removal}
                failed={(error) => error.message}
                disabled={typed() !== path()}
                action={() => remove(version())}
              >
                {t().deleteForever}
              </Button>
            </>
          )}
        </Show>
      }
    >
      <Canvas label={t().versions}>
        <div class="fa fa-dlg">
          <div>
            <div class="fa-t1">{props.entry?.name}</div>
            <code class="fa-muted">{path()}</code>
          </div>
          <p class="fa-hint fa-small">{t().versionsLead}</p>
          <Show when={currentVersions() !== undefined && readFailed()}>
            <Notice
              tone="bad"
              inset
              actions={[{ label: t().retry, disabled: versions.refreshing(), onClick: () => void versions.refresh() }]}
            >
              {failedMessage()}
            </Notice>
          </Show>
          <Show when={currentVersions() === undefined && versions.error()}>
            {(error) => <Failed text={error().message} onRetry={() => void versions.refresh()} />}
          </Show>
          <Show when={currentVersions()?.length || foreground()}>
            <Table
              label={t().versions}
              rows={currentVersions() ?? []}
              rowKey={(version) => version.id}
              current={deleteTarget()?.id}
              loading={foreground() ? { rows: Math.max(versions.data()?.items.length ?? 0, 1), lines: 1 } : false}
              columns={[
                {
                  title: t().saved,
                  cell: (version) => (
                    <>
                      {f.when(version.created)} {version.pinned ? <span class="fa-tag">{t().pinned}</span> : undefined}
                    </>
                  ),
                },
                { title: t().size, align: "end", cell: (version) => f.bytes(version.size) },
                {
                  title: t().comment,
                  rest: true,
                  cell: (version) => (
                    <>
                      {version.comment || <span class="fa-muted">—</span>}
                      <Show when={version.author}>
                        {(author) => (
                          <>
                            {" "}
                            <span class="fa-muted fa-small">{author()}</span>
                          </>
                        )}
                      </Show>
                    </>
                  ),
                },
                {
                  title: "",
                  align: "end",
                  cell: (version) => (
                    <Button
                      variant="ghost"
                      icon="trash"
                      label={t().deleteVersion({ when: f.when(version.created) })}
                      disabled={removal.loading()}
                      onClick={() => {
                        setTyped("");
                        setDeleteTarget(version);
                      }}
                    />
                  ),
                },
              ]}
            />
          </Show>
          <Show when={currentVersions()?.length === 0}>
            <p class="fa-hint">{t().noVersions}</p>
          </Show>
        </div>
      </Canvas>
      <Show when={deleteTarget()}>
        {(version) => (
          <>
            <Text tone="bad">
              <Icon name="trash" /> {t().deleteVersion({ when: f.when(version().created) })}
            </Text>
            <Input label={t().typePath} value={typed()} onInput={setTyped} spellcheck={false} autocomplete="off" />
            <Show when={typed() && typed() !== path()}>
              <Text tone="bad">{t().pathMismatch}</Text>
            </Show>
          </>
        )}
      </Show>
    </Dialog>
  );
}
