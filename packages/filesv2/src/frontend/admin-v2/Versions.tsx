import { query } from "@k2b/stdlib/solid";
import { Button, Canvas, Dialog, Icon, Input, Loading, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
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
  const versions = query.create({
    enabled: () => !!props.entry,
    source: () =>
      props.entry
        ? locator(props.browse, props.entry)
        : locator(props.browse, { name: "", path: "", directory: false, size: 0, modified: "" }),
    load: async (source, { abortSignal }) =>
      read<FileVersion[]>(await apiClient.admin.versions.$get({ query: source }, { init: { signal: abortSignal } }), t().failed),
  });
  const [deleting, setDeleting] = createSignal<FileVersion>();
  const [typed, setTyped] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const path = () => (props.entry ? fullPath(props.browse, props.entry) : "");
  const remove = async (version: FileVersion) => {
    if (!props.entry || busy()) return;
    setBusy(true);
    try {
      await read(
        await apiClient.admin.versions.$delete({ json: { ...locator(props.browse, props.entry), id: version.id, confirmPath: path() } }),
        t().failed,
      );
      setDeleting(undefined);
      toast(t().done, { status: "ok" });
      await versions.refresh();
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t().failed, { status: "bad" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      wide
      title={t().versions}
      open={!!props.entry}
      onOpenChange={(open) => {
        if (open) return;
        setDeleting(undefined);
        props.onClose();
      }}
      foot={
        <Show when={deleting()} fallback={<Button onClick={props.onClose}>{t().close}</Button>}>
          {(version) => (
            <>
              <Button onClick={() => setDeleting(undefined)}>{t().cancel}</Button>
              <Button variant="primary" busy={busy()} disabled={typed() !== path()} onClick={() => void remove(version())}>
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
          <Show when={!versions.loading() || versions.data()} fallback={<Loading rows={3} />}>
            <Show
              when={(versions.data()?.length ?? 0) > 0}
              fallback={
                <Show when={versions.error()} fallback={<p class="fa-hint">{t().noVersions}</p>}>
                  {(error) => (
                    <div class="fa-notice" role="alert">
                      <span class="fa-ic">
                        <Icon name="alert-triangle" />
                      </span>
                      <div>
                        {error().message}{" "}
                        <Button variant="text" onClick={() => void versions.refresh()}>
                          {t().tryAgain}
                        </Button>
                      </div>
                    </div>
                  )}
                </Show>
              }
            >
              <table class="fa-t">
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
                <tbody>
                  <For each={versions.data() ?? []}>
                    {(version) => (
                      <tr data-sel={deleting()?.id === version.id ? "" : undefined}>
                        <td class="fa-tab">
                          {f.when(version.created)}{" "}
                          <Show when={version.pinned}>
                            <span class="fa-tag">{t().pinned}</span>
                          </Show>
                        </td>
                        <td data-num="" class="fa-muted">
                          {f.bytes(version.size)}
                        </td>
                        <td>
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
                            disabled={busy()}
                            onClick={() => {
                              setTyped("");
                              setDeleting(version);
                            }}
                          />
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
          </Show>
        </div>
      </Canvas>
      <Show when={deleting()}>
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
