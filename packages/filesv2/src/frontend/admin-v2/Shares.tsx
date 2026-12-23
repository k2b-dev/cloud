import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  confirm,
  Facts,
  Failed,
  Icon,
  type NavProps,
  Pane,
  Table,
  Tabs,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { SharePage, ShareView } from "../../contracts";
import { type AdminLocation, type AdminSnapshot, adminHref } from "../admin-location";
import { read } from "./actions";
import { createAdminPages, lostAdminAccess } from "./admin-pages";
import { State } from "./drawing";
import { type AdminClock, useAdminFormat } from "./format";
import { filesAdminMessages } from "./messages";

export type SharesData = {
  location: AdminLocation;
  shares: SharePage;
  uploads: NonNullable<AdminSnapshot["uploads"]>;
};

/**
 * Freigaben: every public link of the installation, also those whose makers lost their access, with its storage, who
 * made it, its accesses and when it expires; one open beside the list with its facts and "Link widerrufen". The second
 * tab lists uploads whose outcome is unknown and which hold upload budget. Ported from cloud-dev/files-admin-v2 v2
 * (screens 12–16). Shares work without Filegate, as before.
 */
export default function Shares(props: SharesData & { nav: NavProps; clock: AdminClock }) {
  const locale = useLocale();
  const t = () => filesAdminMessages.resolve([locale()]).t;
  const f = useAdminFormat(() => props.clock);
  const toast = useToast();
  const location = () => props.location;
  const href = (patch: Partial<AdminLocation>) => adminHref(location(), patch);
  const uploadsTab = () => location().tab === "uploads";
  const [denied, setDenied] = createSignal(false);
  const links = createMemo(() =>
    createAdminPages(props.shares, uploadsTab() ? undefined : location().after, async (after, signal) => {
      const response = await apiClient.admin.shares.$get({ query: { after } }, { init: { signal } });
      if (lostAdminAccess(response, signal)) setDenied(true);
      return read<SharePage>(response, t().failed);
    }),
  );
  const uploads = createMemo(() =>
    createAdminPages(props.uploads, uploadsTab() ? location().after : undefined, async (after, signal) => {
      const response = await apiClient.admin.uploads.$get({ query: { after } }, { init: { signal } });
      if (lostAdminAccess(response, signal)) setDenied(true);
      return read<SharesData["uploads"]>(response, t().failed);
    }),
  );
  const open = () => (!uploadsTab() && location().open ? props.shares.items.find((share) => share.id === location().open) : undefined);
  const revocationFor = mutation.keyed((_id: string) => ({
    // The detail and its Button can close; retry the confirmed share from this invocation.
    onError: (error, _context, run) => toast(error.message, { status: "bad", retry: run.retry }),
    mutation: async (share: ShareView, { abortSignal }) => {
      const response = await apiClient.admin.shares[":id"].revoke.$post({ param: { id: share.id } }, { init: { signal: abortSignal } });
      if (lostAdminAccess(response, abortSignal)) setDenied(true);
      await read(response, t().failed);
      toast(t().revoked, { status: "ok" });
      refreshCurrentPath();
    },
  }));
  const RevocationButton = (button: { id: string; share: ShareView; detail?: boolean }) => {
    const revocation = revocationFor(button.id);
    const revoke = async () => {
      const share = button.share;
      if (
        !(await confirm({
          title: t().revokeQuestion({ name: share.title }),
          description: t().revokeText,
          confirm: t().revoke,
          danger: true,
          cancel: t().cancel,
        }))
      )
        return;
      await revocationFor(share.id).mutate(share);
    };
    return (
      <Button variant={button.detail ? undefined : "ghost"} danger mutation={revocation} failed={false} action={revoke}>
        {button.detail ? t().revokeLink : t().revoke}
      </Button>
    );
  };
  const kindWord = (share: ShareView) => (share.kind === "inbox" ? t().uploadLink : t().downloadLink);
  const shareMark = (share: ShareView) => ({ icon: share.kind === "inbox" ? "upload" : "download", label: kindWord(share) });
  const expiry = (share: ShareView) =>
    share.state === "revoked" ? (
      <State tone="quiet">{t().revoked}</State>
    ) : share.state === "expired" ? (
      <State tone="quiet">{t().expired}</State>
    ) : share.expiresAt ? (
      f.until(share.expiresAt)
    ) : (
      t().noExpiry
    );
  const uploadReason = (error: string | null) =>
    error === "storage_changed"
      ? t().uploadStorageChanged
      : error === "session_creation_unknown" || error === "opening"
        ? t().uploadOpeningUnknown
        : t().uploadReceiptUnknown;
  /** What the open uploads hold in all; null while only a part of them is loaded. */
  const reserved = () =>
    uploads().fromStart && !uploads().paging.hasMore()
      ? uploads()
          .rows()
          .reduce((sum, upload) => sum + upload.size, 0)
      : null;
  const copySession = (id: string) =>
    void navigator.clipboard.writeText(id).then(
      () => toast(t().copied, { status: "ok" }),
      () => toast(t().failed, { status: "bad" }),
    );
  const storageName = (share: ShareView) => share.base.name || t().unknownStorage;

  return (
    <AdminWorkspace
      nav={props.nav}
      head={
        <Bar
          start={
            <Tabs
              label={t().shareTabs}
              items={[
                {
                  label: t().publicLinks,
                  href: adminHref({ ...location(), view: "shares" }, { tab: undefined, open: undefined, after: undefined }),
                  current: !uploadsTab(),
                },
                {
                  label: t().unresolvedUploads,
                  // the count only while there are some and the list has its beginning; "50+" while more follow
                  count:
                    !denied() && uploads().fromStart && uploads().rows().length > 0
                      ? uploads().paging.hasMore()
                        ? `${uploads().rows().length}+`
                        : uploads().rows().length
                      : undefined,
                  href: adminHref({ ...location(), view: "shares" }, { tab: "uploads", open: undefined, after: undefined }),
                  current: uploadsTab(),
                },
              ]}
            />
          }
        />
      }
    >
      <Pane label={t().shares} scrollKey="files-admin-shares">
        <Canvas label={t().shares} height="fill">
          <div class="fa" data-det={open() ? "" : undefined}>
            <Show when={!denied()} fallback={<Failed text={t().shareAccessDenied} onRetry={refreshCurrentPath} />}>
              <Show when={location().after && !open()}>
                <div class="fa-lfoot">
                  <Button href={href({ after: undefined, open: undefined })}>{t().first}</Button>
                </div>
              </Show>
              <Show
                when={uploadsTab()}
                fallback={
                  <>
                    <Show
                      when={props.shares.items.length > 0}
                      fallback={
                        <div class="fa-empty">
                          <span class="fa-ic">
                            <Icon name="world-share" />
                          </span>
                          <div class="fa-t1">{t().sharesEmpty}</div>
                          <div class="fa-t2">{t().sharesEmptyText}</div>
                        </div>
                      }
                    >
                      <div class="fa-split" data-single={open() ? undefined : ""}>
                        <div class="fa-lst">
                          <Table
                            label={t().publicLinks}
                            rows={links().rows()}
                            rowKey={(share) => share.id}
                            paging={links().paging}
                            virtual={{ lines: 1, initialKey: location().open, restoreKey: `files-admin-links:${location().after ?? ""}` }}
                            current={location().open}
                            open={(share) => ({ href: href({ after: share.after, open: share.id }) })}
                            phone={(share) => ({
                              mark: shareMark(share),
                              lines: [
                                share.title,
                                [
                                  storageName(share),
                                  share.state === "revoked"
                                    ? t().revoked
                                    : share.state === "expired"
                                      ? t().expired
                                      : share.expiresAt
                                        ? t().expiresIn({ when: f.until(share.expiresAt) })
                                        : t().noExpiry,
                                  t().accessCount({ count: f.count(share.accessCount) }),
                                ].join(" · "),
                              ],
                              marks: share.passwordProtected ? <Icon name="lock" label={t().passwordProtected} /> : undefined,
                            })}
                            columns={[
                              {
                                title: t().link,
                                rest: true,
                                mark: shareMark,
                                cell: (share) => (
                                  <span class="fa-cell">
                                    <span class="fa-trunc">{share.title}</span>
                                    <Show when={share.passwordProtected}>
                                      <Icon name="lock" label={t().passwordProtected} />
                                    </Show>
                                  </span>
                                ),
                              },
                              { title: t().storage, width: { fixed: 148 }, cell: storageName },
                              {
                                title: t().createdBy,
                                width: { fixed: 170 },
                                from: 1000,
                                drop: true,
                                cell: (share) => (
                                  <span class="fa-cell">
                                    <Show when={share.createdByKind} fallback={<Avatar name={share.createdBy} decorative />}>
                                      <span class="fa-sign" data-kind="bot" aria-hidden="true">
                                        <Icon name="robot" />
                                      </span>
                                    </Show>
                                    <span class="fa-trunc">{share.createdBy}</span>
                                  </span>
                                ),
                              },
                              { title: t().accesses, align: "end", width: { fixed: 90 }, cell: (share) => f.count(share.accessCount) },
                              {
                                title: t().lastAccess,
                                width: { fixed: 112 },
                                from: 1000,
                                drop: true,
                                cell: (share) => (share.lastAccessedAt ? f.short(share.lastAccessedAt) : "—"),
                              },
                              { title: t().expires, width: { fixed: 132 }, cell: expiry },
                              {
                                title: t().actions,
                                width: { fixed: 128 },
                                cell: (share) => (
                                  <Show when={share.state === "active"}>
                                    <RevocationButton id={share.id} share={share} />
                                  </Show>
                                ),
                              },
                            ]}
                          />
                        </div>
                        <Show when={open()}>
                          {(share) => (
                            <aside class="fa-det" aria-label={share().title}>
                              <div class="fa-rhead">
                                <a class="fa-pback" href={href({ open: undefined })}>
                                  <Icon name="chevron-left" />
                                  {t().shares}
                                </a>
                                <div class="fa-nm">
                                  <span class="fa-mk" aria-hidden="true">
                                    <Icon name={share().kind === "inbox" ? "upload" : "download"} />
                                  </span>
                                  <div class="fa-trunc">
                                    <h1>{share().title}</h1>
                                    <div class="fa-meta">
                                      {kindWord(share())}
                                      {share().passwordProtected ? ` · ${t().withPassword}` : ""} · {storageName(share())}
                                    </div>
                                  </div>
                                  <div class="fa-x">
                                    <Button variant="ghost" icon="x" label={t().close} href={href({ open: undefined })} />
                                  </div>
                                </div>
                                <Show when={share().state === "active" ? share().id : undefined} keyed>
                                  {(id) => (
                                    <div class="fa-acts">
                                      <RevocationButton id={id} share={share()} detail />
                                    </div>
                                  )}
                                </Show>
                              </div>
                              <div class="fa-dsec">
                                <Facts
                                  fixedLabels
                                  items={[
                                    { label: t().folder, value: share().scope || "/" },
                                    { label: t().created, value: `${share().createdBy} · ${f.date(share().createdAt)}` },
                                    // the end the list names: a revoked link never reads as open-ended
                                    {
                                      label: t().expires,
                                      value:
                                        share().state !== "revoked" && share().expiresAt ? f.when(share().expiresAt!) : expiry(share()),
                                    },
                                    {
                                      label: t().accesses,
                                      value: share().lastAccessedAt
                                        ? t().accessesValue({
                                            count: f.count(share().accessCount),
                                            when: f.when(share().lastAccessedAt!),
                                          })
                                        : f.count(share().accessCount),
                                    },
                                    ...(share().kind === "inbox"
                                      ? [
                                          {
                                            label: t().limits,
                                            value: t().limitsValue({
                                              file: f.bytes(share().maxFileSize),
                                              total: f.bytes(share().maxTotalSize),
                                            }),
                                          },
                                          { label: t().uploadedNames, value: share().showUploadNames ? t().namesShown : t().namesHidden },
                                        ]
                                      : []),
                                    ...(share().note ? [{ label: t().note, value: share().note!, quote: true }] : []),
                                  ]}
                                />
                              </div>
                              <div class="fa-dsec">
                                <p class="fa-hint fa-small">{t().linkGone}</p>
                              </div>
                            </aside>
                          )}
                        </Show>
                      </div>
                    </Show>
                  </>
                }
              >
                <>
                  <Show
                    when={uploads().rows().length > 0}
                    fallback={
                      <div class="fa-empty">
                        <span class="fa-ic">
                          <Icon name="circle-check" />
                        </span>
                        <div class="fa-t1">{t().uploadsEmpty}</div>
                        <div class="fa-t2">{t().uploadsEmptyText}</div>
                      </div>
                    }
                  >
                    <div class="fa-exc" data-top="">
                      <Icon name="info-circle" />
                      <div class="fa-pb">
                        <b>{t().uploadsBudget({ size: reserved() === null ? null : f.bytes(reserved()!) })}</b>
                        <p class="fa-hint fa-small">{t().uploadsText}</p>
                      </div>
                    </div>
                    <div>
                      <Table
                        label={t().unresolvedUploads}
                        rows={uploads().rows()}
                        rowKey={(upload) => upload.id}
                        paging={uploads().paging}
                        virtual={{ lines: 1, restoreKey: `files-admin-uploads:${location().after ?? ""}` }}
                        phone={(upload) => ({
                          mark: { icon: "file-upload" },
                          lines: [upload.path.split("/").pop(), [f.bytes(upload.size), uploadReason(upload.error)].join(" · ")],
                          time: f.short(upload.updatedAt),
                          marks: <code class="fa-muted">{upload.id.slice(0, 8)}…</code>,
                        })}
                        rowAction={(upload) => ({ icon: "copy", label: t().copySession, onClick: () => copySession(upload.id) })}
                        columns={[
                          { title: t().file, rest: true, cell: (upload) => upload.path },
                          {
                            title: t().session,
                            width: { fixed: 120 },
                            cell: (upload) => <code class="fa-muted">{upload.id.slice(0, 8)}…</code>,
                          },
                          { title: t().size, width: { fixed: 108 }, align: "end", cell: (upload) => f.bytes(upload.size) },
                          {
                            title: t().reason,
                            width: { fixed: 284 },
                            cell: (upload) => (
                              <span class="fa-state" data-tone="warn">
                                {uploadReason(upload.error)}
                              </span>
                            ),
                          },
                          { title: t().lastAccess, width: { fixed: 112 }, cell: (upload) => f.short(upload.updatedAt) },
                        ]}
                      />
                    </div>
                  </Show>
                </>
              </Show>
            </Show>
          </div>
        </Canvas>
      </Pane>
    </AdminWorkspace>
  );
}
