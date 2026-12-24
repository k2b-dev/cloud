import type { DateContext } from "@k2b/stdlib";
import { announce } from "@k2b/ui";
import {
  Avatar,
  Band,
  Button,
  Dialog,
  Empty,
  Failed,
  Icon,
  Illustration,
  List,
  Menu,
  type OnNavigate,
  Row,
  VisuallyHidden,
} from "@k2b/ui/v2";
import { createEffect, For, Show } from "solid-js";
import type { DraftFolderItem, DraftFolderPage } from "../../../contracts";
import { mailDraftFolderHref } from "../mail-compose-route";
import { createMailDraftDelete } from "../mail-draft-delete";
import { mailRouteUrl } from "../mail-navigation";
import type { MailV2Text } from "./mail-v2-messages";
import { mailV2RowTime } from "./mail-v2-time";

/** Who receives the draft, in the order the composer lists them: To, then Cc, then Bcc. */
const recipients = (item: DraftFolderItem): string[] =>
  [...item.to, ...item.cc, ...item.bcc].map((recipient) => recipient.name || recipient.address);

/**
 * Drafts puts recipients in the sender column and uses one line per draft when the list is wide.
 * A new message opens as a window over the list, a reply in its conversation; members who may write delete a draft
 * from the row's menu (on the phone a long press), after the question the composer asks too.
 */
export default function MailDraftsListV2(props: {
  mailboxId: string;
  /** Members who may write open a draft in its window and delete it; readers read it beside the list. */
  canWrite: boolean;
  /** The draft read beside the list (`draftView`), whose row is the current one. */
  openDraftId: string | null;
  /** The list's route, which a reply's composer returns to. */
  requestPath: string;
  query: string;
  page: DraftFolderPage;
  error: string | null;
  dateConfig: DateContext;
  label: string;
  text: MailV2Text;
  /** Opens a new message's window over the list in place. */
  onOpenWindow: OnNavigate;
  onRefresh: () => Promise<void>;
  onRetry: () => void;
  onLoadMore: () => void;
}) {
  const listPath = () => {
    const url = mailRouteUrl(props.requestPath);
    url.searchParams.delete("cursor");
    for (const name of ["draft", "draftView", "revision", "sendContent"]) url.searchParams.delete(name);
    return `${url.pathname}${url.search}`;
  };
  const href = (item: DraftFolderItem) => mailDraftFolderHref(props.mailboxId, item, listPath());
  // a reader reads the draft beside the list, at an address of its own (reload and Back keep it)
  const readHref = (item: DraftFolderItem) => {
    const url = mailRouteUrl(listPath());
    url.searchParams.set("draftView", item.id);
    return `${url.pathname}${url.search}`;
  };
  // The row that leaves gives the focus to the next draft, else the one before it.
  const keepFocus = (id: string) => {
    const item = props.page.items.find((entry) => entry.id === id);
    const link = item && document.querySelector(`[data-k2-part="Row"] a[href="${CSS.escape(href(item))}"]`);
    const row = link?.closest('[data-k2-part="Row"]');
    const active = document.activeElement;
    if (!row || (active && active !== document.body && !row.contains(active))) return;
    const neighbour = [row.nextElementSibling, row.previousElementSibling]
      .map((entry) => entry?.querySelector<HTMLElement>("a[href]"))
      .find(Boolean);
    neighbour?.focus({ preventScroll: true });
  };
  const drafts = createMailDraftDelete({
    mailboxId: () => props.mailboxId,
    onRefresh: () => props.onRefresh(),
    confirm: (item) =>
      Dialog.confirm({
        title: drafts.t().deleteDraftQuestion,
        description: drafts.t().deleteDraftDescription({ subject: item.subject || drafts.t().noSubject }),
        confirm: drafts.t().deleteDraft,
        danger: true,
      }),
    onLeave: keepFocus,
  });
  const t = drafts.t;
  // the delete runs once the person agreed: assistive technology hears it, as the row stays until it is done
  createEffect(() => {
    if (drafts.pendingId()) announce(t().deletingDraft);
  });
  const items = () => drafts.shown(props.page.items);
  const menu = (item: DraftFolderItem) => [
    { label: t().continueEditing, icon: "pencil", href: href(item), onNavigate: item.conversationId ? undefined : props.onOpenWindow },
    {
      label: t().deleteDraft,
      icon: "trash",
      danger: true,
      disabled: drafts.pendingId() !== null,
      onClick: () => void drafts.requestDelete(item),
    },
  ];

  return (
    <>
      <Show
        when={!props.error}
        fallback={
          <Failed
            illustration={<Illustration name="error" />}
            title={t().draftsUnavailable}
            text={props.error ?? ""}
            onRetry={props.onRetry}
          />
        }
      >
        <Show
          when={items().length > 0}
          fallback={
            props.query ? (
              <Empty
                illustration={<Illustration name="search" />}
                title={props.text.noResultsFor({ query: props.query })}
                text={props.text.noResultsQuery}
              />
            ) : (
              <Empty illustration={<Illustration name="folder" />} title={t().noDrafts} text={t().noDraftsDescription} />
            )
          }
        >
          <List label={props.label}>
            <For each={items()}>
              {(item) => {
                const names = () => recipients(item);
                const row = () => (
                  <Row
                    href={props.canWrite ? href(item) : readHref(item)}
                    current={item.id === props.openDraftId}
                    onNavigate={props.canWrite && !item.conversationId ? props.onOpenWindow : undefined}
                    // the row of a message (mockup 05): the face of whom it goes to, where a message shows its sender
                    avatar={names()[0] ? { name: names()[0]! } : { name: t().noRecipients, initials: "?" }}
                    // the link is named by its first line: with the subject, two drafts to one person stay apart
                    lines={[
                      <>
                        {names()[0] ?? t().noRecipients}
                        <VisuallyHidden> · {item.subject || t().noSubject}</VisuallyHidden>
                      </>,
                      item.subject || t().noSubject,
                      item.bodyPreview || " ",
                    ]}
                    meta={names().length > 1 ? `+${names().length - 1}` : undefined}
                    time={mailV2RowTime(item.updatedAt, props.dateConfig)}
                    // the folder already says "Entwurf": the row carries no mark of it
                    marks={
                      <>
                        <Show when={item.attachmentCount > 0}>
                          <Icon name="paperclip" label={t().attachmentCount({ count: item.attachmentCount })} />
                        </Show>
                        <Avatar name={item.createdByDisplayName} />
                      </>
                    }
                    end={
                      props.canWrite ? (
                        <Menu label={t().actionsFor({ name: item.subject || t().noSubject })} items={menu(item)} />
                      ) : undefined
                    }
                    endOnHover
                  />
                );
                return (
                  <Show when={props.canWrite} fallback={row()}>
                    <Menu.Context items={menu(item)} title={item.subject || t().noSubject} label={names()[0] ?? t().noRecipients}>
                      {row()}
                    </Menu.Context>
                  </Show>
                );
              }}
            </For>
          </List>
          <Show when={props.page.nextCursor}>
            <Band>
              <Button variant="text" onClick={() => props.onLoadMore()}>
                {props.text.loadMore}
              </Button>
            </Band>
          </Show>
        </Show>
      </Show>
    </>
  );
}
