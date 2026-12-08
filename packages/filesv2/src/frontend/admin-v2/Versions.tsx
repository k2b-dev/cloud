import { mutation, query } from "@k2b/stdlib/solid";
import { Button, Canvas, Dialog, Facts, Failed, Icon, Input, Notice, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { AdminBrowseResult, FileEntry, FileVersion } from "../../contracts";
import { AdminActionError, fullPath, locator, read } from "./actions";
import { type AdminClock, useAdminFormat } from "./format";
import { filesAdminMessages } from "./messages";
import { pendingLayout } from "./pending-layout";

/**
 * The saved versions of one file, in a dialog (cloud-dev/files-admin-v2 v2, screen 09): when, size, comment and who.
 * Only the administration deletes a version for good; it types the file's full path first, as for every deletion.
 * The name, path, lead and states are the dialog's own primitives on its edge; only the table is the port's drawing.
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
        ? await read<FileVersion[]>(
            await apiClient.admin.versions.$get({ query: source }, { init: { signal: abortSignal } }),
            t().versionsFailed,
          )
        : [],
    }),
  });
  const currentVersions = () => (versions.data()?.source === versionSource() ? versions.data()?.items : undefined);
  const foreground = () => (versions.loading() || versions.refreshing()) && currentVersions() === undefined;
  const layout = pendingLayout(versionSource, foreground);
  const pendingCount = () => Math.max(versions.data()?.items.length ?? 0, 1);
  const readFailed = createMemo<boolean>((failed) => Boolean(versions.error()) || (versions.refreshing() && failed), false);
  const failedMessage = createMemo<string>((message) => {
    const error = versions.error();
    if (!error) return message;
    return error instanceof AdminActionError && error.message !== t().versionsFailed
      ? `${t().versionsFailed} ${error.message}`
      : t().versionsFailed;
  }, t().versionsFailed);
  const [deleteTarget, setDeleteTarget] = createSignal<FileVersion>();
  const [typed, setTyped] = createSignal("");
  const path = () => (props.entry ? fullPath(props.browse, props.entry) : "");
  const removal = mutation.create({
    // The confirmation belongs to this invocation, even after another target opens or this dialog closes.
    onError: (error, _context, run) => {
      const retry = async () => {
        if ((await run.retry()) === "dropped") toast(error.message, { status: "bad", retry });
      };
      toast(error.message, { status: "bad", retry });
    },
    mutation: async (input: ReturnType<typeof locator> & { id: string; confirmPath: string }, { abortSignal }) => {
      await read(await apiClient.admin.versions.$delete({ json: input }, { init: { signal: abortSignal } }), t().failed);
      if (deleteTarget()?.id === input.id) setDeleteTarget(undefined);
      toast(t().done, { status: "ok" });
      // A closed dialog pauses its query; reopening reads its new source.
      if (props.entry) await versions.refresh();
    },
  });
  const remove = async (version: FileVersion) => {
    if (!props.entry) return;
    if (typed() !== path()) return;
    await removal.mutate({ ...locator(props.browse, props.entry), id: version.id, confirmPath: typed() });
  };
  return (
    <Dialog
      wide
      title={t().versions}
      meta={props.entry?.name}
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
              <Button variant="primary" mutation={removal} failed={false} disabled={typed() !== path()} action={() => remove(version())}>
                {t().deleteForever}
              </Button>
            </>
          )}
        </Show>
      }
    >
      <Facts items={[{ label: t().path, value: path(), mono: true }]} />
      <Text type="meta" muted>
        {t().versionsLead}
      </Text>
      <Show when={currentVersions() !== undefined && readFailed()}>
        <Notice tone="bad" inset actions={[{ label: t().retry, icon: "refresh", onClick: () => void versions.refresh() }]}>
          {failedMessage()}
        </Notice>
      </Show>
      <Show when={currentVersions() === undefined && versions.error()}>
        <Failed text={failedMessage()} onRetry={() => void versions.refresh()} />
      </Show>
      <Show when={currentVersions()?.length || foreground()}>
        <Canvas label={t().versions}>
          <div ref={layout.ref} class="fa fa-dlg">
            <Show when={foreground()}>
              <span class="fa-sr" role="status">
                {t().loading}
              </span>
            </Show>
            <table
              class="fa-t"
              aria-label={t().versions}
              data-loading={foreground() ? "" : undefined}
              aria-busy={foreground() ? "true" : undefined}
              style={{ "min-width": foreground() && layout.shape().width ? `${layout.shape().width}px` : undefined }}
            >
              <Show when={foreground() && layout.shape().columns.length > 0}>
                <colgroup>
                  <For each={layout.shape().columns}>{(width) => <col style={{ width: `${width}px` }} />}</For>
                </colgroup>
              </Show>
              <thead>
                <tr>
                  <th>{t().saved}</th>
                  <th data-num="">{t().size}</th>
                  <th>{t().comment}</th>
                  <th>
                    <span class="fa-sr">{t().actions}</span>
                  </th>
                </tr>
              </thead>
              <tbody aria-hidden={foreground() ? "true" : undefined} inert={foreground()}>
                <Show
                  when={!foreground()}
                  fallback={
                    <For each={Array.from({ length: pendingCount() }, (_, index) => index)}>
                      {(index) => (
                        <tr aria-hidden="true" style={{ height: `${layout.shape().heights[index] ?? 40}px` }}>
                          <td />
                          <td data-num="" />
                          <td />
                          <td data-end="" />
                        </tr>
                      )}
                    </For>
                  }
                >
                  <For each={currentVersions() ?? []}>
                    {(version) => (
                      <tr data-sel={deleteTarget()?.id === version.id ? "" : undefined}>
                        <td class="fa-tab">
                          {f.when(version.created)}{" "}
                          <Show when={version.pinned}>
                            <span class="fa-tag">{t().pinned}</span>
                          </Show>
                        </td>
                        <td data-num="" class="fa-muted">
                          {f.bytes(version.size)}
                        </td>
                        <td data-fit="">
                          <div class="fa-cell">
                            <span class="fa-trunc">{version.comment || <span class="fa-muted">—</span>}</span>
                            <Show when={version.author}>
                              <span class="fa-muted fa-small">{version.author}</span>
                            </Show>
                          </div>
                        </td>
                        <td data-end="">
                          <Button
                            variant="ghost"
                            icon="trash"
                            label={t().deleteVersion({ when: f.when(version.created) })}
                            disabled={removal.loading() || foreground()}
                            onClick={() => {
                              setTyped("");
                              setDeleteTarget(version);
                            }}
                          />
                        </td>
                      </tr>
                    )}
                  </For>
                </Show>
              </tbody>
            </table>
          </div>
        </Canvas>
      </Show>
      <Show when={currentVersions()?.length === 0}>
        <Text muted>{t().noVersions}</Text>
      </Show>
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
