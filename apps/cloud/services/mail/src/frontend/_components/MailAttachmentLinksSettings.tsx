import { type DateContext, dates } from "@k2b/stdlib";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { toast } from "@k2b/ui";
import { Button, Empty, Failed, Illustration, Loading, Notice, Row, Text, useLocale, usePhone, VirtualList } from "@k2b/ui/v2";
import { createMemo, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../../api/client";
import type { AttachmentLink, AttachmentLinkPage } from "../../contracts";
import { assertCursorProgress } from "../pagination";
import { readApiError } from "./api-response";
import { useMailSettings } from "./MailSettingsControls";
import { mailRetry } from "./mail-failure-text";
import { mailSettingsMessages } from "./mail-settings-messages";

const linkStatus = (link: AttachmentLink): "active" | "expired" | "exhausted" | "revoked" => {
  if (link.revokedAt) return "revoked";
  if (link.expiresAt && Date.parse(link.expiresAt) <= Date.now()) return "expired";
  if (link.maxDownloads !== null && link.downloadCount >= link.maxDownloads) return "exhausted";
  return "active";
};

export default function MailAttachmentLinksSettings(props: { mailboxId: string; dateConfig: DateContext; onRevoke: () => void }) {
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const linkStatusLabel = (status: ReturnType<typeof linkStatus>) => {
    if (status === "active") return messages().linkStatusActive;
    if (status === "expired") return messages().linkStatusExpired;
    if (status === "exhausted") return messages().linkStatusExhausted;
    return messages().linkStatusRevoked;
  };
  const settings = useMailSettings();
  const linkPages = query.createInfinite<string, AttachmentLinkPage, string>({
    enabled: () => !isServer,
    source: () => props.mailboxId,
    loadPage: async (mailboxId, { cursor, abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["attachment-links"].$get(
        {
          param: { mailboxId },
          query: { limit: "50", cursor },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedLoadAttachmentLinks));
      const page = await response.json();
      assertCursorProgress(cursor, page.nextCursor, "attachment links");
      return page;
    },
    getNextCursor: (page) => page.nextCursor,
  });
  const links = createMemo(() => {
    const merged = new Map<string, AttachmentLink>();
    for (const page of linkPages.pages()) for (const link of page.items) merged.set(link.id, link);
    return [...merged.values()];
  });

  const revoke = mutations.keyed<string, void, void>((linkId) => ({
    mutation: async (_, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["attachment-links"][":linkId"].$delete(
        { param: { mailboxId: props.mailboxId, linkId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedRevokeAttachmentLink));
    },
    onSuccess: () => {
      toast.success(messages().publicLinkRevoked);
      props.onRevoke();
      void linkPages.invalidate().catch(() => undefined);
    },
    onError: (error) => toast.error(error.message),
  }));
  const confirm = async (link: AttachmentLink) => {
    if (
      await settings.confirm(messages().revokeLinkDescription({ filename: link.filename ?? link.contentType }), {
        title: messages().revokePublicLink,
        confirmText: messages().revokeLink,
        danger: true,
      })
    )
      await revoke(link.id).mutate();
  };
  const phone = usePhone();
  const statusText = (link: AttachmentLink) => {
    const status = linkStatus(link);
    if (!link.expiresAt || status === "revoked" || status === "exhausted") return linkStatusLabel(status);
    const date = dates.formatDate(link.expiresAt, props.dateConfig);
    return status === "active" ? messages().activeUntil({ date }) : messages().expiredOn({ date });
  };
  const downloads = (link: AttachmentLink) =>
    link.maxDownloads === null
      ? messages().downloadCount({ count: link.downloadCount })
      : messages().downloadLimit({ count: link.downloadCount, limit: link.maxDownloads });

  return (
    <>
      <Text muted>{messages().attachmentLinksDescription}</Text>
      <Show
        when={linkPages.pages().length}
        fallback={
          <Show when={linkPages.error()} fallback={<Loading rows={3} />}>
            {(error) => (
              <Failed
                title={messages().attachmentLinksFailedTitle}
                titleLevel={4}
                {...mailRetry(locale(), error().message, messages().failedLoadAttachmentLinks)}
                onRetry={() => void linkPages.refresh()}
              />
            )}
          </Show>
        }
      >
        <Show when={linkPages.error()}>
          <Notice tone="bad" primary={{ label: messages().retry, onClick: () => void linkPages.refresh() }}>
            {messages().sharedLinksRefreshFailed}
          </Notice>
        </Show>
        <Show
          when={links().length}
          fallback={
            <Empty
              illustration={<Illustration name="welcome" />}
              title={messages().noSharedLinksTitle}
              titleLevel={4}
              text={messages().noSharedLinks}
            />
          }
        >
          <VirtualList
            label={messages().sharedLinks}
            items={links()}
            rowKey={(link) => link.id}
            paging={linkPages}
            lines={phone() ? 3 : 2}
            row={(link) => (
              <Row
                icon={link().contentType === "application/pdf" ? "file-type-pdf" : "file"}
                badge={link().passwordProtected ? { icon: "lock", label: messages().passwordProtected } : undefined}
                lines={
                  phone()
                    ? [link().filename ?? link().contentType, statusText(link()), downloads(link())]
                    : [
                        link().filename ?? link().contentType,
                        [statusText(link()), downloads(link()), link().passwordProtected ? messages().passwordProtected : ""]
                          .filter(Boolean)
                          .join(" · "),
                      ]
                }
                end={
                  linkStatus(link()) === "active" ? (
                    <Button danger busy={revoke(link().id).loading()} disabled={!!linkPages.error()} onClick={() => void confirm(link())}>
                      {messages().revoke}
                    </Button>
                  ) : undefined
                }
              />
            )}
          />
        </Show>
      </Show>
      <Text muted>{messages().attachmentLinksScope}</Text>
    </>
  );
}
