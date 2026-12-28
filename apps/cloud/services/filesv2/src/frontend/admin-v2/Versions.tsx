import { refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation, query } from "@k2b/stdlib/solid";
import {
  Button,
  Canvas,
  Chip,
  Dialog,
  Digest,
  Facts,
  Failed,
  Icon,
  Illustration,
  Input,
  Notice,
  Text,
  useLocale,
  useToast,
  VirtualList,
} from "@k2b/ui/v2";
import { createComputed, createMemo, createSignal, on, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { AdminBrowseResult, FileEntry, FileVersion } from "../../contracts";
import { versionRuleLine } from "../version-rule-messages";
import { AdminActionError, fullPath, locator, read } from "./actions";
import { lostAdminAccess } from "./admin-pages";
import { type AdminClock, useAdminFormat } from "./format";
import { filesAdminMessages } from "./messages";
import { PendingEvents } from "./PendingEvents";

/**
 * The saved versions of one file, in a dialog (cloud-dev/files-admin-v2 v2, screen 09): when, size, comment and who.
 * Only the administration deletes a version for good; it types the file's full path first, as for every deletion.
 * The version list shares the activity row with the file inspector.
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
  const [denied, setDenied] = createSignal(false);
  const versions = query.create({
    enabled: () => !!props.entry,
    source: versionSource,
    load: async (source, { abortSignal }) => {
      if (!source) return { source, items: [] };
      const response = await apiClient.admin.versions.$get({ query: source }, { init: { signal: abortSignal } });
      if (lostAdminAccess(response, abortSignal)) setDenied(true);
      return { source, items: await read<FileVersion[]>(response, t().versionsFailed) };
    },
  });
  // Filegate names the person who left the comment, not the person who wrote the file.
  const commentAuthor = ({ comment, author }: FileVersion) => (comment && author ? t().commentBy({ name: author }) : undefined);
  const currentVersions = () => (versions.data()?.source === versionSource() ? versions.data()?.items : undefined);
  const foreground = () => (versions.loading() || versions.refreshing()) && currentVersions() === undefined;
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
  createComputed(
    on(
      versionSource,
      () => {
        setDeleteTarget(undefined);
        setTyped("");
      },
      { defer: true },
    ),
  );
  const removal = mutation.create({
    // The confirmation belongs to this invocation, even after another target opens or this dialog closes.
    onError: (error, _context, run) => {
      const retry = async () => {
        if ((await run.retry()) === "dropped") toast(error.message, { status: "bad", retry });
      };
      toast(error.message, { status: "bad", retry });
    },
    mutation: async (input: ReturnType<typeof locator> & { id: string; confirmPath: string }, { abortSignal }) => {
      const response = await apiClient.admin.versions.$delete({ json: input }, { init: { signal: abortSignal } });
      if (lostAdminAccess(response, abortSignal)) {
        setDeleteTarget(undefined);
        setTyped("");
        setDenied(true);
        return;
      }
      await read(response, t().failed);
      if (deleteTarget()?.id === input.id) setDeleteTarget(undefined);
      toast(t().done, { status: "ok" });
      // A closed dialog pauses its query; reopening reads its new source.
      if (props.entry) await versions.refresh();
    },
  });
  const remove = async (version: FileVersion) => {
    if (!props.entry || denied()) return;
    if (!path() || typed() !== path() || !currentVersions()?.some((row) => row.id === version.id)) return;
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
        <Show when={!denied() && deleteTarget()} fallback={<Button onClick={props.onClose}>{t().close}</Button>}>
          {(version) => (
            <>
              <Button onClick={() => setDeleteTarget(undefined)}>{t().cancel}</Button>
              <Button
                variant="primary"
                danger
                mutation={removal}
                failed={false}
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
      <Show
        when={!denied()}
        fallback={<Failed illustration={<Illustration name="lock" />} text={t().storageAccessDenied} onRetry={refreshCurrentPath} />}
      >
        <Facts items={[{ label: t().path, value: path(), mono: true }]} />
        <Text type="meta" muted>
          {t().versionsLead}
          <Show when={props.browse.versionRule}>{(rule) => <> {versionRuleLine(locale(), rule())}</>}</Show>
        </Text>
        <Show when={currentVersions() !== undefined && readFailed()}>
          <Notice tone="bad" actions={[{ label: t().retry, icon: "refresh", onClick: () => void versions.refresh() }]}>
            {failedMessage()}
          </Notice>
        </Show>
        <Show when={currentVersions() === undefined && versions.error()}>
          <Failed text={failedMessage()} onRetry={() => void versions.refresh()} />
        </Show>
        <Show when={currentVersions()?.length || foreground()}>
          <Canvas label={t().versions}>
            <Show when={foreground()}>
              <span class="fa-sr" role="status">
                {t().loading}
              </span>
            </Show>
            <div class="fa-events fa-versions" aria-busy={foreground()}>
              <Show when={!foreground()} fallback={<PendingEvents label={t().versions} count={pendingCount()} />}>
                <VirtualList
                  label={t().versions}
                  lines={2}
                  loadingShape={{ lead: "timeline" }}
                  items={currentVersions() ?? []}
                  rowKey={(version) => version.id}
                  row={(version, index) => (
                    <Digest.Event
                      timeline
                      virtual
                      connected={index() + 1 < (currentVersions()?.length ?? 0)}
                      entry={{
                        id: version().id,
                        selected: deleteTarget()?.id === version().id,
                        icon: "file",
                        text: version().comment ? (
                          <strong class="fa-version-comment" title={version().comment ?? undefined}>
                            {version().comment}
                          </strong>
                        ) : (
                          f.bytes(version().size)
                        ),
                        place: version().comment ? f.bytes(version().size) : undefined,
                        actor: commentAuthor(version()),
                        tag: version().pinned ? <Chip>{t().pinned}</Chip> : undefined,
                        time: f.when(version().created),
                        at: version().created,
                        end: (
                          <Button
                            danger
                            variant="ghost"
                            icon="trash"
                            label={t().deleteVersion({ when: f.when(version().created) })}
                            disabled={removal.loading() || foreground()}
                            onClick={() => {
                              setTyped("");
                              setDeleteTarget(version());
                            }}
                          />
                        ),
                      }}
                    />
                  )}
                />
              </Show>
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
      </Show>
    </Dialog>
  );
}
