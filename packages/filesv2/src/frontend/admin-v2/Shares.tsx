import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Avatar, Bar, Button, Canvas, confirm, Facts, Icon, type NavProps, Pane, Tabs, useLocale, useToast } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { SharePage, ShareView } from "../../contracts";
import { type AdminLocation, type AdminSnapshot, adminHref } from "../admin-location";
import { read } from "./actions";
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
  const open = () => (location().open ? props.shares.items.find((share) => share.id === location().open) : undefined);
  const createRevocation = () =>
    mutation.create({
      // The detail and its Button can close; retry the confirmed share from this invocation.
      onError: (error, _context, run) => toast(error.message, { status: "bad", retry: run.retry }),
      mutation: async (share: ShareView, { abortSignal }) => {
        await read(
          await apiClient.admin.shares[":id"].revoke.$post({ param: { id: share.id } }, { init: { signal: abortSignal } }),
          t().failed,
        );
        toast(t().revoked, { status: "ok" });
        refreshCurrentPath();
      },
    });
  const revocations = new Map<string, ReturnType<typeof createRevocation>>();
  const revocationFor = (id: string) => {
    let revocation = revocations.get(id);
    if (!revocation) {
      revocation = createRevocation();
      revocations.set(id, revocation);
    }
    return revocation;
  };
  const RevocationButton = (button: { id: string; share: ShareView; detail?: boolean }) => {
    const revocation = revocationFor(button.id);
    const revoke = async () => {
      const share = button.share;
      if (
        !(await confirm({
          title: t().revokeQuestion({ name: share.title }),
          description: t().revokeText,
          confirm: t().revoke,
          cancel: t().cancel,
        }))
      )
        return;
      await revocationFor(share.id).mutate(share);
    };
    return (
      <Button variant={button.detail ? undefined : "ghost"} mutation={revocation} failed={false} action={revoke}>
        {button.detail ? t().revokeLink : t().revoke}
      </Button>
    );
  };
  const kindWord = (share: ShareView) => (share.kind === "inbox" ? t().uploadLink : t().downloadLink);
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
  const reserved = () => props.uploads.items.reduce((sum, upload) => sum + upload.size, 0);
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
                  // the count only while there are some; "50+" when the first page is full
                  count:
                    props.uploads.items.length > 0
                      ? props.uploads.next
                        ? `${props.uploads.items.length}+`
                        : props.uploads.items.length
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
                        <table class="fa-t" data-rows="">
                          <thead>
                            <tr>
                              <th>{t().link}</th>
                              <th>{t().storage}</th>
                              <th class="fa-hide-det">{t().createdBy}</th>
                              <th data-num="">{t().accesses}</th>
                              <th class="fa-hide-det">{t().lastAccess}</th>
                              <th>{t().expires}</th>
                              <th>
                                <span class="fa-sr">{t().actions}</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            <For each={props.shares.items}>
                              {(share) => (
                                <tr
                                  data-sel={share.id === location().open ? "" : undefined}
                                  data-dim={share.state !== "active" ? "" : undefined}
                                >
                                  <td data-fit="">
                                    <div class="fa-cell">
                                      <Icon name={share.kind === "inbox" ? "upload" : "download"} label={kindWord(share)} />
                                      <a
                                        class="fa-open fa-ttl fa-trunc"
                                        href={href({ open: share.id })}
                                        aria-current={share.id === location().open ? "true" : undefined}
                                      >
                                        {share.title}
                                      </a>
                                      <Show when={share.passwordProtected}>
                                        <Icon name="lock" label={t().passwordProtected} />
                                      </Show>
                                    </div>
                                  </td>
                                  <td data-fit="">
                                    <span class="fa-trunc">{storageName(share)}</span>
                                  </td>
                                  <td class="fa-hide-det">
                                    <div class="fa-cell">
                                      <Show when={share.createdByKind} fallback={<Avatar name={share.createdBy} decorative />}>
                                        <span class="fa-sign" data-kind="bot" aria-hidden="true">
                                          <Icon name="robot" />
                                        </span>
                                      </Show>
                                      <span class="fa-trunc">{share.createdBy}</span>
                                    </div>
                                  </td>
                                  <td data-num="">{f.count(share.accessCount)}</td>
                                  <td class="fa-muted fa-tab fa-hide-det">{share.lastAccessedAt ? f.short(share.lastAccessedAt) : "—"}</td>
                                  <td class="fa-tab">{expiry(share)}</td>
                                  <td data-end="">
                                    <Show when={share.state === "active"}>
                                      <span class="fa-ra">
                                        <RevocationButton id={share.id} share={share} />
                                      </span>
                                    </Show>
                                  </td>
                                </tr>
                              )}
                            </For>
                          </tbody>
                        </table>
                        <For each={props.shares.items}>
                          {(share) => (
                            <a class="fa-prow" href={href({ open: share.id })} data-dim={share.state !== "active" ? "" : undefined}>
                              <span class="fa-sign" aria-hidden="true">
                                <Icon name={share.kind === "inbox" ? "upload" : "download"} />
                              </span>
                              <div class="fa-pb">
                                <div class="fa-l1">{share.title}</div>
                                <div class="fa-l2">
                                  {storageName(share)} ·{" "}
                                  {share.state === "revoked"
                                    ? t().revoked
                                    : share.state === "expired"
                                      ? t().expired
                                      : share.expiresAt
                                        ? t().expiresIn({ when: f.until(share.expiresAt) })
                                        : t().noExpiry}{" "}
                                  · {t().accessCount({ count: f.count(share.accessCount) })}
                                </div>
                              </div>
                            </a>
                          )}
                        </For>
                        <Show when={location().after || props.shares.next}>
                          <div class="fa-lfoot">
                            <Show when={location().after}>
                              <Button href={href({ after: undefined, open: undefined })}>{t().first}</Button>
                            </Show>
                            <Show when={props.shares.next}>
                              {(next) => <Button href={href({ after: next(), open: undefined })}>{t().more}</Button>}
                            </Show>
                          </div>
                        </Show>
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
                                  { label: t().expires, value: share().expiresAt ? f.when(share().expiresAt!) : t().noExpiry },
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
                  when={props.uploads.items.length > 0}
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
                      <b>{t().uploadsBudget({ size: f.bytes(reserved()) })}</b>
                      <p class="fa-hint fa-small">{t().uploadsText}</p>
                    </div>
                  </div>
                  <table class="fa-t" data-rows="">
                    <thead>
                      <tr>
                        <th>{t().file}</th>
                        <th>{t().session}</th>
                        <th data-num="">{t().size}</th>
                        <th>{t().reason}</th>
                        <th>{t().lastAccess}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={props.uploads.items}>
                        {(upload) => (
                          <tr>
                            <td data-fit="">
                              <span class="fa-ttl fa-trunc">{upload.path}</span>
                            </td>
                            <td>
                              <div class="fa-cell">
                                <code class="fa-muted">{upload.id.slice(0, 8)}…</code>
                                <Button
                                  variant="ghost"
                                  icon="copy"
                                  label={t().copySession}
                                  onClick={() =>
                                    void navigator.clipboard.writeText(upload.id).then(
                                      () => toast(t().copied, { status: "ok" }),
                                      () => toast(t().failed, { status: "bad" }),
                                    )
                                  }
                                />
                              </div>
                            </td>
                            <td data-num="">{f.bytes(upload.size)}</td>
                            <td>
                              <span class="fa-state" data-tone="warn">
                                {uploadReason(upload.error)}
                              </span>
                            </td>
                            <td class="fa-muted fa-tab">{f.short(upload.updatedAt)}</td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                  <For each={props.uploads.items}>
                    {(upload) => (
                      <div class="fa-prow">
                        <span class="fa-sign" aria-hidden="true">
                          <Icon name="file-upload" />
                        </span>
                        <div class="fa-pb">
                          <div class="fa-l1">{upload.path.split("/").pop()}</div>
                          <div class="fa-l2">
                            {f.bytes(upload.size)} · {uploadReason(upload.error)}
                          </div>
                          <div class="fa-l2 fa-mono">
                            {upload.id.slice(0, 8)}… · {f.when(upload.updatedAt)}
                          </div>
                        </div>
                      </div>
                    )}
                  </For>
                  <Show when={props.uploads.next}>
                    {(next) => (
                      <div class="fa-lfoot">
                        <Button href={href({ after: next() })}>{t().more}</Button>
                      </div>
                    )}
                  </Show>
                </Show>
              </>
            </Show>
          </div>
        </Canvas>
      </Pane>
    </AdminWorkspace>
  );
}
